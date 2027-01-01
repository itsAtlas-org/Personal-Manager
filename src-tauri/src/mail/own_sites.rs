// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The sites the person has to do with, read out of PM's copy of their mail, for [`crate::lookalike`]. Held
//! in memory while PM is unlocked, and nowhere else.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};

use crate::error::Result;
use crate::lookalike::{Own, Sender};

/// How long they are good for: they change slowly, and to read them PM goes through every mail it has.
const GOOD_FOR: Duration = Duration::from_secs(30 * 60);

/// How many mails are read in one go. Between two, whoever else wants the store gets it.
const AT_ONCE: i64 = 4_000;

/// The sites as they were last read, and of which store.
#[derive(Default)]
pub struct Kept {
    own: Mutex<Option<(u64, Instant, Arc<Own>)>>,
    /// Two who ask at once wait for the same reading.
    reading: Mutex<()>,
}

impl Kept {
    /// The sites in the store of this `epoch`. `part` is [`Read::part`] over that store.
    pub fn get(
        &self,
        epoch: u64,
        mut part: impl FnMut(&mut Read, i64) -> Result<Option<i64>>,
    ) -> Result<Arc<Own>> {
        let _one = self.reading.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(own) = self.young(epoch) {
            return Ok(own);
        }
        let mut read = Read::default();
        let mut after = Some(0);
        while let Some(id) = after {
            after = part(&mut read, id)?;
        }
        let senders: Vec<Sender> = read.senders.into_values().collect();
        let own = Arc::new(Own::new(
            &read.written.into_iter().collect::<Vec<_>>(),
            &senders,
        ));
        *self.held() = Some((epoch, Instant::now(), own.clone()));
        Ok(own)
    }

    fn young(&self, epoch: u64) -> Option<Arc<Own>> {
        let held = self.held();
        let (of, when, own) = held.as_ref()?;
        (*of == epoch && when.elapsed() < GOOD_FOR).then(|| own.clone())
    }

    fn held(&self) -> std::sync::MutexGuard<'_, Option<(u64, Instant, Arc<Own>)>> {
        self.own.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn forget(&self) {
        *self.held() = None;
    }
}

/// What was read so far.
#[derive(Default)]
pub struct Read {
    /// Every address the person wrote to.
    written: HashSet<String>,
    /// Everybody who wrote to them, without what lies in Spam or the bin.
    senders: HashMap<String, Sender>,
}

