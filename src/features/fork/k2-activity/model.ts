/**
 * Fork (K2 Activity, docs/designs/fork-ports-1.0.md section 9): the rows of
 * each tab, from the window store's events. Pure: the page supplies read
 * marks, follows, mutes and channel names.
 */
import type { ChannelMessage, ChannelSummary } from "../../relay/contracts";
import type { RelayEvent } from "../../relay/events";
import { foldMessages } from "../../relay/fold";
import type { K2Read } from "../../relay/unread";
import { mentionScopeOf } from "../mention-scope";
import { tombstoned, type FoldAuthors } from "../file-versions/files";
import { windowChannels } from "../activity-window/channels";

export type ActivityTab = "all" | "mentions" | "threads" | "dms" | "new";
export const ACTIVITY_TABS: readonly Readonly<{
  id: ActivityTab;
  label: string;
}>[] = [
  { id: "all", label: "All" },
  { id: "mentions", label: "Mentions" },
  { id: "threads", label: "Threads" },
  { id: "dms", label: "DMs" },
  { id: "new", label: "New threads" },
];

export type ActivityRow = Readonly<{
  key: string;
  kind: "mention" | "thread" | "dm" | "new";
  channelId: string;
  /** The thread a reply or thread row belongs to. */
  rootId?: string | undefined;
  /** The message a click opens: the newest one the row counts. */
  messageId: string;
  authorId: string;
  workflowOwnerId?: string | undefined;
  content: string;
  /** The thread's first message, for thread and new-thread rows. */
  rootContent?: string | undefined;
  createdAt: number;
  /** Messages the row counts in the window. */
  count: number;
  unread: boolean;
  /** A mention of the viewer is among the row's messages. */
  mentionsYou: boolean;
  /** A New threads row in a muted channel. */
  muted: boolean;
}>;

export type ActivityInput = Readonly<{
  viewer: string;
  /** Unix seconds: rows count messages from here on. */
  since: number;
  events: ReadonlyMap<string, RelayEvent>;
  roots: ReadonlyMap<string, RelayEvent>;
  /** Roots of threads the viewer replied in. */
  joined: ReadonlySet<string>;
  channels: readonly ChannelSummary[];
  muted: ReadonlySet<string>;
  read(event: RelayEvent, rootId?: string): K2Read;
  followChoice(channelId: string, rootId: string): boolean | undefined;
  authors: FoldAuthors;
}>;

export type ActivityLists = Readonly<
  Record<ActivityTab, readonly ActivityRow[]>
>;

const channelOf = (event: RelayEvent) => {
  const tags = event.tags.filter(([name]) => name === "h");
  return tags.length === 1 ? tags[0]?.[1] : undefined;
};

const newest = (rows: readonly ActivityRow[]) =>
  [...rows].sort(
    (a, b) => b.createdAt - a.createdAt || a.key.localeCompare(b.key),
  );

type Counted = Readonly<{ row: ChannelMessage; read: K2Read; here: boolean }>;

/** One row from a conversation's counted messages, newest first. */
function rowOf(
  key: string,
  kind: ActivityRow["kind"],
  messages: readonly Counted[],
  extra: Partial<ActivityRow> = {},
): ActivityRow {
  const latest = messages[0] as Counted;
  return Object.freeze({
    key,
    kind,
    channelId: latest.row.channelId,
    rootId: latest.row.threadRootId,
    messageId: latest.row.id,
    authorId: latest.row.authorId,
    workflowOwnerId: latest.row.workflowOwnerId,
    content: latest.row.content,
    createdAt: latest.row.createdAt,
    count: messages.length,
    unread: messages.some(({ read }) => read.unread),
    mentionsYou: messages.some(({ read }) => read.mentioned),
    muted: false,
    ...extra,
  });
}

