// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What an address says about where it is, for [`super::geo`] to look up: its country, its postcode, its town
//! and what the town is in. From its parts ([`Wanted::of_parts`]), or from one text ([`Wanted::of_lines`]),
//! where the lines have to be told apart.
//!
//! **The town of a text is the name beside its postcode**, or, without one, the line after the street's. So
//! what matters is that a postcode is never missed: the line it is in would pass for the street, and the
//! county after it for the town ("29601 Marbella, Málaga"). A number is therefore a postcode wherever it has
//! as many digits as one of that country and isn't where that country writes the number of a house. That
//! takes a house's number for one now and then, which nearly always costs that address its position and no
//! more: a number in a text places an address only together with a town or a region the text names.
//!
//! What comes in is where somebody lives. Nothing here prints it, puts it in an error or keeps it, and no
//! type that holds it has a `Debug`.

use unicode_normalization::UnicodeNormalization;

use super::geo::Position;

/// Which side of the name beside it a country writes a number on.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Side {
    /// "10115 Berlin", "10 Example Road".
    Before,
    /// "Springfield IL 62701", "Beispielstr. 5".
    After,
    /// PM can't tell.
    Either,
}

/// How a country writes an address.
#[derive(Clone, Copy)]
pub struct Habits {
    pub postcode: Side,
    /// The number of a house, beside its street.
    pub house: Side,
}

/// What an address says about where it is.
#[derive(Default)]
pub struct Wanted {
    /// The pin it has already, when that is a town's or finer.
    pub pin: Option<Position>,
    /// ISO 3166-1, two capitals, or empty where it names no country PM can read.
    pub country: &'static str,
    /// Its town, and what it says the town is in, the smallest first.
    pub town: Option<String>,
    pub within: Vec<String>,
    /// The postcode, in each way a list may have it.
    pub(super) codes: Vec<String>,
    /// The postcode can't be anything else. One that isn't needs its town beside it.
    pub(super) sure: bool,
    /// It came in a field of its own.
    pub(super) own_code: bool,
    /// The name the postcode's line has beside it.
    pub(super) beside: Option<String>,
    /// The town with what stands in brackets after it, which may be of its name: "Halle (Saale)".
    pub(super) whole: Option<String>,
    /// The line that was taken for its street, where the number in it could be a postcode: without the number.
    /// Where a town has that name it is no street, and what follows is what that town is in.
    pub(super) street: Option<String>,
    /// All of it as [`key`] has it, for one that came as text.
    pub(super) text: String,
}

impl Wanted {
    /// Of an address in parts.
    pub fn of_parts(
        country: &'static str,
        postcode: Option<&str>,
        town: Option<String>,
        within: Vec<String>,
    ) -> Self {
        let code = postcode.map(code_key).filter(|code| !code.is_empty());
        // People leave their own country out.
        let country = match &code {
            Some(code) if country.is_empty() => {
                let zip = [5, 9].contains(&code.len()) && is_number(code, 5);
                let us = zip && within.iter().any(|name| state(name).is_some());
                let of_that_shape = |list: &&'static str| first_half(list, code).is_some();
                let by_shape = ["GB", "CA"].into_iter().find(of_that_shape);
                by_shape.or(us.then_some("US")).unwrap_or_default()
            }
            _ => country,
        };
        // "Praha 1", "Dublin 2".
        let town = town.and_then(|town| without_numbers(&town));
        let whole = town.clone();
        let (town, within) = match town.as_deref().and_then(brackets) {
            Some((town, more)) => (
                Some(town.to_owned()),
                [vec![more.to_owned()], within].concat(),
            ),
            None => (town, within),
        };
        Self {
            country,
            whole: whole.filter(|whole| town.as_ref() != Some(whole)),
            town,
            within,
            codes: code.map_or_else(Vec::new, |code| ways_of(country, code)),
            sure: true,
            own_code: true,
            ..Self::default()
        }
        .in_its_own_country()
    }

