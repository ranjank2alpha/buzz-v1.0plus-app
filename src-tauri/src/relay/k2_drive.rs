//! Fork (k2alpha, 1.0.17-2): files over Buzz's limits go to the sender's
//! Google Drive (design: docs/designs/fork-ports-1.0.md, section 6).
//!
//! The webview spools the file exactly as for a relay upload
//! (`k2_drive_upload_begin`, then `relay_upload_chunk`), so its bytes never sit
//! in JS memory and the Google token never leaves native code. `k2_drive_upload`
//! then sends the spool to a "Buzz uploads" folder in the person's My Drive
//! with a resumable upload, shares it with their Workspace domain, and returns
//! the descriptor the message's link line is written from.
//!
//! `drive.file` lets Buzz see only files it created, so the folder lookup can
//! never pick up a folder of the person's own.
use super::upload_spool::Spools;
use super::{upload_id, UploadSent, Uploads};
use crate::k2_google_meet::{
    access_token, forget_access_token, require_scope, GoogleError, DRIVE_FILE_SCOPE, OFFLINE,
    RECONNECT,
};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager as _;
use tokio::sync::oneshot;

/// The largest file sent to Drive (decided 14 Dec 2026).
pub(crate) const MAX_DRIVE_BYTES: usize = 2 * 1024 * 1024 * 1024;
/// Resumable pieces must be multiples of 256 KiB, except the last.
const PIECE: usize = 4 * 1024 * 1024;
const PIECE_TIMEOUT: Duration = Duration::from_secs(300);
const CALL_TIMEOUT: Duration = Duration::from_secs(60);
/// Tries for one request or piece before giving up; waits 1, 2, 4 s between.
const TRIES: u32 = 4;
const API: &str = "https://www.googleapis.com/drive/v3";
const UPLOAD_URL: &str = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER_NAME: &str = "Buzz uploads";
const FOLDER_MIME: &str = "application/vnd.google-apps.folder";
const SCOPE_MESSAGE: &str = "Google Drive is not allowed on this Google connection. Reconnect Google in Settings → Google account.";
const TOO_LARGE: &str =
    "This file is over 2 GiB, the largest file Buzz sends through Google Drive.";
const CANCELLED: &str = "Upload cancelled";
const REFUSED: &str = "Google Drive could not take the file. Try again.";

type Result<T> = std::result::Result<T, GoogleError>;

// ── Folder cache ─────────────────────────────────────────────────────────

/// The folder id with the generation it was found in. `forget_folder` moves
/// the generation on, so a lookup that finishes after a disconnect or a new
/// connection is not kept.
static FOLDER: Mutex<Option<(u64, String)>> = Mutex::new(None);
static GENERATION: AtomicU64 = AtomicU64::new(0);
/// Folder lookup and creation, so two first uploads make one folder.
static FOLDER_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// One Drive transfer at a time; others wait their turn.
static TRANSFER: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

/// Forget the folder: the connection changed or ended.
pub(crate) fn forget_folder() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut folder) = FOLDER.lock() {
        *folder = None;
    }
}

fn cached_folder() -> Option<String> {
    let generation = GENERATION.load(Ordering::SeqCst);
    FOLDER
        .lock()
        .ok()?
        .as_ref()
        .filter(|(at, _)| *at == generation)
        .map(|(_, id)| id.clone())
}

fn keep_folder(generation: u64, id: &str) {
    if let Ok(mut folder) = FOLDER.lock() {
        if GENERATION.load(Ordering::SeqCst) == generation {
            *folder = Some((generation, id.to_owned()));
        }
    }
}

// ── Google's replies ─────────────────────────────────────────────────────

