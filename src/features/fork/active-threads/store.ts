import { useEffect, useMemo, useState } from "react";
import type { EventData } from "../../relay/events";
import type { RelaySession } from "../../relay/session";
import { readChannelHistory } from "../file-versions/store";
import { type ActiveThread, activeThreads, THREAD_READ_KINDS } from "./threads";

export type ActiveThreadsState = Readonly<{
  status: "loading" | "ready" | "error";
  threads: readonly ActiveThread[];
  error?: string;
}>;

const KINDS = new Set(THREAD_READ_KINDS);

/** True for a live event of this channel that can change its threads. */
export function threadEvent(event: EventData, channelId: string) {
  return (
    KINDS.has(event.kind) &&
    event.tags.some((tag) => tag[0] === "h" && tag[1] === channelId)
  );
}

/** The channel's threads, latest reply first: the whole history read once,
 * then kept current from the session's live events while the panel is open. */
export function useActiveThreads(
  session: Pick<RelaySession, "readPage" | "subscribeLive">,
  channelId: string,
): ActiveThreadsState {
  const [events, setEvents] = useState<ReadonlyMap<string, EventData>>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    const live = new Map<string, EventData>();
    let loaded: Map<string, EventData> | undefined;
    const stop = session.subscribeLive((batch) => {
      const fresh = batch.events.filter((event) =>
        threadEvent(event, channelId),
      );
      if (!fresh.length) return;
      for (const event of fresh) live.set(event.id, event);
      if (loaded) {
        for (const event of fresh) loaded.set(event.id, event);
        setEvents(new Map(loaded));
      }
    });
    readChannelHistory(session, channelId, controller.signal, THREAD_READ_KINDS)
      .then((history) => {
        if (controller.signal.aborted) return;
        loaded = new Map(history.map((event) => [event.id, event]));
        for (const [id, event] of live) loaded.set(id, event);
        setEvents(new Map(loaded));
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          cause instanceof Error
            ? cause.message
            : "Threads could not be loaded.",
        );
      });
    return () => {
      controller.abort();
      stop();
    };
  }, [session, channelId]);
  const threads = useMemo(
    () => (events ? activeThreads(channelId, [...events.values()]) : []),
    [events, channelId],
  );
  if (error && !events) return { status: "error", threads, error };
  return { status: events ? "ready" : "loading", threads };
}
