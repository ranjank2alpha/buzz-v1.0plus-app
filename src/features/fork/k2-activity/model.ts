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
import { isCallContent, JOINED } from "../calls/call";

export type ActivityTab = "all" | "mentions" | "threads" | "dms" | "channels";
export const ACTIVITY_TABS: readonly Readonly<{
  id: ActivityTab;
  label: string;
}>[] = [
  { id: "all", label: "All" },
  { id: "mentions", label: "Mentions" },
  { id: "threads", label: "Threads" },
  { id: "dms", label: "DMs" },
  { id: "channels", label: "New channels" },
];

export type ActivityRow = Readonly<{
  key: string;
  kind: "mention" | "thread" | "dm" | "channel" | "waiting";
  channelId: string;
  /** The thread a reply or thread row belongs to. */
  rootId?: string | undefined;
  /** The message a click opens: the newest one the row counts. */
  messageId: string;
  authorId: string;
  workflowOwnerId?: string | undefined;
  content: string;
  /** The thread's first message, for thread rows; a new channel's
   * description. */
  rootContent?: string | undefined;
  createdAt: number;
  /** Messages the row counts in the window. */
  count: number;
  unread: boolean;
  /** A mention of the viewer is among the row's messages. */
  mentionsYou: boolean;
  /** A New channels row for a channel the viewer has not joined. */
  joinable: boolean;
  /** A message the row counts names the viewer and is not answered
   * (design section 11). */
  waitingOnYou: boolean;
  /** A "waiting" row: people the viewer named who have not answered. */
  waitingOn: readonly string[];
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
  /** Channel creations in the window, by channel id. */
  created: ReadonlyMap<string, RelayEvent>;
  /** Open channels the viewer can join, as the relay's directory lists them. */
  directory: readonly Pick<
    ChannelSummary,
    "id" | "name" | "description" | "channelType" | "archived"
  >[];
  read(event: RelayEvent, rootId?: string): K2Read;
  followChoice(channelId: string, rootId: string): boolean | undefined;
  /** An agent, by its profile; an unknown profile is a person. */
  isAgent(pubkey: string): boolean;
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

type Counted = Readonly<{
  row: ChannelMessage;
  read: K2Read;
  here: boolean;
  /** Names the viewer and is not answered. */
  waiting: boolean;
}>;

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
    joinable: false,
    waitingOnYou: messages.some(({ waiting }) => waiting),
    waitingOn: [],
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
  const waitingRows: ActivityRow[] = [];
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
    const dm = channel.channelType === "dm";
    const people = (channel.members ?? []).filter(
      (key) => key !== viewer && !input.isAgent(key),
    );
    const oneToOne = dm && people.length === 1;
    const tagged = (row: ChannelMessage, key: string) =>
      !!byId
        .get(row.id)
        ?.tags.some(([name, value]) => name === "p" && value === key);
    const ms = (row: ChannelMessage) => row.createdAtMs ?? row.createdAt * 1000;
    /** `person` answered `row`: a later message of theirs in its thread or
     * DM (for a top-level channel message, a reply in its thread or a later
     * top-level message naming its author), or their ✅ on it. */
    const answered = (person: string, row: ChannelMessage) =>
      row.reactions.some(
        (reaction) =>
          reaction.content === JOINED &&
          reaction.events.some((event) => event.authorId === person),
      ) ||
      rows.some(
        (later) =>
          later.authorId === person &&
          later.id !== row.id &&
          ms(later) >= ms(row) &&
          (dm ||
            (row.threadRootId
              ? later.threadRootId === row.threadRootId
              : later.threadRootId === row.id ||
                (!later.threadRootId && tagged(later, row.authorId)))),
      );
    const counted = (row: ChannelMessage): Counted | undefined => {
      const event = byId.get(row.id);
      if (!event || row.createdAt < since || !input.events.has(row.id))
        return undefined;
      const read = input.read(event, row.threadRootId);
      if (read.own || read.quiet) return undefined;
      // Names the viewer: a direct mention, or any message in a one-to-one DM.
      const names = oneToOne || (read.mentioned && tagged(row, viewer));
      const waiting =
        names &&
        !input.isAgent(row.authorId) &&
        !isCallContent(row.content) &&
        !answered(viewer, row);
      return {
        row,
        read,
        here: mentionScopeOf(event.tags) === "here",
        waiting,
      };
    };
    // The viewer's own messages that name people who have not answered.
    for (const row of rows) {
      if (row.authorId !== viewer || row.createdAt < since) continue;
      const event = byId.get(row.id);
      if (!event || !input.events.has(row.id) || isCallContent(row.content))
        continue;
      if (input.read(event, row.threadRootId).quiet) continue;
      const named = [
        ...new Set(
          event.tags.flatMap(([name, value]) =>
            name === "p" &&
            value &&
            value !== viewer &&
            !input.isAgent(value) &&
            (channel.members ?? []).includes(value)
              ? [value]
              : [],
          ),
        ),
      ];
      const pending = named.filter((person) => !answered(person, row));
      if (!pending.length) continue;
      waitingRows.push(
        Object.freeze({
          key: `waiting:${row.id}`,
          kind: "waiting" as const,
          channelId,
          rootId: row.threadRootId,
          messageId: row.id,
          authorId: viewer,
          content: row.content,
          createdAt: row.createdAt,
          count: 1,
          unread: false,
          mentionsYou: false,
          joinable: false,
          waitingOnYou: false,
          waitingOn: pending,
        }),
      );
    }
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
              waitingOnYou:
                rootItem.waiting || visible.some(({ waiting }) => waiting),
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
  }
  // In All, a mention inside a listed thread or DM folds into that row.
  const listedThread = new Set(
    threads.map((row) => `${row.channelId}:${row.rootId}`),
  );
  const loose = mentions.filter(
    (row) =>
      !shown.has(row.messageId) &&
      !listedThread.has(`${row.channelId}:${row.rootId ?? row.messageId}`),
  );
  const channelRows = newChannels(input, channelById);
  return Object.freeze({
    mentions: newest(mentions),
    threads: newest(threads),
    dms: newest(dms),
    channels: channelRows,
    all: newest([...dms, ...threads, ...loose, ...waitingRows, ...channelRows]),
  });
}