impl Read {
    /// Read the next mails after the one with this id. Where to go on, or `None` after the last.
    pub fn part(&mut self, conn: &Connection, after: i64) -> Result<Option<i64>> {
        let last: i64 =
            conn.query_row("SELECT COALESCE(MAX(id), 0) FROM mail_messages", [], |r| {
                r.get(0)
            })?;
        let until = after + AT_ONCE;
        let in_one_of = |roles: &str| {
            format!(
                "(m.folder_id IN (SELECT id FROM mail_folders WHERE role IN ({roles})) \
                  OR EXISTS (SELECT 1 FROM mail_labels l JOIN mail_folders f ON f.id = l.folder_id \
                              WHERE l.message_id = m.id AND f.role IN ({roles})))"
            )
        };
        let mut written = conn.prepare_cached(&format!(
            "SELECT DISTINCT lower(json_extract(p.value, '$.address')) \
               FROM mail_messages m JOIN json_each(m.recipients) l JOIN json_each(l.value) p \
              WHERE m.id > ?1 AND m.id <= ?2 AND {} \
                AND json_extract(p.value, '$.address') LIKE '%_@_%'",
            in_one_of("'sent'")
        ))?;
        for address in written.query_map(params![after, until], |r| r.get(0))? {
            self.written.insert(address?);
        }
        let mut senders = conn.prepare_cached(&format!(
            "SELECT from_address, COUNT(*), MIN(received_at), MAX(received_at) FROM mail_messages m \
              WHERE m.id > ?1 AND m.id <= ?2 AND from_address LIKE '%_@_%' AND NOT {} \
              GROUP BY from_address",
            in_one_of("'junk', 'trash'")
        ))?;
        let found = senders.query_map(params![after, until], |r| {
            Ok(Sender {
                address: r.get(0)?,
                mails: r.get::<_, u32>(1)? as usize,
                first: r.get(2)?,
                last: r.get(3)?,
            })
        })?;
        for one in found {
            let one = one?;
            match self.senders.get_mut(&one.address) {
                Some(all) => {
                    all.mails += one.mails;
                    all.first = all.first.clone().min(one.first);
                    all.last = all.last.clone().max(one.last);
                }
                None => {
                    self.senders.insert(one.address.clone(), one);
                }
            }
        }
        Ok((until < last).then_some(until))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lookalike::looks_like;
    use crate::mail::store::{link_gmail, Role};

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const SOURCE: &str = "gmail:sam@example.org";

    fn folder(conn: &Connection, role: Role) -> i64 {
        conn.execute(
            "INSERT INTO mail_folders(source_id, path, name, role) VALUES (?1, ?2, ?2, ?2)",
            [SOURCE, role.word()],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    fn put(conn: &Connection, folder: i64, from: &str, to: &str, month: u32) -> i64 {
        conn.execute(
            "INSERT INTO mail_messages(folder_id, uid, from_name, from_address, recipients, subject, \
                    received_at, seen, flagged, answered, files) \
             VALUES (?1, (SELECT COALESCE(MAX(uid), 0) + 1 FROM mail_messages WHERE folder_id = ?1), '', ?2, json_object('to', \
                     json_array(json_object('name', '', 'address', ?3))), 'Hello', ?4, 1, 0, 0, '[]')",
            rusqlite::params![folder, from, to, format!("2026-{month:02}-05T10:00:00.000Z")],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    #[test]
    fn own_sites_come_from_what_was_sent_and_from_years_of_mail_outside_of_spam() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        link_gmail(&conn, "sam@example.org", false, false).unwrap();
        conn.execute("DELETE FROM mail_folders", []).unwrap();
        let [all, sent, junk, trash] =
            [Role::All, Role::Sent, Role::Junk, Role::Trash].map(|r| folder(&conn, r));
        let label = |mail: i64, folder: i64| {
            conn.execute(
                "INSERT INTO mail_labels(message_id, folder_id) VALUES (?1, ?2)",
                [mail, folder],
            )
            .unwrap();
        };
        // Gmail says with a label that a mail was sent, and that one is in the bin.
        label(
            put(
                &conn,
                all,
                "sam@example.org",
                "Tom@Harbour-Books.example",
                3,
            ),
            sent,
        );
        for month in 1..=6 {
            put(&conn, all, "news@lantern.example", "sam@example.org", month);
            put(&conn, junk, "news@goggle.example", "sam@example.org", month);
            label(
                put(&conn, all, "news@gogle.example", "sam@example.org", month),
                trash,
            );
        }

        let kept = Kept::default();
        let get = |kept: &Kept, epoch| kept.get(epoch, |read, after| read.part(&conn, after));
        let own = get(&kept, 1).unwrap();
        let like = |host: &str| looks_like(host, &own);
        assert_eq!(
            like("harbor-books.test").as_deref(),
            Some("harbour-books.example")
        );
        assert_eq!(like("1antern.test").as_deref(), Some("lantern.example"));
        assert_eq!(like("goggle.example").as_deref(), Some("google.com"));

        // Held for a while, for this store only.
        put(&conn, sent, "sam@example.org", "ann@olive-yard.example", 7);
        let knows = |own: &Own| looks_like("0live-yard.test", own).is_some();
        assert!(!knows(&get(&kept, 1).unwrap()));
        assert!(knows(&get(&kept, 2).unwrap()));
        kept.forget();
        assert!(knows(&get(&kept, 1).unwrap()));
    }

    /// How long it takes over a big mailbox: `cargo test --release -- --ignored --nocapture reads_fast`.
    #[test]
    #[ignore = "a measurement"]
    fn reads_fast() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        link_gmail(&conn, "sam@example.org", false, false).unwrap();
        conn.execute("DELETE FROM mail_folders", []).unwrap();
        let [all, sent, _] = [Role::All, Role::Sent, Role::Junk].map(|r| folder(&conn, r));
        conn.execute_batch("BEGIN").unwrap();
        for n in 0..200_000u32 {
            let who = format!("who{}@site{}.example", n % 20_000, n % 7_000);
            if n % 10 == 0 {
                put(&conn, sent, "sam@example.org", &who, n % 12 + 1);
            } else {
                put(&conn, all, &who, "sam@example.org", n % 12 + 1);
            }
        }
        conn.execute_batch("COMMIT").unwrap();
        let began = Instant::now();
        let mut longest = Duration::ZERO;
        let own = Kept::default()
            .get(1, |read, after| {
                let part = Instant::now();
                let next = read.part(&conn, after);
                longest = longest.max(part.elapsed());
                next
            })
            .unwrap();
        println!("read in {:?}, a part in {longest:?}", began.elapsed());
        let began = Instant::now();
        for n in 0..50 {
            looks_like(&format!("www.page{n}-of-a-mail.example"), &own);
        }
        println!("50 links in {:?}", began.elapsed());
    }
}
