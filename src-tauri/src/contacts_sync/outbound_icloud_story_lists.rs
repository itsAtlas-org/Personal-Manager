// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The labels of the random story ([`super::Story`]): people go on and off them on either side, and each
//! label may be renamed, deleted or made on either. The story is told in chapters, and what is known of
//! each label is where it stood when the chapter began and what somebody has done since. One person goes on
//! or off one label once in a chapter, on one side, so what both sides must say at the end of it is known
//! whatever order the passes ran in; and nobody nobody touched may move, on either side, at any moment.

use super::*;
use crate::contacts_accounts::ListsMode;

/// What has become of a label this chapter, beside who is on it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Fate {
    Stays,
    RenamedInPm,
    RenamedAtApple,
    /// Whose name stands depends on when the passes ran.
    RenamedOnBoth,
    DeletedInPm,
    /// `unheard`: a list PM had made without hearing that it was. PM can't always tell one that has
    /// been deleted from one that never was, and may make it again.
    DeletedAtApple {
        unheard: bool,
    },
}

impl Fate {
    fn is_deleted(self) -> bool {
        matches!(self, Fate::DeletedInPm | Fate::DeletedAtApple { .. })
    }
}

pub(super) struct Club {
    /// Every name it has had, the latest last. No two labels ever share one.
    names: Vec<String>,
    /// Who was on it when the chapter began, by place in the cast.
    began: BTreeSet<usize>,
    /// Who has been put on it or taken off since, and on which side (`true`: in PM).
    flipped: BTreeMap<usize, bool>,
    /// Who may end on it or off it, as long as both sides say the same: PM never agreed with Apple about
    /// them, because they were given a new card.
    unsure: BTreeSet<usize>,
    fate: Fate,
    /// The versions of its list PM may delete: the one it knew when the label was deleted, and any the
    /// user has agreed to since.
    may_go: Vec<String>,
    /// The version PM's own change of it makes, which was on its way when the label was deleted.
    on_its_way: Option<String>,
    /// Deleted in PM, it may be a label again: the user kept its list when asked, or PM wasn't changing
    /// lists for a while.
    may_be_back: bool,
}

impl Club {
    pub(super) fn new(name: String) -> Club {
        Club {
            names: vec![name],
            began: BTreeSet::new(),
            flipped: BTreeMap::new(),
            unsure: BTreeSet::new(),
            fate: Fate::Stays,
            may_go: Vec::new(),
            on_its_way: None,
            may_be_back: false,
        }
    }

    fn after(&self, i: usize) -> bool {
        self.began.contains(&i) != self.flipped.contains_key(&i)
    }

    /// Its list at Apple, by any name it has had.
    fn list(&self, book: &Book) -> Option<(String, Group)> {
        let mut lists = book.cards.iter().filter_map(|(path, card)| {
            let list = card_map::read_group(path, Some(&card.etag), &card.data)?;
            self.names
                .contains(&list.name)
                .then(|| (path.clone(), list))
        });
        let found = lists.next();
        assert!(lists.next().is_none(), "{:?}: a list twice", self.names);
        found
    }

    /// Its label in PM, and what that is called.
    fn label(&self, store: &TestStore) -> Option<(i64, String)> {
        store.read(|c| {
            let mut stmt = c.prepare("SELECT id, name FROM contact_labels").unwrap();
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get::<_, String>(1)?)))
                .unwrap();
            let mut labels = rows.map(|r| r.unwrap());
            labels.find(|(_, name)| self.names.contains(name))
        })
    }

    /// Whether the user keeps it in PM only.
    fn is_kept(&self, store: &TestStore) -> bool {
        self.label(store).is_some_and(|(label, _)| {
            store.read(|c| groups::link_row(c, ACCOUNT, label).unwrap()) == Some(None)
        })
    }
}

fn carries(store: &TestStore, person: i64, label: i64) -> bool {
    store.read(|c| {
        c.query_row(
            "SELECT EXISTS(SELECT 1 FROM person_labels WHERE person_id = ?1 AND label_id = ?2)",
            [person, label],
            |r| r.get(0),
        )
        .unwrap()
    })
}

