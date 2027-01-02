// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The photos of the contacts in Google, iCloud and Outlook (#1725), read after an account's pass.
//!
//! [`round`] asks for the photo of every contact that is another version than the one PM last looked at
//! ([`crate::people::photos::owed`]), so the first time for all of them and after that only for those that
//! changed. What comes back is drawn again, small, before it is kept.
//!
//! **Where a picture may come from.** Only from the provider whose contact it is: Google's own host for
//! pictures ([`is_googles`]), Graph, or the card at iCloud and the hosts Apple's password may go to. An address
//! that points anywhere else is somebody's own (a contact can be made from a stranger's card) and is never
//! asked: they would learn where the user is.
//!
//! **Only read.** No request here changes anything at a provider; Google's pictures are asked for without a
//! sign-in. Sending a photo back is not built.
//!
//! **A photo is never a reason for anything else to fail.** A round that can't go on ends, says nothing and
//! is taken up by the next pass; a refused picture doesn't sign the account out. A Copy once account has
//! its round before its sign-in is let go of, and isn't held back by it.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use reqwest::Url;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::pass::{Stop, Store};
use super::pass_icloud;
use super::wire::{PeopleWire, WireError};
use crate::contacts_accounts::{self, Acct};
use crate::dav::client::{Read, Transport};
use crate::dav::{self, href, items, DavError};
use crate::people::photos::{self, Found, Owed};
use crate::people::vcard::{self, CardPhoto};
use crate::people::{PROVIDER_ICLOUD, PROVIDER_MICROSOFT};
use crate::people_google::classify::Verdict;
use crate::people_google::plan;

/// The longest one round goes on. What is left is the next pass's.
const ROUND_MAX: Duration = Duration::from_secs(120);

/// What looking at a contact said of its photo.
pub enum Seen {
    /// It has none.
    None,
    /// It is here.
    File(Vec<u8>),
    /// It is at this address, and another picture has another address.
    At(String),
    /// It is at this address if there is one, whatever the picture.
    Ask(String),
    /// The provider said nothing of it this time.
    Unsaid,
}

/// What came of fetching a picture.
pub enum Got {
    File(Vec<u8>),
    /// There is none, or not one PM may have.
    Nothing,
    /// Not this time.
    NotNow,
}

/// Where one account's photos are. `Err` ends the round.
pub trait Album: Sync {
    /// How many contacts are looked at in one go.
    const AT_ONCE: usize;
    /// How many pictures are fetched at a time.
    const TOGETHER: usize;

    /// One answer for each of `of`, in the same order.
    fn look(&self, of: &[Owed]) -> impl Future<Output = Result<Vec<Seen>, Stop>> + Send;
    fn fetch(&self, address: &str) -> impl Future<Output = Result<Got, Stop>> + Send;
}

/// Names a picture (or its address) without saying anything of it.
fn mark_of(what: &[u8]) -> String {
    hex::encode(Sha256::digest(what))
}

/// Look for the photos `acct` owes, until there are none or the time is up. Says whether anything that is
/// seen changed.
pub async fn round<S: Store, A: Album>(store: &S, album: &A, acct: Acct<'_>) -> bool {
    round_for(store, album, acct, ROUND_MAX).await
}

