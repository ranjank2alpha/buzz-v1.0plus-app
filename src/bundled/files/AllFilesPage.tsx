import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  useActivityWindow,
  windowChannels,
} from "../../features/fork/activity-window/store";
import {
  FILE_TYPES,
  filterFiles,
  typeLabel,
  windowFiles,
  type FileRow,
  type FileType,
} from "../../features/fork/k2-activity/files";
import { useChannelVersions } from "../../features/fork/file-versions/store";
import type { VersionFile } from "../../features/fork/file-versions/types";
import { useIdentityNames } from "../../features/identity-names/react";
import { channelText } from "../../features/channels/channel-icon";
import { formatFileSize } from "../../features/messages/FileAttachment";
import { isNativeMediaSource } from "../../features/messages/attachment-source";
import {
  downloadNativeMedia,
  openSavedDownload,
  savedDownloadStatus,
} from "../../features/messages/native-download";
import type { RelayData } from "../../features/relay/service";
import type { RelaySession } from "../../features/relay/session";
import { useRelayConnection } from "../../features/relay/react";
import { dmLabel } from "../inbox/dm-label";
import { PaperclipIcon } from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
import { FullPageSurface } from "../../shared/design-system/ui/FullPageSurface";
import {
  PanelHeader,
  PanelHeaderLabel,
} from "../../shared/design-system/ui/PanelHeader";
import { SearchField } from "../../shared/design-system/ui/SearchField";
import { Select } from "../../shared/design-system/ui/Select";
import { messageLink } from "./links";
import styles from "./AllFiles.module.css";

/** Days the page opens on, and each scroll to the end adds. */
export const FILES_DAYS = 7;
const DAY = 86_400;
const ANY = "";

const day = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** Fork (k2alpha, 1.0.19-3): every file and link shared in the viewer's
 * conversations (design section 10). */
export function AllFilesPage({
  relay,
  openLink,
}: {
  relay: RelayData;
  /** Opens a buzz:// link in the app. */
  openLink(url: string): boolean;
}) {
  const connection = useRelayConnection(relay);
  return (
    <div className="h-full min-h-0">
      <FullPageSurface aria-label="All files">
        <div data-buzz-ui="" className={styles.page}>
          <PanelHeader
            title={
              <PanelHeaderLabel
                title="All files"
                icon={<PaperclipIcon size="1rem" />}
              />
            }
          />
          {connection.status === "ready" && connection.session.viewer ? (
            <FilesView
              key={`${connection.scope}:${connection.generation}`}
              session={connection.session}
              viewer={connection.session.viewer}
              openLink={openLink}
            />
          ) : (
            <p role="status" className={styles.notice}>
              Files are unavailable while the connection recovers.
            </p>
          )}
        </div>
      </FullPageSurface>
    </div>
  );
}

