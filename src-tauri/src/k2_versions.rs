//! Fork (k2alpha, 1.0.19-1): each person's Buzz tells one person, set at build
//! time, which version it runs (design: docs/designs/fork-ports-1.0.md,
//! section 7). Reports are sealed and opened in `identity/k2_versions.rs`;
//! the webview publishes them on the live socket and reads them back.
use crate::identity::{k2_versions::ENVELOPE_KIND, IdentityHost};
use serde::{Deserialize, Serialize};
use std::time::Duration;

type Result<T> = std::result::Result<T, String>;

const REPORT: &str = "buzz-version";

/// The report recipient, `npub` or hex, from `BUZZ_BUILD_VERSION_REPORT_TO`.
fn recipient_from(value: Option<&str>) -> Option<String> {
    let value = value?.trim();
    if value.is_empty() {
        return None;
    }
    nostr::key::PublicKey::parse(value)
        .ok()
        .map(|key| key.to_hex())
}

fn recipient() -> Option<String> {
    recipient_from(option_env!("BUZZ_BUILD_VERSION_REPORT_TO"))
}

/// What one report says. Field values are short and plain, so a report can
/// never carry anything else to the page.
#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
pub(crate) struct Report {
    k2: String,
    version: String,
    platform: String,
}

fn plain(value: &str, extra: &[u8]) -> bool {
    !value.is_empty()
        && value.len() <= 40
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || extra.contains(&b))
}

fn accept(text: &str) -> Option<Report> {
    let report: Report = serde_json::from_str(text).ok()?;
    (report.k2 == REPORT && plain(&report.version, b".+-") && plain(&report.platform, b"_-"))
        .then_some(report)
}

/// One person's newest word, as the page shows it.
#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct OpenedReport {
    pubkey: String,
    version: String,
    platform: String,
    at: u64,
}

/// The recipient's public key (hex), or null when this build has none.
#[tauri::command]
pub(crate) fn k2_version_recipient() -> Option<String> {
    recipient()
}

/// A signed report of this app's version for the recipient, or null when
/// this build has no recipient.
#[tauri::command]
pub(crate) async fn k2_version_report<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    host: tauri::State<'_, IdentityHost>,
) -> Result<Option<serde_json::Value>> {
    let Some(to) = recipient() else {
        return Ok(None);
    };
    let report = Report {
        k2: REPORT.into(),
        version: app.package_info().version.to_string(),
        platform: format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "The clock is wrong")?
        .as_secs();
    let plaintext = serde_json::to_string(&report).map_err(|_| "Could not write the report")?;
    host.k2_seal(to, plaintext, now).await.map(Some)
}

/// Opens reports addressed to this identity; anything that is not one is
/// left out.
#[tauri::command]
pub(crate) async fn k2_version_open(
    host: tauri::State<'_, IdentityHost>,
    events: Vec<serde_json::Value>,
) -> Result<Vec<OpenedReport>> {
    if events.len() > 10_000 {
        return Err("Too many reports at once".into());
    }
    let events = events
        .into_iter()
        .filter(|event| event["kind"].as_u64() == Some(u64::from(ENVELOPE_KIND)))
        .collect();
    Ok(host
        .k2_open(events, accept)
        .await?
        .into_iter()
        .map(|opened| OpenedReport {
            pubkey: opened.author,
            version: opened.content.version,
            platform: opened.content.platform,
            at: opened.created_at,
        })
        .collect())
}

/// The version the fork's update feed offers now, or null when the build has
/// no feed or it can't be read.
#[tauri::command]
pub(crate) async fn k2_latest_release() -> Option<String> {
    let endpoint = option_env!("BUZZ_UPDATER_ENDPOINT")?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::limited(5))
        .timeout(Duration::from_secs(20))
        .build()
        .ok()?;
    let response = client.get(endpoint).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let body = response.text().await.ok()?;
    if body.len() > 256 * 1024 {
        return None;
    }
    let feed: serde_json::Value = serde_json::from_str(&body).ok()?;
    let version = feed["version"].as_str()?.trim_start_matches('v');
    plain(version, b".+-").then(|| version.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_recipient_is_read_as_npub_or_hex() {
        let hex = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
        assert_eq!(recipient_from(Some(hex)).as_deref(), Some(hex));
        let npub = nostr::key::PublicKey::parse(hex).unwrap();
        let npub = nostr::nips::nip19::ToBech32::to_bech32(&npub).unwrap();
        assert_eq!(recipient_from(Some(&npub)).as_deref(), Some(hex));
        assert_eq!(recipient_from(Some("  ")), None);
        assert_eq!(recipient_from(Some("not a key")), None);
        assert_eq!(recipient_from(None), None);
        // The key release.yml configures.
        assert!(recipient_from(Some(
            "npub14z0ne6emq2cwgaqdc6xt5l7kv03f4jdvge06ua8w2hdtvmt3qpfq4nplkz"
        ))
        .is_some());
    }

    #[test]
    fn only_plain_version_reports_are_accepted() {
        let good = r#"{"k2":"buzz-version","version":"1.0.17-3","platform":"macos-aarch64"}"#;
        assert_eq!(accept(good).unwrap().version, "1.0.17-3");
        assert!(accept(&good.replace("buzz-version", "other")).is_none());
        assert!(accept(&good.replace("1.0.17-3", "1.0<script>")).is_none());
        assert!(accept(r#"{"k2":"buzz-version","version":"1"}"#).is_none());
        assert!(accept("hello").is_none());
    }
}
