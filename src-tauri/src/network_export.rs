// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who somebody is connected with on LinkedIn or Instagram, out of the file each gives them, read on this
//! computer. One reader for each, and both answer with the same [`Profile`]s.
//!
//! - LinkedIn: `Connections.csv`, in its zip or by itself. A few lines of notes can come first. Columns go by
//!   their names, because newer files are said to have fewer.
//! - Instagram: the lists of followers and of accounts followed, as JSON or as the web pages it gives unless
//!   asked for JSON. They hold usernames and no names.
//!
//! Nothing here is written anywhere: `crate::held_export` keeps one export in memory until the person has chosen.
//! It is full of other people's names, so no type here has a `Debug` that shows them, and no name or path is
//! ever put in an error or a log.

use std::collections::{BTreeMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{Error, Result};
use crate::health::files::csv::{self, cell, Names};
use crate::people::social;

/// The longest one of the export's own files may be. Nothing else in a zip is opened.
const FILE_MOST: u64 = 64 * 1024 * 1024;
/// More than either lets somebody have: LinkedIn stops at 30,000, and nobody reads through more followers.
const MOST: usize = 50_000;

const BROKEN: &str = "That zip file is damaged or wasn't downloaded completely. Download it again.";
const TOO_LARGE: &str = "One of the files in that export is too large for PM to read.";
const NO_CONNECTIONS: &str =
    "There is no list of connections in that file. On LinkedIn, ask for your data again and choose Connections.";
const NO_FOLLOWERS: &str =
    "There is no list of followers in that file. On Instagram, export your information again and choose \
     Followers and following.";

fn refuse(words: &str) -> Error {
    Error::Other(words.into())
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Network {
    Linkedin,
    Instagram,
}

/// How an Instagram account and the person stand to each other.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Follows {
    EachOther,
    You,
    ByYou,
}

/// One connection, or one account.
#[derive(Clone, Default)]
pub struct Profile {
    /// What the network calls them, in lower case: the part of their link that is theirs alone.
    pub username: String,
    /// What a contact's row holds: the link to the profile.
    pub link: String,
    /// LinkedIn only: Instagram's file has no names.
    pub given: String,
    pub family: String,
    pub email: String,
    pub company: String,
    pub title: String,
    /// Instagram only.
    pub follows: Option<Follows>,
}

impl Profile {
    /// Their name, or the username where there is none.
    pub fn name(&self) -> String {
        let name = format!("{} {}", self.given, self.family);
        match name.trim() {
            "" => self.username.clone(),
            name => name.to_string(),
        }
    }
}

/// What a chosen export holds.
pub struct Export {
    pub network: Network,
    pub profiles: Vec<Profile>,
    /// Lines without a name or a link, as LinkedIn leaves for somebody who closed their account.
    pub unread: usize,
    /// The person's own jobs and schools are in the file too. They are nobody else's, so they stay out.
    pub own: bool,
}

// --- the files ------------------------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq)]
enum Part {
    Connections,
    Own,
    Followers,
    Following,
}

/// Which of the export's files a name in a zip, or a file by itself, is. A browser can have put ` (1)` after it,
/// and Instagram cuts a long list into `followers_1`, `followers_2` and so on.
fn part_of(network: Network, name: &str) -> Option<Part> {
    let last = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let last = last.to_ascii_lowercase();
    let (stem, ending) = last.rsplit_once('.')?;
    let stem = stem.split(" (").next().unwrap_or(stem).trim();
    let numbered = |wanted: &str| {
        stem.strip_prefix(wanted).is_some_and(|rest| {
            rest.is_empty()
                || rest
                    .strip_prefix('_')
                    .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        })
    };
    match (network, ending) {
        (Network::Linkedin, "csv") => match stem {
            "connections" => Some(Part::Connections),
            "positions" | "education" => Some(Part::Own),
            _ => None,
        },
        (Network::Instagram, "json" | "html") => {
            if numbered("followers") {
                Some(Part::Followers)
            } else if numbered("following") {
                Some(Part::Following)
            } else {
                None
            }
        }
        _ => None,
    }
}

fn text_of(from: impl Read) -> Result<String> {
    let mut bytes = Vec::new();
    from.take(FILE_MOST + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| refuse(BROKEN))?;
    if bytes.len() as u64 > FILE_MOST {
        return Err(refuse(TOO_LARGE));
    }
    Ok(String::from_utf8_lossy(&bytes)
        .trim_start_matches('\u{feff}')
        .to_string())
}

/// Read the files the person chose: the zips of one export, or its files by themselves.
pub fn read(network: Network, paths: &[PathBuf]) -> Result<Export> {
    let mut files: Vec<(Part, String)> = Vec::new();
    for path in paths {
        read_one(network, path, &mut files)?;
    }
    from_files(network, &files)
}

fn read_one(network: Network, path: &Path, files: &mut Vec<(Part, String)>) -> Result<()> {
    let file = std::fs::File::open(path).map_err(|_| refuse("PM couldn't open that file."))?;
    let zipped = path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("zip"));
    if !zipped {
        let name = path.file_name().and_then(|n| n.to_str());
        if let Some(part) = name.and_then(|n| part_of(network, n)) {
            files.push((part, text_of(file)?));
        }
        return Ok(());
    }
    let mut zip =
        zip::ZipArchive::new(std::io::BufReader::new(file)).map_err(|_| refuse(BROKEN))?;
    let wanted: Vec<(usize, Part)> = (0..zip.len())
        .filter_map(|n| Some((n, part_of(network, &zip.name_for_index(n)?.ok()?)?)))
        .collect();
    for (n, part) in wanted {
        let text = match part {
            Part::Own => String::new(),
            _ => text_of(zip.by_index(n).map_err(|_| refuse(BROKEN))?)?,
        };
        files.push((part, text));
    }
    Ok(())
}

