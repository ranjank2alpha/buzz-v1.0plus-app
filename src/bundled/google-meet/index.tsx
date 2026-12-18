import { isTauri } from "@tauri-apps/api/core";
import type { PluginModule } from "../../plugins/api";
import type { Notices } from "../../features/notices/service";
import { isCallContent } from "../../features/fork/calls/call";
import { VideoConferenceIcon } from "../../shared/design-system/icons/index";
import { savedPluginPins, savePluginPins } from "../../app/shell/plugin-pins";
import { addPinsByLabel } from "../../app/shell/presentation";
import { CallCard } from "./CallCard";
import { CallsBadge, CallsPage } from "./CallsPage";
import { RingOverlay } from "./RingOverlay";
import { VideoCallLauncher } from "./VideoCallLauncher";
import { GoogleAccountSettings } from "../../features/fork/google-account/GoogleAccountSettings";

const PLUGIN = "k2.google-meet";
const PINNED_ONCE = "k2.calls.pinned";

/** Buzz draws a page's count only for pinned plugins: pin Calls once on this
 * device, where it falls A–Z, when the person keeps their own pins without
 * it. Without saved pins every plugin that's on is already a pin. */
function pinOnce(pages: () => Parameters<typeof addPinsByLabel>[2]) {
  try {
    if (localStorage.getItem(PINNED_ONCE)) return;
    const pins = savedPluginPins();
    if (
      !pins ||
      pins.includes(PLUGIN) ||
      savePluginPins(addPinsByLabel(pins, [PLUGIN], pages())) !== false
    )
      localStorage.setItem(PINNED_ONCE, "1");
  } catch {}
}

// Fork (k2alpha): Video call (Google Meet that rings) and the Calls page,
// design section 12. Sign-in and meeting creation are native
// (src-tauri/src/k2_google_meet.rs), so placing a call needs the desktop; the
// call card, ringing and Calls work everywhere.
export const inject = [
  "panels",
  "relay",
  "settingsCards",
  "pages",
  "conversation",
  "navigation",
];
export const apply: PluginModule["apply"] = (ctx) => {
  const notices = () => ctx.reflect.get("notices") as Notices | undefined;
  const relay = ctx.relay;
  ctx.conversation.registerMessage({
    id: "video-call",
    title: "Video call",
    matches: (message) =>
      !message.forward && !message.membership && isCallContent(message.content),
    component: ({ message }) => <CallCard message={message} relay={relay} />,
  });
  ctx.pages.registerOverlay({
    id: "ring",
    component: () => <RingOverlay relay={relay} navigator={ctx.navigation} />,
  });
  ctx.pages.register({
    id: "calls",
    title: "Calls",
    layout: "workspace",
    primary: true,
    badge: () => <CallsBadge relay={relay} />,
    component: () => (
      <CallsPage relay={relay} navigator={ctx.navigation} notices={notices} />
    ),
  });
  pinOnce(() => ctx.pages.snapshot());
  if (!isTauri()) return;
  ctx.panels.register({
    id: "meet",
    title: "Video call",
    // Launcher only: the button acts at once and opens no panel.
    matches: () => false,
    channelLauncher: (props) => (
      <VideoCallLauncher {...props} relay={relay} notices={notices} />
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