export function activityLists(input: ActivityInput): ActivityLists {
  const { viewer, since, channels, muted } = input;
  const byChannel = new Map<string, RelayEvent[]>();
  // One event once, a window event over an old root's copy.
  const all = new Map([...input.roots, ...input.events]);
  for (const event of all.values()) {
    const channel = channelOf(event);
    if (!channel) continue;
    const list = byChannel.get(channel) ?? [];
    list.push(event);
    byChannel.set(channel, list);
  }
  // Only the viewer's current conversations: one left drops out.
  const channelById = new Map(
    windowChannels(channels, viewer).map((channel) => [channel.id, channel]),
  );
  const mentions: ActivityRow[] = [];
  const threads: ActivityRow[] = [];
  const dms: ActivityRow[] = [];
  const started: ActivityRow[] = [];
  /** Messages a thread or DM row already shows, by id. */
  const shown = new Set<string>();
  for (const [channelId, list] of byChannel) {
    const channel = channelById.get(channelId);
    if (!channel) continue;
    const byId = new Map(list.map((event) => [event.id, event]));
    const deleted = tombstoned(list);
    const rows = foldMessages(
      channelId,
      input.authors.relayAuthor ?? "",
      list,
      {
        includeReplies: true,
        signingAuthority: input.authors.workflowAuthority,
        agentOwner: input.authors.profiles?.owner,
      },
    ).filter(
      (row) =>
        !deleted.has(row.id) &&
        !row.membership &&
        !row.forward &&
        !row.huddle &&
        !row.sentFromThread,
    );
    const rowById = new Map(rows.map((row) => [row.id, row]));
    const counted = (row: ChannelMessage): Counted | undefined => {
      const event = byId.get(row.id);
      if (!event || row.createdAt < since || !input.events.has(row.id))
        return undefined;
      const read = input.read(event, row.threadRootId);
      if (read.own || read.quiet) return undefined;
      return { row, read, here: mentionScopeOf(event.tags) === "here" };
    };
    const dm = channel.channelType === "dm";
    const isMuted = !dm && muted.has(channelId);
    // A mention that passes a mute: never `@here`.
    const passes = (item: Counted) => !isMuted || item.read.mentioned;
    const messages = rows
      .map(counted)
      .filter((item): item is Counted => !!item)
      .sort(
        (a, b) =>
          b.row.createdAt - a.row.createdAt || a.row.id.localeCompare(b.row.id),
      );
    if (dm) {
      if (messages.length) {
        dms.push(rowOf(`dm:${channelId}`, "dm", messages));
        for (const item of messages) shown.add(item.row.id);
      }
      continue;
    }
    for (const item of messages)
      if ((item.read.mentioned || item.here) && passes(item))
        mentions.push(rowOf(`mention:${item.row.id}`, "mention", [item]));
    // Threads: replies grouped by root.
    const replies = new Map<string, Counted[]>();
    for (const item of messages) {
      const rootId = item.row.threadRootId;
      if (!rootId) continue;
      const group = replies.get(rootId) ?? [];
      group.push(item);
      replies.set(rootId, group);
    }
    // Every reply in the window but agent coordination, the viewer's
    // included, for reply counts.
    const allReplies = new Map<string, ChannelMessage[]>();
    for (const row of rows) {
      if (!row.threadRootId || row.createdAt < since) continue;
      const event = byId.get(row.id);
      if (!event || input.read(event, row.threadRootId).quiet) continue;
      const group = allReplies.get(row.threadRootId) ?? [];
      group.push(row);
      allReplies.set(row.threadRootId, group);
    }
    const countedById = new Map(messages.map((item) => [item.row.id, item]));
    for (const [rootId, group] of replies) {
      const root = rowById.get(rootId);
      // The root itself, when it is in the window: its mention or unread
      // state belongs to the thread's row.
      const rootItem = countedById.get(rootId);
      const rootAuthor = root?.authorId ?? input.roots.get(rootId)?.pubkey;
      const follows =
        input.followChoice(channelId, rootId) ??
        (rootAuthor === viewer || input.joined.has(rootId));
      if (!follows) continue;
      const visible = group.filter(passes);
      if (!visible.length) continue;
      const rootFlags =
        rootItem && passes(rootItem)
          ? {
              unread:
                rootItem.read.unread || visible.some(({ read }) => read.unread),
              mentionsYou:
                rootItem.read.mentioned ||
                visible.some(({ read }) => read.mentioned),
            }
          : {};
      threads.push(
        rowOf(`thread:${channelId}:${rootId}`, "thread", visible, {
          rootId,
          rootContent: root?.content,
          ...rootFlags,
        }),
      );
      for (const item of visible) shown.add(item.row.id);
    }
    // New threads: roots in the window with at least one reply.
    for (const root of rows) {
      if (root.threadRootId || root.createdAt < since) continue;
      const all = allReplies.get(root.id);
      if (!all?.length) continue;
      const event = byId.get(root.id);
      if (!event) continue;
      const rootRead = input.read(event);
      if (rootRead.quiet) continue;
      // A thread with no reply from someone else is not news; its latest
      // reply from someone else is what the row shows.
      const others = replies.get(root.id) ?? [];
      const latestItem = others[0];
      if (!latestItem) continue;
      const latest = latestItem.row;
      const countedReplies = others.filter(passes);
      started.push(
        Object.freeze({
          key: `new:${channelId}:${root.id}`,
          kind: "new" as const,
          channelId,
          rootId: root.id,
          messageId: latest.id,
          authorId: latest.authorId,
          workflowOwnerId: latest.workflowOwnerId,
          content: latest.content,
          rootContent: root.content,
          createdAt: latest.createdAt,
          count: all.length,
          unread:
            rootRead.unread || countedReplies.some(({ read }) => read.unread),
          mentionsYou:
            rootRead.mentioned ||
            countedReplies.some(({ read }) => read.mentioned),
          muted: isMuted,
        }),
      );
    }
  }
  const followed = new Set(threads.map((row) => row.key.slice(7)));
  const fresh = started.filter(
    (row) => !followed.has(`${row.channelId}:${row.rootId}`),
  );
  const freshShown = fresh.filter((row) => !row.muted);
  // In All, a mention inside a listed conversation folds into that row.
  const listedThread = new Set(
    [...threads, ...freshShown].map((row) => `${row.channelId}:${row.rootId}`),
  );
  const loose = mentions.filter(
    (row) =>
      !shown.has(row.messageId) &&
      !listedThread.has(`${row.channelId}:${row.rootId ?? row.messageId}`),
  );
  const sortedNew = [
    ...newest(started.filter((row) => !row.muted)),
    ...newest(started.filter((row) => row.muted)),
  ];
  return Object.freeze({
    mentions: newest(mentions),
    threads: newest(threads),
    dms: newest(dms),
    new: sortedNew,
    all: newest([...dms, ...threads, ...freshShown, ...loose]),
  });
}
