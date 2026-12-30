# Design: fork ports to Buzz 1.0

Approved 20 Nov 2026 (Ranjan Kant). Fork: `ranjank2alpha/buzz-v1.0plus-app`, first build `1.0.5-1` on upstream `v1.0.5` (`f315ef5`). Moved to upstream `v1.0.6` (`be9373d`) as `1.0.6-1` on 21 Nov 2026 with no change to the ports. Moved to upstream `v1.0.11` as `1.0.11-1` on 6 Dec 2026, adding Google Meet (section 3). `1.0.11-2` adds channel order by latest activity (section 4) and Gmail (section 5). Moved to upstream `v1.0.14` (`d802d31`) as `1.0.14-1` on 10 Dec 2026, adding the Apple Silicon macOS build; upstream's web link previews (`buzz.web-previews`, on by default) are kept as upstream ships them, and every build is pinned to K2alpha's relay `k2alpha.communities.buzz.xyz` with an empty allowlist (`BUZZ_BUILD_RELAY_POLICY` in `release.yml`): it always opens there, cannot leave it, and cannot join any other relay. Moved to upstream `v1.0.15` (`91f13c5`) as `1.0.15-1` on 10 Dec 2026 with no change to the ports. Moved to upstream `v1.0.17` as `1.0.17-1` on 12 Dec 2026 with no change to the ports. Equal-activity ties in the channel order keep the store's order again (`1.0.15-1` had broken them to `compareMessages`, which moved rows the timeline had placed), and the "Loading older…" label, garbled since `1.0.11-2`, is restored. Upstream's scheduled messages carry the fork's mention-scope tags, and the earlier-version file picker is hidden while editing a scheduled message. `1.0.17-2` adds Google Drive for files over Buzz's limits (section 6). `1.0.17-3` (built, not released) added Team versions (section 7) and Manage channels (section 8). Moved to upstream `v1.0.19` as `1.0.19-1` on 16 Dec 2026, carrying everything in `1.0.17-3`. `1.0.19-2` (17 Dec 2026) lets new file versions send again (section 1). `1.0.19-3` adds K2 Activity (section 9) and All files (section 10), and turns Buzz's Activity off by default in release builds. `1.0.19-4` replaces K2 Activity's New threads with New channels, and adds Waiting on (section 11) and Video call with a Calls page (section 12). Moved to upstream `v1.0.21` as `1.0.21-1` on 21 Dec 2026: the fork's plugins move to upstream's new plugin categories, and the release workflows take pnpm from `package.json` through `pnpm/action-setup` v6.1.1 (pnpm 12). A manual run of `release.yml` publishes a draft. Moved to upstream `v1.0.22` as `1.0.22-1` on 24 Dec 2026: K2 Activity and Video call are tagged Essentials in the plugin list. Upstream's marketplace stays off (no `BUZZ_BUILD_PLUGIN_CATALOG_URL`). Minimized messages (thread titles, agent relays) now show as gutter marks unless a person chose compact rows. Moved to upstream `v1.0.23` as `1.0.23-1` on 30 Dec 2026, adding My Salary (section 13).

## Summary

The 1.0 fork carries three 0.X features: file versioning, `@channel`/`@here`, and Google Meet (restored 6 Dec 2026), plus two of its own: channel order by latest activity (8 Dec 2026) and Gmail (8 Dec 2026). Everything else follows upstream. Dropped: Google Drive routing (19 Nov 2026); pinned messages and Word, Excel and PowerPoint preview (20 Nov 2026), left to upstream. Upstream added pins in 1.0.7 (NIP-PM, kinds 40010/40011 and a relay-signed 30623 list); 0.X pins (kind 40004) are not migrated.

Compatibility rule: each port writes the tags 0.X writes and reads everything 0.X wrote, so version chains and `@channel` messages already on the relay keep working after the move.

Fork code lives in two bundled plugins, `src/bundled/files/` and `src/bundled/google-meet/`, one core folder, `src/features/fork/`, and one native module, `src-tauri/src/k2_google_meet.rs`. Edits to upstream files are listed under Risks; each is a few lines that call a helper in the fork folder.

## 1. File versioning

- **Accepted before signing.** The desktop and browser hosts check every message before signing it and allowed only `root` and `reply` references. Upstream added the desktop check in `v1.0.17`, so from `1.0.17-1` until `1.0.19-2` every desktop message carrying a `supersedes` tag was refused locally ("Couldn't send this message"). Both checks now accept the tag in the exact shape below, beside the thread references and never counted as one, at most 64 per message, with https URLs; edits and reactions take none.
- **Set at send, never edited.** For each attachment, the composer offers the likely earlier version, using fuzzy filename matching over the last 62 days, and pre-selects nothing when two candidates tie. A wrong link is undone by deleting the message.
- **Every file keeps its own link.** The tag is `["e", "<older message id>", "", "supersedes", "<new file url>", "<older file url>"]`. 0.X reads only the first four elements and applies the link to the message's first file; a tag without the URLs is read the same way here.
- **Derived, never stored.** Chains are recomputed from the channel's file list.
- **Label under the message.** The newest version shows "Supersedes N earlier versions". Older ones show "Outdated: view latest", which goes to the head of the chain. Deleting a middle version splits the chain in two.
- **Odd graphs are tolerated.** Cycles, forks, self-reference and missing parents raise no errors.
- **Links are file entries.** Any http(s) URL in a channel message appears in the Files panel and can join a chain, unless it is an attachment's own URL. A `supersedes` tag applies to a link only when its message has exactly one link and no attachment.
- **Files panel.** Channel menu → View files. One row per chain, newest first, older versions collapsed. Thread replies count; forwarded and sent-to-channel copies do not.
- **Old link messages.** Builds before `0.5.14-1` linked versions with an empty message. Their links are still read; the message shows as a one-line caption.

The loader (`src/features/fork/file-versions/store.ts`) pages the channel's history with `session.readPage` (500 events a page), only while a file, the picker or the panel is on screen, and caches per channel. Since `1.0.19-2` it keeps only events the relay holds: a send still pending or refused on this device is neither listed nor offered as an earlier version, and the version label looks for a new message once the relay accepts it. A draft's saved choice that the list no longer holds is cleared before sending. Edits and deletions follow 1.0's `foldMessages`; the relay's kind 40099 tombstones cover older deletions.

## 2. @channel and @here

One marker tag, `["mention-scope", "channel" | "here"]`, resolved against the channel's current members. Unrelated to 1.0's `["broadcast", "1"]` tag.

- **Detected from the text at send**, after removing code spans, fenced code, quoted lines and URLs. The word must stand alone: `@channel-ops` pages nobody.
- **`@channel`** is a mention for every member but its author: high priority, in Activity → Mentions, and it passes a mute (1.0 already lets explicit mentions through).
- **`@here`** alerts members whose presence is online when it arrives (1.0 notifies only for messages under two minutes old). It never passes a mute, is not a mention and does not build up as unread.
- No permission gate and no autocomplete entries. Edits do not re-scope. Forwards never carry the tag.

## 3. Google Meet

Superseded in part: the button, message and calls by section 12; the sign-in, its scopes and the settings card by sections 5 and 6.

Huddle audio travels over the relay's TCP connection and stutters on a lossy line; a Google Meet runs on Google's call network.

- **Start:** a camera button in every conversation header creates an instant meeting (Meet API `POST /v2/spaces`, no calendar event) and posts `Started a Google Meet: <link>` as an ordinary message. No new event kind.
- **Sign-in:** the first press opens Google sign-in in the browser. Each person connects their own account on each computer; Settings → Google Meet connects, cancels or removes it.
- **Native:** `k2_google_meet.rs` signs in through the app's loopback OAuth host (`oauth_callback`, with state) plus PKCE, scope `meetings.space.created` only. The refresh token stays in the OS credential store (`xyz.block.buzz.desktop.k2-google-meet`); the webview sees only connected-or-not and the meeting link. A refused refresh (`invalid_grant`) removes the token and asks the person to reconnect; any other failure leaves it.
- **Build:** the OAuth client (`BUZZ_BUILD_GOOGLE_MEET_CLIENT_ID`, `_SECRET`) is passed from GitHub Actions secrets of the same names. Without them the build compiles and the feature says it is not set up.
- Connections made in 0.X are not carried over: each person connects once in 1.0.

## 4. Channel order by latest activity

Replaces the Active threads tab (built 6 Dec 2026, dropped 8 Dec 2026 before release): the ask was the channel itself, ordered so the message just above the composer is the thread with the latest activity.

