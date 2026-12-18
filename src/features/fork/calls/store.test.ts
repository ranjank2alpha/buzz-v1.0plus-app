import { describe, expect, it, vi } from "vitest";
import type { ReadFilter, RelayEvent } from "../../relay/events";
import type { LiveBatch } from "../../relay/incoming";
import { callText, DECLINED, JOINED } from "./call";
import { createCallsStore, missedFor, ringingFor } from "./store";

const viewer = "f".repeat(64);
const caller = "c".repeat(64);
const NOW = 1_000_000;
let next = 1;
const id = () => (next++).toString(16).padStart(64, "0");

const callEvent = (at: number, author = caller, rung = [viewer]): RelayEvent =>
  ({
    id: id(),
    pubkey: author,
    created_at: at,
    kind: 9,
    content: callText("https://meet.google.com/abc-defg-hij"),
    tags: [["h", "dm"], ...[author, ...rung].map((key) => ["p", key])],
    sig: "",
  }) as RelayEvent;
const reaction = (target: RelayEvent, content: string, author = viewer) =>
  ({
    id: id(),
    pubkey: author,
    created_at: target.created_at + 1,
    kind: 7,
    content,
    tags: [
      ["h", "dm"],
      ["e", target.id],
    ],
    sig: "",
  }) as RelayEvent;

function fake(events: RelayEvent[]) {
  const live = new Set<(batch: LiveBatch) => void>();
  const reads: ReadFilter[] = [];
  const session = {
    viewer,
    snapshotRead: vi.fn(async ([filter]: readonly ReadFilter[]) => {
      if (!filter) return [];
      reads.push(filter);
      return events
        .filter(
          (event) =>
            (!filter.kinds || filter.kinds.includes(event.kind)) &&
            (!filter.authors || filter.authors.includes(event.pubkey)) &&
            (!filter["#p"] ||
              event.tags.some(
                ([n, v]) => n === "p" && filter["#p"]?.includes(v ?? ""),
              )) &&
            (!filter["#e"] ||
              event.tags.some(
                ([n, v]) => n === "e" && filter["#e"]?.includes(v ?? ""),
              )) &&
            (!filter["#h"] ||
              event.tags.some(
                ([n, v]) => n === "h" && filter["#h"]?.includes(v ?? ""),
              )) &&
            (filter.since === undefined || event.created_at >= filter.since) &&
            (filter.until === undefined || event.created_at <= filter.until),
        )
        .sort((a, b) => b.created_at - a.created_at)
        .slice(0, filter.limit);
    }),
    subscribeLive(listener: (batch: LiveBatch) => void) {
      live.add(listener);
      return () => live.delete(listener);
    },
    live: {
      snapshot: () => ({ status: "connected" }),
      subscribe: () => () => {},
    },
  };
  return {
    session,
    reads,
    emit(batch: RelayEvent[]) {
      for (const listener of live) listener({ events: batch });
    },
  };
}

const ready = async (store: ReturnType<typeof createCallsStore>) =>
  vi.waitFor(() => expect(store.snapshot().status).toBe("ready"));

describe("calls store", () => {
  it("loads calls naming the viewer, made and received, with reactions", async () => {
    const received = callEvent(NOW - 100);
    const made = callEvent(NOW - 50, viewer, [caller]);
    const old = callEvent(NOW - 20 * 86_400);
    const text = {
      ...callEvent(NOW - 10),
      id: id(),
      content: "hello",
    } as RelayEvent;
    const declined = reaction(received, DECLINED);
    const { session, reads } = fake([received, made, old, text, declined]);
    const store = createCallsStore(
      session,
      () => NOW,
      () => NOW * 1000,
    );
    store.ensure();
    await ready(store);
    const calls = store.snapshot().calls;
    expect(calls.map((call) => call.id)).toEqual([made.id, received.id]);
    expect(calls[1]?.reactions).toEqual([
      { content: DECLINED, events: [{ id: declined.id, authorId: viewer }] },
    ]);
    // The #p read pages until an empty page.
    expect(reads.filter((filter) => filter["#p"]).length).toBeGreaterThan(1);
    store.dispose();
  });

  it("rings for a call heard live, timed from when it was heard", async () => {
    const { session, emit } = fake([]);
    let clock = NOW * 1000;
    const store = createCallsStore(
      session,
      () => NOW,
      () => clock,
    );
    store.ensure();
    await ready(store);
    // The caller's clock is 60 s slow: by its stamp, already past 45 s.
    const slow = callEvent(NOW - 60);
    emit([slow]);
    const [heard] = store.snapshot().calls;
    expect(heard && ringingFor(heard, viewer, clock)).toBe(true);
    clock += 46_000;
    expect(heard && ringingFor(heard, viewer, clock)).toBe(false);
    // Too far from this computer's clock: an old replay, never rung.
    const stale = callEvent(NOW - 600);
    emit([stale]);
    const replay = store.snapshot().calls.find((call) => call.id === stale.id);
    expect(replay && ringingFor(replay, viewer, NOW * 1000)).toBe(false);
    store.dispose();
  });

  it("stops ringing on the viewer's answer from any device, and never rings the caller", async () => {
    const { session, emit } = fake([]);
    const store = createCallsStore(
      session,
      () => NOW,
      () => NOW * 1000,
    );
    store.ensure();
    await ready(store);
    const call = callEvent(NOW);
    const mine = callEvent(NOW, viewer, [caller]);
    emit([call, mine]);
    emit([reaction(call, JOINED)]);
    const records = store.snapshot().calls;
    for (const record of records)
      expect(ringingFor(record, viewer, NOW * 1000)).toBe(false);
    store.dispose();
  });

  it("counts a call as missed until the viewer writes in that conversation", async () => {
    const call = callEvent(NOW - 300);
    const { session, emit } = fake([call]);
    const store = createCallsStore(
      session,
      () => NOW,
      () => NOW * 1000,
    );
    store.ensure();
    await ready(store);
    const [missed] = store.snapshot().calls;
    expect(missed && missedFor(missed, viewer, NOW * 1000)).toBe(true);
    emit([
      {
        id: id(),
        pubkey: viewer,
        created_at: NOW - 10,
        kind: 9,
        content: "sorry, missed it",
        tags: [["h", "dm"]],
        sig: "",
      } as RelayEvent,
    ]);
    const [answered] = store.snapshot().calls;
    expect(answered && missedFor(answered, viewer, NOW * 1000)).toBe(false);
    store.dispose();
  });

  it("drops a removed reaction", async () => {
    const call = callEvent(NOW - 300);
    const declined = reaction(call, DECLINED);
    const removal = {
      id: id(),
      pubkey: viewer,
      created_at: NOW - 100,
      kind: 5,
      content: "",
      tags: [["e", declined.id]],
      sig: "",
    } as RelayEvent;
    const { session } = fake([call, declined, removal]);
    const store = createCallsStore(
      session,
      () => NOW,
      () => NOW * 1000,
    );
    store.ensure();
    await ready(store);
    expect(store.snapshot().calls[0]?.reactions).toEqual([]);
    store.dispose();
  });
});
