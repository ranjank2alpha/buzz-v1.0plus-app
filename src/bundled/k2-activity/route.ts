import type { JsonValue, OpenTarget } from "../../features/navigation/targets";
import {
  ACTIVITY_TABS,
  type ActivityTab,
} from "../../features/fork/k2-activity/model";

export const activityTarget = {
  version: 1,
  kind: "page",
  pluginId: "k2.activity",
  pageId: "activity",
} as const;

/** The tab a route names; buzz:// links carry it as a string. */
export function routeTab(
  params: JsonValue | undefined,
): ActivityTab | undefined {
  if (!params || typeof params !== "object" || Array.isArray(params)) return;
  const value = params as { readonly [key: string]: JsonValue };
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== "tab") return;
  return ACTIVITY_TABS.find((tab) => tab.id === value.tab)?.id;
}

export const isActivityRoute = (params: JsonValue) => !!routeTab(params);

export function tabOf(target: OpenTarget | undefined) {
  if (target?.kind !== "page" || target.route?.version !== 1) return;
  return routeTab(target.route.params);
}

export const tabTarget = (tab: ActivityTab): OpenTarget => ({
  ...activityTarget,
  route: { version: 1, params: { tab } },
});
