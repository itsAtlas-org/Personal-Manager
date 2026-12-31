// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What Google said when it refused a request, and what PM says about it (#1316).
//!
//! Google answers a refusal with a page of JSON meant for a developer, and PM used to show the start
//! of it. The reply is kept here for the code that has to tell one refusal from another
//! ([`crate::error::Error::technical`]); the person reads [`GoogleRefusal::sentence`], and the log
//! gets [`GoogleRefusal::log_line`]: which of Google's services it was, the status and Google's reason codes,
//! never the reply itself, which can repeat an address, a file's name or an account.
//!
//! Only the start of a reply is kept, and Google's newer replies give the reason last. So everything PM
//! wants to know of one is read from the whole of it, before it is cut.

use reqwest::StatusCode;

/// The two hosts Google's own "turn this API on" links live on.
const CONSOLE_HOSTS: [&str; 2] = [
    "https://console.developers.google.com/",
    "https://console.cloud.google.com/",
];

/// A request Google refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoogleRefusal {
    status: StatusCode,
    /// The start of Google's reply. Read by PM's own checks only, never shown and never logged.
    detail: String,
    /// Boxed, so that every `Result` in PM stays small.
    codes: Box<Codes>,
    usage_limit: bool,
    api_disabled: bool,
    enable_link: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Codes {
    /// Google's reason codes, and its word for the status (`PERMISSION_DENIED`).
    reasons: Vec<String>,
    word: Option<String>,
    /// Which service it was, in PM's words. Empty where nobody said.
    service: &'static str,
}

impl GoogleRefusal {
    pub fn new(status: StatusCode, reply: &str) -> Self {
        let api_disabled = says_api_disabled(reply);
        Self {
            status,
            detail: crate::error::truncate_detail(reply),
            codes: Box::new(Codes {
                reasons: reason_codes(reply),
                word: codes_of(reply, "status").into_iter().next(),
                service: "",
            }),
            usage_limit: is_usage_limit(status, reply),
            api_disabled,
            enable_link: api_disabled.then(|| enable_link(reply)).flatten(),
        }
    }

    /// The same, with the service that was asked. Nothing else of the address is kept.
    pub fn asked_of(mut self, asked: &reqwest::Url) -> Self {
        self.codes.service = service(asked);
        self
    }

    pub fn status(&self) -> StatusCode {
        self.status
    }

    /// The status, the start of Google's reply and all its reason codes, as the checks in `drive.rs` read
    /// them.
    pub fn technical(&self) -> String {
        let cut_off: Vec<&str> = self
            .codes
            .reasons
            .iter()
            .map(String::as_str)
            .filter(|code| !self.detail.contains(code))
            .collect();
        let more = match cut_off.is_empty() {
            true => String::new(),
            false => format!(" [{}]", cut_off.join(", ")),
        };
        format!(
            "Google API request failed ({}): {}{more}",
            self.status, self.detail
        )
    }

    /// For the log: the service, the status, and Google's codes where it gave any.
    pub fn log_line(&self) -> String {
        let service = match self.codes.service {
            "" => String::new(),
            service => format!("{service} "),
        };
        let codes: Vec<&str> = self
            .codes
            .word
            .iter()
            .chain(&self.codes.reasons)
            .map(String::as_str)
            .collect();
        let codes = match codes.is_empty() {
            true => String::new(),
            false => format!(": {}", codes.join(", ")),
        };
        format!(
            "google: {service}request refused ({}{codes})",
            self.status.as_u16()
        )
    }

    /// What the person reads. The number stays, in brackets at the end: it is what someone helping
    /// them will ask for.
    pub fn sentence(&self) -> String {
        let code = self.status.as_u16();
        if self.api_disabled {
            // `calendarApiDisabled` in CalendarConnection.tsx recognises this by "isn't turned on".
            let link = match &self.enable_link {
                Some(link) => format!(": {link}"),
                None => " (it's in the Google Cloud console).".to_string(),
            };
            return format!(
                "The Google API this needs isn't turned on in your Google Cloud project (Google \
                 error {code}). Turn it on, wait a few minutes, then try again{link}"
            );
        }
        let words =
            if self.usage_limit {
                "Google asked PM to slow down. Wait a few minutes, then try again."
            } else {
                match code {
                403 if self.codes.reasons.iter().any(|r| r == "exportSizeLimitExceeded") => {
                    "This file is too large for Google to hand over as text."
                }
                401 => {
                    "Google didn't accept this account's sign-in. Reconnect the account in \
                     Settings → Connectors."
                }
                403 => {
                    "Google didn't allow this. The account may not have access to it, or PM may \
                     not have the permission it needs. If it keeps happening, reconnect the \
                     account in Settings → Connectors."
                }
                404 | 410 => {
                    "Google couldn't find this. It may have been deleted or moved, or this account \
                     may no longer have access to it."
                }
                500..=599 => {
                    "Google is having a problem at the moment. Try again in a few minutes."
                }
                _ => "Google couldn't do what PM asked. Try again in a few minutes.",
            }
            };
        format!("{words} (Google error {code})")
    }
}

