import { describe, expect, it } from "vitest";
import type { EventData } from "../../relay/events";
import { activeThreads } from "./threads";

const CHANNEL = "channel-1";
const id = (n: number) => n.toString(16).padStart(64, "0");
const pk = (c: string) => c.repeat(64);
const ALICE = pk("a");
const BOB = pk("b");
const CAROL = pk("c");

function message(
  n: number,
  at: number,
  content: string,
  pubkey = ALICE,
  root?: number,
): EventData {
  return {
    id: id(n),
    pubkey,
    created_at: at,
    kind: 9,
    content,
    tags: [
      ["h", CHANNEL],
      ...(root === undefined
        ? []
        : [
            ["e", id(root), "", "root"],
            ["e", id(root), "", "reply"],
          ]),
    ],
  };
}

describe("active threads", () => {
  it("puts the thread with the latest reply first, whatever its age", () => {
    const threads = activeThreads(CHANNEL, [
      message(1, 100, "Old question"),
      message(2, 200, "New question"),
      message(3, 300, "answer to new", BOB, 2),
      message(4, 400, "late answer to old", CAROL, 1),
      message(5, 410, "and more", BOB, 1),
    ]);
    expect(threads.map((t) => t.rootId)).toEqual([id(1), id(2)]);
    expect(threads[0]).toMatchObject({
      rootAuthor: ALICE,
      rootContent: "Old question",
      rootAt: 100,
      replies: 2,
      lastReplyAt: 410,
      lastReplyBy: BOB,
      repliers: [BOB, CAROL],
    });
  });

  it("leaves out messages with no replies and replies whose first message is missing", () => {
    const threads = activeThreads(CHANNEL, [
      message(1, 100, "No replies"),
      message(3, 300, "orphan reply", BOB, 2),
    ]);
    expect(threads).toEqual([]);
  });

  it("drops deleted and tombstoned replies; a thread left with none drops out", () => {
    const deletion: EventData = {
      id: id(90),
      pubkey: BOB,
      created_at: 500,
      kind: 5,
      content: "",
      tags: [
        ["h", CHANNEL],
        ["e", id(3)],
        ["k", "9"],
      ],
    };
    const tombstone: EventData = {
      id: id(91),
      pubkey: pk("f"),
      created_at: 501,
      kind: 40099,
      content: JSON.stringify({
        type: "message_deleted",
        target_event_id: id(5),
      }),
      tags: [["h", CHANNEL]],
    };
    const threads = activeThreads(CHANNEL, [
      message(1, 100, "One"),
      message(2, 110, "Two"),
      message(3, 300, "deleted later", BOB, 1),
      message(4, 200, "kept", CAROL, 1),
      message(5, 400, "tombstoned", BOB, 2),
      deletion,
      tombstone,
    ]);
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({
      rootId: id(1),
      replies: 1,
      lastReplyAt: 200,
      lastReplyBy: CAROL,
    });
  });

  it("drops a thread whose first message was deleted", () => {
    const tombstone: EventData = {
      id: id(91),
      pubkey: pk("f"),
      created_at: 501,
      kind: 40099,
      content: JSON.stringify({
        type: "message_deleted",
        target_event_id: id(1),
      }),
      tags: [["h", CHANNEL]],
    };
    expect(
      activeThreads(CHANNEL, [
        message(1, 100, "Gone"),
        message(2, 200, "reply", BOB, 1),
        tombstone,
      ]),
    ).toEqual([]);
  });

  it("ignores other channels", () => {
    const other = {
      ...message(2, 200, "elsewhere", BOB, 1),
      tags: [
        ["h", "other"],
        ["e", id(1), "", "root"],
        ["e", id(1), "", "reply"],
      ],
    };
    expect(activeThreads(CHANNEL, [message(1, 100, "Here"), other])).toEqual(
      [],
    );
  });
});