async fn round_for<S: Store, A: Album>(
    store: &S,
    album: &A,
    acct: Acct<'_>,
    most: Duration,
) -> bool {
    let began = Instant::now();
    let mut changed = false;
    // Those that gave no answer: asked again in the next round, not in this one.
    let mut waits: HashSet<(i64, String)> = HashSet::new();
    while began.elapsed() < most {
        let owed = store.with(|c| {
            // Let go of or paused since: nothing more is asked.
            if !contacts_accounts::is_linked_for(c, acct)?
                || contacts_accounts::paused_since_for(c, acct)?.is_some()
            {
                return Ok(Vec::new());
            }
            photos::owed(c, acct, A::AT_ONCE + waits.len())
        });
        let Ok(owed) = owed else { break };
        let owed: Vec<Owed> = owed
            .into_iter()
            .filter(|o| !waits.contains(&(o.person_id, o.external_id.clone())))
            .take(A::AT_ONCE)
            .collect();
        if owed.is_empty() {
            break;
        }
        let Ok(seen) = album.look(&owed).await else {
            break;
        };
        let mut answers = futures_util::stream::iter(owed.into_iter().zip(seen))
            .map(|(of, seen)| async move {
                let found = find(album, &of, seen).await;
                (of, found)
            })
            .buffer_unordered(A::TOGETHER);
        let mut ends = false;
        while let Some((of, found)) = answers.next().await {
            match found {
                Ok(Some(found)) => {
                    let kept = store.with(|c| {
                        let tx = c.unchecked_transaction()?;
                        let new = photos::keep(&tx, acct, &of, found)?;
                        tx.commit()?;
                        Ok(new)
                    });
                    match kept {
                        Ok(new) => changed |= new,
                        Err(_) => ends = true,
                    }
                }
                Ok(None) => {
                    waits.insert((of.person_id, of.external_id));
                }
                Err(_) => ends = true,
            }
            if ends {
                break;
            }
        }
        if ends {
            break;
        }
    }
    changed
}

/// What one contact's photo is now, fetched only if it isn't the one PM has. `None`: no answer this time.
async fn find<A: Album>(album: &A, of: &Owed, seen: Seen) -> Result<Option<Found>, Stop> {
    let same = |mark: &str| of.mark.as_deref() == Some(mark);
    let (file, mark) = match seen {
        Seen::None => return Ok(Some(Found::Nothing)),
        Seen::Unsaid => return Ok(None),
        Seen::File(file) => (file, None),
        Seen::At(address) => {
            let mark = mark_of(address.as_bytes());
            if same(&mark) {
                return Ok(Some(Found::Same));
            }
            match album.fetch(&address).await? {
                Got::File(file) => (file, Some(mark)),
                Got::Nothing => return Ok(Some(Found::Nothing)),
                Got::NotNow => return Ok(None),
            }
        }
        Seen::Ask(address) => match album.fetch(&address).await? {
            Got::File(file) => (file, None),
            Got::Nothing => return Ok(Some(Found::Nothing)),
            Got::NotNow => return Ok(None),
        },
    };
    let mark = mark.unwrap_or_else(|| mark_of(&file));
    if same(&mark) {
        return Ok(Some(Found::Same));
    }
    // Off the async threads. A picture that breaks the reader is one PM can't draw.
    let photo = tokio::task::spawn_blocking(move || photos::shrink(&file)).await;
    Ok(Some(match photo {
        Ok(Some(photo)) => Found::New { mark, photo },
        _ => Found::Nothing,
    }))
}

// --- Google ----------------------------------------------------------------------------------------------

/// Google's contacts: which picture, from the People API through the account's own wire; the picture itself from
/// Google's host for them, which wants no sign-in and is given none.
pub struct Google<'a, W> {
    wire: &'a W,
    client: reqwest::Client,
}

impl<'a, W: PeopleWire> Google<'a, W> {
    pub fn new(wire: &'a W) -> Option<Google<'a, W>> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()
            .ok()?;
        Some(Google { wire, client })
    }
}

/// Whether `url` is one of Google's own pictures.
fn is_googles(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && url
            .host_str()
            .is_some_and(|h| h.ends_with(".googleusercontent.com"))
}

/// The address of the picture PM wants of a person Google answered with: one somebody chose, for the contact
/// before the one on their own profile. Google's stand-in (a letter on a colour) is none: PM has its own.
fn googles_photo(person: &Value) -> Option<String> {
    let photos = person.get("photos")?.as_array()?;
    let chosen = |p: &&Value| p.get("default").and_then(Value::as_bool) != Some(true);
    let from =
        |p: &Value| p.pointer("/metadata/source/type").and_then(Value::as_str) == Some("CONTACT");
    let photo = photos
        .iter()
        .filter(chosen)
        .find(|p| from(p))
        .or_else(|| photos.iter().find(chosen))?;
    let url = Url::parse(photo.get("url")?.as_str()?).ok()?;
    is_googles(&url).then(|| url.into())
}

