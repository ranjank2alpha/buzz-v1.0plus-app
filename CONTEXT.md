# CONTEXT.md — Buzz Foundation Project Context & Handoff Document

## Architecture Overview
- **Core Technology Stack**:
  - Desktop Client: Tauri 2 + React 19 + TypeScript + Vite + Tailwind CSS.
  - Native Backend: Rust (`buzz_foundation_lib`, `src-tauri/`).
  - Bundled Sidecars & Resources (`src-tauri/resources/bin/`):
    - `goose-acp` (1.59.2, staged via `scripts/build-goose-acp.mjs`)
    - `buzz-agent-command` (`crates/agent-command`, built via `scripts/build-agent-command.mjs`)
    - `buzz-cli` (built from `block/buzz` at the `buzz-audio-client` revision in `src-tauri/Cargo.toml`, staged via `scripts/build-buzz-cli.mjs`)
  - Platform Overrides:
    - Windows: `src-tauri/tauri.windows.conf.json` (`productName: "Buzz Foundation"`, `installerHooks: "installer-hooks.nsh"` for PATH injection and AppUserModelId registration).

## k2alpha Auto-Updater & Release Pipeline
- **Distribution Model**:
  - Workflow: `.github/workflows/release.yml` triggers on version tag pushes (`v*`) and manual `workflow_dispatch`.
  - Runners: `windows-latest` (`x86_64-pc-windows-msvc`); the Mac job (`aarch64-apple-darwin`) runs on K2alpha's self-hosted Apple Silicon Mac (labels `[self-hosted, macOS, ARM64]`, folder `~/actions-runner`), because GitHub-hosted `macos-latest` never started for `1.0.14-1`.
  - The self-hosted runner is not a service: start it with `./run.sh` in `~/actions-runner` before any release (tag push or dispatch) and stop it with Ctrl+C after, or the Mac job waits for a runner.
  - `.github/workflows/release-mac.yml` (manual `workflow_dispatch`, input `tag`) adds a Mac build to an existing release: it checks out that tag, uploads the `.dmg`, `.app.tar.gz` and `.app.tar.gz.sig`, and merges `darwin-aarch64` into the release's `latest.json`, keeping `windows-x86_64`. Used for `v1.0.14-1`.
  - Bundler: `tauri-apps/tauri-action@v0` generates per-user NSIS installer (`Buzz.Foundation_<version>_x64-setup.exe`), signature (`.sig`), and updater manifest (`latest.json`).
  - Endpoint: `https://github.com/ranjank2alpha/buzz-v1.0plus-app/releases/latest/download/latest.json`.
  - Frontend Updates Service: `src/features/updates/updates.ts` checks every 60 minutes and on app launch, shows restart action in top navigation bar (`UpdateAction.tsx`) and notification toasts (`UpdateNotice.tsx`), invoking Rust command `update_restart` upon confirmation.
- **Signing & Cryptography**:
  - Tool: Minisign via `pnpm tauri signer`.
  - Public Key (embedded in `src-tauri/tauri.conf.json` and `release.yml`):
    `dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDFBNjZEMTFCNjJFNzk1NkMKUldSc2xlZGlHOUZtR3VUTXhMcXAxeHFRSCtYeklYQjlvaFJOeDhWbkFtYkF6MTVmbm5pOTVIdHMK`
  - GitHub Actions Secrets on `ranjank2alpha/buzz-v1.0plus-app`:
    - `TAURI_SIGNING_PRIVATE_KEY` (configured)
    - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (configured, blank)
- **Compilation Gating**:
  - `src-tauri/build.rs` requires `BUZZ_UPDATER_PUBLIC_KEY` and `BUZZ_UPDATER_ENDPOINT` environment variables to emit `cargo:rustc-cfg=buzz_updater_enabled`.
  - `src-tauri/src/lib.rs` gates `tauri_plugin_updater::Builder::new().build()` on `#[cfg(buzz_updater_enabled)]` and `!tauri::is_dev()`.

## App Identifiers & Migration
- App Identifier: `xyz.block.buzz.desktop`
- Legacy 0.5.x App Identifier: `xyz.block.buzz.app`
- Migration: One-time identity import from legacy store documented in `docs/migrating-to-foundation.md`.
- NSIS Installation: Per-user (`currentUser`, no UAC/admin elevation required).