    /// Of an address that is one text: its lines, without the country.
    pub fn of_lines(country: &'static str, habits: Habits, lines: &[&str]) -> Self {
        let in_brackets = (lines.iter())
            .map(|line| names_in(country, &[(*line).to_owned()]).concat())
            .find(|line| brackets(line).is_some());
        let lines = as_written(country, lines);
        let country = match country {
            "" => by_shape(&lines).unwrap_or_default(),
            _ => country,
        };
        let mut wanted = Self {
            country,
            text: key(&lines.join(" ")),
            ..Self::default()
        };
        let names = match find_code(country, habits, &lines) {
            Some((at, found)) => {
                let street = lines[..at].iter().rposition(|line| numbered(line));
                let mut names = match found.before {
                    true => Vec::new(),
                    false => names_in(country, &lines[street.map_or(0, |street| street + 1)..at]),
                };
                names.extend(found.town.clone());
                // A state before its town's postcode has no town of its own there ("CA 90001").
                if !names.is_empty() || found.region.is_none() {
                    names.extend(found.region.clone());
                    names.extend(names_in(country, &lines[at + 1..]));
                }
                wanted.sure = found.sure;
                wanted.codes = found.codes;
                wanted.beside = found.town;
                // People leave their own country out, and no other writes it like this.
                let beside = found.region.as_ref().or(wanted.beside.as_ref());
                let zip = wanted.codes.first().map(String::len);
                let us = beside.is_some_and(|name| state(name).is_some()) && !found.before;
                if country.is_empty() && us && matches!(zip, Some(5 | 9)) {
                    wanted.country = "US";
                }
                names
            }
            None => {
                let last = lines.iter().rposition(|line| numbered(line));
                let street = last.filter(|last| last + 1 < lines.len());
                wanted.street = street
                    .map(|street| &lines[street])
                    .filter(|line| longest_number(line) >= 5)
                    .and_then(|line| without_numbers(line));
                let before_last = || lines[..last?].iter().rposition(|line| numbered(line));
                let street = street.or_else(before_last);
                names_in(country, &lines[street.map_or(0, |street| street + 1)..])
            }
        };
        let mut names = names.into_iter();
        wanted.town = names.next();
        wanted.within = names.collect();
        wanted.whole = in_brackets.filter(|whole| {
            let halves = wanted.town.iter().chain(wanted.within.first());
            brackets(whole).is_some_and(|(town, more)| halves.eq([town, more]))
        });
        wanted.in_its_own_country()
    }

    /// Islands whose people write the country they belong to, and which the lists have as countries of their
    /// own.
    fn in_its_own_country(mut self) -> Self {
        match self.country {
            "US" => {
                let territory = |name: &String| {
                    let name = key(name);
                    TERRITORIES
                        .iter()
                        .find(|(code, long)| name == *long || letters(&name) == *code)
                };
                if let Some((at, (country, _))) = (self.within.iter().enumerate())
                    .find_map(|(at, name)| Some((at, territory(name)?)))
                {
                    self.country = country;
                    self.within.remove(at);
                }
            }
            "FR" => {
                let of = |(start, _): &&(&str, &str)| {
                    self.codes
                        .iter()
                        .any(|code| code.starts_with(start) && code.len() == 5)
                };
                if let Some((_, country)) = OVERSEAS.iter().find(of) {
                    self.country = country;
                }
            }
            "GB" => {
                let of = |(start, _): &&(&str, &str)| {
                    self.codes.iter().any(|code| code.starts_with(start))
                };
                if let Some((_, country)) = CROWN.iter().find(of) {
                    self.country = country;
                }
            }
            _ => {}
        }
        self
    }

    /// Whether a country's list could place this by its postcode, and whose list that is.
    pub(super) fn list(&self) -> Option<&'static str> {
        list_of(self.country).filter(|_| self.pin.is_none() && !self.codes.is_empty())
    }

    /// The same, or whether that list may say which town of its name is meant, by the region after it. For
    /// counting whom a list would help before any is here.
    pub fn list_that_may_help(&self) -> Option<&'static str> {
        let region = self.town.as_ref().is_some_and(|town| {
            let known = |more: &&String| key(more) == key(town) || nation(more).is_some();
            !self.within.iter().all(|more| known(&more))
        });
        let may = region && self.pin.is_none();
        self.list()
            .or(list_with_towns(self.country).filter(|_| may))
    }
}

/// The lines, with what is written across two of them together and what is one line apart.
fn as_written(country: &str, lines: &[&str]) -> Vec<String> {
    let letter = |c: Option<char>| c.is_some_and(char::is_alphabetic);
    let mut lines: Vec<String> = lines
        .iter()
        .flat_map(|line| {
            // "34710 Kadıköy/İstanbul", "Marbella (Málaga)".
            let slash = line.split_once('/').filter(|(a, b)| {
                let names = letter(a.chars().last()) && letter(b.chars().next());
                names && matches!(country, "BR" | "TR")
            });
            match slash.or_else(|| brackets(line)) {
                Some((a, b)) if !a.trim().is_empty() => vec![a.trim(), b.trim()],
                _ => vec![*line],
            }
        })
        .map(str::to_owned)
        .collect();
    // "12, MG Road".
    if let [number, street, ..] = &lines[..] {
        let alone = number.len() <= 4 && longest_number(number) <= 3 && !number.contains(' ');
        if alone && numbered(number) && !numbered(street) {
            lines[0] = [number, " ", street].concat();
            lines.remove(1);
        }
    }
    lines
}

/// "Marbella (Málaga)", in its two halves.
fn brackets(line: &str) -> Option<(&str, &str)> {
    let (name, more) = line.trim().strip_suffix(')')?.split_once('(')?;
    Some((name.trim(), more.trim())).filter(|(name, more)| !name.is_empty() && !more.is_empty())
}

