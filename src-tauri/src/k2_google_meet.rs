//! Fork (k2alpha): start a Google Meet from a conversation.
//!
//! Huddle audio travels over the relay's TCP connection, which stutters on a
//! lossy line. A Google Meet runs on Google's own call network instead. Each
//! person connects their own Google account once; "Start a Google Meet"
//! then creates an instant meeting through the Meet API, and the plugin
//! (`src/bundled/google-meet`) posts its join link as an ordinary message.
//!
//! Sign-in uses the app's loopback OAuth host (`oauth_callback`: state,
//! single-use callback, browser focus return) with PKCE. The refresh token is
//! kept in the OS credential store under this app's own item and never
//! leaves native code; the webview sees only "connected or not" and the
//! meeting link.
//!
//! Fork (k2alpha, 1.0.11-2): the same connection also carries Gmail
//! (`k2_gmail.rs`). Sign-in asks for the Meet and Gmail scopes together; the
//! stored credential records which scopes Google granted, so a connection
//! made before Gmail (a bare refresh token) still works for Meet.
//!
//! Fork (k2alpha, 1.0.17-2): and Google Drive (`relay/k2_drive.rs`), for files
//! over Buzz's limits, with `drive.file`: Buzz sees only the files it uploads.
//!
//! The OAuth client comes from `BUZZ_BUILD_GOOGLE_MEET_CLIENT_ID` (and, for
//! Google's Desktop-app client type, `_SECRET`) at build time. A build without
//! them still compiles; the commands answer "not configured for this build".
use crate::oauth_callback::{OAuthCallbackHost, OAuthRequest};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{sync::Mutex, time::Duration};
use tauri_plugin_opener::OpenerExt;
use zeroize::Zeroizing;

const AUTHORIZE_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const MEET_SPACES_URL: &str = "https://meet.googleapis.com/v2/spaces";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
/// Principal-scoped: a token can see and manage only the meetings it created.
pub(crate) const MEET_SCOPE: &str = "https://www.googleapis.com/auth/meetings.space.created";
pub(crate) const GMAIL_READ_SCOPE: &str = "https://www.googleapis.com/auth/gmail.readonly";
pub(crate) const GMAIL_SEND_SCOPE: &str = "https://www.googleapis.com/auth/gmail.send";
pub(crate) const DRIVE_FILE_SCOPE: &str = "https://www.googleapis.com/auth/drive.file";
/// Everything one sign-in asks for.
const SCOPES: [&str; 4] = [
    MEET_SCOPE,
    GMAIL_READ_SCOPE,
    GMAIL_SEND_SCOPE,
    DRIVE_FILE_SCOPE,
];
const CALLBACK_OWNER: &str = "k2.google-meet";
pub(crate) const NOT_CONFIGURED: &str = "Google is not set up for this build of Buzz.";
const CANCELED: &str = "Google sign-in was canceled.";
pub(crate) const RECONNECT: &str =
    "Your Google account connection has expired. Connect it again in Settings → Google account.";
pub(crate) const OFFLINE: &str = "Could not reach Google. Try again.";

#[cfg_attr(test, allow(dead_code))]
const SERVICE: &str = if cfg!(debug_assertions) {
    "xyz.block.buzz.desktop.k2-google-meet.debug"
} else {
    "xyz.block.buzz.desktop.k2-google-meet"
};
#[cfg_attr(test, allow(dead_code))]
const ACCOUNT: &str = "refresh-token";

fn client_id() -> Option<&'static str> {
    option_env!("BUZZ_DESKTOP_BUILD_GOOGLE_MEET_CLIENT_ID").filter(|value| !value.is_empty())
}

/// Whether this build carries an OAuth client.
pub(crate) fn configured() -> bool {
    client_id().is_some()
}

/// Google's Desktop-app clients issue a secret that cannot stay secret in an
/// installed app (RFC 8252 §8.5); PKCE is what protects the exchange. Sent
/// when configured because Google's token endpoint expects it for that type.
fn client_secret() -> Option<&'static str> {
    option_env!("BUZZ_DESKTOP_BUILD_GOOGLE_MEET_CLIENT_SECRET").filter(|value| !value.is_empty())
}

