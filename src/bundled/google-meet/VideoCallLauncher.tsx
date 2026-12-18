import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { MAX_RUNG } from "../../features/fork/calls/call";
import { useIdentityNames } from "../../features/identity-names/react";
import type { Notices } from "../../features/notices/service";
import type { ChannelLauncherProps } from "../../features/panels/service";
import type { ChannelSummary } from "../../features/relay/contracts";
import { PublishDeferred } from "../../features/relay/outbox";
import type { RelayData } from "../../features/relay/service";
import type { RelaySession } from "../../features/relay/session";
import { VideoConferenceIcon } from "../../shared/design-system/icons/index";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { meet, meetingText, message } from "./api";
import styles from "./Calls.module.css";

/** People in a conversation who can be rung: members but the caller, never
 * agents. */
export function callablePeople(
  channel: ChannelSummary | undefined,
  viewer: string,
  isAgent: (pubkey: string) => boolean,
) {
  return (channel?.members ?? []).filter(
    (key) => key !== viewer && !isAgent(key),
  );
}

/** Creates a Meet and posts the call message, ringing `rung`. */
export async function placeCall(
  session: RelaySession,
  channelId: string,
  rung: readonly string[],
) {
  if (rung.length > MAX_RUNG)
    throw new Error(`Choose at most ${MAX_RUNG} people to ring.`);
  if (!(await meet.status())) await meet.connect();
  const meeting = await meet.create();
  const viewer = session.viewer ?? "";
  try {
    await session.messages.send(channelId, meetingText(meeting), [
      viewer,
      ...rung,
    ]);
  } catch (error) {
    throw new Error(
      `${
        error instanceof PublishDeferred
          ? "Buzz is offline, so the call wasn't placed."
          : `Couldn't place the call: ${message(error)}`
      } The meeting's link: ${meeting.meetingUri}`,
    );
  }
}

/** In a conversation's header: start a video call (design section 12). A DM
 * rings everyone in it; a channel asks who to ring. */
export function VideoCallLauncher({
  context,
  available,
  relay,
  notices,
}: Pick<ChannelLauncherProps, "context" | "available"> & {
  relay: RelayData;
  notices(): Notices | undefined;
}) {
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const connection = useSyncExternalStore(
    relay.subscribe,
    relay.snapshot,
    relay.snapshot,
  );
  const session =
    connection.status === "ready" && connection.scope === context.scope
      ? connection.session
      : undefined;
  const channel = session?.channels
    .list()
    .channels.find((item) => item.id === context.channelId);
  /** People to ring once every member's profile is known, so agents are
   * never rung. */
  async function members() {
    if (!session) return [];
    const keys = (channel?.members ?? []).filter(
      (key) => key !== session.viewer,
    );
    await session.profiles.ensure(keys, "foreground").catch(() => {});
    const profiles = session.profiles.snapshot();
    return callablePeople(
      channel,
      session.viewer ?? "",
      (key) => !!profiles.get(key)?.isAgent,
    );
  }
  async function call(rung: readonly string[] | "everyone") {
    if (busy) return;
    setBusy(true);
    try {
      if (!session || !available())
        throw new Error("Buzz isn't connected to this conversation.");
      await placeCall(
        session,
        context.channelId,
        rung === "everyone" ? await members() : rung,
      );
      setChoosing(false);
    } catch (error) {
      void notices()?.show({
        title: "Couldn’t start the video call",
        description: message(error),
      });
    } finally {
      setBusy(false);
    }
  }
  const start = () => {
    if (channel?.channelType === "dm") void call("everyone");
    else setChoosing(true);
  };
  return (
    <>
      <IconButton
        size="toolbar"
        icon={<VideoConferenceIcon size={16} aria-hidden="true" />}
        aria-label="Video call"
        title={busy ? "Starting a video call…" : "Video call"}
        aria-busy={busy || undefined}
        disabled={busy || !session}
        onClick={start}
      />
      {choosing && session && (
        <RingPicker
          session={session}
          channel={channel}
          busy={busy}
          cancel={() => setChoosing(false)}
          call={(rung) => void call(rung)}
        />
      )}
    </>
  );
}

const ONLINE = new Set(["online", "away"]);

/** Who to ring in a channel. Everyone online waits for presence. */
function RingPicker({
  session,
  channel,
  busy,
  cancel,
  call,
}: {
  session: RelaySession;
  channel: ChannelSummary | undefined;
  busy: boolean;
  cancel(): void;
  call(rung: readonly string[]): void;
}) {
  const name = useIdentityNames(session.names);
  const profiles = useSyncExternalStore(
    session.profiles.subscribe,
    session.profiles.snapshot,
    session.profiles.snapshot,
  );
  const members = channel?.members;
  useEffect(() => {
    void session.profiles.ensure(members ?? [], "background").catch(() => {});
  }, [members, session]);
  const agents = (members ?? [])
    .filter((key) => profiles.get(key)?.isAgent)
    .join(",");
  // A stable list: presence subscriptions follow it.
  const people = useMemo(
    () =>
      callablePeople(channel, session.viewer ?? "", (key) =>
        agents.split(",").includes(key),
      ),
    [channel, session, agents],
  );
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [statuses, setStatuses] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  useEffect(() => {
    const read = () =>
      setStatuses(
        new Map(people.map((key) => [key, session.presence.status(key)])),
      );
    const stops = people.map((key) => session.presence.subscribe(key, read));
    read();
    return () => {
      for (const stop of stops) stop();
    };
  }, [people, session]);
  const known = people.some((key) => statuses.get(key) !== "unknown");
  const online = people.filter((key) => ONLINE.has(statuses.get(key) ?? ""));
  const label = (key: string) =>
    name(key, profiles.get(key)?.name ?? "Someone");
  const toggle = (key: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(key);
    else next.delete(key);
    setPicked(next);
  };
  const tooMany = picked.size > MAX_RUNG;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
      title="Video call"
      description="Choose who to ring. Everyone in the channel can join from the call's link."
      actions={
        <>
          <Button onClick={cancel}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={tooMany}
            onClick={() => call([...picked])}
          >
            {picked.size ? `Call ${picked.size}` : "Call without ringing"}
          </Button>
        </>
      }
    >
      <div className={styles.picker}>
        <Button
          size="caption"
          variant="link"
          disabled={!known || !online.length}
          title={known ? undefined : "Checking who is online…"}
          onClick={() => setPicked(new Set(online))}
        >
          Everyone online{known ? ` (${online.length})` : ""}
        </Button>
        {tooMany && (
          <p role="alert" className="text-caption">
            Ring at most {MAX_RUNG} people at once.
          </p>
        )}
        {people.map((key) => (
          <Checkbox
            key={key}
            label={label(key)}
            description={
              ONLINE.has(statuses.get(key) ?? "") ? "Online" : undefined
            }
            checked={picked.has(key)}
            onCheckedChange={(on) => toggle(key, on)}
          />
        ))}
      </div>
    </Dialog>
  );
}
