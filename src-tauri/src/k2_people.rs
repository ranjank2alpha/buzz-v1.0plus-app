//! Fork (k2alpha, 1.0.23-1): My Salary's records (design:
//! docs/designs/fork-ports-1.0.md, section 13). Founders, set at build time,
//! seal them to one reader each (`identity/k2_versions.rs`). The webview runs
//! unsandboxed plugin code, so what a founder's key signs is decided here: a
//! new slip needs the founder's native approval, and a record signed by
//! anyone else is never opened.
use crate::identity::{k2_versions::ENVELOPE_KIND, IdentityHost};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest as _, Sha256};
use std::{collections::HashSet, sync::Mutex};
use tauri_plugin_dialog::{DialogExt as _, MessageDialogButtons, MessageDialogKind};

type Result<T> = std::result::Result<T, String>;

const MARK: &str = "people";
const MAX_RECORD_BYTES: usize = 8 * 1024;

/// Slips this app may seal: opened from the relay, or approved natively.
#[derive(Default)]
pub(crate) struct Slips(Mutex<HashSet<[u8; 32]>>);

impl Slips {
    fn allow(&self, record: &Value) {
        if let Ok(mut known) = self.0.lock() {
            known.insert(digest(record));
        }
    }
    fn allows(&self, record: &Value) -> bool {
        self.0
            .lock()
            .is_ok_and(|known| known.contains(&digest(record)))
    }
}

fn digest(record: &Value) -> [u8; 32] {
    Sha256::digest(canonical(record)).into()
}

/// Key order never matters to what a record says, so it is sorted here
/// whichever map type serde_json was built with.
fn canonical(value: &Value) -> String {
    match value {
        Value::Object(map) => {
            let mut entries: Vec<_> = map.iter().collect();
            entries.sort_by_key(|(key, _)| key.as_str());
            let body: Vec<_> = entries
                .into_iter()
                .map(|(key, value)| format!("{}:{}", Value::from(key.as_str()), canonical(value)))
                .collect();
            format!("{{{}}}", body.join(","))
        }
        Value::Array(items) => {
            let body: Vec<_> = items.iter().map(canonical).collect();
            format!("[{}]", body.join(","))
        }
        other => other.to_string(),
    }
}

fn founders_from(value: Option<&str>) -> Vec<String> {
    let mut keys = Vec::new();
    for part in value.unwrap_or_default().split(',') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        // One bad entry means the list can't be trusted: no founders at all.
        let Ok(key) = nostr::key::PublicKey::parse(part) else {
            return Vec::new();
        };
        let key = key.to_hex();
        if !keys.contains(&key) {
            keys.push(key);
        }
    }
    keys
}

fn founders() -> Vec<String> {
    founders_from(option_env!("BUZZ_BUILD_FOUNDERS"))
}

fn text<'a>(record: &'a Value, field: &str) -> Option<&'a str> {
    record[field].as_str()
}

fn is_month(value: &str) -> bool {
    let bytes = value.as_bytes();
    value.is_ascii()
        && bytes.len() == 7
        && bytes[4] == b'-'
        && [&value[..4], &value[5..]]
            .iter()
            .all(|part| part.bytes().all(|b| b.is_ascii_digit()))
        && matches!(value[5..].parse::<u8>(), Ok(1..=12))
}

/// The rupees of every line of `list`, or none if any is not a whole amount.
fn total(list: &Value) -> Option<i64> {
    list.as_array()?
        .iter()
        .try_fold(0_i64, |sum, line| sum.checked_add(line["amount"].as_i64()?))
}

fn is_day(value: &str) -> bool {
    value.is_ascii()
        && value.len() == 10
        && value.as_bytes()[7] == b'-'
        && is_month(&value[..7])
        && value[8..].bytes().all(|b| b.is_ascii_digit())
        && matches!(value[8..].parse::<u8>(), Ok(1..=31))
}