/// The OAuth attempt in progress, so Cancel can end it.
#[derive(Default)]
pub(crate) struct GoogleMeetLogin(Mutex<Option<String>>);

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    /// Space-separated scopes this token carries; Google may grant fewer
    /// than were asked for.
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
}

/// The saved connection: the refresh token and the scopes Google granted.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
struct StoredConnection {
    refresh_token: String,
    scopes: Vec<String>,
}

impl StoredConnection {
    /// JSON since 1.0.11-2; a bare refresh token before that, made for Meet only.
    fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        if text.is_empty() {
            return None;
        }
        if let Ok(stored) = serde_json::from_str::<StoredConnection>(text) {
            return (!stored.refresh_token.is_empty()).then_some(stored);
        }
        (!text.starts_with('{')).then(|| StoredConnection {
            refresh_token: text.to_owned(),
            scopes: vec![MEET_SCOPE.to_owned()],
        })
    }
    fn has(&self, scope: &str) -> bool {
        self.scopes.iter().any(|granted| granted == scope)
    }
}

fn scopes_of(scope: &str) -> Vec<String> {
    scope.split_whitespace().map(str::to_owned).collect()
}

/// The access token in use, until a minute before it expires.
static ACCESS: Mutex<Option<(Zeroizing<String>, std::time::Instant)>> = Mutex::new(None);

fn forget_access() {
    if let Ok(mut access) = ACCESS.lock() {
        *access = None;
    }
}

/// Drops the access token in memory, so the next `access_token` refreshes
/// it. For a request Google answered 401 although the token had not expired.
pub(crate) fn forget_access_token() {
    forget_access();
}

// ── Typed errors (Gmail, Drive) ──────────────────────────────────────────

/// What the webview needs to tell apart: connect again, allow the scope,
/// offline, or anything else (shown as it is).
#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct GoogleError {
    code: &'static str,
    message: String,
}

impl GoogleError {
    pub(crate) fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
    pub(crate) fn scope(message: &str) -> Self {
        Self::new("scope", message)
    }
    #[cfg(test)]
    pub(crate) fn code(&self) -> &'static str {
        self.code
    }
}