/// Whether a reply is Google refusing because the API is off in the project, not because the caller
/// lacks the grant.
pub(crate) fn says_api_disabled(reply: &str) -> bool {
    [
        "SERVICE_DISABLED",
        "accessNotConfigured",
        "has not been used in project",
    ]
    .iter()
    .any(|marker| reply.contains(marker))
}

/// Whether a reply names a usage limit. Google sends those as a 429, or as a 403 with one of these.
pub(crate) fn names_a_usage_limit(reply: &str) -> bool {
    ["rateLimitExceeded", "userRateLimitExceeded", "usageLimits"]
        .iter()
        .any(|marker| reply.contains(marker))
}

fn is_usage_limit(status: StatusCode, reply: &str) -> bool {
    status == StatusCode::TOO_MANY_REQUESTS
        || (status == StatusCode::FORBIDDEN && names_a_usage_limit(reply))
}

/// Google's own link for turning the API on, from its reply. Only a page on one of its two console
/// hosts, and only the characters such a link is made of.
pub(crate) fn enable_link(reply: &str) -> Option<String> {
    let (start, host) = CONSOLE_HOSTS
        .iter()
        .filter_map(|h| reply.find(h).map(|at| (at, *h)))
        .min_by_key(|(at, _)| *at)?;
    let link: String = reply[start..]
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || "/._-?=&%:~".contains(*c))
        .collect();
    let link = link.trim_end_matches(['.', ',', ':']).to_string();
    // Longer than the host it matched: a bare host isn't where to turn the API on.
    (link.len() > host.len()).then_some(link)
}

/// Whether a word from a reply is safe to log as one of Google's codes: one short word of letters,
/// digits and `_`.
pub(crate) fn is_reason_code(word: &str) -> bool {
    !word.is_empty()
        && word.len() <= 40
        && word.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Which of Google's services an address belongs to. The newer ones have a name of their own under
/// `googleapis.com`, the older ones a path.
fn service(asked: &reqwest::Url) -> &'static str {
    let host = asked.host_str().unwrap_or_default();
    let path = asked.path();
    let path = path.strip_prefix("/upload").unwrap_or(path);
    match host.strip_suffix(".googleapis.com") {
        Some("docs") => "Docs",
        Some("sheets") => "Sheets",
        Some("gmail") => "Gmail",
        Some("people") => "Contacts",
        Some("oauth2" | "openidconnect") => "sign-in",
        _ if path.starts_with("/drive/") => "Drive",
        _ if path.starts_with("/calendar/") => "Calendar",
        _ if path.starts_with("/oauth2/") => "sign-in",
        _ => "another service's",
    }
}

/// The `"reason": "…"` codes in a reply. A code is one short word of letters, digits and `_`;
/// anything else isn't a code, and is left out of the log.
pub fn reason_codes(reply: &str) -> Vec<String> {
    codes_of(reply, "reason")
}