/// A name as a line of a dialog: nothing that breaks or reorders the text.
fn shown(name: &str) -> String {
    name.chars()
        .filter(|c| {
            !c.is_control()
                && !matches!(c, '\u{ad}' | '\u{61c}' | '\u{feff}'
                    | '\u{200b}'..='\u{200f}'
                    | '\u{2028}'..='\u{202e}'
                    | '\u{2060}'..='\u{206f}')
        })
        .take(60)
        .collect()
}

fn valid_slip(data: &Value) -> bool {
    let amounts = || -> Option<bool> {
        let (gross, deductions) = (total(&data["earn"])?, total(&data["ded"])?);
        let net = data["net"].as_i64()?;
        Some(
            data["gross"].as_i64()? == gross
                && data["deductions"].as_i64()? == deductions
                && Some(net) == gross.checked_sub(deductions)
                && net >= 0,
        )
    };
    text(data, "month").is_some_and(is_month)
        && text(data, "paidOn").is_some_and(is_day)
        && text(data, "personId").is_some_and(|id| !id.is_empty())
        && text(&data["person"], "name").is_some_and(|name| !name.is_empty())
        && amounts() == Some(true)
}

fn valid(record: &Value) -> bool {
    text(record, "k2") == Some(MARK)
        && record["v"].as_u64() == Some(1)
        && ["key", "uid", "by"]
            .iter()
            .all(|field| text(record, field).is_some_and(|value| !value.is_empty()))
        && record["rev"].as_u64().is_some()
        && record["at"].as_u64().is_some()
        && record["data"].is_object()
        && match text(record, "type") {
            Some("person" | "template" | "member" | "receipts") => true,
            Some("slip") => {
                let data = &record["data"];
                valid_slip(data)
                    && text(record, "key")
                        == Some(&format!(
                            "{}:{}",
                            text(data, "personId").unwrap_or_default(),
                            text(data, "month").unwrap_or_default()
                        ))
            }
            _ => false,
        }
}

fn accept(plaintext: &str) -> Option<Value> {
    if plaintext.len() > MAX_RECORD_BYTES {
        return None;
    }
    let record: Value = serde_json::from_str(plaintext).ok()?;
    valid(&record).then_some(record)
}

/// What a reader who is not a founder may open.
fn for_people(record: &Value) -> bool {
    matches!(text(record, "type"), Some("slip" | "member"))
}

#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct OpenedRecord {
    /// When the envelope was signed, in seconds.
    sent: u64,
    record: Value,
}

/// The founders' public keys (hex); empty when this build names none.
#[tauri::command]
pub(crate) fn k2_people_founders() -> Vec<String> {
    founders()
}

async fn open(
    host: &IdentityHost,
    slips: &Slips,
    founders: &[String],
    viewer: &str,
    events: Vec<Value>,
) -> Result<Vec<OpenedRecord>> {
    if events.len() > 1_000 {
        return Err("Too many records at once".into());
    }
    let events = events
        .into_iter()
        .filter(|event| {
            event["kind"].as_u64() == Some(u64::from(ENVELOPE_KIND))
                && text(event, "pubkey").is_some_and(|author| founders.iter().any(|f| f == author))
        })
        .collect();
    let founder = founders.iter().any(|key| key == viewer);
    Ok(host
        .k2_open(events, accept)
        .await?
        .into_iter()
        // The verified author, not the claim filtered above.
        .filter(|opened| founders.contains(&opened.author))
        .filter(|opened| founder || for_people(&opened.content))
        .map(|opened| {
            if founder && text(&opened.content, "type") == Some("slip") {
                slips.allow(&opened.content);
            }
            OpenedRecord {
                sent: opened.created_at,
                record: opened.content,
            }
        })
        .collect())
}

/// Opens records founders sealed to this identity; anything else is left out.
#[tauri::command]
pub(crate) async fn k2_people_open(
    host: tauri::State<'_, IdentityHost>,
    slips: tauri::State<'_, Slips>,
    events: Vec<Value>,
) -> Result<Vec<OpenedRecord>> {
    let viewer = host.k2_viewer().await?;
    open(&host, &slips, &founders(), &viewer, events).await
}

