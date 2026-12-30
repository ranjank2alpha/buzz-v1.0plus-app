// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const [viewer, asha, dev] = ["a", "b", "c"].map((c) => c.repeat(64));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) =>
    command === "k2_latest_release"
      ? "1.0.23-1"
      : [viewer, asha].map((pubkey, index) => ({
          pubkey,
          version: index ? "1.0.22-1" : "1.0.23-1",
          platform: "macos-aarch64",
          at: 1_800_000_000,
        })),
  ),
}));
vi.mock("../../features/relay/react", () => ({
  useRelayConnection: () => connection,
}));
vi.mock("../../features/relay/profile-selection", () => ({
  selectProfiles: () => undefined,
}));
vi.mock("../../features/identity-names/react", () => ({
  useIdentityNames: () => (pubkey: string) =>
    ({ [asha ?? ""]: "Asha", [dev ?? ""]: "Dev" })[pubkey] ?? "Me",
}));
const roster = {
  kind: 13534,
  tags: [viewer, asha, dev].map((key) => ["member", key, "member"]),
};
const connection = {
  status: "ready",
  viewer,
  session: {
    relayAuthor: "d".repeat(64),
    profiles: { ensure: async () => {} },
    agentChoices: { subscribe: () => () => {}, snapshot: () => undefined },
    readRemote: async ([filter]: { kinds: number[] }[]) =>
      filter?.kinds[0] === 13534 ? [roster] : [],
  },
};
const { TeamVersionsPage } = await import("./TeamVersionsPage");

it("lists who reported, who is behind and who has not reported", async () => {
  render(<TeamVersionsPage relay={{} as never} />);
  const row = (await screen.findByText("Asha")).closest("tr");
  expect(within(row as HTMLElement).getByText("Behind")).toBeInTheDocument();
  const silent = within(screen.getByRole("region", { name: "Not reported" }));
  expect(silent.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "Dev",
  ]);
});
