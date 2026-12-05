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
/// Principal-scoped: a token can see and manage only the meetings it created.
const SCOPE: &str = "https://www.googleapis.com/auth/meetings.space.created";
const CALLBACK_OWNER: &str = "k2.google-meet";
const NOT_CONFIGURED: &str = "Google Meet is not set up for this build of Buzz.";
const CANCELED: &str = "Google sign-in was canceled.";
const RECONNECT: &str =
    "Your Google account connection has expired. Connect it again in Settings → Google Meet.";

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
fn read_token() -> Result<Option<Zeroizing<String>>, String> {
    match buzz_credential_store::read(SERVICE, ACCOUNT) {
        Ok(bytes) => {
            let text = std::str::from_utf8(&bytes)
                .map_err(|_| "The saved Google connection is damaged".to_string())?;
            let token = text.trim();
            Ok((!token.is_empty()).then(|| Zeroizing::new(token.to_owned())))
        }
        Err(buzz_credential_store::Error::Absent) => Ok(None),
        Err(_) => Err("Could not read the saved Google connection".into()),
    }
}
#[cfg(not(test))]
fn save_token(token: &str) -> Result<(), String> {
    buzz_credential_store::replace(SERVICE, ACCOUNT, token.as_bytes())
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
fn read_token() -> Result<Option<Zeroizing<String>>, String> {
    Ok(TEST_TOKEN.with(|t| t.borrow().clone().map(Zeroizing::new)))
}
#[cfg(test)]
fn save_token(token: &str) -> Result<(), String> {
    TEST_TOKEN.with(|t| *t.borrow_mut() = Some(token.to_owned()));
    Ok(())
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
        .append_pair("scope", SCOPE)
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
        .map_err(|_| "Could not reach Google. Try again.".into())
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
        .map_err(|_| "Could not reach Google. Try again.")?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|_| "Could not reach Google. Try again.")?;
    if !status.is_success() {
        return Err(if body.contains("invalid_grant") {
            "invalid_grant".into()
        } else {
            "Google refused the request. Try again.".into()
        });
    }
    serde_json::from_str(&body).map_err(|_| "Google sent an unexpected reply.".into())
}

async fn access_token() -> Result<Zeroizing<String>, String> {
    let client_id = client_id().ok_or(NOT_CONFIGURED)?;
    let refresh = read_token()?.ok_or("Connect your Google account first.")?;
    let mut pairs = vec![
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh.as_str()),
        ("client_id", client_id),
    ];
    if let Some(secret) = client_secret() {
        pairs.push(("client_secret", secret));
    }
    match token_request(token_form(&pairs)).await {
        Ok(token) => Ok(Zeroizing::new(token.access_token)),
        Err(error) if error == "invalid_grant" => {
            let _ = delete_token();
            Err(RECONNECT.into())
        }
        Err(error) => Err(error),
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
    Ok(read_token()?.is_some())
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
        save_token(&refresh)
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
pub(crate) fn google_meet_disconnect() -> Result<(), String> {
    delete_token()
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
        .map_err(|_| "Could not reach Google Meet. Try again.")?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|_| "Could not reach Google Meet. Try again.")?;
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
        assert_eq!(get("scope"), Some(SCOPE));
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
    fn disconnect_forgets_the_token() {
        save_token("refresh").unwrap();
        assert!(read_token().unwrap().is_some());
        google_meet_disconnect().unwrap();
        assert!(read_token().unwrap().is_none());
    }
}