fn numbered(line: &str) -> bool {
    line.bytes().any(|b| b.is_ascii_digit())
}

fn longest_number(line: &str) -> usize {
    let numbers = line.split(|c: char| !c.is_ascii_digit());
    numbers.map(str::len).max().unwrap_or_default()
}

/// The names in some lines, without house numbers and postcodes.
fn names_in(country: &str, lines: &[String]) -> Vec<String> {
    let mut names = Vec::new();
    for line in lines {
        let words: Vec<&str> = line.split_whitespace().collect();
        if is_a_unit(&words) {
            continue;
        }
        let (town, region) = town_and_region(country, &words, 2);
        names.extend(town);
        names.extend(region);
    }
    names
}

/// "Unit B", "Apt C": a door, on a line of its own.
fn is_a_unit(words: &[&str]) -> bool {
    const UNITS: [&str; 7] = ["apt", "bldg", "flat", "floor", "room", "suite", "unit"];
    matches!(words, [unit, door] if door.len() <= 2 && UNITS.contains(&&*key(unit)))
}

/// A town and the two or three capitals after it, if it has any: "Springfield IL", "São Paulo - SP". Only
/// where there are `least` words, since a town may be written in capitals ("89073 ULM"), and in a line of
/// capitals only for one that is known ("SANTA FE" has none).
fn town_and_region(
    country: &str,
    words: &[&str],
    least: usize,
) -> (Option<String>, Option<String>) {
    let mut words: Vec<&str> = words
        .iter()
        .copied()
        .filter(|word| !numbered(word) && word.contains(char::is_alphanumeric))
        .collect();
    let shouted = words.len() > 1 && !words.concat().contains(char::is_lowercase);
    let is_region = |word: &mut &str| {
        let short = (2..=3).contains(&word.len()) && is_letters(word);
        short && (!shouted || is_a_regions(country, word))
    };
    let region = match words.len() >= least {
        true => words.pop_if(is_region),
        false => None,
    };
    let town = (!words.is_empty()).then(|| words.join(" "));
    (town, region.map(str::to_owned))
}

/// Whether a region of the country goes by these letters, where people write them after a town.
fn is_a_regions(country: &str, letters: &str) -> bool {
    match country {
        // Any two are a province's, or none's.
        "IT" => letters.len() == 2,
        "" | "US" => state(letters).is_some(),
        _ => regions_of(country)
            .iter()
            .any(|(short, ..)| *short == letters),
    }
}

/// What the line with the postcode says.
struct Found {
    codes: Vec<String>,
    /// A whole postcode with letters in it is nothing else.
    sure: bool,
    /// Whether it came before the town.
    before: bool,
    town: Option<String>,
    region: Option<String>,
}

impl Found {
    fn new(country: &str, codes: Vec<String>, before: bool, beside: &[&str]) -> Self {
        let (town, region) = town_and_region(country, beside, if before { 2 } else { 1 });
        Self {
            codes,
            sure: false,
            before: before && town.is_some(),
            town,
            region,
        }
    }
}

/// The line with the postcode, and what it says. The last that has one.
fn find_code(country: &str, habits: Habits, lines: &[String]) -> Option<(usize, Found)> {
    let words: Vec<Vec<&str>> = lines.iter().map(|line| words_of(line)).collect();
    // The first number is a house's, unless this country writes those on the other side.
    let first = lines.iter().position(|line| numbered(line))?;
    let from_the_end = || (first..lines.len()).rev();
    let list = whose(country);
    if LETTERED.contains(&list) {
        let whole = |at: usize| Some((at, lettered(list, &words[at])?));
        let half = |at: usize| Some((at, half_of_one(list, &words[at])?));
        return from_the_end()
            .find_map(whole)
            .or_else(|| from_the_end().filter(|at| *at != first).find_map(half));
    }
    let shortest = shortest(country);
    let ours = |at: usize| {
        let house = at == first
            && (habits.house == habits.postcode
                || habits.house == Side::Either
                || habits.postcode == Side::Either);
        // Most countries' last line has the town.
        let least = 3 + usize::from(at + 1 != lines.len()) + usize::from(house);
        let found = of_digits(country, habits.postcode, &words[at], least.max(shortest))?;
        Some((at, found))
    };
    // Where this country doesn't write it, but somebody did.
    let other = match habits.postcode {
        Side::Before => Side::After,
        Side::After => Side::Before,
        Side::Either => return from_the_end().find_map(ours),
    };
    let theirs = |at: usize| {
        let house = at == first && habits.house == other;
        // A house there may well have five digits.
        if house && country == "US" {
            return None;
        }
        let least = 4 + usize::from(house);
        Some((
            at,
            of_digits(country, other, &words[at], least.max(shortest))?,
        ))
    };
    from_the_end()
        .find_map(ours)
        .or_else(|| from_the_end().find_map(theirs))
}

