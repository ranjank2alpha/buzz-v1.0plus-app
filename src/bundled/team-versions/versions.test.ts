import { expect, it } from "vitest";
import { compareVersions, newestPerDevice, reportDue } from "./versions";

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
