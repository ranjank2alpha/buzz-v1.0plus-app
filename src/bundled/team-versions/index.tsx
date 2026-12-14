import { invoke, isTauri } from "@tauri-apps/api/core";
import type { PluginModule } from "../../plugins/api";
import { startReporting } from "./report";
import { TeamVersionsPage } from "./TeamVersionsPage";

// Fork (k2alpha, 1.0.17-3): every desktop app reports its version to the
// recipient set at build time; only the recipient gets the page.
export const inject = ["pages", "relay"];
export const apply: PluginModule["apply"] = async (ctx) => {
  if (!isTauri()) return;
  const recipient = await invoke<string | null>("k2_version_recipient").catch(
    () => null,
  );
  if (!recipient) return;
  const relay = ctx.relay;
  ctx.effect(() => startReporting(relay));
  ctx.effect(() => {
    let remove: (() => void) | undefined;
    const bind = () => {
      const recipientViewing = relay.snapshot().viewer === recipient;
      if (recipientViewing && !remove)
        remove = ctx.pages.register({
          id: "team-versions",
          title: "Team versions",
          layout: "document",
          primary: true,
          component: () => <TeamVersionsPage relay={relay} />,
        });
      else if (!recipientViewing && remove) {
        remove();
        remove = undefined;
      }
    };
    const stop = relay.subscribe(bind);
    bind();
    return () => {
      stop();
      remove?.();
    };
  });
};
