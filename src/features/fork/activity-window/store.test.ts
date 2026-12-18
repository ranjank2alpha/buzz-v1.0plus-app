import { describe, expect, it, vi } from "vitest";
import type { ChannelSummary } from "../../relay/contracts";
import type { ReadFilter, RelayEvent } from "../../relay/events";
import type { LiveBatch } from "../../relay/incoming";
import { LIVE_RESUME_LAG } from "../../relay/live";
import {
  CHANNELS_PER_READ,
  createWindowStore,
  windowChannels,
  WINDOW_KINDS,
} from "./store";

const viewer = "v".repeat(64);
const alice = "a".repeat(64);
const NOW = 1_000_000;
let next = 0;
const id = () => (next++).toString(16).padStart(64, "0");

const channel = (
  channelId: string,
  extra: Partial<ChannelSummary> = {},
): ChannelSummary =>
  ({
    id: channelId,
    name: channelId,
    members: [viewer, alice],
    ...extra,
  }) as unknown as ChannelSummary;

const event = (
  channelId: string,
  created_at: number,
  extra: Partial<RelayEvent> = {},
): RelayEvent =>
  ({
    id: id(),
    pubkey: alice,
    created_at,
    kind: 9,
    content: "hi",
    tags: [["h", channelId]],
    sig: "",
    ...extra,
  }) as RelayEvent;

/** A relay holding `events`, answering filters as NIP-01 does. */
function fakeSession(
  channels: ChannelSummary[],
  events: RelayEvent[],
  fail = 0,
) {
  const reads: ReadFilter[] = [];
  let failures = fail;
  const live = new Set<(batch: LiveBatch) => void>();
  const status = { value: "connected" };
  const statusListeners = new Set<() => void>();
  const listListeners = new Set<() => void>();
  const session = {
    viewer,
    snapshotRead: vi.fn(async (filters: readonly ReadFilter[]) => {
      const [filter] = filters;
      if (!filter) return [];
      reads.push(filter);
      if (failures > 0) {
        failures -= 1;
        throw new Error("Stale relay read");
      }
      const matches = events
        .filter(
          (item) =>
            (!filter.kinds || filter.kinds.includes(item.kind)) &&
            (!filter.ids || filter.ids.includes(item.id)) &&
            (!filter.authors || filter.authors.includes(item.pubkey)) &&
            (!filter["#h"] ||
              item.tags.some(
                ([name, value]) =>
                  name === "h" && filter["#h"]?.includes(value ?? ""),
              )) &&
            (!filter["#e"] ||
              item.tags.some(
                ([name, value]) =>
                  name === "e" && filter["#e"]?.includes(value ?? ""),
              )) &&
            (filter.since === undefined || item.created_at >= filter.since) &&
            (filter.until === undefined || item.created_at <= filter.until),
        )
        .sort((a, b) => b.created_at - a.created_at);
      return matches.slice(0, filter.limit);
    }),
    subscribeLive(listener: (batch: LiveBatch) => void) {
      live.add(listener);
      return () => live.delete(listener);
    },
    channels: {
      list: () => ({ channels }),
      subscribeList(listener: () => void) {
        listListeners.add(listener);
        return () => listListeners.delete(listener);
      },
    },
    live: {
      snapshot: () => ({ status: status.value }),
      subscribe(listener: () => void) {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      },
    },
  };
  return {
    session,
    reads,
    emit: (batch: RelayEvent[]) => {
      for (const listener of live) listener({ events: batch });
    },
    setStatus(value: string) {
      status.value = value;
      for (const listener of statusListeners) listener();
    },
    relist() {
      for (const listener of listListeners) listener();
    },
  };
}

const settle = async (store: ReturnType<typeof createWindowStore>) =>
  vi.waitFor(() => expect(store.snapshot().status).toMatch(/ready|error/));

