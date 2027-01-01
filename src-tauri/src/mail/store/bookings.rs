// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which mails may hold a booking, going by the words of their subject, which PM has of all mail. It only
//! says where to look: what is in one, its page says itself (`mail/bookings.rs`). So a word too many costs a
//! look and nothing else, and the words are many.
//!
//! Spam, the bin and drafts are left out, as everywhere, and so is what the person sent.

use std::collections::HashSet;

use rusqlite::Connection;

use super::{Result, AWAY};

/// In English, German, French, Spanish, Italian, Portuguese, Dutch, Hindi and Chinese.
const WORDS: &[&str] = &[
    "flight",
    "boarding pass",
    "e-ticket",
    "eticket",
    "your ticket",
    "train ticket",
    "itinerary",
    "booking",
    "reservation",
    "check-in",
    "check in",
    "your trip",
    "your stay",
    "hotel",
    "airbnb",
    "flug",
    "bordkarte",
    "buchung",
    "reservierung",
    "reiseplan",
    "zugticket",
    "fahrkarte",
    "unterkunft",
    "votre vol",
    "vol pour",
    "vols",
    "vol n",
    "carte d'embarquement",
    "billet",
    "r\u{e9}servation",
    "itin\u{e9}raire",
    "s\u{e9}jour",
    "vuelo",
    "reserva",
    "tarjeta de embarque",
    "itinerario",
    "estancia",
    "volo",
    "prenotazione",
    "carta d'imbarco",
    "biglietto",
    "soggiorno",
    "seu voo",
    "do voo",
    "cart\u{e3}o de embarque",
    "itiner\u{e1}rio",
    "bilhete",
    "vlucht",
    "boeking",
    "instapkaart",
    "treinkaart",
    "verblijf",
    "उड़ान",
    "बुकिंग",
    "होटल",
    "टिकट",
    "航班",
    "机票",
    "酒店",
    "预订",
    "行程",
    "登机",
];

/// Where a mail is, for its page to be asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToLook {
    pub id: i64,
    pub source_id: String,
    pub received_at: String,
    /// Gmail's or Outlook's own id.
    pub remote_id: Option<String>,
    /// And where it is in a mailbox that is read by IMAP.
    pub path: String,
    pub uid_validity: Option<u64>,
    pub uid: u32,
}

/// The mails of every account that look like a booking by their subject. What came through a mailing list,
/// which is mostly offers, stands after the rest; of each the newest first.
pub fn maybe_bookings(conn: &Connection) -> Result<Vec<ToLook>> {
    let words = vec!["m.subject LIKE ?"; WORDS.len()].join(" OR ");
    let rows = conn
        .prepare(&format!(
            "SELECT m.id, f.source_id, m.received_at, m.remote_id, COALESCE(at.path, f.path), \
                    COALESCE(at.uid_validity, f.uid_validity), COALESCE(w.uid, m.uid), m.message_id \
               FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
               LEFT JOIN mail_later_was w ON w.mail = m.id \
               LEFT JOIN mail_folders at ON at.id = w.folder_id \
              WHERE f.role NOT IN {AWAY} AND f.role != 'sent' AND ({words}) \
                AND NOT EXISTS (SELECT 1 FROM mail_labels l JOIN mail_folders g ON g.id = l.folder_id \
                                 WHERE l.message_id = m.id AND g.role = 'sent') \
              ORDER BY m.list_id IS NOT NULL, m.received_at DESC, m.id DESC"
        ))?
        .query_map(
            rusqlite::params_from_iter(WORDS.iter().map(|w| format!("%{w}%"))),
            |r| {
                Ok((
                    r.get::<_, Option<String>>(7)?,
                    ToLook {
                        id: r.get(0)?,
                        source_id: r.get(1)?,
                        received_at: r.get(2)?,
                        remote_id: r.get(3)?,
                        path: r.get(4)?,
                        uid_validity: r.get::<_, Option<i64>>(5)?.map(|v| v as u64),
                        uid: r.get(6)?,
                    },
                ))
            },
        )?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    // One mail can lie in two folders of an iCloud account, or have come to two accounts.
    let mut seen = HashSet::new();
    Ok(rows
        .into_iter()
        .filter(|(id, _)| id.as_ref().is_none_or(|id| seen.insert(id.clone())))
        .map(|(_, mail)| mail)
        .collect())
}

#[cfg(test)]
#[path = "bookings_tests.rs"]
mod tests;
