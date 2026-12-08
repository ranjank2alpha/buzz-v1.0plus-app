//! Fork (k2alpha): Gmail from Buzz, on the Google connection `k2_google_meet`
//! keeps (design: docs/designs/fork-ports-1.0.md, section 5).
//!
//! Everything is on the person's request: search their mail, read one email,
//! fetch one attachment, send one email. Tokens never leave native code. The
//! webview runs unsandboxed plugin code, so every send is confirmed here, in
//! a native dialog naming the recipients, subject and attachments; nothing
//! is sent unless the person presses Send there.
use crate::federated_identity::FederatedIdentity;
use crate::identity::IdentityHost;
use crate::k2_google_meet::{
    access_token, configured, granted_scopes, GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE, NOT_CONFIGURED,
    OFFLINE, RECONNECT,
};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine as _,
};
use futures_util::{stream, StreamExt as _, TryStreamExt as _};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri_plugin_dialog::{DialogExt as _, MessageDialogButtons, MessageDialogKind};

const API: &str = "https://gmail.googleapis.com/gmail/v1/users/me";
const SEND_URL: &str =
    "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=multipart";
/// Gmail refuses a message over 25 MB once encoded; base64 adds a third.
pub(crate) const MAX_FILES_BYTES: usize = 18 * 1024 * 1024;
const PAGE: u32 = 20;
const SCOPE_MESSAGE: &str = "Gmail is not allowed on this Google connection. Reconnect Google in Settings → Google account. If it still fails, a Workspace admin may be blocking Gmail access for this app.";

// ── Errors ───────────────────────────────────────────────────────────────

/// What the plugin needs to tell apart: connect again, allow Gmail, offline,
/// or anything else (shown as it is).
#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct GmailError {
    code: &'static str,
    message: String,
}

impl GmailError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
    fn scope() -> Self {
        Self::new("scope", SCOPE_MESSAGE)
    }
}

