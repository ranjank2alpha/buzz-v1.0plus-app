import { invoke } from "@tauri-apps/api/core";

/** One Google connection per computer, shared by Google Meet and Gmail
 * (src-tauri/src/k2_google_meet.rs, k2_gmail.rs). */
export type GoogleStatus = Readonly<{ connected: boolean; gmail: boolean }>;

export const google = {
  status: () => invoke<GoogleStatus>("gmail_status"),
  connect: () => invoke<void>("google_meet_connect"),
  cancel: () => invoke<void>("google_meet_connect_cancel"),
  disconnect: () => invoke<void>("google_meet_disconnect"),
};

/** A native failure: `reconnect` (connect Google), `scope` (Gmail not
 * allowed on this connection), `offline`, or anything else. */
export type GoogleFailure = Readonly<{
  code: "reconnect" | "scope" | "offline" | "error";
  message: string;
}>;

export function failure(error: unknown): GoogleFailure {
  if (error && typeof error === "object" && "code" in error) {
    const { code, message } = error as { code?: unknown; message?: unknown };
    const known = ["reconnect", "scope", "offline", "error"] as const;
    return {
      code: known.find((value) => value === code) ?? "error",
      message:
        typeof message === "string" && message
          ? message
          : "Something went wrong. Try again.",
    };
  }
  return {
    code: "error",
    message:
      typeof error === "string"
        ? error
        : error instanceof Error
          ? error.message
          : "Something went wrong. Try again.",
  };
}