- **What:** the channel view sorts its loaded top-level messages by latest activity, oldest first: a thread's newest reply, else the message's own time. Only loaded messages move; an older thread outside the loaded pages shows when scrolled to. Nothing else changes: loading and paging, date dividers, grouping, the unread line, read marks, jump-to-message and threads keep the posted order, so a bumped thread can sit among newer days.
- **Data:** the relay's thread summary (`kind:39005`, NIP-CW) already carries `last_reply_at`; the fold keeps it as `lastReplyMs`, raised by this client's own replies the summary has not counted yet, so an own reply moves its thread at once. Live summaries move a thread when someone else replies.
- **Code:** `compareByActivity` (`src/features/relay/message-order.ts`), applied to `window.rows` in `ChannelTimeline.tsx` outside chat presentation; `parseSummary` and `lastReply` in `src/features/relay/fold.ts`.
- **Later (not built):** ordering across all history needs the relay's channel window to page by `last_reply_at`.

## 5. Gmail

Status: built 8 Dec 2026 in `1.0.11-2`, after EGM review 1; decisions at the end.

People pull attachments and emails from their own Gmail into Buzz, and send a Buzz message out by email, attachments included. Nothing runs on its own: an email or file reaches Buzz only when the person picks it, and an email leaves only when they confirm it.

### What people can do

1. **Attach from Gmail.** A Gmail button in the composer opens a search box (Gmail search syntax, e.g. `from:aonami has:attachment`; empty shows the newest emails with attachments). Ticking files and pressing Attach adds them to the draft exactly as a dropped file. The tool remembers the conversation the box was opened in; if the person has moved to another conversation by the time the downloads finish, nothing is added. A file that fails to download is named; the others are attached.
2. **Post an email here.** The channel menu's **Post an email here** (channels the person can write to) opens a tab with the same search over all mail. Choosing an email shows its sender, date, subject and text; **Post** sends one message to that channel:
   - `**<subject>**`, then `From <sender> · <date, ISO with zone>`, then the text as a quote (every line `> `), then `[Open in Gmail](https://mail.google.com/mail/#search/rfc822msgid%3A<Message-ID>)`.
   - Subject, sender and date have Markdown characters escaped. Quoting the text keeps an `@channel` or `@here` inside an email from alerting the channel (quoted lines are skipped by `addressedText`).
   - The text is cut to 16 KB (UTF-8, at a character boundary) with "(continued in Gmail)"; the finished message is checked against the relay's 32 KB limit (`byteSize`) before sending.
   - The attachments the person keeps ticked are prepared exactly as the composer prepares a file (`prepareAttachment`: metadata stripped) and uploaded first; the message is sent only if every upload succeeded, else the failed file is named with Retry or "Post without it".
3. **Email this / Reply by email.** A message action (`placement: "menu"`, so it renders its own label) opens a compose box: To, Cc, Subject, text and the message's files as ticked attachments; more files can be added from Gmail. **Send** shows the native confirmation (below) and sends from the person's own Gmail.
   - Text is converted to plain text: mentions become `@Name`, links become `text (url)`, Buzz media links are dropped (the files go as attachments).
   - The label is **Reply by email** when the thread's first message (read with `session.readRemote`) carries a valid **Open in Gmail** link. The reply takes Reply-To, else From, as To (if that is the person, the original To instead); Subject `Re: <subject>` without repeating `Re:`; `In-Reply-To` the Message-ID and `References` the original's chain plus it. If the person has the email (`rfc822msgid:` search), it is sent into that Gmail thread; if not, the box says the address came from the posted message.
   - The Message-ID lives only in the visible link. It is accepted only from that exact URL prefix, decoded and checked (`^[\x21-\x7E]{1,250}$`, no `<`, `>` or space); when written, `<>` are stripped and it is percent-encoded including `(` and `)`.

### Native confirmation of every send

Plugins run unsandboxed in the webview, so any code there could call the Gmail commands. Native code therefore shows its own dialog (`tauri-plugin-dialog`) before every send: From, To, Cc, Subject, the attachment count and total size. The email goes only on OK. Reading mail has no such gate (see open point B).

### Google connection (one, shared with Meet)

- One Google connection per person per computer, as today. Sign-in asks for `meetings.space.created`, `gmail.readonly` and `gmail.send` together, with `include_granted_scopes=true`. The OAuth app (`buzz-fork`) is Internal to k2alpha.ai; the Gmail API is enabled (7 Dec 2026). A Workspace admin control can still block Gmail scopes; the live test checks it.
- The stored credential becomes `{"refresh_token", "scopes"}` JSON under the same service and account. Reading tries JSON first, then a plain string (1.0.11-1/-2, Meet only). Granted scopes come from the code exchange and are updated from every refresh response.
- The access token is kept in memory until 60 s before it expires, not refreshed on every call.
- Disconnect, and a reconnect replacing an older token, also revoke the token at Google (`oauth2.googleapis.com/revoke`).
- Errors are typed: `{ code: "reconnect" | "scope" | "offline" | "error", message }`. `reconnect` on `invalid_grant` (token removed, as Meet does); `scope` on Gmail's `ACCESS_TOKEN_SCOPE_INSUFFICIENT` or Gmail scopes not granted (token kept); `offline` when Google cannot be reached.
- The Settings card moves to a shared module both plugins use, named **Google account**: connected; connected but Gmail not allowed (Reconnect); not connected. Meet's README and its `RECONNECT` text change to match.

### Native commands (`src-tauri/src/k2_google_meet.rs`; new `src-tauri/src/k2_gmail.rs` for Gmail)

The five Meet commands keep their names and behaviour (`google_meet_status` stays a boolean). New:

| Command | Does |
| --- | --- |
| `gmail_status` | `{ connected, gmail }` |
| `gmail_search(query, page_token?)` | up to 20 emails: id, thread id, from, subject, date, snippet, attachments (message id, attachment id, name, type, size). `messages.list`, then `messages.get` five at a time with `fields` so no bodies are downloaded; nested `multipart/*` and `message/rfc822` walked; inline images (`Content-ID`) left out |
| `gmail_message(id)` | the above plus To, Cc, Reply-To, Message-ID, References, and the body: `text/plain` decoded from its charset (`encoding_rs`, already in the lockfile, added as a direct dependency), else the HTML |
| `gmail_attachment(message_id, attachment_id)` | the bytes, as a raw IPC response |
| `gmail_send({to, cc, subject, text, reply_to?, buzz_files, gmail_files})` | files by reference only: Buzz files `{url, name, mime}` read natively through the media path (`relay::serve_media`), Gmail files `{message_id, attachment_id, name, mime}` read from Gmail. Builds `multipart/mixed`, confirms (above), sends with `POST /upload/gmail/v1/users/me/messages/send?uploadType=multipart` (`threadId` when found). Refuses over 18 MB of files, naming the total |

- HTML becomes text in the webview: `DOMParser`, `<style>` and `<script>` removed, `textContent`; never inserted into the page.
- Headers: every C0 control character removed; addresses parsed with quoted names (`"Doe, John" <j@x.com>`); non-ASCII names and subject RFC 2047-encoded; file names RFC 2231 (`filename*=`), with `"`, CR, LF and NUL removed.

### Buzz side

- Plugin `k2.gmail` (`src/bundled/gmail`), on by default: the composer tool, the channel-menu tab and the message action. Runs only under Tauri, as Google Meet. Post is hidden where the session has no uploads (`session.attachments` undefined); a relay refusal is shown with the refused file's name; `offline` reads "Could not reach Google".
- Upstream edits: `ComposerToolProps.attachFiles?(files: readonly File[]): boolean` in `contracts.ts`; the composer's `attachFiles` added to `toolCommands` (`MessageComposer.tsx`); wrapped in `ComposerTools.tsx` like `insertText`, so it returns false after removal, a destination change or while disabled.

### Tests

- Rust: MIME build (text only; two attachments; non-ASCII subject and name; RFC 2231 file name; control characters stripped; quoted name with a comma), credential read (JSON, legacy string), scope and error-code mapping, message parsing (plain, HTML-only, nested multipart, `message/rfc822`, inline image skipped, windows-1252 text), size refusal.
- Frontend: attach adds files to the draft; nothing added after a conversation change; a failed download named; Post builds the text, quote and link, uploads prepared files, sends only when all succeed; no `mention-scope` tag from an email containing `@channel`; a non-ASCII email over the byte limit is cut; Reply by email fills To, Subject and `reply_to` from the root's link; a crafted link is ignored; plain-text conversion of mentions and links; Meet still connects and shows its state.
- Live: one consent screen; attach a PDF from Gmail; post an email into a test channel; reply by email from a second account and check it threads for the recipient; the native confirmation appears; a Workspace admin block, if any, shows the `scope` message.

### Decided (8 Dec 2026)