/// The words of a line to look for a postcode in: not the number of a post office box, nor what only says
/// that a postcode follows, nor "Cedex", which says it is one for much post.
fn words_of(line: &str) -> Vec<&str> {
    const BOXES: [&str; 9] = [
        "bp", "cs", "postfach", "apartado", "apdo", "casilla", "postbus", "postboks", "postale",
    ];
    const LABELS: [&str; 7] = ["cp", "c p", "cep", "plz", "zip", "pin", "postcode"];
    let mut words: Vec<&str> = Vec::new();
    let mut before = String::new();
    for word in line.split_whitespace() {
        let plain = key(word);
        if plain == "cedex" {
            break;
        }
        if plain.is_empty() {
            continue;
        }
        if !word.starts_with(|c: char| c.is_ascii_digit()) {
            words.push(word);
            // "Código Postal" is what a box's "Postal" is not.
            before = match (&*before, &*plain) {
                ("codigo", "postal") => "cp".to_owned(),
                (_, "postal") => "bp".to_owned(),
                (_, "no" | "nr") => before,
                _ => plain,
            };
            continue;
        }
        let a_box = before.ends_with("box") || BOXES.contains(&&*before);
        if LABELS.contains(&&*before) {
            words.pop();
        }
        before.clear();
        if a_box {
            continue;
        }
        // "29601-Marbella".
        match word.split_once('-') {
            Some((code, name)) if is_number(code, 4) && is_name(name) => words.extend([code, name]),
            _ => words.push(word),
        }
    }
    // "Marbella-29601".
    if let Some((name, code)) = words.last().and_then(|word| word.rsplit_once('-')) {
        if is_number(code, 4) && is_name(name) && name.chars().count() > 3 {
            words.pop();
            words.extend([name, code]);
        }
    }
    words
}

fn is_number(word: &str, least: usize) -> bool {
    word.len() >= least && word.bytes().all(|b| b.is_ascii_digit())
}

fn is_name(word: &str) -> bool {
    word.chars().count() > 2 && word.chars().all(|c| c.is_alphabetic() || c == '-')
}

/// A postcode with letters in it, and what is beside it.
fn lettered(list: &str, words: &[&str]) -> Option<Found> {
    // Two words together first: "SW1A 2AA".
    [2, 1].into_iter().find_map(|of| {
        let (at, code) = (words.windows(of).enumerate().rev())
            .filter(|(_, together)| !together.last().is_some_and(|word| is_ordinal(word)))
            .map(|(at, together)| (at, code_key(&together.concat())))
            .find(|(_, code)| first_half(list, code).is_some())?;
        let beside = [&words[..at], &words[at + of..]].concat();
        Some(Found {
            sure: true,
            ..Found::new(list, vec![code], at == 0, &beside)
        })
    })
}

/// "2nd", as in "Apt B1 2nd Floor".
fn is_ordinal(word: &str) -> bool {
    ["st", "nd", "rd", "th"].iter().any(|end| {
        word.strip_suffix(end)
            .is_some_and(|number| is_number(number, 1))
    })
}

/// Half of one at either end of a line: "Leeds LS1".
fn half_of_one(list: &str, words: &[&str]) -> Option<Found> {
    let rest = match list {
        "GB" => "1AA",
        "CA" => "1A1",
        "IE" => "A111",
        _ => return None,
    };
    let half = |word: &str| {
        let half = code_key(word);
        let is_one = first_half(list, &[&half, rest].concat()).is_some_and(|first| first == half);
        is_one.then(|| vec![half])
    };
    let (first, last) = (words.first()?, words.last()?);
    half(last)
        .map(|half| Found::new(list, half, false, &words[..words.len() - 1]))
        .or_else(|| Some(Found::new(list, half(first)?, true, &words[1..])))
}

/// A postcode of `least` digits or more on one side of a line, or alone in it, and what is beside it.
fn of_digits(country: &str, side: Side, words: &[&str], least: usize) -> Option<Found> {
    let long_enough = |code: &String| code.len() >= least;
    let is_short = |word: &str| word.len() <= 3 && is_letters(word);
    // With a name after it, or first in the line. The street may be before it ("Via Roma 5 - 20121 Milano").
    let before = || {
        let (at, code, of) = (0..words.len()).rev().find_map(|at| {
            let (code, of) = digits(country, &words[at..])?;
            let named = words[at + of..].iter().any(|word| !numbered(word));
            let code = Some(code).filter(long_enough)?;
            // "D 10115" alone, but "IL 62701" where the country isn't known.
            let first = at == 0 || (at == 1 && side == Side::Before && is_short(words[0]));
            (named || first).then_some((at, code, of))
        })?;
        // "D 10115 Berlin".
        let letters = words[..at].last().filter(|word| is_short(word));
        let codes = match letters {
            Some(letters) => vec![code.clone(), [letters, &*code].concat()],
            None => ways_of(country, code),
        };
        Some(Found::new(country, codes, true, &words[at + of..]))
    };
    let after = || {
        let of_two = words.len().checked_sub(2).map(|at| &words[at..]);
        let two = of_two
            .and_then(|two| digits(country, two))
            .filter(|(_, of)| *of == 2);
        let (code, of) = two.or_else(|| digits(country, &words[words.len().checked_sub(1)?..]))?;
        let code = Some(code).filter(long_enough)?;
        let beside = &words[..words.len() - of];
        Some(Found::new(country, ways_of(country, code), false, beside))
    };
    let alone = || after().filter(|found| found.town.is_none() && found.region.is_none());
    match side {
        Side::Before => before().or_else(alone),
        Side::After => after(),
        Side::Either => before().or_else(after),
    }
}