/// The same picture as large as PM keeps it: these addresses end in the size ("…=s100").
fn in_size(address: &str) -> String {
    let side = photos::LARGE;
    match address.rsplit_once("=s") {
        Some((rest, size)) if size.starts_with(|c: char| c.is_ascii_digit()) => {
            format!("{rest}=s{side}")
        }
        _ => address.to_string(),
    }
}

impl<W: PeopleWire> Album for Google<'_, W> {
    const AT_ONCE: usize = 100;
    const TOGETHER: usize = 4;

    async fn look(&self, of: &[Owed]) -> Result<Vec<Seen>, Stop> {
        let names: Vec<&str> = of.iter().map(|o| o.external_id.as_str()).collect();
        let plan = plan::photos_of(&names).map_err(|_| Stop::Failed("not a contact"))?;
        let reply = self.wire.send(&plan).await?;
        if reply.verdict != Verdict::Ok {
            return Err(Stop::Busy);
        }
        let body: Value = serde_json::from_str(&reply.body).map_err(|_| Stop::Busy)?;
        let answers = body.get("responses").and_then(Value::as_array);
        let said: HashMap<&str, &Value> = answers
            .into_iter()
            .flatten()
            .filter_map(|r| Some((r.get("requestedResourceName")?.as_str()?, r.get("person")?)))
            .collect();
        Ok(names
            .iter()
            .map(|name| match said.get(name) {
                None => Seen::Unsaid,
                Some(person) => googles_photo(person).map_or(Seen::None, Seen::At),
            })
            .collect())
    }

    async fn fetch(&self, address: &str) -> Result<Got, Stop> {
        let url = Url::parse(&in_size(address))
            .ok()
            .filter(is_googles)
            .ok_or(Stop::Failed("not Google's"))?;
        let Ok(reply) = self.client.get(url).send().await else {
            return Err(Stop::Offline);
        };
        match reply.status().as_u16() {
            200 => {}
            429 => return Err(Stop::Busy),
            500.. => return Ok(Got::NotNow),
            _ => return Ok(Got::Nothing),
        }
        let mut file = Vec::new();
        let mut pieces = reply.bytes_stream();
        while let Some(piece) = pieces.next().await {
            let Ok(piece) = piece else {
                return Err(Stop::Offline);
            };
            if file.len() + piece.len() > photos::MAX_BYTES {
                return Ok(Got::Nothing);
            }
            file.extend_from_slice(&piece);
        }
        Ok(Got::File(file))
    }
}

// --- Apple -----------------------------------------------------------------------------------------------

/// Apple's contacts: the card has the photo in it, or the address of one at iCloud.
pub struct Apple<'a, T> {
    client: &'a dav::Client<T>,
    books: Vec<Url>,
}

impl<'a, T: Transport> Apple<'a, T> {
    pub fn new<S: Store>(store: &S, client: &'a dav::Client<T>, acct: Acct<'_>) -> Option<Self> {
        let books = store.with(|c| pass_icloud::books(c, acct)).ok()?;
        Some(Apple { client, books })
    }
}

fn stop_of(e: DavError) -> Stop {
    pass_icloud::stop_of(e)
}

