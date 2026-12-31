// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Copilot key under KDE's Wayland desktop.
//!
//! The key sends Super, Shift and F23. Since 2.44 the keyboard tables every Linux desktop uses
//! (xkeyboard-config) turn the three into one key named `XF86Assistant`, and Qt has no such key before
//! 6.13. So KDE sees Meta and Shift go down and then something without a name: its settings keep
//! "Meta+Shift", which the unnamed key then stops from ever counting as pressed.
//!
//! What helps needs no administrator: a keyboard table of the account's own (`~/.config/xkb`), which says
//! that F23 stays F23 whatever is held with it. KDE then records "Meta+Shift+F23" like any other key. It
//! reads the table when the person logs in. PM writes it only when they ask, and takes it away again.
//!
//! **A table that can't be read leaves the whole desktop without a keyboard.** So the two files are fixed
//! texts, the one that names the other comes last and goes first, and files somebody else wrote stay as
//! they are.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use gtk::gdk::{Display, Keymap, ModifierType};
use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::error::{Error, Result};

/// In both files, so PM knows its own. A file without it is somebody else's.
const MARK: &str = "// Written by PM (Settings, Open PM from anywhere), for the Copilot key.";
const RULES: &str = "rules/evdev";
const SYMBOLS: &str = "symbols/pm_copilot";

/// F23 as X and Wayland number it, and the two names it can have.
const F23_CODE: u32 = 201;
const F23: u32 = 0xffd4;
const ASSISTANT: u32 = 0x1008_1247;

/// How long GTK's own thread may take to say what the key is.
const ANSWER: Duration = Duration::from_secs(2);

/// The switch in Settings.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Copilot {
    /// PM's table is there.
    pub on: bool,
    /// The desktop still goes by what was there when the person logged in.
    pub after_login: bool,
}

/// The switch, or `None` where nothing is wrong with the key, or nothing PM could do about it.
pub async fn status(app: &AppHandle) -> Option<Copilot> {
    let sent = sent(app).await?;
    let on = is_on(&folder(app).ok()?);
    switch(sent, on, TOUCHED.load(Ordering::Relaxed))
}

/// Turned on or off since PM started: said for as long as the desktop doesn't know.
static TOUCHED: AtomicBool = AtomicBool::new(false);

fn switch(sent: u32, on: bool, touched: bool) -> Option<Copilot> {
    let after_login = match (sent, on) {
        (ASSISTANT, on) => on,
        (F23, true) => false,
        // Just turned off. Otherwise the desktop has the key right by itself.
        (F23, false) if touched => true,
        _ => return None,
    };
    Some(Copilot { on, after_login })
}

/// What the desktop makes of the Copilot key.
async fn sent(app: &AppHandle) -> Option<u32> {
    let (tell, told) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tell.send(Display::default().and_then(|display| {
            let held = ModifierType::SHIFT_MASK | ModifierType::MOD4_MASK;
            Keymap::for_display(&display)?
                .translate_keyboard_state(F23_CODE, held, 0)
                .map(|(key, ..)| key)
        }));
    })
    .ok()?;
    tokio::time::timeout(ANSWER, told).await.ok()?.ok()?
}

fn folder(app: &AppHandle) -> Result<PathBuf> {
    let config = app.path().config_dir();
    let config = config.map_err(|e| Error::Other(format!("the settings folder: {e}")))?;
    Ok(config.join("xkb"))
}

pub fn set(app: &AppHandle, on: bool) -> Result<()> {
    let folder = folder(app)?;
    if on {
        turn_on(&folder)?;
    } else {
        turn_off(&folder)?;
    }
    TOUCHED.store(true, Ordering::Relaxed);
    Ok(())
}

fn rules() -> String {
    format!("{MARK}\n! include %S/evdev\n\n! model = symbols\n  * = +pm_copilot(f23)\n")
}

