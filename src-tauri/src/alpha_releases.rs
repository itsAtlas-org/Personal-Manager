// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Alpha releases, for the people who ask for them (#1737).
//!
//! From 4.0.0-beta on everybody is offered the betas: they are ordinary releases on GitHub, and the feed
//! in `tauri.conf.json` is GitHub's `releases/latest`. An alpha is marked there as a pre-release
//! (`scripts/release-channel.mjs`), so `latest` passes over it, and so does every PM whose owner didn't
//! switch on "Tell me about alpha releases". With the switch on, PM asks GitHub for the list of releases and
//! is offered the newest of them all, a beta as well as an alpha.
//!
//! An older version is never offered: Tauri's updater only takes a feed whose version is above the one
//! that runs, and a store that a newer PM has opened can't be opened by an older one (INVARIANTS.md I-28).
//! So somebody who switches it off keeps the alpha they have until a beta is newer.

use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::{Manager, ResourceId, Runtime, Url, Webview};
use tauri_plugin_updater::UpdaterExt;

use crate::error::{Error, Result};

/// The feed of every release, and the one everybody else asks (`tauri.conf.json`).
const FEED: &str = "latest.json";
const DOWNLOADS: &str = "https://github.com/itsAtlas-org/Personal-Manager/releases/download";
const EVERYBODYS: &str =
    "https://github.com/itsAtlas-org/Personal-Manager/releases/latest/download/latest.json";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
}

/// The newest release in GitHub's list, by its version and not by its day. One without a feed is still
/// being put up, or was put up by hand, and PM couldn't update to it.
fn newest(list: &[u8]) -> Option<Version> {
    let list: Vec<Release> = serde_json::from_slice(list).ok()?;
    list.into_iter()
        .filter(|r| !r.draft && r.assets.iter().any(|a| a.name == FEED))
        .filter_map(|r| Version::parse(r.tag_name.strip_prefix('v')?).ok())
        // A tag never has build numbers (release.yml), and `+` would mean something else in an address.
        .filter(|v| v.build.is_empty())
        .max()
}

/// Which feeds to ask, in this order: the newest release's own, then everybody's, which is all there is
/// when GitHub's list can't be had.
fn feeds(newest: Option<Version>) -> Vec<String> {
    newest
        .map(|v| format!("{DOWNLOADS}/v{v}/{FEED}"))
        .into_iter()
        .chain([EVERYBODYS.to_owned()])
        .collect()
}

/// An update as `@tauri-apps/plugin-updater`'s `Update` takes it, which downloads and installs it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offered {
    rid: ResourceId,
    current_version: String,
    version: String,
    body: Option<String>,
    raw_json: serde_json::Value,
}

/// The newest release above the running version, alphas included. `None` if this is the newest, or nobody
/// could be asked.
pub async fn check<R: Runtime>(webview: Webview<R>) -> Result<Option<Offered>> {
    let failed = |e: tauri_plugin_updater::Error| Error::Other(format!("update check failed: {e}"));
    let list = crate::pm_public::releases().await;
    let feeds = feeds(list.as_deref().and_then(newest))
        .iter()
        .map(|feed| Url::parse(feed))
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|e| Error::Other(format!("update feed: {e}")))?;
    let updater = webview
        .updater_builder()
        .endpoints(feeds)
        .and_then(|b| b.build())
        .map_err(failed)?;
    // No connection is no failure: PM looks again at its next start, as the plugin's own check does.
    let Ok(Some(update)) = updater.check().await else {
        return Ok(None);
    };
    Ok(Some(Offered {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        body: update.body.clone(),
        raw_json: update.raw_json.clone(),
        rid: webview.resources_table().add(update),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(releases: &[(&str, bool, bool)]) -> Vec<u8> {
        let all: Vec<_> = releases
            .iter()
            .map(|(tag, draft, feed)| {
                let mut assets = vec![serde_json::json!({ "name": "PM_x64-setup.exe" })];
                if *feed {
                    assets.push(serde_json::json!({ "name": "latest.json" }));
                }
                serde_json::json!({
                    "tag_name": tag, "draft": draft, "prerelease": tag.contains("alpha"), "assets": assets,
                })
            })
            .collect();
        serde_json::to_vec(&all).unwrap()
    }

    fn found(releases: &[(&str, bool, bool)]) -> Option<String> {
        newest(&list(releases)).map(|v| v.to_string())
    }

    #[test]
    fn the_newest_of_alphas_and_betas_is_offered() {
        let ready = |tag| (tag, false, true);
        assert_eq!(
            found(&[
                ready("v4.1.0-alpha"),
                ready("v4.0.2-beta"),
                ready("v4.0.0-beta")
            ])
            .as_deref(),
            Some("4.1.0-alpha")
        );
        // The beta of the same number comes after its alpha, whichever was put up last.
        assert_eq!(
            found(&[ready("v4.1.0-alpha"), ready("v4.1.0-beta")]).as_deref(),
            Some("4.1.0-beta")
        );
        assert_eq!(
            found(&[ready("v4.9.0-alpha"), ready("v4.10.0-alpha")]).as_deref(),
            Some("4.10.0-alpha")
        );
    }

    #[test]
    fn a_release_pm_cant_update_to_is_passed_over() {
        assert_eq!(
            found(&[
                ("v4.3.0-alpha", true, true),
                ("v4.2.0-alpha", false, false),
                ("nightly", false, true),
                ("v4.2.0-alpha+7", false, true),
                ("4.2.0-alpha", false, true),
                ("v4.1.0-alpha", false, true),
            ])
            .as_deref(),
            Some("4.1.0-alpha")
        );
        assert_eq!(found(&[]), None);
        assert_eq!(newest(b"{\"message\": \"rate limit\"}"), None);
    }

    #[test]
    fn everybodys_feed_is_asked_last_and_alone_without_a_list() {
        assert_eq!(
            feeds(Version::parse("4.1.0-alpha").ok()),
            [
                "https://github.com/itsAtlas-org/Personal-Manager/releases/download/v4.1.0-alpha/latest.json",
                EVERYBODYS,
            ]
        );
        assert_eq!(feeds(None), [EVERYBODYS]);
    }

    #[test]
    fn everybodys_feed_is_the_one_in_the_settings_of_the_build() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            conf["plugins"]["updater"]["endpoints"],
            serde_json::json!([EVERYBODYS])
        );
    }
}
