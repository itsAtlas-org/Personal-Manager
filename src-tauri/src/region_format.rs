// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How this computer is set to write numbers, money and times ("Region format" in Settings). The page asks,
//! because a webview only knows the language of the desktop: a Windows in American English with British
//! formats, or a Linux with its own `LC_TIME`, says "en-US" there.

/// The computer's own choice of formats as a language tag ("en-GB"), or `None` when it doesn't say.
#[tauri::command]
pub async fn os_region_format() -> Option<String> {
    tag_of(&read()?)
}

/// Whether the person writes the month before the day in a date of numbers: they chose the American format, or
/// this computer has it and they chose none. For reading somebody's dates; PM writes its own day first.
pub(crate) fn month_first(chosen: Option<&str>) -> bool {
    match chosen {
        Some("american") => true,
        None | Some("computer") => read()
            .and_then(|name| tag_of(&name))
            .is_some_and(|tag| tag.ends_with("-US")),
        Some(_) => false,
    }
}

/// The C library's rule for times: the first of these that is set decides.
#[cfg(not(any(windows, target_os = "macos")))]
fn read() -> Option<String> {
    first_set(["LC_ALL", "LC_TIME", "LANG"].map(|name| std::env::var(name).ok()))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn first_set(values: [Option<String>; 3]) -> Option<String> {
    values.into_iter().flatten().find(|v| !v.trim().is_empty())
}

/// "Regional format" in Windows' settings, which is apart from the display language.
#[cfg(windows)]
fn read() -> Option<String> {
    use windows::Win32::Globalization::{GetUserDefaultLocaleName, MAX_LOCALE_NAME};
    let mut name = [0u16; MAX_LOCALE_NAME as usize];
    // SAFETY: the buffer is a local that outlives the call, passed with its own length.
    let written = unsafe { GetUserDefaultLocaleName(&mut name) };
    // What it wrote, less the NUL at its end. Nothing written is a failure.
    let len = usize::try_from(written).ok()?.checked_sub(1)?;
    name.get(..len).map(String::from_utf16_lossy)
}

/// "Region" in the Mac's settings, with the language beside it ("en_GB", "en_US@rg=gbzzzz").
#[cfg(target_os = "macos")]
fn read() -> Option<String> {
    use objc2_core_foundation::CFLocale;
    Some(CFLocale::current()?.identifier()?.to_string())
}

/// A system's name for a locale as a language tag. `None` for the ones that name no place's way of writing:
/// "C" and "POSIX", and English with no country.
fn tag_of(name: &str) -> Option<String> {
    let (name, extra) = name.trim().split_once('@').unwrap_or((name.trim(), ""));
    let name = name.split('.').next().unwrap_or_default();
    let mut parts = name.split(['_', '-']);
    let language = parts.next()?.to_ascii_lowercase();
    if !(2..=3).contains(&language.len()) || !language.bytes().all(|b| b.is_ascii_alphabetic()) {
        return None;
    }
    let mut rest: Vec<String> = parts.map(str::to_string).collect();
    if rest
        .iter()
        .any(|p| !(2..=8).contains(&p.len()) || !p.bytes().all(|b| b.is_ascii_alphanumeric()))
    {
        return None;
    }
    // A Mac whose region isn't its language's own names it after the "@": the first two letters.
    let region = extra
        .split(';')
        .find_map(|e| e.strip_prefix("rg="))
        .and_then(|r| r.get(..2))
        .filter(|r| r.bytes().all(|b| b.is_ascii_alphabetic()));
    if let Some(region) = region {
        rest.retain(|p| p.len() == 4);
        rest.push(region.to_ascii_uppercase());
    }
    if language == "en" && rest.is_empty() {
        return None;
    }
    rest.insert(0, language);
    Some(rest.join("-"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_systems_name_for_a_locale_becomes_a_language_tag() {
        for (name, tag) in [
            ("en_GB.UTF-8", "en-GB"),
            ("en-GB", "en-GB"),
            ("en_US", "en-US"),
            ("de_DE@euro", "de-DE"),
            ("de", "de"),
            ("zh_Hant_TW", "zh-Hant-TW"),
            // A Mac in American English with Britain as its region.
            ("en_US@rg=gbzzzz", "en-GB"),
            ("en_US@calendar=gregorian;rg=gbzzzz", "en-GB"),
        ] {
            assert_eq!(tag_of(name).as_deref(), Some(tag), "{name}");
        }
    }

    #[test]
    fn the_persons_own_choice_says_which_number_is_the_month() {
        assert!(month_first(Some("american")));
        assert!(!month_first(Some("british")));
        assert!(!month_first(Some("german")));
    }

    #[test]
    fn a_computer_that_names_no_place_says_nothing() {
        for name in [
            "", " ", "C", "C.UTF-8", "POSIX", "en", "en.UTF-8", "../x", "en_G B",
        ] {
            assert_eq!(tag_of(name), None, "{name}");
        }
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    #[test]
    fn the_first_variable_that_is_set_decides() {
        let some = |s: &str| Some(s.to_string());
        assert_eq!(
            first_set([None, some("en_GB.UTF-8"), some("en_US.UTF-8")]).as_deref(),
            Some("en_GB.UTF-8")
        );
        assert_eq!(first_set([some(""), None, some("C")]).as_deref(), Some("C"));
        assert_eq!(first_set([None, None, None]), None);
    }
}
