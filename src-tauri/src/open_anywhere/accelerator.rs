// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The key PM records itself, on Windows and macOS: which ones it takes, and how it writes them.
//!
//! Written `Super+Shift+KeyP`: modifiers, then one key by its W3C code name, which is what the page's
//! keyboard events and the `global-hotkey` crate both use. A registered key is taken from every other app,
//! so a letter alone, or with Shift, is refused: nobody could type it any more.

/// In the order they are written.
const MODIFIERS: [&str; 4] = ["Ctrl", "Alt", "Shift", "Super"];

const NAMED_KEYS: [&str; 26] = [
    "Space",
    "Enter",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "Insert",
    "Delete",
    "Backquote",
    "Minus",
    "Equal",
    "BracketLeft",
    "BracketRight",
    "Backslash",
    "Semicolon",
    "Quote",
    "Comma",
    "Period",
    "Slash",
    "NumpadAdd",
    "NumpadSubtract",
    "NumpadMultiply",
];

fn is_key(key: &str) -> bool {
    let one = |prefix: &str, ok: fn(&u8) -> bool| {
        key.strip_prefix(prefix)
            .is_some_and(|rest| rest.len() == 1 && rest.as_bytes().iter().all(ok))
    };
    one("Key", u8::is_ascii_uppercase)
        || one("Digit", u8::is_ascii_digit)
        || one("Numpad", u8::is_ascii_digit)
        || function_key(key).is_some()
        || NAMED_KEYS.contains(&key)
}

fn function_key(key: &str) -> Option<u8> {
    let digits = key.strip_prefix('F')?;
    let n: u8 = digits.parse().ok()?;
    ((1..=24).contains(&n) && !digits.starts_with('0') && !digits.starts_with('+')).then_some(n)
}

/// `accelerator` as PM writes it, or why it can't be used, in words for the person.
pub fn check(accelerator: &str) -> Result<String, String> {
    let unknown = || "PM can't use that shortcut. Try another one.".to_string();
    let mut parts: Vec<&str> = accelerator.split('+').collect();
    let key = parts.pop().filter(|key| is_key(key)).ok_or_else(unknown)?;
    if parts.iter().any(|m| !MODIFIERS.contains(m)) {
        return Err(unknown());
    }
    let held: Vec<&str> = MODIFIERS
        .into_iter()
        .filter(|m| parts.contains(m))
        .collect();
    match function_key(key) {
        // Windows keeps it for debuggers.
        Some(12) => return Err("F12 is kept for the system. Try another key.".into()),
        Some(_) => {}
        None if held.iter().all(|m| *m == "Shift") => {
            return Err(
                "Hold Ctrl, Alt or the Windows key (Command or Option on a Mac) as well, or you \
                 couldn't type that key any more."
                    .into(),
            )
        }
        None => {}
    }
    Ok(held.into_iter().chain([key]).collect::<Vec<_>>().join("+"))
}

/// A checked key in words.
pub fn label(accelerator: &str, mac: bool) -> String {
    let word = |part: &str| -> String {
        match (part, mac) {
            ("Super", true) => "Command".into(),
            ("Super", false) => "Windows".into(),
            ("Alt", true) => "Option".into(),
            ("Ctrl", true) => "Control".into(),
            (part, _) => ["Key", "Digit", "Arrow"]
                .iter()
                .find_map(|prefix| part.strip_prefix(prefix))
                .unwrap_or(part)
                .to_string(),
        }
    };
    if accelerator == COPILOT_KEY && !mac {
        return "Copilot key".into();
    }
    accelerator
        .split('+')
        .map(word)
        .collect::<Vec<_>>()
        .join(" + ")
}

/// What a Copilot key sends.
const COPILOT_KEY: &str = "Shift+Super+F23";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_written_one_way() {
        for (given, kept) in [
            ("Super+Shift+F23", COPILOT_KEY),
            ("Shift+Super+F23", COPILOT_KEY),
            ("Alt+Ctrl+KeyP", "Ctrl+Alt+KeyP"),
            ("Ctrl+Ctrl+Space", "Ctrl+Space"),
            ("F9", "F9"),
            ("Shift+F9", "Shift+F9"),
            ("Alt+Digit1", "Alt+Digit1"),
            ("Super+Numpad0", "Super+Numpad0"),
        ] {
            assert_eq!(check(given).as_deref(), Ok(kept), "{given}");
        }
    }

    #[test]
    fn a_key_that_would_be_missed_or_isnt_one_is_refused() {
        for given in [
            "",
            "+",
            "KeyP",
            "Shift+KeyP",
            "Shift+Space",
            "Enter",
            "Digit1",
            "F12",
            "Ctrl+F12",
            "F25",
            "F0",
            "F+5",
            "F01",
            "Ctrl",
            "Ctrl+Shift",
            "Ctrl+Keyp",
            "Ctrl+KeyPP",
            "Ctrl+P",
            "ctrl+KeyP",
            "Hyper+KeyP",
            "KeyP+Ctrl",
            "Ctrl+Key1",
            "Ctrl+Escape",
            "Ctrl+ControlLeft",
            "Ctrl+KeyÉ",
        ] {
            assert!(check(given).is_err(), "{given}");
        }
    }

    #[test]
    fn a_key_reads_as_the_keyboard_has_it() {
        assert_eq!(label("Ctrl+Alt+KeyP", false), "Ctrl + Alt + P");
        assert_eq!(label("Alt+Super+ArrowUp", true), "Option + Command + Up");
        assert_eq!(label(COPILOT_KEY, false), "Copilot key");
        assert_eq!(label("Super+Digit1", false), "Windows + 1");
    }
}
