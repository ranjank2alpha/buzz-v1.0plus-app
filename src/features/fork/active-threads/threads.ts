import type { EventData } from "../../relay/events";
import { foldMessages } from "../../relay/fold";
import { tombstoned } from "../file-versions/files";

/** Messages, diffs, edits, author deletions, moderation deletions and the
 * relay's 40099 tombstones: what a thread's replies and its first message
 * are folded from. */
export const THREAD_READ_KINDS = [9, 40002, 40008, 40003, 5, 9005, 40099];

export type ActiveThread = Readonly<{
  rootId: string;
  rootAuthor: string;
  rootContent: string;
  rootAt: number;
  replies: number;
  lastReplyAt: number;
  lastReplyMs: number;
  lastReplyBy: string;
  /** Reply authors, most recent first, without repeats. */
  repliers: readonly string[];
}>;

/**
 * A channel's threads, the one with the latest reply first. A thread is a
 * first message with at least one reply that is not deleted. Edits and
 * deletions follow 1.0's own fold, as the channel shows them.
 */
export function activeThreads(
  channelId: string,
  events: readonly EventData[],
): ActiveThread[] {
  const deleted = tombstoned(events);
  const rows = foldMessages(channelId, "", events, {
    includeReplies: true,
    collapseHuddles: false,
  }).filter((row) => !deleted.has(row.id));
  const roots = new Map(
    rows.filter((row) => !row.threadRootId).map((row) => [row.id, row]),
  );
  const byRoot = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!row.threadRootId || !roots.has(row.threadRootId)) continue;
    const list = byRoot.get(row.threadRootId) ?? [];
    list.push(row);
    byRoot.set(row.threadRootId, list);
  }
  const threads: ActiveThread[] = [];
  for (const [rootId, replies] of byRoot) {
    const root = roots.get(rootId);
    const ms = (row: (typeof rows)[number]) =>
      row.createdAtMs ?? row.createdAt * 1000;
    replies.sort((a, b) => ms(b) - ms(a) || b.id.localeCompare(a.id));
    const last = replies[0];
    if (!root || !last) continue;
    threads.push({
      rootId,
      rootAuthor: root.authorId,
      rootContent: root.content,
      rootAt: root.createdAt,
      replies: replies.length,
      lastReplyAt: last.createdAt,
      lastReplyMs: ms(last),
      lastReplyBy: last.authorId,
      repliers: [...new Set(replies.map((row) => row.authorId))],
    });
  }
  return threads.sort(
    (a, b) => b.lastReplyMs - a.lastReplyMs || b.rootId.localeCompare(a.rootId),
  );
}
