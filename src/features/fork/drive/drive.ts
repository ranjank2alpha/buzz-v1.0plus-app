import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { spoolFile } from "../../relay/native";
import type {
  UploadedAttachment,
  UploadProgress,
} from "../../relay/attachments";
import {
  checkDriveAttachment,
  DRIVE_CONNECT,
  DRIVE_MAX_BYTES,
  DRIVE_TOO_LARGE,
} from "./drive-format";
import { failure, type GoogleFailure } from "../google-account/api";

/** Fork (k2alpha, 1.0.17-2): files over Buzz's limits go to the sender's
 * Google Drive (docs/designs/fork-ports-1.0.md, section 6). The bytes are
 * spooled to the host as for a relay upload; the host sends them to Drive
 * with the Google token, which never reaches the webview. */

/** Drive uploads run in the desktop app, from a composer that uploads its own
 * files. A detached composer (`prepare` set, e.g. a Huddle window) hands its
 * uploads to the main window, which has no Drive path for them. */
export const driveAvailable = (
  attachments: { prepare?: unknown } | undefined,
): boolean => isTauri() && !!attachments && !attachments.prepare;

/** A Drive upload the person can fix by connecting Google. */
export class DriveConnectError extends Error {
  constructor(readonly reason: GoogleFailure) {
    super(DRIVE_CONNECT);
  }
}

/** Uploads `file` to the sender's Drive and shares it with their Workspace
 * domain. Typed Google failures: `reconnect` and `scope` become
 * `DriveConnectError`; others keep Google's message. */
export async function uploadToDrive(
  file: File,
  signal: AbortSignal,
  progress?: UploadProgress,
): Promise<UploadedAttachment> {
  signal.throwIfAborted();
  if (file.size > DRIVE_MAX_BYTES) throw new Error(DRIVE_TOO_LARGE);
  const id = crypto.randomUUID();
  const cancel = () =>
    void invoke("relay_upload_cancel", { id }).catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await invoke("k2_drive_upload_begin", { id, size: file.size });
    await spoolFile(id, file, signal);
    const result = await invoke<UploadedAttachment>(
      "k2_drive_upload",
      {},
      {
        headers: {
          "x-buzz-upload-id": id,
          "x-buzz-file-name": encodeURIComponent(file.name),
          "x-buzz-content-type": file.type || "application/octet-stream",
          ...(progress && {
            "x-buzz-upload-progress": new Channel<{
              sent: number;
              total: number;
            }>(({ sent, total }) => {
              if (!signal.aborted) progress(sent, total);
            }).toJSON(),
          }),
        },
      },
    );
    signal.throwIfAborted();
    return checkDriveAttachment({ ...result, name: file.name, drive: true });
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error;
    cancel();
    const reason = failure(error);
    if (reason.code === "reconnect" || reason.code === "scope")
      throw new DriveConnectError(reason);
    throw new Error(reason.message);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
