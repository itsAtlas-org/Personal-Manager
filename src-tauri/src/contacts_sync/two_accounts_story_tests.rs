// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A random story of three sides: PM, a Google account and an Apple account at one address, with people in
//! one of the two, in both, and one with two cards at Apple. Their notes, their emails, and the labels
//! they carry change on any side, while passes are cut off, answers lost, and either account's sending
//! switched. It is told in chapters: each thing changes once in a chapter, so what all sides must say
//! at the end is known whatever order the passes ran in; or it changes on two sides, and then the user is
//! asked, and all sides must say what they answered. Nothing nobody touched may move, anywhere, ever.

use super::super::Fate as Apples;
use super::*;
use crate::contacts_sync::stored_where::State;

const IN_PM: usize = 0;
const AT_GOOGLE: usize = 1;
const AT_APPLE: usize = 2;
const SIDES: [&str; 3] = ["PM", "Google", "Apple"];

/// One field of a person this chapter.
#[derive(Clone, Default, Debug)]
struct Kept {
    began: String,
    /// Every value it was given since, on whichever side.
    said: Vec<String>,
}

impl Kept {
    /// What all sides may say in the end.
    fn may_be(&self) -> &[String] {
        if self.said.is_empty() {
            std::slice::from_ref(&self.began)
        } else {
            &self.said
        }
    }
}

struct Person {
    pm: i64,
    google: Option<u32>,
    /// The names of their cards at Apple, and those cards' ids.
    cards: Vec<(String, String)>,
    fields: [Kept; 2],
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Fate {
    Stays,
    Renamed,
    /// Deleted in PM: it goes everywhere, or, where [`Club::may_be_back`] says so, it is back everywhere.
    Deleted,
    /// Deleted by one account, which is then done with it.
    DeletedAt(usize),
}

struct Club {
    names: Vec<String>,
    began: BTreeSet<usize>,
    /// Who went on it or off it since, and on which side.
    flipped: BTreeMap<usize, usize>,
    fate: Fate,
    /// Whether the user keeps it from this side.
    kept: [bool; 3],
    /// Deleted in PM, it may be a label again: the user kept its list when asked, or an account was read
    /// while PM wasn't sending to it.
    may_be_back: bool,
}

impl Club {
    fn new(name: String) -> Club {
        Club {
            names: vec![name],
            began: BTreeSet::new(),
            flipped: BTreeMap::new(),
            fate: Fate::Stays,
            kept: [false; 3],
            may_be_back: false,
        }
    }
}

struct Story {
    seed: u64,
    r: Rng,
    two: Two,
    said: usize,
    cast: Vec<Person>,
    clubs: Vec<Club>,
}

impl Story {
    /// What a side says of a field of someone, once for each contact it has of them.
    fn values(&self, i: usize, field: usize, side: usize) -> Vec<String> {
        let who = &self.cast[i];
        match side {
            IN_PM => vec![field_in_pm(&self.two.env.store, who.pm, field)],
            AT_GOOGLE => who
                .google
                .iter()
                .map(|&n| {
                    self.two.google.with(|w| {
                        let c = w.contact(n);
                        if field == NOTE {
                            return c.notes.clone();
                        }
                        let mails = c.mails.clone().unwrap();
                        // Whatever PM has no word for is as it was.
                        let mail = mails[0]["value"].as_str().unwrap_or("").to_string();
                        assert_eq!(mails, google_mails(&mail), "seed {}: P{i}", self.seed);
                        mail
                    })
                })
                .collect(),
            _ => {
                let cards = who.cards.iter().map(|(name, _)| self.two.apple.text(name));
                cards
                    .map(|card| {
                        let mail = field_of_card(&card, MAIL);
                        let kept = card.contains(&apple_mail(&mail));
                        assert!(kept, "seed {}: P{i} lost something of a line", self.seed);
                        field_of_card(&card, field)
                    })
                    .collect()
            }
        }
    }

