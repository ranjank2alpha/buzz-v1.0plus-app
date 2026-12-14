import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import type { VerifiedEvent } from "nostr-tools";
import type { RelayData } from "../../features/relay/service";
import { reportDue, today, type Sent } from "./versions";

/** Fork (k2alpha, 1.0.17-3): this device's version report to the build's
 * recipient, after an update and once a day (design section 7). The host
 * seals it (`k2_version_report`); it goes out on the live socket. */

const HOUR = 3_600_000;
/** Waits after a failed send before the hourly check takes over. */
const RETRIES = [60_000, 300_000];

const storageKey = (scope: string) => `k2.version-report:${scope}`;

function readSent(scope: string): Sent | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(scope)) ?? "null");
    return value &&
      typeof value.version === "string" &&
      typeof value.day === "string"
      ? { version: value.version, day: value.day }
      : undefined;
  } catch {
    return undefined;
  }
}

function writeSent(scope: string, sent: Sent) {
  try {
    localStorage.setItem(storageKey(scope), JSON.stringify(sent));
  } catch {
    /* Storage unavailable: the next check sends again, which is harmless. */
  }
}

/** Starts reporting; returns the stop. */
export function startReporting(
  relay: RelayData,
  deps: {
    version(): Promise<string>;
    seal(): Promise<VerifiedEvent | null>;
    now(): Date;
  } = {
    version: getVersion,
    seal: () => invoke<VerifiedEvent | null>("k2_version_report"),
    now: () => new Date(),
  },
) {
  let stopped = false;
  let running = false;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let unbindLive: (() => void) | undefined;
  let boundSession: unknown;

  async function attempt() {
    const connection = relay.snapshot();
    if (
      stopped ||
      running ||
      connection.status !== "ready" ||
      !connection.scope ||
      connection.session.live.snapshot().status !== "connected"
    )
      return;
    const scope = connection.scope;
    running = true;
    try {
      const version = await deps.version();
      const day = today(deps.now());
      if (!reportDue(readSent(scope), version, day)) return;
      const event = await deps.seal();
      if (!event || stopped) return;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      try {
        await connection.session.k2PublishEnvelope(event, controller.signal);
      } finally {
        clearTimeout(timeout);
      }
      writeSent(scope, { version, day });
      failures = 0;
    } catch {
      const wait = RETRIES[failures++];
      if (wait !== undefined && !stopped) {
        clearTimeout(retry);
        retry = setTimeout(() => void attempt(), wait);
      }
    } finally {
      running = false;
    }
  }

  const bind = () => {
    const connection = relay.snapshot();
    const session =
      connection.status === "ready" ? connection.session : undefined;
    if (session !== boundSession) {
      unbindLive?.();
      boundSession = session;
      failures = 0;
      unbindLive = session?.live.subscribe(() => void attempt());
    }
    void attempt();
  };
  const stopRelay = relay.subscribe(bind);
  const hourly = setInterval(() => {
    failures = 0;
    void attempt();
  }, HOUR);
  bind();
  return () => {
    stopped = true;
    stopRelay();
    unbindLive?.();
    clearInterval(hourly);
    clearTimeout(retry);
  };
}