fn codes_of(reply: &str, name: &str) -> Vec<String> {
    let mut codes: Vec<String> = Vec::new();
    for after in reply.split(&format!("\"{name}\"")).skip(1) {
        let value = after.trim_start().strip_prefix(':').map(str::trim_start);
        let Some(code) = value
            .and_then(|v| v.strip_prefix('"'))
            .and_then(|v| v.split_once('"'))
            .map(|(code, _)| code)
        else {
            continue;
        };
        if is_reason_code(code) && !codes.iter().any(|c| c == code) {
            codes.push(code.to_string());
        }
    }
    codes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refused(code: u16, reply: &str) -> GoogleRefusal {
        GoogleRefusal::new(StatusCode::from_u16(code).unwrap(), reply)
    }

    const DISABLED: &str = r#"{"error":{"code":403,"message":"Google Calendar API has not been used in project 123 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/calendar-json.googleapis.com/overview?project=123 then retry.","errors":[{"reason":"accessNotConfigured"}],"status":"PERMISSION_DENIED"}}"#;

    /// Google's reply can repeat anything the request held. None of it reaches the screen or the log.
    #[test]
    fn neither_the_sentence_nor_the_log_line_repeats_googles_reply() {
        let reply = r#"{"error":{"errors":[{"reason":"insufficientPermissions","message":"me@example.com can't read Tax 2025"}]}}"#;
        for code in [400, 401, 403, 404, 410, 429, 500, 503] {
            let r = refused(code, reply);
            for shown in [r.sentence(), r.log_line()] {
                for part in ["me@example.com", "Tax 2025", "{", "\"message\""] {
                    assert!(!shown.contains(part), "{code}: {shown}");
                }
                assert!(shown.contains(&code.to_string()), "{code}: {shown}");
            }
            assert!(
                r.technical().contains("Tax 2025"),
                "PM's checks still read it"
            );
        }
        assert_eq!(
            refused(403, reply).log_line(),
            "google: request refused (403: insufficientPermissions)"
        );
        assert_eq!(refused(500, "").log_line(), "google: request refused (500)");
    }

    /// The shape of Google's newer replies: a long sentence first, and the reason after it.
    #[test]
    fn a_reason_at_the_end_of_a_long_reply_is_still_read() {
        let long = |reason: &str| {
            let words = "me@example.com is told at length what to do about it. ".repeat(12);
            let reply = format!(
                r#"{{"error":{{"code":403,"message":"{words}","status":"PERMISSION_DENIED","details":[{{"reason":"{reason}"}}]}}}}"#
            );
            refused(403, &reply)
        };
        // Its address stands nowhere but in the document editor (INVARIANTS.md I-43), so not whole here.
        let docs = format!("https://{}.googleapis.com/v1/documents/1AbC", "docs");
        let off = long("SERVICE_DISABLED").asked_of(&docs.parse().unwrap());
        assert!(!off.detail.contains("SERVICE_DISABLED"), "it was cut off");
        assert_eq!(
            off.log_line(),
            "google: Docs request refused (403: PERMISSION_DENIED, SERVICE_DISABLED)"
        );
        assert!(off.sentence().contains("isn't turned on"));
        assert!(says_api_disabled(&off.technical()));
        let limited = long("rateLimitExceeded");
        assert!(limited.sentence().contains("slow down"));
        assert!(names_a_usage_limit(&limited.technical()));
        assert!(long("exportSizeLimitExceeded")
            .sentence()
            .contains("too large"));
    }

    #[test]
    fn the_log_names_the_service_and_nothing_else_of_the_address() {
        for (asked, says) in [
            ("https://www.googleapis.com/drive/v3/files/1AbC", "Drive"),
            (
                "https://www.googleapis.com/upload/drive/v3/files/1AbC",
                "Drive",
            ),
            (
                "https://www.googleapis.com/calendar/v3/calendars/me%40example.com/events",
                "Calendar",
            ),
            (
                "https://sheets.googleapis.com/v4/spreadsheets/1AbC",
                "Sheets",
            ),
            (
                "https://people.googleapis.com/v1/people/me/connections",
                "Contacts",
            ),
            ("https://www.googleapis.com/oauth2/v3/userinfo", "sign-in"),
            ("https://www.googleapis.com/1AbC", "another service's"),
        ] {
            let line = refused(403, "")
                .asked_of(&asked.parse().unwrap())
                .log_line();
            assert_eq!(line, format!("google: {says} request refused (403)"));
        }
    }

    #[test]
    fn a_reason_that_is_not_a_code_stays_out_of_the_log() {
        let r = refused(
            403,
            r#"{"reason":"me@example.com is over quota","x":{"reason" : "quota_1"}}"#,
        );
        assert_eq!(r.log_line(), "google: request refused (403: quota_1)");
    }

    #[test]
    fn each_kind_of_refusal_says_what_to_do_about_it() {
        let says = |code, reply: &str| refused(code, reply).sentence();
        assert!(says(401, "").contains("Reconnect the account"));
        assert!(says(403, "insufficientPermissions").contains("may not have access"));
        assert!(says(404, "").contains("couldn't find"));
        let long = says(403, r#"{"reason":"exportSizeLimitExceeded"}"#);
        assert!(
            long.contains("too large") && !long.contains("reconnect"),
            "{long}"
        );
        assert!(says(503, "").contains("having a problem"));
        // A throttle arrives under either status, and reconnecting would not help with it.
        for limited in [
            says(429, ""),
            says(403, r#"{"reason":"userRateLimitExceeded"}"#),
        ] {
            assert!(limited.contains("slow down"), "{limited}");
            assert!(!limited.to_lowercase().contains("reconnect"), "{limited}");
        }
    }

    #[test]
    fn an_api_that_is_off_comes_with_the_link_that_turns_it_on() {
        let s = refused(403, DISABLED).sentence();
        assert!(s.contains("isn't turned on"), "{s}");
        assert!(
            s.ends_with(": https://console.developers.google.com/apis/api/calendar-json.googleapis.com/overview?project=123"),
            "{s}"
        );
        // No link, or one that isn't Google's console: no link is offered.
        for reply in [
            "SERVICE_DISABLED",
            "SERVICE_DISABLED https://example.com/enable",
        ] {
            let s = refused(403, reply).sentence();
            assert!(
                s.contains("isn't turned on") && !s.contains("https://"),
                "{s}"
            );
        }
    }
}
