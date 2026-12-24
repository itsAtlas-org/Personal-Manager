// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The pin an address or a "where they are now" entry can carry: where on the map it is and how
//! exact that is (`person_details.place`, v67), kept in PM alone: for the person's time
//! difference ([`super::zone_hint`]), and the World Map when it comes.
//!
//! A pin is a separate column, never part of `parts`: nothing that builds a card, a vCard or a
//! Google or iCloud request selects the column (they name their own), so a position can't leak to
//! Google or Apple, and an address whose parts held only a pin can't break a writer that exports
//! them. A test (`people::tests`) pins the list of readers.
//!
//! **When it goes.** The pin marks a place, so it is dropped whenever the text or the parts change,
//! for every kind: a stale pin on a moved address is worse than none. The one exception is the flat
//! (`extended`), a line inside the same building. [`survives`] is that rule, applied by Rust at the
//! two writers that change a detail (the editor's save and the sync's apply); a person merge
//! carries a pin only onto an equal row that has none.
//!
//! Pure: no database, no clock (the caller passes the date).

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{refuse, Result};

/// How exact a pin is, finest first.
pub const PRECISIONS: [&str; 6] = [
    "building", "street", "postcode", "city", "region", "country",
];

/// The only source PM records a pin from.
pub const SOURCE: &str = "photon";

/// A pin the editor picked this session, as the page sends it. The source and the date are PM's to
/// write, not the page's.
#[derive(Clone, Serialize, Deserialize)]
pub struct PlaceDraft {
    pub lat: f64,
    pub lon: f64,
    pub precision: String,
    pub country_code: String,
}

/// A stored pin, as the `place` column holds it (JSON) and the record reads it.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct PlacePin {
    pub lat: f64,
    pub lon: f64,
    pub precision: String,
    /// ISO 3166-1 alpha-2, or empty when the service gave none.
    pub country_code: String,
    pub source: String,
    /// `YYYY-MM-DD`: the day it was picked.
    pub at: String,
}

/// By hand, without the position: a pin is where someone lives, a contact value, and a type
/// holding one never derives `Debug` (AGENTS.md). Tests' `assert_eq!` still prints which pin it was.
impl std::fmt::Debug for PlacePin {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PlacePin")
            .field("precision", &self.precision)
            .field("source", &self.source)
            .field("at", &self.at)
            .finish_non_exhaustive()
    }
}

/// Six decimals is about a tenth of a metre: finer than any service knows, and the same number
/// however the page rounded it.
fn six(v: f64) -> f64 {
    (v * 1_000_000.0).round() / 1_000_000.0
}

/// A draft as a pin to store (checked: a position on Earth, a precision PM knows, a country code
/// that is two capitals or nothing). The refusal names no value.
pub fn pin_from_draft(d: &PlaceDraft, at: &str) -> Result<PlacePin> {
    let ok_position = d.lat.is_finite()
        && d.lon.is_finite()
        && (-90.0..=90.0).contains(&d.lat)
        && (-180.0..=180.0).contains(&d.lon);
    if !ok_position {
        return Err(refuse("That place has no position on the map."));
    }
    if !PRECISIONS.contains(&d.precision.as_str()) {
        return Err(refuse("That place has a precision PM doesn't know."));
    }
    let code = d.country_code.trim().to_ascii_uppercase();
    if !(code.is_empty() || (code.len() == 2 && code.bytes().all(|b| b.is_ascii_uppercase()))) {
        return Err(refuse("That place has a country code PM doesn't know."));
    }
    Ok(PlacePin {
        lat: six(d.lat),
        lon: six(d.lon),
        precision: d.precision.clone(),
        country_code: code,
        source: SOURCE.to_string(),
        at: at.chars().take(10).collect(),
    })
}

/// The column's text for a pin.
pub fn to_text(pin: &PlacePin) -> String {
    serde_json::to_string(pin).unwrap_or_default()
}

/// A pin from the column's text, or `None` for no pin or text that isn't one (a damaged column
/// reads as no pin).
pub fn from_text(text: Option<&str>) -> Option<PlacePin> {
    let pin: PlacePin = serde_json::from_str(text?).ok()?;
    PRECISIONS.contains(&pin.precision.as_str()).then_some(pin)
}

/// An address's parts as the comparison reads them: blanks gone, ends trimmed, in key order, and
/// the flat (`extended`) left out unless `with_flat`. Anything but an object reads as no parts.
pub fn parts_pairs(parts: Option<&Value>, with_flat: bool) -> Option<Vec<(String, String)>> {
    let object = parts?.as_object()?;
    let mut pairs: Vec<(String, String)> = object
        .iter()
        .filter(|(k, _)| with_flat || k.as_str() != "extended")
        .filter_map(|(k, v)| match v {
            Value::String(s) if !s.trim().is_empty() => Some((k.clone(), s.trim().to_string())),
            Value::String(_) | Value::Null => None,
            other => Some((k.clone(), other.to_string())),
        })
        .collect();
    pairs.sort();
    Some(pairs)
}

/// Whether a text that gained, lost or kept its second line is the same address: the old text with
/// one line added or removed after the first, and no other line changed. A free-text address holds
/// its flat as that second line, so adding or taking away the flat changes no other word.
fn only_the_flat_line_differs(old: &str, new: &str) -> bool {
    let (old, new): (Vec<&str>, Vec<&str>) = (old.lines().collect(), new.lines().collect());
    let without_second = |lines: &[&str]| -> Vec<String> {
        lines
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != 1)
            .map(|(_, l)| l.trim().to_string())
            .collect()
    };
    match new.len().cmp(&old.len()) {
        std::cmp::Ordering::Equal => old
            .iter()
            .map(|l| l.trim())
            .eq(new.iter().map(|l| l.trim())),
        std::cmp::Ordering::Greater => {
            new.len() == old.len() + 1
                && !old.is_empty()
                && without_second(&new)
                    == old.iter().map(|l| l.trim().to_string()).collect::<Vec<_>>()
        }
        std::cmp::Ordering::Less => {
            old.len() == new.len() + 1
                && !new.is_empty()
                && without_second(&old)
                    == new.iter().map(|l| l.trim().to_string()).collect::<Vec<_>>()
        }
    }
}

/// Whether a pin stays on a detail that changed from `old` to `new` (value text and parts).
///
/// - Both have parts: it stays when every part but the flat is the same; the text is then whatever
///   the writer composes from the parts.
/// - Neither has parts: it stays when the text is the same, or differs only by a flat line
///   (second line added or removed).
/// - One has parts and the other doesn't: the parts were dropped (a hand edit of the text) or
///   gained: it goes.
pub fn survives(
    old_value: &str,
    old_parts: Option<&Value>,
    new_value: &str,
    new_parts: Option<&Value>,
) -> bool {
    match (parts_pairs(old_parts, false), parts_pairs(new_parts, false)) {
        (Some(a), Some(b)) => a == b,
        (None, None) => only_the_flat_line_differs(old_value, new_value),
        _ => false,
    }
}

/// The pin that goes onto a row that has `have`, when `carried` is offered by an equal row a merge
/// is dropping: the offered one only fills a blank (a pin the survivor already has stays).
pub fn carried(have: Option<&str>, offered: Option<&str>) -> Option<String> {
    if from_text(have).is_some() {
        return None;
    }
    from_text(offered).map(|p| to_text(&p))
}