/** Stream and forum channels created in the window: the viewer's, and open
 * ones not joined yet. Opening a row opens the channel, which offers Join. */
function newChannels(
  input: ActivityInput,
  mine: ReadonlyMap<string, ChannelSummary>,
): ActivityRow[] {
  const { since, viewer } = input;
  const listed = (type: ChannelSummary["channelType"]) =>
    type !== "dm" && type !== "solo" && type !== "system";
  const open = new Map(input.directory.map((channel) => [channel.id, channel]));
  const rows = new Map<string, ActivityRow>();
  const add = (
    channelId: string,
    channel: Pick<
      ChannelSummary,
      "name" | "description" | "channelType" | "archived"
    > & {
      huddle?: true | undefined;
    },
    creator: string | undefined,
    createdAt: number | undefined,
    joinable: boolean,
  ) => {
    if (createdAt === undefined || createdAt < since || rows.has(channelId))
      return;
    if (!listed(channel.channelType) || channel.archived || channel.huddle)
      return;
    if (creator === viewer) return;
    rows.set(
      channelId,
      Object.freeze({
        key: `channel:${channelId}`,
        kind: "channel" as const,
        channelId,
        messageId: "",
        authorId: creator ?? "",
        content: channel.name,
        rootContent: channel.description,
        createdAt,
        count: 0,
        unread: joinable,
        mentionsYou: false,
        joinable,
        waitingOnYou: false,
        waitingOn: [],
      }),
    );
  };
  for (const [channelId, channel] of mine) {
    const creation = input.created.get(channelId);
    add(
      channelId,
      channel,
      channel.creator ?? creation?.pubkey,
      channel.createdAt ?? creation?.created_at,
      false,
    );
  }
  // Open channels the session already discovered, with their creation.
  for (const channel of input.channels) {
    if (mine.has(channel.id) || channel.cached || channel.private) continue;
    const creation = input.created.get(channel.id);
    add(
      channel.id,
      channel,
      channel.creator ?? creation?.pubkey,
      channel.createdAt ?? creation?.created_at,
      true,
    );
  }
  for (const [channelId, creation] of input.created) {
    const channel = open.get(channelId);
    if (channel && !mine.has(channelId))
      add(channelId, channel, creation.pubkey, creation.created_at, true);
  }
  return newest([...rows.values()]);
}