/// A list as somebody makes one on a phone: with a member PM never meets, and a line it has no word for.
pub(super) fn club_card(n: usize, name: &str) -> String {
    let stranger = format!("stranger-{n}");
    list(&format!("list-{n}"), name, &[&stranger])
        .replace("UID:", &format!("{}UID:", odd_line(9_000 + n)))
}

/// The lines of a list's card that PM may change, or the others.
fn lines_of(card: &str, ours: bool) -> Vec<&str> {
    let mine = ["FN:", "N:", "X-ADDRESSBOOKSERVER-MEMBER:"];
    let lines = card.split("\r\n");
    lines
        .filter(|l| mine.iter().any(|m| l.starts_with(m)) == ours)
        .collect()
}

/// Whether the account changes Apple's lists now.
fn sends_lists(store: &TestStore) -> bool {
    store.read(|c| {
        contacts_accounts::sends_lists_for(c, ACCOUNT).unwrap()
            && super::super::super::super::outbound::sending_now(c, ACCOUNT, None).unwrap()
    })
}

impl Tale {
    /// Asked as a label is deleted, and before and after each pass: while PM isn't changing Apple's lists,
    /// the lists of labels deleted in PM are read back as labels, as the user was told.
    pub(super) fn lists_may_be_back(&mut self, store: &TestStore) {
        if !sends_lists(store) {
            for club in &mut self.clubs {
                club.may_be_back |= club.fate == Fate::DeletedInPm;
            }
        }
    }

    fn club_name(&mut self) -> String {
        self.said += 1;
        format!("L{}", self.said)
    }

    /// Someone who was given a new card: of no label is it known what the two agreed about them.
    pub(super) fn unsure_of(&mut self, i: usize) {
        for club in &mut self.clubs {
            club.unsure.insert(i);
        }
    }

    /// Someone goes on or off a label, on one side.
    pub(super) fn flip(
        &mut self,
        book: &mut Book,
        store: &TestStore,
        l: usize,
        i: usize,
        in_pm: bool,
    ) {
        let l = l % self.clubs.len();
        let (club, who) = (&mut self.clubs[l], &self.cast[i]);
        if club.flipped.contains_key(&i) || club.unsure.contains(&i) {
            return;
        }
        let on = !club.after(i);
        if in_pm {
            let (Some((label, _)), Some(person)) =
                (club.label(store), who.pm.filter(|_| !who.trashed))
            else {
                return;
            };
            store.read(|c| {
                if on {
                    people::label_people(c, &[person], label).unwrap();
                } else {
                    people::unlabel_people(c, &[person], label).unwrap();
                }
            });
        } else {
            let there = book.cards.contains_key(&path_of(&who.card));
            let Some((path, _)) = club.list(book).filter(|_| there) else {
                return;
            };
            let line = format!("X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:{}\r\n", who.uid());
            let card = book.cards[&path].data.replace(&line, "");
            let card = if on {
                card.replace("END:VCARD", &format!("{line}END:VCARD"))
            } else {
                card
            };
            book.set(&path, &card);
        }
        trace(|| {
            format!(
                "{} on {:?} ({on}), in PM ({in_pm})",
                who.card,
                club.names.last()
            )
        });
        club.flipped.insert(i, in_pm);
    }