    /// The label or list a club is on a side: what to change it by, and its name there.
    fn club(&self, l: usize, side: usize) -> Option<(String, String)> {
        let names = &self.clubs[l].names;
        let mut found: Vec<(String, String)> = match side {
            IN_PM => {
                let labels = "SELECT id || ':' || name FROM contact_labels";
                let labels = self.two.env.names(labels).into_iter();
                let split = |l: String| {
                    let (id, name) = l.split_once(':').unwrap();
                    (id.to_string(), name.to_string())
                };
                labels.map(split).collect()
            }
            AT_GOOGLE => self.two.google.with(|w| {
                let live = w.groups.iter().filter(|g| !g.deleted);
                live.map(|g| (g.id.clone(), g.name.clone())).collect()
            }),
            _ => self.two.apple.with(|b| {
                let cards = b.cards.iter();
                let lists = cards.filter_map(|(p, c)| card_map::read_group(p, None, &c.data));
                lists.map(|l| (l.path, l.name)).collect()
            }),
        };
        found.retain(|(_, name)| names.contains(name));
        assert!(
            found.len() < 2,
            "seed {}: {names:?} twice, {}",
            self.seed,
            SIDES[side]
        );
        found.pop()
    }

    /// Whether someone is on a club on a side, once for each contact there.
    fn on(&self, at: &str, i: usize, side: usize) -> Vec<bool> {
        let who = &self.cast[i];
        match side {
            IN_PM => {
                let sql = format!(
                    "SELECT COUNT(*) FROM person_labels WHERE person_id = {} AND label_id = {at}",
                    who.pm
                );
                vec![self.two.env.n(&sql) == 1]
            }
            AT_GOOGLE => {
                let there = |&n: &u32| self.two.google.with(|w| w.contact(n).groups.contains(at));
                who.google.iter().map(there).collect()
            }
            _ => {
                let card = self.two.apple.with(|b| b.cards[at].data.clone());
                let list = card_map::read_group(at, None, &card).unwrap();
                let cards = who.cards.iter();
                cards.map(|(_, uid)| list.members.contains(uid)).collect()
            }
        }
    }

    fn change(&mut self) {
        let (i, field) = (self.r.below(self.cast.len()), self.r.below(2));
        let side = self.r.below(3);
        // Now and then on a second side too, which only the user can settle.
        if !self.cast[i].fields[field].said.is_empty() && self.r.below(4) > 0 {
            return;
        }
        if self.values(i, field, side).is_empty() {
            return;
        }
        self.said += 1;
        let value = [
            format!("v{}", self.said),
            format!("v{}@example.org", self.said),
        ][field]
            .clone();
        trace(|| format!("P{i}: {value}, {}", SIDES[side]));
        let which = self.r.below(2);
        let who = &mut self.cast[i];
        who.fields[field].said.push(value.clone());
        match side {
            IN_PM if field == NOTE => self.two.env.note(who.pm, &value),
            IN_PM => self.two.env.save(who.pm, |d| {
                let mail = d.details.iter_mut().find(|d| d.kind == "email");
                mail.unwrap().value = value;
            }),
            AT_GOOGLE => {
                let n = who.google.unwrap();
                self.two.google.with(|w| {
                    w.change(n, |c| match field {
                        NOTE => c.notes = value,
                        _ => c.mails = Some(google_mails(&value)),
                    })
                });
            }
            _ => {
                let (name, _) = &who.cards[which % who.cards.len()];
                if field == NOTE {
                    self.two.apple.notes(name, &value);
                } else {
                    let card = self.two.apple.text(name);
                    let was = apple_mail(&field_of_card(&card, MAIL));
                    let new = card.replace(&was, &apple_mail(&value));
                    self.two.apple.put(name, &new);
                }
            }
        }
    }

