// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM sends back exactly as it read it, and must find again: the lines of a card it has no word for.
//! PM can't put one back once it is gone, so a card that comes back without one ends the sends of the
//! account ([`crate::contacts_sync::sending_stopped`]).

use crate::people_google::map::LeftAlone;

/// The lines worth stopping for, with what they are to a user. Others (`REV`, `PRODID`, what Apple works out
/// of a photo) are Apple's own to write anew.
const WATCHED: [(&str, &str); 6] = [
    ("PHOTO", "a photo"),
    ("X-PHONETIC-FIRST-NAME", "a phonetic name"),
    ("X-PHONETIC-MIDDLE-NAME", "a phonetic name"),
    ("X-PHONETIC-LAST-NAME", "a phonetic name"),
    ("IMPP", "a chat name"),
    ("X-SOCIALPROFILE", "a social profile"),
];

/// How many of each of them a card has, by the line's name whichever group it is in.
pub fn on(card: &str) -> LeftAlone {
    let mut has = LeftAlone::new();
    for line in card.lines().filter(|l| !l.starts_with([' ', '\t'])) {
        let head = line.split([':', ';']).next().unwrap_or("");
        let own = head.rsplit('.').next().unwrap_or(head).trim();
        if let Some((name, _)) = WATCHED.iter().find(|(n, _)| own.eq_ignore_ascii_case(n)) {
            *has.entry(name.to_string()).or_default() += 1;
        }
    }
    has
}

/// What of the card `was` is in the text PM `sent` as well.
pub fn sent_back(was: &str, sent: &str) -> LeftAlone {
    let sent = on(sent);
    let mut left = on(was);
    left.retain(|name, n| {
        *n = (*n).min(sent.get(name).copied().unwrap_or(0));
        *n > 0
    });
    left
}

/// What a card had when PM last wrote it and `now` doesn't, in a user's words.
pub fn lost(left: &LeftAlone, now: &LeftAlone) -> Option<&'static str> {
    let of = |all: &LeftAlone, name: &str| all.get(name).copied().unwrap_or(0);
    let mut watched = WATCHED.iter();
    watched
        .find(|(name, _)| of(now, name) < of(left, name))
        .map(|(_, what)| *what)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_pm_left_alone_that_is_gone_is_told_and_nothing_else_is() {
        let card = |lines: &str| format!("BEGIN:VCARD\r\nN:Example;Dee;;;\r\n{lines}END:VCARD\r\n");
        let was = card("PHOTO;ENCODING=b:/9j\r\n PHOTO\r\nitem1.IMPP:xmpp:dee\r\nREV:1\r\n");
        let lost = |sent: &str, now: &str| lost(&sent_back(&was, sent), &on(now));
        assert_eq!(lost(&was, &was), None);
        // Another form of the same line, and lines Apple writes anew.
        let other = card("photo;VALUE=uri:https://example.org/1\r\nIMPP:xmpp:dee\r\n");
        assert_eq!(lost(&was, &other), None);
        let no_photo = card("item1.IMPP:xmpp:dee\r\nREV:2\r\n");
        assert_eq!(lost(&was, &no_photo), Some("a photo"));
        assert_eq!(lost(&was, &card("PHOTO:/9j\r\n")), Some("a chat name"));
        // One PM took off itself.
        assert_eq!(lost(&no_photo, &no_photo), None);
    }
}