/// The digits of a postcode that `words` begin with, and how many of them it takes: "10115", "1000-001",
/// "123 45", "LV-1010".
fn digits(country: &str, words: &[&str]) -> Option<(String, usize)> {
    let first = *words.first()?;
    if let Some(second) = words.get(1) {
        let both = first.len() == 3 && is_number(first, 3) && is_number(second, 2);
        if both && second.len() <= 3 {
            return Some(([first, second].concat(), 2));
        }
    }
    let code = match first.split_once('-') {
        Some((letters, code)) if letters.len() <= 3 && is_letters(letters) => code.to_owned(),
        _ => without_letters(country, &code_key(first))?,
    };
    let code = code.replace('-', "");
    (is_number(&code, 3) && code.len() <= 9).then_some((code, 1))
}

/// An Argentinian code has letters around the four digits its list has ("C1043AAZ"), and some countries put
/// their own two before theirs ("LV1010"). Any other is left as it is.
fn without_letters(country: &str, code: &str) -> Option<String> {
    let known = match country {
        "AR" => code
            .strip_prefix(|c: char| c.is_ascii_uppercase())
            .and_then(|rest| rest.get(..4))
            .filter(|rest| is_number(rest, 4) && [5, 8].contains(&code.len())),
        "" => None,
        _ => code.strip_prefix(country).filter(|rest| is_number(rest, 3)),
    };
    Some(known.unwrap_or(code).to_owned())
}

/// A postcode in each way the list of its country may have it: as it is, without the letters of a country
/// before it ("D10115"), and with ("LV1010").
fn ways_of(country: &str, code: String) -> Vec<String> {
    let mut ways = Vec::new();
    let bare = code.trim_start_matches(|c: char| c.is_ascii_uppercase());
    if code.len() - bare.len() <= 3 && is_number(bare, 3) && bare != code {
        ways.push(bare.to_owned());
    } else if country == "AR" {
        ways.extend(without_letters(country, &code).filter(|digits| *digits != code));
    }
    if is_number(&code, 3) && !country.is_empty() {
        ways.push([country, &code].concat());
    }
    ways.insert(0, code);
    ways
}

/// How many digits the shortest postcode of a country has.
fn shortest(country: &str) -> usize {
    const THREE: [&str; 9] = ["", "FO", "GN", "IS", "LS", "MG", "OM", "PG", "TW"];
    const FOUR: [&str; 42] = [
        "AF", "AL", "AM", "AR", "AT", "AU", "BD", "BE", "BG", "CC", "CH", "CV", "CX", "CY", "DK",
        "ET", "GE", "GL", "GW", "HM", "HT", "HU", "LI", "LR", "LU", "LV", "MD", "MK", "MZ", "NE",
        "NF", "NO", "NZ", "PH", "PT", "PY", "SI", "SJ", "SV", "TN", "VE", "ZA",
    ];
    if THREE.contains(&country) {
        3
    } else if FOUR.contains(&country) {
        4
    } else {
        5
    }
}

/// The country whose postcodes look like one in the lines, where no other's do.
fn by_shape(lines: &[String]) -> Option<&'static str> {
    ["GB", "CA"].into_iter().find(|country| {
        let mut lines = lines.iter().rev();
        lines.any(|line| lettered(country, &words_of(line)).is_some())
    })
}

/// A line without its house numbers and postcodes (every word with a digit in it), or `None` when nothing is
/// left.
pub fn without_numbers(line: &str) -> Option<String> {
    let words = line
        .split_whitespace()
        .filter(|word| !word.chars().any(|c| c.is_ascii_digit()));
    Some(words.collect::<Vec<_>>().join(" ")).filter(|left| !left.is_empty())
}

