import {
  type ReactNode,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useActivityWindow } from "../../features/fork/activity-window/store";
import {
  ACTIVITY_TABS,
  activityLists,
  type ActivityRow,
  type ActivityTab,
} from "../../features/fork/k2-activity/model";
import type { Navigation } from "../../features/navigation/controller";
import { buzzLinkTarget } from "../../features/navigation/buzz-links";
import { useIdentityNames } from "../../features/identity-names/react";
import { channelText } from "../../features/channels/channel-icon";
import type { ChannelSummary, Profile } from "../../features/relay/contracts";
import type { RelayData } from "../../features/relay/service";
import type { RelaySession } from "../../features/relay/session";
import { useRelayConnection } from "../../features/relay/react";
import { messagePreview } from "../../features/notifications/content";
import { MessageListRow } from "../../features/messages/MessageListRow";
import { avatarMedia } from "../../shared/avatar-source";
import { relativeTimestamp } from "../../shared/relative-timestamp";
import { BellIcon } from "../../shared/design-system/icons";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { Button } from "../../shared/design-system/ui/Button";
import { FullPageSurface } from "../../shared/design-system/ui/FullPageSurface";
import {
  PanelHeader,
  PanelHeaderLabel,
} from "../../shared/design-system/ui/PanelHeader";
import { Tabs } from "../../shared/design-system/ui/Tabs";
import { dmLabel } from "../inbox/dm-label";
import { useActivityMutes } from "../inbox/useActivityMutes";
import { messageLink } from "../files/links";
import styles from "./K2Activity.module.css";

/** Days the page opens on, and each Load older adds. */
export const ACTIVITY_DAYS = 3;
const DAY = 86_400;

/** Counts a source's notifications, so a memo can depend on them. */
function useSignal(subscribe: (listener: () => void) => () => void) {
  const [count, setCount] = useState(0);
  useEffect(() => subscribe(() => setCount((value) => value + 1)), [subscribe]);
  return count;
}

export function K2ActivityPage({
  relay,
  navigator,
  tab: routed,
  opening,
}: {
  relay: RelayData;
  navigator: Navigation;
  tab?: ActivityTab | undefined;
  /** This opening of the page: a chord pressed again reselects its tab. */
  opening?: string | undefined;
}) {
  const connection = useRelayConnection(relay);
  if (connection.status !== "ready" || !connection.session.viewer)
    return (
      <Frame>
        <p role="status" className={styles.notice}>
          K2 Activity is unavailable while the connection recovers.
        </p>
      </Frame>
    );
  return (
    <ActivityView
      key={`${connection.scope}:${connection.generation}`}
      session={connection.session}
      viewer={connection.session.viewer}
      origin={connection.origin}
      navigator={navigator}
      routed={routed}
      opening={opening}
    />
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="h-full min-h-0">
      <FullPageSurface aria-label="K2 Activity">
        <div data-buzz-ui="" className={styles.page}>
          <PanelHeader
            title={
              <PanelHeaderLabel
                title="K2 Activity"
                icon={<BellIcon size="1rem" />}
              />
            }
          />
          {children}
        </div>
      </FullPageSurface>
    </div>
  );
}

