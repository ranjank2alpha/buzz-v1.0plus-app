// @vitest-environment jsdom
/** The People page against a real session: only the relay is pretend. */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { ReadFilter, RelayEvent } from "../../features/relay/events";
import { createRelaySession } from "../../features/relay/session";
import { keypair, signed } from "../../features/relay/testing";
import { PeoplePage } from "./PeoplePage";
import { createPeopleStore } from "./store";

afterEach(cleanup);

it("offers people by name, tells namesakes apart and leaves agents out", async () => {
  const [me, relay, asha, dev, dev2, bot] = Array.from({ length: 6 }, keypair);
  if (!me || !relay || !asha || !dev || !dev2 || !bot) throw new Error();
  const profile = (who: typeof me, body: object) =>
    signed(who, {
      kind: 0,
      created_at: 1_800_000_000,
      content: JSON.stringify(body),
      tags: [],
    });
  const events = [
    signed(relay, {
      kind: 13534,
      created_at: 1_800_000_000,
      content: "",
      tags: [me, asha, dev, dev2, bot].map(({ pubkey }) => [
        "member",
        pubkey,
        "member",
      ]),
    }),
    profile(me, { name: "Ranjan" }),
    profile(asha, { name: "Asha" }),
    profile(dev, { name: "Dev" }),
    profile(dev2, { name: "Dev" }),
    profile(bot, { name: "Botty", is_agent: true }),
  ] as unknown as RelayEvent[];
  const owner = createRelaySession({
    viewer: me.pubkey,
    relayAuthor: relay.pubkey,
    media: () => undefined,
    query: async (filters: readonly ReadFilter[]) =>
      events.filter((event) =>
        filters.some(
          (filter) =>
            filter.kinds?.includes(event.kind) &&
            (!filter.authors || filter.authors.includes(event.pubkey)),
        ),
      ),
    subscribe: () => ({ update() {}, retry() {}, dispose() {} }),
  });
  const store = createPeopleStore({
    session: owner.session,
    host: {
      open: async () => [],
      seal: async () => {
        throw new Error("unused");
      },
      approve: async () => false,
    },
    viewer: me.pubkey,
    founders: [me.pubkey],
  });
  try {
    render(
      <PeoplePage
        store={store}
        session={owner.session}
        entries={{ current: {} }}
      />,
    );
    const add = await screen.findByRole("button", { name: "Add person" });
    await expect.poll(() => (add as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(add);
    const picker = await screen.findByLabelText(/Buzz account/);
    await expect.poll(() => (picker as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(picker);
    const names = (await screen.findAllByRole("option")).map(
      (option) => option.textContent,
    );
    expect(names).toEqual([
      "Asha",
      ...[dev, dev2]
        .map(({ pubkey }) => `Dev (${pubkey.slice(0, 8)}…)`)
        .sort((a, b) => a.localeCompare(b)),
      "Ranjan",
    ]);
  } finally {
    store.close();
    owner.dispose();
  }
});
