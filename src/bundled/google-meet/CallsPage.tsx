import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState, useSyncExternalStore } from "react";
import { callState, STATE_LABEL } from "../../features/fork/calls/call";
import {
  type CallRecord,
  missedFor,
  useCalls,
} from "../../features/fork/calls/store";
import { conversationTarget } from "../../features/channel-navigation/routes";
import { channelText } from "../../features/channels/channel-icon";
import { useIdentityNames } from "../../features/identity-names/react";
import type { Navigation } from "../../features/navigation/controller";
import type { Notices } from "../../features/notices/service";
import type { RelayData } from "../../features/relay/service";
import type { RelaySession } from "../../features/relay/session";
import { relativeTimestamp } from "../../shared/relative-timestamp";
import { PhoneIcon } from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
import { CountBadge } from "../../shared/design-system/ui/CountBadge";
import { FullPageSurface } from "../../shared/design-system/ui/FullPageSurface";
import {
  PanelHeader,
  PanelHeaderLabel,
} from "../../shared/design-system/ui/PanelHeader";
import { dmLabel } from "../inbox/dm-label";
import { message } from "./api";
import { joinCall } from "./CallCard";
import { placeCall } from "./VideoCallLauncher";
import styles from "./Calls.module.css";

/** When this device last showed the Calls page, per community and viewer:
 * missed calls before it no longer count. */
const seenListeners = new Set<() => void>();
const seenKey = (scope: string) => `k2.calls.seen:${scope}`;
function seenAt(scope: string) {
  try {
    return Number(localStorage.getItem(seenKey(scope)) ?? 0) || 0;
  } catch {
    return 0;
  }
}
function markSeen(scope: string) {
  try {
    localStorage.setItem(seenKey(scope), String(Math.floor(Date.now() / 1000)));
  } catch {}
  for (const listener of seenListeners) listener();
}
function useSeen(scope: string) {
  return useSyncExternalStore(
    (listener) => {
      seenListeners.add(listener);
      return () => seenListeners.delete(listener);
    },
    () => seenAt(scope),
    () => 0,
  );
}

/** Missed calls this device has not shown yet. */
export function unseenMissed(
  calls: readonly CallRecord[],
  viewer: string,
  seen: number,
  nowMs: number,
) {
  return calls.filter(
    (call) => call.createdAt > seen && missedFor(call, viewer, nowMs),
  );
}

function useMinute() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** The sidebar count of missed calls not yet seen. */
export function CallsBadge({ relay }: { relay: RelayData }) {
  const connection = useSyncExternalStore(
    relay.subscribe,
    relay.snapshot,
    relay.snapshot,
  );
  const session =
    connection.status === "ready" && connection.session.viewer
      ? connection.session
      : undefined;
  const state = useCalls(session);
  const seen = useSeen(connection.scope ?? "");
  const now = useMinute();
  const count = session?.viewer
    ? unseenMissed(state.calls, session.viewer, seen, now).length
    : 0;
  return (
    <CountBadge
      count={count}
      label={`${count} missed ${count === 1 ? "call" : "calls"}`}
    />
  );
}

/** Missed calls first, then the last 14 days of calls (design section 12). */
export function CallsPage({
  relay,
  navigator,
  notices,
}: {
  relay: RelayData;
  navigator: Navigation;
  notices(): Notices | undefined;
}) {
  const connection = useSyncExternalStore(
    relay.subscribe,
    relay.snapshot,
    relay.snapshot,
  );
  const session =
    connection.status === "ready" && connection.session.viewer
      ? connection.session
      : undefined;
  const scope = connection.scope ?? "";
  return (
    <div className="h-full min-h-0">
      <FullPageSurface aria-label="Calls">
        <div data-buzz-ui="" className={styles.page}>
          <PanelHeader
            title={
              <PanelHeaderLabel
                title="Calls"
                icon={<PhoneIcon size="1rem" />}
              />
            }
          />
          {session ? (
            <CallList
              session={session}
              scope={scope}
              navigator={navigator}
              notices={notices}
            />
          ) : (
            <p role="status" className={styles.notice}>
              Calls are unavailable while the connection recovers.
            </p>
          )}
        </div>
      </FullPageSurface>
    </div>
  );
}

