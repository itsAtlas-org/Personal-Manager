// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Opening a link in the person's browser, with the names the `open` crate has for it.

use std::ffi::OsStr;
use std::io::{Error, Result};

pub fn that(link: impl AsRef<OsStr>) -> Result<()> {
    let link = link.as_ref().to_string_lossy();
    super::ask::anywhere("open", serde_json::json!({ "url": link }))
        .map(drop)
        // The kind only: the message could repeat the link.
        .map_err(|_| Error::other("Android couldn't open it"))
}

pub fn that_detached(link: impl AsRef<OsStr>) -> Result<()> {
    that(link)
}
