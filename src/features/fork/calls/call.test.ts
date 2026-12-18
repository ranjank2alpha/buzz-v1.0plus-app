import { describe, expect, it } from "vitest";
import {
  callLink,
  callState,
  callText,
  CALL_LIFETIME_SECONDS,
  DECLINED,
  ENDED,
  JOINED,
  RING_SECONDS,
} from "./call";

const caller = "c".repeat(64);
const ann = "a".repeat(64);
const bob = "b".repeat(64);
const other = "e".repeat(64);
const link = "https://meet.google.com/abc-defg-hij";

const call = (reactions: [string, string][] = [], createdAt = 1000) => ({
  content: callText(link),
  authorId: caller,
  createdAt,
  mentions: [caller, ann, bob],
  reactions: Object.entries(
    reactions.reduce<Record<string, string[]>>((groups, [content, author]) => {
      groups[content] = [...(groups[content] ?? []), author];
      return groups;
    }, {}),
  ).map(([content, authors]) => ({
    content,
    events: authors.map((authorId, n) => ({ id: `${content}${n}`, authorId })),
  })),
});

describe("video call messages", () => {
  it("reads only the exact call text", () => {
    expect(callLink(callText(link))).toBe(link);
    expect(callLink(`Video call · ${link} extra`)).toBeUndefined();
    expect(
      callLink("Video call · https://evil.test/abc-defg-hij"),
    ).toBeUndefined();
    expect(() => callText("https://zoom.us/j/1")).toThrow();
  });

  it("rings the people named, never the caller", () => {
    const state = callState(call(), 1010);
    expect(state?.rung).toEqual([ann, bob]);
    expect([...(state?.state.values() ?? [])]).toEqual(["ringing", "ringing"]);
  });

  it("counts answers only from people rung, and the end only from the caller", () => {
    const state = callState(
      call([
        [JOINED, ann],
        [DECLINED, bob],
        [JOINED, other],
        [ENDED, ann],
      ]),
      1010,
    );
    expect(state?.state.get(ann)).toBe("joined");
    expect(state?.state.get(bob)).toBe("declined");
    expect(state?.state.has(other)).toBe(false);
    expect(state?.ended).toBe(false);
    expect(callState(call([[ENDED, caller]]), 1010)?.ended).toBe(true);
  });

  it("lets a join on one device win over a decline on another", () => {
    const state = callState(
      call([
        [DECLINED, ann],
        [JOINED, ann],
      ]),
      1010,
    );
    expect(state?.state.get(ann)).toBe("joined");
  });

  it("stops ringing after 45 seconds and ends after 2 hours", () => {
    expect(callState(call(), 1000 + RING_SECONDS)?.state.get(ann)).toBe(
      "no-answer",
    );
    expect(callState(call(), 1000 + CALL_LIFETIME_SECONDS)?.ended).toBe(true);
  });
});