    fn flip(&mut self) {
        let (l, i) = (
            self.r.below(self.clubs.len()),
            self.r.below(self.cast.len()),
        );
        let (side, which) = (self.r.below(3), self.r.below(2));
        if self.clubs[l].flipped.contains_key(&i) || self.clubs[l].fate == Fate::Deleted {
            return;
        }
        let Some((at, name)) = self.club(l, side) else {
            return;
        };
        if self.on(&at, i, side).is_empty() {
            return;
        }
        let on = !self.clubs[l].began.contains(&i);
        trace(|| format!("P{i} on {name} ({on}), {}", SIDES[side]));
        self.clubs[l].flipped.insert(i, side);
        let who = &self.cast[i];
        match side {
            IN_PM if on => self.two.env.put_on(&name, &[who.pm]),
            IN_PM => self.two.env.take_off(&name, &[who.pm]),
            AT_GOOGLE => self.two.google.flip(who.google.unwrap(), &at),
            _ => {
                let (_, uid) = &who.cards[which % who.cards.len()];
                self.two.apple.with(|b| {
                    let line = format!("X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:{uid}\r\n");
                    let card = b.cards[&at].data.replace(&line, "");
                    let end = format!("{line}END:VCARD");
                    let new = if on {
                        card.replace("END:VCARD", &end)
                    } else {
                        card
                    };
                    b.set(&at, &new);
                });
            }
        }
    }

    /// Whether Google made this label's group and PM never heard. PM finds such a group by the name it asked
    /// for (Google takes no id with it), so one renamed at Google just then is a stranger to it: a
    /// label of its own, beside the one PM makes a group for again.
    fn google_unheard(&self, l: usize) -> bool {
        let (Some(_), Some((id, _))) = (self.club(l, IN_PM), self.club(l, AT_GOOGLE)) else {
            return false;
        };
        let links = "SELECT COUNT(*) FROM label_sources WHERE external_id";
        self.two.env.n(&format!("{links} = 'contactGroups/{id}'")) == 0
    }

    /// A label is made, renamed or deleted, on one side.
    fn fate(&mut self) {
        let (l, side) = (self.r.below(self.clubs.len()), self.r.below(3));
        let what = self.r.below(4);
        if what == 0 && self.clubs.len() < 5 {
            self.said += 1;
            let name = format!("L{}", self.said);
            trace(|| format!("{name} made, {}", SIDES[side]));
            match side {
                IN_PM => {
                    let make = |c: &Connection| people::create_label(c, &name).unwrap();
                    self.two.env.store.read(make);
                }
                AT_GOOGLE => self.two.google.with(|w| w.put_group(&name, &name)),
                _ => {
                    let (path, uid) = (path_of(&name), format!("list-{name}"));
                    let stranger = list(&uid, &name, &["stranger"]);
                    self.two.apple.with(|b| b.set(&path, &stranger));
                }
            }
            self.clubs.push(Club::new(name));
            return;
        }
        if self.clubs[l].fate != Fate::Stays {
            return;
        }
        let Some((at, was)) = self.club(l, side) else {
            return;
        };
        if what == 1 && self.r.below(2) == 0 {
            trace(|| format!("{was} deleted, {}", SIDES[side]));
            self.clubs[l].fate = Fate::DeletedAt(side);
            match side {
                IN_PM => {
                    self.clubs[l].fate = Fate::Deleted;
                    self.two.env.delete(&was);
                }
                AT_GOOGLE => self.two.google.with(|w| w.drop_group(&at)),
                _ => self.two.apple.with(|b| b.drop_card(&at)),
            }
        } else if what > 1 && !(side == AT_GOOGLE && self.google_unheard(l)) {
            self.said += 1;
            let name = format!("L{}", self.said);
            trace(|| format!("{was} renamed {name}, {}", SIDES[side]));
            self.clubs[l].names.push(name.clone());
            self.clubs[l].fate = Fate::Renamed;
            match side {
                IN_PM => self.two.env.rename(&was, &name),
                AT_GOOGLE => self.two.google.with(|w| w.put_group(&at, &name)),
                _ => self.two.apple.with(|b| {
                    let card = b.cards[&at].data.clone();
                    let card = card
                        .replace(&format!("\r\nN:{was};"), &format!("\r\nN:{name};"))
                        .replace(&format!("\r\nFN:{was}\r\n"), &format!("\r\nFN:{name}\r\n"));
                    b.set(&at, &card);
                }),
            }
        }
    }

