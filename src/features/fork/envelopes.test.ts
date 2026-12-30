/** Team versions and My Salary read envelopes other people signed, through
 * the real session. */
import { expect, it, vi } from "vitest";
import type { ReadFilter, RelayEvent } from "../relay/events";
import { createRelaySession } from "../relay/session";
import { readEnvelopes } from "./envelopes";
import { keypair, signed } from "../relay/testing";

it("hands the reader envelopes from every author, with strong reads allowed", async () => {
  const [viewer, relay, asha, dev] = [
    keypair(),
    keypair(),
    keypair(),
    keypair(),
  ];
  const now = 1_800_000_000;
  const envelope = (author: typeof viewer, at: number) =>
    signed(author, {
      kind: 1059,
      created_at: at,
      content: "sealed",
      tags: [["p", viewer.pubkey]],
    });
  const events = [viewer, asha, dev].map((author, index) =>
    envelope(author, now - index),
  );
  const query = vi.fn(async (filters: readonly ReadFilter[]) =>
    filters.some((filter) => filter.kinds?.includes(1059))
      ? (events as unknown as RelayEvent[])
      : [],
  );
  const owner = createRelaySession({
    viewer: viewer.pubkey,
    relayAuthor: relay.pubkey,
    media: () => undefined,
    query,
    subscribe: () => ({ update() {}, retry() {}, dispose() {} }),
  });
  try {
    const signal = new AbortController().signal;
    const versions = await readEnvelopes(
      owner.session.readRemote,
      viewer.pubkey,
      { since: now - 100 },
      signal,
    );
    expect(versions.map(({ pubkey }) => pubkey).sort()).toEqual(
      [viewer, asha, dev].map(({ pubkey }) => pubkey).sort(),
    );
    const salaries = await readEnvelopes(
      owner.session.readRemote,
      viewer.pubkey,
      { authors: [asha.pubkey, dev.pubkey], consistency: "strong" },
      signal,
    );
    expect(salaries.map(({ pubkey }) => pubkey)).toContain(asha.pubkey);
    expect(query.mock.calls.at(-1)?.[0][0]).toMatchObject({
      consistency: "strong",
    });
  } finally {
    owner.dispose();
  }
});

it("misses nothing where a page ends within one second", async () => {
  const all = Array.from({ length: 700 }, (_, index) => ({
    id: `e${index}`,
    created_at: 1_000 - Math.floor(index / 400),
  })) as unknown as RelayEvent[];
  const read = vi.fn(async ([filter]: readonly ReadFilter[]) =>
    all
      .filter(
        ({ created_at }) =>
          created_at <= (filter?.until ?? Number.POSITIVE_INFINITY),
      )
      .slice(0, filter?.limit),
  );
  const { signal } = new AbortController();
  expect(await readEnvelopes(read, "me", {}, signal)).toHaveLength(700);
});