async fn seal(
    host: &IdentityHost,
    slips: &Slips,
    founders: &[String],
    viewer: &str,
    to: String,
    record: Value,
    now: u64,
) -> Result<Value> {
    if !founders.iter().any(|key| key == viewer) {
        return Err("Only a founder can do this.".into());
    }
    let plaintext = serde_json::to_string(&record).map_err(|_| "Could not write the record")?;
    if accept(&plaintext).is_none() {
        return Err("This record is not valid or is too large.".into());
    }
    match text(&record, "type") {
        Some("slip") if !slips.allows(&record) => {
            return Err("This salary has not been approved.".into())
        }
        Some("person" | "template" | "receipts") if !founders.contains(&to) => {
            return Err("Only founders can receive this record.".into())
        }
        _ => {}
    }
    host.k2_seal(to, plaintext, now).await
}

/// One signed envelope carrying `record` to `to`.
#[tauri::command]
pub(crate) async fn k2_people_seal(
    host: tauri::State<'_, IdentityHost>,
    slips: tauri::State<'_, Slips>,
    to: String,
    record: Value,
) -> Result<Value> {
    let viewer = host.k2_viewer().await?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "The clock is wrong")?
        .as_secs();
    seal(&host, &slips, &founders(), &viewer, to, record, now).await
}

/// Rupees with Indian digit grouping.
fn rupees(amount: i64) -> String {
    let digits = amount.to_string();
    let (head, tail) = digits.split_at(digits.len().saturating_sub(3));
    let mut out = String::new();
    for (index, digit) in head.chars().enumerate() {
        if index > 0 && (head.len() - index) % 2 == 0 {
            out.push(',');
        }
        out.push(digit);
    }
    if !head.is_empty() {
        out.push(',');
    }
    format!("₹{out}{tail}")
}

fn month_name(month: &str) -> String {
    const NAMES: [&str; 12] = [
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
    ];
    let index = month[5..].parse::<usize>().unwrap_or(1).clamp(1, 12) - 1;
    format!("{} {}", NAMES[index], &month[..4])
}

fn day_name(day: &str) -> String {
    format!(
        "{} {}",
        day[8..].trim_start_matches('0'),
        month_name(&day[..7])
    )
}

/// The question, from the slips themselves: title, text and the yes button.
fn question(purpose: &str, records: &[Value]) -> Result<(String, String, &'static str)> {
    if records.is_empty() || records.len() > 2_000 {
        return Err("Nothing to approve.".into());
    }
    if !records
        .iter()
        .all(|record| valid(record) && text(record, "type") == Some("slip"))
    {
        return Err("This salary slip is not valid.".into());
    }
    let count = records.len();
    let net: i64 = records
        .iter()
        .filter_map(|record| record["data"]["net"].as_i64())
        .sum();
    let noun = if count == 1 { "salary" } else { "salaries" };
    match purpose {
        "pay" => {
            let month = text(&records[0]["data"], "month").unwrap_or_default();
            if records
                .iter()
                .any(|record| text(&record["data"], "month") != Some(month))
            {
                return Err("Pay one month at a time.".into());
            }
            let names: Vec<_> = records
                .iter()
                .take(15)
                .filter_map(|record| {
                    Some(format!(
                        "{}: {} on {}",
                        shown(text(&record["data"]["person"], "name")?),
                        rupees(record["data"]["net"].as_i64()?),
                        day_name(text(&record["data"], "paidOn")?)
                    ))
                })
                .collect();
            let more = if count > names.len() {
                format!("\nand {} more", count - names.len())
            } else {
                String::new()
            };
            Ok((
                format!("Mark {count} {noun} for {} as paid?", month_name(month)),
                format!(
                    "{}{more}\n\nTotal net pay: {}\n\nTheir salary slips are sent now. This can't be undone.",
                    names.join("\n"),
                    rupees(net)
                ),
                "Mark as paid",
            ))
        }
        "restore" => Ok((
            format!("Restore {count} paid {noun} from the backup?"),
            format!(
                "Total net pay: {}\n\nThe relay no longer has these slips. They are sent again as they were.",
                rupees(net)
            ),
            "Restore",
        )),
        _ => Err("Unknown request.".into()),
    }
}

