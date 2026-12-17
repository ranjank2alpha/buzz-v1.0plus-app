import { describe, expect, it } from "vitest";
import type { VisibleEvent } from "../../relay/projection";
import { readChannelHistory, relayConfirmed } from "./store";

const event = (
  id: string,
  delivery?: VisibleEvent["delivery"],
  createdAt = 100,
): VisibleEvent => ({
  id: id.repeat(64),
  pubkey: "a".repeat(64),
  created_at: createdAt,
  kind: 9,
  tags: [["h", "channel"]],
  content: "file",
  ...(delivery ? { delivery } : {}),
});

describe("channel history for file versions", () => {
  it("keeps only events the relay holds", () => {
    expect(relayConfirmed(event("1"))).toBe(true);
    expect(relayConfirmed(event("2", "accepted"))).toBe(true);
    expect(relayConfirmed(event("3", "seen"))).toBe(true);
    for (const delivery of ["sending", "unknown", "failed"] as const)
      expect(relayConfirmed(event("4", delivery))).toBe(false);
  });

  it("never offers a send this device has not seen confirmed", async () => {
    const batch = [
      event("1"),
      event("2", "seen"),
      event("3", "failed"),
      event("4", "sending"),
      event("5", "unknown"),
    ];
    const history = await readChannelHistory(
      { readPage: async () => ({ events: batch, relayCount: 2 }) },
      "channel",
      new AbortController().signal,
    );
    expect(history.map(({ id }) => id[0])).toEqual(["1", "2"]);
  });

  it("pages by relay events only, never by an old local send", async () => {
    // A full relay page, plus a send that failed long ago: local sends are
    // projected into every page whatever its limit.
    const relayPage = Array.from({ length: 500 }, (_, index) =>
      event((index % 10).toString(16), undefined, 10_000 - index),
    ).map((item, index) => ({
      ...item,
      id: index.toString(16).padStart(64, "0"),
    }));
    const failed = event("f", "failed", 10);
    const untils: (number | undefined)[] = [];
    await readChannelHistory(
      {
        readPage: async ([filter]) => {
          untils.push(filter?.until);
          return untils.length === 1
            ? { events: [...relayPage, failed], relayCount: 500 }
            : { events: [failed], relayCount: 0 };
        },
      },
      "channel",
      new AbortController().signal,
    );
    expect(untils).toEqual([undefined, 10_000 - 499]);
  });
});