impl From<String> for GoogleError {
    fn from(message: String) -> Self {
        let code = if message == RECONNECT || message == NOT_CONNECTED {
            "reconnect"
        } else if message == OFFLINE {
            "offline"
        } else {
            "error"
        };
        Self::new(code, message)
    }
}
impl From<&str> for GoogleError {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

pub(crate) const NOT_CONNECTED: &str = "Connect your Google account first.";

/// Google is set up for this build, connected, and `scope` granted; else the
/// typed reason, with `scope_message` when only the scope is missing.
pub(crate) fn require_scope(scope: &str, scope_message: &str) -> Result<(), GoogleError> {
    if !configured() {
        return Err(NOT_CONFIGURED.into());
    }
    match granted_scopes()? {
        None => Err(NOT_CONNECTED.into()),
        Some(scopes) if scopes.iter().any(|granted| granted == scope) => Ok(()),
        Some(_) => Err(GoogleError::scope(scope_message)),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpaceResponse {
    #[serde(default)]
    meeting_uri: Option<String>,
    #[serde(default)]
    meeting_code: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GoogleMeeting {
    meeting_uri: String,
    meeting_code: Option<String>,
}

// ── Credential store ─────────────────────────────────────────────────────

#[cfg(not(test))]
fn read_raw() -> Result<Option<Zeroizing<String>>, String> {
    match buzz_credential_store::read(SERVICE, ACCOUNT) {
        Ok(bytes) => {
            let text = std::str::from_utf8(&bytes)
                .map_err(|_| "The saved Google connection is damaged".to_string())?;
            Ok(Some(Zeroizing::new(text.to_owned())))
        }
        Err(buzz_credential_store::Error::Absent) => Ok(None),
        Err(_) => Err("Could not read the saved Google connection".into()),
    }
}
#[cfg(not(test))]
fn save_raw(text: &str) -> Result<(), String> {
    buzz_credential_store::replace(SERVICE, ACCOUNT, text.as_bytes())
        .map_err(|_| "Could not save the Google connection".into())
}
#[cfg(not(test))]
fn delete_token() -> Result<(), String> {
    match buzz_credential_store::delete(SERVICE, ACCOUNT) {
        Ok(()) | Err(buzz_credential_store::Error::Absent) => Ok(()),
        Err(_) => Err("Could not remove the Google connection".into()),
    }
}
#[cfg(test)]
thread_local! {
    static TEST_TOKEN: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}
#[cfg(test)]
fn read_raw() -> Result<Option<Zeroizing<String>>, String> {
    Ok(TEST_TOKEN.with(|t| t.borrow().clone().map(Zeroizing::new)))
}
#[cfg(test)]
fn save_raw(text: &str) -> Result<(), String> {
    TEST_TOKEN.with(|t| *t.borrow_mut() = Some(text.to_owned()));
    Ok(())
}

/// The saved connection, legacy (Meet-only) tokens included.
fn read_stored() -> Result<Option<StoredConnection>, String> {
    Ok(read_raw()?.and_then(|text| StoredConnection::parse(&text)))
}
fn save_stored(stored: &StoredConnection) -> Result<(), String> {
    let text = Zeroizing::new(
        serde_json::to_string(stored).map_err(|_| "Could not save the Google connection")?,
    );
    save_raw(&text)
}
/// The scopes this computer's connection carries, if any.
pub(crate) fn granted_scopes() -> Result<Option<Vec<String>>, String> {
    Ok(read_stored()?.map(|stored| stored.scopes))
}
#[cfg(test)]
fn delete_token() -> Result<(), String> {
    TEST_TOKEN.with(|t| *t.borrow_mut() = None);
    Ok(())
}

// ── Pure helpers ─────────────────────────────────────────────────────────

fn pkce_pair() -> Result<(Zeroizing<String>, String), String> {
    let mut random = Zeroizing::new([0u8; 32]);
    getrandom::fill(random.as_mut()).map_err(|_| "Could not start Google sign-in")?;
    let verifier = Zeroizing::new(URL_SAFE_NO_PAD.encode(random.as_ref()));
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    Ok((verifier, challenge))
}

fn authorization_url(client_id: &str, challenge: &str) -> String {
    let mut url = url::Url::parse(AUTHORIZE_URL).expect("valid Google authorization URL");
    url.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("response_type", "code")
        .append_pair("scope", &SCOPES.join(" "))
        .append_pair("include_granted_scopes", "true")
        // A refresh token is issued only with offline access, and on a repeat
        // consent only when consent is asked for again.
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent")
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256");
    url.into()
}

/// The authorization code from a callback, or why there is none.
fn callback_code(parameters: &[(String, String)]) -> Result<String, String> {
    let value = |name: &str| {
        parameters
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.clone())
    };
    if let Some(error) = value("error") {
        return Err(if error == "access_denied" {
            CANCELED.into()
        } else {
            format!("Google sign-in failed ({error}).")
        });
    }
    value("code")
        .filter(|code| !code.is_empty())
        .ok_or_else(|| "Google did not return a sign-in code.".into())
}

fn token_form(pairs: &[(&str, &str)]) -> String {
    let mut form = url::form_urlencoded::Serializer::new(String::new());
    for (name, value) in pairs {
        form.append_pair(name, value);
    }
    form.finish()
}

fn parse_meeting(body: &str) -> Result<GoogleMeeting, String> {
    let space: SpaceResponse =
        serde_json::from_str(body).map_err(|_| "Google Meet sent an unexpected reply.")?;
    let meeting_uri = space
        .meeting_uri
        .filter(|uri| uri.starts_with("https://meet.google.com/"))
        .ok_or("Google Meet did not return a join link.")?;
    Ok(GoogleMeeting {
        meeting_uri,
        meeting_code: space.meeting_code,
    })
}

// ── Network ──────────────────────────────────────────────────────────────

fn http() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| OFFLINE.into())
}

/// Posts a token request. A refused refresh (`invalid_grant`) means the
/// connection was revoked or expired; any other failure is transient and
/// must not disconnect the account.
async fn token_request(form: String) -> Result<TokenResponse, String> {
    let response = http()?
        .post(TOKEN_URL)
        .header("content-type", "application/x-www-form-urlencoded")
        .body(form)
        .send()
        .await
        .map_err(|_| OFFLINE)?;
    let status = response.status();
    let body = response.text().await.map_err(|_| OFFLINE)?;
    if !status.is_success() {
        return Err(if body.contains("invalid_grant") {
            "invalid_grant".into()
        } else {
            "Google refused the request. Try again.".into()
        });
    }
    serde_json::from_str(&body).map_err(|_| "Google sent an unexpected reply.".into())
}

/// A current access token: the one in memory until a minute before it
/// expires, else a refreshed one. Each refresh also records the scopes
/// Google says the connection carries now.
pub(crate) async fn access_token() -> Result<Zeroizing<String>, String> {
    if let Ok(access) = ACCESS.lock() {
        if let Some((token, until)) = access.as_ref() {
            if std::time::Instant::now() < *until {
                return Ok(token.clone());
            }
        }
    }
    let client_id = client_id().ok_or(NOT_CONFIGURED)?;
    let mut stored = read_stored()?.ok_or(NOT_CONNECTED)?;
    let refresh = Zeroizing::new(stored.refresh_token.clone());
    let mut pairs = vec![
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh.as_str()),
        ("client_id", client_id),
    ];
    if let Some(secret) = client_secret() {
        pairs.push(("client_secret", secret));
    }
    match token_request(token_form(&pairs)).await {
        Ok(token) => {
            if let Some(scope) = token.scope.as_deref() {
                let scopes = scopes_of(scope);
                if !scopes.is_empty() && scopes != stored.scopes {
                    stored.scopes = scopes;
                    save_stored(&stored)?;
                }
            }
            let token_value = Zeroizing::new(token.access_token);
            let lifetime = token.expires_in.unwrap_or(3600).saturating_sub(60);
            if let Ok(mut access) = ACCESS.lock() {
                *access = Some((
                    token_value.clone(),
                    std::time::Instant::now() + Duration::from_secs(lifetime),
                ));
            }
            Ok(token_value)
        }
        Err(error) if error == "invalid_grant" => {
            forget_access();
            let _ = delete_token();
            Err(RECONNECT.into())
        }
        Err(error) => Err(error),
    }
}