function FilesView({
  session,
  viewer,
  openLink,
}: {
  session: RelaySession;
  viewer: string;
  openLink(url: string): boolean;
}) {
  const [opened] = useState(() => Math.floor(Date.now() / 1000));
  const [days, setDays] = useState(FILES_DAYS);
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
  const [query, setQuery] = useState("");
  const [type, setType] = useState<FileType | typeof ANY>(ANY);
  const [channelId, setChannelId] = useState(ANY);
  const [person, setPerson] = useState(ANY);
  const channels = useMemo(
    () => windowChannels(list.channels, viewer),
    [list, viewer],
  );
  const byId = useMemo(
    () => new Map(channels.map((channel) => [channel.id, channel])),
    [channels],
  );
  // `state` is new whenever the store's events change.
  const rows = useMemo(
    () => windowFiles(state.events, new Set(byId.keys()), since, session),
    [state, byId, since, session],
  );
  const shown = filterFiles(rows, {
    query,
    type: type || undefined,
    channelId: channelId || undefined,
    person: person || undefined,
  });
  const people = useMemo(
    () => [...new Set(rows.map((row) => row.chain.latest.uploadedBy))],
    [rows],
  );
  useEffect(() => {
    if (people.length)
      void session.profiles.ensure(people, "background").catch(() => {});
  }, [people, session]);
  const where = (id: string) => {
    const channel = byId.get(id);
    if (!channel) return "a conversation";
    return channel.channelType === "dm"
      ? dmLabel(
          channel.members?.filter((member) => member !== viewer),
          profiles,
          name,
        )
      : channelText(channel);
  };
  const loading = state.status === "loading" || state.status === "idle";
  // Scrolling to the end loads the next seven days, once per scroll that
  // reaches it, and only while each load found more files. A list that fits
  // without scrolling, or a load that found nothing, waits for Load older,
  // so a quiet team's whole history is never read on its own.
  const end = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const autoAt = useRef(-1);
  const count = rows.length;
  const more =
    !loading &&
    !state.full &&
    state.status !== "error" &&
    count > autoAt.current;
  useEffect(() => {
    const node = end.current;
    if (!node || !more || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const list = scroller.current;
      if (
        list &&
        list.scrollTop > 0 &&
        list.scrollHeight > list.clientHeight &&
        entries.some((entry) => entry.isIntersecting) &&
        count > autoAt.current
      ) {
        autoAt.current = count;
        setDays((value) => value + FILES_DAYS);
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [more, count]);
  const personName = (key: string) =>
    name(key, profiles.get(key)?.name ?? "Someone");
  return (
    <>
      <div className={styles.filters}>
        <SearchField
          value={query}
          onValueChange={setQuery}
          label="Search files"
          placeholder="Search by name"
          variant="compact"
        />
        <Select
          label="Type"
          size="sm"
          value={type}
          valueLabel={
            FILE_TYPES.find((item) => item.id === type)?.label ?? "All types"
          }
          onValueChange={(value) => setType(value as FileType | "")}
          groups={[
            {
              label: "Type",
              options: [
                { value: ANY, label: "All types" },
                ...FILE_TYPES.map((item) => ({
                  value: item.id,
                  label: item.label,
                })),
              ],
            },
          ]}
        />
        <Select
          label="Conversation"
          size="sm"
          value={channelId}
          valueLabel={channelId ? where(channelId) : "All conversations"}
          onValueChange={setChannelId}
          groups={[
            {
              label: "Conversation",
              options: [
                { value: ANY, label: "All conversations" },
                ...channels
                  .map((channel) => ({
                    value: channel.id,
                    label: where(channel.id),
                  }))
                  .sort((a, b) => a.label.localeCompare(b.label)),
              ],
            },
          ]}
        />
        <Select
          label="Person"
          size="sm"
          value={person}
          valueLabel={person ? personName(person) : "Everyone"}
          onValueChange={setPerson}
          groups={[
            {
              label: "Person",
              options: [
                { value: ANY, label: "Everyone" },
                ...people
                  .map((key) => ({ value: key, label: personName(key) }))
                  .sort((a, b) => a.label.localeCompare(b.label)),
              ],
            },
          ]}
        />
      </div>
      <div ref={scroller} className={styles.scroll}>
        {state.status === "error" && (
          <div role="alert" className={styles.notice}>
            <p>{state.error ?? "Files could not be loaded."}</p>
            <Button onClick={() => store?.retry()}>Retry</Button>
          </div>
        )}
        {shown.length ? (
          <ul className={styles.list} aria-label="All files">
            {shown.map((row) => (
              <FileItem
                key={row.chain.latest.eventId}
                row={row}
                session={session}
                where={where(row.channelId)}
                personName={personName}
                openLink={openLink}
              />
            ))}
          </ul>
        ) : (
          !loading && (
            <p className={styles.notice}>
              {rows.length
                ? "No files match."
                : `No files or links from the last ${days} days.`}
            </p>
          )
        )}
        <div ref={end} className={styles.footer}>
          {loading ? (
            <p role="status" className="text-caption text-subtle">
              Loading files…
            </p>
          ) : state.full ? (
            <p className="text-caption text-subtle">
              Older files can't be loaded on this device.
            </p>
          ) : (
            <Button
              onClick={() => {
                // A person's choice re-arms loading on scroll.
                autoAt.current = -1;
                setDays(days + FILES_DAYS);
              }}
            >
              Load older
            </Button>
          )}
        </div>
      </div>
    </>
  );
}

function FileItem({
  row,
  session,
  where,
  personName,
  openLink,
}: {
  row: FileRow;
  session: RelaySession;
  where: string;
  personName(key: string): string;
  openLink(url: string): boolean;
}) {
  const [open, setOpen] = useState(false);
  const { chain, channelId, olderOutside } = row;
  const hasOlder = chain.older.length > 0 || olderOutside;
  return (
    <li className={styles.row}>
      <FileLine
        file={chain.latest}
        channelId={channelId}
        session={session}
        where={where}
        personName={personName}
        openLink={openLink}
      />
      {hasOlder && (
        <Button
          size="caption"
          variant="link"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide earlier versions" : "Show earlier versions"}
        </Button>
      )}
      {open && (
        <EarlierVersions
          row={row}
          session={session}
          where={where}
          personName={personName}
          openLink={openLink}
        />
      )}
    </li>
  );
}

/** Earlier versions come from the channel's whole-history version store, the
 * one the channel's Files panel and version labels read. */
function EarlierVersions({
  row,
  session,
  where,
  personName,
  openLink,
}: {
  row: FileRow;
  session: RelaySession;
  where: string;
  personName(key: string): string;
  openLink(url: string): boolean;
}) {
  const state = useChannelVersions(session, row.channelId, true);
  const latest = row.chain.latest.eventId;
  const chain = state.versions?.chains.find(
    (item) =>
      item.latest.eventId === latest ||
      item.older.some((file) => file.eventId === latest),
  );
  if (!state.versions)
    return (
      <p role="status" className={`text-caption text-subtle ${styles.older}`}>
        {state.status === "error"
          ? (state.error ?? "Earlier versions could not be loaded.")
          : "Loading earlier versions…"}
      </p>
    );
  const older = chain
    ? chain.older.filter(
        (file) =>
          file.uploadedAt <= row.chain.latest.uploadedAt &&
          file.eventId !== latest,
      )
    : row.chain.older;
  if (!older.length)
    return (
      <p className={`text-caption text-subtle ${styles.older}`}>
        No earlier versions are available.
      </p>
    );
  return (
    <ul className={styles.older}>
      {older.map((file) => (
        <li key={file.eventId}>
          <FileLine
            file={file}
            channelId={row.channelId}
            session={session}
            where={where}
            personName={personName}
            openLink={openLink}
          />
        </li>
      ))}
    </ul>
  );
}

function FileLine({
  file,
  channelId,
  session,
  where,
  personName,
  openLink,
}: {
  file: VersionFile;
  channelId: string;
  session: RelaySession;
  where: string;
  personName(key: string): string;
  openLink(url: string): boolean;
}) {
  const label = file.filename ?? file.url ?? "File";
  const details = [
    typeLabel(file),
    file.size ? formatFileSize(file.size) : undefined,
    personName(file.uploadedBy),
    file.rootId ? `${where}, in a thread` : where,
    day(file.uploadedAt),
  ].filter(Boolean);
  return (
    <div className={styles.line}>
      <div className={styles.body}>
        <span
          className={`text-label-sm text-standard ${styles.name}`}
          title={label}
        >
          {label}
        </span>
        <span className="text-caption text-subtle">{details.join(" · ")}</span>
      </div>
      <div className={styles.actions}>
        <OpenAction file={file} channelId={channelId} session={session} />
        <Button
          size="caption"
          variant="link"
          onClick={() =>
            openLink(messageLink(channelId, file.messageId, file.rootId))
          }
        >
          Go to message
        </Button>
      </div>
    </div>
  );
}

/** A relay upload downloads through the host and opens its saved copy; a link
 * or Drive file opens in the browser. */
function OpenAction({
  file,
  channelId,
  session,
}: {
  file: VersionFile;
  channelId: string;
  session: RelaySession;
}) {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const url = file.url;
  if (!url) return null;
  const name = file.filename ?? "";
  const source =
    file.kind === "file" ? session.media(url, undefined, channelId) : undefined;
  if (file.kind === "link" || !source)
    return (
      <a
        className={styles.open}
        href={url}
        target="_blank"
        rel="noreferrer noopener"
      >
        Open
      </a>
    );
  if (!isNativeMediaSource(source))
    return (
      <a className={styles.open} href={source} download={name}>
        Open
      </a>
    );
  const run = async () => {
    setState("busy");
    try {
      if (!(await savedDownloadStatus(source, name)))
        await downloadNativeMedia(source, name);
      if ((await openSavedDownload(source, name, false)) === "moved") {
        await downloadNativeMedia(source, name);
        await openSavedDownload(source, name, false);
      }
      setState("idle");
    } catch {
      setState("failed");
    }
  };
  return (
    <Button
      size="caption"
      variant="link"
      loading={state === "busy"}
      onClick={() => void run()}
    >
      {state === "failed" ? "Couldn’t open · Retry" : "Open"}
    </Button>
  );
}