    /// A pass of one account, often cut off, and often with a label renamed or deleted in PM as one of its
    /// requests arrives.
    async fn pass(&mut self, google: bool) {
        let mut offline_at = usize::MAX;
        match self.r.below(5) {
            0 if google => {
                let cut = (self.r.below(9), self.r.below(2) == 0);
                self.two.google.cut(Some(cut));
            }
            0 => offline_at = self.r.below(9),
            1 if !google => {
                let fates = [
                    Apples::Lost,
                    Apples::Dropped,
                    Apples::Refused(403),
                    Apples::DoneBut(500),
                ];
                let fate = fates[self.r.below(fates.len())];
                self.two.apple.fates(&vec![fate; 1 + self.r.below(3)]);
            }
            2 => {
                let calls = self.r.below(16);
                self.two.env.store.switch_after(calls);
            }
            _ => {}
        }
        let l = self.r.below(self.clubs.len());
        let was = self
            .club(l, IN_PM)
            .filter(|_| self.clubs[l].fate == Fate::Stays && self.r.below(3) == 0)
            .map(|(_, name)| name);
        let new = (self.r.below(2) == 0).then(|| {
            self.said += 1;
            format!("L{}", self.said)
        });
        let nth = self.r.below(9);
        let ran = Arc::new(Mutex::new(false));
        let act = {
            let (store, ran) = (self.two.env.store.clone(), ran.clone());
            let (was, new) = (was.clone(), new.clone());
            move || {
                let Some(was) = &was else { return };
                *ran.lock().unwrap() = true;
                store.read(|c| {
                    let label = groups::label_by_key(c, &fold_key(was)).unwrap().unwrap();
                    match &new {
                        Some(new) => people::rename_label(c, label, new).unwrap(),
                        None => drop(people::delete_label(c, label).unwrap()),
                    }
                });
            }
        };
        let end = if google {
            let mut ctl = ctl(false);
            ctl.scope = Some(CONTACTS_SCOPE.to_string());
            let wire = self.two.google.wire_at(Some((nth, &act)));
            sync_google(&self.two.env.store, &wire, GOOGLE, &ctl).await
        } else {
            let asked = Mutex::new(0);
            self.two.apple.when(move |b, _| {
                let mut asked = asked.lock().unwrap();
                b.offline |= *asked == offline_at;
                if *asked == nth {
                    act();
                }
                *asked += 1;
            });
            self.two.env.pass(&self.two.apple).await
        };
        self.two.google.cut(None);
        self.two
            .apple
            .with(|b| (b.offline, b.meanwhile) = (false, None));
        self.two.apple.fates(&[]);
        self.two.env.store.switch_back();
        if *ran.lock().unwrap() {
            trace(|| format!("{was:?} became {new:?} in PM at {nth}"));
            match new {
                Some(new) => {
                    self.clubs[l].names.push(new);
                    self.clubs[l].fate = Fate::Renamed;
                }
                None => self.clubs[l].fate = Fate::Deleted,
            }
        }
        let acct = if google { GOOGLE } else { ACCOUNT };
        let scope = google.then_some(CONTACTS_SCOPE);
        let sends = self.two.env.store.read(|c| {
            super::super::super::super::super::outbound::sending_on(c, acct, scope).unwrap()
        });
        for club in &mut self.clubs {
            club.may_be_back |= club.fate == Fate::Deleted && !sends;
        }
        trace(|| {
            format!(
                "a pass of {}: {:?}",
                SIDES[2 - usize::from(google)],
                end.stop
            )
        });
        self.holds();
    }