A. Ships in 1.0.11-2 together with channel order by latest activity (Active threads was dropped).
B. Reading mail has no native gate. The Google account card says plainly that installed plugins can read mail while connected.
C. Reply by email: Reply-To or From in To, everyone else on the original pre-filled in Cc (editable), never the person replying.

### As built

- The Settings card is the Google Meet plugin's, now **Google account** (`src/features/fork/google-account`); the Gmail dialogs offer Connect / Reconnect themselves, so Gmail works with Meet turned off.
- The message action is a menu entry titled **Send by email**; the dialog it opens is headed **Reply by email** on a thread that began with a posted email. (`placement: "menu"` was not needed.)
- **Post an email here** is offered in channels the person is a member of where uploads are available; a channel that refuses writes shows the relay's refusal on Post.
- The connected address (for leaving the person out of a reply) comes with `gmail_message` (`me`, from `users/me/profile`).

## 6. Google Drive for files over Buzz's limits

Status: designed 14 Dec 2026 for `1.0.17-2`, revised after EGM review (13 findings, all addressed); decisions at the end.

A file over its Buzz limit (images 50 MiB, GIFs 10 MiB, other files 100 MiB, videos 500 MiB: `mediaByteLimit`), or one the relay refuses as too large, goes to the sender's Google Drive. The message carries a link line instead of an attachment. Everything else uploads to the relay as today.

### What people see

- The file is added to the draft as any file. When Buzz finds it too large, its chip switches to **Google Drive** and shows the Drive upload's progress. No extra click.
- Sent, the message ends with one line per Drive file: `[<name>](<https://drive.google.com/file/d/<id>/view>) · 192.9 MB · Google Drive`. The `[label](<url>)` form is the existing "no preview" form, so no link card is drawn. Size uses one decimal in MB below 1 GB, one decimal in GB above.
- Anyone signed in to Google with an account on the sender's Workspace domain can open the link; nobody else. The domain is the connected account's (Drive `about.user.emailAddress`), so nothing is configured per build; a consumer account (`gmail.com`, `googlemail.com`) is refused: "Google Drive upload needs a Google Workspace account."
- A file going to Drive shows as a file chip, with no thumbnail or player (the link is a Drive web page), and stays one after a restart.
- Not connected, or connected without Drive: the chip reads "Too large for Buzz. Connect Google Drive to send it." with **Connect Google Drive**, which starts the same Google sign-in Gmail's dialogs use, then retries every such file in that draft. The Google account card in Settings shows Drive as allowed or not, with Reconnect.
- Over 2 GiB: refused when added: "<name> is over 2 GiB, the largest file Buzz sends through Google Drive."
- Files land in a **Buzz uploads** folder in the sender's My Drive, created on first use. Deleting a file there breaks its link in Buzz.

### Routing (`attachment-draft.ts`, upstream edits)

