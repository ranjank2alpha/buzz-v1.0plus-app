// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveBatch } from "../../features/relay/incoming";
import type { RelayEvent } from "../../features/relay/events";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isVisible: async () => true,
    isMinimized: async () => false,
    show: async () => {},
    unminimize: async () => {},
  }),
}));
const { VideoCallLauncher } = await import("./VideoCallLauncher");
const { CallCard } = await import("./CallCard");
const { RingOverlay } = await import("./RingOverlay");
const { CallsPage, CallsBadge } = await import("./CallsPage");

const viewer = "f".repeat(64);
const ann = "a".repeat(64);
const bob = "b".repeat(64);
const agent = "9".repeat(64);
const LINK = "https://meet.google.com/abc-defg-hij";

function setup(channelType?: "dm") {
  const live = new Set<(batch: LiveBatch) => void>();
  const send = vi.fn(async () => "id");
  const reply = vi.fn(async () => "id");
  const react = vi.fn(async () => "id");
  const profiles = new Map([[agent, { isAgent: true }]]);
  const channels = {
    channels: [
      {
        id: "c1",
        name: "general",
        channelType,
        members: [viewer, ann, bob, agent],
      },
    ],
  };
  const noop = () => () => {};
  const session = {
    viewer,
    messages: { send, reply, react },
    channels: { list: () => channels, subscribeList: noop },
    profiles: {
      snapshot: () => profiles,
      subscribe: noop,
      ensure: async () => {},
    },
    presence: {
      status: (key: string) => (key === ann ? "online" : "offline"),
      subscribe: noop,
    },
    names: undefined,
    media: () => undefined,
    snapshotRead: async (
      _filters: readonly { "#p"?: readonly string[] }[],
    ): Promise<readonly RelayEvent[]> => [],
    subscribeLive(listener: (batch: LiveBatch) => void) {
      live.add(listener);
      return () => live.delete(listener);
    },
    live: { snapshot: () => ({ status: "connected" }), subscribe: noop },
  };
  const snapshot = {
    status: "ready",
    generation: 1,
    scope: "https://c.test:viewer",
    origin: "https://c.test",
    viewer,
    session,
  };
  const relay = { snapshot: () => snapshot, subscribe: noop };
  return {
    session,
    relay: relay as never,
    send,
    reply,
    react,
    emit(events: RelayEvent[]) {
      act(() => {
        for (const listener of live) listener({ events });
      });
    },
  };
}

const context = {
  scope: "https://c.test:viewer",
  channelId: "c1",
  channelName: "general",
  viewer,
  relayUrl: "wss://c.test",
};

beforeEach(() => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "google_meet_status") return true;
    if (command === "google_meet_create") return { meetingUri: LINK };
    if (command === "plugin:opener|open_url") return undefined;
    throw new Error(`unexpected ${command}`);
  });
});
afterEach(() => {
  cleanup();
  invoke.mockReset();
  localStorage.clear();
});

describe("Video call", () => {
  it("in a DM, rings every person in it, never agents", async () => {
    const h = setup("dm");
    render(
      <VideoCallLauncher
        context={context}
        available={() => true}
        relay={h.relay}
        notices={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Video call" }));
    await waitFor(() =>
      expect(h.send).toHaveBeenCalledWith("c1", `Video call · ${LINK}`, [
        viewer,
        ann,
        bob,
      ]),
    );
  });

  it("in a channel, asks who to ring, with Everyone online", async () => {
    const h = setup();
    render(
      <VideoCallLauncher
        context={context}
        available={() => true}
        relay={h.relay}
        notices={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Video call" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Everyone online/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Call 1" }));
    await waitFor(() =>
      expect(h.send).toHaveBeenCalledWith("c1", `Video call · ${LINK}`, [
        viewer,
        ann,
      ]),
    );
  });

  it("draws the call with each person's state, and joins", async () => {
    const h = setup();
    const message = {
      id: "1".repeat(64),
      channelId: "c1",
      authorId: ann,
      createdAt: Math.floor(Date.now() / 1000) - 100,
      content: `Video call · ${LINK}`,
      mentions: [ann, viewer, bob],
      reactions: [{ content: "❌", events: [{ id: "r", authorId: bob }] }],
      attachments: [],
    } as never;
    render(<CallCard message={message} relay={h.relay} />);
    expect(screen.getByText(/Declined/)).toBeTruthy();
    expect(screen.getByText(/No answer/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(invoke).toHaveBeenCalledWith("plugin:opener|open_url", {
      url: LINK,
    });
    expect(h.react).toHaveBeenCalledWith("1".repeat(64), "✅");
  });

  it("rings for a live call, and Decline offers quick replies", async () => {
    const h = setup();
    render(
      <RingOverlay relay={h.relay} navigator={{ open: vi.fn() } as never} />,
    );
    const call = {
      id: "2".repeat(64),
      pubkey: ann,
      created_at: Math.floor(Date.now() / 1000),
      kind: 9,
      content: `Video call · ${LINK}`,
      tags: [
        ["h", "c1"],
        ["p", ann],
        ["p", viewer],
      ],
      sig: "",
    } as RelayEvent;
    h.emit([call]);
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(h.react).toHaveBeenCalledWith(call.id, "❌");
    fireEvent.click(screen.getByRole("button", { name: "Can't talk now" }));
    expect(h.reply).toHaveBeenCalledWith("c1", call.id, "Can't talk now");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("counts missed calls until the Calls page is opened", async () => {
    const h = setup("dm");
    const badge = render(<CallsBadge relay={h.relay} />);
    const missed = {
      id: "3".repeat(64),
      pubkey: ann,
      created_at: Math.floor(Date.now() / 1000) - 300,
      kind: 9,
      content: `Video call · ${LINK}`,
      tags: [
        ["h", "c1"],
        ["p", ann],
        ["p", viewer],
      ],
      sig: "",
    } as RelayEvent;
    h.session.snapshotRead = async ([filter]) =>
      filter?.["#p"] ? [missed] : [];
    // A store is made per session: start one that sees the missed call.
    badge.unmount();
    const fresh = setup("dm");
    fresh.session.snapshotRead = h.session.snapshotRead;
    render(<CallsBadge relay={fresh.relay} />);
    await waitFor(() =>
      expect(screen.getByRole("img", { name: "1 missed call" })).toBeTruthy(),
    );
    render(
      <CallsPage
        relay={fresh.relay}
        navigator={{ open: vi.fn() } as never}
        notices={() => undefined}
      />,
    );
    expect(await screen.findByText(/Missed video call from/)).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("img", { name: "1 missed call" })).toBeNull(),
    );
  });
});
