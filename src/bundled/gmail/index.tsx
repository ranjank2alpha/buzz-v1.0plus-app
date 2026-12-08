import { isTauri } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { usePanelTabTitle } from "../../features/panels/PanelWorkspace";
import type { PanelProps } from "../../features/panels/service";
import type { ChannelSummary } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import { EnvelopeIcon } from "../../shared/design-system/icons/index";
import type { PluginModule } from "../../plugins/api";
import { AttachFromGmail } from "./AttachFromGmail";
import { EmailMessage } from "./EmailMessage";
import { PostEmailPanel } from "./PostEmailPanel";

// Fork (k2alpha): Gmail from Buzz, all on the person's request. Gmail is read
// and sent natively (src-tauri/src/k2_gmail.rs), on the Google connection
// shared with Google Meet; every send is confirmed in a native dialog.
export const inject = ["conversation", "panels", "relay"];

function eligible(channel: ChannelSummary, session: RelaySession) {
  return (
    !channel.cached &&
    !!session.attachments &&
    !!channel.members?.includes(session.viewer ?? "")
  );
}

const tabIcon = <EnvelopeIcon size="1rem" />;

export const apply: PluginModule["apply"] = (ctx) => {
  if (!isTauri()) return;
  ctx.conversation.registerTool({
    id: "attach",
    title: "Attach from Gmail",
    component: AttachFromGmail,
  });
  ctx.conversation.registerMessageAction({
    id: "email",
    title: "Send by email",
    icon: () => <EnvelopeIcon size={16} aria-hidden="true" />,
    matches: () => true,
    component: EmailMessage,
  });
  function Panel({ channelContext }: PanelProps) {
    usePanelTabTitle("Post an email", tabIcon);
    const state = useSyncExternalStore(ctx.relay.subscribe, ctx.relay.snapshot);
    if (
      !channelContext ||
      state.status !== "ready" ||
      state.scope !== channelContext.scope
    )
      return (
        <p role="status">Gmail is unavailable while the connection recovers.</p>
      );
    return (
      <PostEmailPanel
        key={`${state.scope}:${state.generation}:${channelContext.channelId}`}
        session={state.session}
        channelId={channelContext.channelId}
      />
    );
  }
  ctx.panels.register({
    id: "post-email",
    title: "Post an email",
    matches: () => false,
    channelMenu: { label: "Post an email here", eligible },
    component: Panel,
  });
};
