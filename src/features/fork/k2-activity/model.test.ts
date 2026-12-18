import { describe, expect, it } from "vitest";
import type { ChannelSummary } from "../../relay/contracts";
import type { RelayEvent } from "../../relay/events";
import type { K2Read } from "../../relay/unread";
import { activityLists, type ActivityInput } from "./model";

const viewer = "f".repeat(64);
const alice = "a".repeat(64);
const bob = "b".repeat(64);
const SINCE = 1000;
let next = 1;
const id = () => (next++).toString(16).padStart(64, "0");

const channel = (
  channelId: string,
  extra: Partial<ChannelSummary> = {},
): ChannelSummary =>
  ({
    id: channelId,
    name: channelId,
    members: [viewer, alice, bob],
    ...extra,
  }) as unknown as ChannelSummary;

function msg(
  channelId: string,
  at: number,
  {
    author = alice,
    root,
    tags = [],
    content = "hello",
  }: {
    author?: string;
    root?: RelayEvent;
    tags?: string[][];
    content?: string;
  } = {},
): RelayEvent {
  return {
    id: id(),
    pubkey: author,
    created_at: at,
    kind: 9,
    content,
    tags: [
      ["h", channelId],
      ...(root
        ? [
            ["e", root.id, "", "root"],
            ["e", root.id, "", "reply"],
          ]
        : []),
      ...tags,
    ],
    sig: "",
  } as RelayEvent;
}

/** Read marks as Buzz's rule gives them, simplified: unread unless listed. */
function input(
  events: RelayEvent[],
  {
    read = new Set<string>(),
    roots = [],
    joined = [],
    follows = new Map<string, boolean>(),
    muted = [],
    channels = [channel("general"), channel("dm", { channelType: "dm" })],
    created = [],
    directory = [],
    agents = [],
  }: {
    read?: Set<string>;
    roots?: RelayEvent[];
    joined?: string[];
    follows?: Map<string, boolean>;
    muted?: string[];
    channels?: ChannelSummary[];
    created?: RelayEvent[];
    directory?: ActivityInput["directory"];
    agents?: string[];
  } = {},
): ActivityInput {
  return {
    viewer,
    since: SINCE,
    events: new Map(events.map((event) => [event.id, event])),
    roots: new Map(roots.map((event) => [event.id, event])),
    joined: new Set(joined),
    channels,
    muted: new Set(muted),
    created: new Map(created.map((event) => [event.tags[0]?.[1] ?? "", event])),
    directory,
    read: (event): K2Read => {
      const own = event.pubkey === viewer;
      const quiet = event.tags.some(
        ([name, value]) => name === "audience" && value === "agents",
      );
      return {
        own,
        quiet,
        mentioned:
          !own &&
          event.tags.some(
            ([name, value]) =>
              (name === "p" && value === viewer) ||
              (name === "mention-scope" && value === "channel"),
          ),
        unread: !own && !quiet && !read.has(event.id),
      };
    },
    followChoice: (_channel, rootId) => follows.get(rootId),
    isAgent: (key) => agents.includes(key),
    authors: {},
  };
}

const keys = (rows: readonly { key: string }[]) => rows.map((row) => row.key);