/// A name as the lists keep it: no capitals, accents or punctuation, and one space between words.
pub(super) fn key(name: &str) -> String {
    let plain: String = name
        .nfkd()
        .filter(|c| !('\u{0300}'..='\u{036f}').contains(c) && !matches!(c, '\'' | '’' | 'ʻ' | '`'))
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            // Letters of their own to Unicode, and with a line to those who can't type them.
            'ı' => 'i',
            'ł' => 'l',
            'ø' => 'o',
            'đ' => 'd',
            c => c,
        })
        .collect();
    plain.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The name of a region, without the words that only say it is one: "Co. Galway", "Los Angeles County".
pub(super) fn area_key(name: &str) -> String {
    const BEFORE: [&str; 13] = [
        "county ",
        "co ",
        "state of ",
        "estado de ",
        "province of ",
        "province de ",
        "provincia de ",
        "provincia di ",
        "kanton ",
        "canton of ",
        "canton de ",
        "canton ",
        "region ",
    ];
    const AFTER: [&str; 5] = [" county", " state", " province", " prefecture", " region"];
    let name = key(name);
    let short = (BEFORE.iter())
        .find_map(|before| name.strip_prefix(before))
        .or_else(|| AFTER.iter().find_map(|after| name.strip_suffix(after)));
    short.map(str::to_owned).unwrap_or(name)
}

/// The letters a region goes by, from a name as [`key`] has it: "il", "d c".
pub(super) fn letters(name: &str) -> String {
    let apart = name.split(' ').all(|word| word.len() == 1);
    let name = if apart {
        name.replace(' ', "")
    } else {
        name.to_owned()
    };
    name.to_uppercase()
}

/// A postcode as the lists keep it: capitals and digits alone.
pub(super) fn code_key(code: &str) -> String {
    code.nfkc()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

pub(super) fn is_letters(code: &str) -> bool {
    !code.is_empty() && code.bytes().all(|b| b.is_ascii_uppercase())
}

/// The countries whose postcodes have letters in them, in a shape [`first_half`] knows.
const LETTERED: [&str; 4] = ["GB", "NL", "CA", "IE"];

/// The first half of a whole postcode, in the countries where that says the place a little less exactly.
/// `None` for anything that isn't in the shape of that country's.
pub(super) fn first_half<'a>(country: &str, code: &'a str) -> Option<&'a str> {
    let shape: String = code
        .bytes()
        .map(|b| if b.is_ascii_digit() { '9' } else { 'A' })
        .collect();
    let half = match country {
        "GB" => {
            let half = shape.strip_suffix("9AA")?;
            let known = ["A9", "A99", "AA9", "AA99", "A9A", "AA9A"].contains(&half);
            // Letters that look like others are in no second half.
            let last = code.get(half.len() + 1..)?;
            (known && !last.contains(['C', 'I', 'K', 'M', 'O', 'V'])).then_some(half.len())?
        }
        "NL" if shape == "9999AA" => 4,
        "CA" if shape == "A9A9A9" => 3,
        // An Irish code's first half names an area, the rest one door. Only the first is ever in a list.
        // Its third is a digit but in one, "D6W". "D12 Park" is none.
        "IE" if code.len() == 7
            && (shape.starts_with("A99") || code.starts_with("D6W"))
            && shape[3..].contains('9') =>
        {
            3
        }
        // "62701-1234".
        "US" if shape == "999999999" => 5,
        _ => return None,
    };
    code.get(..half)
}

/// The parts of the UK by the short codes the list of towns has for them. Each is a country to those who
/// live there and a region to GeoNames, so an address may end in one.
const NATIONS: [(&str, &str); 4] = [
    ("england", "ENG"),
    ("scotland", "SCT"),
    ("wales", "WLS"),
    ("northern ireland", "NIR"),
];

/// The short code of the part of the UK by that name.
pub fn nation(name: &str) -> Option<&'static str> {
    let name = key(name);
    NATIONS
        .iter()
        .find(|(n, _)| *n == name)
        .map(|(_, code)| *code)
}

/// Lands of the United States that the lists have as countries: their letters, and their names by [`key`].
const TERRITORIES: [(&str, &str); 5] = [
    ("PR", "puerto rico"),
    ("GU", "guam"),
    ("VI", "us virgin islands"),
    ("AS", "american samoa"),
    ("MP", "northern mariana islands"),
];

/// Of France, by how their postcodes begin.
const OVERSEAS: [(&str, &str); 9] = [
    ("971", "GP"),
    ("972", "MQ"),
    ("973", "GF"),
    ("974", "RE"),
    ("975", "PM"),
    ("976", "YT"),
    ("986", "WF"),
    ("987", "PF"),
    ("988", "NC"),
];

/// The islands of the Crown, by how theirs begin. The UK's list has those.
const CROWN: [(&str, &str); 3] = [("IM", "IM"), ("JE", "JE"), ("GY", "GG")];

/// Whose postcodes a country has: its own, but for the islands of the Crown.
fn whose(country: &str) -> &str {
    match country {
        "IM" | "JE" | "GG" => "GB",
        _ => country,
    }
}