/// Asks Google to end a refresh token's access. Best effort: the local copy
/// is removed whatever Google answers.
async fn revoke(refresh_token: &str) {
    if let Ok(client) = http() {
        let _ = client
            .post(REVOKE_URL)
            .header("content-type", "application/x-www-form-urlencoded")
            .body(token_form(&[("token", refresh_token)]))
            .send()
            .await;
    }
}

// ── Commands ─────────────────────────────────────────────────────────────

/// Whether this computer holds a Google connection. Reads the credential
/// store only; whether Google still honours it shows on the next meeting.
#[tauri::command]
pub(crate) fn google_meet_status() -> Result<bool, String> {
    if client_id().is_none() {
        return Err(NOT_CONFIGURED.into());
    }
    Ok(read_stored()?.is_some_and(|stored| stored.has(MEET_SCOPE)))
}

/// The Google account card's and Gmail's view of the connection.
#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct GoogleStatus {
    connected: bool,
    gmail: bool,
    drive: bool,
}

/// Whether this computer is connected to Google, and which of Gmail and
/// Drive the connection allows.
#[tauri::command]
pub(crate) fn google_status() -> Result<GoogleStatus, GoogleError> {
    if !configured() {
        return Err(NOT_CONFIGURED.into());
    }
    let scopes = granted_scopes()?;
    let has = |wanted: &[&str]| {
        scopes.as_ref().is_some_and(|scopes| {
            wanted
                .iter()
                .all(|scope| scopes.iter().any(|granted| granted == scope))
        })
    };
    Ok(GoogleStatus {
        connected: scopes.is_some(),
        gmail: has(&[GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE]),
        drive: has(&[DRIVE_FILE_SCOPE]),
    })
}

