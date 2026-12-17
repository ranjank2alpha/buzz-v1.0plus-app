import type { PluginModule } from "../../plugins/api";
import type { ActivityTab } from "../../features/fork/k2-activity/model";
import { K2ActivityPage } from "./K2ActivityPage";
import { isActivityRoute, tabOf, tabTarget } from "./route";

// Fork (k2alpha, 1.0.19-3): Activity read from the relay by time window
// (docs/designs/fork-ports-1.0.md section 9).
export const inject = ["pages", "relay", "navigation", "shortcuts"];
export const apply: PluginModule["apply"] = (ctx) => {
  const relay = ctx.relay;
  const navigator = ctx.navigation;
  // The chords Buzz's Activity had; when both are on, Buzz's runs first.
  const chord = (
    id: string,
    title: string,
    key: string,
    order: number,
    tab: ActivityTab,
  ) =>
    ctx.shortcuts.register({
      id,
      title,
      binding: { key, mod: true, shift: true },
      order,
      allowInEditable: true,
      run: () => {
        void navigator.open(tabTarget(tab));
      },
    });
  chord("open-all", "Open K2 Activity", "a", 20, "all");
  chord("open-threads", "Open threads in K2 Activity", "t", 30, "threads");
  chord("open-mentions", "Open mentions in K2 Activity", "m", 40, "mentions");
  chord("open-dms", "Open DMs in K2 Activity", "k", 50, "dms");
  ctx.pages.register({
    id: "activity",
    title: "K2 Activity",
    layout: "workspace",
    primary: true,
    route: { version: 1, validate: isActivityRoute },
    component: ({ navigation }) => (
      <K2ActivityPage
        relay={relay}
        navigator={navigator}
        tab={tabOf(navigation?.target)}
        opening={navigation?.openingId}
      />
    ),
  });
};
