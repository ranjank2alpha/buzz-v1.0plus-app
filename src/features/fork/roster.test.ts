import { expect, it } from "vitest";
import type { ReadFilter, RelayEvent } from "../relay/events";
import { createRelaySession } from "../relay/session";
import { keypair, signed } from "../relay/testing";
import { readMembers } from "./roster";

const NOW = 1_800_000_000;

async function membersOf(tags: string[][] | undefined) {
  const [viewer, relay] = [keypair(), keypair()];
  const owner = createRelaySession({
    viewer: viewer.pubkey,
    relayAuthor: relay.pubkey,
    media: () => undefined,
    query: async (filters: readonly ReadFilter[]) =>
      tags && filters.some((filter) => filter.kinds?.includes(13534))
        ? ([
            signed(relay, {
              kind: 13534,
              created_at: NOW,
              content: "",
              tags,
            }),
          ] as unknown as RelayEvent[])
        : [],
    subscribe: () => ({ update() {}, retry() {}, dispose() {} }),
  });
  try {
    return await readMembers(owner.session, new AbortController().signal);
  } finally {
    owner.dispose();
  }
}

it("reads everyone the relay names as a member", async () => {
  const [asha, dev] = [keypair().pubkey, keypair().pubkey];
  expect(
    await membersOf([
      ["-"],
      ["member", asha, "owner"],
      ["member", dev, "member"],
      ["member", dev, "member"],
      ["member", "not a key", "member"],
    ]),
  ).toEqual([asha, dev]);
  expect(await membersOf(undefined)).toBeUndefined();
});
