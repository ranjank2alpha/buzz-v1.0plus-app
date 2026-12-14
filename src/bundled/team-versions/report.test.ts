// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { RelayData } from "../../features/relay/service";
import { startReporting } from "./report";

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

function relay(publish: (event: unknown) => Promise<string>) {
  const session = {
    live: {
      snapshot: () => ({ status: "connected" }),
      subscribe: () => () => {},
    },
    k2PublishEnvelope: vi.fn(publish),
  };
  return {
    session,
    relay: {
      snapshot: () => ({ status: "ready", scope: "origin:me", session }),
      subscribe: () => () => {},
    } as unknown as RelayData,
  };
}
const deps = (day: string) => ({
  version: async () => "1.0.17-3",
  seal: async () => ({ kind: 1059 }) as never,
  now: () => new Date(`${day}T10:00:00Z`),
});

it("sends once a day, and again after a failure", async () => {
  vi.useFakeTimers();
  let fail = true;
  const h = relay(async () => {
    if (fail) throw new Error("Socket still authenticating");
    return "id";
  });
  const stop = startReporting(h.relay, deps("2026-12-15"));
  await vi.waitFor(() =>
    expect(h.session.k2PublishEnvelope).toHaveBeenCalledTimes(1),
  );
  fail = false;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(h.session.k2PublishEnvelope).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(h.session.k2PublishEnvelope).toHaveBeenCalledTimes(2);
  stop();
  const next = startReporting(h.relay, deps("2026-12-16"));
  await vi.waitFor(() =>
    expect(h.session.k2PublishEnvelope).toHaveBeenCalledTimes(3),
  );
  next();
});