/// Which list has the postcodes of a country, if GeoNames has one.
pub(super) fn list_of(country: &str) -> Option<&'static str> {
    let whose = whose(country);
    LISTED.iter().copied().find(|list| *list == whose)
}

/// The letters of a state of the United States, from those or from its name.
pub(super) fn state(name: &str) -> Option<&'static str> {
    let name = key(name);
    let letters = letters(&name);
    let mut states = STATES.iter();
    let state = states.find(|(code, long)| *code == letters || *long == name);
    state.map(|(code, _)| *code)
}

/// The list of towns has them by their letters.
const STATES: [(&str, &str); 51] = [
    ("AK", "alaska"),
    ("AL", "alabama"),
    ("AR", "arkansas"),
    ("AZ", "arizona"),
    ("CA", "california"),
    ("CO", "colorado"),
    ("CT", "connecticut"),
    ("DC", "district of columbia"),
    ("DE", "delaware"),
    ("FL", "florida"),
    ("GA", "georgia"),
    ("HI", "hawaii"),
    ("IA", "iowa"),
    ("ID", "idaho"),
    ("IL", "illinois"),
    ("IN", "indiana"),
    ("KS", "kansas"),
    ("KY", "kentucky"),
    ("LA", "louisiana"),
    ("MA", "massachusetts"),
    ("MD", "maryland"),
    ("ME", "maine"),
    ("MI", "michigan"),
    ("MN", "minnesota"),
    ("MO", "missouri"),
    ("MS", "mississippi"),
    ("MT", "montana"),
    ("NC", "north carolina"),
    ("ND", "north dakota"),
    ("NE", "nebraska"),
    ("NH", "new hampshire"),
    ("NJ", "new jersey"),
    ("NM", "new mexico"),
    ("NV", "nevada"),
    ("NY", "new york"),
    ("OH", "ohio"),
    ("OK", "oklahoma"),
    ("OR", "oregon"),
    ("PA", "pennsylvania"),
    ("RI", "rhode island"),
    ("SC", "south carolina"),
    ("SD", "south dakota"),
    ("TN", "tennessee"),
    ("TX", "texas"),
    ("UT", "utah"),
    ("VA", "virginia"),
    ("VT", "vermont"),
    ("WA", "washington"),
    ("WI", "wisconsin"),
    ("WV", "west virginia"),
    ("WY", "wyoming"),
];

/// A region of a country: the letters people write for it, its name by [`key`], and the number the list of towns
/// has for it.
type Region = (&'static str, &'static str, &'static str);

/// The regions of a country, where PM knows them without its list.
pub(super) fn regions_of(country: &str) -> &'static [Region] {
    match country {
        "AU" => &AUSTRALIA,
        "BR" => &BRAZIL,
        "CA" => &CANADA,
        "DE" => &GERMANY,
        "PL" => &POLAND,
        _ => &[],
    }
}

const AUSTRALIA: [Region; 8] = [
    ("ACT", "australian capital territory", "01"),
    ("NSW", "new south wales", "02"),
    ("NT", "northern territory", "03"),
    ("QLD", "queensland", "04"),
    ("SA", "south australia", "05"),
    ("TAS", "tasmania", "06"),
    ("VIC", "victoria", "07"),
    ("WA", "western australia", "08"),
];

/// Brazil's own list has no letters, and one position for a whole municipality, which can be a hundred
/// kilometres from the town.
const BRAZIL: [Region; 27] = [
    ("AC", "acre", "01"),
    ("AL", "alagoas", "02"),
    ("AM", "amazonas", "04"),
    ("AP", "amapa", "03"),
    ("BA", "bahia", "05"),
    ("CE", "ceara", "06"),
    ("DF", "distrito federal", "07"),
    ("ES", "espirito santo", "08"),
    ("GO", "goias", "29"),
    ("MA", "maranhao", "13"),
    ("MG", "minas gerais", "15"),
    ("MS", "mato grosso do sul", "11"),
    ("MT", "mato grosso", "14"),
    ("PA", "para", "16"),
    ("PB", "paraiba", "17"),
    ("PE", "pernambuco", "30"),
    ("PI", "piaui", "20"),
    ("PR", "parana", "18"),
    ("RJ", "rio de janeiro", "21"),
    ("RN", "rio grande do norte", "22"),
    ("RO", "rondonia", "24"),
    ("RR", "roraima", "25"),
    ("RS", "rio grande do sul", "23"),
    ("SC", "santa catarina", "26"),
    ("SE", "sergipe", "28"),
    ("SP", "sao paulo", "27"),
    ("TO", "tocantins", "31"),
];