    /// Nothing nobody touched has moved, on any side.
    fn holds(&self) {
        let seed = self.seed;
        for i in 0..self.cast.len() {
            for (side, name) in SIDES.iter().enumerate() {
                for field in [NOTE, MAIL] {
                    let kept = &self.cast[i].fields[field];
                    for value in self.values(i, field, side) {
                        assert!(
                            value == kept.began || kept.said.contains(&value),
                            "seed {seed}: P{i} says {value}, {name}: {kept:?}"
                        );
                    }
                }
                for (l, club) in self.clubs.iter().enumerate() {
                    if club.flipped.contains_key(&i) || matches!(club.fate, Fate::Deleted) {
                        continue;
                    }
                    let Some((at, _)) = self.club(l, side) else {
                        continue;
                    };
                    // A label made on one side is still to go round, and so is one made again.
                    for on in self.on(&at, i, side) {
                        assert!(
                            on == club.began.contains(&i),
                            "seed {seed}: P{i} moved on {:?}, {name}",
                            club.names
                        );
                    }
                }
            }
        }
    }

    /// Answer every open question, as long as there is a reason for it.
    fn answer(&mut self) {
        let seed = self.seed;
        for open in self.two.env.questions() {
            let coin = self.r.below(2) == 0;
            match open {
                ChangeItem::Conflicts {
                    source_id,
                    person_id,
                    conflicts,
                    ..
                } => {
                    let who = self.cast.iter().find(|p| p.pm == person_id).unwrap();
                    for c in conflicts {
                        let kept = &who.fields[usize::from(c.field != "notes")];
                        assert!(
                            kept.said.len() > 1,
                            "seed {seed}: asked about {} for nothing, {kept:?}",
                            c.field
                        );
                        trace(|| format!("asked about {}, answered {coin}", c.field));
                        let which = ConflictRef {
                            field: c.field,
                            item_key: c.item_key,
                            attribute: c.attribute,
                        };
                        let how = if coin {
                            ConflictAnswer::KeepPm
                        } else {
                            ConflictAnswer::UseGoogle
                        };
                        self.two.env.tx(|tx| {
                            answers::answer_conflict(tx, source_id, &which, how).unwrap();
                        });
                    }
                }
                ChangeItem::LabelDeleted {
                    provider,
                    label_id,
                    label_name,
                    ..
                } => {
                    let mut clubs = self.clubs.iter_mut();
                    let club = clubs.find(|c| c.names.contains(&label_name)).unwrap();
                    let (side, acct) = if provider == PROVIDER_GOOGLE {
                        (AT_GOOGLE, GOOGLE)
                    } else {
                        (AT_APPLE, ACCOUNT)
                    };
                    assert_eq!(
                        club.fate,
                        Fate::DeletedAt(side),
                        "seed {seed}: {label_name}"
                    );
                    trace(|| format!("{label_name} kept from {provider}"));
                    club.kept[side] = true;
                    let answer = answers::LabelDeletedAnswer::KeepInPmOnly;
                    self.two.env.tx(|tx| {
                        answers::answer_label_deleted(tx, acct, label_id, answer).unwrap();
                    });
                }
                ChangeItem::ListDeleteChanged {
                    list, label_name, ..
                } => {
                    let mut clubs = self.clubs.iter_mut();
                    let club = clubs.find(|c| c.names.contains(&label_name)).unwrap();
                    assert_eq!(club.fate, Fate::Deleted, "seed {seed}: {label_name}");
                    trace(|| format!("{label_name} deleted anyway: {coin}"));
                    let answer = if coin {
                        ChangedDeleteAnswer::DeleteAnyway
                    } else {
                        club.may_be_back = true;
                        ChangedDeleteAnswer::KeepThere
                    };
                    self.two.env.answer_list(&list, answer);
                }
                _ => panic!("seed {seed}: another kind of question"),
            }
        }
    }

