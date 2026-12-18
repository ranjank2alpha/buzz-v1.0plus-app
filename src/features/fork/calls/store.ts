/**
 * Fork (Calls, docs/designs/fork-ports-1.0.md section 12): the last 14 days
 * of calls that name this viewer, made and received, with their reactions,
 * from the relay and live traffic. One per session; small enough to load at
 * start for the badge and ringing.
 */
import { useEffect, useSyncExternalStore } from "react";
import type { MessageReaction } from "../../relay/contracts";
import type { ReadFilter, RelayEvent } from "../../relay/events";
import type { LiveBatch } from "../../relay/incoming";
import { reactionTarget } from "../../relay/reaction-target";
import { threadReference } from "../../relay/thread-reference";
import { callLink, callState, RING_SECONDS } from "./call";

export const CALL_DAYS = 14;
const DAY = 86_400;
const PAGE = 500;
const IDS_PER_READ = 100;
const RETRY_MS = [1000, 2000, 5000];

export type CallsSession = Readonly<{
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
  live: Readonly<{
    snapshot(): Readonly<{ status: string }>;
    subscribe(listener: () => void): () => void;
  }>;
}>;

export type CallRecord = Readonly<{
  id: string;
  channelId: string;
  /** The thread a call placed in a thread belongs to. */
  rootId?: string | undefined;
  authorId: string;
  createdAt: number;
  content: string;
  mentions: readonly string[];
  reactions: readonly MessageReaction[];
  /** When this computer heard it live (ms), for ringing. */
  heardAt?: number | undefined;
  /** The viewer has written in this conversation since the call. */
  answeredLater: boolean;
}>;

export type CallsState = Readonly<{
  status: "idle" | "loading" | "ready" | "error";
  error?: string | undefined;
  calls: readonly CallRecord[];
  revision: number;
}>;

const channelOf = (event: RelayEvent) => {
  const tags = event.tags.filter(([name]) => name === "h");
  return tags.length === 1 ? tags[0]?.[1] : undefined;
};
const targetOf = (event: RelayEvent) => reactionTarget(event);

const chunks = <T>(items: readonly T[], size: number) => {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size)
    out.push(items.slice(index, index + size));
  return out;
};