#[derive(Deserialize, Default)]
#[serde(default)]
struct FileId {
    id: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Trashed {
    trashed: bool,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct FileList {
    files: Vec<FileId>,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct AboutUser {
    email_address: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct About {
    user: AboutUser,
}

/// Drive's error body: `{"error": {"errors": [{"reason": …}], "status": …}}`.
fn error_reason(body: &str) -> String {
    let value: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
    let error = &value["error"];
    error["errors"][0]["reason"]
        .as_str()
        .or_else(|| error["details"][0]["reason"].as_str())
        .or_else(|| error["status"].as_str())
        .unwrap_or_default()
        .to_owned()
}

const RATE_LIMITS: [&str; 4] = [
    "userRateLimitExceeded",
    "rateLimitExceeded",
    "sharingRateLimitExceeded",
    "RESOURCE_EXHAUSTED",
];

/// Worth another try after a wait: Google busy or briefly failing.
fn retryable(status: u16, reason: &str) -> bool {
    status >= 500 || status == 429 || (status == 403 && RATE_LIMITS.contains(&reason))
}

/// What a refused Drive request tells the person.
fn failure(status: u16, reason: &str) -> GoogleError {
    match (status, reason) {
        (401, _) => RECONNECT.into(),
        (
            403,
            "insufficientPermissions"
            | "ACCESS_TOKEN_SCOPE_INSUFFICIENT"
            | "insufficientScopes"
            | "PERMISSION_DENIED",
        ) => GoogleError::scope(SCOPE_MESSAGE),
        (403, "storageQuotaExceeded" | "quotaExceeded") => "Your Google Drive is full.".into(),
        (403, "accessNotConfigured" | "SERVICE_DISABLED") => {
            "Google Drive is not turned on for this app. Ask whoever runs its Google Cloud project to enable the Drive API.".into()
        }
        _ if retryable(status, reason) => "Google Drive is busy. Try again in a minute.".into(),
        _ => REFUSED.into(),
    }
}

/// The last byte Google holds, from a `308`'s `Range: bytes=0-N`; none
/// means it holds nothing yet.
fn received(range: Option<&str>) -> Option<u64> {
    let end = range?.strip_prefix("bytes=0-")?;
    end.parse::<u64>().ok().map(|last| last + 1)
}

/// The Workspace domain of an address. Consumer Google accounts have no
/// domain to share with.
fn workspace_domain(address: &str) -> Option<String> {
    let (_, domain) = address.rsplit_once('@')?;
    let domain = domain.trim().to_ascii_lowercase();
    let valid = !domain.is_empty()
        && domain.contains('.')
        && domain
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
    (valid && !matches!(domain.as_str(), "gmail.com" | "googlemail.com")).then_some(domain)
}

/// A Drive file id as Drive issues them; the link is built from it, never
/// taken from Google's reply.
fn file_link(id: &str) -> Option<String> {
    ((10..=200).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
    .then(|| format!("https://drive.google.com/file/d/{id}/view"))
}

/// A Drive query string literal.
fn literal(value: &str) -> String {
    format!("'{}'", value.replace('\\', "\\\\").replace('\'', "\\'"))
}

// ── Network ──────────────────────────────────────────────────────────────

fn http() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| OFFLINE.into())
}

/// One Drive call: a fresh token each try, one retry after a `401`, waits
/// and retries while Google is busy or unreachable. Returns any other
/// answer for the caller to read.
async fn call(
    make: impl Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
) -> Result<(u16, reqwest::header::HeaderMap, String)> {
    let client = http()?;
    let mut refreshed = false;
    let mut tries = 0;
    loop {
        tries += 1;
        let token = access_token().await?;
        let sent = make(&client, token.as_str())
            .timeout(CALL_TIMEOUT)
            .send()
            .await;
        let (status, headers, body) = match sent {
            Ok(response) => {
                let status = response.status().as_u16();
                let headers = response.headers().clone();
                match response.text().await {
                    Ok(body) => (status, headers, body),
                    Err(_) if tries < TRIES => {
                        wait(tries).await;
                        continue;
                    }
                    Err(_) => return Err(OFFLINE.into()),
                }
            }
            Err(_) if tries < TRIES => {
                wait(tries).await;
                continue;
            }
            Err(_) => return Err(OFFLINE.into()),
        };
        if status == 401 && !refreshed {
            refreshed = true;
            forget_access_token();
            continue;
        }
        if retryable(status, &error_reason(&body)) && tries < TRIES {
            wait(tries).await;
            continue;
        }
        return Ok((status, headers, body));
    }
}

async fn wait(tries: u32) {
    tokio::time::sleep(Duration::from_secs(1 << (tries - 1).min(2))).await;
}

/// A successful call's JSON, else the typed failure.
async fn json<T: for<'de> Deserialize<'de>>(
    make: impl Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
) -> Result<T> {
    let (status, _, body) = call(make).await?;
    if !(200..300).contains(&status) {
        return Err(failure(status, &error_reason(&body)));
    }
    serde_json::from_str(&body).map_err(|_| "Google Drive sent an unexpected reply.".into())
}

fn json_body(
    builder: reqwest::RequestBuilder,
    value: &serde_json::Value,
) -> reqwest::RequestBuilder {
    builder
        .header("content-type", "application/json; charset=UTF-8")
        .body(value.to_string())
}

// ── Steps ────────────────────────────────────────────────────────────────

/// The "Buzz uploads" folder's id: the cached one while it is still there and
/// not trashed, else found or created.
async fn folder() -> Result<String> {
    if let Some(id) = cached_folder() {
        let (status, _, body) = call(|client, token| {
            client
                .get(format!("{API}/files/{id}"))
                .query(&[("fields", "trashed")])
                .bearer_auth(token)
        })
        .await?;
        let usable = status == 200
            && !serde_json::from_str::<Trashed>(&body)
                .unwrap_or_default()
                .trashed;
        if usable {
            return Ok(id);
        }
        if !matches!(status, 200 | 404) {
            return Err(failure(status, &error_reason(&body)));
        }
        forget_folder();
    }
    let _creating = FOLDER_LOCK.lock().await;
    if let Some(id) = cached_folder() {
        return Ok(id);
    }
    let generation = GENERATION.load(Ordering::SeqCst);
    let query = format!(
        "mimeType={} and name={} and 'root' in parents and trashed=false",
        literal(FOLDER_MIME),
        literal(FOLDER_NAME)
    );
    let found: FileList = json(|client, token| {
        client
            .get(format!("{API}/files"))
            .query(&[
                ("q", query.as_str()),
                ("fields", "files(id)"),
                ("pageSize", "1"),
            ])
            .bearer_auth(token)
    })
    .await?;
    let id = match found.files.into_iter().next() {
        Some(folder) => folder.id,
        None => {
            let metadata = serde_json::json!({ "name": FOLDER_NAME, "mimeType": FOLDER_MIME, "parents": ["root"] });
            let made: FileId = json(|client, token| {
                json_body(
                    client
                        .post(format!("{API}/files"))
                        .query(&[("fields", "id")])
                        .bearer_auth(token),
                    &metadata,
                )
            })
            .await?;
            made.id
        }
    };
    if id.is_empty() {
        return Err("Google Drive sent an unexpected reply.".into());
    }
    keep_folder(generation, &id);
    Ok(id)
}

/// Opens a resumable upload and returns its session address.
async fn session(name: &str, mime: &str, size: usize, parent: &str) -> Result<String> {
    let metadata = serde_json::json!({ "name": name, "mimeType": mime, "parents": [parent] });
    let (status, headers, body) = call(|client, token| {
        json_body(
            client
                .post(UPLOAD_URL)
                .query(&[("uploadType", "resumable"), ("fields", "id")])
                .header("x-upload-content-type", mime)
                .header("x-upload-content-length", size.to_string())
                .bearer_auth(token),
            &metadata,
        )
    })
    .await?;
    if status != 200 {
        return Err(failure(status, &error_reason(&body)));
    }
    headers
        .get("location")
        .and_then(|value| value.to_str().ok())
        .filter(|location| location.starts_with(&format!("{UPLOAD_URL}?")))
        .map(str::to_owned)
        .ok_or_else(|| "Google Drive sent an unexpected reply.".into())
}

fn read_piece(path: std::path::PathBuf, offset: u64, length: usize) -> std::io::Result<Vec<u8>> {
    use std::io::{Read as _, Seek as _, SeekFrom};
    let mut file = std::fs::File::open(path)?;
    file.seek(SeekFrom::Start(offset))?;
    let mut piece = vec![0; length];
    file.read_exact(&mut piece)?;
    Ok(piece)
}

/// What one piece (or a status query) came back with.
enum Piece {
    /// Google holds this many bytes; send from there.
    Holds(u64),
    Done(String),
}

fn piece_answer(
    status: u16,
    headers: &reqwest::header::HeaderMap,
    body: &str,
) -> Option<Result<Piece>> {
    match status {
        200 | 201 => Some(
            serde_json::from_str::<FileId>(body)
                .ok()
                .filter(|file| !file.id.is_empty())
                .map(|file| Piece::Done(file.id))
                .ok_or_else(|| "Google Drive sent an unexpected reply.".into()),
        ),
        308 => Some(Ok(Piece::Holds(
            received(headers.get("range").and_then(|value| value.to_str().ok())).unwrap_or(0),
        ))),
        404 | 410 => Some(Err(
            "The Google Drive upload expired. Retry this file.".into()
        )),
        _ => None,
    }
}

/// Sends the spool in pieces, resuming from what Google holds after a
/// failure, and stops at a cancel. Returns the new file's id.
async fn send(
    location: &str,
    path: &std::path::Path,
    total: u64,
    progress: &(dyn Fn(u64) + Sync),
    cancelled: &mut oneshot::Receiver<()>,
) -> Result<String> {
    let client = http()?;
    let mut offset = 0u64;
    let mut failures = 0;
    let mut refreshed = false;
    loop {
        let query = failures > 0;
        let length = if query {
            0
        } else {
            (total - offset).min(PIECE as u64) as usize
        };
        let body = if query {
            Vec::new()
        } else {
            let path = path.to_owned();
            tokio::task::spawn_blocking(move || read_piece(path, offset, length))
                .await
                .map_err(|_| GoogleError::from("Could not read the file for Google Drive."))?
                .map_err(|_| GoogleError::from("Could not read the file for Google Drive."))?
        };
        let range = if query {
            format!("bytes */{total}")
        } else {
            format!("bytes {offset}-{}/{total}", offset + length as u64 - 1)
        };
        let token = access_token().await?;
        let request = client
            .put(location)
            .bearer_auth(token.as_str())
            .header("content-range", range)
            .header("content-length", length.to_string())
            .timeout(PIECE_TIMEOUT)
            .body(body)
            .send();
        let answer = tokio::select! {
            sent = request => match sent {
                Ok(response) => {
                    let status = response.status().as_u16();
                    let headers = response.headers().clone();
                    response.text().await.ok().map(|body| (status, headers, body))
                }
                Err(_) => None,
            },
            _ = &mut *cancelled => return Err(CANCELLED.into()),
        };
        match answer {
            Some((status, headers, body)) => match piece_answer(status, &headers, &body) {
                Some(Ok(Piece::Done(id))) => return Ok(id),
                Some(Ok(Piece::Holds(held))) => {
                    if held > total {
                        return Err("Google Drive sent an unexpected reply.".into());
                    }
                    offset = held;
                    failures = 0;
                    progress(offset);
                }
                Some(Err(error)) => return Err(error),
                None if status == 401 && !refreshed => {
                    refreshed = true;
                    forget_access_token();
                    failures = 1;
                }
                None if retryable(status, &error_reason(&body)) && failures < TRIES => {
                    failures += 1;
                    wait(failures).await;
                }
                None => return Err(failure(status, &error_reason(&body))),
            },
            None if failures < TRIES => {
                failures += 1;
                wait(failures).await;
            }
            None => return Err(OFFLINE.into()),
        }
    }
}

/// Ends an unfinished upload session. Best effort: nothing is in Drive until
/// the last piece arrives.
async fn abandon(location: &str) {
    if let Ok(client) = http() {
        let _ = client.delete(location).timeout(CALL_TIMEOUT).send().await;
    }
}

/// Deletes a file Buzz made. Best effort.
async fn delete(id: &str) {
    let _ = call(|client, token| {
        client
            .delete(format!("{API}/files/{id}"))
            .bearer_auth(token)
    })
    .await;
}

/// Lets anyone at the account's Workspace domain who has the link view it.
async fn share(id: &str) -> Result<()> {
    let about: About = json(|client, token| {
        client
            .get(format!("{API}/about"))
            .query(&[("fields", "user(emailAddress)")])
            .bearer_auth(token)
    })
    .await?;
    let domain = workspace_domain(&about.user.email_address)
        .ok_or("Google Drive upload needs a Google Workspace account.")?;
    let permission = serde_json::json!({
        "role": "reader",
        "type": "domain",
        "domain": domain,
        "allowFileDiscovery": false,
    });
    let (status, _, body) = call(|client, token| {
        json_body(
            client
                .post(format!("{API}/files/{id}/permissions"))
                .query(&[("fields", "id")])
                .bearer_auth(token),
            &permission,
        )
    })
    .await?;
    if (200..300).contains(&status) {
        return Ok(());
    }
    let error = failure(status, &error_reason(&body));
    // A refusal Drive gives no known reason for is the Workspace's sharing rules.
    Err(if status == 403 && error == GoogleError::from(REFUSED) {
        "Your Google Workspace does not allow sharing this file with your domain.".into()
    } else {
        error
    })
}

// ── Commands ─────────────────────────────────────────────────────────────

/// What the webview writes the message's link line from.
#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct DriveFile {
    name: String,
    url: String,
    #[serde(rename = "type")]
    mime: String,
    size: usize,
    sha256: String,
    drive: bool,
}

/// Reserves a spool for a file going to Drive, after checking the
/// connection allows Drive. Chunks then go through `relay_upload_chunk`.
#[tauri::command]
pub(crate) async fn k2_drive_upload_begin<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    id: String,
    size: usize,
) -> Result<()> {
    require_scope(DRIVE_FILE_SCOPE, SCOPE_MESSAGE)?;
    if size == 0 || size > MAX_DRIVE_BYTES {
        return Err(TOO_LARGE.into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Spools>()
            .reserve(&app.state::<Uploads>(), &id, size)
    })
    .await
    .map_err(|_| GoogleError::from("Upload receiving could not complete"))?
    .map_err(GoogleError::from)
}

fn header_text(request: &tauri::ipc::Request<'_>, name: &str) -> Option<String> {
    let value = request.headers().get(name)?.to_str().ok()?;
    percent_encoding::percent_decode_str(value)
        .decode_utf8()
        .ok()
        .map(|text| text.into_owned())
}

/// A file name Drive will show: control characters removed, at most 255
/// bytes, never empty.
fn drive_name(name: &str) -> String {
    let mut clean: String = name.chars().filter(|c| !c.is_control()).collect();
    while clean.len() > 255 {
        clean.pop();
    }
    let clean = clean.trim().to_owned();
    if clean.is_empty() {
        "Attachment".into()
    } else {
        clean
    }
}

fn mime_type(value: Option<&str>) -> String {
    value
        .map(str::to_ascii_lowercase)
        .filter(|mime| {
            let mut parts = mime.splitn(2, '/');
            let ok = |part: Option<&str>| {
                part.is_some_and(|part| {
                    !part.is_empty()
                        && part.len() <= 100
                        && part
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"+.-".contains(&b))
                })
            };
            ok(parts.next()) && ok(parts.next())
        })
        .unwrap_or_else(|| "application/octet-stream".into())
}