    /// A label is made, renamed or deleted, on one side.
    pub(super) fn club_fate(&mut self, book: &mut Book, store: &TestStore, l: usize, what: usize) {
        let l = l % self.clubs.len();
        let fate = self.clubs[l].fate;
        let label = self.clubs[l].label(store);
        let list = self.clubs[l].list(book);
        trace(|| format!("{what} for label {:?} ({fate:?})", self.clubs[l].names));
        match what {
            0 | 1 if self.clubs.len() < 7 => {
                let name = self.club_name();
                if what == 0 {
                    store.read(|c| people::create_label(c, &name).unwrap());
                } else {
                    let n = self.said;
                    book.set(&path_of(&format!("l{n}")), &club_card(n, &name));
                }
                self.clubs.push(Club::new(name));
            }
            2 if !fate.is_deleted() => {
                let Some((label, _)) = label else { return };
                let name = self.club_name();
                store.read(|c| people::rename_label(c, label, &name).unwrap());
                let club = &mut self.clubs[l];
                club.names.push(name);
                club.fate = match fate {
                    Fate::RenamedAtApple | Fate::RenamedOnBoth => Fate::RenamedOnBoth,
                    _ => Fate::RenamedInPm,
                };
            }
            3 if !fate.is_deleted() => {
                let Some((path, was)) = list else { return };
                let name = self.club_name();
                let card = book.cards[&path].data.clone();
                let card = card
                    .replace(&format!("\r\nN:{};", was.name), &format!("\r\nN:{name};"))
                    .replace(
                        &format!("\r\nFN:{}\r\n", was.name),
                        &format!("\r\nFN:{name}\r\n"),
                    );
                book.set(&path, &card);
                let club = &mut self.clubs[l];
                club.names.push(name);
                club.fate = match fate {
                    Fate::RenamedInPm | Fate::RenamedOnBoth => Fate::RenamedOnBoth,
                    _ => Fate::RenamedAtApple,
                };
            }
            4 if !fate.is_deleted() => {
                let Some((label, _)) = label else { return };
                let known = store.read(|c| {
                    let stored: Option<Option<String>> = c
                        .query_row(
                            "SELECT etag FROM label_sources WHERE label_id = ?1",
                            [label],
                            |r| r.get(0),
                        )
                        .optional()
                        .unwrap();
                    people::delete_label(c, label).unwrap();
                    groups::read_version(ACCOUNT, stored.flatten().as_deref()).0
                });
                self.clubs[l].may_go = known.into_iter().collect();
                self.clubs[l].fate = Fate::DeletedInPm;
                self.lists_may_be_back(store);
            }
            5 if !fate.is_deleted() => {
                let Some((path, _)) = list else { return };
                let heard = store.read(|c| {
                    let sql = "SELECT etag FROM label_sources WHERE external_id = ?1";
                    let row = c.query_row(sql, [&path], |r| r.get::<_, Option<String>>(0));
                    groups::read_version(ACCOUNT, row.optional().unwrap().flatten().as_deref()).0
                });
                book.drop_card(&path);
                self.clubs[l].fate = Fate::DeletedAtApple {
                    unheard: heard.is_none(),
                };
            }
            _ => {}
        }
    }

    /// [`Self::club_fate`] as `seen` arrives, half the time to the label whose list the request is about.
    /// One deleted while PM's own change of its list is on its way may go as that change leaves it; if the
    /// answer is lost, PM can't know the change for its own and may ask.
    pub(super) fn club_mid_pass(
        &mut self,
        book: &mut Book,
        store: &TestStore,
        l: usize,
        what: usize,
        seen: &Seen,
    ) {
        let path = seen.path();
        let body = seen.body.as_deref();
        let named = |text: &str| Some(card_map::read_group("", None, text)?.name);
        let there = book.cards.get(&path).map(|c| &*c.data);
        let about = there.and_then(named).or_else(|| body.and_then(named));
        let mut clubs = self.clubs.iter();
        let its = about.and_then(|name| clubs.position(|c| c.names.contains(&name)));
        let l = its
            .filter(|_| l.is_multiple_of(2))
            .unwrap_or(l % self.clubs.len());
        let was = self.clubs[l].fate;
        self.club_fate(book, store, l, what);
        let club = &mut self.clubs[l];
        if club.fate == Fate::DeletedInPm && was != club.fate && its == Some(l) {
            let next = format!("\"e{}\"", book.version + 1);
            // (Or it is there already, and PM is reading the list to find out.)
            let sent = self.last_put.as_ref().filter(|(at, _)| *at == path);
            let card = book.cards.get(&path);
            let landed = card.filter(|c| sent.is_some_and(|(_, text)| *text == c.data));
            club.on_its_way = if seen.method == "PUT" {
                Some(next)
            } else {
                landed.map(|c| c.etag.clone())
            };
            club.may_go.extend(club.on_its_way.clone());
        }
    }