export function createCallsStore(
  session: CallsSession,
  now: () => number = () => Math.floor(Date.now() / 1000),
  clock: () => number = () => Date.now(),
) {
  const viewer = session.viewer ?? "";
  const listeners = new Set<() => void>();
  const calls = new Map<string, RelayEvent>();
  const reactions = new Map<string, RelayEvent>();
  const removed = new Set<string>();
  const heard = new Map<string, number>();
  /** Per conversation, the time of the viewer's latest message heard. */
  const written = new Map<string, number>();
  const controller = new AbortController();
  let disposed = false;
  let state: CallsState = Object.freeze({
    status: "idle",
    calls: [],
    revision: 0,
  });
  let work: Promise<void> | undefined;
  let again = false;

  const isCall = (event: RelayEvent) =>
    event.kind === 9 &&
    !!callLink(event.content) &&
    !!channelOf(event) &&
    event.tags.some(([name, value]) => name === "p" && value === viewer);

  function project() {
    const byTarget = new Map<string, RelayEvent[]>();
    for (const reaction of reactions.values()) {
      if (removed.has(reaction.id)) continue;
      const target = targetOf(reaction);
      if (!target) continue;
      const list = byTarget.get(target) ?? [];
      list.push(reaction);
      byTarget.set(target, list);
    }
    const floor = now() - CALL_DAYS * DAY;
    const list = [...calls.values()]
      .filter((event) => event.created_at >= floor)
      .map((event): CallRecord => {
        const grouped = new Map<string, { id: string; authorId: string }[]>();
        for (const reaction of byTarget.get(event.id) ?? []) {
          const items = grouped.get(reaction.content) ?? [];
          items.push({ id: reaction.id, authorId: reaction.pubkey });
          grouped.set(reaction.content, items);
        }
        const channelId = channelOf(event) ?? "";
        return Object.freeze({
          id: event.id,
          channelId,
          rootId: threadReference(event)?.rootId,
          authorId: event.pubkey,
          createdAt: event.created_at,
          content: event.content,
          mentions: event.tags.flatMap(([name, value]) =>
            name === "p" && value ? [value] : [],
          ),
          reactions: [...grouped].map(([content, events]) => ({
            content,
            events,
          })),
          heardAt: heard.get(event.id),
          answeredLater: (written.get(channelId) ?? -1) > event.created_at,
        });
      })
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    return list;
  }

  const publish = (patch: Partial<CallsState> = {}) => {
    if (disposed) return;
    state = Object.freeze({
      ...state,
      calls: project(),
      ...patch,
      revision: state.revision + 1,
    });
    for (const listener of listeners) listener();
  };

  const read = (filter: ReadFilter) => {
    const snapshotRead = session.snapshotRead;
    if (!snapshotRead) throw new Error("Reconnect to load calls.");
    return snapshotRead([filter], {
      signal: controller.signal,
      priority: "background",
    });
  };

  /** Every event of `filter`, newest first. The relay may return a short page
   * after access filtering, so only an empty page ends the walk. */
  async function pages(
    filter: Omit<ReadFilter, "limit">,
    take: (event: RelayEvent) => void,
  ) {
    let cursor: number | undefined;
    const seen = new Set<string>();
    for (;;) {
      const page = await read({
        ...filter,
        limit: PAGE,
        ...(cursor === undefined ? {} : { until: cursor }),
      });
      if (!page.length) return;
      let oldest = Number.POSITIVE_INFINITY;
      let fresh = false;
      for (const event of page) {
        oldest = Math.min(oldest, event.created_at);
        if (!seen.has(event.id)) fresh = true;
        seen.add(event.id);
        take(event);
      }
      const top = cursor ?? Number.POSITIVE_INFINITY;
      // `until` is inclusive: the next page starts at this page's oldest
      // second, and steps past it when the page brought nothing new (its
      // other events may have been filtered out after the limit).
      const next = fresh && oldest < top ? oldest : Math.min(oldest, top) - 1;
      if (next >= top) return;
      if (filter.since !== undefined && next < filter.since) return;
      cursor = next;
    }
  }

  async function run() {
    const since = now() - CALL_DAYS * DAY;
    await pages({ kinds: [9], "#p": [viewer], since }, (event) => {
      if (!isCall(event)) return;
      calls.set(event.id, event);
      // A call placed just before Buzz opened or reconnected rings for what
      // is left of its 45 seconds, if live replay has not brought it.
      const age = now() - event.created_at;
      if (!heard.has(event.id) && age >= -30 && age < RING_SECONDS)
        heard.set(event.id, clock() - age * 1000);
    });
    const ids = [...calls.keys()];
    for (const group of chunks(ids, IDS_PER_READ))
      await pages({ kinds: [7], "#e": group }, (event) => {
        if (event.kind === 7) reactions.set(event.id, event);
      });
    for (const group of chunks([...reactions.keys()], IDS_PER_READ))
      await pages({ kinds: [5], "#e": group }, (event) => {
        if (event.kind !== 5) return;
        for (const [name, id] of event.tags)
          if (name === "e" && id && reactions.get(id)?.pubkey === event.pubkey)
            removed.add(id);
      });
    // Whether the viewer has written in each conversation of a call since.
    const latest = new Map<string, number>();
    for (const event of calls.values()) {
      if (event.pubkey === viewer) continue;
      const channel = channelOf(event) ?? "";
      latest.set(
        channel,
        Math.min(latest.get(channel) ?? Infinity, event.created_at),
      );
    }
    for (const [channel, from] of latest) {
      if ((written.get(channel) ?? -1) > from) continue;
      const [mine] = await read({
        kinds: [9, 40002],
        authors: [viewer],
        "#h": [channel],
        since: from + 1,
        limit: 1,
      });
      if (mine)
        written.set(
          channel,
          Math.max(written.get(channel) ?? -1, mine.created_at),
        );
    }
  }

  async function drain() {
    let attempt = 0;
    while (!disposed) {
      again = false;
      try {
        publish({ status: "loading", error: undefined });
        await run();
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
                : "Calls could not be loaded.",
          });
          return;
        }
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  function refresh() {
    if (disposed) return;
    if (work) {
      again = true;
      return;
    }
    work = drain().finally(() => {
      work = undefined;
    });
  }

  const stopLive = session.subscribeLive(
    ({ events }) => {
      let changed = false;
      for (const event of events) {
        if (isCall(event)) {
          if (!heard.has(event.id)) heard.set(event.id, clock());
          if (!calls.has(event.id)) calls.set(event.id, event);
          changed = true;
        } else if (event.kind === 7 && calls.has(targetOf(event) ?? "")) {
          reactions.set(event.id, event);
          changed = true;
        } else if (event.kind === 5) {
          for (const [name, id] of event.tags)
            if (
              name === "e" &&
              id &&
              reactions.get(id)?.pubkey === event.pubkey
            ) {
              removed.add(id);
              changed = true;
            }
        }
        if (
          event.pubkey === viewer &&
          [9, 40002].includes(event.kind) &&
          channelOf(event)
        ) {
          const channel = channelOf(event) ?? "";
          if (event.created_at > (written.get(channel) ?? -1)) {
            written.set(channel, event.created_at);
            changed = true;
          }
        }
      }
      if (changed) publish();
    },
    { replay: true },
  );
  let status = session.live.snapshot().status;
  const stopStatus = session.live.subscribe(() => {
    const next = session.live.snapshot().status;
    if (next === "connected" && status !== "connected") refresh();
    status = next;
  });

  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Loads once; later calls read again. */
    ensure() {
      if (state.status === "idle") refresh();
    },
    refresh,
    /** A change to the clock alone: re-derive ringing and missed states. */
    tick() {
      publish();
    },
    dispose() {
      disposed = true;
      controller.abort();
      stopLive();
      stopStatus();
      listeners.clear();
    },
  };
}

