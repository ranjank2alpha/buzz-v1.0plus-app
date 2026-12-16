import type { ChannelSummary } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import type { ChannelDetailsCapability } from "../../features/relay/channel-details";
import { canAddMembers } from "../../features/channel-members/members";
import { generalAccessPolicy } from "../../features/channels/general-access";

/** Fork (k2alpha, 1.0.19-1): bulk channel changes, each the existing
 * single-channel operation run once per channel (design section 8). */

export type Action = "add" | "private" | "public";

/** Channels the page lists: not DMs or Solo chats. */
export const listed = (channel: ChannelSummary) =>
  channel.channelType !== "dm" && channel.channelType !== "solo";

/** Adding people follows the Members dialog's rule. */
export const canAdd = (
  session: Pick<RelaySession, "viewer" | "outbox">,
  channel: ChannelSummary,
) => canAddMembers(session, channel);

/** Changing privacy follows Settings → General access. */
export function canChangeAccess(
  details: Pick<ChannelDetailsCapability, "summaryAccess">,
  channel: ChannelSummary,
) {
  if (channel.cached) return false;
  const access = details.summaryAccess?.(channel);
  if (access) return access.canEdit;
  return (
    !channel.archived &&
    channel.channelType !== "dm" &&
    (channel.viewerRole === "owner" || channel.viewerRole === "admin")
  );
}

/** Why a channel can't be selected at all. */
export function lockedReason(channel: ChannelSummary) {
  if (channel.archived) return "Archived";
  if (channel.viewerRole === "guest") return "You're a guest here";
  return "Not a member";
}

export type Result =
  | { status: "waiting" }
  | { status: "running" }
  | { status: "done" }
  | { status: "skipped"; reason: string }
  | {
      status: "failed";
      error: string;
      /** Per person, for additions. */
      people?: ReadonlyMap<string, string>;
    };

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Adds every person to one channel in the same turn, so the session sends
 * one relay command for them. Resolves with the people it could not add. */
export async function addToChannel(
  add: RelaySession["memberAdditions"]["add"],
  channelId: string,
  people: readonly string[],
): Promise<Result> {
  const settled = await Promise.allSettled(
    people.map((pubkey) => add(channelId, pubkey)),
  );
  const failed = new Map<string, string>();
  settled.forEach((outcome, index) => {
    const pubkey = people[index];
    if (outcome.status === "rejected" && pubkey)
      failed.set(pubkey, message(outcome.reason));
  });
  return failed.size
    ? {
        status: "failed",
        error: `${failed.size} of ${people.length} could not be added.`,
        people: failed,
      }
    : { status: "done" };
}

/** Makes one channel private or public as Settings → General access does.
 * A save that went out unconfirmed is checked first; the channel is saved
 * again only if the change did not land. */
export async function setVisibility(
  details: ChannelDetailsCapability,
  channelId: string,
  target: "private" | "public",
): Promise<Result> {
  if (details.snapshot(channelId)?.status === "unconfirmed")
    await details.check(channelId);
  const base = await details.load(channelId);
  if (base.visibility === target)
    return { status: "skipped", reason: `Already ${target}` };
  if (!base.canEdit)
    throw new Error("You no longer have permission to change this channel.");
  await details.save(base, {
    ...base,
    ...generalAccessPolicy(target, base.joinRole),
  });
  return { status: "done" };
}

/** Runs `work` for each channel in turn, reporting as it goes. Stops before
 * the next channel once `stopped` says so. */
export async function runBatch(
  channels: readonly string[],
  work: (channelId: string) => Promise<Result>,
  report: (channelId: string, result: Result) => void,
  stopped: () => boolean,
) {
  for (const channelId of channels) report(channelId, { status: "waiting" });
  for (const channelId of channels) {
    if (stopped()) return;
    report(channelId, { status: "running" });
    let result: Result;
    try {
      result = await work(channelId);
    } catch (error) {
      result = { status: "failed", error: message(error) };
    }
    if (stopped()) return;
    report(channelId, result);
  }
}