describe("activity window store", () => {
  it("reads only the viewer's own, current channels", () => {
    expect(
      windowChannels(
        [
          channel("a"),
          channel("cached", { cached: true }),
          channel("huddle", { huddle: true }),
          channel("solo", { channelType: "solo" }),
          channel("other", { members: [alice] }),
        ],
        viewer,
      ).map((item) => item.id),
    ).toEqual(["a"]);
  });

  it("pages every channel group back to the window, by its own cursor", async () => {
    const channels = Array.from({ length: CHANNELS_PER_READ + 5 }, (_, n) =>
      channel(`c${n}`),
    );
    // 600 events in one channel of the first group, all in the window.
    const busy = Array.from({ length: 600 }, (_, n) =>
      event("c0", NOW - n * 10),
    );
    const quiet = event(`c${CHANNELS_PER_READ + 1}`, NOW - 50);
    const old = event("c0", NOW - 10 * 86_400);
    const { session, reads } = fakeSession(channels, [...busy, quiet, old]);
    const store = createWindowStore(session, () => NOW);
    store.cover(NOW - 3 * 86_400);
    await settle(store);
    const state = store.snapshot();
    expect(state.from).toBe(NOW - 3 * 86_400);
    expect(state.events.size).toBe(601);
    expect(state.events.has(old.id)).toBe(false);
    const windows = reads.filter((filter) => filter["#h"]);
    // One filter per read, at most 100 channels, the window's kinds.
    for (const filter of windows) {
      expect(filter["#h"]?.length).toBeLessThanOrEqual(CHANNELS_PER_READ);
      expect(filter.kinds).toEqual(WINDOW_KINDS);
      expect(filter.limit).toBe(500);
    }
    // The busy group took a second page from its own oldest event; then the
    // newest events are read again, for what arrived while reading.
    expect(windows.slice(0, 3).map((filter) => filter.until)).toEqual([
      undefined,
      NOW - 499 * 10,
      undefined,
    ]);
    expect(windows[3]?.since).toBe(NOW - LIVE_RESUME_LAG);
    store.dispose();
  });

  it("reads older history only when a page asks for it", async () => {
    const recent = event("a", NOW - 100);
    const older = event("a", NOW - 5 * 86_400);
    const { session } = fakeSession([channel("a")], [recent, older]);
    const store = createWindowStore(session, () => NOW);
    store.cover(NOW - 3 * 86_400);
    await settle(store);
    expect(store.snapshot().events.has(older.id)).toBe(false);
    store.cover(NOW - 6 * 86_400);
    await vi.waitFor(() =>
      expect(store.snapshot().events.has(older.id)).toBe(true),
    );
    expect(store.snapshot().from).toBe(NOW - 6 * 86_400);
    store.dispose();
  });

  it("reads old thread roots with their edits, and the viewer's own replies", async () => {
    const root = event("a", NOW - 30 * 86_400);
    const edit = event("a", NOW - 20 * 86_400, {
      kind: 40003,
      tags: [
        ["h", "a"],
        ["e", root.id],
      ],
    });
    const mine = event("a", NOW - 25 * 86_400, {
      pubkey: viewer,
      tags: [
        ["h", "a"],
        ["e", root.id, "", "root"],
        ["e", root.id, "", "reply"],
      ],
    });
    const reply = event("a", NOW - 100, {
      tags: [
        ["h", "a"],
        ["e", root.id, "", "root"],
        ["e", root.id, "", "reply"],
      ],
    });
    const { session } = fakeSession([channel("a")], [root, edit, mine, reply]);
    const store = createWindowStore(session, () => NOW);
    store.cover(NOW - 3 * 86_400);
    await settle(store);
    const state = store.snapshot();
    expect(state.roots.has(root.id)).toBe(true);
    expect(state.roots.has(edit.id)).toBe(true);
    expect(state.joined.has(root.id)).toBe(true);
    expect(state.events.has(mine.id)).toBe(false);
    store.dispose();
  });

  it("adds live events in its channels only", async () => {
    const { session, emit } = fakeSession([channel("a")], []);
    const store = createWindowStore(session, () => NOW);
    store.cover(NOW - 86_400);
    await settle(store);
    const here = event("a", NOW + 1);
    const elsewhere = event("b", NOW + 1);
    const typing = event("a", NOW + 1, { kind: 20002 });
    emit([here, elsewhere, typing]);
    const { events } = store.snapshot();
    expect(events.has(here.id)).toBe(true);
    expect(events.has(elsewhere.id)).toBe(false);
    expect(events.has(typing.id)).toBe(false);
    store.dispose();
  });

  it("re-reads the newest events after a reconnect, from the relay's drift", async () => {
    const { session, reads, setStatus } = fakeSession(
      [channel("a")],
      [event("a", NOW - 10)],
    );
    const store = createWindowStore(session, () => NOW);
    store.cover(NOW - 86_400);
    await settle(store);
    const before = reads.length;
    setStatus("connecting");
    setStatus("connected");
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(before));
    expect(reads[before]?.since).toBe(NOW - 10 - LIVE_RESUME_LAG);
    store.dispose();
  });

  it("reads a newly joined channel back over the window", async () => {
    const channels = [channel("a")];
    const joined = event("b", NOW - 100);
    const { session, relist } = fakeSession(channels, [joined]);
    const store = createWindowStore(session, () => NOW);
    store.cover(NOW - 86_400);
    await settle(store);
    expect(store.snapshot().events.has(joined.id)).toBe(false);
    channels.push(channel("b"));
    relist();
    await vi.waitFor(() =>
      expect(store.snapshot().events.has(joined.id)).toBe(true),
    );
    store.dispose();
  });

  it("pages a re-read of known events by their own seconds, not one at a time", async () => {
    vi.useFakeTimers();
    try {
      // One event a second: a retry re-reads pages it already holds.
      const busy = Array.from({ length: 2000 }, (_, n) => event("a", NOW - n));
      const fake = fakeSession([channel("a")], busy);
      const read = fake.session.snapshotRead;
      let calls = 0;
      fake.session.snapshotRead = vi.fn(async (filters) => {
        calls += 1;
        if (calls === 3) throw new Error("Stale relay read");
        return read(filters);
      });
      const store = createWindowStore(fake.session, () => NOW);
      store.cover(NOW - 86_400);
      await vi.advanceTimersByTimeAsync(3000);
      expect(store.snapshot().status).toBe("ready");
      expect(store.snapshot().events.size).toBe(2000);
      expect(calls).toBeLessThan(20);
      store.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks again for thread roots whose read failed", async () => {
    vi.useFakeTimers();
    try {
      const root = event("a", NOW - 30 * 86_400);
      const reply = event("a", NOW - 100, {
        tags: [
          ["h", "a"],
          ["e", root.id, "", "root"],
          ["e", root.id, "", "reply"],
        ],
      });
      const fake = fakeSession([channel("a")], [root, reply]);
      const read = fake.session.snapshotRead;
      let failed = false;
      fake.session.snapshotRead = vi.fn(async (filters) => {
        if (!failed && filters[0]?.ids) {
          failed = true;
          throw new Error("Stale relay read");
        }
        return read(filters);
      });
      const store = createWindowStore(fake.session, () => NOW);
      store.cover(NOW - 86_400);
      await vi.advanceTimersByTimeAsync(3000);
      expect(failed).toBe(true);
      expect(store.snapshot().roots.has(root.id)).toBe(true);
      store.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves an old root into the window when the window reaches it", async () => {
    const root = event("a", NOW - 2 * 86_400);
    const reply = event("a", NOW - 100, {
      tags: [
        ["h", "a"],
        ["e", root.id, "", "root"],
        ["e", root.id, "", "reply"],
      ],
    });
    const { session } = fakeSession([channel("a")], [root, reply]);
    const store = createWindowStore(session, () => NOW);
    store.cover(NOW - 86_400);
    await settle(store);
    expect(store.snapshot().roots.has(root.id)).toBe(true);
    store.cover(NOW - 3 * 86_400);
    await vi.waitFor(() =>
      expect(store.snapshot().events.has(root.id)).toBe(true),
    );
    expect(store.snapshot().roots.has(root.id)).toBe(false);
    store.dispose();
  });

  it("reads channel creations in the window, and stands without them", async () => {
    const made = event("new-open", NOW - 100, { kind: 9007 });
    const old = event("old", NOW - 5 * 86_400, { kind: 9007 });
    const { session } = fakeSession([channel("a")], [made, old]);
    const store = createWindowStore(session, () => NOW);
    store.cover(NOW - 86_400);
    await settle(store);
    expect([...store.snapshot().created.keys()]).toEqual(["new-open"]);
    store.dispose();
    // A relay that refuses the read leaves the rest of the window.
    const recent = event("a", NOW - 10);
    const refusing = fakeSession([channel("a")], [recent]);
    const read = refusing.session.snapshotRead;
    refusing.session.snapshotRead = vi.fn(async (filters) => {
      if (filters[0]?.kinds?.includes(9007)) throw new Error("blocked");
      return read(filters);
    });
    const other = createWindowStore(refusing.session, () => NOW);
    other.cover(NOW - 86_400);
    await settle(other);
    expect(other.snapshot().status).toBe("ready");
    expect(other.snapshot().events.has(recent.id)).toBe(true);
    other.dispose();
  });

  it("retries a failed read, then reports the error with Retry", async () => {
    vi.useFakeTimers();
    try {
      const recent = event("a", NOW - 100);
      const flaky = fakeSession([channel("a")], [recent], 1);
      const store = createWindowStore(flaky.session, () => NOW);
      store.cover(NOW - 86_400);
      await vi.advanceTimersByTimeAsync(1000);
      expect(store.snapshot().status).toBe("ready");
      expect(store.snapshot().events.has(recent.id)).toBe(true);
      store.dispose();
      const broken = fakeSession([channel("a")], [recent], 10);
      const failing = createWindowStore(broken.session, () => NOW);
      failing.cover(NOW - 86_400);
      await vi.advanceTimersByTimeAsync(9000);
      expect(failing.snapshot()).toMatchObject({
        status: "error",
        error: "Stale relay read",
      });
      failing.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