/// Asks the founder natively, once, about every slip in `records`; approved
/// slips can then be sealed. False when they decline.
#[tauri::command]
pub(crate) async fn k2_people_approve<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    webview: tauri::Webview<R>,
    host: tauri::State<'_, IdentityHost>,
    slips: tauri::State<'_, Slips>,
    purpose: String,
    records: Vec<Value>,
) -> Result<bool> {
    if webview.label() != "main" {
        return Err("Salaries can be paid only from the main Buzz window.".into());
    }
    let viewer = host.k2_viewer().await?;
    if !founders().contains(&viewer) {
        return Err("Only a founder can do this.".into());
    }
    let (title, message, yes) = question(&purpose, &records)?;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            yes.into(),
            "Cancel".into(),
        ))
        .show(move |ok| {
            let _ = sender.send(ok);
        });
    let approved = receiver.await.unwrap_or(false);
    if approved {
        for record in &records {
            slips.allow(record);
        }
    }
    Ok(approved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn slip(net: i64) -> Value {
        json!({"k2":"people","v":1,"type":"slip","key":"p1:2026-12","uid":"u1","rev":1,"at":1,"by":"f",
            "data":{"personId":"p1","month":"2026-12","paidOn":"2026-12-31","person":{"name":"Asha"},
                "earn":[{"name":"Basic","rate":100,"amount":100}],"ded":[{"name":"TDS","amount":100 - net}],
                "gross":100,"deductions":100 - net,"net":net}})
    }
    fn person() -> Value {
        json!({"k2":"people","v":1,"type":"person","key":"p1","uid":"u2","rev":1,"at":1,"by":"f","data":{"name":"Asha"}})
    }
    async fn setup(byte: u8) -> (IdentityHost, String) {
        let host = IdentityHost::k2_fixture(byte);
        let key = host.k2_viewer().await.unwrap();
        (host, key)
    }

    #[test]
    fn founders_are_every_valid_key_or_nobody() {
        let npub = "npub14z0ne6emq2cwgaqdc6xt5l7kv03f4jdvge06ua8w2hdtvmt3qpfq4nplkz";
        assert_eq!(founders_from(Some(npub)).len(), 1);
        assert_eq!(founders_from(Some(&format!("{npub}, {npub}"))).len(), 1);
        assert!(founders_from(Some(&format!("{npub},nonsense"))).is_empty());
        assert!(founders_from(Some("")).is_empty());
        assert!(founders_from(None).is_empty());
    }

    #[test]
    fn a_slip_must_add_up_and_name_its_month() {
        assert!(valid(&slip(90)));
        assert!(!valid(&slip(-1)));
        let mut wrong = slip(90);
        wrong["data"]["net"] = json!(95);
        assert!(!valid(&wrong));
        let mut month = slip(90);
        month["data"]["month"] = json!("2026-13");
        assert!(!valid(&month));
        for bad in ["2026-+1", "2026-1é"] {
            let mut odd = slip(90);
            odd["data"]["month"] = json!(bad);
            odd["key"] = json!(format!("p1:{bad}"));
            assert!(!valid(&odd));
        }
        let mut huge = slip(90);
        huge["data"]["earn"] = json!([{"amount": i64::MAX}, {"amount": 1}]);
        assert!(!valid(&huge));
        assert_eq!(shown("A\u{202e}sh\na\u{2028}"), "Asha");
        let mut key = slip(90);
        key["key"] = json!("p2:2026-12");
        assert!(!valid(&key));
        let mut paise = slip(90);
        paise["data"]["earn"][0]["amount"] = json!(100.5);
        assert!(!valid(&paise));
    }

    #[test]
    fn key_order_does_not_change_a_record() {
        let one: Value = serde_json::from_str(r#"{"a":1,"b":{"c":[1,2],"d":"x"}}"#).unwrap();
        let two: Value = serde_json::from_str(r#"{"b":{"d":"x","c":[1,2]},"a":1}"#).unwrap();
        assert_eq!(digest(&one), digest(&two));
        let three: Value = serde_json::from_str(r#"{"b":{"d":"x","c":[2,1]},"a":1}"#).unwrap();
        assert_ne!(digest(&one), digest(&three));
    }

    #[tokio::test]
    async fn only_founders_seal_and_only_approved_slips() {
        let (founder, f) = setup(1).await;
        let (employee, e) = setup(2).await;
        let list = vec![f.clone()];
        let slips = Slips::default();
        assert!(seal(&employee, &slips, &list, &e, f.clone(), person(), 1)
            .await
            .is_err());
        assert!(seal(&founder, &slips, &list, &f, e.clone(), person(), 1)
            .await
            .is_err());
        assert!(seal(&founder, &slips, &list, &f, f.clone(), person(), 1)
            .await
            .is_ok());
        assert!(seal(&founder, &slips, &list, &f, e.clone(), slip(90), 1)
            .await
            .is_err());
        slips.allow(&slip(90));
        let event = seal(&founder, &slips, &list, &f, e.clone(), slip(90), 1)
            .await
            .unwrap();
        // Another figure is another slip.
        assert!(seal(&founder, &slips, &list, &f, e.clone(), slip(80), 1)
            .await
            .is_err());
        let opened = open(&employee, &Slips::default(), &list, &e, vec![event.clone()])
            .await
            .unwrap();
        assert_eq!(opened[0].record, slip(90));
        assert!(open(&founder, &slips, &list, &f, vec![event])
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn a_record_from_anyone_else_never_opens() {
        let (founder, f) = setup(1).await;
        let (other, _) = setup(3).await;
        let (employee, e) = setup(2).await;
        let forged = other
            .k2_seal(e.clone(), slip(90).to_string(), 1)
            .await
            .unwrap();
        let list = vec![f.clone()];
        let slips = Slips::default();
        assert!(open(&employee, &slips, &list, &e, vec![forged.clone()])
            .await
            .unwrap()
            .is_empty());
        let mut claimed = forged;
        claimed["pubkey"] = json!(f);
        assert!(open(&employee, &slips, &list, &e, vec![claimed])
            .await
            .unwrap()
            .is_empty());
        // A founder's own master record sent astray stays shut for others.
        let astray = founder
            .k2_seal(e.clone(), person().to_string(), 1)
            .await
            .unwrap();
        assert!(open(&employee, &slips, &list, &e, vec![astray])
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn a_slip_read_back_can_be_sent_again() {
        let (founder, f) = setup(1).await;
        let list = vec![f.clone()];
        let first = Slips::default();
        first.allow(&slip(90));
        let event = seal(&founder, &first, &list, &f, f.clone(), slip(90), 1)
            .await
            .unwrap();
        let later = Slips::default();
        assert!(!later.allows(&slip(90)));
        open(&founder, &later, &list, &f, vec![event])
            .await
            .unwrap();
        assert!(later.allows(&slip(90)));
    }

    #[test]
    fn the_question_is_worded_from_the_slips() {
        let (title, message, _) = question("pay", &[slip(90)]).unwrap();
        assert_eq!(title, "Mark 1 salary for December 2026 as paid?");
        assert!(
            message.contains("Asha: ₹90 on 31 December 2026")
                && message.contains("can't be undone")
        );
        assert!(question("pay", &[]).is_err());
        assert!(question("pay", &[person()]).is_err());
        assert!(question("else", &[slip(90)]).is_err());
        assert_eq!(rupees(123), "₹123");
        assert_eq!(rupees(1_37_233), "₹1,37,233");
        assert_eq!(rupees(12_34_56_789), "₹12,34,56,789");
        assert_eq!(rupees(1_000), "₹1,000");
    }
}
