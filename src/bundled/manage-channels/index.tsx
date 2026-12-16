import type { PluginModule } from "../../plugins/api";
import { ManageChannelsPage } from "./ManageChannelsPage";

/** The route a profile's Add to channels… opens: one person to pre-choose. */
export const personRoute = (params: unknown) =>
  params &&
  typeof params === "object" &&
  "person" in params &&
  typeof params.person === "string" &&
  /^[0-9a-f]{64}$/.test(params.person)
    ? params.person
    : undefined;

// Fork (k2alpha, 1.0.19-1): add people to, or change the privacy of, several
// channels at once.
export const inject = ["pages", "relay"];
export const apply: PluginModule["apply"] = (ctx) => {
  const relay = ctx.relay;
  ctx.pages.register({
    id: "manage-channels",
    title: "Manage channels",
    layout: "document",
    primary: true,
    route: {
      version: 1,
      validate: (params) => personRoute(params) !== undefined,
    },
    component: ({ navigation }) => {
      const target = navigation?.target;
      return (
        <ManageChannelsPage
          relay={relay}
          person={
            target?.kind === "page"
              ? personRoute(target.route?.params)
              : undefined
          }
        />
      );
    },
  });
};
