/**
 * Fork (K2 Activity and All files, docs/designs/fork-ports-1.0.md sections 9
 * and 10): every channel's recent messages, read from the relay by time
 * window. One store per session; each page asks for the window it shows.
 *
 * Reads go through `snapshotRead`, the relay's verified answer, so nothing is
 * merged with live or outgoing events and nothing enters Buzz's unread
 * evidence.
 */
import { useEffect, useSyncExternalStore } from "react";
import type { ChannelSummary } from "../../relay/contracts";
import type { ReadFilter, RelayEvent } from "../../relay/events";
import { LIVE_RESUME_LAG } from "../../relay/live";
import type { LiveBatch } from "../../relay/incoming";
import { threadReference } from "../../relay/thread-reference";
import { windowChannels } from "./channels";

export { windowChannels };

/** Messages, diff messages, edits, deletions, the relay's tombstones and
 * reactions (a ✅ answers a message, design section 11). */
export const WINDOW_KINDS = [9, 40002, 40008, 40003, 5, 9005, 40099, 7];
const CONTENT_KINDS = [9, 40002, 40008];
const OVERLAY_KINDS = [40003, 5, 9005, 40099];
/** NIP-29 channel creation. */
const CREATION_KIND = 9007;
/** Channels named in one filter; the relay takes at most 128 values. */
export const CHANNELS_PER_READ = 100;
const PAGE = 500;
/** Ids or references named in one filter. */
const IDS_PER_READ = 100;
/** Past this the store stops reading older history. */
export const EVENT_CEILING = 30_000;
const RETRY_MS = [1000, 2000, 5000];
/** A page shown again re-reads the newest events at most this often. */
const HEAD_GAP_MS = 30_000;

export type WindowSession = Readonly<{
  viewer?: string | undefined;
  snapshotRead?:
    | ((
        filters: readonly ReadFilter[],
        options: {
          signal?: AbortSignal;
          priority?: "foreground" | "background";
        },
      ) => Promise<readonly RelayEvent[]>)
    | undefined;
  subscribeLive(
    listener: (batch: LiveBatch) => void,
    options?: { replay?: boolean },
  ): () => void;
  channels: Readonly<{
    list(): Readonly<{ channels: readonly ChannelSummary[] }>;
    subscribeList(listener: () => void): () => void;
  }>;
  live: Readonly<{
    snapshot(): Readonly<{ status: string }>;
    subscribe(listener: () => void): () => void;
  }>;
}>;

export type WindowState = Readonly<{
  status: "idle" | "loading" | "ready" | "error";
  error?: string | undefined;
  /** Unix seconds: every channel is read back to here. */
  from: number;
  /** Window events by id: messages and their edits and deletions. */
  events: ReadonlyMap<string, RelayEvent>;
  /** Thread roots older than the window, with their edits and deletions. */
  roots: ReadonlyMap<string, RelayEvent>;
  /** Roots of threads the viewer replied in, at any time. */
  joined: ReadonlySet<string>;
  /** Channel creations (kind 9007) in the window, by channel id: the
   * viewer's channels and open ones the relay shows. */
  created: ReadonlyMap<string, RelayEvent>;
  /** The ceiling was reached: older history is not read. */
  full: boolean;
  /** Bumped on every change. */
  revision: number;
}>;

const channelOf = (event: RelayEvent) => {
  const tags = event.tags.filter(([name]) => name === "h");
  return tags.length === 1 ? tags[0]?.[1] : undefined;
};

const chunks = <T>(items: readonly T[], size: number) => {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size)
    out.push(items.slice(index, index + size));
  return out;
};

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