/// Opens Google sign-in in the browser and saves the refresh token it yields.
#[tauri::command]
pub(crate) async fn google_meet_connect<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    callback: tauri::State<'_, OAuthCallbackHost>,
    login: tauri::State<'_, GoogleMeetLogin>,
) -> Result<(), String> {
    let client_id = client_id().ok_or(NOT_CONFIGURED)?;
    let (verifier, challenge) = pkce_pair()?;
    let attempt = callback.begin(
        CALLBACK_OWNER,
        OAuthRequest {
            authorization_url: authorization_url(client_id, &challenge),
            callback_path: format!("/google-meet/{}", uuid::Uuid::new_v4()),
            use_state: true,
        },
        |url| {
            app.opener()
                .open_url(url, None::<&str>)
                .map_err(|_| "Could not open the browser for Google sign-in".to_owned())
        },
    )?;
    *login.0.lock().map_err(|_| CANCELED)? = Some(attempt.id.clone());
    let result = callback.wait(&attempt.id).await;
    let _ = login.0.lock().map(|mut pending| pending.take());
    let parameters = match result {
        Ok(callback) => callback.parameters,
        Err(error) => {
            return Err(if error == crate::oauth_callback::TIMED_OUT {
                error
            } else {
                CANCELED.into()
            })
        }
    };
    let outcome = async {
        let code = callback_code(&parameters)?;
        let mut pairs = vec![
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("redirect_uri", attempt.callback_url.as_str()),
            ("code_verifier", verifier.as_str()),
            ("client_id", client_id),
        ];
        if let Some(secret) = client_secret() {
            pairs.push(("client_secret", secret));
        }
        let token = token_request(token_form(&pairs)).await.map_err(|error| {
            if error == "invalid_grant" {
                "Google sign-in expired before it finished. Try again.".to_owned()
            } else {
                error
            }
        })?;
        let refresh = token
            .refresh_token
            .ok_or("Google did not grant offline access. Connect again and approve the request.")?;
        let scopes = token
            .scope
            .as_deref()
            .map(scopes_of)
            .filter(|scopes| !scopes.is_empty())
            .unwrap_or_else(|| SCOPES.iter().map(|scope| (*scope).to_owned()).collect());
        save_stored(&StoredConnection {
            refresh_token: refresh,
            scopes,
        })?;
        forget_access();
        crate::relay::k2_drive::forget_folder();
        // The replaced refresh token is not revoked: with
        // include_granted_scopes it shares one grant with the new token, and
        // revoking it can end both. Only Disconnect revokes.
        Ok(())
    }
    .await;
    callback.complete(app, attempt.id).await;
    outcome
}