    fn settings(&mut self) {
        let acct = [ACCOUNT, GOOGLE][self.r.below(2)];
        let store = &self.two.env.store;
        match self.r.below(4) {
            n @ 0..=1 => {
                let choice = [Choice::On, Choice::Paused][n];
                trace(|| format!("{} {}", acct.provider, ["sends", "doesn't send"][n]));
                self.two.sending(acct, choice);
            }
            2 => store.read(|c| {
                contacts_accounts::set_paused_for(c, acct, Some("2026-12-18T10:00:00Z".into()))
                    .unwrap();
            }),
            _ => store.read(|c| contacts_accounts::set_paused_for(c, acct, None).unwrap()),
        }
    }

    /// Everything on again, passes and answers until there is nothing left to do: all sides say the same
    /// of everyone and every label, and it is what somebody last made of it.
    async fn settle(&mut self) {
        let seed = self.seed;
        trace(|| "everything is well again".into());
        for acct in [ACCOUNT, GOOGLE] {
            let store = &self.two.env.store;
            store.read(|c| contacts_accounts::set_paused_for(c, acct, None).unwrap());
            self.two.sending(acct, Choice::On);
        }
        let google_first = self.r.below(2) == 0;
        for round in 0.. {
            assert!(round < 16, "seed {seed}: never done");
            let mut changed = false;
            // A group Google may have made under the label's name of before is waited for a while.
            let minutes = if round < 4 { 0 } else { 20 };
            for google in [google_first, !google_first] {
                let end = if google {
                    self.two.google_pass_in(minutes).await
                } else {
                    self.two.env.pass(&self.two.apple).await
                };
                assert_eq!(end.stop, None, "seed {seed}");
                trace(|| {
                    let sent = self.two.google.writes();
                    let labels = self.two.env.names("SELECT name FROM contact_labels");
                    let (changed, marked) = (end.report.changed, self.two.env.marked());
                    let lists = self.two.google.with(|w| {
                        let live = w.groups.iter().filter(|g| !g.deleted);
                        live.map(|g| g.name.clone()).collect::<Vec<_>>()
                    });
                    format!("google {google}, changed {changed}, {marked} marked, sent {sent:?}, {labels:?}, there {lists:?}")
                });
                changed |= end.report.changed;
                self.holds();
            }
            let asked = !self.two.env.questions().is_empty();
            self.answer();
            if !asked && !changed && self.two.env.marked() == 0 {
                break;
            }
        }
        for i in 0..self.cast.len() {
            for field in [NOTE, MAIL] {
                let all: Vec<String> = (0..3).flat_map(|s| self.values(i, field, s)).collect();
                let kept = &mut self.cast[i].fields[field];
                let what = format!("seed {seed}: P{i}, {all:?}, {kept:?}");
                assert!(all.iter().all(|v| *v == all[0]), "{what}");
                assert!(kept.may_be().contains(&all[0]), "{what}");
                *kept = Kept {
                    began: all[0].clone(),
                    said: Vec::new(),
                };
            }
        }
        let mut next = Vec::new();
        for l in 0..self.clubs.len() {
            let club = &self.clubs[l];
            let what = format!("seed {seed}: {:?} ({:?})", club.names, club.fate);
            let Some((label, name)) = self.club(l, IN_PM) else {
                let gone = matches!(club.fate, Fate::Deleted | Fate::DeletedAt(_));
                let there = [AT_GOOGLE, AT_APPLE].map(|s| self.club(l, s).is_some());
                assert!(gone && there == [false; 2], "{what}: no label, {there:?}");
                continue;
            };
            assert!(
                club.fate != Fate::Deleted || club.may_be_back,
                "{what}: back, and nobody asked for it"
            );
            assert_eq!(Some(&name), club.names.last(), "{what}");
            // Back, it is a new label, which nobody has kept from anywhere.
            let kept = match club.fate {
                Fate::Deleted => Default::default(),
                _ => club.kept,
            };
            let here = |i: usize| self.on(&label, i, IN_PM)[0];
            for i in 0..self.cast.len() {
                let after = club.began.contains(&i) != club.flipped.contains_key(&i);
                // Who went on or off a list before that list was deleted, PM may never have heard.
                let unheard = |&side: &usize| club.fate == Fate::DeletedAt(side);
                let lost = club.flipped.get(&i).is_some_and(unheard);
                assert!(
                    here(i) == after || lost || club.fate == Fate::Deleted,
                    "{what}: P{i} in PM"
                );
            }
            for side in [AT_GOOGLE, AT_APPLE] {
                let there = self.club(l, side);
                if kept[side] {
                    assert!(there.is_none(), "{what}: kept from {}", SIDES[side]);
                    continue;
                }
                for i in 0..self.cast.len() {
                    let on = match &there {
                        Some((at, named)) => {
                            assert_eq!(*named, name, "{what}, {}", SIDES[side]);
                            self.on(at, i, side)
                        }
                        // No list of nobody.
                        None => vec![false; self.values(i, NOTE, side).len()],
                    };
                    let same = on.iter().all(|on| *on == here(i));
                    assert!(same, "{what}: P{i} at {}", SIDES[side]);
                }
            }
            next.push(Club {
                began: (0..self.cast.len()).filter(|i| here(*i)).collect(),
                kept,
                ..Club::new(name)
            });
        }
        self.clubs = next;
        self.two.google.writes();
        self.two.apple.sent();
        for _ in 0..2 {
            let ends = [
                self.two.google_pass().await,
                self.two.env.pass(&self.two.apple).await,
            ];
            assert!(ends.iter().all(|e| e.stop.is_none() && !e.report.changed));
        }
        self.two.nothing_sent();
        for acct in [ACCOUNT, GOOGLE] {
            let waiting = self
                .two
                .env
                .store
                .read(|c| waiting_counts(c, acct).unwrap());
            assert_eq!(
                waiting,
                Waiting::default(),
                "seed {seed}: {}",
                acct.provider
            );
        }
        let people = self.two.env.n("SELECT COUNT(*) FROM people");
        assert_eq!(people, self.cast.len() as i64, "seed {seed}: nobody twice");
        self.is_said_to_be_everywhere();
    }

