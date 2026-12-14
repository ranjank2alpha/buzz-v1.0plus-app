// @vitest-environment jsdom
import { File } from "node:buffer";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComposerAttachments } from "../../messages/ComposerAttachments";
import type { DraftAttachment } from "../../messages/attachment-draft";
import { DRIVE_CONNECT } from "./drive-format";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (actual) => ({
  ...(await actual<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
afterEach(cleanup);

const waiting = (id: string, name: string): DraftAttachment => ({
  id,
  file: new File(["x"], name) as unknown as globalThis.File,
  status: "error",
  error: DRIVE_CONNECT,
  drive: "connect",
});

it("connects Google from a waiting file, then retries every waiting file", async () => {
  let drive = false;
  invoke.mockImplementation(async (command: string) => {
    if (command === "google_status")
      return { connected: true, gmail: true, drive };
    if (command === "google_meet_connect") drive = true;
    return undefined;
  });
  const retry = vi.fn();
  render(
    <ComposerAttachments
      items={[waiting("a", "a.zip"), waiting("b", "b.zip")]}
      disabled={false}
      remove={() => {}}
      retry={retry}
      media={() => undefined}
    />,
  );
  expect(screen.getAllByText(DRIVE_CONNECT)).toHaveLength(2);
  fireEvent.click(
    screen.getByRole("button", { name: "Connect Google Drive to send a.zip" }),
  );
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(2));
  expect(invoke).toHaveBeenCalledWith("google_meet_connect");
});

it("shows a file in Drive as a Google Drive file, with no preview", () => {
  const ready: DraftAttachment = {
    id: "c",
    file: new File([], "clip.mp4", {
      type: "video/mp4",
    }) as unknown as globalThis.File,
    status: "ready",
    uploaded: {
      name: "clip.mp4",
      url: "https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view",
      type: "video/mp4",
      size: 600 * 1024 * 1024,
      sha256: "b".repeat(64),
      drive: true,
    },
  };
  const view = render(
    <ComposerAttachments
      items={[ready]}
      disabled={false}
      remove={() => {}}
      media={(url) => url}
    />,
  );
  expect(screen.getByText(/600\.0 MB · Google Drive/)).toBeTruthy();
  expect(view.container.querySelector("video")).toBeNull();
});
