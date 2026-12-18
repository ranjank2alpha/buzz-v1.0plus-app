import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  callLink,
  callState,
  ENDED,
  JOINED,
  STATE_LABEL,
} from "../../features/fork/calls/call";
import { useIdentityNames } from "../../features/identity-names/react";
import type { ChannelMessage } from "../../features/relay/contracts";
import type { RelayData } from "../../features/relay/service";
import type { RelaySession } from "../../features/relay/session";
import { Button } from "../../shared/design-system/ui/Button";
import styles from "./Calls.module.css";

/** Opens a link outside Buzz: the system browser on desktop. */
export async function openOutside(url: string) {
  if (isTauri()) await invoke("plugin:opener|open_url", { url });
  else window.open(url, "_blank", "noopener,noreferrer");
}

/** Reacts; settles when the relay accepts it, rejects on any refusal. */
export async function reactAsync(
  session: RelaySession,
  messageId: string,
  content: string,
) {
  await session.messages.react(messageId, content);
}

/** Reacts once, best effort: a failure is not retried (read-only channel,
 * message not loaded). */
export function reactOnce(
  session: RelaySession,
  messageId: string,
  content: string,
) {
  void reactAsync(session, messageId, content).catch(() => {});
}

/** The viewer already reacted `content` on the call. */
const reacted = (
  call: Pick<ChannelMessage, "reactions">,
  viewer: string,
  content: string,
) =>
  call.reactions.some(
    (reaction) =>
      reaction.content === content &&
      reaction.events.some((event) => event.authorId === viewer),
  );

/** Joins a call: the Meet opens first, then ✅ if the viewer was rung and
 * has not joined already. */
export function joinCall(
  session: RelaySession,
  call: Pick<
    ChannelMessage,
    "id" | "content" | "mentions" | "authorId" | "reactions"
  >,
) {
  const link = callLink(call.content);
  if (!link) return;
  void openOutside(link).catch(() => {});
  const viewer = session.viewer;
  if (
    viewer &&
    viewer !== call.authorId &&
    call.mentions.includes(viewer) &&
    !reacted(call, viewer, JOINED)
  )
    reactOnce(session, call.id, JOINED);
}

const noSubscribe = () => () => {};
const NO_PROFILES = new Map<string, never>();
const noProfiles = () => NO_PROFILES;

/** Unix seconds, re-read every `every` ms (0: never). */
export function useNow(every: number) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!every) return;
    const timer = setInterval(
      () => setNow(Math.floor(Date.now() / 1000)),
      every,
    );
    return () => clearInterval(timer);
  }, [every]);
  return Math.max(now, Math.floor(Date.now() / 1000));
}

/** A call message drawn as a call (design section 12). */
export function CallCard({
  message,
  relay,
}: {
  message: ChannelMessage;
  relay: RelayData;
}) {
  const connection = useSyncExternalStore(
    relay.subscribe,
    relay.snapshot,
    relay.snapshot,
  );
  const session =
    connection.status === "ready" ? connection.session : undefined;
  const name = useIdentityNames(session?.names);
  const profiles = useSyncExternalStore(
    session?.profiles.subscribe ?? noSubscribe,
    session?.profiles.snapshot ?? noProfiles,
    session?.profiles.snapshot ?? noProfiles,
  );
  useEffect(() => {
    void session?.profiles
      .ensure([...new Set(message.mentions)], "background")
      .catch(() => {});
  }, [session, message.mentions]);
  const [ending, setEnding] = useState(false);
  // Every second while someone is ringing; every minute until the call ends.
  const first = callState(message, Math.floor(Date.now() / 1000));
  const ringingNow = !!first && [...first.state.values()].includes("ringing");
  const now = useNow(ringingNow ? 1000 : first?.ended ? 0 : 60_000);
  const state = callState(message, now, (key) => !!profiles.get(key)?.isAgent);
  if (!state) return null;
  const viewer = session?.viewer;
  const label = (key: string) =>
    name(key, profiles.get(key)?.name ?? "Someone");
  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <strong className="text-label">Video call</strong>
        {state.ended ? (
          <span className="text-caption text-subtle">Ended</span>
        ) : (
          <>
            <Button
              size="caption"
              variant="primary"
              disabled={!session}
              onClick={() => session && joinCall(session, message)}
            >
              Join
            </Button>
            {session && viewer === state.caller && (
              <Button
                size="caption"
                disabled={ending}
                onClick={() => {
                  setEnding(true);
                  reactOnce(session, message.id, ENDED);
                }}
              >
                End call
              </Button>
            )}
          </>
        )}
      </div>
      {state.rung.length > 0 && (
        <ul className={styles.people} aria-label="People rung">
          {state.rung.map((key) => (
            <li key={key} className="text-caption">
              {label(key)}
              <span className="text-subtle">
                {" "}
                · {STATE_LABEL[state.state.get(key) ?? "no-answer"]}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
