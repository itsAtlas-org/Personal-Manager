// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which trips of the person's a question about their health means: "how did I sleep in Lisbon?", "did I walk more on
//! my last trip?". The Travel mod leaves the trips (`mods::api::trip_calls`), and here they only say which days are
//! meant. By its words alone and with no model, like the days a question names ([`super::question`]).
//!
//! A town finds the trip it was on, and the answer is about the whole trip: in which town each day was is never told.

use chrono::NaiveDate;

use super::question::{fold, is_named, is_written_as_a_name, Question, Span};
use crate::lang::words;
use crate::mods::api::trip_calls::Known;

/// What asks after a trip without its name. Other languages' words are read into the first.
const ANY_TRIP: &[&str] = &[
    "trip",
    "trips",
    "holiday",
    "holidays",
    "vacation",
    "vacations",
    "travelling",
    "traveling",
];
/// A word after one of these is a place, if it is the name of one.
const BEFORE_A_PLACE: &[&str] = &["in", "to", "at", "from", "near", "around"];
/// The newest trip, and so many before it to put beside that.
const TRIPS_MOST: usize = 4;

pub struct Trip {
    pub name: String,
    /// The days of it that are meant, and none that is still to come.
    pub days: Span,
    /// Its first day, where that is among them.
    pub began: Option<NaiveDate>,
}

/// The trips that are meant, the newest first. None for a question that names none, or only one that is still to
/// come.
pub fn meant(question: &Question, known: Vec<Known>, today: NaiveDate) -> Vec<Trip> {
    let said = fold(&question.typed);
    let mut begun: Vec<Known> = known.into_iter().filter(|t| t.from <= today).collect();
    begun.sort_by_key(|t| std::cmp::Reverse((t.from, t.to)));
    let is_said = |name: &String| names(name, &question.typed, &said);
    let named = |t: &&Known| is_said(&t.name) || t.towns.iter().any(is_said);
    let mut picked: Vec<&Known> = begun.iter().filter(named).collect();
    if picked.is_empty() && question.says_one_of(ANY_TRIP) {
        picked = begun.iter().collect();
    }
    picked
        .into_iter()
        .filter_map(|trip| {
            // "How did I sleep in Lisbon last night?" is about that night, but the one in "Spa weekend" is no day.
            let asked = question
                .span
                .and_then(|_| Question::read(&said.replace(&fold(&trip.name), " "), today).span)
                .unwrap_or(Span {
                    from: trip.from,
                    to: trip.to,
                });
            let days = Span {
                from: trip.from.max(asked.from),
                to: trip.to.min(asked.to).min(today),
            };
            (days.from <= days.to).then(|| Trip {
                name: trip.name.clone(),
                days,
                began: (days.from == trip.from).then_some(trip.from),
            })
        })
        .take(TRIPS_MOST)
        .collect()
}

/// Whether the question names it. Some towns are words too, such as Bath, Nice and Reading, so one word has to be
/// written as a name or to stand where a place does.
fn names(name: &str, typed: &str, said: &str) -> bool {
    let key = fold(name);
    if !is_named(&key, said) {
        return false;
    }
    let one: Vec<&str> = words(&key).collect();
    let [one] = one[..] else { return true };
    let has_capitals = one.chars().any(|c| c.is_lowercase());
    let all: Vec<&str> = words(said).collect();
    !has_capitals
        || is_written_as_a_name(name, typed, false)
        || all
            .windows(2)
            .any(|two| BEFORE_A_PLACE.contains(&two[0]) && two[1] == one)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }

    fn known() -> Vec<Known> {
        let trip = |name: &str, from, to, towns: &[&str]| Known {
            name: name.into(),
            from: day(from),
            to: day(to),
            towns: towns.iter().map(|t| (*t).to_owned()).collect(),
        };
        vec![
            trip("Portugal", "2026-05-02", "2026-05-09", &["Lisbon", "Porto"]),
            trip("Spa weekend", "2026-09-05", "2026-09-06", &["Bath"]),
            trip("Lisbon again", "2026-11-20", "2026-11-24", &["Lisbon"]),
            trip("Next year", "2027-02-01", "2027-02-08", &["Rome"]),
        ]
    }

    fn of(typed: &str) -> Vec<(String, String, String)> {
        let today = day("2026-12-29");
        meant(&Question::read(typed, today), known(), today)
            .into_iter()
            .map(|t| (t.name, t.days.from.to_string(), t.days.to.to_string()))
            .collect()
    }
    fn names_of(typed: &str) -> Vec<String> {
        of(typed).into_iter().map(|(name, ..)| name).collect()
    }

    #[test]
    fn a_trip_is_found_by_its_name_or_a_town_of_it_the_newest_first() {
        assert_eq!(
            names_of("how did I sleep in lisbon?"),
            ["Lisbon again", "Portugal"]
        );
        assert_eq!(names_of("did I walk more in Porto"), ["Portugal"]);
        assert_eq!(
            names_of("how many steps on the spa weekend"),
            ["Spa weekend"]
        );
        assert_eq!(names_of("wie habe ich in Lisbon geschlafen?").len(), 2);
        // Still to come, or none of theirs.
        assert!(of("how will I sleep in Rome?").is_empty());
        assert!(of("how did I sleep in Oslo?").is_empty());
    }

    #[test]
    fn a_word_that_is_a_town_too_is_one_only_where_a_place_stands() {
        assert!(of("do I sleep better after a hot bath?").is_empty());
        assert_eq!(names_of("how did I sleep in bath"), ["Spa weekend"]);
        assert_eq!(names_of("was Bath good for my sleep?"), ["Spa weekend"]);
    }

    #[test]
    fn a_trip_without_a_name_is_the_last_one_with_those_before_it() {
        let all = ["Lisbon again", "Spa weekend", "Portugal"];
        assert_eq!(names_of("how did I sleep on my last trip?"), all);
        assert_eq!(names_of("do I walk more on holiday?"), all);
        assert_eq!(names_of("wie habe ich auf der Reise geschlafen?"), all);
        assert!(of("how did I sleep this week?").is_empty());
    }

    #[test]
    fn a_day_that_is_named_too_holds() {
        assert_eq!(
            of("how did I sleep in Lisbon on 2026-11-22?"),
            [(
                "Lisbon again".into(),
                "2026-11-22".into(),
                "2026-11-22".into()
            )]
        );
        // Named, but on other days: it is the days that are meant.
        assert!(of("how did I sleep in Porto on 2026-11-22?").is_empty());
    }
}