#[tauri::command]
pub(crate) fn google_meet_connect_cancel(
    callback: tauri::State<'_, OAuthCallbackHost>,
    login: tauri::State<'_, GoogleMeetLogin>,
) -> Result<(), String> {
    if let Some(id) = login.0.lock().map_err(|_| CANCELED)?.take() {
        callback.cancel(&id)?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn google_meet_disconnect() -> Result<(), String> {
    let stored = read_stored().ok().flatten();
    forget_access();
    crate::relay::k2_drive::forget_folder();
    delete_token()?;
    if let Some(stored) = stored {
        revoke(&stored.refresh_token).await;
    }
    Ok(())
}

/// Creates an instant meeting (no calendar event) and returns its join link.
#[tauri::command]
pub(crate) async fn google_meet_create() -> Result<GoogleMeeting, String> {
    let token = access_token().await?;
    let response = http()?
        .post(MEET_SPACES_URL)
        .bearer_auth(token.as_str())
        .header("content-type", "application/json")
        .body("{}")
        .send()
        .await
        .map_err(|_| OFFLINE)?;
    let status = response.status();
    let body = response.text().await.map_err(|_| OFFLINE)?;
    if status == reqwest::StatusCode::FORBIDDEN {
        return Err("Google refused to create the meeting. Check that the Google Meet API is enabled for this app.".into());
    }
    if !status.is_success() {
        return Err("Google could not create the meeting. Try again.".into());
    }
    parse_meeting(&body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_is_the_sha256_of_the_verifier() {
        let (verifier, challenge) = pkce_pair().unwrap();
        assert!(verifier.len() >= 43 && verifier.len() <= 128);
        assert_eq!(
            challenge,
            URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
        );
        assert_ne!(challenge, *verifier);
    }

    #[test]
    fn authorization_url_asks_for_offline_access_with_pkce_and_no_redirect() {
        let url = url::Url::parse(&authorization_url("client-1", "chal")).unwrap();
        let pairs: Vec<_> = url.query_pairs().into_owned().collect();
        let get = |name: &str| {
            pairs
                .iter()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(get("client_id"), Some("client-1"));
        let scope = SCOPES.join(" ");
        assert_eq!(get("scope"), Some(scope.as_str()));
        assert_eq!(get("include_granted_scopes"), Some("true"));
        assert_eq!(get("access_type"), Some("offline"));
        assert_eq!(get("code_challenge_method"), Some("S256"));
        // oauth_callback adds redirect_uri and state; it refuses URLs that carry them.
        assert_eq!(get("redirect_uri"), None);
        assert_eq!(get("state"), None);
    }

    #[test]
    fn callback_code_reads_the_code_or_the_refusal() {
        let p = |pairs: &[(&str, &str)]| {
            pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            callback_code(&p(&[("code", "abc"), ("state", "s")])),
            Ok("abc".into())
        );
        assert_eq!(
            callback_code(&p(&[("error", "access_denied")])),
            Err(CANCELED.into())
        );
        assert!(callback_code(&p(&[("error", "server_error")])).is_err());
        assert!(callback_code(&p(&[("code", "")])).is_err());
    }

    #[test]
    fn token_form_encodes_each_pair() {
        assert_eq!(token_form(&[("a", "x y"), ("b", "1&2")]), "a=x+y&b=1%262");
    }

    #[test]
    fn parse_meeting_accepts_only_a_meet_link() {
        assert_eq!(
            parse_meeting(
                r#"{"meetingUri":"https://meet.google.com/abc-defg-hij","meetingCode":"abc-defg-hij"}"#
            ),
            Ok(GoogleMeeting {
                meeting_uri: "https://meet.google.com/abc-defg-hij".into(),
                meeting_code: Some("abc-defg-hij".into())
            })
        );
        assert!(parse_meeting(r#"{"meetingUri":"https://evil.example/x"}"#).is_err());
        assert!(parse_meeting("{}").is_err());
        assert!(parse_meeting("not json").is_err());
    }

    #[test]
    fn stored_connection_reads_json_and_the_older_bare_token() {
        let json = r#"{"refresh_token":"1//abc","scopes":["a","b"]}"#;
        assert_eq!(
            StoredConnection::parse(json),
            Some(StoredConnection {
                refresh_token: "1//abc".into(),
                scopes: vec!["a".into(), "b".into()]
            })
        );
        let legacy = StoredConnection::parse(" 1//legacy\n").unwrap();
        assert_eq!(legacy.refresh_token, "1//legacy");
        assert!(legacy.has(MEET_SCOPE) && !legacy.has(GMAIL_READ_SCOPE));
        assert_eq!(StoredConnection::parse(""), None);
        assert_eq!(StoredConnection::parse("{broken"), None);
        assert_eq!(
            StoredConnection::parse(r#"{"refresh_token":"","scopes":[]}"#),
            None
        );
    }

    #[test]
    fn scopes_split_on_whitespace() {
        assert_eq!(scopes_of(" a  b\tc "), vec!["a", "b", "c"]);
    }

    #[test]
    fn status_reads_meet_from_the_stored_scopes() {
        save_raw("1//legacy").unwrap();
        assert_eq!(granted_scopes().unwrap(), Some(vec![MEET_SCOPE.to_owned()]));
        save_stored(&StoredConnection {
            refresh_token: "1//x".into(),
            scopes: vec![GMAIL_READ_SCOPE.into()],
        })
        .unwrap();
        assert!(!read_stored().unwrap().unwrap().has(MEET_SCOPE));
        delete_token().unwrap();
        assert_eq!(granted_scopes().unwrap(), None);
    }

    #[tokio::test]
    async fn disconnect_forgets_the_connection() {
        save_raw("refresh").unwrap();
        assert!(read_stored().unwrap().is_some());
        google_meet_disconnect().await.unwrap();
        assert!(read_stored().unwrap().is_none());
    }
}