    /// A list is written or deleted. Only while the account sends its lists; only what somebody in PM has
    /// done to the label, to the name and the members it was done to; and a delete only at a version the
    /// user agreed to.
    pub(super) fn check_list(&self, book: &Book, store: &TestStore, seen: &Seen) {
        let (seed, path) = (self.seed, seen.path());
        let may = sends_lists(store);
        assert!(may || self.off_just_now, "seed {seed}: a list sent unasked");
        let there = book.cards.get(&path);
        let body = seen.body.as_deref();
        let name = |text: &str| card_map::read_group("", None, text).unwrap().name;
        let known_as = there.map(|c| &*c.data).or(body).map(name);
        let club = self.clubs.iter().find(|c| {
            let known_as = known_as.as_ref();
            known_as.is_some_and(|n| c.names.contains(n))
        });
        let club = club.unwrap_or_else(|| panic!("seed {seed}: a list of nobody's, {known_as:?}"));
        let what = format!("seed {seed}: {:?} ({:?})", club.names, club.fate);
        let over = seen.header("if-match");
        trace(|| {
            format!(
                "PM sends a list, {} {}: {what}",
                seen.method,
                over.is_some()
            )
        });
        if seen.method == "DELETE" {
            assert!(club.fate == Fate::DeletedInPm, "{what} deleted");
            let version = there.map(|c| c.etag.clone());
            assert!(
                version.is_none_or(|v| club.may_go.contains(&v)),
                "{what} deleted at a version nobody agreed to"
            );
            return;
        }
        let new = card_map::read_group("", None, body.unwrap()).unwrap();
        let who = |uid: &String| self.cast.iter().position(|w| w.uid() == *uid);
        let Some(over) = over else {
            assert!(
                matches!(
                    club.fate,
                    Fate::Stays | Fate::RenamedInPm | Fate::DeletedAtApple { unheard: true }
                ),
                "{what} made"
            );
            assert!(!club.is_kept(store), "{what}: the user keeps it in PM");
            assert!(club.list(book).is_none(), "{what} made twice");
            let (label, called) = club.label(store).expect("a label");
            assert_eq!(new.name, called, "{what}");
            for member in &new.members {
                let person = who(member).and_then(|i| self.cast[i].pm);
                let on = person.is_some_and(|p| carries(store, p, label));
                assert!(on, "{what}: {member} put on a new list");
            }
            return;
        };
        // One that has moved is refused.
        let Some(card) = there.filter(|c| c.etag == over) else {
            return;
        };
        let was = card_map::read_group("", None, &card.data).unwrap();
        assert!(
            lines_of(body.unwrap(), false) == lines_of(&card.data, false),
            "{what}: a line that isn't PM's"
        );
        if new.name != was.name {
            let renamed = matches!(club.fate, Fate::RenamedInPm | Fate::RenamedOnBoth);
            assert!(renamed, "{what} renamed to {}", new.name);
        }
        let (new, was) = (
            BTreeSet::from_iter(new.members),
            BTreeSet::from_iter(was.members),
        );
        for member in new.symmetric_difference(&was) {
            let i = who(member);
            let asked =
                i.is_some_and(|i| club.flipped.get(&i) == Some(&true) || club.unsure.contains(&i));
            assert!(asked, "{what}: {member} moved, and nobody asked for it");
        }
    }

