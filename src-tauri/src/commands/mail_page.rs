// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How a mail looks: thin commands over [`crate::mail::shown`]. As with every mail command, only PM's
//! main window and the vault's owner. The window names a mail and the number of a picture in it, never
//! an address.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::error::{Error, Result};
use crate::mail::page::Node;
use crate::mail::shown::{self, Shown};
use crate::mail::store::{self, AtServer};
use crate::mods::netfetch::SystemHops;
use crate::web_picture;
use crate::AppState;

use super::mail::require_own_mail;

/// Whether the mail's web pictures may be fetched.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WebPictures {
    /// When the person presses it.
    Ask,
    /// The person said so once for this sender.
    Always,
    /// It is in Spam.
    Never,
}

#[derive(Debug, Serialize)]
pub struct MailPage {
    pub nodes: Vec<Node>,
    pub sheet: String,
    /// The pictures that came with the mail, by number.
    pub pictures: BTreeMap<usize, String>,
    /// The numbers of those on the web.
    pub on_the_web: Vec<usize>,
    pub web_pictures: WebPictures,
}

/// Where a mail is, whom it is from, and what may be fetched for it.
fn about(app: &AppHandle, id: i64) -> Result<(Option<AtServer>, WebPictures, String)> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let (mail, at) = store::mail(&conn, id)?
        .ok_or_else(|| Error::Other("This mail isn't in PM any more.".into()))?;
    let from = mail.row.from.address;
    let may = if store::in_spam(&conn, id)? {
        WebPictures::Never
    } else if shown::always_from(&conn, &from)? {
        WebPictures::Always
    } else {
        WebPictures::Ask
    };
    Ok((at, may, from))
}

async fn look(app: &AppHandle, at: Option<&AtServer>) -> Result<Option<Arc<Shown>>> {
    match at {
        Some(at) => Ok(shown::shown(app, at).await?),
        None => Ok(None),
    }
}

/// A mail as its sender made it, as far as PM shows such a thing. `None` for one that is only words.
#[tauri::command]
pub async fn mail_page(window: tauri::Window, app: AppHandle, id: i64) -> Result<Option<MailPage>> {
    require_own_mail(&window, &app)?;
    let (at, web_pictures, _) = about(&app, id)?;
    let Some(shown) = look(&app, at.as_ref()).await? else {
        return Ok(None);
    };
    let numbers = 0..shown.page.pictures.len();
    Ok(Some(MailPage {
        nodes: shown.page.nodes.clone(),
        sheet: shown.page.sheet.clone(),
        pictures: numbers
            .clone()
            .filter_map(|n| Some((n, shown.picture(n)?)))
            .collect(),
        on_the_web: numbers.filter(|n| shown.on_the_web(*n).is_some()).collect(),
        web_pictures,
    }))
}

/// One of a mail's web pictures, fetched because the person asked to see them. `None` when it can't be
/// had.
#[tauri::command]
pub async fn mail_web_picture(
    window: tauri::Window,
    app: AppHandle,
    id: i64,
    number: usize,
) -> Result<Option<String>> {
    require_own_mail(&window, &app)?;
    let (at, may, _) = about(&app, id)?;
    if may == WebPictures::Never {
        return Err(Error::Other(
            "PM fetches no pictures for a mail in Spam.".into(),
        ));
    }
    let shown = look(&app, at.as_ref()).await?;
    match shown.as_ref().and_then(|s| s.on_the_web(number)) {
        Some(address) => Ok(web_picture::fetch(&SystemHops::new(), address).await),
        None => Ok(None),
    }
}

/// Always show the web pictures of whoever sent this mail, or ask again from now on.
#[tauri::command(async)]
pub fn show_pictures_from(
    window: tauri::Window,
    app: AppHandle,
    id: i64,
    always: bool,
) -> Result<()> {
    require_own_mail(&window, &app)?;
    let (_, _, from) = about(&app, id)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    shown::put_always_from(&conn, &from, always)
}

#[cfg(test)]
mod tests {
    /// As in `mail.rs`: the one guard first. And a fetch only after what may be fetched was asked.
    #[test]
    fn every_command_is_the_main_windows_and_the_owners() {
        let source = include_str!("mail_page.rs");
        let shipped = source.split("#[cfg(test)]\nmod tests {").next().unwrap();
        let mut found = 0;
        for chunk in shipped.split("#[tauri::command").skip(1) {
            let body = chunk.split_once("{\n").expect("a body").1;
            let guard = "require_own_mail(&window, &app)?;";
            assert!(body.trim_start().starts_with(guard), "{chunk}");
            found += 1;
        }
        assert_eq!(found, 3);
        let (before, after) = shipped.split_once("web_picture::fetch(").unwrap();
        assert!(!after.contains("web_picture::fetch("));
        assert!(before.contains("if may == WebPictures::Never {"));
        // The window never names an address.
        assert!(!shipped.contains("address: String") && !shipped.contains("url: String"));
    }
}