export type CallsStore = ReturnType<typeof createCallsStore>;

const stores = new WeakMap<object, CallsStore>();

export function callsStore(session: CallsSession) {
  let store = stores.get(session);
  if (!store) {
    store = createCallsStore(session);
    stores.set(session, store);
  }
  return store;
}

const noSubscribe = () => () => {};
const IDLE: CallsState = Object.freeze({
  status: "idle",
  calls: [],
  revision: 0,
});

export function useCalls(session: CallsSession | undefined) {
  const store = session ? callsStore(session) : undefined;
  useEffect(() => store?.ensure(), [store]);
  return useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    store?.snapshot ?? (() => IDLE),
    store?.snapshot ?? (() => IDLE),
  );
}

/** The viewer is rung by this call now: heard live here within the last 45
 * seconds, stamped within Buzz's notification skew of when it was heard,
 * and not answered, declined or ended. */
export function ringingFor(call: CallRecord, viewer: string, nowMs: number) {
  if (call.authorId === viewer || call.heardAt === undefined) return false;
  if (nowMs - call.heardAt >= RING_SECONDS * 1000) return false;
  const heard = call.heardAt / 1000;
  if (call.createdAt < heard - 120 || call.createdAt > heard + 30) return false;
  const state = callState(call, Math.floor(nowMs / 1000));
  if (!state || state.ended || !state.rung.includes(viewer)) return false;
  const mine = state.state.get(viewer);
  // Before 45 s by its stamp the call reads ringing; past it, no answer.
  return mine === "ringing" || mine === "no-answer";
}

/** A call the viewer was rung by and did not take, not since answered by a
 * message of theirs in that conversation. */
export function missedFor(call: CallRecord, viewer: string, nowMs: number) {
  if (call.authorId === viewer || call.answeredLater) return false;
  const state = callState(call, Math.floor(nowMs / 1000));
  return (
    !!state &&
    state.rung.includes(viewer) &&
    state.state.get(viewer) === "no-answer" &&
    (call.heardAt === undefined || nowMs - call.heardAt >= RING_SECONDS * 1000)
  );
}