    /// What must hold whenever nothing is running: nobody nobody touched has moved, on either side, and a
    /// list has what a phone put in it that PM knows nothing of.
    pub(super) fn look_at_clubs(&self, book: &Book, store: &TestStore) {
        for club in &self.clubs {
            let what = format!("seed {}: {:?} ({:?})", self.seed, club.names, club.fate);
            let label = club.label(store);
            let list = club.list(book);
            if let Some((path, list)) = &list {
                if let Some(n) = path
                    .strip_suffix(".vcf")
                    .and_then(|p| p.strip_prefix(&format!("{BOOK}l")))
                {
                    let n: usize = n.parse().unwrap();
                    let card = &book.cards[path].data;
                    assert!(card.contains(&odd_line(9_000 + n)), "{what} lost a line");
                    let stranger = format!("stranger-{n}");
                    assert!(list.members.contains(&stranger), "{what} lost a stranger");
                }
            }
            if club.fate.is_deleted() {
                let is_back = club.fate == Fate::DeletedInPm && label.is_some();
                assert!(!is_back || club.may_be_back, "{what}: a label again");
                continue;
            }
            for (i, who) in self.cast.iter().enumerate() {
                if club.flipped.contains_key(&i) || club.unsure.contains(&i) {
                    continue;
                }
                let began = club.began.contains(&i);
                if let (Some((label, _)), Some(person)) = (&label, who.pm) {
                    let on = carries(store, person, *label);
                    assert_eq!(on, began, "{what}: {} moved in PM", who.card);
                }
                if let Some((_, list)) = &list {
                    // (Someone with no card is on no list PM makes, and one PM let go of is Apple's.)
                    let on = list.members.contains(&who.uid());
                    let has_card = book.cards.contains_key(&path_of(&who.card));
                    let apples = matches!(who.at, Where::Out | Where::PmOnly);
                    assert!(
                        on == began || !has_card || apples,
                        "{what}: {} moved at Apple",
                        who.card
                    );
                }
            }
        }
    }

    /// The end of a chapter: both sides say the same of every label, and it is what somebody last made of it.
    /// The next begins from there.
    pub(super) fn settle_clubs(&mut self, book: &Book, store: &TestStore) {
        for club in std::mem::take(&mut self.clubs) {
            let what = format!("seed {}: {:?} ({:?})", self.seed, club.names, club.fate);
            let (label, list) = (club.label(store), club.list(book));
            let on_both = |who: &&Someone| {
                let there = book.cards.contains_key(&path_of(&who.card));
                who.at == Where::Both && !who.trashed && there
            };
            let next = match (label, list) {
                (None, None) => {
                    assert!(club.fate.is_deleted(), "{what}: gone");
                    continue;
                }
                (None, Some(_)) => panic!("{what}: a list that is no label"),
                (Some((label, name)), None) => {
                    let kept = club.is_kept(store);
                    let was_deleted = matches!(club.fate, Fate::DeletedAtApple { .. });
                    assert!(kept || !was_deleted, "{what}: no question asked");
                    for who in self.cast.iter().filter(on_both) {
                        let on = who.pm.is_some_and(|p| carries(store, p, label));
                        assert!(kept || !on, "{what}: {} has no list", who.card);
                    }
                    (label, name)
                }
                (Some((label, name)), Some((_, list))) => {
                    assert_eq!(name, list.name, "{what}");
                    // One that came back after its label was deleted has the name it has at Apple.
                    if !matches!(club.fate, Fate::RenamedOnBoth | Fate::DeletedInPm) {
                        assert_eq!(Some(&name), club.names.last(), "{what}");
                    }
                    for (i, who) in self.cast.iter().enumerate() {
                        if !on_both(&who) {
                            continue;
                        }
                        let here = carries(store, who.pm.unwrap(), label);
                        let there = list.members.contains(&who.uid());
                        assert_eq!(here, there, "{what}: {} here and there", who.card);
                        if !club.fate.is_deleted() && !club.unsure.contains(&i) {
                            assert_eq!(here, club.after(i), "{what}: {}", who.card);
                        }
                    }
                    (label, name)
                }
            };
            let (label, name) = next;
            let cast = self.cast.iter().enumerate();
            let on = cast.filter(|(_, w)| w.pm.is_some_and(|p| carries(store, p, label)));
            self.clubs.push(Club {
                began: on.map(|(i, _)| i).collect(),
                ..Club::new(name)
            });
        }
        // A story needs one.
        if self.clubs.is_empty() {
            let name = self.club_name();
            store.read(|c| people::create_label(c, &name).unwrap());
            self.clubs.push(Club::new(name));
        }
    }

