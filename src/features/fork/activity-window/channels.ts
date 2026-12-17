import type { ChannelSummary } from "../../relay/contracts";
import { viewerMember } from "../../relay/membership";

/** Channels the window reads: the viewer's, not cached, no huddle rooms or
 * Solo chats. */
export function windowChannels(
  channels: readonly ChannelSummary[],
  viewer: string,
) {
  return channels.filter(
    (channel) =>
      !channel.cached &&
      !channel.huddle &&
      channel.channelType !== "solo" &&
      viewerMember(channel, viewer),
  );
}