impl<T: Transport> Album for Apple<'_, T> {
    const AT_ONCE: usize = 20;
    /// One Apple ID has one request at a time.
    const TOGETHER: usize = 1;

    async fn look(&self, of: &[Owed]) -> Result<Vec<Seen>, Stop> {
        let mut cards: HashMap<String, Seen> = HashMap::new();
        for book in &self.books {
            let inside = href::comparable(book.path());
            let paths: Vec<String> = of
                .iter()
                .filter(|o| href::comparable(&o.external_id).starts_with(&inside))
                .map(|o| o.external_id.clone())
                .collect();
            if paths.is_empty() {
                continue;
            }
            let got = items::read_items(self.client, book, &paths)
                .await
                .map_err(stop_of)?;
            for card in got.read {
                let seen = match vcard::photo_of(card.data.as_bytes()) {
                    None => Seen::None,
                    Some(CardPhoto::File(file)) => Seen::File(file),
                    Some(CardPhoto::At(address)) => match Url::parse(&address) {
                        Ok(url) if href::credentials_allowed(&url) => Seen::At(address),
                        _ => Seen::None,
                    },
                };
                cards.insert(href::comparable(&card.path), seen);
            }
        }
        Ok(of
            .iter()
            .map(|o| {
                let card = cards.remove(&href::comparable(&o.external_id));
                card.unwrap_or(Seen::Unsaid)
            })
            .collect())
    }

    async fn fetch(&self, address: &str) -> Result<Got, Stop> {
        let Ok(url) = Url::parse(address) else {
            return Ok(Got::Nothing);
        };
        match self.client.read(Read::Get, &url, None).await {
            Ok(answer) if answer.is_success() => Ok(Got::File(answer.body)),
            Ok(_) | Err(DavError::TooLarge | DavError::HostRefused | DavError::BadRedirect) => {
                Ok(Got::Nothing)
            }
            // Apple's host for pictures can refuse what its host for cards takes: that is no sign-out.
            Err(DavError::SignedOut) => Ok(Got::Nothing),
            Err(e) => Err(stop_of(e)),
        }
    }
}

// --- Microsoft -------------------------------------------------------------------------------------------

/// Outlook's contacts. Graph doesn't say who has a photo, so each is asked for by itself.
pub struct Outlook<P> {
    pub pictures: P,
}

/// Where a picture is read from Graph: Microsoft in the app, a script in the tests.
pub trait PictureWire: Sync {
    fn picture(&self, url: &str) -> impl Future<Output = Result<(u16, Vec<u8>), WireError>> + Send;
}

impl<P: PictureWire> Album for Outlook<P> {
    const AT_ONCE: usize = 20;
    const TOGETHER: usize = 4;

    async fn look(&self, of: &[Owed]) -> Result<Vec<Seen>, Stop> {
        Ok(of
            .iter()
            .map(|o| Seen::Ask(super::pass_microsoft::photo_address(&o.external_id)))
            .collect())
    }

    async fn fetch(&self, address: &str) -> Result<Got, Stop> {
        let (status, file) = self.pictures.picture(address).await?;
        match status {
            200 => Ok(Got::File(file)),
            404 => Ok(Got::Nothing),
            // Not allowed, or asked to slow down: the same for the next.
            401 | 403 | 429 | 503 => Err(Stop::Busy),
            _ => Ok(Got::NotNow),
        }
    }
}

// --- the turn ---------------------------------------------------------------------------------------------

/// The round of an Apple account, with the client its pass used. Nothing where there is none.
pub async fn round_icloud<S: Store>(store: &S, acct: Acct<'_>) -> bool {
    debug_assert_eq!(acct.provider, PROVIDER_ICLOUD);
    let Ok(Some(client)) = crate::icloud_accounts::client_for(acct.email) else {
        return false;
    };
    match Apple::new(store, &client, acct) {
        Some(album) => round(store, &album, acct).await,
        None => false,
    }
}

/// The round of an Outlook account.
pub async fn round_microsoft<S: Store>(store: &S, acct: Acct<'_>) -> bool {
    debug_assert_eq!(acct.provider, PROVIDER_MICROSOFT);
    let pictures = super::pass_microsoft::GraphWire::new(acct.email);
    round(store, &Outlook { pictures }, acct).await
}

/// The round of a Google account, through the wire its pass used.
pub async fn round_google<S: Store, W: PeopleWire>(store: &S, wire: &W, acct: Acct<'_>) -> bool {
    match Google::new(wire) {
        Some(album) => round(store, &album, acct).await,
        None => false,
    }
}

#[cfg(test)]
#[path = "photos_tests.rs"]
mod tests;
