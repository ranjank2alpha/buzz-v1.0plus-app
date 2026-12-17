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
import { AllFilesPage } from "./AllFilesPage";

const viewer = "f".repeat(64);
const alice = "a".repeat(64);
let next = 1;
const id = () => (next++).toString(16).padStart(64, "0");
const now = Math.floor(Date.now() / 1000);
const origin = "https://relay.test";

function upload(channelId: string, ago: number, name: string, mime: string) {
  const hash = id();
  const url = `${origin}/media/${hash}.bin`;
  return {
    id: id(),
    pubkey: alice,
    created_at: now - ago,
    kind: 9,
    content: `[${name}](<${url}>)`,
    tags: [
      ["h", channelId],
      [
        "imeta",
        `url ${url}`,
        `m ${mime}`,
        "size 2048",
        `x ${hash}`,
        `filename ${name}`,
      ],
    ],
    sig: "",
  } as RelayEvent;
}

function relayWith(events: RelayEvent[]) {
  const noop = () => () => {};
  const profiles = new Map();
  const list = {
    channels: [
      { id: "general", name: "general", members: [viewer, alice] },
      { id: "design", name: "design", members: [viewer, alice] },
    ],
  };
  const session = {
    viewer,
    snapshotRead: vi.fn(async ([filter]: readonly ReadFilter[]) =>
      filter?.["#h"]
        ? events.filter(
            (event) =>
              filter["#h"]?.includes(event.tags[0]?.[1] ?? "") &&
              (filter.since === undefined ||
                event.created_at >= filter.since) &&
              (filter.until === undefined || event.created_at <= filter.until),
          )
        : [],
    ),
    subscribeLive: noop,
    live: { snapshot: () => ({ status: "connected" }), subscribe: noop },
    channels: { list: () => list, subscribeList: noop },
    profiles: {
      snapshot: () => profiles,
      subscribe: noop,
      ensure: async () => {},
    },
    names: undefined,
    media: () => undefined,
  };
  const snapshot = {
    status: "ready",
    generation: 1,
    scope: "https://relay.test:viewer",
    origin,
    viewer,
    session,
  };
  return {
    snapshot: () => snapshot,
    subscribe: noop,
    retry() {},
    tryAgain() {},
    disconnect() {},
    clearCache: async () => {},
  };
}

afterEach(cleanup);

describe("All files page", () => {
  it("lists the last seven days' files, filters them, and goes to a message", async () => {
    const report = upload("general", 3600, "Q3 report.pdf", "application/pdf");
    const photo = upload("design", 7200, "mockup.png", "image/png");
    const old = upload(
      "general",
      9 * 86_400,
      "old plan.pdf",
      "application/pdf",
    );
    const openLink = vi.fn(() => true);
    render(
      <AllFilesPage
        relay={relayWith([report, photo, old]) as never}
        openLink={openLink}
      />,
    );
    await waitFor(() => expect(screen.getByText("Q3 report.pdf")).toBeTruthy());
    expect(screen.getByText("mockup.png")).toBeTruthy();
    expect(screen.queryByText("old plan.pdf")).toBeNull();
    expect(screen.getAllByText(/PDF · 2 KB · Someone · #general/)).toHaveLength(
      1,
    );
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "mock" },
    });
    expect(screen.queryByText("Q3 report.pdf")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Go to message" }));
    expect(openLink).toHaveBeenCalledWith(
      expect.stringContaining(`id=${photo.id}`),
    );
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Load older" }));
    await waitFor(() => expect(screen.getByText("old plan.pdf")).toBeTruthy());
  });
});