    /// With everything settled, the record says everybody's things are everywhere, but for a label the user
    /// keeps from an account, or one there is no list of there. Nothing is still said to be on its way.
    fn is_said_to_be_everywhere(&self) {
        let both = [ACCOUNT.key(), GOOGLE.key()];
        for (i, who) in self.cast.iter().enumerate() {
            let stored = self.two.env.store.read(|c| {
                crate::contacts_sync::stored_where::stored_where(c, Some(who.pm), &both).unwrap()
            });
            let places = usize::from(who.google.is_some()) + usize::from(!who.cards.is_empty());
            assert_eq!(stored.places.len(), places, "seed {}: P{i}", self.seed);
            for thing in &stored.things {
                let what = format!("seed {}: P{i}, {thing:?}", self.seed);
                assert_eq!(thing.field, "label", "{what}");
                let sql = format!(
                    "SELECT name FROM contact_labels WHERE id = {}",
                    thing.id.unwrap()
                );
                let name = self.two.env.names(&sql).remove(0);
                let club = self.clubs.iter().find(|c| c.names.contains(&name));
                for (place, at) in stored.places.iter().zip(&thing.at) {
                    let side = if place.provider == PROVIDER_GOOGLE {
                        AT_GOOGLE
                    } else {
                        AT_APPLE
                    };
                    let kept = club.unwrap().kept[side];
                    let there = !matches!(at.state, State::NotThere);
                    assert!(there != kept, "{what}");
                    assert!(kept || at.state == State::Same, "{what}");
                }
            }
        }
    }
}

/// Five people: two in both accounts, one in each alone, and one in both with two cards at Apple.
async fn everyone(seed: u64) -> Story {
    let env = env();
    let (apple, google) = (Apple::default(), Google::default());
    let plain = |mail: &str| format!("EMAIL;type=INTERNET;type=HOME:{mail}\r\n");
    let at_apple: [&[&str]; 5] = [&["p0"], &["p1"], &[], &["p3"], &["p4", "q4"]];
    let mail = |i: usize| format!("p{i}@example.org");
    for (i, cards) in at_apple.iter().enumerate() {
        for name in *cards {
            let card = person(&format!("uid-{name}"), &format!("P{i}"), &mail(i));
            apple.put(name, &card.replace(&plain(&mail(i)), &apple_mail(&mail(i))));
        }
    }
    assert!(env.pass(&apple).await.stop.is_none());
    let twins = (env.who("p4"), env.who("q4"));
    env.store.read(|c| {
        let choices = people::merge::MergeChoices::default();
        people::merge::merge_people(c, twins.0, twins.1, &choices).unwrap();
        contacts_accounts::upsert_source_for(c, GOOGLE).unwrap();
        contacts_accounts::set_sync_mode_for(c, GOOGLE, Some(SyncMode::Live)).unwrap();
        contacts_accounts::mark_write_granted_for(c, GOOGLE).unwrap();
    });
    for i in [0, 1, 2, 4] {
        let ident = at_apple[i].first().map(|name| {
            let sql = format!("SELECT uid FROM people WHERE id = {}", env.who(name));
            env.names(&sql).remove(0)
        });
        google.person(i as u32, &format!("P{i}"), &[]);
        google.with(|w| {
            w.delete_moves_members = seed.is_multiple_of(2);
            let c = w.contact(i as u32);
            (c.uid, c.mails) = (ident, Some(google_mails(&mail(i))));
        });
    }
    let two = Two { env, apple, google };
    for acct in [ACCOUNT, GOOGLE] {
        two.sending(acct, Choice::On);
    }
    two.settled().await;
    let cast = at_apple.iter().enumerate().map(|(i, cards)| {
        let google = (i != 3).then_some(i as u32);
        let path = match google {
            Some(n) => format!("people/c{n}"),
            None => path_of(cards[0]),
        };
        let sql = format!("SELECT person_id FROM person_sources WHERE external_id = '{path}'");
        let mail = Kept {
            began: mail(i),
            ..Kept::default()
        };
        Person {
            pm: two.env.n(&sql),
            google,
            cards: cards
                .iter()
                .map(|name| (name.to_string(), format!("uid-{name}")))
                .collect(),
            fields: [Kept::default(), mail],
        }
    });
    let cast = cast.collect();
    let mut story = Story {
        seed,
        r: Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1),
        two,
        said: 0,
        cast,
        clubs: Vec::new(),
    };
    for name in ["Tea", "Walks"] {
        let make = |c: &Connection| people::create_label(c, name).unwrap();
        story.two.env.store.read(make);
        story.clubs.push(Club::new(name.into()));
    }
    story
}

