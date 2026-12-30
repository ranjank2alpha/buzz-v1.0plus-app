import type { ReadFilter, RelayEvent } from "../relay/events";

const PAGE = 500;
const MAX_PAGES = 60;

/** Fork (k2alpha): every sealed envelope (kind 1059) addressed to `viewer`,
 * or a failure: never a partial answer. `until` is inclusive, since one pay
 * run signs many events in a second. */
export async function readEnvelopes(
  read: (
    filters: readonly ReadFilter[],
    options: { signal: AbortSignal },
  ) => Promise<readonly RelayEvent[]>,
  viewer: string,
  narrow: Pick<ReadFilter, "authors" | "since" | "consistency">,
  signal: AbortSignal,
): Promise<readonly RelayEvent[]> {
  const events = new Map<string, RelayEvent>();
  let until: number | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = await read(
      [
        {
          ...narrow,
          kinds: [1059],
          "#p": [viewer],
          ...(until === undefined ? {} : { until }),
          limit: PAGE,
        },
      ],
      { signal },
    );
    let fresh = 0;
    for (const event of batch)
      if (!events.has(event.id)) {
        events.set(event.id, event);
        fresh++;
      }
    if (!fresh) {
      if (batch.length >= PAGE)
        throw new Error("Not every sealed record could be read.");
      return [...events.values()];
    }
    until = Math.min(...batch.map((event) => event.created_at));
  }
  throw new Error("There are too many sealed records to read.");
}
