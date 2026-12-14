import { expect, it, vi } from "vitest";
import type { ChannelDetailsCapability } from "../../features/relay/channel-details";
import type { ChannelSummary } from "../../features/relay/contracts";
import {
  addToChannel,
  canChangeAccess,
  runBatch,
  setVisibility,
} from "./batch";

it("adds everyone to a channel in one turn and names who failed", async () => {
  let turn = 0;
  const started: number[] = [];
  const add = vi.fn(async (_channel: string, pubkey: string) => {
    started.push(turn);
    if (pubkey === "agent")
      throw new Error("This agent only joins when its owner adds it.");
  });
  queueMicrotask(() => turn++);
  const result = await addToChannel(add as never, "c", ["a", "agent", "b"]);
  expect(started).toEqual([0, 0, 0]);
  expect(result).toMatchObject({ status: "failed" });
  expect(result.status === "failed" && [...(result.people ?? [])]).toEqual([
    ["agent", "This agent only joins when its owner adds it."],
  ]);
});

function details(state: {
  visibility: "public" | "private";
  attempt?: "unconfirmed" | undefined;
}) {
  const capability = {
    available: true,
    snapshot: vi.fn(() =>
      state.attempt ? { status: state.attempt } : undefined,
    ),
    check: vi.fn(async () => {
      state.attempt = undefined;
      state.visibility = "private";
    }),
    load: vi.fn(async () => ({
      channelId: "c",
      version: "1",
      canEdit: true,
      name: "c",
      description: "",
      visibility: state.visibility,
      joinRole: "member" as const,
    })),
    save: vi.fn(async (_base: unknown, _draft: unknown) => {}),
  };
  return capability as unknown as ChannelDetailsCapability & typeof capability;
}

it("checks an unconfirmed save first and does not save again when it landed", async () => {
  const capability = details({ visibility: "public", attempt: "unconfirmed" });
  expect(await setVisibility(capability, "c", "private")).toMatchObject({
    status: "skipped",
  });
  expect(capability.check).toHaveBeenCalledOnce();
  expect(capability.save).not.toHaveBeenCalled();
});

it("makes a channel public as Settings does, so anyone can post", async () => {
  const capability = details({ visibility: "private" });
  expect(await setVisibility(capability, "c", "public")).toEqual({
    status: "done",
  });
  expect(capability.save.mock.calls[0]?.[1]).toMatchObject({
    visibility: "public",
    joinRole: "member",
  });
});

it("runs channel by channel, keeps going after a failure, and stops when left", async () => {
  const seen: string[] = [];
  let left = false;
  await runBatch(
    ["a", "b", "c"],
    async (id) => {
      if (id === "a") throw new Error("Refused");
      if (id === "b") left = true;
      return { status: "done" };
    },
    (id, result) => seen.push(`${id}:${result.status}`),
    () => left,
  );
  expect(seen).toEqual([
    "a:waiting",
    "b:waiting",
    "c:waiting",
    "a:running",
    "a:failed",
    "b:running",
  ]);
});

it("never offers privacy changes on a channel read from the device cache", () => {
  const channel = {
    id: "c",
    name: "c",
    viewerRole: "owner",
    cached: true,
  } as unknown as ChannelSummary;
  expect(
    canChangeAccess(
      { summaryAccess: () => ({ canEdit: true }) as never },
      channel,
    ),
  ).toBe(false);
  expect(
    canChangeAccess({ summaryAccess: () => ({ canEdit: true }) as never }, {
      ...channel,
      cached: undefined,
    } as unknown as ChannelSummary),
  ).toBe(true);
});