/// See the module's words. `PM_SIM_SEEDS`, `PM_SIM_SEED` and `PM_SIM_TRACE` as for the story of iCloud alone.
#[tokio::test]
async fn whatever_happens_in_two_accounts_all_three_sides_end_up_agreeing() {
    let of = |name: &str| std::env::var(name).ok().map(|n| n.parse::<u64>().unwrap());
    let seeds = match of("PM_SIM_SEED") {
        Some(one) => one..=one,
        None => 1..=of("PM_SIM_SEEDS").unwrap_or(25),
    };
    for seed in seeds {
        eprintln!("seed {seed}");
        let mut story = everyone(seed).await;
        story.holds();
        for _ in 0..3 {
            for _ in 0..18 {
                match story.r.below(10) {
                    0..=3 => story.change(),
                    4..=6 => story.flip(),
                    7 | 8 => story.fate(),
                    _ => story.settings(),
                }
                if story.r.below(5) == 0 {
                    story.answer();
                }
                if story.r.below(2) == 0 {
                    let google = story.r.below(2) == 0;
                    story.pass(google).await;
                }
            }
            story.settle().await;
            if story.clubs.is_empty() {
                story.clubs.push(Club::new("Tea again".into()));
                let make = |c: &Connection| people::create_label(c, "Tea again").unwrap();
                story.two.env.store.read(make);
            }
        }
    }
}
