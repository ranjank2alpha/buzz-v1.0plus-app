// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReadFilter, RelayEvent } from "../../features/relay/events";
import type { K2Read } from "../../features/relay/unread";
import { K2ActivityPage } from "./K2ActivityPage";

const viewer = "f".repeat(64);
const alice = "a".repeat(64);
let next = 1;
const id = () => (next++).toString(16).padStart(64, "0");
const now = Math.floor(Date.now() / 1000);

const msg = (
  channelId: string,
  ago: number,
  content: string,
  tags: string[][] = [],
): RelayEvent =>
  ({
    id: id(),
    pubkey: alice,
    created_at: now - ago,
    kind: 9,
    content,
    tags: [["h", channelId], ...tags],
    sig: "",
  }) as RelayEvent;

function relayWith(events: RelayEvent[], read = new Set<string>()) {
  const reads: ReadFilter[] = [];
  const noop = () => () => {};
  const profiles = new Map();
  const preferences = { data: { muted: [] } };
  const session = {
    viewer,
    snapshotRead: vi.fn(async ([filter]: readonly ReadFilter[]) => {
      if (filter) reads.push(filter);
      if (!filter?.["#h"]) return [];
      return events.filter(
        (event) =>
          filter["#h"]?.includes(event.tags[0]?.[1] ?? "") &&
          (filter.since === undefined || event.created_at >= filter.since) &&
          (filter.until === undefined || event.created_at <= filter.until),
      );
    }),
    subscribeLive: noop,
    live: { snapshot: () => ({ status: "connected" }), subscribe: noop },
    channels: {
      list: () => list,
      subscribeList: noop,
    },
    profiles: {
      snapshot: () => profiles,
      subscribe: noop,
      ensure: async () => {},
    },
    names: undefined,
    media: () => undefined,
    sidebarPreferences: {
      snapshot: () => preferences,
      subscribe: noop,
    },
    unread: {
      subscribeSync: noop,
      subscribeInbox: noop,
      k2: {
        read: (event: RelayEvent): K2Read => ({
          own: event.pubkey === viewer,
          quiet: false,
          mentioned: event.tags.some(
            ([name, value]) => name === "p" && value === viewer,
          ),
          unread: !read.has(event.id),
        }),
        followChoice: () => undefined,
      },
    },
  };
  const list = {
    channels: [
      { id: "general", name: "general", members: [viewer, alice] },
      { id: "dm", name: "", members: [viewer, alice], channelType: "dm" },
    ],
  };
  const snapshot = {
    status: "ready",
    generation: 1,
    scope: "https://relay.test:viewer",
    origin: "https://relay.test",
    viewer,
    session,
  };
  const relay = {
    snapshot: () => snapshot,
    subscribe: noop,
    retry() {},
    tryAgain() {},
    disconnect() {},
    clearCache: async () => {},
  };
  return { relay, reads };
}

afterEach(cleanup);

describe("K2 Activity page", () => {
  it("shows the last three days by tab, and opens a row's message", async () => {
    const mention = msg("general", 3600, "please look", [["p", viewer]]);
    const dm = msg("dm", 600, "are you free?");
    const old = msg("general", 5 * 86_400, "last week", [["p", viewer]]);
    const { relay } = relayWith([mention, dm, old], new Set([dm.id]));
    const open = vi.fn(async () => ({ status: "opened" }) as never);
    render(
      <K2ActivityPage relay={relay as never} navigator={{ open } as never} />,
    );
    await waitFor(() => expect(screen.getByText(/please look/)).toBeTruthy());
    expect(screen.getByText(/are you free\?/)).toBeTruthy();
    expect(screen.queryByText(/last week/)).toBeNull();
    // The Mentions tab counts its one unread row.
    fireEvent.click(screen.getByRole("tab", { name: /Mentions/ }));
    expect(screen.queryByText(/are you free\?/)).toBeNull();
    fireEvent.click(screen.getByText(/please look/));
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "conversation", channelId: "general" }),
    );
    // Load older reaches last week's mention.
    fireEvent.click(screen.getByRole("button", { name: "Load older" }));
    await waitFor(() => expect(screen.getByText(/last week/)).toBeTruthy());
  });

  it("waits for the connection", () => {
    const { relay } = relayWith([]);
    const connecting = { status: "connecting", generation: 0 };
    const offline = { ...relay, snapshot: () => connecting };
    render(
      <K2ActivityPage
        relay={offline as never}
        navigator={{ open: vi.fn() } as never}
      />,
    );
    expect(screen.getByRole("status").textContent).toMatch(/unavailable/);
  });

  it("a chord pressed again reselects its tab", async () => {
    const { relay } = relayWith([]);
    const navigator = { open: vi.fn() } as never;
    const view = render(
      <K2ActivityPage
        relay={relay as never}
        navigator={navigator}
        tab="threads"
        opening="1"
      />,
    );
    const selected = () =>
      screen
        .getAllByRole("tab")
        .find((tab) => tab.getAttribute("aria-selected") === "true")
        ?.textContent;
    expect(selected()).toMatch(/Threads/);
    fireEvent.click(screen.getByRole("tab", { name: /^All/ }));
    expect(selected()).toMatch(/All/);
    view.rerender(
      <K2ActivityPage
        relay={relay as never}
        navigator={navigator}
        tab="threads"
        opening="2"
      />,
    );
    await waitFor(() => expect(selected()).toMatch(/Threads/));
  });

  it("marks rows waiting on you, and the switch shows only those", async () => {
    const ask = msg("dm", 600, "can you check this?");
    const fyi = msg("general", 300, "fyi", [["mention-scope", "here"]]);
    const { relay } = relayWith([ask, fyi]);
    render(
      <K2ActivityPage
        relay={relay as never}
        navigator={{ open: vi.fn() } as never}
      />,
    );
    await waitFor(() =>
      expect(screen.getByText(/can you check this/)).toBeTruthy(),
    );
    expect(screen.getAllByText(/Waiting on you/).length).toBe(2);
    expect(screen.getByText(/fyi/)).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Waiting on you" }));
    expect(screen.queryByText(/fyi/)).toBeNull();
    expect(screen.getByText(/can you check this/)).toBeTruthy();
  });
});
