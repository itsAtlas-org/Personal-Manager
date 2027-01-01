// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a site says of a link somebody wants to save. PM asks once, when the person presses a button, and asks
//! only what the site lets a program ask:
//!
//! - **YouTube** has an address for it (`oembed`, which gives a title and a channel without an account). Its
//!   terms allow no program to read its pages, so the description and the transcript are the person's to paste.
//! - **Instagram and the other closed sites** are asked nothing ([`Site::Closed`]).
//! - **Any other page** is opened once, as a browser would open it: no cookies, nothing of PM or the person.
//!
//! Every hop goes through the shared fetch core (`mods::netfetch`): https only, the public internet only.

use std::time::Duration;

use reqwest::Url;
use serde::{Deserialize, Serialize};

use super::link::{self, Link, Site};
use super::page;
use crate::mods::netfetch::{self, Failure, FetchError, FetchRequest, HopFetcher, Method, Policy};

const POLICY: Policy = Policy {
    max_redirects: 5,
    total: Duration::from_secs(15),
    connect: Duration::from_secs(10),
    idle: None,
    max_body: 3 * 1024 * 1024,
    user_agent: Some("PM-link/1"),
    // The person chose the address, as with a calendar feed: a network that is reachable only through a proxy
    // must keep working.
    system_proxy: true,
};

/// Why the site said nothing. The page has the words for each.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Trouble {
    /// No answer, or none in time.
    Unreachable,
    /// It is gone, or private.
    NotThere,
    /// The site doesn't let a program in.
    Refused,
    /// A file, or something else that isn't a page.
    NotAPage,
}

#[derive(Clone, Default, PartialEq, Eq, Debug, Serialize)]
pub struct Looked {
    pub title: Option<String>,
    /// The channel, or the site's name.
    pub by: Option<String>,
    /// What the page says, as plain text.
    pub text: Option<String>,
    pub trouble: Option<Trouble>,
}

impl From<Trouble> for Looked {
    fn from(trouble: Trouble) -> Self {
        Self {
            trouble: Some(trouble),
            ..Self::default()
        }
    }
}

/// Why PM went no further.
enum Stop {
    For(Trouble),
    /// A short link led to a site with rules of its own, which is then asked as that site is.
    At(Link),
}

/// What the site says of `link`, and the link itself: a short one (`bit.ly`) that leads to a video is the
/// video's from here on, so that it is known when the video is saved again.
pub async fn look(fetcher: &impl HopFetcher, link: Link) -> (Link, Looked) {
    let (link, done) = match link.site {
        Site::Page => match ordinary(fetcher, &link.url).await {
            Err(Stop::At(there)) => {
                let done = known(fetcher, &there).await;
                (there, done)
            }
            done => (link, done),
        },
        _ => {
            let done = known(fetcher, &link).await;
            (link, done)
        }
    };
    let looked = done.unwrap_or_else(|stop| match stop {
        Stop::For(trouble) => trouble.into(),
        Stop::At(_) => Looked::default(),
    });
    (link, looked)
}

async fn known(fetcher: &impl HopFetcher, link: &Link) -> Result<Looked, Stop> {
    match link.site {
        Site::Youtube => youtube(fetcher, &link.url).await.map_err(Stop::For),
        _ => Ok(Looked::default()),
    }
}

#[derive(Deserialize)]
struct Embed {
    title: Option<String>,
    author_name: Option<String>,
}

async fn youtube(fetcher: &impl HopFetcher, link: &str) -> Result<Looked, Trouble> {
    let about = Url::parse_with_params(
        "https://www.youtube.com/oembed",
        [("url", link), ("format", "json")],
    )
    .map_err(|_| Trouble::Unreachable)?;
    let here = |url: &Url| {
        let asked = url.host_str() == about.host_str() && url.path() == about.path();
        (open(url) && asked).then_some(()).ok_or(Trouble::Refused)
    };
    let reply = ask(fetcher, about.clone(), "application/json", here).await?;
    let said: Embed = serde_json::from_slice(&reply.body).map_err(|_| Trouble::Unreachable)?;
    Ok(Looked {
        title: said.title.as_deref().and_then(page::short),
        by: said.author_name.as_deref().and_then(page::short),
        ..Looked::default()
    })
}

impl From<Trouble> for Stop {
    fn from(trouble: Trouble) -> Self {
        Self::For(trouble)
    }
}

async fn ordinary(fetcher: &impl HopFetcher, link: &str) -> Result<Looked, Stop> {
    let mut url = Url::parse(link).map_err(|_| Trouble::Unreachable)?;
    if url.scheme() == "http" {
        // An old link. Nearly every site answers on https by now.
        url.set_scheme("https").map_err(|()| Trouble::Unreachable)?;
    }
    url.set_fragment(None);
    let on = |url: &Url| match link::clean(url.as_str()) {
        Ok(there) if there.site != Site::Page => Err(Stop::At(there)),
        _ if open(url) => Ok(()),
        _ => Err(Trouble::Refused.into()),
    };
    let reply = ask(fetcher, url, "text/html,application/xhtml+xml", on).await?;
    let kind = reply
        .headers
        .iter()
        .find(|(name, _)| name == "content-type");
    let kind = kind
        .map(|(_, kind)| kind.to_ascii_lowercase())
        .unwrap_or_default();
    if !kind.is_empty() && !kind.contains("html") {
        return Err(Trouble::NotAPage.into());
    }
    let page = page::read(&page::decode(&reply.body, &kind));
    Ok(Looked {
        title: page.title,
        by: page.by,
        text: page.text,
        trouble: None,
    })
}

fn open(url: &Url) -> bool {
    let plain = url.username().is_empty() && url.password().is_none();
    plain && url.scheme() == "https" && url.port_or_known_default() == Some(443)
}

/// `check` is asked of the address, and of each one it is sent on to.
async fn ask<E: From<Trouble>>(
    fetcher: &impl HopFetcher,
    url: Url,
    accept: &str,
    check: impl Fn(&Url) -> Result<(), E> + Send,
) -> Result<netfetch::Reply, E> {
    let request = FetchRequest {
        method: Method::Get,
        url,
        headers: vec![("accept".into(), accept.into())],
        first_hop_headers: Vec::new(),
        body: None,
    };
    let reply = netfetch::fetch(fetcher, request, &POLICY, check)
        .await
        .map_err(|failure| match failure {
            Failure::Refused(why) => why,
            Failure::Fetch(FetchError::NotPublic) => Trouble::Refused.into(),
            Failure::Fetch(FetchError::TooLarge) => Trouble::NotAPage.into(),
            Failure::Fetch(_) => Trouble::Unreachable.into(),
        })?;
    let trouble = match reply.status {
        200..=299 => return Ok(reply),
        404 | 410 => Trouble::NotThere,
        // YouTube says "unauthorised" and "bad request" of a video that is private or never was.
        400 | 401 if reply.url.path() == "/oembed" => Trouble::NotThere,
        400..=499 => Trouble::Refused,
        _ => Trouble::Unreachable,
    };
    Err(trouble.into())
}

#[cfg(test)]
#[path = "look_tests.rs"]
mod tests;