describe("K2 Activity lists", () => {
  it("lists mentions, @channel and @here, but never the viewer's own or agent coordination", () => {
    const direct = msg("general", 1100, { tags: [["p", viewer]] });
    const everyone = msg("general", 1200, {
      tags: [["mention-scope", "channel"]],
    });
    const here = msg("general", 1300, { tags: [["mention-scope", "here"]] });
    const own = msg("general", 1400, {
      author: viewer,
      tags: [["p", viewer]],
    });
    const agents = msg("general", 1500, {
      tags: [
        ["p", viewer],
        ["audience", "agents"],
      ],
    });
    const before = msg("general", 900, { tags: [["p", viewer]] });
    const lists = activityLists(
      input([direct, everyone, here, own, agents, before], {
        read: new Set([everyone.id]),
      }),
    );
    expect(keys(lists.mentions)).toEqual([
      `mention:${here.id}`,
      `mention:${everyone.id}`,
      `mention:${direct.id}`,
    ]);
    expect(lists.mentions.map((row) => row.unread)).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("follows threads by explicit choice, or the viewer's root or reply at any time", () => {
    const mine = msg("general", 1100, { author: viewer });
    const joinedRoot = msg("general", 10);
    const theirs = msg("general", 1100);
    const unfollowed = msg("general", 1100, { author: viewer });
    const chosen = msg("general", 1100);
    const replies = [mine, joinedRoot, theirs, unfollowed, chosen].map(
      (root, n) => msg("general", 1500 + n, { author: bob, root }),
    );
    const lists = activityLists(
      input([mine, theirs, unfollowed, chosen, ...replies], {
        roots: [joinedRoot],
        joined: [joinedRoot.id],
        follows: new Map([
          [unfollowed.id, false],
          [chosen.id, true],
        ]),
      }),
    );
    expect(keys(lists.threads).sort()).toEqual(
      [mine, joinedRoot, chosen]
        .map((root) => `thread:general:${root.id}`)
        .sort(),
    );
    const row = lists.threads.find((item) => item.rootId === joinedRoot.id);
    expect(row).toMatchObject({ count: 1, messageId: replies[1]?.id });
  });

  it("groups DMs per conversation, newest message first", () => {
    const first = msg("dm", 1100);
    const second = msg("dm", 1200, { author: bob, tags: [["p", viewer]] });
    const own = msg("dm", 1300, { author: viewer });
    const lists = activityLists(
      input([first, second, own], { read: new Set([first.id]) }),
    );
    expect(lists.dms).toHaveLength(1);
    expect(lists.dms[0]).toMatchObject({
      key: "dm:dm",
      messageId: second.id,
      count: 2,
      unread: true,
    });
    // A DM mention is the DM's row, not a separate mention.
    expect(lists.mentions).toEqual([]);
  });

  it("applies mutes as Buzz's Activity does: only mentions that pass a mute", () => {
    const root = msg("quiet", 1100, { author: viewer });
    const plain = msg("quiet", 1200, { author: bob, root });
    const here = msg("quiet", 1300, {
      tags: [["mention-scope", "here"]],
    });
    const direct = msg("quiet", 1400, { tags: [["p", viewer]] });
    const lists = activityLists(
      input([root, plain, here, direct], {
        muted: ["quiet"],
        channels: [channel("quiet")],
      }),
    );
    expect(keys(lists.mentions)).toEqual([`mention:${direct.id}`]);
    expect(lists.threads).toEqual([]);
  });

  it("shows a conversation once in All: a followed thread wins, mentions fold in", () => {
    const root = msg("general", 1100, { author: viewer });
    const reply = msg("general", 1200, {
      author: bob,
      root,
      tags: [["p", viewer]],
    });
    const loose = msg("general", 1300, { tags: [["p", viewer]] });
    const dm = msg("dm", 1400, { tags: [["p", viewer]] });
    const lists = activityLists(input([root, reply, loose, dm]));
    expect(keys(lists.all)).toEqual([
      "dm:dm",
      `mention:${loose.id}`,
      `thread:general:${root.id}`,
    ]);
    expect(lists.all[2]).toMatchObject({ mentionsYou: true });
  });

  it("drops messages the relay tombstoned, and conversations no longer listed", () => {
    const gone = msg("general", 1100, { tags: [["p", viewer]] });
    const tombstone = {
      ...msg("general", 1150),
      kind: 40099,
      content: JSON.stringify({
        type: "message_deleted",
        target_event_id: gone.id,
      }),
    } as RelayEvent;
    const left = msg("left", 1200, { tags: [["p", viewer]] });
    const lists = activityLists(input([gone, tombstone, left]));
    expect(lists.mentions).toEqual([]);
  });

  it("counts an old root once when the window also holds it", () => {
    const root = msg("general", 1100, { tags: [["p", viewer]] });
    const reply = msg("general", 1200, { author: bob, root });
    const lists = activityLists(input([root, reply], { roots: [root] }));
    expect(keys(lists.mentions)).toEqual([`mention:${root.id}`]);
  });

  it("drops channels the viewer has left", () => {
    const root = msg("left", 1100, { author: viewer });
    const reply = msg("left", 1200, {
      author: bob,
      root,
      tags: [["mention-scope", "here"]],
    });
    const lists = activityLists(
      input([root, reply], {
        channels: [channel("left", { members: [alice, bob] })],
      }),
    );
    expect(lists.all).toEqual([]);
  });

  it("gives a followed thread's row its first message's mention", () => {
    const root = msg("general", 1100, { tags: [["p", viewer]] });
    const mine = msg("general", 1200, { author: viewer, root });
    const reply = msg("general", 1300, { author: bob, root });
    const lists = activityLists(
      input([root, mine, reply], {
        read: new Set([reply.id]),
        joined: [root.id],
      }),
    );
    expect(keys(lists.all)).toEqual([`thread:general:${root.id}`]);
    expect(lists.all[0]).toMatchObject({ mentionsYou: true, unread: true });
  });

  it("lists new channels: the viewer's, and open ones not joined yet", () => {
    const creation = (channelId: string, at: number, author = alice) =>
      ({
        id: id(),
        pubkey: author,
        created_at: at,
        kind: 9007,
        content: "",
        tags: [["h", channelId]],
        sig: "",
      }) as RelayEvent;
    const lists = activityLists(
      input([], {
        channels: [
          channel("general", { createdAt: 500 }),
          channel("decks", { createdAt: 1200, creator: alice }),
          channel("mine", { createdAt: 1300, creator: viewer }),
          channel("chat", { createdAt: 1400, channelType: "dm" }),
          // Discovered open channels the viewer is not in.
          channel("roadmap", {
            createdAt: 1450,
            creator: bob,
            members: [alice, bob],
          }),
          channel("secret", {
            createdAt: 1460,
            private: true,
            members: [alice],
          }),
        ],
        created: [
          creation("slop-review", 1500, bob),
          creation("private-elsewhere", 1600),
          creation("old-open", 900),
        ],
        directory: [
          { id: "slop-review", name: "Decks for AI slop review" },
          { id: "old-open", name: "old" },
        ],
      }),
    );
    expect(keys(lists.channels)).toEqual([
      "channel:slop-review",
      "channel:roadmap",
      "channel:decks",
    ]);
    expect(lists.channels.map((row) => row.joinable)).toEqual([
      true,
      true,
      false,
    ]);
    expect(lists.channels[0]).toMatchObject({
      authorId: bob,
      content: "Decks for AI slop review",
      unread: true,
    });
    expect(keys(lists.all)).toEqual([
      "channel:slop-review",
      "channel:roadmap",
      "channel:decks",
    ]);
  });

  it("marks what waits on you until you answer in its thread or DM, or with ✅", () => {
    const solo = channel("pair", {
      channelType: "dm",
      members: [viewer, alice],
    });
    const group = channel("group", {
      channelType: "dm",
      members: [viewer, alice, bob],
    });
    const general = channel("general");
    const dmAsk = msg("pair", 1100);
    const groupChat = msg("group", 1110);
    const groupAsk = msg("group", 1120, { tags: [["p", viewer]] });
    const mention = msg("general", 1200, { tags: [["p", viewer]] });
    const answeredInThread = msg("general", 1300, { tags: [["p", viewer]] });
    const reply = msg("general", 1310, {
      author: viewer,
      root: answeredInThread,
    });
    const ticked = msg("general", 1400, { tags: [["p", viewer]] });
    const tick = {
      ...msg("general", 1410, { author: viewer }),
      kind: 7,
      content: "✅",
      tags: [
        ["h", "general"],
        ["e", ticked.id],
        ["p", alice],
      ],
    } as RelayEvent;
    const topLevel = msg("general", 1500, {
      author: bob,
      tags: [["p", viewer]],
    });
    const answer = msg("general", 1510, {
      author: viewer,
      tags: [["p", bob]],
    });
    const agentAsk = msg("general", 1600, {
      author: "9".repeat(64),
      tags: [["p", viewer]],
    });
    const call = msg("general", 1700, {
      content: "Video call · https://meet.google.com/abc-defg-hij",
      tags: [["p", viewer]],
    });
    const lists = activityLists(
      input(
        [
          dmAsk,
          groupChat,
          groupAsk,
          mention,
          answeredInThread,
          reply,
          ticked,
          tick,
          topLevel,
          answer,
          agentAsk,
          call,
        ],
        {
          channels: [
            solo,
            group,
            { ...general, members: [viewer, alice, bob, "9".repeat(64)] },
          ],
          agents: ["9".repeat(64)],
        },
      ),
    );
    const waiting = (rows: readonly { key: string; waitingOnYou: boolean }[]) =>
      rows.filter((row) => row.waitingOnYou).map((row) => row.key);
    expect(waiting(lists.dms)).toEqual(["dm:group", "dm:pair"]);
    expect(waiting(lists.mentions)).toEqual([`mention:${mention.id}`]);
    // A group DM's chat that doesn't name you never waits on you.
    const groupOnly = activityLists(input([groupChat], { channels: [group] }));
    expect(waiting(groupOnly.dms)).toEqual([]);
  });

  it("lists your messages that wait on others, per person", () => {
    const ask = msg("general", 1100, {
      author: viewer,
      tags: [
        ["p", alice],
        ["p", bob],
      ],
    });
    const aliceReply = msg("general", 1200, { root: ask });
    const dmAsk = msg("dm", 1300, { author: viewer, tags: [["p", alice]] });
    const dmPlain = msg("dm", 1400, { author: viewer });
    const toAgent = msg("general", 1500, {
      author: viewer,
      tags: [["p", "9".repeat(64)]],
    });
    const lists = activityLists(
      input([ask, aliceReply, dmAsk, dmPlain, toAgent], {
        agents: ["9".repeat(64)],
        channels: [
          channel("general", {
            members: [viewer, alice, bob, "9".repeat(64)],
          }),
          channel("dm", { channelType: "dm", members: [viewer, alice] }),
        ],
      }),
    );
    const rows = lists.all.filter((row) => row.kind === "waiting");
    expect(rows.map((row) => [row.messageId, row.waitingOn])).toEqual([
      [dmAsk.id, [alice]],
      [ask.id, [bob]],
    ]);
  });
});