/// In German and in English, since GeoNames has some of one and some of the other.
const GERMANY: [Region; 25] = [
    ("BB", "brandenburg", "11"),
    ("BE", "berlin", "16"),
    ("BW", "baden wurttemberg", "01"),
    ("BY", "bavaria", "02"),
    ("BY", "bayern", "02"),
    ("HB", "bremen", "03"),
    ("HE", "hesse", "05"),
    ("HE", "hessen", "05"),
    ("HH", "hamburg", "04"),
    ("MV", "mecklenburg vorpommern", "12"),
    ("MV", "mecklenburg western pomerania", "12"),
    ("NI", "lower saxony", "06"),
    ("NI", "niedersachsen", "06"),
    ("NW", "nordrhein westfalen", "07"),
    ("NW", "north rhine westphalia", "07"),
    ("RP", "rheinland pfalz", "08"),
    ("RP", "rhineland palatinate", "08"),
    ("SH", "schleswig holstein", "10"),
    ("SL", "saarland", "09"),
    ("SN", "sachsen", "13"),
    ("SN", "saxony", "13"),
    ("ST", "sachsen anhalt", "14"),
    ("ST", "saxony anhalt", "14"),
    ("TH", "thuringen", "15"),
    ("TH", "thuringia", "15"),
];

/// The same, in Polish and in English.
const POLAND: [Region; 31] = [
    ("DS", "dolnoslaskie", "72"),
    ("DS", "lower silesia", "72"),
    ("KP", "kujawsko pomorskie", "73"),
    ("KP", "kuyavia pomerania", "73"),
    ("LD", "lodzkie", "74"),
    ("LD", "lodz", "74"),
    ("LU", "lubelskie", "75"),
    ("LU", "lublin", "75"),
    ("LB", "lubuskie", "76"),
    ("LB", "lubusz", "76"),
    ("MA", "malopolskie", "77"),
    ("MA", "lesser poland", "77"),
    ("MZ", "mazowieckie", "78"),
    ("MZ", "mazovia", "78"),
    ("OP", "opolskie", "79"),
    ("OP", "opole", "79"),
    ("PK", "podkarpackie", "80"),
    ("PK", "subcarpathia", "80"),
    ("PD", "podlaskie", "81"),
    ("PD", "podlasie", "81"),
    ("PM", "pomorskie", "82"),
    ("PM", "pomerania", "82"),
    ("SL", "slaskie", "83"),
    ("SL", "silesia", "83"),
    ("SK", "swietokrzyskie", "84"),
    ("WN", "warminsko mazurskie", "85"),
    ("WN", "warmia masuria", "85"),
    ("WP", "wielkopolskie", "86"),
    ("WP", "greater poland", "86"),
    ("ZP", "zachodniopomorskie", "87"),
    ("ZP", "west pomerania", "87"),
];

const CANADA: [Region; 13] = [
    ("AB", "alberta", "01"),
    ("BC", "british columbia", "02"),
    ("MB", "manitoba", "03"),
    ("NB", "new brunswick", "04"),
    ("NL", "newfoundland and labrador", "05"),
    ("NS", "nova scotia", "07"),
    ("NT", "northwest territories", "13"),
    ("NU", "nunavut", "14"),
    ("ON", "ontario", "08"),
    ("PE", "prince edward island", "09"),
    ("QC", "quebec", "10"),
    ("SK", "saskatchewan", "11"),
    ("YT", "yukon", "12"),
];

/// The same, if it has the names of towns and villages. Ireland's has only those of areas.
pub(super) fn list_with_towns(country: &str) -> Option<&'static str> {
    list_of(country).filter(|list| !["IE", "SG"].contains(list))
}

/// The countries GeoNames has a list of postcodes for, as of December 2026.
pub const LISTED: [&str; 122] = [
    "AD", "AE", "AI", "AL", "AM", "AR", "AS", "AT", "AU", "AX", "AZ", "BD", "BE", "BG", "BM", "BR",
    "BY", "CA", "CC", "CH", "CL", "CN", "CO", "CR", "CX", "CY", "CZ", "DE", "DK", "DO", "DZ", "EC",
    "EE", "ES", "FI", "FK", "FM", "FO", "FR", "GB", "GF", "GI", "GL", "GP", "GS", "GT", "GU", "HK",
    "HM", "HN", "HR", "HT", "HU", "ID", "IE", "IN", "IO", "IS", "IT", "JP", "KE", "KR", "LI", "LK",
    "LT", "LU", "LV", "MA", "MC", "MD", "MH", "MK", "MN", "MO", "MP", "MQ", "MT", "MW", "MX", "MY",
    "NC", "NF", "NL", "NO", "NR", "NU", "NZ", "PA", "PE", "PF", "PH", "PK", "PL", "PM", "PN", "PR",
    "PT", "PW", "PY", "RE", "RO", "RS", "RU", "SE", "SG", "SI", "SJ", "SK", "SM", "TC", "TH", "TR",
    "UA", "US", "UY", "VA", "VI", "VN", "WF", "WS", "YT", "ZA",
];

#[cfg(test)]
#[path = "address_tests.rs"]
mod tests;
