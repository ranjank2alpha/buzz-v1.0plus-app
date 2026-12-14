import { expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: vi.fn(async (command: string) =>
    command === "k2_version_recipient" ? "r".repeat(64) : null,
  ),
}));
vi.mock("./report", () => ({ startReporting: () => () => {} }));
const { apply } = await import("./index");

it("shows Team versions only while the recipient is signed in", async () => {
  let viewer = "x".repeat(64);
  let notify = () => {};
  const remove = vi.fn();
  const register = vi.fn(() => remove);
  const effects: (() => () => void)[] = [];
  await apply({
    relay: {
      snapshot: () => ({ viewer }),
      subscribe: (listener: () => void) => {
        notify = listener;
        return () => {};
      },
    },
    pages: { register },
    effect: (run: () => () => void) => effects.push(run),
  } as never);
  for (const run of effects) run();
  expect(register).not.toHaveBeenCalled();
  viewer = "r".repeat(64);
  notify();
  expect(register).toHaveBeenCalledOnce();
  viewer = "x".repeat(64);
  notify();
  expect(remove).toHaveBeenCalledOnce();
});
