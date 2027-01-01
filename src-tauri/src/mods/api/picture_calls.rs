// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A picture a mod drew, kept as a file (API 1.15): `ui.savePicture`.
//!
//! A mod's frame can write no file and start no download. PM opens the system's own window for saving, the person
//! says where the picture goes or closes it, and the mod learns only whether it was saved. It names the picture, as
//! one line that the person sees in that window, and never a folder.
//!
//! **What is saved is a PNG and nothing else.** [`picture`] reads the file's parts from end to end, so nothing
//! stands before the picture or behind it, and the file always ends in `.png`. PM's page hands what this call
//! checked to `mod_save_picture`, which checks it again, since a command takes what it is given.

use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};

use super::handlers::parse_object;
use super::{ModError, PageAction, Reply};

pub(super) const NAME_MAX_CHARS: usize = 100;
/// The most a side may have, in points.
const SIDE_MAX: u32 = 4096;
const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveArgs {
    name: String,
    png: String,
}

/// `ui.savePicture({name, png})`: PM's page asks the person where the picture goes.
pub(super) fn save(args: &Value) -> Result<Reply, ModError> {
    let SaveArgs { name, png } = parse_object(args)?;
    let name = file_name(&name).ok_or_else(|| {
        ModError::bad_args(format!(
            "A picture's name is one line of at most {NAME_MAX_CHARS} characters."
        ))
    })?;
    picture(&png)
        .ok_or_else(|| ModError::bad_args("A picture is a whole PNG file, written as base64."))?;
    Ok(Reply::Page {
        action: PageAction::UiSavePicture,
        args: json!({ "name": name, "png": png }),
    })
}

/// The name of the file: the mod's one line, made plain, with `.png` behind it.
pub fn file_name(name: &str) -> Option<String> {
    named(name, ".png")
}

/// A mod's one line as a file's plain name, which always has this ending.
pub(super) fn named(name: &str, ending: &str) -> Option<String> {
    let name = name.trim();
    let name = name.strip_suffix(ending).unwrap_or(name);
    if name.is_empty()
        || name.chars().nth(NAME_MAX_CHARS).is_some()
        || name.chars().any(char::is_control)
    {
        return None;
    }
    Some(crate::pathguard::plain_file_name(&format!(
        "{name}{ending}"
    )))
}

/// The bytes of a PNG file that is one from its first part to its last.
pub fn picture(base64: &str) -> Option<Vec<u8>> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64)
        .ok()?;
    let mut rest = bytes.strip_prefix(SIGNATURE)?;
    let mut first = true;
    loop {
        let (length, after) = rest.split_first_chunk::<4>()?;
        let (kind, after) = after.split_first_chunk::<4>()?;
        let length = usize::try_from(u32::from_be_bytes(*length)).ok()?;
        let data = after.get(..length)?;
        // Four more bytes are the part's checksum.
        rest = after.get(length.checked_add(4)?..)?;
        if first {
            let side = |at: usize| -> Option<u32> {
                Some(u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?))
            };
            let fits = |side: u32| (1..=SIDE_MAX).contains(&side);
            if kind != b"IHDR" || length != 13 || !fits(side(0)?) || !fits(side(4)?) {
                return None;
            }
            first = false;
        }
        if kind == b"IEND" {
            return rest.is_empty().then_some(bytes);
        }
    }
}
