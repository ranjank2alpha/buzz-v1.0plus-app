# Design: fork ports to Buzz 1.0

Approved 20 Nov 2026 (Ranjan Kant). Fork: `ranjank2alpha/buzz-v1.0plus-app`, first build `1.0.5-1` on upstream `v1.0.5` (`f315ef5`). Moved to upstream `v1.0.6` (`be9373d`) as `1.0.6-1` on 21 Nov 2026 with no change to the ports. Moved to upstream `v1.0.11` as `1.0.11-1` on 6 Dec 2026, adding Google Meet (section 3). `1.0.11-2` adds channel order by latest activity (section 4) and Gmail (section 5). Moved to upstream `v1.0.14` (`d802d31`) as `1.0.14-1` on 10 Dec 2026, adding the Apple Silicon macOS build; upstream's web link previews (`buzz.web-previews`, on by default) are kept as upstream ships them, and every build is pinned to K2alpha's relay `k2alpha.communities.buzz.xyz` with an empty allowlist (`BUZZ_BUILD_RELAY_POLICY` in `release.yml`): it always opens there, cannot leave it, and cannot join any other relay. Moved to upstream `v1.0.15` (`91f13c5`) as `1.0.15-1` on 10 Dec 2026 with no change to the ports. Moved to upstream `v1.0.17` as `1.0.17-1` on 12 Dec 2026 with no change to the ports. Equal-activity ties in the channel order keep the store's order again (`1.0.15-1` had broken them to `compareMessages`, which moved rows the timeline had placed), and the "Loading older…" label, garbled since `1.0.11-2`, is restored. Upstream's scheduled messages carry the fork's mention-scope tags, and the earlier-version file picker is hidden while editing a scheduled message.

## Summary

The 1.0 fork carries three 0.X features: file versioning, `@channel`/`@here`, and Google Meet (restored 6 Dec 2026), plus two of its own: channel order by latest activity (8 Dec 2026) and Gmail (8 Dec 2026). Everything else follows upstream. Dropped: Google Drive routing (19 Nov 2026); pinned messages and Word, Excel and PowerPoint preview (20 Nov 2026), left to upstream. Upstream added pins in 1.0.7 (NIP-PM, kinds 40010/40011 and a relay-signed 30623 list); 0.X pins (kind 40004) are not migrated.

Compatibility rule: each port writes the tags 0.X writes and reads everything 0.X wrote, so version chains and `@channel` messages already on the relay keep working after the move.

Fork code lives in two bundled plugins, `src/bundled/files/` and `src/bundled/google-meet/`, one core folder, `src/features/fork/`, and one native module, `src-tauri/src/k2_google_meet.rs`. Edits to upstream files are listed under Risks; each is a few lines that call a helper in the fork folder.

## 1. File versioning

- **Set at send, never edited.** For each attachment, the composer offers the likely earlier version, using fuzzy filename matching over the last 62 days, and pre-selects nothing when two candidates tie. A wrong link is undone by deleting the message.
- **Every file keeps its own link.** The tag is `["e", "<older message id>", "", "supersedes", "<new file url>", "<older file url>"]`. 0.X reads only the first four elements and applies the link to the message's first file; a tag without the URLs is read the same way here.
- **Derived, never stored.** Chains are recomputed from the channel's file list.
- **Label under the message.** The newest version shows "Supersedes N earlier versions". Older ones show "Outdated: view latest", which goes to the head of the chain. Deleting a middle version splits the chain in two.
- **Odd graphs are tolerated.** Cycles, forks, self-reference and missing parents raise no errors.
- **Links are file entries.** Any http(s) URL in a channel message appears in the Files panel and can join a chain, unless it is an attachment's own URL. A `supersedes` tag applies to a link only when its message has exactly one link and no attachment.
- **Files panel.** Channel menu → View files. One row per chain, newest first, older versions collapsed. Thread replies count; forwarded and sent-to-channel copies do not.
- **Old link messages.** Builds before `0.5.14-1` linked versions with an empty message. Their links are still read; the message shows as a one-line caption.

The loader (`src/features/fork/file-versions/store.ts`) pages the channel's history with `session.readPage` (500 events a page), only while a file, the picker or the panel is on screen, and caches per channel. Edits and deletions follow 1.0's `foldMessages`; the relay's kind 40099 tombstones cover older deletions.

## 2. @channel and @here

One marker tag, `["mention-scope", "channel" | "here"]`, resolved against the channel's current members. Unrelated to 1.0's `["broadcast", "1"]` tag.

- **Detected from the text at send**, after removing code spans, fenced code, quoted lines and URLs. The word must stand alone: `@channel-ops` pages nobody.
- **`@channel`** is a mention for every member but its author: high priority, in Activity → Mentions, and it passes a mute (1.0 already lets explicit mentions through).
- **`@here`** alerts members whose presence is online when it arrives (1.0 notifies only for messages under two minutes old). It never passes a mute, is not a mention and does not build up as unread.
- No permission gate and no autocomplete entries. Edits do not re-scope. Forwards never carry the tag.

## 3. Google Meet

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

## Risks and tests

| Upstream file | Edit |
| --- | --- |
| `src/features/relay/attachments.ts` | `supersedes` tag from the attachment |
| `src/features/messages/attachment-draft.ts`, `ComposerAttachments.tsx`, `MessageComposer.tsx` | Version choice and picker, saved with a draft's files so a reload keeps it (since `1.0.6-1`); `MessageComposer` only passes props |
| `src/bundled/index.ts` | Files, Google Meet and Gmail entries |
| `src/features/conversation/contracts.ts`, `ComposerTools.tsx`, `src/features/messages/MessageComposer.tsx` | `attachFiles` for composer tools (Gmail) |
| `src/features/relay/messages.ts` | Scope tag in `send` and `reply`; forwards drop `supersedes` |
| `src/features/relay/contracts.ts`, `fold.ts`, `message-order.ts`, `src/features/messages/ChannelTimeline.tsx` | `lastReplyMs` from the thread summary; the channel view sorted by latest activity |
| `src/features/relay/unread.ts` | `@channel` in `mentionsViewer`; `here` flag on attention |
| `src/features/notifications/messages.ts` | `@here` rule |
| `src/features/relay/unread.test.ts` | Appended scope tests |
| `scripts/candidate-version.mjs`, `src-tauri/tauri.conf.json` | `-N` version suffix; the fork version |
| `crates/plugin-manager/src/lib.rs` | Files, Google Meet and Gmail manifests in the desktop catalog, on by default |
| `src-tauri/src/lib.rs`, `build.rs`, `capabilities/default.json`, `src/browser_permissions_tests.rs` | Google Meet and Gmail: modules, commands, their permissions, build-time OAuth client |
| `.github/workflows/release.yml` | Google Meet secrets passed to the build |

- Mutes set in 0.X don't carry over (browser storage vs 1.0's encrypted preference). Users re-mute after moving.
- The plugin APIs are a preview; plugin code stays thin.
- Paging a long channel is measured on the busiest channel before reconsidering 0.X's SQLite index.
- First build check: a v2 file keeps its label after reload, and an `@channel` reaches a colleague. Both prove the relay kept the tags.