export function createWindowStore(
  session: WindowSession,
  now: () => number = () => Math.floor(Date.now() / 1000),
) {
  const viewer = session.viewer ?? "";
  const listeners = new Set<() => void>();
  const events = new Map<string, RelayEvent>();
  const roots = new Map<string, RelayEvent>();
  const created = new Map<string, RelayEvent>();
  const joined = new Set<string>();
  /** Channels read back to `from`. */
  const covered = new Set<string>();
  /** Roots already asked for, and roots whose own replies were read. */
  const askedRoots = new Set<string>();
  const askedJoined = new Set<string>();
  const controller = new AbortController();
  let state: WindowState = Object.freeze({
    status: "idle",
    from: Number.POSITIVE_INFINITY,
    events,
    roots,
    joined,
    created,
    full: false,
    revision: 0,
  });
  let wanted = Number.POSITIVE_INFINITY;
  let work: Promise<void> | undefined;
  let again = false;
  let head = false;
  let headAt = 0;
  let disposed = false;

  const publish = (patch: Partial<WindowState> = {}) => {
    if (disposed) return;
    state = Object.freeze({
      ...state,
      ...patch,
      revision: state.revision + 1,
    });
    for (const listener of listeners) listener();
  };

  const read = async (filter: ReadFilter) => {
    const snapshotRead = session.snapshotRead;
    if (!snapshotRead) throw new Error("Reconnect to load activity.");
    return snapshotRead([filter], {
      signal: controller.signal,
      priority: "background",
    });
  };

  /** Every event of `filter` between `since` and `until`, newest first, by
   * pages. The cursor comes from relay events only; `until` is inclusive,
   * and a page that adds nothing steps past its second. */
  async function pages(
    filter: Omit<ReadFilter, "limit">,
    since: number | undefined,
    until: number | undefined,
    take: (event: RelayEvent) => void,
    bounded = false,
  ) {
    let cursor = until;
    for (;;) {
      const page = await read({
        ...filter,
        limit: PAGE,
        ...(since === undefined ? {} : { since }),
        ...(cursor === undefined ? {} : { until: cursor }),
      });
      let oldest = Number.POSITIVE_INFINITY;
      for (const event of page) {
        oldest = Math.min(oldest, event.created_at);
        take(event);
      }
      if (page.length < PAGE || (bounded && events.size >= EVENT_CEILING))
        return;
      // `until` is inclusive: the next page starts at this page's oldest
      // second, and steps past it only when the whole page sat on it.
      cursor =
        oldest < (cursor ?? Number.POSITIVE_INFINITY) ? oldest : oldest - 1;
      if (since !== undefined && cursor < since) return;
    }
  }

  const keep = (channels: ReadonlySet<string>) => (event: RelayEvent) => {
    const channel = channelOf(event);
    if (!channel || !channels.has(channel) || events.has(event.id))
      return false;
    if (!WINDOW_KINDS.includes(event.kind)) return false;
    events.set(event.id, event);
    // A root read before the window reached it is now a window event.
    roots.delete(event.id);
    return true;
  };

  async function readChannels(
    ids: readonly string[],
    since: number,
    until: number | undefined,
    bounded = false,
  ) {
    const set = new Set(ids);
    for (const group of chunks(ids, CHANNELS_PER_READ)) {
      await pages(
        { kinds: WINDOW_KINDS, "#h": group },
        since,
        until,
        keep(set),
        bounded,
      );
      publish();
    }
  }

  /** Channel creations between `since` and `until`, any channel the relay
   * lets the viewer see. */
  async function readCreations(since: number, until: number | undefined) {
    try {
      await pages({ kinds: [CREATION_KIND] }, since, until, (event) => {
        const channel = channelOf(event);
        if (event.kind !== CREATION_KIND || !channel) return;
        const known = created.get(channel);
        if (!known || event.created_at < known.created_at)
          created.set(channel, event);
      });
    } catch (error) {
      // A relay that refuses this read still lists the viewer's own new
      // channels from their summaries; the rest of the window stands.
      if (controller.signal.aborted) throw error;
    }
    publish();
  }

  /** Roots of replies whose thread starts before the window, and the roots
   * of every thread others replied in, for the viewer's own replies. */
  async function readThreads(channels: ReadonlySet<string>) {
    const replied = new Map<string, string>();
    for (const event of events.values()) {
      if (!CONTENT_KINDS.includes(event.kind)) continue;
      const rootId = threadReference(event)?.rootId;
      const channel = channelOf(event);
      if (!rootId || !channel || !channels.has(channel)) continue;
      if (event.pubkey !== viewer) replied.set(rootId, channel);
      else joined.add(rootId);
    }
    const missing = [...replied.keys()].filter(
      (id) => !events.has(id) && !askedRoots.has(id),
    );
    for (const group of chunks(missing, IDS_PER_READ)) {
      const found = await read({ ids: group, limit: group.length });
      const overlays: RelayEvent[] = [];
      await pages(
        { kinds: OVERLAY_KINDS, "#e": group },
        undefined,
        undefined,
        (event) => overlays.push(event),
      );
      // Only a read that finished counts as asked; a failed one is retried.
      for (const event of [...found, ...overlays])
        if (
          !events.has(event.id) &&
          channels.has(channelOf(event) ?? "") &&
          (OVERLAY_KINDS.includes(event.kind) ||
            (CONTENT_KINDS.includes(event.kind) && group.includes(event.id)))
        )
          roots.set(event.id, event);
      for (const id of group) askedRoots.add(id);
    }
    const unasked = [...replied.keys()].filter(
      (id) => !askedJoined.has(id) && !joined.has(id),
    );
    for (const group of chunks(unasked, IDS_PER_READ)) {
      const mine: string[] = [];
      await pages(
        { kinds: CONTENT_KINDS, authors: [viewer], "#e": group },
        undefined,
        undefined,
        (event) => {
          const rootId = threadReference(event)?.rootId;
          if (rootId && event.pubkey === viewer) mine.push(rootId);
        },
      );
      for (const rootId of mine) joined.add(rootId);
      for (const id of group) askedJoined.add(id);
    }
  }

  async function run() {
    const list = windowChannels(session.channels.list().channels, viewer).map(
      (channel) => channel.id,
    );
    const ids = new Set(list);
    const fresh = list.filter((id) => !covered.has(id));
    const until = now();
    // Newly listed channels, back to the window already read. Live events
    // in them before they were covered are caught by the head read below.
    if (fresh.length && Number.isFinite(state.from)) {
      await readChannels(fresh, state.from, undefined);
      for (const id of fresh) covered.add(id);
      head = true;
    }
    // Older history, down to what the pages ask for.
    if (wanted < state.from && !state.full) {
      const first = !Number.isFinite(state.from);
      const target = wanted;
      await readChannels(list, target, first ? undefined : state.from, true);
      await readCreations(target, first ? undefined : state.from);
      for (const id of list) covered.add(id);
      const full = events.size >= EVENT_CEILING;
      // A first read that reaches the ceiling still sets the window it read.
      publish({ from: full && !first ? state.from : target, full });
      // Live events are kept only once a window exists: read what arrived
      // while the first window was being read.
      if (first) head = true;
    }
    // The newest events, after a reconnect, a first or fresh read, or when a
    // page is shown again.
    if (head && Number.isFinite(state.from)) {
      let newest = state.from;
      for (const event of events.values())
        newest = Math.max(newest, event.created_at);
      const recent = Math.max(
        state.from,
        Math.min(newest, until) - LIVE_RESUME_LAG,
      );
      await readChannels(list, recent, undefined);
      await readCreations(recent, undefined);
      head = false;
      headAt = Date.now();
    }
    await readThreads(ids);
  }

  async function drain() {
    let attempt = 0;
    while (!disposed) {
      again = false;
      try {
        publish({ status: "loading", error: undefined });
        await run();
        attempt = 0;
        if (!again) {
          publish({ status: "ready", error: undefined });
          return;
        }
      } catch (error) {
        if (disposed || controller.signal.aborted) return;
        const delay = RETRY_MS[attempt];
        if (delay === undefined) {
          publish({
            status: "error",
            error:
              error instanceof Error && error.message
                ? error.message
                : "Activity could not be loaded.",
          });
          return;
        }
        attempt += 1;
        try {
          await wait(delay, controller.signal);
        } catch {
          return;
        }
      }
    }
  }

  function schedule() {
    if (disposed) return;
    if (work) {
      again = true;
      return;
    }
    work = drain().finally(() => {
      work = undefined;
      if (again && !disposed) schedule();
    });
  }

  const stopLive = session.subscribeLive(({ events: batch }) => {
    if (!Number.isFinite(state.from)) return;
    const channels = new Set(covered);
    let added = false;
    let reply = false;
    for (const event of batch) {
      if (event.created_at < state.from) continue;
      if (keep(channels)(event)) {
        added = true;
        if (threadReference(event)) reply = true;
      }
    }
    if (!added) return;
    publish();
    // A reply may name a root older than the window.
    if (reply) schedule();
  });
  let status = session.live.snapshot().status;
  const stopStatus = session.live.subscribe(() => {
    const next = session.live.snapshot().status;
    if (next === "connected" && status !== "connected") {
      head = true;
      schedule();
    }
    status = next;
  });
  const stopList = session.channels.subscribeList(() => {
    const listed = windowChannels(session.channels.list().channels, viewer);
    if (listed.some((channel) => !covered.has(channel.id))) schedule();
    else publish();
  });

  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Reads every channel back to `since` (unix seconds). */
    cover(since: number) {
      if (since >= wanted) return;
      wanted = since;
      schedule();
    },
    /** A page was shown again: read the newest events, at most every 30 s. */
    shown() {
      if (!Number.isFinite(state.from) || Date.now() - headAt < HEAD_GAP_MS)
        return;
      head = true;
      schedule();
    },
    retry() {
      if (state.status !== "error") return;
      schedule();
    },
    dispose() {
      disposed = true;
      controller.abort();
      stopLive();
      stopStatus();
      stopList();
      listeners.clear();
    },
  };
}

export type WindowStore = ReturnType<typeof createWindowStore>;

const stores = new WeakMap<object, WindowStore>();

/** The session's one window store. */
export function windowStore(session: WindowSession) {
  let store = stores.get(session);
  if (!store) {
    store = createWindowStore(session);
    stores.set(session, store);
  }
  return store;
}

const noSubscribe = () => () => {};
const IDLE: WindowState = Object.freeze({
  status: "idle",
  from: Number.POSITIVE_INFINITY,
  events: new Map(),
  roots: new Map(),
  joined: new Set<string>(),
  created: new Map(),
  full: false,
  revision: 0,
});

/** The window store's state, read back at least to `since`. */
export function useActivityWindow(
  session: WindowSession | undefined,
  since: number,
) {
  const store = session ? windowStore(session) : undefined;
  const state = useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    store?.snapshot ?? (() => IDLE),
    store?.snapshot ?? (() => IDLE),
  );
  useEffect(() => {
    store?.cover(since);
  }, [store, since]);
  useEffect(() => {
    store?.shown();
  }, [store]);
  return { state, store };
}