impl From<String> for GmailError {
    fn from(message: String) -> Self {
        let code = if message == RECONNECT || message == "Connect your Google account first." {
            "reconnect"
        } else if message == OFFLINE {
            "offline"
        } else {
            "error"
        };
        Self::new(code, message)
    }
}
impl From<&str> for GmailError {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

type Result<T> = std::result::Result<T, GmailError>;

fn require(scope: &str) -> Result<()> {
    if !configured() {
        return Err(NOT_CONFIGURED.into());
    }
    match granted_scopes()? {
        None => Err("Connect your Google account first.".into()),
        Some(scopes) if scopes.iter().any(|granted| granted == scope) => Ok(()),
        Some(_) => Err(GmailError::scope()),
    }
}

// ── Gmail's JSON ─────────────────────────────────────────────────────────

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Header {
    name: String,
    value: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Body {
    size: u64,
    attachment_id: Option<String>,
    data: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Part {
    mime_type: String,
    filename: String,
    headers: Vec<Header>,
    body: Body,
    parts: Vec<Part>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Message {
    id: String,
    thread_id: String,
    snippet: String,
    internal_date: String,
    payload: Part,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct ListResponse {
    messages: Vec<Message>,
    next_page_token: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct AttachmentBody {
    data: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Profile {
    email_address: String,
}

// ── What the webview sees ────────────────────────────────────────────────

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EmailAttachment {
    message_id: String,
    attachment_id: String,
    name: String,
    mime: String,
    size: u64,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EmailSummary {
    id: String,
    thread_id: String,
    from: String,
    subject: String,
    /// Milliseconds since the epoch, as Gmail received it.
    date_ms: i64,
    snippet: String,
    attachments: Vec<EmailAttachment>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SearchPage {
    emails: Vec<EmailSummary>,
    next_page_token: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EmailDetail {
    #[serde(flatten)]
    summary: EmailSummary,
    to: String,
    cc: String,
    reply_to: String,
    message_id: String,
    references: String,
    /// The `text/plain` body, decoded from its charset.
    text: Option<String>,
    /// The `text/html` body, when there is no plain text; the webview turns it into text.
    html: Option<String>,
    /// The connected account's own address, so a reply leaves it out.
    me: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GmailStatus {
    connected: bool,
    gmail: bool,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Sent {
    id: String,
    thread_id: Option<String>,
}

// ── Reading parts ────────────────────────────────────────────────────────

fn header<'a>(headers: &'a [Header], name: &str) -> &'a str {
    headers
        .iter()
        .find(|header| header.name.eq_ignore_ascii_case(name))
        .map(|header| header.value.as_str())
        .unwrap_or("")
}

/// A parameter of a structured header (`charset`, `name`), unquoted.
fn parameter(value: &str, name: &str) -> Option<String> {
    value.split(';').skip(1).find_map(|item| {
        let (key, raw) = item.split_once('=')?;
        key.trim()
            .eq_ignore_ascii_case(name)
            .then(|| raw.trim().trim_matches('"').to_owned())
    })
}

/// Gmail's base64url, padded or not.
fn decode_base64url(data: &str) -> Option<Vec<u8>> {
    let clean: String = data
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '=')
        .collect();
    URL_SAFE_NO_PAD.decode(clean).ok()
}

/// Bytes in a part's declared charset; UTF-8 when absent or unknown.
fn decode_text(bytes: &[u8], content_type: &str) -> String {
    let encoding = parameter(content_type, "charset")
        .and_then(|label| encoding_rs::Encoding::for_label(label.as_bytes()))
        .unwrap_or(encoding_rs::UTF_8);
    encoding.decode(bytes).0.into_owned()
}

/// An image shown inside the email (a signature logo, say), not a file sent with it.
fn inline_image(part: &Part) -> bool {
    let disposition = header(&part.headers, "Content-Disposition").to_ascii_lowercase();
    !header(&part.headers, "Content-ID").is_empty() && !disposition.starts_with("attachment")
}

#[derive(Default)]
struct Walked {
    attachments: Vec<EmailAttachment>,
    text: Option<String>,
    html: Option<String>,
}

fn walk(message_id: &str, part: &Part, out: &mut Walked) {
    let content_type = header(&part.headers, "Content-Type");
    let named = !part.filename.is_empty();
    if let (true, Some(attachment_id)) = (named, part.body.attachment_id.as_ref()) {
        if !inline_image(part) {
            out.attachments.push(EmailAttachment {
                message_id: message_id.to_owned(),
                attachment_id: attachment_id.clone(),
                name: part.filename.clone(),
                mime: part.mime_type.clone(),
                size: part.body.size,
            });
        }
    } else if !named {
        let mime = part.mime_type.to_ascii_lowercase();
        let body = || {
            part.body
                .data
                .as_deref()
                .and_then(decode_base64url)
                .map(|bytes| decode_text(&bytes, content_type))
        };
        if mime == "text/plain" && out.text.is_none() {
            out.text = body();
        } else if mime == "text/html" && out.html.is_none() {
            out.html = body();
        }
    }
    for child in &part.parts {
        walk(message_id, child, out);
    }
}

fn summarize(message: &Message) -> (EmailSummary, Walked) {
    let mut walked = Walked::default();
    walk(&message.id, &message.payload, &mut walked);
    let headers = &message.payload.headers;
    let summary = EmailSummary {
        id: message.id.clone(),
        thread_id: message.thread_id.clone(),
        from: header(headers, "From").to_owned(),
        subject: header(headers, "Subject").to_owned(),
        date_ms: message.internal_date.parse().unwrap_or(0),
        snippet: decode_entities(&message.snippet),
        attachments: std::mem::take(&mut walked.attachments),
    };
    (summary, walked)
}

fn detail(message: &Message) -> EmailDetail {
    let (summary, walked) = summarize(message);
    let headers = &message.payload.headers;
    EmailDetail {
        summary,
        to: header(headers, "To").to_owned(),
        cc: header(headers, "Cc").to_owned(),
        reply_to: header(headers, "Reply-To").to_owned(),
        message_id: header(headers, "Message-ID").to_owned(),
        references: header(headers, "References").to_owned(),
        html: if walked.text.is_none() {
            walked.html
        } else {
            None
        },
        text: walked.text,
        me: String::new(),
    }
}

/// Gmail's snippet escapes a few HTML entities.
fn decode_entities(text: &str) -> String {
    text.replace("&#39;", "'")
        .replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

/// Field selection for a search: headers and attachment ids, never bodies.
fn part_fields(depth: u8) -> String {
    let own = "mimeType,filename,headers,body(size,attachmentId)";
    if depth == 0 {
        own.to_owned()
    } else {
        format!("{own},parts({})", part_fields(depth - 1))
    }
}

// ── Checking what the webview sends ─────────────────────────────────────

fn gmail_id(value: &str) -> Result<&str> {
    (!value.is_empty() && value.len() <= 64 && value.bytes().all(|b| b.is_ascii_alphanumeric()))
        .then_some(value)
        .ok_or_else(|| "That email is not available.".into())
}

fn attachment_id(value: &str) -> Result<&str> {
    (!value.is_empty()
        && value.len() <= 4096
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
    .then_some(value)
    .ok_or_else(|| "That attachment is not available.".into())
}

/// A Message-ID without its angle brackets: printable ASCII, no spaces or brackets.
pub(crate) fn message_id(value: &str) -> Option<String> {
    let id = value.trim().trim_start_matches('<').trim_end_matches('>');
    (!id.is_empty()
        && id.len() <= 250
        && id
            .bytes()
            .all(|b| (0x21..=0x7e).contains(&b) && b != b'<' && b != b'>'))
    .then(|| id.to_owned())
}

/// Removes every control character, so a value cannot start a new header.
fn clean_header(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .to_owned()
}

#[derive(Debug, PartialEq, Clone)]
pub(crate) struct Address {
    name: Option<String>,
    email: String,
}

fn valid_email(email: &str) -> bool {
    let Some((local, domain)) = email.rsplit_once('@') else {
        return false;
    };
    !local.is_empty()
        && local.len() <= 64
        && local
            .chars()
            .all(|c| c.is_ascii_graphic() && !"<>()[]\\,;:\"@".contains(c))
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && domain
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

/// A list of addresses as people and mail headers write them: commas or
/// semicolons between them, quoted names may contain commas.
pub(crate) fn parse_addresses(input: &str) -> std::result::Result<Vec<Address>, String> {
    let mut items = Vec::new();
    let mut current = String::new();
    let (mut quoted, mut angle, mut escaped) = (false, false, false);
    for c in input.chars() {
        if escaped {
            current.push(c);
            escaped = false;
            continue;
        }
        match c {
            '\\' if quoted => {
                current.push(c);
                escaped = true;
                continue;
            }
            '"' => quoted = !quoted,
            '<' if !quoted => angle = true,
            '>' if !quoted => angle = false,
            ',' | ';' if !quoted && !angle => {
                items.push(std::mem::take(&mut current));
                continue;
            }
            _ => {}
        }
        current.push(c);
    }
    items.push(current);
    let mut addresses = Vec::new();
    for item in items {
        let item = clean_header(&item);
        if item.is_empty() {
            continue;
        }
        let (name, email) = match (item.rfind('<'), item.ends_with('>')) {
            (Some(open), true) => {
                let name = item[..open].trim();
                let name = name
                    .strip_prefix('"')
                    .and_then(|n| n.strip_suffix('"'))
                    .map(|n| n.replace("\\\"", "\"").replace("\\\\", "\\"))
                    .unwrap_or_else(|| name.to_owned());
                (
                    (!name.is_empty()).then_some(name),
                    item[open + 1..item.len() - 1].trim().to_owned(),
                )
            }
            _ => (None, item.clone()),
        };
        if !valid_email(&email) {
            return Err(format!("\"{item}\" is not an email address."));
        }
        addresses.push(Address { name, email });
    }
    Ok(addresses)
}

// ── Writing the email ────────────────────────────────────────────────────

/// RFC 2047 encoded-word for non-ASCII header text.
fn encode_word(text: &str) -> String {
    if text.is_ascii() {
        text.to_owned()
    } else {
        format!("=?UTF-8?B?{}?=", STANDARD.encode(text.as_bytes()))
    }
}

fn format_address(address: &Address) -> String {
    match address.name.as_deref() {
        None => address.email.clone(),
        Some(name) if !name.is_ascii() => format!("{} <{}>", encode_word(name), address.email),
        Some(name) => format!(
            "\"{}\" <{}>",
            name.replace('\\', "\\\\").replace('"', "\\\""),
            address.email
        ),
    }
}

fn wrap76(encoded: &str) -> String {
    encoded
        .as_bytes()
        .chunks(76)
        .map(|chunk| std::str::from_utf8(chunk).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("\r\n")
}

fn safe_mime(mime: &str) -> &str {
    let ok = mime.split_once('/').is_some_and(|(kind, sub)| {
        let token = |s: &str| {
            !s.is_empty()
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"!#$&^_.+-".contains(&b))
        };
        token(kind) && token(sub)
    });
    if ok {
        mime
    } else {
        "application/octet-stream"
    }
}

/// A file name safe in a header: no controls, quotes or path separators.
fn safe_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '"' | '\\' | '/'))
        .collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        "attachment".to_owned()
    } else {
        cleaned.to_owned()
    }
}

pub(crate) struct OutgoingFile {
    pub(crate) name: String,
    pub(crate) mime: String,
    pub(crate) bytes: Vec<u8>,
}

pub(crate) struct Outgoing<'a> {
    pub(crate) to: &'a [Address],
    pub(crate) cc: &'a [Address],
    pub(crate) subject: &'a str,
    pub(crate) text: &'a str,
    pub(crate) in_reply_to: Option<&'a str>,
    pub(crate) references: &'a [String],
    pub(crate) files: &'a [OutgoingFile],
}

pub(crate) fn build_mime(email: &Outgoing<'_>, boundary: &str) -> String {
    let mut out = String::new();
    let list = |addresses: &[Address]| {
        addresses
            .iter()
            .map(format_address)
            .collect::<Vec<_>>()
            .join(", ")
    };
    out.push_str(&format!("To: {}\r\n", list(email.to)));
    if !email.cc.is_empty() {
        out.push_str(&format!("Cc: {}\r\n", list(email.cc)));
    }
    out.push_str(&format!(
        "Subject: {}\r\n",
        encode_word(&clean_header(email.subject))
    ));
    if let Some(id) = email.in_reply_to {
        out.push_str(&format!("In-Reply-To: <{id}>\r\n"));
    }
    if !email.references.is_empty() {
        let chain = email
            .references
            .iter()
            .map(|id| format!("<{id}>"))
            .collect::<Vec<_>>()
            .join(" ");
        out.push_str(&format!("References: {chain}\r\n"));
    }
    out.push_str("MIME-Version: 1.0\r\n");
    out.push_str(&format!(
        "Content-Type: multipart/mixed; boundary=\"{boundary}\"\r\n\r\n"
    ));
    out.push_str(&format!("--{boundary}\r\n"));
    out.push_str(
        "Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n",
    );
    out.push_str(&wrap76(&STANDARD.encode(email.text.as_bytes())));
    out.push_str("\r\n");
    for file in email.files {
        let name = safe_file_name(&file.name);
        let ascii: String = name
            .chars()
            .map(|c| if c.is_ascii() { c } else { '_' })
            .collect();
        let extended =
            percent_encoding::utf8_percent_encode(&name, percent_encoding::NON_ALPHANUMERIC);
        out.push_str(&format!("--{boundary}\r\n"));
        out.push_str(&format!(
            "Content-Type: {}; name=\"{ascii}\"\r\n",
            safe_mime(&file.mime)
        ));
        out.push_str(&format!(
            "Content-Disposition: attachment; filename=\"{ascii}\"; filename*=UTF-8''{extended}\r\n"
        ));
        out.push_str("Content-Transfer-Encoding: base64\r\n\r\n");
        out.push_str(&wrap76(&STANDARD.encode(&file.bytes)));
        out.push_str("\r\n");
    }
    out.push_str(&format!("--{boundary}--\r\n"));
    out
}

/// The References chain of a reply: the original's chain, then the original.
fn reference_chain(original_references: &str, original: &str) -> Vec<String> {
    let mut chain: Vec<String> = original_references
        .split_whitespace()
        .filter_map(message_id)
        .collect();
    if !chain.iter().any(|id| id == original) {
        chain.push(original.to_owned());
    }
    // Long chains are trimmed from the start, keeping the first, as mail clients do.
    while chain.len() > 20 {
        chain.remove(1);
    }
    chain
}

// ── Network ──────────────────────────────────────────────────────────────

fn http() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|_| OFFLINE.into())
}

/// One Gmail call, its failures typed.
async fn gmail(request: reqwest::RequestBuilder) -> Result<String> {
    let token = access_token().await?;
    let response = request
        .bearer_auth(token.as_str())
        .send()
        .await
        .map_err(|_| GmailError::from(OFFLINE))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|_| GmailError::from(OFFLINE))?;
    match status.as_u16() {
        200..=299 => Ok(body),
        401 => Err(RECONNECT.into()),
        403 => Err(GmailError::scope()),
        404 => Err("That email is no longer in your Gmail.".into()),
        429 => Err("Gmail is busy. Try again in a minute.".into()),
        _ => Err("Gmail could not do that. Try again.".into()),
    }
}

async fn get_message(id: &str, fields: Option<&str>) -> Result<Message> {
    let client = http()?;
    let mut request = client
        .get(format!("{API}/messages/{}", gmail_id(id)?))
        .query(&[("format", "full")]);
    if let Some(fields) = fields {
        request = request.query(&[("fields", fields)]);
    }
    let body = gmail(request).await?;
    serde_json::from_str(&body).map_err(|_| "Gmail sent an unexpected reply.".into())
}

async fn get_attachment(message: &str, attachment: &str) -> Result<Vec<u8>> {
    let client = http()?;
    let body = gmail(client.get(format!(
        "{API}/messages/{}/attachments/{}",
        gmail_id(message)?,
        attachment_id(attachment)?
    )))
    .await?;
    let parsed: AttachmentBody = serde_json::from_str(&body)
        .map_err(|_| GmailError::from("Gmail sent an unexpected reply."))?;
    decode_base64url(&parsed.data).ok_or_else(|| "Gmail sent a damaged attachment.".into())
}

// ── Commands ─────────────────────────────────────────────────────────────

/// Whether this computer is connected to Google, and with Gmail allowed.
#[tauri::command]
pub(crate) fn gmail_status() -> Result<GmailStatus> {
    if !configured() {
        return Err(NOT_CONFIGURED.into());
    }
    let scopes = granted_scopes()?;
    Ok(GmailStatus {
        connected: scopes.is_some(),
        gmail: scopes.is_some_and(|scopes| {
            [GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE]
                .iter()
                .all(|scope| scopes.iter().any(|granted| granted == scope))
        }),
    })
}

/// Up to twenty emails matching a Gmail search, newest first, without bodies.
#[tauri::command]
pub(crate) async fn gmail_search(query: String, page_token: Option<String>) -> Result<SearchPage> {
    require(GMAIL_READ_SCOPE)?;
    let client = http()?;
    let mut request = client
        .get(format!("{API}/messages"))
        .query(&[("q", query.as_str()), ("maxResults", &PAGE.to_string())]);
    if let Some(token) = page_token.as_deref().filter(|token| !token.is_empty()) {
        request = request.query(&[("pageToken", token)]);
    }
    let list: ListResponse = serde_json::from_str(&gmail(request).await?)
        .map_err(|_| GmailError::from("Gmail sent an unexpected reply."))?;
    let fields = format!(
        "id,threadId,snippet,internalDate,payload({})",
        part_fields(5)
    );
    let emails = stream::iter(list.messages.into_iter().map(|m| m.id))
        .map(|id| {
            let fields = fields.clone();
            async move { get_message(&id, Some(&fields)).await }
        })
        .buffered(5)
        .map_ok(|message| summarize(&message).0)
        .try_collect()
        .await?;
    Ok(SearchPage {
        emails,
        next_page_token: list.next_page_token,
    })
}

/// One email: its headers, its text and its attachments.
#[tauri::command]
pub(crate) async fn gmail_message(id: String) -> Result<EmailDetail> {
    require(GMAIL_READ_SCOPE)?;
    let mut email = detail(&get_message(&id, None).await?);
    let client = http()?;
    let profile: Profile =
        serde_json::from_str(&gmail(client.get(format!("{API}/profile"))).await?)
            .unwrap_or_default();
    email.me = profile.email_address;
    Ok(email)
}

/// One attachment's bytes, raw.
#[tauri::command]
pub(crate) async fn gmail_attachment(
    message_id: String,
    attachment_id: String,
) -> Result<tauri::ipc::Response> {
    require(GMAIL_READ_SCOPE)?;
    Ok(tauri::ipc::Response::new(
        get_attachment(&message_id, &attachment_id).await?,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BuzzFile {
    /// The `buzz-media` address the window shows the file at.
    source: String,
    name: String,
    mime: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GmailFile {
    message_id: String,
    attachment_id: String,
    name: String,
    mime: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SendRequest {
    to: String,
    #[serde(default)]
    cc: String,
    subject: String,
    text: String,
    /// The Message-ID being answered, from a posted email's link.
    #[serde(default)]
    reply_to: Option<String>,
    #[serde(default)]
    buzz_files: Vec<BuzzFile>,
    #[serde(default)]
    gmail_files: Vec<GmailFile>,
}

fn megabytes(bytes: usize) -> String {
    format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
}

/// Shows the native confirmation; true only on Send.
async fn confirm<R: tauri::Runtime>(app: &tauri::AppHandle<R>, text: String) -> bool {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog()
        .message(text)
        .title("Send this email?")
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Send".into(),
            "Cancel".into(),
        ))
        .show(move |ok| {
            let _ = sender.send(ok);
        });
    receiver.await.unwrap_or(false)
}

/// Sends one email from the person's Gmail, after they confirm it natively.
/// Files go by reference: Buzz files are read from the relay here, Gmail
/// files from Gmail, so no file crosses from the webview.
#[tauri::command]
pub(crate) async fn gmail_send<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    webview: tauri::Webview<R>,
    host: tauri::State<'_, IdentityHost>,
    fi: tauri::State<'_, FederatedIdentity>,
    request: SendRequest,
) -> Result<Option<Sent>> {
    require(GMAIL_SEND_SCOPE)?;
    if webview.label() != "main" {
        return Err("Email can be sent only from the main Buzz window.".into());
    }
    let to = parse_addresses(&request.to)?;
    let cc = parse_addresses(&request.cc)?;
    if to.is_empty() {
        return Err("Add at least one address in To.".into());
    }
    let subject = clean_header(&request.subject);
    let reply = match request.reply_to.as_deref() {
        Some(value) => Some(message_id(value).ok_or("That email link is not valid.")?),
        None => None,
    };

    let mut files = Vec::new();
    let mut total = 0usize;
    for file in &request.buzz_files {
        let room = MAX_FILES_BYTES.saturating_sub(total);
        let bytes = crate::relay::attachment_bytes(
            &app,
            &webview,
            host.inner(),
            Some(fi.inner()),
            &file.source,
            room,
        )
        .await
        .map_err(|error| {
            GmailError::from(if error == "too large" {
                format!(
                    "The files come to more than {}, Gmail's limit.",
                    megabytes(MAX_FILES_BYTES)
                )
            } else {
                format!("Could not read {} from Buzz.", safe_file_name(&file.name))
            })
        })?;
        total += bytes.len();
        files.push(OutgoingFile {
            name: file.name.clone(),
            mime: file.mime.clone(),
            bytes,
        });
    }
    for file in &request.gmail_files {
        let bytes = get_attachment(&file.message_id, &file.attachment_id).await?;
        total += bytes.len();
        if total > MAX_FILES_BYTES {
            return Err(format!(
                "The files come to more than {}, Gmail's limit.",
                megabytes(MAX_FILES_BYTES)
            )
            .into());
        }
        files.push(OutgoingFile {
            name: file.name.clone(),
            mime: file.mime.clone(),
            bytes,
        });
    }

    // The thread and References of the email being answered, when the person has it.
    let mut thread_id = None;
    let mut references = Vec::new();
    if let Some(original) = reply.as_deref() {
        let client = http()?;
        let found: ListResponse = serde_json::from_str(
            &gmail(client.get(format!("{API}/messages")).query(&[
                ("q", format!("rfc822msgid:{original}")),
                ("maxResults", "1".into()),
            ]))
            .await?,
        )
        .unwrap_or_default();
        let mut original_references = String::new();
        if let Some(first) = found.messages.first() {
            let message = get_message(&first.id, Some("threadId,payload(headers)")).await?;
            thread_id = Some(message.thread_id.clone()).filter(|id| !id.is_empty());
            original_references = header(&message.payload.headers, "References").to_owned();
        }
        references = reference_chain(&original_references, original);
    }

    let names = |addresses: &[Address]| {
        addresses
            .iter()
            .map(format_address)
            .collect::<Vec<_>>()
            .join(", ")
    };
    let mut summary = format!("To: {}\n", names(&to));
    if !cc.is_empty() {
        summary.push_str(&format!("Cc: {}\n", names(&cc)));
    }
    summary.push_str(&format!("Subject: {subject}\n"));
    summary.push_str(&if files.is_empty() {
        "No attachments".to_owned()
    } else {
        format!(
            "{} attachment{} ({})",
            files.len(),
            if files.len() == 1 { "" } else { "s" },
            megabytes(total)
        )
    });
    if !confirm(&app, summary).await {
        return Ok(None);
    }

    let mut boundary = [0u8; 12];
    getrandom::fill(&mut boundary).map_err(|_| GmailError::from("Could not prepare the email."))?;
    let boundary = format!("k2-{}", hex_string(&boundary));
    let mime = build_mime(
        &Outgoing {
            to: &to,
            cc: &cc,
            subject: &subject,
            text: &request.text,
            in_reply_to: reply.as_deref(),
            references: &references,
            files: &files,
        },
        &boundary,
    );
    let metadata = match thread_id.as_deref() {
        Some(id) => serde_json::json!({ "threadId": id }),
        None => serde_json::json!({}),
    };
    let outer = format!("k2-upload-{}", hex_string(&boundary.as_bytes()[3..9]));
    let body = format!(
        "--{outer}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{metadata}\r\n--{outer}\r\nContent-Type: message/rfc822\r\n\r\n{mime}\r\n--{outer}--\r\n"
    );
    let client = http()?;
    let sent: Message = serde_json::from_str(
        &gmail(
            client
                .post(SEND_URL)
                .header(
                    "content-type",
                    format!("multipart/related; boundary={outer}"),
                )
                .body(body),
        )
        .await?,
    )
    .map_err(|_| GmailError::from("Gmail sent an unexpected reply."))?;
    Ok(Some(Sent {
        id: sent.id,
        thread_id: Some(sent.thread_id).filter(|id| !id.is_empty()),
    }))
}

fn hex_string(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(json: &str) -> Message {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn addresses_parse_quoted_names_with_commas_and_both_separators() {
        let list = parse_addresses(r#""Doe, John" <j@x.com>; a@b.co, Ana Lima <ana@lima.com.br>"#)
            .unwrap();
        assert_eq!(
            list,
            vec![
                Address {
                    name: Some("Doe, John".into()),
                    email: "j@x.com".into()
                },
                Address {
                    name: None,
                    email: "a@b.co".into()
                },
                Address {
                    name: Some("Ana Lima".into()),
                    email: "ana@lima.com.br".into()
                },
            ]
        );
        assert_eq!(parse_addresses("  ,  ").unwrap(), vec![]);
        assert!(parse_addresses("not an address").is_err());
        assert!(parse_addresses("a@b").is_err());
        assert!(parse_addresses("x <a@b.com>\r\nBcc: evil@x.com").is_err());
    }

    #[test]
    fn header_values_lose_control_characters() {
        assert_eq!(clean_header("Hi\r\nBcc: x@y.com\0"), "HiBcc: x@y.com");
    }

    #[test]
    fn message_ids_are_printable_without_brackets() {
        assert_eq!(
            message_id(" <abc.123@mail.x> "),
            Some("abc.123@mail.x".into())
        );
        assert_eq!(message_id("a b@c"), None);
        assert_eq!(message_id("a<b@c"), None);
        assert_eq!(message_id(""), None);
        assert_eq!(message_id(&"a".repeat(251)), None);
    }

    #[test]
    fn references_keep_the_chain_and_end_with_the_original() {
        assert_eq!(
            reference_chain("<a@x> <b@x>", "c@x"),
            vec!["a@x".to_owned(), "b@x".into(), "c@x".into()]
        );
        assert_eq!(reference_chain("<c@x>", "c@x"), vec!["c@x".to_owned()]);
    }

    fn decode_part(mime: &str, boundary_marker: &str) -> String {
        // The base64 text right after the headers of the first part with this marker.
        let start = mime.find(boundary_marker).unwrap();
        let rest = &mime[start..];
        let body_start = rest.find("\r\n\r\n").unwrap() + 4;
        let body_end = rest[body_start..].find("\r\n--").unwrap() + body_start;
        let joined: String = rest[body_start..body_end].split("\r\n").collect();
        String::from_utf8(STANDARD.decode(joined).unwrap()).unwrap()
    }

    #[test]
    fn mime_carries_headers_text_and_files() {
        let to = parse_addresses(r#""Doe, John" <j@x.com>, Zoë <z@x.com>"#).unwrap();
        let cc = parse_addresses("c@x.com").unwrap();
        let files = vec![
            OutgoingFile {
                name: "Invoice \"Dec\".pdf".into(),
                mime: "application/pdf".into(),
                bytes: b"%PDF".to_vec(),
            },
            OutgoingFile {
                name: "बिल.png".into(),
                mime: "image/png;evil\r\nX: y".into(),
                bytes: vec![0; 100],
            },
        ];
        let references = vec!["a@x".to_owned(), "orig@x".to_owned()];
        let mime = build_mime(
            &Outgoing {
                to: &to,
                cc: &cc,
                subject: "Re: बिल\r\nBcc: evil@x.com",
                text: "Hello\nthere",
                in_reply_to: Some("orig@x"),
                references: &references,
                files: &files,
            },
            "BOUNDARY",
        );
        assert!(mime.starts_with("To: \"Doe, John\" <j@x.com>, =?UTF-8?B?"));
        assert!(mime.contains("Cc: c@x.com\r\n"));
        assert!(mime.contains("In-Reply-To: <orig@x>\r\n"));
        assert!(mime.contains("References: <a@x> <orig@x>\r\n"));
        assert!(!mime.contains("\r\nBcc:"), "no injected header");
        let subject_line = mime.lines().find(|l| l.starts_with("Subject: ")).unwrap();
        let encoded = subject_line
            .trim_start_matches("Subject: =?UTF-8?B?")
            .trim_end_matches("?=");
        assert_eq!(
            String::from_utf8(STANDARD.decode(encoded).unwrap()).unwrap(),
            "Re: बिलBcc: evil@x.com"
        );
        assert_eq!(decode_part(&mime, "text/plain"), "Hello\nthere");
        assert!(mime.contains("filename=\"Invoice Dec.pdf\"; filename*=UTF-8''Invoice%20Dec%2Epdf"));
        assert!(mime.contains("Content-Type: application/octet-stream; name=\"___.png\""));
        assert!(mime.contains("filename*=UTF-8''%E0%A4%AC%E0%A4%BF%E0%A4%B2%2Epng"));
        assert!(mime.trim_end().ends_with("--BOUNDARY--"));
        assert!(mime.lines().all(|line| line.len() <= 998));
    }

    #[test]
    fn a_message_yields_its_text_files_and_skips_inline_images() {
        let message = part(
            r#"{
          "id":"m1","threadId":"t1","snippet":"Tom &amp; Jerry","internalDate":"1700000000000",
          "payload":{"mimeType":"multipart/mixed","headers":[
              {"name":"From","value":"A <a@x.com>"},{"name":"subject","value":"Bill"},
              {"name":"Message-ID","value":"<id1@x>"},{"name":"To","value":"me@k2alpha.ai"}],
            "parts":[
              {"mimeType":"multipart/alternative","parts":[
                {"mimeType":"text/plain","headers":[{"name":"Content-Type","value":"text/plain; charset=\"windows-1252\""}],
                 "body":{"data":"Q2Fm6Q"}},
                {"mimeType":"text/html","body":{"data":"PGI-aGk8L2I-"}}]},
              {"mimeType":"image/png","filename":"logo.png",
               "headers":[{"name":"Content-ID","value":"<logo>"},{"name":"Content-Disposition","value":"inline"}],
               "body":{"attachmentId":"att0","size":10}},
              {"mimeType":"application/pdf","filename":"bill.pdf","headers":[],
               "body":{"attachmentId":"att1","size":2048}},
              {"mimeType":"message/rfc822","filename":"","parts":[
                {"mimeType":"application/pdf","filename":"inner.pdf","body":{"attachmentId":"att2","size":5}}]}
            ]}}"#,
        );
        let detail = detail(&message);
        assert_eq!(detail.summary.from, "A <a@x.com>");
        assert_eq!(detail.summary.subject, "Bill");
        assert_eq!(detail.summary.snippet, "Tom & Jerry");
        assert_eq!(detail.summary.date_ms, 1_700_000_000_000);
        assert_eq!(detail.message_id, "<id1@x>");
        assert_eq!(detail.text.as_deref(), Some("Café"));
        assert_eq!(detail.html, None, "html only when there is no plain text");
        let names: Vec<_> = detail
            .summary
            .attachments
            .iter()
            .map(|a| a.name.as_str())
            .collect();
        assert_eq!(names, vec!["bill.pdf", "inner.pdf"]);
        assert_eq!(detail.summary.attachments[0].attachment_id, "att1");
    }

    #[test]
    fn html_only_email_returns_the_html() {
        let message = part(
            r#"{"id":"m2","payload":{"mimeType":"text/html","body":{"data":"PGI-aGk8L2I-"}}}"#,
        );
        let detail = detail(&message);
        assert_eq!(detail.text, None);
        assert_eq!(detail.html.as_deref(), Some("<b>hi</b>"));
    }

    #[test]
    fn ids_from_the_webview_are_checked() {
        assert!(gmail_id("18c2f0a9b1").is_ok());
        assert!(gmail_id("../x").is_err());
        assert!(attachment_id("ANGjdJ_x-1").is_ok());
        assert!(attachment_id("a/b").is_err());
    }

    #[test]
    fn errors_are_typed() {
        assert_eq!(GmailError::from(RECONNECT).code, "reconnect");
        assert_eq!(GmailError::from(OFFLINE).code, "offline");
        assert_eq!(GmailError::from("Something else").code, "error");
        assert_eq!(GmailError::scope().code, "scope");
    }

    #[test]
    fn search_fields_never_ask_for_bodies() {
        let fields = part_fields(2);
        assert!(!fields.contains("data"));
        assert_eq!(fields.matches("parts(").count(), 2);
    }

    #[test]
    fn mime_types_and_file_names_are_made_safe() {
        assert_eq!(safe_mime("application/pdf"), "application/pdf");
        assert_eq!(safe_mime("text/html; x"), "application/octet-stream");
        assert_eq!(safe_file_name("a\r\n\"b\"/c\\.txt"), "abc.txt");
        assert_eq!(safe_file_name("  "), "attachment");
    }
}
