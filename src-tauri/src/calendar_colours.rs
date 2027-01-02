// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The colour each service gives a calendar, as the `#rrggbb` it is drawn in there. PM shows that colour,
//! so a calendar looks the same in PM as at its service.
//!
//! - **Google** still answers with the shades its calendars had years ago and draws newer ones in Google
//!   Calendar, name by name ([`GOOGLE`]). A colour somebody mixed themselves comes as it is.
//! - **Outlook** says the colour itself (`hexColor`), but not for every calendar, and takes only one of nine
//!   by name ([`OUTLOOK`]).
//! - **iCloud** keeps any colour, with its opacity at the end.

/// `#rrggbb` in lower case, or `None` for anything else: the value becomes a style in the page.
pub fn hex(text: &str) -> Option<String> {
    let digits = text.trim().strip_prefix('#')?;
    (digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| format!("#{}", digits.to_ascii_lowercase()))
}

/// Google's 24 calendar colours in the order of its `colors` list: what its API says, and what Google
/// Calendar draws. Google documents only the first.
const GOOGLE: [(&str, &str); 24] = [
    ("#ac725e", "#795548"), // Cocoa
    ("#d06b64", "#e67c73"), // Flamingo
    ("#f83a22", "#d50000"), // Tomato
    ("#fa573c", "#f4511e"), // Tangerine
    ("#ff7537", "#ef6c00"), // Pumpkin
    ("#ffad46", "#f09300"), // Mango
    ("#42d692", "#009688"), // Eucalyptus
    ("#16a765", "#0b8043"), // Basil
    ("#7bd148", "#7cb342"), // Pistachio
    ("#b3dc6c", "#c0ca33"), // Avocado
    ("#fbe983", "#e4c441"), // Citron
    ("#fad165", "#f6bf26"), // Banana
    ("#92e1c0", "#33b679"), // Sage
    ("#9fe1e7", "#039be5"), // Peacock
    ("#9fc6e7", "#4285f4"), // Cobalt
    ("#4986e7", "#3f51b5"), // Blueberry
    ("#9a9cff", "#7986cb"), // Lavender
    ("#b99aff", "#b39ddb"), // Wisteria
    ("#c2c2c2", "#616161"), // Graphite
    ("#cabdbf", "#a79b8e"), // Birch
    ("#cca6ac", "#ad1457"), // Radicchio
    ("#f691b2", "#d81b60"), // Cherry blossom
    ("#cd74e6", "#8e24aa"), // Grape
    ("#a47ae2", "#9e69af"), // Amethyst
];

/// The colour Google Calendar draws for what its API says (`backgroundColor`).
pub fn google(said: &str) -> Option<String> {
    let said = hex(said)?;
    let drawn = GOOGLE.iter().find(|(old, _)| *old == said);
    Some(drawn.map_or(said, |(_, new)| (*new).to_string()))
}

/// The names Outlook takes, each with a colour near it for when Outlook names no shade of its own. The
/// page offers the same ones (`OUTLOOK_COLOURS` in `src/lib/calendarEdit/manage.ts`).
pub const OUTLOOK: [(&str, &str); 9] = [
    ("lightBlue", "#a6d1f5"),
    ("lightTeal", "#4adacc"),
    ("lightGreen", "#87d28e"),
    ("lightYellow", "#f0e16d"),
    ("lightOrange", "#fcab73"),
    ("lightRed", "#f88c9b"),
    ("lightPink", "#f08cc0"),
    ("lightBrown", "#cba287"),
    ("lightGray", "#b0b0b0"),
];

/// An Outlook calendar's colour from its `hexColor` and the name in `color`. `None` for "auto" with no
/// shade named.
pub fn outlook(name: Option<&str>, shade: Option<&str>) -> Option<String> {
    shade.and_then(hex).or_else(|| {
        let known = OUTLOOK.iter().find(|(n, _)| Some(*n) == name)?;
        Some(known.1.to_string())
    })
}

/// iCloud's `#RRGGBBAA` without the opacity.
pub fn icloud(said: &str) -> Option<String> {
    let said = said.trim();
    match said.len() {
        9 if said.is_ascii() => {
            let (colour, opacity) = said.split_at(7);
            let whole = opacity.bytes().all(|b| b.is_ascii_hexdigit());
            hex(colour).filter(|_| whole)
        }
        _ => hex(said),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_colour_is_six_digits_and_nothing_else() {
        assert_eq!(hex(" #0B8043 ").as_deref(), Some("#0b8043"));
        for odd in [
            "0b8043", "#0b804", "#0b80433", "red", "#0b80é", "url(x)", "",
        ] {
            assert_eq!(hex(odd), None, "{odd}");
        }
    }

    #[test]
    fn google_s_old_shades_are_shown_as_google_calendar_draws_them() {
        assert_eq!(google("#9FE1E7").as_deref(), Some("#039be5"));
        assert_eq!(google("#ac725e").as_deref(), Some("#795548"));
        // Mixed by the person, or already one of the new ones.
        for own in ["#123456", "#039be5"] {
            assert_eq!(google(own).as_deref(), Some(own));
        }
        assert_eq!(google("teal"), None);
        // No new shade is another colour's old one: reading twice changes nothing.
        for (old, new) in GOOGLE {
            assert_eq!(hex(old).as_deref(), Some(old));
            assert_eq!(google(new).as_deref(), Some(new));
        }
    }

    #[test]
    fn outlook_s_own_shade_goes_before_its_name() {
        let both = outlook(Some("lightGreen"), Some("#5FBE7D"));
        assert_eq!(both.as_deref(), Some("#5fbe7d"));
        let named = outlook(Some("lightGreen"), Some(""));
        assert_eq!(named.as_deref(), Some("#87d28e"));
        assert_eq!(outlook(Some("auto"), None), None);
        assert_eq!(outlook(Some("maxColor"), None), None);
        assert!(OUTLOOK.iter().all(|(_, c)| hex(c).as_deref() == Some(c)));
    }

    #[test]
    fn icloud_s_opacity_is_left_off() {
        assert_eq!(icloud("#FF2968FF").as_deref(), Some("#ff2968"));
        assert_eq!(icloud("#FF2968").as_deref(), Some("#ff2968"));
        for odd in ["#FF2968F", "#FF2968GG", "blue", "#aaaaaé"] {
            assert_eq!(icloud(odd), None, "{odd}");
        }
    }
}