- Before preparation, `prepareOne` sends a file straight to Drive when `file.size > mediaByteLimit(file.type)` (an empty type counts as a document). The relay never sees it. This covers the common case: a document over 100 MiB otherwise uploads in full before the relay refuses it.
- As a fallback, an `UploadError("size")` from preparation or upload (a relay `413`, a lower limit set by the relay's operator) also reroutes, with the original `File`.
- An item marked `drive` goes straight to Drive on retry. Marking it clears any version choice; `prepareForSend` never adds `supersedes` to a Drive item, and the version picker is not shown for it.
- Drive is used only where the composer uploads itself: under Tauri, and when the session has no `attachments.prepare` (a detached composer, such as a Huddle window, hands uploads to the main window, which has no Drive path). Elsewhere the limits and messages stay as today.
- `add` admits files up to 2 GiB where Drive is used, 500 MiB elsewhere. Files over `UPLOAD_MAX_BYTES` are left out of the 1,000 MiB retained-draft cap; they are on disk, not in memory.
- Other relay refusals (type, duration, resolution, dimensions, codec) are unchanged.
- Leaving the conversation pauses an upload and it starts again from zero on return, as relay uploads do today; a 2 GiB Drive upload is not resumed across that.

### Message (`attachments.ts`, upstream edits)

- `UploadedAttachment` gains `drive?: true`. `isUploadedAttachment` already accepts extra fields, so a saved draft keeps its Drive file across restarts.
- `attachmentMessage` writes a Drive item as the link line above and adds no `imeta` tag. Its URL must match `^https://drive\.google\.com/file/d/[A-Za-z0-9_-]{10,200}/view$`, the size a safe integer from 1 to 2 GiB, the name a safe attachment name (escaped as attachment labels are). Every send path builds messages here: normal, reply, background, scheduled, DM, Solo.
- `NewMessage.tsx` passes the first relay file's URL (not `uploaded[0]`) as the origin. A retry compares Drive files too: `driveEntries` lists them from the descriptors, or from the link lines of a recovered message.
- The chip and the link line use one size function: MB with one decimal (MiB), GB with one decimal from 1 GiB.
- Drive files appear among a channel's links, not in the Files panel (which reads `imeta`). Editing a scheduled message that has Drive lines falls back to plain-text editing, as for any message with links after its files; nothing is lost.
- `session.attachments.release` exists only for detached composers, which never hold Drive items.

### Native (`src-tauri/src/relay/k2_drive.rs`, a child of `relay` so it reuses the upload spool)

| Command | Does |
| --- | --- |
| `k2_drive_upload_begin(id, size)` | checks Google is configured, connected and `drive.file` granted (typed error otherwise), size 1 B to 2 GiB, then reserves a spool as `relay_upload_begin` does. Chunks then go through `relay_upload_chunk`; cancel through `relay_upload_cancel` |
| `k2_drive_upload` (headers: id, name, type, progress channel) | takes the spool; finds or creates the folder; opens a resumable session; sends the file in 4 MiB pieces; shares it; returns `{name, url, type, size, sha256, drive: true}` (URL built from the file id, `sha256` from the spool). Always discards the spool and finishes the upload id, on success, failure and cancel |

- **Spool.** `begin` is split into the size check and `reserve`, so Drive passes its own 2 GiB limit; the relay path is unchanged. A Drive upload holds one of the four shared slots while it runs. Only one sends to Google at a time (a semaphore in `k2_drive_upload`); a second waits, cancellable, until the first ends.
- **Folder.** `files.list` with `q = mimeType='application/vnd.google-apps.folder' and name='Buzz uploads' and 'root' in parents and trashed=false` (with `drive.file` it sees only this app's files). The id is cached; before each upload the cached folder is read (`fields=trashed`) and dropped if trashed or gone. Lookup and creation run under one async lock, so two first uploads make one folder. The cache is cleared on connect and disconnect.
- **Upload.** Resumable session (`uploadType=resumable`, metadata name, `mimeType`, parent). Pieces of 4 MiB (a multiple of 256 KiB), each request with its own 300 s timeout and a fresh `access_token()` (a `401` forgets the cached token and retries once, then `reconnect`). After a network error or `5xx`, the session is queried with `Content-Range: bytes */<total>` and resumed from the `Range` it reports (none means zero); up to three tries per piece with 1, 2, 4 s waits. Progress is reported per piece.
- **Sharing.** Reads `about?fields=user(emailAddress)`; the domain is the part after `@`. Consumer domains (`gmail.com`, `googlemail.com`) are refused. Adds `{role: reader, type: domain, domain, allowFileDiscovery: false}`.
- **Cancel.** Between pieces, a cancel deletes the session. A cancel or a sharing failure after the file exists deletes the file. Either way nothing unshared is left in Drive.
- **Errors.** The shared typed error moves to `k2_google_meet.rs` (`GoogleError`; Gmail keeps using it). `reconnect`: 401 after retry, `invalid_grant`. `scope`: Drive not granted, or reason `insufficientPermissions` / `ACCESS_TOKEN_SCOPE_INSUFFICIENT`. 403 is read by `error.errors[0].reason`: `storageQuotaExceeded` "Your Google Drive is full."; `userRateLimitExceeded`, `rateLimitExceeded`, `sharingRateLimitExceeded` retried as above, then "Google Drive is busy. Try again in a minute."; a sharing refusal "Your Google Workspace does not allow sharing this file with your domain." `offline`: Google unreachable after the retries.

### Google connection

- Sign-in adds `https://www.googleapis.com/auth/drive.file` to the three scopes; `include_granted_scopes` stays. People already connected reconnect once.
- Reconnecting no longer revokes the previous refresh token. With `include_granted_scopes`, old and new tokens share one grant, and revoking either can end both. Only Disconnect revokes. This also fixes Gmail reconnects from Meet-only connections, shipped since `1.0.11-2`.
- `gmail_status` becomes `google_status`, `{ connected, gmail, drive }` (its capability permission renamed with it); the card and Gmail use it.
- The Drive API must be enabled on `buzz-fork` before release.

### Tests

- Rust: domain from an address and refusal of consumer domains; `308` `Range` parsing (absent means zero); piece boundaries; 403 reason mapping (scope, quota, rate limit); the 2 GiB size check; spool released on failure.
- Frontend: a document over 100 MiB goes to Drive without a relay upload; a relay `413` reroutes; an item marked Drive skips the relay on retry and drops its version choice; not-connected shows the connect message and retries after connecting; a detached composer keeps the 500 MiB refusal; `attachmentMessage` writes the line, no `imeta`, refuses a non-Drive URL; New Message with a Drive file first and a relay file second; a Drive video's chip shows no player once uploaded.
- Live: reconnect an existing Gmail connection and use Gmail and Meet right after (grant not revoked); send the 192.9 MB zip into a test channel; open the link as a second k2alpha.ai account; cancel mid-upload and check nothing is in Drive; disconnect and see the connect message.

### Decided (14 Dec 2026)

A. Automatic: files over the limit, and files the relay refuses as too large.
B. Anyone at the sender's Workspace domain with the link, set on each file.
C. A **Buzz uploads** folder in the sender's My Drive.
D. One link line per file (name, size, Google Drive); no link card.
E. 2 GiB per file.
F. The chip explains and connects Google, then resumes. As built, the chip's button starts the Google sign-in itself (as Gmail's dialogs do) instead of opening Settings: the composer has no route to Settings, and connecting in place saves a step. Settings → Google account shows Drive's state and Reconnect.

## 7. Team versions

Status: designed 14 Dec 2026, shipped in `1.0.19-1`, revised after EGM review (11 findings, all addressed); decisions at the end of section 8.

Each person's Buzz tells one person, set at build time, which version it runs. Only that person can read the reports, and only their app shows the **Team versions** page.

### Reports

- **Recipient.** `BUZZ_BUILD_VERSION_REPORT_TO`, set in `release.yml`, holds the recipient's public key (`npub` or 64-character hex). Without it, nothing is sent and no page appears. The value is read at compile time (`option_env!`); `build.rs` reruns when it changes. The webview learns it from the command `k2_version_recipient` (hex, or null).
- **Envelope.** One kind `1059` event, signed by the sender's own Buzz identity, with one tag `["p", <recipient>]`. Its content is NIP-44 v2 encrypted from the sender's key to the recipient's: `{"k2":"buzz-version","version":"1.0.17-3","platform":"windows-x86_64"}`. The relay serves kind `1059` only to a reader whose filter names their own key in `#p` (`P_GATED_KINDS`), so the recipient alone can fetch it, and the content is unreadable to the relay. It is signed by the sender rather than by a throwaway key, because the app's live socket publishes only the viewer's own events. The relay can therefore see that a person sends the recipient something, but not what. Kind `1059` is accepted only over WebSocket, so it goes out on the live socket. `created_at` is the current time, never randomised as NIP-59 does: the relay refuses events more than 15 minutes from its clock.
- **Native.** `identity/k2_versions.rs` (a child of `identity`, which holds the key): build and sign a report for the configured recipient, and open reports addressed to this identity. Opening verifies each event's signature, its kind, and that its one `p` tag is this identity. It decrypts with the author's key and returns only content that parses as a version report: `{pubkey, version, platform, at}`. Nothing else crosses to the webview, so this is not a general decrypt.
- **Publishing.** `session.k2PublishEnvelope(event, signal)` (an upstream edit in `relay/session.ts`) sends one pre-signed event on the live socket, with a 30-second limit. It accepts only kind `1059`, signed by the viewer, with exactly one `p` tag. Without a live socket it rejects, and the report waits for the next try.
- **When.** When the relay connection becomes ready, then every hour, the plugin compares what it last sent (version and UTC date, per community, in local storage on this device) with now. It sends when the version differs or the date has changed. A failed send (the socket still authenticating, say) leaves the record unchanged and tries again after 1 minute, then 5, then at the hourly check.
- **Agents** do not report: only the desktop app's own identity does, and only under Tauri.

### Team versions page (`k2.team-versions`)

- Registered only while the viewer is the recipient; it is removed if the viewer changes.
- Reads `{kinds: [1059], "#p": [viewer], since: 30 days ago, limit: 500}` with `readRemote`, newest first, paging back with an inclusive `until` until a page brings nothing new (`src/features/fork/envelopes.ts`, shared with My Salary). Opens them natively, and keeps the newest report per person and platform: a person on two computers has two rows.
- The people list is the community roster (kind `13534` from the relay's archive authority, one `member` tag per person), less agents and the viewer. Until `1.0.23-1` the page looked for `p` tags only, found nobody and showed no **Not reported** list. An open community with no roster shows reports only, and says so.
- **Columns:** name, version, platform (Windows or Mac), last seen. A row older than the latest release is marked **Behind**. The latest release is the `version` in the fork's update feed (`latest.json` at `BUZZ_UPDATER_ENDPOINT`), fetched natively by `k2_latest_release`; when the feed can't be read, nothing is marked. Versions compare as `X.Y.Z-N`, numerically per part.
- People in the roster with no report in 30 days are listed under **Not reported**. Their build may predate this feature, or they have not opened Buzz since.
- Sorted with Behind first, then by name. **Refresh** reads again.

## 8. Manage channels

Status: designed 14 Dec 2026, shipped in `1.0.19-1`.

One page for adding people to several channels, and for making several channels private or public. Each change is the existing single-channel operation, run once per channel, so the relay's permission checks are unchanged.

### Page (`k2.manage-channels`, a primary page: sidebar Plugins list and search)

- **Channel list.** Every listed channel except DMs and Solo chats: a checkbox, name, Private or Public, member count and the viewer's role. A search box filters by name, with **Select all shown** and **Clear**.
- **Manageable channels.** Two rules, each the one Buzz already uses. Adding people follows the Members dialog: `canAddMembers(session, channel)` (any non-guest member of a channel that is not archived). Changing privacy follows Settings → General access: `summaryAccess(channel).canEdit` (owner or admin, not archived), and not `channel.cached`. A channel is selectable when either holds. A channel where neither holds is greyed out, with the reason: "You're a guest here", "Archived", or "Not a member". Each action applies to the selected channels its rule allows, and names the rest as skipped.
- **Add people…** opens a picker that searches people by name (`session.searchProfiles`). It shows the chosen people as chips, then **Add to N channels**. Each channel starts `session.memberAdditions.add(channelId, pubkey)` for every chosen person not already a member, all in the same turn (`Promise.allSettled`, no await between), so the existing batching sends one relay command per channel. A refusal for one person (an agent's add policy, say) is shown against that person in that channel's result.
- **Make private / Make public** opens one confirmation that lists the channels that would change. Channels whose `visibility` is already the target are skipped and named, so a view-only public channel stays as it is. Making a channel public uses Settings' **Public**: everyone can find it, read it and take part (`joinRole: member`). Text for public: "Everyone in the community will be able to find these channels, read their full history and post in them." Text for private: "People who are not members will lose access to these channels." Starter channels (`autoJoin`) being made private are named with Settings' warning: they stop adding new members while private, and start again if made public. On **Confirm**, each channel reads fresh details (`channelDetails.load`) and saves them with `generalAccessPolicy("private" | "public", joinRole)`, as Settings → General access does.
- **Results.** A batch runs one channel at a time. Each channel shows Waiting, Done or Failed (with the relay's reason, and per person for additions). **Retry failed** runs only the failed ones. For an access change whose save went out but was not confirmed (`channelDetails.snapshot(id)` is `unconfirmed`), Retry first calls `channelDetails.check(id)`, as Settings' "Check save status" does, and saves again only if the change did not land. Nothing done is undone. `save` gets no page signal, so leaving the page never strands a save half-confirmed; the batch stops after the channel in progress.

### Add to channels… on a profile

- A person's profile (not the viewer's own, not an agent's) gets **Add to channels…**. It opens Manage channels with that person pre-chosen (`route: {version: 1, params: {person}}`); the page is keyed by the person, so each opening starts fresh. An upstream edit in `src/bundled/profiles/ProfilePanel.tsx`. The plugin is on by default; with it turned off, the button opens nothing.

### Tests

- Rust: report sealed and opened round trip; a report to another key, a forged signature, a wrong kind or extra `p` tags are refused; content that is not a version report is not returned; recipient parsing (npub and hex).
- Frontend: report sent on a new version and once a day, not twice the same day, retried after a failure; the page appears only for the recipient; paging past 500 reports; newest report per person and platform; Behind and Not reported; version comparison (`1.0.17-3` > `1.0.17-2` > `1.0.9-1`); bulk add starts every person in one turn and reports per-person failures; Retry failed runs only failed channels and checks an unconfirmed save first; make public skips channels already public; each action uses its own rule.
- Live: the relay accepts a kind `1059` report and serves it to the recipient only (read it from a second account: nothing returned); the page lists the team; add one person to three test channels; make two test channels private and back.

### Decided (14 Dec 2026)

A. A kind `1059` envelope to the recipient, signed by the sender (as built: signed directly by the sender, see Reports).
B. A build setting with the recipient's public key.
C. Sent after each update, and once a day.
D. Name, version, platform, last seen; Behind flagged; Not reported listed.
E. A Manage channels page, plus Add to channels… on a profile (as built: the page is listed among plugin pages; the sidebar's Channels section has no slot for plugins).
F. Anyone, limited to channels they can already manage.
G. One confirmation listing the channels; per-channel results with Retry failed.

## 9. K2 Activity

Status: designed 17 Dec 2026 for `1.0.19-3`; revised after EGM review (18 findings) and a code review (13 findings), all addressed.

Buzz's Activity (`buzz.inbox`) builds its list from the relay's activity API (`/buzz/v1`, NIP-11 `buzz_v1`). K2alpha's relay runs block/buzz 0.3.0, which does not mount that API, so Activity falls back to what this device holds: one read of at most 50 messages that name the viewer (`inbox-feed.ts`, no time window) and unread evidence from live traffic. Anything outside those is missing; on Ranjan's desktop Activity's newest row was from 3 Dec and new threads were absent. K2 Activity reads the relay itself, by time window.

### What it shows (`k2.activity`, page `activity`, "K2 Activity")

One list with tabs, newest first. Your own messages, membership notices, forwarded copies, huddle rooms, Solo chats, and agent coordination (`audience: agents`, quiet-agent conversations) never make a row.

- **Mentions**: messages that mention you by Buzz's own rule (`p` tag, a workflow's output only through `buzz:workflow-mention`, and `@channel`), plus `@here` in channels you are in. One row per message.
- **Threads**: replies by others in threads you follow. Following is your explicit choice when you made one; otherwise you started the thread or replied in it, at any time (an own-reply read by `#e`, below). One row per thread: latest reply and the number of replies in the window; the thread's first message, when it is in the window, adds its own unread or mention to the row.
- **DMs**: messages by others in DMs (`channelType: "dm"`). One row per DM: latest message and count in the window. A DM is direct, never a separate mention. DMs hidden from the sidebar still show; hiding is a sidebar view.
- **New channels** (since `1.0.19-4`, in place of New threads): stream and forum channels created in the window, by someone else: the ones you are in, and open ones you have not joined, from the session's channel list (`createdAt`, `creator`) and the window's channel creations (kind 9007, read across the relay; a relay that refuses that read leaves the rest of the window). An open channel not joined counts as unread and reads "not joined"; opening a row opens the channel, which offers Join. Private channels show only when you are in them.
- **All**: the rows above, one per conversation. A mention inside a listed thread or DM is folded into that row, which then reads "Mentions you".

Mutes follow Buzz's Activity: in a muted channel only mentions that pass a mute show (a direct mention or `@channel`, never `@here`), threads there show only for such a mention, and DMs always show.

A row opens its message, in its thread for a reply, with the same `buzz://message` link the Files panel uses. The keyboard chords Buzz's Activity had move here: Ctrl/Cmd+Shift+A opens All, T Threads, M Mentions, K DMs; pressing one again reselects its tab. When Buzz's Activity is turned back on, its chords run first.

### Window store (`src/features/fork/activity-window/`)

One store per session, shared with All files (section 10).

- **Reads** go through `session.snapshotRead`: the relay's verified answer, never merged with live or outgoing events and never admitted to Buzz's unread evidence (which is capped at 4,096 events; filling it from a window would evict what Buzz's badges and Dock count use). Only relay-held events are read, so a send still pending or refused on this device never appears.
- **Filters**: kinds `[9, 40002, 40008, 40003, 5, 9005, 40099]` (and, without `#h`, channel creations `9007`), one filter per read, `#h` = at most 100 of your channels (member, not cached, not a huddle), `limit` 500, paged backwards by `until` with a cursor per channel group, taken from relay events only. NIP-01 `until` is inclusive: events are kept by id, so boundaries never duplicate.
- **Coverage**: the store reads back to the earliest `since` any open page asks for; each page filters by its own window. K2 Activity starts at 3 days, All files at 7.
- **Thread roots older than the window** are read by id (`ids`, at most 100 per read), with their edits and deletions (`{kinds: [40003, 5, 9005, 40099], "#e": roots}`). A root read this way that the window later reaches moves into the window's events, so it is never counted twice. A read that fails is asked again on the retry.
- **Own replies**: `{kinds: [9, 40002, 40008], authors: [you], "#e": roots}` for the roots of threads others replied in, so a thread you joined before the window still counts as followed.
- **Folding**: per channel with 1.0's `foldMessages`, passing `session.relayAuthor`, `session.workflowAuthority` and `session.profiles.owner` (as pins do), so workflow output is attributed and owner deletions apply. The relay's kind 40099 tombstones are applied with the file-version loader's `tombstoned()`, now exported.
- **Live**: `session.subscribeLive` events of those kinds in the store's channels are added (others ignored). After a reconnect, after the first window or a newly joined channel is read (live events are kept only once a channel is covered), and when a page is shown again, the store re-reads from `min(newest event, now) − LIVE_RESUME_LAG` (the relay's 15-minute timestamp drift plus a minute) to now, paged like any read. Paging takes each page's oldest second as the next `until` and steps past it only when a whole page sits on one second.
- **Channels**: the channel set is taken again on each read. A newly joined channel is read back over the current window; a channel you left drops out at render.
- **Failures**: an aborted or stale read ("Stale relay read", a channel turning cached) retries after 1, 2 and 5 seconds, then shows the error with **Retry**.
- **Ceiling**: 30,000 events, applied to reading older history only; the newest events, new channels and thread roots are always read. Past it, **Load older** says older activity can't be loaded on this device.

### Read marks

Buzz's read marks decide unread through a fork method on `session.unread`, `k2.read(event, rootId)`. It builds the same classification Buzz's own evidence index does (`mentionsViewer`, `audience: agents`, quiet agents) and answers from the saved read state alone: your explicit per-message unread, the message, thread and channel frontiers, the channel catch-up marks and the retention floor (`afterFrontier`). It neither stores the event nor starts lookups. A row is unread when any of its messages is. `k2.followChoice(channelId, rootId)` returns an explicit follow choice, if any. Opening a row opens the conversation, where Buzz marks it read as it always does; K2 Activity writes no read state. The list re-renders on `subscribeSync` and `subscribeInbox`.

### Buzz's Activity

Fork release builds set `BUZZ_BUILD_PLUGINS_OFF=buzz.inbox` (`release.yml`, `release-mac.yml`). The plugin manager (`crates/plugin-manager`) reads it at compile time: a bundled plugin it names is not on by default in that build. Anyone who has not chosen loses Buzz's Activity on update and can turn it back on in Settings → Manage plugins → All. Development and test builds keep upstream's defaults, so upstream's tests of Activity still hold.

With Buzz's Activity off: its page, hover preview and badge go; a malformed `buzz://` launch link no longer opens Activity (upstream's `inbox: "off"` path); the chords move to K2 Activity. The Dock and taskbar count stays Buzz's own unread count, which also drives notifications.

`k2.activity` is on by default. Like any plugin turned on for the first time, it is pinned to the sidebar when it starts (upstream's `pinPluginsTurnedOn`); people can unpin it.

If K2alpha's relay gains `/buzz/v1` and that mode is turned on, upstream follows a thread when a reply tags the viewer. The fork counts `@channel` as a mention, so one `@channel` reply would follow the thread for every member. Before turning it on, limit `taggedThreads` in `unread.ts` to replies that `p`-tag the viewer.

### Decided (17 Dec 2026)

A. Mentions including `@channel`/`@here`, thread replies, DMs and new threads in your channels; one list with tabs.
B. The last 3 days, with Load older.
C. Buzz's existing read marks.
D. Buzz's Activity off now (not on by default in fork release builds from `1.0.19-3`).
E. Placement unchanged: listed under Plugins; people pin it.

Decided 18 Dec 2026 (`1.0.19-4`), after using `1.0.19-3`: New threads did not show a channel Ashish had created ("Decks for AI slop review"); the tab becomes **New channels**, listing your new channels and open ones not joined yet (1a). Threads stays as built (2a).

## 10. All files

Status: designed 17 Dec 2026 for `1.0.19-3`; revised after the same review.

A page in the existing Files plugin (`k2.files`, page `all-files`, "All files", `primary` so it is listed under Plugins) listing every file and link shared in any channel, thread or DM you are a member of, newest first. It reads the window store (section 9) and builds each channel's list with `channelFiles`, so versions, links and Drive files are found as in the channel Files panel (section 1). `channelFiles` now takes the same fold options as K2 Activity, which also corrects workflow attribution in the channel panel.

- **Which files**: Buzz uploads, Google Drive files (their link lines) and pasted links. Forwarded and sent-to-channel copies are left out.
- **Rows**: one per version chain, showing its newest version. When the chain, or its oldest file in the window, names an earlier version, **Show earlier versions** opens the chain from the channel's whole-history version store (`file-versions/store.ts`, the one the channel panel and version labels use), so the two never disagree.
- **Details**: name, type (file type, Link or Google Drive), size when known, who shared it, where (channel or DM name, "in a thread" for a reply) and when.
- **Open**: a relay upload is downloaded through the host (`downloadNativeMedia`, unless a saved copy is still in place) and its saved copy opened (`openSavedDownload`); in the browser host it downloads. A link or Drive file opens in the browser.
- **Go to message** opens the message that shared it.
- **Search and filters**: search by name; filters for type (Documents, Images, Videos, Audio, Links), conversation and person.
- **Window**: the last 7 days; older files load as you scroll to the end, 7 days at a time. A list that fits without scrolling, or a load that found no more files, shows **Load older** instead, so a quiet team's whole history is never read on its own. New files appear as they are posted.

### Decided (17 Dec 2026)

F. An All files page in the existing Files plugin.
G. Buzz uploads, Drive files and pasted links.
H. Newest version per row, earlier versions expandable.
I. Details, Open and Go to message; search plus type, conversation and person filters.
J. The last 7 days, loading older as you scroll; new files appear live.

## 11. Waiting on

Status: designed 18 Dec 2026 for `1.0.19-4`; revised after EGM review (19 findings for sections 11 and 12, all addressed).

A mark on K2 Activity's rows (section 9) for what still needs an answer. Nothing outside K2 Activity changes: no new tab, nothing in conversations or the sidebar, no upstream file.

- **Waiting on you**: a message from a person that names you, with no answer from you since. "Names you" is a `p` tag for you that Buzz counts as a mention (`k2.read`'s `mentioned`, which already discounts a workflow's attribution tag), without `@channel` or `@here`. In a one-to-one DM every message from the other person names you; in a DM with more people only one that `p`-tags you does. A person is anyone whose profile is not an agent's; an author whose profile has not loaded counts as a person, as Buzz's notifications do. Call messages (section 12) never count: the Calls page covers them. A row is marked when any message it counts is waiting; the mark reads **Waiting on you** beside the row's time.
- **Answer**: a later message of yours in the same thread (for a top-level message, a reply in its thread, or a later top-level message of yours in that channel that names its author); any later message of yours in the DM; or your ✅ reaction on the message. Reading is not an answer.
- **Waiting on others** (rows in **All** only): your messages that name people by `p` tag (agents, `@channel` and `@here` excluded). In a DM that is a message that names the other person, since Buzz `p`-tags a DM's people only when you name them. Each named person is tracked separately by the same answer rule from their side; the row shows your message and reads **Waiting on Ashish** (up to three names, then "+N"), and leaves the list when all have answered.
- **Switch**: **Waiting on you** above the list shows only rows marked Waiting on you, in whichever tab is open. Off when the page opens.
- **Window**: K2 Activity's own (3 days, Load older); older unanswered items drop off until Load older reaches them. The window store adds kind 7 so ✅ answers are seen (`foldMessages` already groups reactions); they count toward its 30,000-event ceiling, which All files shares.

### Decided (18 Dec 2026)

A. A mark on K2 Activity rows; direct mentions and DMs, not `@channel`/`@here`.
B. An answer is a later message in the same thread or DM, or a ✅ reaction.
C. Your unanswered mentions and DMs appear as rows in All, marked Waiting on (names).
D. People only.
E. A Waiting on you switch above the list.

## 12. Video call and Calls

Status: designed 18 Dec 2026 for `1.0.19-4`; revised after the same review.

The Google Meet button in a conversation's header becomes **Video call** (`k2.google-meet`, renamed "Video call"; its id stays so people's on/off choice carries over). Meet still carries video and screen sharing; Buzz now rings the people called. Huddles are unchanged. Only the community selected in Buzz rings; others still notify as messages.

### The call message

One ordinary chat message, so every Buzz shows it and no new event kind or upstream file is needed:

- content `Video call · <Meet link>` (exactly; the link `https://meet.google.com/xxx-xxxx-xxx`), with `p` tags (the `mentions` of `messages.send`) for the people rung and for the caller, so one `#p` read finds calls made and received. Each person rung gets Buzz's own mention or DM notification with its sound. At most 31 people can be rung (`mentionTags` takes 32).
- A message renderer (`registerMessage`) draws it as a call card: **Join**, and each person rung with their state. Other Buzz builds show the text and link.
- State comes from reactions on the message: ✅ joined and ❌ declined, counted only from people rung; 📴 the call ended, counted only from the caller. If one person has both ✅ and ❌ (two devices), ✅ wins; a removed reaction returns them to Ringing or No answer. Without ✅ or ❌, a person reads **Ringing** for 45 seconds after the message's `created_at`, then **No answer** (someone who joined from the link on another client has no ✅). The card reads **Ended** after 📴, or after 2 hours.
- The caller's card has **End call**, which stops the ringing and marks the card ended; the Meet itself stays open until its people leave.
- **Join** opens the Meet in the browser (`plugin:opener|open_url`; `window.open` on the browser host) first, then reacts ✅ if you were rung; a reaction that fails (read-only channel, message not loaded) is not retried. Someone not rung joins without reacting.

### Placing a call (desktop only: Meet creation is native)

- **DM**: rings every person in it; agents are never rung.
- **Channel**: a dialog lists the channel's people (agents excluded) with checkboxes and **Everyone online**, which picks members whose presence is `online` or `away` (Buzz is open). The dialog asks for each member's presence when it opens; Everyone online is unavailable until statuses arrive. More than 31 picked shows a message instead of calling. Calling no one posts the call without ringing.
- Sign-in and Meet creation stay as today (`google_meet_create`, the caller's Google account, Meet's own access setting: k2alpha.ai accounts join directly; a caller signed in with another account makes k2alpha.ai people ask to join). A send refused or deferred while offline shows "Couldn't place the call" with the link.

### Ringing

A bundled app overlay (`pages.registerOverlay`) in the same plugin, mounted in the main window:

- It hears call messages through `session.subscribeLive(…, { replay: true })`, so a call placed shortly before Buzz opened or reconnected still arrives, and the message is in the session's recent events where `messages.react` finds it.
- It rings for a call that names you, is from someone else, has no ✅ or ❌ from you and no 📴, and whose `created_at` is within 2 minutes before and 30 seconds after this computer's clock (as Buzz's notifications allow for skew). Ringing lasts 45 seconds from when this computer heard it, so a slow clock or a delayed send still rings in full. A call found by the first read when Buzz starts also rings if it is under 45 seconds old.
- While ringing: a call window with the caller's name and picture, **Join** and **Decline**, and Buzz's huddle ring (`/sounds/huddle-ping.m4a`, repeating as Huddles do). If the main window is minimised or hidden, it is shown again without taking focus (`unminimize`, `show`; the main window already may). Buzz's own notification for the message is the system notification.
- **Decline** reacts ❌ and offers **Can't talk now** and **Call you in 10 minutes**, which post as your message (in the DM, or as a reply in the call's thread in a channel). If the reaction fails, the conversation opens.
- Ringing stops on Join, Decline, 📴, a ✅ or ❌ from your other device, or 45 seconds.

### Calls page (`k2.google-meet`, page `calls`, "Calls")

- A `badge` with the number of missed calls not yet seen, Buzz's count bubble. Buzz draws page badges only for pinned plugins, so the plugin pins itself once on this device (when the person has saved pins without it), placed by name among the other pins; they can unpin it.
- **Missed** at the top, each with **Call back** (a new call to the same conversation and person) and **Go to conversation**; below, the last 14 days of calls made and received with their state.
- A missed call (you were rung, no ✅ or ❌ from you, older than 45 seconds) stops counting when you open the page (a seen time kept on this device), call back, or send a later message in that conversation.
- The card, the overlay and the page run on the desktop and in the browser host; only placing a call needs the desktop.

### Calls store (`src/features/fork/calls/`)

One per session, independent of the window store so the badge and ringing need no large read. Read through `snapshotRead`:

- `{kinds: [9], "#p": [you], since: 14 days}`, keeping call messages; paged until an empty page, since the relay can return short pages after access filtering.
- `{kinds: [7], "#e": calls}` for their reactions, and `{kinds: [5], "#e": reactions}` for reactions removed.
- For each missed call, `{kinds: [9], authors: [you], "#h": [its conversation], since: the call, limit: 1}` to see whether you have written there since.
- `session.subscribeLive` adds new call messages, reactions and your later messages.

### Decided (18 Dec 2026)

F. In a DM, everyone is rung; in a channel, the caller picks who.
G. A call window with sound for 45 seconds, plus Buzz's notification.
H. The caller sees Declined; two optional quick replies.
I. A Calls page in the Video call plugin with a missed-call count in the sidebar; missed first, then a 14-day call log.
J. Meet's default access for k2alpha.ai.
K. One call message with Join and live state.

## 13. My Salary

Status: designed 30 Dec 2026 for `1.0.23-1`; revised after EGM reviews of the design (21 findings) and the code (20, then 6, then 14 with the release); decisions at the end.

One bundled plugin, `k2.salary` (`src/bundled/salary`), with two pages. Founders get **People** (People master, Salary template, Pay salaries, Statements). Employees and interns get **My Salary** (slips and statements). Consultants and everyone else get neither page; the plugin's name still shows in the plugin list, as Team versions does.

### Who is a founder

`BUZZ_BUILD_FOUNDERS`, set in both release workflows, holds the founders' public keys (`npub` or hex, comma-separated), read with `option_env!`. Empty or invalid: no founder, no pages, no reads. Only records signed by a key in this list are ever opened, so nobody can make themselves a founder or send a false slip. Builds are pinned to K2alpha's relay, so there is one community.

**Changing a founder or a founder's key:** download a backup, change the list, release, then restore the backup from a listed founder's computer. Records signed by a key no longer listed don't open.

### Records

Every record is the plaintext JSON of one kind `1059` event (the Team versions envelope, section 7): signed by a founder, NIP-44 encrypted to one recipient, one `p` tag. A record meant for several people is sent once to each. The relay can see that a founder sent a person something, and when, not what.

`{"k2":"people","v":1,"type","key","uid","rev","at","by","data"}`; `uid` is random, `at` is milliseconds, `by` the founder who made it. A re-sent copy keeps all of them, so copies of one record are one record.

| type | key | sent to | which one counts |
| --- | --- | --- | --- |
| `person` | person id | founders | highest `rev`, then `at`, then `uid` |
| `template` | `template` | founders | same |
| `slip` | person id + month | founders, then the person | one, as below |
| `member` | person id | the person | latest `at`: whether My Salary shows, and whose slips the account shows |
| `receipts` | `receipts` | founders | all: which record reached which key |

- **Paid is final.** One slip counts for a person and month, and nothing in the app edits, deletes or replaces it. A founder using another Nostr client could still ask the relay to delete their own events; the app does not defend against founders.
- **Delivery**, in this order: the founder's own copy; the other founders' copies; a fresh read; a `receipts` record marking the person's copy "sending"; the person's copy; a `receipts` record marking it "sent". Until the person's copy is accepted the slip reads **Sending**. Receipts go to every founder, in batches of 30. The app sends whatever the receipts show as missing at start, on opening People, after every change and every 5 minutes while something is outstanding; for records another founder made, only once they are 10 minutes old.
- **Two founders paying the same person at once.** If the fresh read finds two slips for one person and month, neither goes to the person until both are 10 minutes old. Age runs from when the record was signed for sending, not from `at`, since the question can stay open for long. Then the one already marked "sending" or "sent" to the person counts; with neither, the lowest `at`, then `uid`. The other is never sent. The founder whose slip lost is told at once, and Pay salaries keeps showing both amounts for that month. The app reads and calculates again after the question is answered and stops if anything changed, so this needs two answers within seconds.
- **Unsure whether the relay took it.** Only `SocketRequestError.sent === false`, or a record that could not be sealed, is unpaid. Anything else, including an `error:` reply, stays **Checking** and is retried as the same record, so a second, different slip is never made for it. **Pace.** The relay stores 60 events a minute from one person, chat included, and refuses the rest, so records go out at most 40 a minute, and a `rate-limited` answer is waited out (up to 2 minutes, twice). "sent" receipts are written every 15 copies, and until then this session remembers them, so an interruption never sends a backlog again. People's copies go out 15 at a time with a fresh read before each batch, since another computer may have changed an account meanwhile. A restore or a new founder's first copy of a long history takes minutes; the page says how many are left.

One record that fails never holds up another person's: what failed goes last the next time, and it gets no second "sending" receipt. Nothing is sent to an account on a save the relay hasn't confirmed. `receipts` and `member` records always get a later `at` than the ones before, so a corrected clock can't reorder them.
- **A slip the relay has lost.** If a receipt names a slip that can't be read, that person and month can't be paid again; the page says to restore the backup. A restore first writes a `receipts` record marking each record "restored", which cancels every earlier receipt for it, so an interrupted restore still reaches everyone the next time. People and the template come back before any slip, so a slip can only go to the account they have now.
- **Reading.** `{kinds:[1059], "#p":[viewer], authors: founders, limit: 500, consistency: "strong"}` (the relay's main database, never a copy that lags) with `readRemote`, paged by an inclusive `until`, de-duplicated by event id, until a page brings nothing new. (An exclusive `until` skips events sharing the page's oldest second, and one pay run sends many in a second.) A full page with nothing new, or more than 60 pages, is an error, and nothing can be saved or paid on an incomplete read. A record the relay accepted from this session stays even if a read misses it.
- **When read.** Founders: at start, on opening People and before every save or payment. Employees: when the connection becomes ready, every 15 minutes, and every minute while My Salary is open. The live socket does not carry kind `1059`, and adding a subscription would edit upstream's live filters.
- Nothing is written to disk by the plugin, apart from files a person downloads. Unpaid entries on Pay salaries live in memory until the app closes.

### Native commands (`src-tauri/src/k2_people.rs`)

The webview runs unsandboxed plugin code, so the host decides what is signed.

- `k2_people_founders`: the list.
- `k2_people_open(events)`: opens envelopes signed by a founder and addressed to this identity. A founder gets every type; anyone else only `slip` and `member`.
- `k2_people_seal(to, record)`: founders only; checks the record's shape and, for a slip, that its lines add up. `person`, `template` and `receipts` can be sealed only to a founder. A slip is sealed only if this app opened it from the relay or a founder approved it.
- `k2_people_approve(purpose, records)`: shows the one native confirmation, worded from the records themselves: the month and count, each person's net pay and date paid, the total, and that it can't be undone, and approves those slips. Restore uses it too.

What this does not cover: a plugin someone installs on their own computer can call these commands as that person, so on a founder's computer it could read salaries, or seal an approved slip to another account. Buzz trusts every installed plugin this way (`docs/plugins.md`).

### People master

Each person: Buzz account (picked from the community roster), name, designation, start date, exit date, parent or spouse's name, PAN, bank account, UAN, state for professional tax. Two dated lists:

- **Tag** (Employee, Intern, Consultant) from a month. The first starts with the start date.
- **Pay** from a month: annual CTC for an Employee, monthly stipend for an Intern. A pay entry counts only within the tag period it starts in, so an intern's stipend is never read as a CTC.

A save re-reads first and stops if someone else saved that person or the template since it was opened. It re-reads once the other founders have their copies: of two founders saving at once, at least one is told then, the other on a later read. A person with no slip can be removed (a new `rev` with `removed`). One Buzz account belongs to one person at a time. Changing the account of someone with slips asks first, naming the new account and the number of slips it will receive; the old account is told to stop showing My Salary.

My Salary shows for anyone who has a slip, or whose tags include Employee or Intern (told as soon as the person is saved, even before a future start date). With an exit date, the person's card offers **Save all slips** (one PDF).

### Salary template v0 (Employees)

- Basic: 50% of monthly CTC. HRA: 50% of Basic. Extra named monthly allowances. Special allowance: the balance. Both percentages can be changed.
- PF: off, 12% of wages up to ₹25,000, or 12% of full wages; employer and employee each. ESI: off, or on for wages up to ₹21,000 (0.75% and 3.25%). Gratuity set aside: off or on (15/26 of a month's Basic a year). Employer shares come out of the CTC. All off for now.
- "Wages" for PF and ESI follow the Code on Wages, as the Ministry's March 2026 FAQ reads it: others = HRA + allowances + special allowance + employer PF (not gratuity or ESI); wages = Basic + max(0, others − (Basic + others) ÷ 2). At ₹1,50,000 a month with Basic ₹52,500 and employer PF ₹3,000, others are ₹97,500, half of the total is ₹75,000, and wages are ₹52,500 + ₹22,500 = ₹75,000. The page warns when Basic is under half. Whether special allowance is itself wages is argued both ways: an accountant confirms the base before PF is turned on. PF and ESI are worked out on monthly pay, not on bonus or arrears.
- **Rounding:** every line is rounded to the rupee and totals add the rounded lines. Special allowance is what is left of the monthly CTC; a template that makes it negative for someone blocks paying them.
- Employer name and address, for slips.

An Intern's slip has one line, Stipend, with no PF, ESI or professional tax.

### Pay salaries

Pick a month (not a future one). Every Employee and Intern employed in it is listed with a tick (on), a date paid (the date at the top unless changed; never in the future or before the month being paid), paid days, gross, TDS, net and status. **Adjust** opens unpaid leave days, bonus, arrears, recovery and a note, which the employee sees; arrears or recovery need a note saying which month they correct.

- Part months are paid by calendar days: days employed less unpaid leave (half days allowed), over days in the month.
- **Add someone who has left** puts a person whose exit was before the month on the list with no paid days, for a final bonus, arrears or recovery.
- **TDS** is copied from the person's latest slip before that month under the same tag, and can be changed. With none to copy, a figure must be typed (0 counts). The app does not calculate income tax.
- Professional tax by state on the month's gross: Karnataka (₹25,000 and above: ₹200, February ₹300), Maharashtra (over ₹10,000: ₹200, February ₹300; over ₹7,500: ₹175), Maharashtra women's slab (over ₹25,000 only), Telangana (over ₹20,000: ₹200; over ₹15,000: ₹150), none, or a fixed monthly amount for another state.
- Deductions above half of gross show a warning; net pay below zero blocks that person.
- **Mark as paid** re-reads, stops if any figure shown has changed, asks once natively, and writes one slip each. If the relay refuses one, those already written stay paid and that one stays unpaid.

A slip holds everything it shows (employer, person, days, lines, date paid, who marked it), so later changes to the People master or template never alter it. Fields follow Form V of the Wages (Central) Rules, 2026.

### Slips, statements, PDF

- My Salary: a month picker, the slip, **Download PDF**; a statement for any range of months, table and PDF.
- Founders' statement: any range, any set of people, with cost to the firm. Ranges go by salary month, not date paid.
- PDFs are written by `pdf.ts`, a small writer (A4, Helvetica, text and rules only), so no package is added. Standard PDF fonts have no ₹, so PDFs say Rs; characters outside Windows-1252 print as `?`.
- **Backup:** founders download a JSON file of every person, template and slip, in plain text, and the page says so. **Restore** reads that file and sends a person or template only if it is newer than the one held, and a slip only if that person and month has none. Slips that differ from the ones held are counted and never sent.

### Choosing an account

The picker lists the community roster by name, without agents, and stays closed until every profile has been read; people with the same name show the start of their key.

### Tests

`store.test.ts` runs founders and employees against one pretend relay: two founders paying or saving at once, unsure sends, a lagging relay, lost slips, interrupted restores, account changes, one founder and a second added later. `payroll.test.ts`, `documents.test.ts` and `pages.test.tsx` cover the rules, the PDFs and the pages; `src/features/fork/envelopes.test.ts` reads other people's envelopes through the real session; `k2_people.rs` tests who can seal and open what.

### After someone leaves

My Salary stays for as long as the person can sign in to the community. Removing them from Buzz ends it.

### Decided (30 Dec 2026)

A. Sealed on the relay, opened only by founders and that employee, plus a founders' backup file.
B. Ranjan and Ashish, both with full access. For now only Ranjan (31 Dec 2026); a founder added later receives every record, slips before people, so nobody looks unpaid meanwhile. The first founder's app must be updated and open for that, and every employee must update before the new founder pays anyone: an older build doesn't open that founder's slips.
C. A third tag, Intern, with a stipend slip in My Salary.
D. PF and ESI off for now.
E. TDS copies the employee's last month; founders change it if needed. No tax calculation.
F. A paid slip never changes; correct it next month as Arrears or Recovery.
G. Calendar days in that month.
H. My Salary stays until the person is removed from Buzz; founders are reminded to save all slips as a PDF.

## Risks and tests

| Upstream file | Edit |
| --- | --- |
| `src/features/relay/attachments.ts` | `supersedes` tag from the attachment |
| `src/features/messages/attachment-draft.ts`, `ComposerAttachments.tsx`, `MessageComposer.tsx` | Version choice and picker, saved with a draft's files so a reload keeps it (since `1.0.6-1`); `MessageComposer` only passes props |
| `src/bundled/index.ts` | Files, Google Meet, Gmail, Team versions, Manage channels and K2 Activity entries |
| `src/features/conversation/contracts.ts`, `ComposerTools.tsx`, `src/features/messages/MessageComposer.tsx` | `attachFiles` for composer tools (Gmail) |
| `src/features/relay/messages.ts` | Scope tag in `send` and `reply`; forwards drop `supersedes` |
| `src/features/relay/contracts.ts`, `fold.ts`, `message-order.ts`, `src/features/messages/ChannelTimeline.tsx` | `lastReplyMs` from the thread summary; the channel view sorted by latest activity |
| `src/features/relay/unread.ts` | `@channel` in `mentionsViewer`; `here` flag on attention |
| `src/features/notifications/messages.ts` | `@here` rule |
| `src/features/relay/unread.test.ts` | Appended scope tests |
| `scripts/candidate-version.mjs`, `src-tauri/tauri.conf.json` | `-N` version suffix; the fork version |
| `crates/plugin-manager/src/lib.rs` | Files, Google Meet, Gmail, Team versions and Manage channels manifests in the desktop catalog, on by default |
| `src-tauri/src/lib.rs`, `build.rs`, `capabilities/default.json`, `src/browser_permissions_tests.rs` | Google Meet, Gmail, Drive and team versions: modules, commands, their permissions, build-time OAuth client and report recipient |
| `.github/workflows/release.yml` | Google Meet secrets and the version report recipient passed to the build |
| `src/features/messages/attachment-draft.ts`, `ComposerAttachments.tsx`, `use-draft-attachment-source.ts`, `src/features/relay/attachments.ts`, `native.ts` (`spoolFile` shared), `src/features/direct-messages/NewMessage.tsx`, `docs/buzz-help.md` | Google Drive: routing, Drive chip, link line, New Message origin, help line (since `1.0.17-2`) |
| `src-tauri/src/relay.rs`, `src-tauri/src/relay/upload_spool.rs` | Google Drive: `mod k2_drive`; spool `begin` split into size check and `reserve` |
| `src/features/relay/session.ts` | `k2PublishEnvelope`: one viewer-signed kind 1059 on the live socket (since `1.0.19-1`) |
| `src-tauri/src/identity.rs` | `mod k2_versions` (version reports sealed and opened with the identity key) |
| `src/bundled/profiles/ProfilePanel.tsx` | **Add to channels…** |
| `src-tauri/src/relay/validation.rs`, `browser-host/relay-broker.mjs` | Kind 9 accepts `supersedes` claims beside thread references (since `1.0.19-2`) |
| `src/features/relay/unread.ts` | `k2` read marks: `read(event, rootId)` from saved read state, `followChoice` (since `1.0.19-3`) |
| `crates/plugin-manager/src/lib.rs`, `.github/workflows/release.yml`, `release-mac.yml` | `BUZZ_BUILD_PLUGINS_OFF`: a release build turns named bundled plugins off by default; `k2.activity` manifest, on by default (since `1.0.19-3`) |
| `src/features/fork/file-versions/files.ts` | `channelFiles` takes fold authors; `tombstoned` exported (since `1.0.19-3`) |
| `src/app/shell/presentation.ts` | Sidebar icons for K2 Activity and All files (since `1.0.19-3`) and Calls (since `1.0.19-4`) |
| `src/app/shell/plugin-pins.ts` (read and written, not edited) | Video call pins itself once so the Calls count shows (since `1.0.19-4`) |
| `src/bundled/index.ts`, `crates/plugin-manager/src/lib.rs`, `src-tauri/src/lib.rs`, `build.rs`, `capabilities/default.json`, `src/browser_permissions_tests.rs`, `src/app/shell/presentation.ts`, `.github/workflows/release.yml`, `release-mac.yml` | My Salary: plugin entry, manifest, `mod k2_people` and its commands, icons, `BUZZ_BUILD_FOUNDERS` (since `1.0.23-1`) |
| `src/app/pages.integration.test.mjs` | Checks only the agent activity plugin's accessories (the Files plugin adds its own); counts the fork's pages |

- Mutes set in 0.X don't carry over (browser storage vs 1.0's encrypted preference). Users re-mute after moving.
- The plugin APIs are a preview; plugin code stays thin.
- Paging a long channel is measured on the busiest channel before reconsidering 0.X's SQLite index.
- First build check: a v2 file keeps its label after reload, and an `@channel` reaches a colleague. Both prove the relay kept the tags.