/// Sends a received spool to the person's Drive and shares it with their
/// domain. Headers: `x-buzz-upload-id`, `x-buzz-file-name` (percent-encoded),
/// `x-buzz-content-type`, `x-buzz-upload-progress`.
#[tauri::command]
pub(crate) async fn k2_drive_upload<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    uploads: tauri::State<'_, Uploads>,
    spools: tauri::State<'_, Spools>,
    request: tauri::ipc::Request<'_>,
) -> Result<DriveFile> {
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok());
    let id = upload_id(header("x-buzz-upload-id"))
        .map_err(GoogleError::from)?
        .to_owned();
    let result = async {
        let progress = header("x-buzz-upload-progress")
            .map(|value| {
                value
                    .parse::<tauri::ipc::JavaScriptChannelId>()
                    .map(|channel| channel.channel_on(webview))
                    .map_err(|_| GoogleError::from("Invalid upload progress channel"))
            })
            .transpose()?;
        let name = drive_name(&header_text(&request, "x-buzz-file-name").unwrap_or_default());
        let mime = mime_type(header("x-buzz-content-type"));
        let (spool, mut cancelled) = spools.take(&id).map_err(GoogleError::from)?;
        let _turn = tokio::select! {
            permit = TRANSFER.acquire() => permit.map_err(|_| GoogleError::from(CANCELLED))?,
            _ = &mut cancelled => return Err(CANCELLED.into()),
        };
        let parent = folder().await?;
        let location = session(&name, &mime, spool.size, &parent).await?;
        let total = spool.size as u64;
        let report = |sent: u64| {
            if let Some(channel) = &progress {
                let _ = channel.send(UploadSent { sent, total });
            }
        };
        let file = match send(&location, &spool.source(), total, &report, &mut cancelled).await {
            Ok(file) => file,
            Err(error) => {
                abandon(&location).await;
                return Err(error);
            }
        };
        let Some(url) = file_link(&file) else {
            delete(&file).await;
            return Err("Google Drive sent an unexpected reply.".into());
        };
        let shared = tokio::select! {
            shared = share(&file) => shared,
            _ = &mut cancelled => Err(CANCELLED.into()),
        };
        // A cancel that arrived while sharing finished leaves nothing behind.
        let cancelled_now = cancelled.try_recv() != Err(oneshot::error::TryRecvError::Empty);
        if let Err(error) = shared.and_then(|()| {
            if cancelled_now {
                Err(CANCELLED.into())
            } else {
                Ok(())
            }
        }) {
            delete(&file).await;
            return Err(error);
        }
        Ok(DriveFile {
            name,
            url,
            mime,
            size: spool.size,
            sha256: spool.hash.clone(),
            drive: true,
        })
    }
    .await;
    spools.discard(&id);
    uploads.finish(&id);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domain_is_the_workspace_part_of_the_address() {
        assert_eq!(
            workspace_domain("ranjan@K2alpha.ai").as_deref(),
            Some("k2alpha.ai")
        );
        assert_eq!(workspace_domain("someone@gmail.com"), None);
        assert_eq!(workspace_domain("someone@googlemail.com"), None);
        assert_eq!(workspace_domain("no-at-sign"), None);
        assert_eq!(workspace_domain("a@bad domain.com"), None);
    }

    #[test]
    fn a_308_range_names_what_google_holds() {
        assert_eq!(received(Some("bytes=0-4194303")), Some(4_194_304));
        assert_eq!(received(None), None);
        assert_eq!(received(Some("bytes=5-9")), None);
    }

    #[test]
    fn refusals_are_typed_by_reason() {
        assert_eq!(failure(401, "").code(), "reconnect");
        assert_eq!(failure(403, "insufficientPermissions").code(), "scope");
        assert_eq!(
            failure(403, "storageQuotaExceeded"),
            GoogleError::from("Your Google Drive is full.")
        );
        assert!(retryable(403, "userRateLimitExceeded"));
        assert!(retryable(503, ""));
        assert!(!retryable(403, "storageQuotaExceeded"));
        assert_eq!(
            error_reason(r#"{"error":{"errors":[{"reason":"storageQuotaExceeded"}]}}"#),
            "storageQuotaExceeded"
        );
    }

    #[test]
    fn links_are_built_from_a_plain_file_id() {
        assert_eq!(
            file_link("1AbC_d-EfGhIj").as_deref(),
            Some("https://drive.google.com/file/d/1AbC_d-EfGhIj/view")
        );
        assert_eq!(file_link("short"), None);
        assert_eq!(file_link("1AbC/../EfGhIj"), None);
    }

    #[test]
    fn pieces_fit_the_resumable_rules() {
        assert_eq!(PIECE % (256 * 1024), 0);
        assert!(MAX_DRIVE_BYTES <= usize::MAX);
    }

    #[test]
    fn names_and_types_are_cleaned() {
        assert_eq!(drive_name("a\u{0}b\nc.zip"), "abc.zip");
        assert_eq!(drive_name("  "), "Attachment");
        assert_eq!(drive_name(&"é".repeat(200)).len(), 254);
        assert_eq!(mime_type(Some("application/zip")), "application/zip");
        assert_eq!(mime_type(Some("text/html; x")), "application/octet-stream");
        assert_eq!(mime_type(None), "application/octet-stream");
    }

    #[test]
    fn query_literals_escape_quotes() {
        assert_eq!(literal("Buzz's"), "'Buzz\\'s'");
    }

    #[test]
    fn forgetting_the_folder_drops_a_late_lookup() {
        let generation = GENERATION.load(Ordering::SeqCst);
        forget_folder();
        keep_folder(generation, "stale-folder-id");
        assert_eq!(cached_folder(), None);
    }
}