fn from_files(network: Network, files: &[(Part, String)]) -> Result<Export> {
    let mut export = Export {
        network,
        profiles: Vec::new(),
        unread: 0,
        own: files.iter().any(|(part, _)| *part == Part::Own),
    };
    match network {
        Network::Linkedin => {
            let mut found = false;
            for (_, text) in files.iter().filter(|(p, _)| *p == Part::Connections) {
                found |= connections(text, &mut export);
            }
            if !found {
                return Err(refuse(NO_CONNECTIONS));
            }
            export
                .profiles
                .sort_by_cached_key(|p| (p.name().to_lowercase(), p.username.clone()));
        }
        Network::Instagram => {
            let mut stands: BTreeMap<String, (bool, bool)> = BTreeMap::new();
            for (part, text) in files {
                for username in usernames(text)? {
                    let (you, by_you) = stands.entry(username).or_default();
                    match part {
                        Part::Followers => *you = true,
                        Part::Following => *by_you = true,
                        Part::Connections | Part::Own => {}
                    }
                }
            }
            if files.is_empty() {
                return Err(refuse(NO_FOLLOWERS));
            }
            export.profiles = stands.into_iter().filter_map(account).collect();
            // Who follows back is most likely somebody they know.
            export
                .profiles
                .sort_by(|a, b| (a.follows, &a.username).cmp(&(b.follows, &b.username)));
        }
    }
    export.profiles.truncate(MOST);
    Ok(export)
}

// --- LinkedIn -------------------------------------------------------------------------------------------

/// Whether there is a list of connections in it, which may be an empty one.
fn connections(text: &str, export: &mut Export) -> bool {
    let lines = csv::lines(text);
    let Some(top) = lines.iter().position(|line| {
        let names = Names::of(line);
        names.has("first name") && names.has("last name")
    }) else {
        return false;
    };
    let names = Names::of(&lines[top]);
    let mut seen: HashSet<String> = export.profiles.iter().map(|p| p.username.clone()).collect();
    for line in &lines[top + 1..] {
        let said = |name: &str| cell(line, names.first(name)).unwrap_or("").to_string();
        let mut profile = Profile {
            given: said("first name"),
            family: said("last name"),
            email: said("email address"),
            company: said("company"),
            title: said("position"),
            ..Profile::default()
        };
        let at = social::profile_at("linkedin", &said("url"));
        let nameless = profile.given.is_empty() && profile.family.is_empty();
        let Some((username, link)) = at.filter(|_| !nameless) else {
            export.unread += 1;
            continue;
        };
        if !seen.insert(username.clone()) {
            continue;
        }
        if !profile.email.contains('@') {
            profile.email.clear();
        }
        (profile.username, profile.link) = (username, link);
        export.profiles.push(profile);
    }
    true
}

// --- Instagram ------------------------------------------------------------------------------------------

fn account((username, (you, by_you)): (String, (bool, bool))) -> Option<Profile> {
    let follows = match (you, by_you) {
        (true, true) => Follows::EachOther,
        (true, false) => Follows::You,
        _ => Follows::ByYou,
    };
    Some(Profile {
        link: social::link("instagram", &username)?,
        username,
        follows: Some(follows),
        ..Profile::default()
    })
}

/// The accounts one of the lists names, in lower case.
fn usernames(text: &str) -> Result<Vec<String>> {
    let start = text.trim_start();
    if !start.starts_with(['[', '{']) {
        return Ok(in_page(text));
    }
    // Not serde's own words: they can quote what is in the file.
    let all: Value = serde_json::from_str(start).map_err(|_| refuse(BROKEN))?;
    // The list itself, or an object with one list in it under a name of Instagram's own.
    let lists: Vec<&Vec<Value>> = match &all {
        Value::Array(list) => vec![list],
        Value::Object(map) => map.values().filter_map(Value::as_array).collect(),
        _ => Vec::new(),
    };
    Ok(lists.into_iter().flatten().filter_map(in_entry).collect())
}

/// An entry says its username as its `title`, as the `value` of its link, or only in the link.
fn in_entry(entry: &Value) -> Option<String> {
    let link = entry.get("string_list_data")?.as_array()?.first();
    let said = |value: Option<&Value>| {
        let name = value?.as_str()?.trim().trim_start_matches('@');
        social::link("instagram", name).map(|_| name.to_lowercase())
    };
    said(link.and_then(|l| l.get("value")))
        .or_else(|| said(entry.get("title")))
        .or_else(|| Some(social::profile_at("instagram", link?.get("href")?.as_str()?)?.0))
}

/// The accounts the links of a page go to.
fn in_page(text: &str) -> Vec<String> {
    text.split("href=\"")
        .skip(1)
        .filter_map(|rest| Some(social::profile_at("instagram", rest.split('"').next()?)?.0))
        .collect()
}

#[cfg(test)]
#[path = "network_export_tests.rs"]
mod tests;
