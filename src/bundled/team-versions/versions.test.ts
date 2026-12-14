import { expect, it, vi } from "vitest";
import {
  compareVersions,
  newestPerDevice,
  readEnvelopes,
  reportDue,
} from "./versions";

it("compares fork versions part by part", () => {
  expect(compareVersions("1.0.17-3", "1.0.17-2")).toBeGreaterThan(0);
  expect(compareVersions("1.0.17-2", "1.0.9-1")).toBeGreaterThan(0);
  expect(compareVersions("1.0.17", "1.0.17-1")).toBeLessThan(0);
  expect(compareVersions("1.0.17-3", "1.0.17-3")).toBe(0);
});

it("keeps the newest report per person and computer", () => {
  const rows = newestPerDevice([
    { pubkey: "a", version: "1.0.17-2", platform: "windows-x86_64", at: 1 },
    { pubkey: "a", version: "1.0.17-3", platform: "windows-x86_64", at: 2 },
    { pubkey: "a", version: "1.0.14-1", platform: "macos-aarch64", at: 3 },
  ]);
  expect(rows.map((row) => row.version).sort()).toEqual([
    "1.0.14-1",
    "1.0.17-3",
  ]);
});

it("reports after an update and once a day", () => {
  expect(reportDue(undefined, "1.0.17-3", "2026-12-15")).toBe(true);
  expect(
    reportDue(
      { version: "1.0.17-3", day: "2026-12-15" },
      "1.0.17-3",
      "2026-12-15",
    ),
  ).toBe(false);
  expect(
    reportDue(
      { version: "1.0.17-2", day: "2026-12-15" },
      "1.0.17-3",
      "2026-12-15",
    ),
  ).toBe(true);
  expect(
    reportDue(
      { version: "1.0.17-3", day: "2026-12-14" },
      "1.0.17-3",
      "2026-12-15",
    ),
  ).toBe(true);
});

it("pages back past the relay's 500 events per read", async () => {
  const now = 2_000_000;
  const event = (at: number) => ({ created_at: at }) as never;
  const read = vi
    .fn()
    .mockResolvedValueOnce(
      Array.from({ length: 500 }, (_, i) => event(now - i)),
    )
    .mockResolvedValueOnce([event(now - 600)]);
  const events = await readEnvelopes(
    read,
    "me",
    now,
    new AbortController().signal,
  );
  expect(events).toHaveLength(501);
  expect(read.mock.calls[1]?.[0][0]).toMatchObject({
    kinds: [1059],
    "#p": ["me"],
    until: now - 500,
    limit: 500,
  });
});
