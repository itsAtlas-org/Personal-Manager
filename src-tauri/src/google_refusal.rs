// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What Google said when it refused a request, and what PM says about it (#1316).
//!
//! Google answers a refusal with a page of JSON meant for a developer, and PM used to show the start
//! of it. The reply is kept here for the code that has to tell one refusal from another
//! ([`crate::error::Error::technical`]); the person reads [`GoogleRefusal::sentence`], and the log
//! gets [`GoogleRefusal::log_line`]: the status and Google's reason codes, never the reply itself,
//! which can repeat an address, a file's name or an account.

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
    api_disabled: bool,
    enable_link: Option<String>,
}

impl GoogleRefusal {
    pub fn new(status: StatusCode, reply: &str) -> Self {
        let api_disabled = says_api_disabled(reply);
        Self {
            status,
            detail: crate::error::truncate_detail(reply),
            api_disabled,
            enable_link: api_disabled.then(|| enable_link(reply)).flatten(),
        }
    }

    pub fn status(&self) -> StatusCode {
        self.status
    }

    /// The status and the start of Google's reply, as the checks in `drive.rs` read them.
    pub fn technical(&self) -> String {
        format!(
            "Google API request failed ({}): {}",
            self.status, self.detail
        )
    }

    /// For the log: the status, and Google's reason codes where it gave any.
    pub fn log_line(&self) -> String {
        let reasons = reason_codes(&self.detail);
        if reasons.is_empty() {
            format!("google: request refused ({})", self.status.as_u16())
        } else {
            format!(
                "google: request refused ({}: {})",
                self.status.as_u16(),
                reasons.join(", ")
            )
        }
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
        let words = if is_usage_limit(self.status, &self.detail) {
            "Google asked PM to slow down. Wait a few minutes, then try again."
        } else {
            match code {
                403 if self.detail.contains("exportSizeLimitExceeded") => {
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

/// The `"reason": "…"` codes in a reply. A code is one short word of letters, digits and `_`;
/// anything else isn't a code, and is left out of the log.
pub fn reason_codes(reply: &str) -> Vec<String> {
    let mut codes: Vec<String> = Vec::new();
    for after in reply.split("\"reason\"").skip(1) {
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
