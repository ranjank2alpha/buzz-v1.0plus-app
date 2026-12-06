import { useEffect, useState } from "react";
import { messagePreviewText } from "../../features/conversation/message-preview-text";
import { useActiveThreads } from "../../features/fork/active-threads/store";
import type { ActiveThread } from "../../features/fork/active-threads/threads";
import { useChannelIdentityNames } from "../../features/identity-names/react";
import type { RelaySession } from "../../features/relay/session";
import { relativeTimestamp } from "../../shared/relative-timestamp";
import { Button } from "../../shared/design-system/ui/Button";
import styles from "./ActiveThreads.module.css";

/** Re-renders each minute, so "5 minutes ago" stays true. */
function useMinute() {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** One row per thread in the channel, the latest reply first. A row opens
 * its thread. */
export function ActiveThreadsPanel({
  session,
  channelId,
  openThread,
}: {
  session: RelaySession;
  channelId: string;
  openThread(rootId: string): void;
}) {
  const state = useActiveThreads(session, channelId);
  const name = useChannelIdentityNames(session, channelId);
  const now = useMinute();
  if (state.status !== "ready")
    return (
      <div className={styles.panel}>
        <p role="status" className={styles.meta}>
          {state.status === "error"
            ? (state.error ?? "Threads could not be loaded.")
            : "Loading threads…"}
        </p>
      </div>
    );
  const row = (thread: ActiveThread) => {
    const text = messagePreviewText(thread.rootContent) || "Attachment";
    return (
      <li key={thread.rootId} className={styles.row}>
        <Button
          size="text"
          variant="link"
          onClick={() => openThread(thread.rootId)}
        >
          <span className={styles.title}>{text}</span>
        </Button>
        <div className={styles.meta}>
          {name(thread.rootAuthor, "Someone")} · {thread.replies}{" "}
          {thread.replies === 1 ? "reply" : "replies"} · last by{" "}
          {name(thread.lastReplyBy, "Someone")}{" "}
          {relativeTimestamp(thread.lastReplyAt, now)}
        </div>
      </li>
    );
  };
  return (
    <div className={styles.panel}>
      {state.threads.length ? (
        <ul className={styles.list} aria-label="Active threads">
          {state.threads.map(row)}
        </ul>
      ) : (
        <p className={styles.meta}>No threads in this channel yet.</p>
      )}
    </div>
  );
}
