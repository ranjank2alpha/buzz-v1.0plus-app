import { isTauri } from "@tauri-apps/api/core";
import type { PluginModule } from "../../plugins/api";
import type { Notices } from "../../features/notices/service";
import { VideoConferenceIcon } from "../../shared/design-system/icons/index";
import { MeetLauncher } from "./MeetLauncher";
import { GoogleAccountSettings } from "../../features/fork/google-account/GoogleAccountSettings";

// Fork (k2alpha): Google Meet as the clear-voice alternative to a Huddle.
// Sign-in and meeting creation are native (src-tauri/src/k2_google_meet.rs);
// the Settings card is the shared Google account card (Meet and Gmail).
export const inject = ["panels", "relay", "settingsCards"];
export const apply: PluginModule["apply"] = (ctx) => {
  if (!isTauri()) return;
  const notices = () => ctx.reflect.get("notices") as Notices | undefined;
  ctx.panels.register({
    id: "meet",
    title: "Google Meet",
    // Launcher only: the button acts at once and opens no panel.
    matches: () => false,
    channelLauncher: (props) => (
      <MeetLauncher {...props} relay={ctx.relay} notices={notices} />
    ),
    component: () => null,
  });
  // The one Google connection, shared with Gmail (k2.gmail connects from its
  // own dialogs too, so it works with this plugin turned off).
  ctx.settingsCards.register({
    id: "account",
    title: "Google account",
    icon: VideoConferenceIcon,
    personal: true,
    component: GoogleAccountSettings,
  });
};