    /// Answer a question about a label or its list, as long as there is a reason for it.
    pub(super) fn answer_club(&mut self, env: &Env, open: ChangeItem, coin: bool) {
        let seed = self.seed;
        match open {
            ChangeItem::LabelDeleted {
                label_id,
                label_name,
                ..
            } => {
                let club = self.clubs.iter().find(|c| c.names.contains(&label_name));
                let fate = club.unwrap().fate;
                trace(|| format!("{label_name} was deleted at Apple, answered {coin}"));
                assert!(
                    matches!(fate, Fate::DeletedAtApple { .. }),
                    "seed {seed}: {label_name} wasn't deleted, {fate:?}"
                );
                let answer = if coin {
                    answers::LabelDeletedAnswer::DeleteInPm
                } else {
                    answers::LabelDeletedAnswer::KeepInPmOnly
                };
                env.tx(|tx| answers::answer_label_deleted(tx, ACCOUNT, label_id, answer).unwrap());
            }
            ChangeItem::ListDeleteChanged {
                list, label_name, ..
            } => {
                let mut clubs = self.clubs.iter_mut();
                let club = clubs.find(|c| c.names.contains(&label_name)).unwrap();
                trace(|| format!("{label_name} changed since it was deleted, answered {coin}"));
                assert!(club.fate == Fate::DeletedInPm, "seed {seed}");
                let ops = env
                    .store
                    .read(|c| people::outbox::label_ops(c, ACCOUNT).unwrap());
                let op = ops.into_iter().find(|o| o.is_delete_of(&list)).unwrap();
                let (version, _) = op.check.unwrap().asked.unwrap();
                assert!(
                    !club.may_go.contains(&version) || club.on_its_way.as_ref() == Some(&version),
                    "seed {seed}: asked about {label_name} for nothing"
                );
                let answer = if coin {
                    club.may_go.push(version);
                    ChangedDeleteAnswer::DeleteAnyway
                } else {
                    club.may_be_back = true;
                    ChangedDeleteAnswer::KeepThere
                };
                env.tx(|tx| {
                    answers::answer_changed_list_delete(tx, ACCOUNT, &list, answer).unwrap()
                });
            }
            _ => panic!("seed {seed}: a question about two labels of one name"),
        }
    }
}

impl Story {
    /// The Lists choice is changed.
    pub(super) fn choose_lists(&self, mode: ListsMode) {
        trace(|| format!("lists: {}", mode as usize));
        self.env.tx(|tx| {
            super::super::super::super::choices::set_lists(tx, ACCOUNT, mode, false).unwrap();
        });
    }

    /// Something happens to a label, on either side.
    pub(super) fn act_on_clubs(&mut self) {
        let tale = self.tale.clone();
        let mut tale = tale.lock().unwrap();
        let (l, i) = (self.r.below(64), self.r.below(tale.cast.len()));
        let store = self.env.store.clone();
        let (what, in_pm) = (self.r.below(8), self.r.below(2) == 0);
        let fate = self.r.below(6);
        self.apple.with(|book| match what {
            0..=4 => tale.flip(book, &store, l, i, in_pm),
            5 | 6 => tale.club_fate(book, &store, l, fate),
            // Its list is held back, one way or the other.
            _ => {
                let l = l % tale.clubs.len();
                if let Some((path, _)) = tale.clubs[l].list(book) {
                    let name = path.replace(BOOK, "/");
                    if in_pm {
                        book.broken = vec![name];
                    } else {
                        book.silent = vec![name];
                    }
                }
            }
        });
    }
}
