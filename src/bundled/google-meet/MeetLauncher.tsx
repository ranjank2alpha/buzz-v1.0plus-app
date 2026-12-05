import { useState } from "react";
import type { ChannelLauncherProps } from "../../features/panels/service";
import type { Notices } from "../../features/notices/service";
import type { RelayData } from "../../features/relay/service";
import { VideoConferenceIcon } from "../../shared/design-system/icons/index";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { meet, meetingText, message } from "./api";

/** In a conversation's header: create a Google Meet and post its link here.
 * Signs in to Google first when this computer has no connection yet. */
export function MeetLauncher({
  context,
  available,
  relay,
  notices,
}: Pick<ChannelLauncherProps, "context" | "available"> & {
  relay: RelayData;
  notices(): Notices | undefined;
}) {
  const [busy, setBusy] = useState(false);
  async function start() {
    if (busy) return;
    setBusy(true);
    try {
      if (!(await meet.status())) await meet.connect();
      const meeting = await meet.create();
      const connection = relay.snapshot();
      if (
        !available() ||
        connection.status !== "ready" ||
        connection.scope !== context.scope
      )
        throw new Error(
          `The meeting was created but could not be posted here. Its link: ${meeting.meetingUri}`,
        );
      await connection.session.messages.send(
        context.channelId,
        meetingText(meeting),
      );
    } catch (error) {
      void notices()?.show({
        title: "Couldn’t start a Google Meet",
        description: message(error),
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <IconButton
      size="toolbar"
      icon={<VideoConferenceIcon size={16} aria-hidden="true" />}
      aria-label="Start a Google Meet"
      title={busy ? "Starting a Google Meet…" : "Start a Google Meet"}
      aria-busy={busy || undefined}
      disabled={busy}
      onClick={() => void start()}
    />
  );
}
