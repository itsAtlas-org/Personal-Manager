// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A file of a mod's own data, for the person to keep or to take elsewhere (API 1.17): `ui.saveFile`.
//!
//! As with a picture (`picture_calls`), PM opens the system's own window for saving, the person says where the file
//! goes or closes it, and the mod learns only whether it was saved.
//!
//! **What is saved is JSON and nothing else**, and the file always ends in `.json`. So it is data for a program to
//! read, and no program itself. PM's page hands what this call checked to `mod_save_file`, which checks it again.

use serde::de::IgnoredAny;
use serde::Deserialize;
use serde_json::{json, Value};

use super::handlers::parse_object;
use super::picture_calls::{named, NAME_MAX_CHARS};
use super::{ModError, PageAction, Reply};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveArgs {
    name: String,
    json: String,
}

/// `ui.saveFile({name, json})`: PM's page asks the person where the file goes.
pub(super) fn save(args: &Value) -> Result<Reply, ModError> {
    let SaveArgs { name, json } = parse_object(args)?;
    let name = file_name(&name).ok_or_else(|| {
        ModError::bad_args(format!(
            "A file's name is one line of at most {NAME_MAX_CHARS} characters."
        ))
    })?;
    let json = data(json)
        .ok_or_else(|| ModError::bad_args("A file is an object or a list, written as JSON."))?;
    Ok(Reply::Page {
        action: PageAction::UiSaveFile,
        args: json!({ "name": name, "json": json }),
    })
}

/// The name of the file: the mod's one line, made plain, with `.json` behind it.
pub fn file_name(name: &str) -> Option<String> {
    named(name, ".json")
}

/// The text, when it is one object or one list of JSON and nothing around it.
pub fn data(json: String) -> Option<String> {
    let whole = json.starts_with(['{', '[']) && serde_json::from_str::<IgnoredAny>(&json).is_ok();
    whole.then_some(json)
}
