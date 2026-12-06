// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { LiveListener } from "../../features/relay/incoming";
import type { EventData } from "../../features/relay/events";
import { ActiveThreadsPanel } from "./ActiveThreadsPanel";

afterEach(cleanup);

const CHANNEL = "chan-1";
const id = (n: number) => n.toString(16).padStart(64, "0");
const A = "a".repeat(64);
const B = "b".repeat(64);
const now = Math.floor(Date.now() / 1000);

function message(
  n: number,
  at: number,
  content: string,
  pubkey = A,
  root?: number,
): EventData {
  return {
    id: id(n),
    pubkey,
    created_at: at,
    kind: 9,
    content,
    tags: [
      ["h", CHANNEL],
      ...(root === undefined
        ? []
        : [
            ["e", id(root), "", "root"],
            ["e", id(root), "", "reply"],
          ]),
    ],
  };
}

function setup(history: EventData[]) {
  let live: LiveListener | undefined;
  const readPage = vi.fn(async (_filters: unknown) => ({
    events: history,
    relayCount: history.length,
  }));
  const session = {
    viewer: A,
    readPage,
    subscribeLive: (listener: LiveListener) => {
      live = listener;
      return () => {
        live = undefined;
      };
    },
    channels: { list: () => ({ channels: [] }), subscribeList: () => () => {} },
  } as never;
  const openThread = vi.fn();
  const view = render(
    <ActiveThreadsPanel
      session={session}
      channelId={CHANNEL}
      openThread={openThread}
    />,
  );
  return {
    view,
    openThread,
    readPage,
    push: (events: EventData[]) =>
      live?.({ events: events as never, channelId: CHANNEL }),
  };
}

const titles = (view: ReturnType<typeof render>) =>
  [...view.container.querySelectorAll("li button")].map((b) => b.textContent);

it("lists threads by their latest reply and opens the one chosen", async () => {
  const { view, openThread, readPage } = setup([
    message(1, now - 900, "Older thread"),
    message(2, now - 800, "Newer thread"),
    message(3, now - 700, "reply to newer", B, 2),
    message(4, now - 60 * 5, "late reply to older", B, 1),
    message(5, now - 600, "No replies here"),
  ]);
  await waitFor(() =>
    expect(titles(view)).toEqual(["Older thread", "Newer thread"]),
  );
  expect(readPage.mock.calls[0]?.[0]).toEqual([
    expect.objectContaining({
      "#h": [CHANNEL],
      kinds: [9, 40002, 40008, 40003, 5, 9005, 40099],
    }),
  ]);
  expect(view.container.textContent).toContain("1 reply · last by");
  expect(view.container.textContent).toContain("5 minutes ago");
  fireEvent.click(view.getByText("Newer thread"));
  expect(openThread).toHaveBeenCalledWith(id(2));
});

it("moves a thread to the top when a reply arrives live; other channels are ignored", async () => {
  const { view, push } = setup([
    message(1, now - 900, "First"),
    message(2, now - 800, "Second"),
    message(3, now - 700, "r", B, 1),
    message(4, now - 600, "r", B, 2),
  ]);
  await waitFor(() => expect(titles(view)).toEqual(["Second", "First"]));
  act(() => {
    push([
      {
        ...message(6, now, "elsewhere", B, 2),
        tags: [
          ["h", "other"],
          ["e", id(2), "", "root"],
          ["e", id(2), "", "reply"],
        ],
      },
    ]);
  });
  expect(titles(view)).toEqual(["Second", "First"]);
  act(() => {
    push([message(7, now, "new reply", B, 1)]);
  });
  await waitFor(() => expect(titles(view)).toEqual(["First", "Second"]));
  expect(view.container.textContent).toContain("2 replies");
});

it("says so when there are no threads", async () => {
  const { view } = setup([message(1, now - 10, "Alone")]);
  await waitFor(() =>
    expect(view.container.textContent).toContain(
      "No threads in this channel yet.",
    ),
  );
});