## Fork features (see docs/designs/fork-ports-1.0.md)
- Relay pin (since `1.0.14-1`): release builds set `BUZZ_BUILD_RELAY_POLICY={"pinned":"k2alpha.communities.buzz.xyz","allowlist":[]}` in `release.yml`; a local build must set the same variable or it is unpinned.
- Platforms: Windows x64 (NSIS) and, since `1.0.14-1`, Apple Silicon macOS (`aarch64-apple-darwin`, app + DMG, ad-hoc signed `signingIdentity: "-"`, not notarized: first launch needs System Settings → Privacy & Security → Open Anyway; the updater serves both from one `latest.json`). No Intel Mac build.
- File versions (`src/features/fork/file-versions`, `src/bundled/files`), `@channel`/`@here` (`src/features/fork/mention-scope.ts`, `here-alert.ts`).
- Channel order by latest activity (`src/features/relay/message-order.ts` `compareByActivity`, used by `src/features/messages/ChannelTimeline.tsx`), since `1.0.11-2`: loaded threads sorted by their newest reply.
- Gmail (`src-tauri/src/k2_gmail.rs`, `src/bundled/gmail`, shared card `src/features/fork/google-account`), since `1.0.11-2`: attach from Gmail, post an email into a channel, send or reply by email; every send confirmed natively. One Google connection with Meet (scopes `meetings.space.created`, `gmail.readonly`, `gmail.send`); the Gmail API is enabled on the `buzz-fork` project, which is Internal to k2alpha.ai.
- Google Drive (`src-tauri/src/relay/k2_drive.rs`, `src/features/fork/drive`), since `1.0.17-2`: a file over its Buzz limit, or refused by the relay as too large, goes to a Buzz uploads folder in the sender's My Drive (resumable upload, up to 2 GiB), shared with the sender's Workspace domain; the message carries a link line, no imeta. Same Google connection, adding `drive.file`; reconnecting no longer revokes the old token (one grant). The Drive API must be enabled on `buzz-fork`.
- Team versions (`src/bundled/team-versions`, `src-tauri/src/k2_versions.rs`, `identity/k2_versions.rs`), since `1.0.19-1`: each desktop app sends a sealed version report (kind 1059, signed by the sender, NIP-44 to the recipient, p-gated by the relay) after an update and once a day to `BUZZ_BUILD_VERSION_REPORT_TO` (set in `release.yml` and `release-mac.yml`); only the recipient's app shows the page.
- Manage channels (`src/bundled/manage-channels`), since `1.0.19-1`: add people to several channels, or make several private or public, each as the existing single-channel operation; **Add to channels…** on a profile.
- K2 Activity (`src/bundled/k2-activity`, `src/features/fork/k2-activity/model.ts`) and All files (`src/bundled/files/AllFilesPage.tsx`, `src/features/fork/k2-activity/files.ts`), since `1.0.19-3`: both read the session's window store (`src/features/fork/activity-window/store.ts`, `snapshotRead`, never admitted to unread evidence); read marks come from `session.unread.k2`. Release builds turn Buzz's Activity off with `BUZZ_BUILD_PLUGINS_OFF=buzz.inbox` (plugin-manager, compile time).
- Waiting on (K2 Activity rows, `src/features/fork/k2-activity/model.ts`) and Video call with Calls (`src/bundled/google-meet`, `src/features/fork/calls`), since `1.0.19-4`: a call is a chat message `Video call · <Meet link>` whose `p` tags name the people rung and the caller; its state is ✅/❌/📴 reactions; the calls store reads `#p` = viewer for 14 days; the ring overlay hears calls through `subscribeLive` with replay.
- Google Meet (`src-tauri/src/k2_google_meet.rs`, `src/bundled/google-meet`), since `1.0.11-1`.
  - GitHub Actions secrets on this repo: `BUZZ_BUILD_GOOGLE_MEET_CLIENT_ID`, `BUZZ_BUILD_GOOGLE_MEET_CLIENT_SECRET` (the Desktop-app OAuth client in the k2alpha Google Cloud project, with the Google Meet API enabled).
  - Desktop catalog: every fork bundled plugin needs its manifest in `crates/plugin-manager/src/lib.rs` (`bundled_manifests_for`, `enabled_by_default`) as well as `src/bundled/index.ts`.
- My Salary (`src/bundled/salary`, `src-tauri/src/k2_people.rs`), since `1.0.23-1`: payroll for the founders in `BUZZ_BUILD_FOUNDERS` (`release.yml`, `release-mac.yml`), slips for employees; every record sealed to one reader on the relay (kind 1059). Before changing a founder or a founder's key: save a backup, release, restore it (design section 13). Never put a real person's pay or details in this public repo.
- Help guide (`docs/buzz-help.md`, the agents' `help` tool): the fork's features are under **K2alpha build** (since `1.0.19-1`); keep it current with each fork feature.