function CallList({
  session,
  scope,
  navigator,
  notices,
}: {
  session: RelaySession;
  scope: string;
  navigator: Navigation;
  notices(): Notices | undefined;
}) {
  const viewer = session.viewer ?? "";
  const state = useCalls(session);
  const now = useMinute();
  const name = useIdentityNames(session.names);
  const [busy, setBusy] = useState<string>();
  const profiles = useSyncExternalStore(
    session.profiles.subscribe,
    session.profiles.snapshot,
    session.profiles.snapshot,
  );
  const keys = [
    ...new Set(
      state.calls.flatMap((call) => [call.authorId, ...call.mentions]),
    ),
  ].join(",");
  useEffect(() => {
    if (keys)
      void session.profiles
        .ensure(keys.split(","), "background")
        .catch(() => {});
  }, [keys, session]);
  const isAgent = (key: string) => !!profiles.get(key)?.isAgent;
  const channels = new Map(
    session.channels.list().channels.map((channel) => [channel.id, channel]),
  );
  const missed = state.calls.filter((call) => missedFor(call, viewer, now));
  const others = state.calls.filter((call) => !missed.includes(call));
  // Shown here is seen: on opening, whenever the missed list changes while
  // the page is open, and on leaving it.
  const missedKey = missed.map((call) => call.id).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `missedKey` marks a change
  useEffect(() => {
    markSeen(scope);
    return () => markSeen(scope);
  }, [scope, missedKey]);
  const person = (key: string) =>
    name(key, profiles.get(key)?.name ?? "Someone");
  const where = (call: CallRecord) => {
    const channel = channels.get(call.channelId);
    if (!channel) return "a conversation";
    return channel.channelType === "dm"
      ? dmLabel(
          channel.members?.filter((member) => member !== viewer),
          profiles,
          name,
        )
      : channelText(channel);
  };
  const open = (call: CallRecord) => {
    try {
      void navigator.open(conversationTarget(scope, call.channelId));
    } catch {}
  };
  const callBack = async (call: CallRecord) => {
    setBusy(call.id);
    try {
      const dm = channels.get(call.channelId)?.channelType === "dm";
      const rung = dm
        ? (channels.get(call.channelId)?.members ?? []).filter(
            (key) => key !== viewer && !profiles.get(key)?.isAgent,
          )
        : [call.authorId];
      await placeCall(session, call.channelId, rung);
    } catch (error) {
      void notices()?.show({
        title: "Couldn’t call back",
        description: message(error),
      });
    } finally {
      setBusy(undefined);
    }
  };
  const describe = (call: CallRecord) => {
    const state = callState(call, Math.floor(now / 1000), isAgent);
    if (!state) return "";
    if (call.authorId === viewer) {
      const answered = state.rung.filter(
        (key) => state.state.get(key) === "joined",
      ).length;
      return `You called ${where(call)} · ${answered}/${state.rung.length} joined`;
    }
    const mine = state.state.get(viewer);
    return `${person(call.authorId)} called${
      channels.get(call.channelId)?.channelType === "dm"
        ? ""
        : ` in ${where(call)}`
    }${mine ? ` · ${STATE_LABEL[mine]}` : ""}`;
  };
  const row = (call: CallRecord, isMissed: boolean) => (
    <li key={call.id} className={styles.callRow}>
      <div className={styles.callBody}>
        <span className="text-label-sm text-standard">
          {isMissed
            ? `Missed video call from ${person(call.authorId)}`
            : describe(call)}
        </span>
        <span className="text-caption text-subtle">
          {isMissed && channels.get(call.channelId)?.channelType !== "dm"
            ? `In ${where(call)} · `
            : ""}
          {relativeTimestamp(call.createdAt)}
        </span>
      </div>
      <div className={styles.callActions}>
        {isMissed
          ? // Placing a call needs the desktop app.
            isTauri() && (
              <Button
                size="caption"
                variant="primary"
                loading={busy === call.id}
                onClick={() => void callBack(call)}
              >
                Call back
              </Button>
            )
          : !callState(call, Math.floor(now / 1000))?.ended && (
              <Button size="caption" onClick={() => joinCall(session, call)}>
                Join
              </Button>
            )}
        <Button size="caption" variant="link" onClick={() => open(call)}>
          Go to conversation
        </Button>
      </div>
    </li>
  );
  return (
    <div className={styles.scroll}>
      {state.status === "error" && (
        <p role="alert" className={styles.notice}>
          {state.error ?? "Calls could not be loaded."}
        </p>
      )}
      {missed.length > 0 && (
        <>
          <h3 className={`text-label-sm ${styles.heading}`}>Missed</h3>
          <ul className={styles.list}>
            {missed.map((call) => row(call, true))}
          </ul>
        </>
      )}
      <h3 className={`text-label-sm ${styles.heading}`}>Last 14 days</h3>
      {others.length ? (
        <ul className={styles.list}>
          {others.map((call) => row(call, false))}
        </ul>
      ) : (
        <p className={styles.notice}>
          {state.status === "ready"
            ? "No calls in the last 14 days."
            : "Loading calls…"}
        </p>
      )}
    </div>
  );
}
