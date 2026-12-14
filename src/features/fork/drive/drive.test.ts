// @vitest-environment jsdom
import { File } from "node:buffer";
import { waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { RelaySession } from "../../relay/session";
import {
  attachmentMessage,
  UploadError,
  type UploadedAttachment,
} from "../../relay/attachments";
import { attachmentDraft } from "../../messages/attachment-draft";
import { DRIVE_CONNECT, driveEntries } from "./drive-format";

const native = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (actual) => ({
  ...(await actual<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => true,
}));
vi.mock("./drive", async (actual) => ({
  ...(await actual<typeof import("./drive")>()),
  uploadToDrive: native.upload,
}));
const { DriveConnectError } = await import("./drive");

const MiB = 1024 * 1024;
const file = (name: string, size: number, type = "") =>
  Object.defineProperty(new File(["x"], name, { type }), "size", {
    value: size,
  }) as unknown as globalThis.File;
const inDrive = (name: string, size: number): UploadedAttachment => ({
  name,
  url: "https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view",
  type: "application/zip",
  size,
  sha256: "b".repeat(64),
  drive: true,
});
const relayFile = (): UploadedAttachment => ({
  name: "notes.txt",
  url: `https://relay.test/media/${"a".repeat(64)}.txt`,
  type: "text/plain",
  size: 5,
  sha256: "a".repeat(64),
});
let n = 0;
function draft(
  relay: (file: globalThis.File) => Promise<UploadedAttachment>,
  prepare?: unknown,
) {
  const upload = vi.fn((file: globalThis.File) => relay(file));
  const session = {
    attachments: { upload, ...(prepare ? { prepare } : {}) },
  } as unknown as RelaySession;
  return { store: attachmentDraft(session, `drive-${n++}`, "c"), upload };
}
afterEach(() => native.upload.mockReset());

it("sends a document over 100 MiB to Drive without uploading it to the relay", async () => {
  const big = file("pull.zip", 193 * MiB, "application/zip");
  native.upload.mockResolvedValue(inDrive("pull.zip", big.size));
  const { store, upload } = draft(async () => relayFile());
  store.add([big]);
  const sent = await store.prepareForSend(new AbortController().signal);
  expect(upload).not.toHaveBeenCalled();
  expect(native.upload.mock.calls[0]?.[0]).toBe(big);
  expect(sent[0]?.drive).toBe(true);
  expect(store.snapshot()[0]?.drive).toBe("upload");
});

it("reroutes a file the relay refuses as too large, and retries straight to Drive", async () => {
  const { store, upload } = draft(async () => {
    throw new UploadError("size");
  });
  native.upload.mockRejectedValueOnce(new Error("Google Drive is busy."));
  store.add([file("small.pdf", 20 * MiB, "application/pdf")]);
  await waitFor(() => expect(store.snapshot()[0]?.status).toBe("error"));
  expect(upload).toHaveBeenCalledTimes(1);
  expect(store.snapshot()[0]?.drive).toBe("upload");
  native.upload.mockResolvedValue(inDrive("small.pdf", 20 * MiB));
  store.retry(store.snapshot()[0]?.id ?? "");
  await waitFor(() => expect(store.snapshot()[0]?.status).toBe("ready"));
  expect(upload).toHaveBeenCalledTimes(1);
});

it("asks to connect Google, then sends once retried, without a version", async () => {
  native.upload.mockRejectedValueOnce(
    new DriveConnectError({ code: "scope", message: "not allowed" }),
  );
  const { store } = draft(async () => relayFile());
  store.add([file("pull.zip", 193 * MiB)]);
  const id = store.snapshot()[0]?.id ?? "";
  store.setVersion(id, {
    id: "e".repeat(64),
    url: "https://relay.test/x",
  } as never);
  await waitFor(() => expect(store.snapshot()[0]?.drive).toBe("connect"));
  expect(store.snapshot()[0]?.error).toBe(DRIVE_CONNECT);
  native.upload.mockResolvedValue(inDrive("pull.zip", 193 * MiB));
  store.retry(id);
  const sent = await store.prepareForSend(new AbortController().signal);
  expect(sent[0]?.supersedes).toBeUndefined();
});

it("keeps today's limits in a composer that hands uploads to another window", () => {
  const { store } = draft(
    async () => relayFile(),
    async (f: unknown) => f,
  );
  expect(() =>
    store.add([file("huge.mov", 600 * MiB, "video/quicktime")]),
  ).toThrow(UploadError);
});

it("refuses a file over 2 GiB where Drive is used", () => {
  const { store } = draft(async () => relayFile());
  expect(() => store.add([file("huge.mov", 2049 * MiB)])).toThrow(/over 2 GiB/);
});

it("writes a Drive file as a link line with no imeta, and refuses other links", () => {
  const message = attachmentMessage(
    "See attached",
    [relayFile(), inDrive("pull_[final].zip", 202_271_334)],
    "https://relay.test",
  );
  expect(message.content).toBe(
    `See attached\n\n[notes.txt](<${relayFile().url}>)\n\n[pull\\_\\[final\\].zip](<https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view>) · 192.9 MB · Google Drive`,
  );
  expect(message.tags.filter(([name]) => name === "imeta")).toHaveLength(1);
  expect(() =>
    attachmentMessage("", [
      {
        ...inDrive("x.zip", 5),
        url: "https://evil.test/file/d/1AbCdEfGhIjKlMn/view",
      },
    ]),
  ).toThrow();
  expect(driveEntries(message.content)).toEqual(
    driveEntries([inDrive("pull.zip", 1)]),
  );
});