fn symbols() -> String {
    format!(
        "{MARK}\npartial function_keys\nxkb_symbols \"f23\" {{\n    replace key <FK23> {{ \
         type[Group1] = \"ONE_LEVEL\", symbols[Group1] = [ F23 ] }};\n}};\n"
    )
}

fn is_ours(file: &Path) -> bool {
    std::fs::read_to_string(file).is_ok_and(|text| text.starts_with(MARK))
}

fn is_on(folder: &Path) -> bool {
    [RULES, SYMBOLS]
        .iter()
        .all(|file| is_ours(&folder.join(file)))
}

fn turn_on(folder: &Path) -> Result<()> {
    // Not followed: a link that leads nowhere is somebody's as well.
    let taken = |file: &&str| {
        let file = folder.join(file);
        file.symlink_metadata().is_ok() && !is_ours(&file)
    };
    if [RULES, SYMBOLS].iter().any(taken) {
        return Err(Error::Other(
            "You already have keyboard rules of your own in .config/xkb, so PM left them alone."
                .into(),
        ));
    }
    for (file, text) in [(SYMBOLS, symbols()), (RULES, rules())] {
        let file = folder.join(file);
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent)?;
        }
        crate::vault::write_atomic(&file, text.as_bytes())?;
    }
    Ok(())
}

fn turn_off(folder: &Path) -> Result<()> {
    for file in [RULES, SYMBOLS] {
        let file = folder.join(file);
        if is_ours(&file) {
            std::fs::remove_file(&file)?;
        }
    }
    // Only what is empty goes.
    for dir in [folder.join("rules"), folder.join("symbols"), folder.into()] {
        let _ = std::fs::remove_dir(dir);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_switch_shows_where_the_key_has_no_name_and_where_pm_gave_it_one() {
        let shown = |on, after_login| Some(Copilot { on, after_login });
        assert_eq!(switch(ASSISTANT, false, false), shown(false, false));
        assert_eq!(switch(ASSISTANT, true, true), shown(true, true));
        assert_eq!(switch(ASSISTANT, false, true), shown(false, false));
        assert_eq!(switch(F23, true, false), shown(true, false));
        assert_eq!(switch(F23, false, true), shown(false, true));
        // A desktop that has it right by itself, and tables from before the new name.
        assert_eq!(switch(F23, false, false), None);
        assert_eq!(switch(0x1008_ffb1, false, false), None);
    }

    #[test]
    fn turning_it_on_and_off_leaves_nothing_behind() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("xkb");
        turn_on(&folder).unwrap();
        turn_on(&folder).unwrap();
        assert!(is_on(&folder));
        let written = std::fs::read_to_string(folder.join(RULES)).unwrap();
        assert!(written.contains("! include %S/evdev"));
        turn_off(&folder).unwrap();
        turn_off(&folder).unwrap();
        assert!(!folder.exists());
    }

    #[test]
    fn somebody_elses_files_stay_as_they_are() {
        for file in [RULES, SYMBOLS] {
            let dir = tempfile::tempdir().unwrap();
            let theirs = dir.path().join(file);
            std::fs::create_dir_all(theirs.parent().unwrap()).unwrap();
            std::fs::write(&theirs, "! include %S/evdev\n").unwrap();
            assert!(turn_on(dir.path()).is_err());
            assert!(!is_on(dir.path()));
            turn_off(dir.path()).unwrap();
            assert_eq!(
                std::fs::read_to_string(&theirs).unwrap(),
                "! include %S/evdev\n"
            );
            assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        }
    }

    /// The desktop has no keyboard at all with a table it can't read.
    #[test]
    fn the_table_is_the_one_that_was_tried() {
        assert_eq!(
            rules(),
            format!("{MARK}\n! include %S/evdev\n\n! model = symbols\n  * = +pm_copilot(f23)\n")
        );
        assert!(symbols().contains(
            "replace key <FK23> { type[Group1] = \"ONE_LEVEL\", symbols[Group1] = [ F23 ] };\n};\n"
        ));
    }
}
