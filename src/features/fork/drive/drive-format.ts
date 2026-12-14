import type { UploadedAttachment } from "../../relay/attachments";

/** Fork (k2alpha, 1.0.17-2): what a Google Drive file looks like in a draft
 * and a message (docs/designs/fork-ports-1.0.md, section 6). No host code:
 * `relay/attachments.ts` writes messages with it. */

/** The largest file sent to Drive (`MAX_DRIVE_BYTES` in `k2_drive.rs`). */
export const DRIVE_MAX_BYTES = 2 * 1024 * 1024 * 1024;

export const DRIVE_CONNECT =
  "Too large for Buzz. Connect Google Drive to send it.";

export const DRIVE_TOO_LARGE =
  "This file is over 2 GiB, the largest file Buzz sends through Google Drive.";

const DRIVE_URL =
  /^https:\/\/drive\.google\.com\/file\/d\/[A-Za-z0-9_-]{10,200}\/view$/;

/** One size text for the draft chip and the sent link line. */
export function fileSizeText(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** A Drive descriptor fit to write into a message; throws otherwise. */
export function checkDriveAttachment(item: UploadedAttachment) {
  if (
    !item.drive ||
    !DRIVE_URL.test(item.url) ||
    !Number.isSafeInteger(item.size) ||
    item.size < 1 ||
    item.size > DRIVE_MAX_BYTES
  )
    throw new Error(
      "This Google Drive file can’t be sent. Remove it and attach it again.",
    );
  return item;
}

const LINE_URL =
  /\(<(https:\/\/drive\.google\.com\/file\/d\/[A-Za-z0-9_-]{10,200}\/view)>\) · [^\n]* · Google Drive$/gm;

/** A message's Google Drive files as tag-like entries, so a resend can tell
 * whether they changed: from the descriptors before sending, or from the
 * link lines of a message already written. */
export function driveEntries(
  from: readonly UploadedAttachment[] | string,
): string[][] {
  const urls =
    typeof from === "string"
      ? Array.from(from.matchAll(LINE_URL), (match) => match[1] ?? "")
      : from.flatMap((item) => (item.drive ? [item.url] : []));
  return urls.map((url) => ["k2-drive", url]);
}
