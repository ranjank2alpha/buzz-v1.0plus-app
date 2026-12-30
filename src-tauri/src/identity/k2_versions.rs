//! Fork (k2alpha, 1.0.19-1): version reports, sealed and opened with this
//! identity's key (design: docs/designs/fork-ports-1.0.md, section 7).
//!
//! A report is one kind 1059 event to one recipient: signed by this identity,
//! tagged `["p", recipient]`, its content NIP-44 v2 encrypted from this key to
//! the recipient's. The relay serves kind 1059 only to the key its `#p` names.
//! Opening returns only content `accept` recognises, so nothing else this key
//! can decrypt ever crosses to the webview.
use super::{with_identity, EventTemplate, IdentityHost, Result, State};
use nostr::{
    event::Event,
    key::{PublicKey as NostrPublicKey, SecretKey as NostrSecretKey},
    nips::nip44,
};

/// The kind the relay serves only to the reader its `#p` names.
pub(crate) const ENVELOPE_KIND: u16 = 1059;
/// A report is a few hundred bytes; anything larger is not one.
const MAX_REPORT_BYTES: usize = 8 * 1024;

/// One opened envelope: who sent it, when, and its accepted content.
#[derive(Debug, PartialEq)]
pub(crate) struct Opened<T> {
    pub author: String,
    pub created_at: u64,
    pub content: T,
}

fn secret_of(state: &State) -> Result<(NostrSecretKey, String)> {
    let State::Ready(key) = state else {
        return Err("Set up your identity first".into());
    };
    let secret = NostrSecretKey::from_slice(key.0.as_ref()).map_err(|_| "Invalid identity key")?;
    Ok((secret, key.viewer()?))
}

fn recipient_key(hex: &str) -> Result<NostrPublicKey> {
    NostrPublicKey::from_hex(hex).map_err(|_| "Invalid report recipient".into())
}

impl IdentityHost {
    /// This identity's public key (hex).
    pub(crate) async fn k2_viewer(&self) -> Result<String> {
        with_identity(self.clone(), |identity| {
            identity.restore()?;
            Ok(secret_of(&identity.state)?.1)
        })
        .await
    }

    #[cfg(test)]
    pub(crate) fn k2_fixture(byte: u8) -> Self {
        Self::fixture_in(State::Ready(
            super::Key::new(zeroize::Zeroizing::new([byte; 32])).into(),
        ))
    }

    /// Signs one envelope carrying `plaintext` to `recipient` (64-char hex).
    pub(crate) async fn k2_seal(
        &self,
        recipient: String,
        plaintext: String,
        created_at: u64,
    ) -> Result<serde_json::Value> {
        with_identity(self.clone(), move |identity| {
            identity.restore()?;
            let (secret, _) = secret_of(&identity.state)?;
            let to = recipient_key(&recipient)?;
            let content = nip44::encrypt(&secret, &to, &plaintext, nip44::Version::V2)
                .map_err(|_| "Could not seal the report")?;
            let State::Ready(key) = &identity.state else {
                return Err("Set up your identity first".into());
            };
            key.sign_bounded(
                EventTemplate {
                    created_at,
                    kind: ENVELOPE_KIND,
                    tags: vec![vec!["p".into(), recipient]],
                    content,
                },
                MAX_REPORT_BYTES * 2,
            )
        })
        .await
    }

    /// Opens envelopes addressed to this identity. Each must verify, be kind
    /// 1059 with exactly one `p` tag naming this identity, and decrypt to
    /// content `accept` takes; anything else is skipped.
    pub(crate) async fn k2_open<T: Send + 'static>(
        &self,
        events: Vec<serde_json::Value>,
        accept: fn(&str) -> Option<T>,
    ) -> Result<Vec<Opened<T>>> {
        with_identity(self.clone(), move |identity| {
            identity.restore()?;
            let (secret, me) = secret_of(&identity.state)?;
            Ok(events
                .into_iter()
                .filter_map(|value| {
                    let event: Event = serde_json::from_value(value).ok()?;
                    event.verify().ok()?;
                    if event.kind.as_u16() != ENVELOPE_KIND
                        || event.content.len() > MAX_REPORT_BYTES * 2
                    {
                        return None;
                    }
                    let mut addressed = event.tags.iter().filter_map(|tag| {
                        let values = tag.as_slice();
                        (values.first().map(String::as_str) == Some("p"))
                            .then(|| values.get(1).cloned())
                    });
                    let to = addressed.next()??;
                    if to != me || addressed.next().is_some() {
                        return None;
                    }
                    let plaintext = nip44::decrypt(&secret, &event.pubkey, &event.content).ok()?;
                    let content = accept(&plaintext)?;
                    Some(Opened {
                        author: event.pubkey.to_hex(),
                        created_at: event.created_at.as_secs(),
                        content,
                    })
                })
                .collect())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host(byte: u8) -> IdentityHost {
        IdentityHost::k2_fixture(byte)
    }
    async fn pubkey(host: &IdentityHost) -> String {
        super::super::with_identity(host.clone(), |identity| secret_of(&identity.state))
            .await
            .unwrap()
            .1
    }
    fn keep(text: &str) -> Option<String> {
        text.starts_with('{').then(|| text.to_owned())
    }

    #[tokio::test]
    async fn a_sealed_report_opens_only_for_its_recipient() {
        let (sender, recipient, other) = (host(1), host(2), host(3));
        let to = pubkey(&recipient).await;
        let event = sender
            .k2_seal(to.clone(), r#"{"v":1}"#.into(), 1_700_000_000)
            .await
            .unwrap();
        assert_eq!(event["kind"], 1059);
        assert_eq!(event["tags"], serde_json::json!([["p", to]]));
        assert_ne!(event["content"], r#"{"v":1}"#);
        let opened = recipient.k2_open(vec![event.clone()], keep).await.unwrap();
        assert_eq!(
            opened,
            vec![Opened {
                author: pubkey(&sender).await,
                created_at: 1_700_000_000,
                content: r#"{"v":1}"#.to_owned(),
            }]
        );
        assert!(other.k2_open(vec![event], keep).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn tampered_unaddressed_or_unrecognised_envelopes_are_skipped() {
        let (sender, recipient) = (host(1), host(2));
        let to = pubkey(&recipient).await;
        let event = sender
            .k2_seal(to.clone(), r#"{"v":1}"#.into(), 1_700_000_000)
            .await
            .unwrap();
        let mut forged = event.clone();
        forged["created_at"] = 1_700_000_001.into();
        let mut extra = event.clone();
        extra["tags"] = serde_json::json!([["p", to], ["p", to]]);
        let unrecognised = sender
            .k2_seal(to.clone(), "not json".into(), 1_700_000_000)
            .await
            .unwrap();
        let opened = recipient
            .k2_open(
                vec![forged, extra, unrecognised, serde_json::json!({})],
                keep,
            )
            .await
            .unwrap();
        assert!(opened.is_empty());
    }

    #[tokio::test]
    async fn a_bad_recipient_is_refused() {
        assert!(host(1)
            .k2_seal("npub-not-hex".into(), "{}".into(), 1)
            .await
            .is_err());
    }
}
