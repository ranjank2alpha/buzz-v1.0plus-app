import { isTauri } from "@tauri-apps/api/core";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { DECLINED } from "../../features/fork/calls/call";
import {
  type CallRecord,
  ringingFor,
  useCalls,
} from "../../features/fork/calls/store";
import { conversationTarget } from "../../features/channel-navigation/routes";
import { channelText } from "../../features/channels/channel-icon";
import { HUDDLE_RING } from "../../features/huddle/ring";
import { useIdentityNames } from "../../features/identity-names/react";
import type { Navigation } from "../../features/navigation/controller";
import type { RelayData } from "../../features/relay/service";
import type { RelaySession } from "../../features/relay/session";
import { avatarMedia } from "../../shared/avatar-source";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { Button } from "../../shared/design-system/ui/Button";
import { joinCall, reactAsync } from "./CallCard";
import styles from "./Calls.module.css";

export const QUICK_REPLIES = [
  "Can't talk now",
  "Call you in 10 minutes",
] as const;

/** Plays Buzz's huddle ring while mounted, as Huddles do: each clip, then a
 * second's pause. */
function useRing(on: boolean) {
  useEffect(() => {
    if (!on || typeof Audio === "undefined") return;
    const audio = new Audio(HUDDLE_RING);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const play = () => {
      if (stopped) return;
      audio.currentTime = 0;
      void Promise.resolve(audio.play()).catch(() => {});
    };
    const ended = () => {
      if (!stopped) timer = setTimeout(play, 1000);
    };
    audio.addEventListener("ended", ended);
    play();
    return () => {
      stopped = true;
      clearTimeout(timer);
      audio.removeEventListener("ended", ended);
      audio.pause();
    };
  }, [on]);
}

/** Shows the main window again when a call rings while it is minimised or
 * hidden. Both calls are allowed to the main window and do nothing when it
 * is already shown; neither asks for focus. */
async function surface() {
  if (!isTauri()) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const window = getCurrentWindow();
  await window.show();
  await window.unminimize();
}

/** Mounted for the whole app: rings for a call that names the viewer
 * (design section 12). */
export function RingOverlay({
  relay,
  navigator,
}: {
  relay: RelayData;
  navigator: Navigation;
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
  return session ? (
    <Ringer
      key={`${connection.scope}:${connection.generation}`}
      session={session}
      scope={connection.scope ?? ""}
      navigator={navigator}
    />
  ) : null;
}

function Ringer({
  session,
  scope,
  navigator,
}: {
  session: RelaySession;
  scope: string;
  navigator: Navigation;
}) {
  const viewer = session.viewer ?? "";
  const state = useCalls(session);
  const [now, setNow] = useState(() => Date.now());
  // Handled here, by Join or Decline, before the relay echoes the reaction.
  const [handled, setHandled] = useState<ReadonlySet<string>>(new Set());
  const [declined, setDeclined] = useState<CallRecord>();
  const ringing = useMemo(
    () =>
      state.calls.find(
        (call) => !handled.has(call.id) && ringingFor(call, viewer, now),
      ),
    [state, handled, viewer, now],
  );
  const recent = state.calls.some(
    (call) => call.heardAt !== undefined && now - call.heardAt < 60_000,
  );
  useEffect(() => {
    if (!recent && !ringing) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [recent, ringing]);
  useEffect(() => {
    if (ringing) void surface().catch(() => {});
  }, [ringing]);
  useRing(!!ringing);
  const name = useIdentityNames(session.names);
  const profiles = useSyncExternalStore(
    session.profiles.subscribe,
    session.profiles.snapshot,
    session.profiles.snapshot,
  );
  useEffect(() => {
    if (ringing)
      void session.profiles
        .ensure([ringing.authorId], "background")
        .catch(() => {});
  }, [ringing, session]);
  const openConversation = (call: CallRecord) => {
    try {
      void navigator.open(conversationTarget(scope, call.channelId));
    } catch {}
  };
  const handle = (call: CallRecord) =>
    setHandled((value) => new Set([...value, call.id]));
  const closeReplies = useCallback(() => setDeclined(undefined), []);
  // A ringing call comes before the replies to one just declined.
  if (!ringing)
    return declined ? (
      <QuickReplies call={declined} session={session} close={closeReplies} />
    ) : null;
  const profile = profiles.get(ringing.authorId);
  const caller = name(ringing.authorId, profile?.name ?? "Someone");
  const channel = session.channels
    .list()
    .channels.find((item) => item.id === ringing.channelId);
  const where =
    !channel || channel.channelType === "dm"
      ? ""
      : ` in ${channelText(channel)}`;
  return (
    <section
      className={styles.ring}
      role="alertdialog"
      aria-label={`Video call from ${caller}`}
    >
      <p className="sr-only" aria-live="assertive">
        Video call from {caller}
        {where}
      </p>
      <div className={styles.ringAvatar}>
        <Avatar
          size="fill"
          alt=""
          fallback={caller}
          src={avatarMedia(profile?.picture, session.media)}
        />
      </div>
      <div className={styles.ringBody}>
        <strong className="text-label">{caller}</strong>
        <span className="text-caption text-subtle">Video call{where}</span>
      </div>
      <div className={styles.ringActions}>
        <Button
          variant="primary"
          onClick={() => {
            handle(ringing);
            joinCall(session, ringing);
          }}
        >
          Join
        </Button>
        <Button
          onClick={() => {
            const call = ringing;
            handle(call);
            setDeclined(call);
            // A refused or offline decline opens the conversation instead.
            void reactAsync(session, call.id, DECLINED).catch(() => {
              setDeclined(undefined);
              openConversation(call);
            });
          }}
        >
          Decline
        </Button>
      </div>
    </section>
  );
}

/** After Decline: two optional replies, posted as the viewer's message in
 * the DM or the call's thread. */
function QuickReplies({
  call,
  session,
  close,
}: {
  call: CallRecord;
  session: RelaySession;
  close(): void;
}) {
  useEffect(() => {
    const timer = setTimeout(close, 15_000);
    return () => clearTimeout(timer);
  }, [close]);
  const dm =
    session.channels.list().channels.find((item) => item.id === call.channelId)
      ?.channelType === "dm";
  const send = (text: string) => {
    try {
      const sent = dm
        ? session.messages.send(call.channelId, text)
        : session.messages.reply(call.channelId, call.rootId ?? call.id, text);
      void Promise.resolve(sent).catch(() => {});
    } catch {}
    close();
  };
  return (
    <section className={styles.ring} aria-label="Reply to the caller">
      <div className={styles.ringBody}>
        <strong className="text-label">Declined</strong>
        <span className="text-caption text-subtle">Send a reply?</span>
      </div>
      <div className={styles.ringActions}>
        {QUICK_REPLIES.map((text) => (
          <Button key={text} onClick={() => send(text)}>
            {text}
          </Button>
        ))}
        <Button variant="quiet" onClick={close}>
          No reply
        </Button>
      </div>
    </section>
  );
}
