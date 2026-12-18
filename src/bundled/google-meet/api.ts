import { invoke } from "@tauri-apps/api/core";
import { callText } from "../../features/fork/calls/call";

export type GoogleMeeting = Readonly<{
  meetingUri: string;
  meetingCode?: string | null;
}>;

/** Native commands in src-tauri/src/k2_google_meet.rs. */
export const meet = {
  status: () => invoke<boolean>("google_meet_status"),
  connect: () => invoke<void>("google_meet_connect"),
  cancel: () => invoke<void>("google_meet_connect_cancel"),
  disconnect: () => invoke<void>("google_meet_disconnect"),
  create: () => invoke<GoogleMeeting>("google_meet_create"),
};

export const message = (error: unknown) =>
  typeof error === "string"
    ? error
    : error instanceof Error
      ? error.message
      : "Something went wrong. Try again.";

/** The call message posted in the conversation (design section 12). */
export const meetingText = (meeting: GoogleMeeting) =>
  callText(meeting.meetingUri);
