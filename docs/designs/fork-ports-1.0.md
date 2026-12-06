# Design: fork ports to Buzz 1.0

Approved 20 Nov 2026 (Ranjan Kant). Fork: `ranjank2alpha/buzz-v1.0plus-app`, first build `1.0.5-1` on upstream `v1.0.5` (`f315ef5`). Moved to upstream `v1.0.6` (`be9373d`) as `1.0.6-1` on 21 Nov 2026 with no change to the ports. Moved to upstream `v1.0.11` as `1.0.11-1` on 6 Dec 2026, adding Google Meet (section 3). `1.0.11-2` adds Active threads (section 4).

## Summary

The 1.0 fork carries three 0.X features: file versioning, `@channel`/`@here`, and Google Meet (restored 6 Dec 2026), plus one of its own: Active threads (6 Dec 2026). Everything else follows upstream. Dropped: Google Drive routing (19 Nov 2026); pinned messages and Word, Excel and PowerPoint preview (20 Nov 2026), left to upstream. Upstream added pins in 1.0.7 (NIP-PM, kinds 40010/40011 and a relay-signed 30623 list); 0.X pins (kind 40004) are not migrated.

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

## 4. Active threads

A channel lists messages in the order they were posted; a reply stays inside its thread, so an old thread that gets a new reply does not move. Upstream keeps that order (the unread marker, links and scrollback rely on it), so the channel view is unchanged.

- **Where:** the channel menu's **Active threads** opens a tab beside the channel: one row per thread, the latest reply first. A row shows the start of the first message, its author, the number of replies, and who replied last and when. Choosing a row opens the thread.
- **Which threads:** a first message with at least one reply. Replies are read as the relay does (`threadReference`: a `reply` marker); edits and deletions follow 1.0's fold, plus the relay's 40099 tombstones; a deleted first message drops its thread.
- **Data:** the channel's history is read once when the tab opens (the Files panel's pager, `readChannelHistory`, now taking the kinds to read), then kept current from the session's live events while the tab is open. No new event kind; nothing is written.
- **Code:** `src/features/fork/active-threads` (the thread list, pure, and its hook), `src/bundled/active-threads` (panel, `k2.active-threads`, on by default).

## Risks and tests

| Upstream file | Edit |
| --- | --- |
| `src/features/relay/attachments.ts` | `supersedes` tag from the attachment |
| `src/features/messages/attachment-draft.ts`, `ComposerAttachments.tsx`, `MessageComposer.tsx` | Version choice and picker, saved with a draft's files so a reload keeps it (since `1.0.6-1`); `MessageComposer` only passes props |
| `src/bundled/index.ts` | Files, Google Meet and Active threads entries |
| `src/features/relay/messages.ts` | Scope tag in `send` and `reply`; forwards drop `supersedes` |
| `src/features/relay/unread.ts` | `@channel` in `mentionsViewer`; `here` flag on attention |
| `src/features/notifications/messages.ts` | `@here` rule |
| `src/features/relay/unread.test.ts` | Appended scope tests |
| `scripts/candidate-version.mjs`, `src-tauri/tauri.conf.json` | `-N` version suffix; the fork version |
| `crates/plugin-manager/src/lib.rs` | Files, Google Meet and Active threads manifests in the desktop catalog, on by default |
| `src-tauri/src/lib.rs`, `build.rs`, `capabilities/default.json`, `src/browser_permissions_tests.rs` | Google Meet: module, five commands, their permissions, build-time OAuth client |
| `.github/workflows/release.yml` | Google Meet secrets passed to the build |

- Mutes set in 0.X don't carry over (browser storage vs 1.0's encrypted preference). Users re-mute after moving.
- The plugin APIs are a preview; plugin code stays thin.
- Paging a long channel is measured on the busiest channel before reconsidering 0.X's SQLite index.
- First build check: a v2 file keeps its label after reload, and an `@channel` reaches a colleague. Both prove the relay kept the tags.
