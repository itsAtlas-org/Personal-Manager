// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "Link everything at once": one page at Google or Microsoft that asks for every service of an account,
//! with the right to change things there, for a person who doesn't mind saying yes to all of it.
//!
//! **PM keeps it in parts.** Each service still has a sign-in of its own in the keychain, as when it is
//! linked by itself, so each is used, reconnected and taken out by itself. The parts share the one refresh
//! token the page gave, and that opens everything. So a part names only its own service's permissions, and
//! asks for a pass with those and no others each time it renews one ([`Pass`]).

use serde::{Deserialize, Serialize};

/// A service of an account at Google or Microsoft.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Service {
    Calendar,
    Contacts,
    /// Google Drive or OneDrive.
    Files,
    Mail,
}

/// Each service once, in the order they are linked in.
pub fn in_order(mut services: Vec<Service>) -> Vec<Service> {
    services.sort();
    services.dedup();
    services
}

/// The permissions in `sets`, each once, in the order they come.
pub fn together(sets: impl IntoIterator<Item = String>) -> String {
    let mut all: Vec<String> = Vec::new();
    for set in sets {
        for one in set.split_ascii_whitespace() {
            if !all.iter().any(|a| a == one) {
                all.push(one.to_string());
            }
        }
    }
    all.join(" ")
}

/// What a renewal asks the provider for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pass<'a> {
    /// What the sign-in was given, which is what a provider answers when it isn't told.
    Whole,
    /// These permissions only: a part of a sign-in that holds more.
    Only(&'a str),
}

impl<'a> Pass<'a> {
    pub fn of(part: bool, scope: Option<&'a str>) -> Self {
        match scope.map(str::trim) {
            Some(scope) if part && !scope.is_empty() => Pass::Only(scope),
            _ => Pass::Whole,
        }
    }

    /// The form a renewal sends: `base`, and the permissions if it asks for some only.
    pub fn form<'f>(self, base: &[(&'f str, &'f str)]) -> Vec<(&'f str, &'f str)>
    where
        'a: 'f,
    {
        let mut form = base.to_vec();
        if let Pass::Only(scope) = self {
            form.push(("scope", scope));
        }
        form
    }

    /// Whether to ask again for a whole pass, when the provider answered `status`: it wouldn't give one
    /// with these permissions alone. A sign-in that is over is refused the second time too.
    pub fn ask_whole_after(self, status: u16) -> bool {
        matches!(self, Pass::Only(_)) && status == 400
    }
}

/// The permissions a renewed sign-in is known to hold. A part goes on naming its own: the provider may
/// list the whole sign-in's, which this part must not take for its own. Otherwise the answer counts, and
/// what was known before where it says nothing: a renewal never takes a permission away.
pub fn scope_after_renewal(
    part: bool,
    known: Option<String>,
    answered: Option<String>,
) -> Option<String> {
    if part {
        known.or(answered)
    } else {
        answered.or(known)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn services_and_permissions_come_once_and_in_order() {
        use Service::*;
        assert_eq!(
            in_order(vec![Mail, Calendar, Mail, Files]),
            [Calendar, Files, Mail]
        );
        assert_eq!(together(["a b".into(), "b  c a".into()]), "a b c");
        assert_eq!(serde_json::to_string(&Files).unwrap(), "\"files\"");
    }

    #[test]
    fn a_part_asks_for_its_own_permissions_and_no_more() {
        let base = [("grant_type", "refresh_token"), ("refresh_token", "r")];
        let part = Pass::of(true, Some("mail.read"));
        assert_eq!(part.form(&base).last(), Some(&("scope", "mail.read")));
        assert!(part.ask_whole_after(400));
        assert!(!part.ask_whole_after(503));
        for whole in [
            Pass::of(false, Some("mail.read")),
            Pass::of(true, None),
            Pass::of(true, Some(" ")),
        ] {
            assert_eq!(whole, Pass::Whole);
            assert_eq!(whole.form(&base), base);
            assert!(!whole.ask_whole_after(400));
        }
    }

    #[test]
    fn a_renewed_part_keeps_to_its_own_permissions() {
        let some = |s: &str| Some(s.to_string());
        let all = some("mail.read calendar");
        assert_eq!(
            scope_after_renewal(true, some("mail.read"), all.clone()),
            some("mail.read")
        );
        assert_eq!(scope_after_renewal(true, None, all.clone()), all);
        assert_eq!(
            scope_after_renewal(false, some("mail.read"), all.clone()),
            all
        );
        assert_eq!(scope_after_renewal(false, all.clone(), None), all);
    }
}
