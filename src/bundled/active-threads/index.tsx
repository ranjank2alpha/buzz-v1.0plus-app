import type { Context } from "@deepseek-ai/cordis";
import { useSyncExternalStore } from "react";
import { usePanelTabTitle } from "../../features/panels/PanelWorkspace";
import type { PanelProps } from "../../features/panels/service";
import type { ChannelSummary } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import { ThreadIcon } from "../../shared/design-system/icons";
import { ActiveThreadsPanel } from "./ActiveThreadsPanel";

export const inject = ["panels", "relay", "navigation"];

function eligible(channel: ChannelSummary, session: RelaySession) {
  return !channel.cached && !!channel.members?.includes(session.viewer ?? "");
}

const tabIcon = <ThreadIcon size="1rem" />;

export function apply(ctx: Context) {
  function Panel({ channelContext }: PanelProps) {
    usePanelTabTitle("Active threads", tabIcon);
    const state = useSyncExternalStore(ctx.relay.subscribe, ctx.relay.snapshot);
    if (
      !channelContext ||
      state.status !== "ready" ||
      state.scope !== channelContext.scope
    )
      return (
        <p role="status">
          Threads are unavailable while the connection recovers.
        </p>
      );
    const { origin, viewer } = state;
    const channelId = channelContext.channelId;
    const openThread = (rootId: string) => {
      if (!origin || !viewer) return;
      void ctx.navigation.open({
        version: 1,
        kind: "conversation",
        scope: { viewer, communityOrigin: origin },
        channelId,
        messageId: rootId,
        threadRootId: rootId,
      });
    };
    return (
      <ActiveThreadsPanel
        key={`${state.scope}:${state.generation}:${channelId}`}
        session={state.session}
        channelId={channelId}
        openThread={openThread}
      />
    );
  }
  ctx.panels.register({
    id: "active-threads",
    title: "Active threads",
    matches: () => false,
    channelMenu: { label: "Active threads", eligible },
    component: Panel,
  });
}