function ActivityView({
  session,
  viewer,
  origin,
  navigator,
  routed,
  opening,
}: {
  session: RelaySession;
  viewer: string;
  origin: string | undefined;
  navigator: Navigation;
  routed: ActivityTab | undefined;
  opening: string | undefined;
}) {
  const [tab, setTab] = useState<ActivityTab>(routed ?? "all");
  // Each opening with a tab shows it, even the same tab opened again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `opening` marks a new opening
  useEffect(() => {
    if (routed) setTab(routed);
  }, [routed, opening]);
  const [opened] = useState(() => Math.floor(Date.now() / 1000));
  const [days, setDays] = useState(ACTIVITY_DAYS);
  const since = opened - days * DAY;
  const { state, store } = useActivityWindow(session, since);
  const list = useSyncExternalStore(
    session.channels.subscribeList,
    session.channels.list,
    session.channels.list,
  );
  const profiles = useSyncExternalStore(
    session.profiles.subscribe,
    session.profiles.snapshot,
    session.profiles.snapshot,
  );
  const name = useIdentityNames(session.names);
  const muted = useActivityMutes(session);
  // Read marks change without new events: re-read them on Buzz's signals.
  const readRevision = useSignal(session.unread.subscribeSync);
  const inboxRevision = useSignal(session.unread.subscribeInbox);
  const marks = session.unread.k2;
  // `state` is new whenever the store's events change; the two revisions
  // stand for read-state changes, which `marks.read` reads.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const lists = useMemo(
    () =>
      marks
        ? activityLists({
            viewer,
            since,
            events: state.events,
            roots: state.roots,
            joined: state.joined,
            channels: list.channels,
            muted,
            read: marks.read,
            followChoice: marks.followChoice,
            authors: session,
          })
        : undefined,
    [
      marks,
      viewer,
      since,
      state,
      list,
      muted,
      session,
      readRevision,
      inboxRevision,
    ],
  );
  const rows = lists?.[tab] ?? [];
  const people = useMemo(
    () => [...new Set(rows.map((row) => row.authorId))],
    [rows],
  );
  useEffect(() => {
    if (people.length)
      void session.profiles.ensure(people, "background").catch(() => {});
  }, [people, session]);
  const channels = useMemo(
    () => new Map(list.channels.map((channel) => [channel.id, channel])),
    [list],
  );
  const open = (row: ActivityRow) => {
    const target =
      origin &&
      buzzLinkTarget(messageLink(row.channelId, row.messageId, row.rootId), {
        viewer,
        communityOrigin: origin,
      });
    if (target) void navigator.open(target);
  };
  const counts = lists
    ? Object.fromEntries(
        ACTIVITY_TABS.map(({ id }) => [
          id,
          lists[id].filter((row) => row.unread).length,
        ]),
      )
    : {};
  const loading = state.status === "loading" || state.status === "idle";
  const covered = state.from <= since;
  const mutedStart = tab === "new" ? rows.findIndex((row) => row.muted) : -1;
  return (
    <Frame>
      <div className={styles.toolbar}>
        <Tabs
          variant="panel"
          size="sm"
          label="Activity"
          value={tab}
          onValueChange={setTab}
          items={ACTIVITY_TABS.map((item) => ({
            value: item.id,
            label: item.label,
            ...(counts[item.id]
              ? {
                  trailing: (
                    <>
                      {" "}
                      <span className="text-caption text-subtle">
                        {counts[item.id]}
                      </span>
                    </>
                  ),
                }
              : {}),
          }))}
        />
      </div>
      {!marks ? (
        <p role="status" className={styles.notice}>
          Read marks are unavailable in this version of Buzz.
        </p>
      ) : (
        <div className={styles.scroll}>
          {state.status === "error" && (
            <div role="alert" className={styles.notice}>
              <p>{state.error ?? "Activity could not be loaded."}</p>
              <Button onClick={() => store?.retry()}>Retry</Button>
            </div>
          )}
          {rows.length ? (
            <ul className={styles.list} aria-label={`${tab} activity`}>
              {rows.map((row, index) => (
                <li key={row.key} className={styles.row}>
                  {index === mutedStart && (
                    <h3
                      className={`text-label-sm text-subtle ${styles.heading}`}
                    >
                      Muted channels
                    </h3>
                  )}
                  <Row
                    row={row}
                    channel={channels.get(row.channelId)}
                    viewer={viewer}
                    profile={profiles.get(row.authorId)}
                    profiles={profiles}
                    name={name}
                    media={session.media}
                    open={() => open(row)}
                  />
                </li>
              ))}
            </ul>
          ) : (
            covered &&
            !loading && (
              <p className={styles.notice}>
                Nothing here from the last {days} days.
              </p>
            )
          )}
          <div className={styles.footer}>
            {loading ? (
              <p role="status" className="text-caption text-subtle">
                Loading activity…
              </p>
            ) : state.full ? (
              <p className="text-caption text-subtle">
                Older activity can't be loaded on this device.
              </p>
            ) : (
              <Button onClick={() => setDays(days + ACTIVITY_DAYS)}>
                Load older
              </Button>
            )}
          </div>
        </div>
      )}
    </Frame>
  );
}

function Row({
  row,
  channel,
  viewer,
  profile,
  profiles,
  name,
  media,
  open,
}: {
  row: ActivityRow;
  channel: ChannelSummary | undefined;
  viewer: string;
  profile: Profile | undefined;
  profiles: ReadonlyMap<string, Profile>;
  name: ReturnType<typeof useIdentityNames>;
  media: RelaySession["media"];
  open(): void;
}) {
  const sender = name(row.authorId, profile?.name ?? "Someone");
  const where = !channel
    ? "a conversation"
    : channel.channelType === "dm"
      ? dmLabel(
          channel.members?.filter((member) => member !== viewer),
          profiles,
          name,
        )
      : channelText(channel);
  const source =
    row.kind === "thread" || row.kind === "new"
      ? `Thread in ${where}`
      : row.rootId
        ? `Reply in ${where}`
        : where;
  const more = row.count > 1 ? ` · ${row.count} messages` : "";
  const mention =
    row.mentionsYou && row.kind !== "mention" ? " · Mentions you" : "";
  const rootLine =
    row.rootContent && row.messageId !== row.rootId
      ? `${messagePreview(row.rootContent, { limit: 80 })} — `
      : "";
  return (
    <MessageListRow
      aria-label={`Open ${sender} in ${where}`}
      onClick={open}
      unread={row.unread}
      avatar={
        <Avatar
          size="fill"
          alt=""
          fallback={sender}
          src={avatarMedia(profile?.picture, media)}
          shape={profile?.isAgent ? "squircle" : "circle"}
        />
      }
      sender={sender}
      source={`${source}${more}${mention}`}
      time={relativeTimestamp(row.createdAt)}
      preview={`${rootLine}${messagePreview(row.content, { limit: 280 })}`}
    />
  );
}
