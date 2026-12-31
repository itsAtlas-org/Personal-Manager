// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A mail server the person names: a work or school mailbox, a domain of their own, or a provider that
//! lets apps in with a password, such as Yahoo and Fastmail (#1500). Read with the same client and the
//! same pass as iCloud Mail.
//!
//! **Where the password may go** (INVARIANTS.md I-49). To the one server it was given for, and to the server
//! for sending the person was shown when they turned sending on, and to each only once it has shown a
//! certificate for its name on an encrypted line. The keychain item holds the names of both beside the
//! password, and [`read_password`] and [`to_send`] give it out for those names alone: a row that names
//! another server, by a restored vault or a repaired one, has no password. PM finds a server without the
//! password ([`find`], [`find_sending`]), and asks nobody but the address's own domain and the one the
//! mailbox is already at.
//!
//! **Who can't be linked.** Google, Microsoft and Apple have a sign-in of their own in PM. Proton, Tuta and
//! HEY let no other app in, or only through a program of theirs. [`Whose`] says so before anything is
//! asked.
//!
//! PM files in such a mailbox where the server can move a mail in one step (`filed::can_file`), and sends
//! from it once the person turned that on (`send::turn_on_for_server`).

use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::imap::{self, Client, MailError, Unreached, Wire};
use super::letter::is_address;
use super::smtp::{self, Shut};
use super::store::{self, Account};
use crate::contacts_accounts::key_of;
use crate::error::{Error, Result};
use crate::secret::Secret;
use crate::secrets;

/// Where mail servers listen for a line that is encrypted from the first byte.
const PORT: u16 = 993;
/// The same for a server that takes mail for sending, and the port where it begins in the open and PM goes on
/// only once the line is safe ([`smtp::begins_open`]).
const SENDING_PORTS: [u16; 2] = [465, 587];
/// How long PM waits for a server it only guesses at.
const GUESS_WAIT: Duration = Duration::from_secs(12);

/// A server and its door.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Place {
    pub host: String,
    pub port: u16,
}

impl Place {
    fn at(host: &str) -> Place {
        Place {
            host: host.into(),
            port: PORT,
        }
    }

    /// What the person typed: a name, with `:port` when it isn't the usual one.
    pub fn read(typed: &str) -> Result<Place> {
        let odd =
            "That isn't the name of a server. It looks like imap.example.org, with a port after \
                   a colon if it isn't 993.";
        Self::read_as(typed, "imaps://", PORT, odd).map(|(place, _)| place)
    }

    /// The same for sending: every door that may be meant, the likeliest first. One where a port was typed.
    fn read_sending(typed: &str) -> Result<Vec<Place>> {
        let odd =
            "That isn't the name of a server. It looks like smtp.example.org, with a port after \
                   a colon if it isn't 465 or 587.";
        let (place, named) = Self::read_as(typed, "smtps://", SENDING_PORTS[0], odd)?;
        Ok(match named {
            true => vec![place],
            false => doors(&place.host).to_vec(),
        })
    }

    /// What was typed, and whether it has a port.
    fn read_as(typed: &str, scheme: &str, usual: u16, odd: &str) -> Result<(Place, bool)> {
        let typed = typed.trim().to_ascii_lowercase();
        let typed = typed.strip_prefix(scheme).unwrap_or(&typed);
        let typed = typed.trim_end_matches('/');
        let (host, port) = match typed.rsplit_once(':') {
            Some((host, port)) => (host, port.parse().ok().filter(|p| *p > 0)),
            None => (typed, Some(usual)),
        };
        let named = typed.contains(':');
        let host = host.trim_end_matches('.');
        let odd = || Error::Other(odd.into());
        if host == "localhost" || is_number(host) {
            return Err(Error::Other(
                "PM needs the server's name, not its number: the certificate is checked against the \
                 name. Programs on this computer, such as Proton's Bridge, can't be used yet."
                    .into(),
            ));
        }
        if !is_name(host) {
            return Err(odd());
        }
        let port = port.ok_or_else(odd)?;
        let host = host.into();
        Ok((Place { host, port }, named))
    }

    /// As the person would type it.
    pub fn shown(&self) -> String {
        match self.port {
            PORT => self.host.clone(),
            port => format!("{}:{port}", self.host),
        }
    }

    /// The same for a server for sending. Always with the port: there are two usual ones.
    pub fn shown_for_sending(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }
}

/// The two doors a server for sending may have.
fn doors(host: &str) -> [Place; 2] {
    SENDING_PORTS.map(|port| Place {
        host: host.into(),
        port,
    })
}

/// Whether it is an address in numbers (`192.0.2.1`, `[::1]`), which no certificate PM checks speaks for.
fn is_number(host: &str) -> bool {
    host.contains(['[', ']', ':']) || host.parse::<std::net::IpAddr>().is_ok()
}

fn is_name(host: &str) -> bool {
    host.len() <= 253
        && host.contains('.')
        && host.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

/// The address as PM keeps it, and its domain.
fn address_of(typed: &str) -> Result<(String, String)> {
    let address = key_of(typed);
    let domain = address
        .rsplit_once('@')
        .map(|(_, domain)| domain.to_string())
        .filter(|domain| is_address(&address) && address.is_ascii() && is_name(domain));
    match domain {
        Some(domain) => Ok((address, domain)),
        None => Err(Error::Other(
            "Type the whole email address, like mia@example.org.".into(),
        )),
    }
}

// --- who has it --------------------------------------------------------------------------------------------

/// Providers a password from here can't open, or that have a sign-in of their own in PM.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Whose {
    Google,
    Microsoft,
    Apple,
    Proton,
    Tuta,
    Hey,
}

/// `name` with an ending countries use: `yahoo.com`, `yahoo.fr`, `yahoo.co.uk`.
fn is_brand(domain: &str, name: &str) -> bool {
    let Some(rest) = domain
        .strip_prefix(name)
        .and_then(|rest| rest.strip_prefix('.'))
    else {
        return false;
    };
    let ending = rest
        .strip_prefix("co.")
        .or(rest.strip_prefix("com."))
        .unwrap_or(rest);
    (2..=3).contains(&ending.len()) && !ending.contains('.')
}

fn is_in(host: &str, domain: &str) -> bool {
    host.strip_suffix(domain)
        .is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
}

impl Whose {
    fn of_address(domain: &str) -> Option<Whose> {
        match domain {
            "gmail.com" | "googlemail.com" => return Some(Whose::Google),
            "icloud.com" | "me.com" | "mac.com" => return Some(Whose::Apple),
            "msn.com" => return Some(Whose::Microsoft),
            "proton.me" | "protonmail.com" | "protonmail.ch" | "pm.me" => {
                return Some(Whose::Proton)
            }
            "tuta.com" | "tuta.io" | "tutanota.com" | "tutanota.de" | "tutamail.com"
            | "keemail.me" => return Some(Whose::Tuta),
            "hey.com" => return Some(Whose::Hey),
            _ => {}
        }
        ["outlook", "hotmail", "live"]
            .iter()
            .any(|name| is_brand(domain, name))
            .then_some(Whose::Microsoft)
    }

    /// The same by a server's name: work mail is often at one of these under a domain of its own.
    fn of_server(host: &str) -> Option<Whose> {
        [
            ("google.com", Whose::Google),
            ("gmail.com", Whose::Google),
            ("googlemail.com", Whose::Google),
            ("outlook.com", Whose::Microsoft),
            ("office365.com", Whose::Microsoft),
            ("hotmail.com", Whose::Microsoft),
            ("me.com", Whose::Apple),
            ("icloud.com", Whose::Apple),
        ]
        .into_iter()
        .find(|(domain, _)| is_in(host, domain))
        .map(|(_, whose)| whose)
    }

    fn words(self) -> &'static str {
        match self {
            Whose::Google => {
                "This mail is at Google, which has its own sign-in. Link it as Gmail instead."
            }
            Whose::Microsoft => {
                "This mail is at Microsoft, which has its own sign-in. Link it as Outlook Mail instead."
            }
            Whose::Apple => "This mail is at Apple. Link it as iCloud Mail instead.",
            Whose::Proton => {
                "Proton lets other apps in only through its own Bridge app, which PM can't use yet."
            }
            Whose::Tuta => "Tuta lets only its own apps read your mail, so PM can't.",
            Whose::Hey => "HEY lets only its own apps read your mail, so PM can't.",
        }
    }
}

/// A provider whose server PM knows, and has a word to say about the password for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Known {
    Yahoo,
    Aol,
    Fastmail,
    Gmx,
    WebDe,
    Zoho,
    Virgin,
}

/// As each publishes it on its help pages (looked up 2026-12-30).
fn known(domain: &str) -> Option<(Known, &'static str)> {
    Some(match domain {
        "ymail.com" | "rocketmail.com" => (Known::Yahoo, "imap.mail.yahoo.com"),
        // Yahoo Japan is a company of its own, with servers of its own.
        "yahoo.co.jp" => return None,
        _ if is_brand(domain, "yahoo") => (Known::Yahoo, "imap.mail.yahoo.com"),
        "aol.com" | "aim.com" => (Known::Aol, "imap.aol.com"),
        "fastmail.com" | "fastmail.fm" => (Known::Fastmail, "imap.fastmail.com"),
        "gmx.com" | "gmx.us" | "gmx.co.uk" => (Known::Gmx, "imap.gmx.com"),
        "gmx.net" | "gmx.de" | "gmx.at" | "gmx.ch" => (Known::Gmx, "imap.gmx.net"),
        "web.de" => (Known::WebDe, "imap.web.de"),
        "zoho.com" | "zohomail.com" => (Known::Zoho, "imap.zoho.com"),
        "virginmedia.com" | "virgin.net" | "blueyonder.co.uk" | "ntlworld.com" => {
            (Known::Virgin, "imap.virginmedia.com")
        }
        _ => return None,
    })
}

// --- finding it ---------------------------------------------------------------------------------------------

/// What PM knows of an address before any password.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Found {
    pub address: String,
    /// The server, as the person would type it. Nothing when PM found none: they have to name it.
    pub server: Option<String>,
    pub known: Option<Known>,
}

/// The names a domain's mail server usually has.
fn guesses(domain: &str) -> [Place; 3] {
    [
        Place::at(&format!("imap.{domain}")),
        Place::at(&format!("mail.{domain}")),
        Place::at(domain),
    ]
}

/// The mail server behind an address. A provider PM knows is asked nothing. Otherwise PM knocks at the names
/// a domain's server usually has, and says no more than that it is there. Network, so no lock may be held.
pub async fn find(typed: &str) -> Result<Found> {
    let (address, domain) = address_of(typed)?;
    if let Some(whose) = Whose::of_address(&domain) {
        return Err(Error::Other(whose.words().into()));
    }
    if let Some((known, host)) = known(&domain) {
        return Ok(Found {
            address,
            server: Some(Place::at(host).shown()),
            known: Some(known),
        });
    }
    let [a, b, c] = guesses(&domain);
    let (x, y, z) = tokio::join!(is_there(&a), is_there(&b), is_there(&c));
    let found = [(a, x), (b, y), (c, z)]
        .into_iter()
        .find_map(|(place, there)| there.then(|| place.shown()));
    Ok(Found {
        address,
        server: found,
        known: None,
    })
}

/// Whether a mail server answers there, on a safe line and under its own name.
async fn is_there(place: &Place) -> bool {
    let knock = async {
        let line = imap::reach(&place.host, place.port).await.ok()?;
        let mut client = Client::greeted(line).await.ok()?;
        let reads = client.reads_mail().await.ok()?;
        client.logout().await;
        Some(reads)
    };
    matches!(
        tokio::time::timeout(GUESS_WAIT, knock).await,
        Ok(Some(true))
    )
}

/// The names the server for sending may have, the likeliest first, for a mailbox at `host` with an address at
/// `domain`: beside the one PM reads from, that one itself, and at the address's own domain.
fn sending_guesses(host: &str, domain: &str) -> Vec<String> {
    let mut names = Vec::new();
    if let Some((first, rest)) = host.split_once('.') {
        // `imappro.zoho.com` has its `smtppro.zoho.com`.
        if let (Some(after), true) = (first.strip_prefix("imap"), rest.contains('.')) {
            names.push(format!("smtp{after}.{rest}"));
            names.push(format!("mail.{rest}"));
        }
    }
    names.push(host.to_string());
    names.push(format!("smtp.{domain}"));
    names.push(format!("mail.{domain}"));
    let mut seen = std::collections::HashSet::new();
    names.retain(|name| {
        is_name(name) && Whose::of_server(name).is_none() && seen.insert(name.clone())
    });
    names
}

/// The first of `places` where a server for sending answers. They are asked at once, without a name or a
/// password.
async fn first_sending(places: Vec<Place>) -> Option<Place> {
    let knocks = places.iter().map(|place| async {
        tokio::time::timeout(GUESS_WAIT, smtp::is_there(place))
            .await
            .unwrap_or(false)
    });
    let there = futures_util::future::join_all(knocks).await;
    let found = places.into_iter().zip(there).find(|(_, there)| *there);
    found.map(|(place, _)| place)
}

/// The server for sending of a mailbox the person linked, as they would type it: the one they said yes to
/// before, or one PM finds. That yes stands beside the password: a name that only the row has isn't shown as
/// if PM knew it. Network, so no lock may be held.
pub async fn find_sending(account: &Account) -> Option<String> {
    let sign_in = &account.sign_in;
    let place = match to_send(account) {
        Ok(Some((place, _))) => place,
        _ => {
            let (_, domain) = address_of(&sign_in.address).ok()?;
            let names = sending_guesses(&sign_in.server.as_ref()?.host, &domain);
            first_sending(names.iter().flat_map(|name| doors(name)).collect()).await?
        }
    };
    Some(place.shown_for_sending())
}

// --- signing in ---------------------------------------------------------------------------------------------

/// Why a server didn't let PM in, as far as the person can do something about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Trouble {
    Reach(Unreached),
    /// Something answers, and it isn't a mail server PM can read from.
    NotMail,
    /// It takes no passwords, only sign-ins of its own.
    NoPasswords,
    Refused,
    Busy,
}

impl Trouble {
    /// For the person, who just typed the server's name.
    pub fn words(self, place: &Place) -> String {
        let (host, port) = (&place.host, place.port);
        match self {
            Trouble::Reach(Unreached::NoName) => format!(
                "PM found no server called {host}. Check the name, and your internet connection."
            ),
            Trouble::Reach(Unreached::NoAnswer) => format!(
                "{host} didn't answer on port {port}. Check the server's name, and your internet \
                 connection."
            ),
            Trouble::Reach(Unreached::NotSafe) => format!(
                "{host} has no encrypted connection on port {port} that PM can use, so PM didn't send \
                 your password. Most servers have one on port 993."
            ),
            Trouble::Reach(Unreached::NotItself) => format!(
                "The certificate PM got isn't a valid one for {host}, so PM didn't send your password. \
                 Check the server's name with whoever runs it."
            ),
            Trouble::NotMail => format!(
                "{host} answered, but not as a mail server PM can read from. PM needs the one for IMAP."
            ),
            Trouble::NoPasswords => format!(
                "{host} doesn't let apps sign in with a password, so PM can't read this mail."
            ),
            Trouble::Refused => format!(
                "{host} is the right kind of server, but it didn't take this user name and password. \
                 Some providers want a password made for apps, or have IMAP turned off until you turn it \
                 on in their settings. Some servers want only the part of the address before the @."
            ),
            Trouble::Busy => {
                format!("{host} takes no sign-ins at the moment. Try again in a few minutes.")
            }
        }
    }

    /// The same for a sync, which names no server: its words go to the log too.
    fn quiet(self) -> MailError {
        match self {
            Trouble::Reach(Unreached::NoName | Unreached::NoAnswer) => MailError::Offline,
            Trouble::Reach(Unreached::NotSafe | Unreached::NotItself) => MailError::Failed(
                "PM couldn't confirm that it was talking to your mail server, so it stopped.",
            ),
            Trouble::NotMail => imap::DIDNT_UNDERSTAND,
            Trouble::NoPasswords | Trouble::Refused => MailError::SignedOut,
            Trouble::Busy => MailError::Busy,
        }
    }
}

impl From<MailError> for Trouble {
    fn from(e: MailError) -> Trouble {
        match e {
            MailError::SignedOut => Trouble::Refused,
            MailError::Offline => Trouble::Reach(Unreached::NoAnswer),
            MailError::Busy => Trouble::Busy,
            _ => Trouble::NotMail,
        }
    }
}

type Entered<T> = std::result::Result<T, Trouble>;

async fn enter(place: &Place, login: &str, password: &Secret) -> Entered<imap::Line> {
    let line = imap::reach(&place.host, place.port)
        .await
        .map_err(Trouble::Reach)?;
    greet(line, login, password).await
}

/// From the first word of a safe line to a mailbox that is open.
async fn greet<S: Wire>(line: S, login: &str, password: &Secret) -> Entered<Client<S>> {
    let mut client = Client::greeted(line).await?;
    if !client.reads_mail().await? {
        return Err(Trouble::NotMail);
    }
    if !client.takes_passwords() {
        return Err(Trouble::NoPasswords);
    }
    client.login(login, password).await?;
    // What it can do is another list once PM is in.
    client.reads_mail().await?;
    Ok(client)
}

/// What the link form says, read.
#[derive(Debug)]
pub struct Wish {
    pub address: String,
    pub login: String,
    pub place: Place,
}

impl Wish {
    /// `login` empty is the address itself.
    pub fn read(address: &str, server: &str, login: &str) -> Result<Wish> {
        let (address, domain) = address_of(address)?;
        let place = Place::read(server)?;
        if let Some(whose) = Whose::of_address(&domain).or(Whose::of_server(&place.host)) {
            return Err(Error::Other(whose.words().into()));
        }
        let login = match login.trim() {
            "" => address.clone(),
            login => login.to_string(),
        };
        if !login.bytes().all(|b| (0x20..0x7f).contains(&b)) {
            return Err(Error::Other(
                "PM can only use a user name in plain letters and numbers.".into(),
            ));
        }
        Ok(Wish {
            address,
            login,
            place,
        })
    }
}

/// The password as typed, less the space around it. The providers that show one in groups take it without
/// the spaces between.
pub fn parse_password(typed: &str, place: &Place) -> Result<Secret> {
    let in_groups = ["yahoo.com", "aol.com", "fastmail.com", "zoho.com"]
        .iter()
        .any(|domain| is_in(&place.host, domain));
    let password: Secret = match in_groups {
        true => typed.split_whitespace().collect::<String>().into(),
        false => typed.trim().to_string().into(),
    };
    let text = password.expose();
    if text.is_empty() || text.len() > 512 || text.chars().any(char::is_control) {
        return Err(Error::Other("Type the password for this mailbox.".into()));
    }
    Ok(password)
}

/// Ask the server whether `password` opens the mailbox, and whether there is an inbox in it, before
/// anything is saved. Answers whether it can move a mail in one step. Network, so no lock may be held.
pub async fn opens(wish: &Wish, password: &Secret) -> Result<bool> {
    let try_it = async {
        let mut client = enter(&wish.place, &wish.login, password).await?;
        let moves = client.moves_mail();
        let folders = client.folders().await?;
        client.logout().await;
        let inbox = folders.iter().any(|f| f.path.eq_ignore_ascii_case("INBOX"));
        inbox.then_some(moves).ok_or(Trouble::NotMail)
    };
    try_it
        .await
        .map_err(|trouble: Trouble| Error::Other(trouble.words(&wish.place)))
}

/// Sign in to an account's mailbox with the password the keychain has for its server.
pub(super) async fn signed_in(account: &Account) -> std::result::Result<imap::Line, MailError> {
    let place = account.sign_in.server.as_ref();
    let place = place.ok_or(MailError::SignedOut)?;
    let password = password_of(account)?;
    enter(place, &account.sign_in.login, &password)
        .await
        .map_err(Trouble::quiet)
}

/// The server the person typed for sending, once it took the mailbox's password. Nothing goes out, and nothing
/// is saved. Network, so no lock may be held.
pub async fn opens_to_send(account: &Account, typed: &str, password: &Secret) -> Result<Place> {
    let places = Place::read_sending(typed)?;
    // The first is the one to speak of when none answers.
    let mut place = places[0].clone();
    if let Some(whose) = Whose::of_server(&place.host) {
        return Err(Error::Other(whose.words().into()));
    }
    if places.len() > 1 {
        place = first_sending(places).await.unwrap_or(place);
    }
    smtp::lets_in(&place, &account.sign_in.login, password)
        .await
        .map_err(|shut| Error::Other(words_for_sending(shut, &place)))?;
    Ok(place)
}

/// Why a server for sending didn't let PM in, for the person, who just saw or typed its name.
fn words_for_sending(shut: Shut, place: &Place) -> String {
    let (host, port) = (&place.host, place.port);
    match shut {
        Shut::Reach(trouble @ (Unreached::NoName | Unreached::NoAnswer | Unreached::NotItself)) => {
            Trouble::Reach(trouble).words(place)
        }
        Shut::Reach(Unreached::NotSafe) => format!(
            "{host} has no encrypted connection on port {port} that PM can use, so PM didn't send your \
             password. Most servers for sending have one on port 465 or 587."
        ),
        Shut::NotSending => format!(
            "{host} answered, but not as a server PM can send mail with. PM needs the one for SMTP."
        ),
        Shut::NoPasswords => format!(
            "{host} doesn't let apps sign in with a password, so PM can't send mail with it."
        ),
        Shut::Refused => format!(
            "{host} is the right kind of server, but it didn't take this mailbox's user name and \
             password. Some providers have SMTP turned off until you turn it on in their settings."
        ),
        Shut::Busy => Trouble::Busy.words(place),
    }
}

/// Whether a provider puts a copy of what it sends in Sent by itself (Zoho's help pages, looked up
/// 2026-12-31). It takes a moment, and PM's own copy would be a second one.
pub fn keeps_its_own_copy(place: &Place) -> bool {
    place.host.split('.').any(|label| label.starts_with("zoho"))
}

// --- the keychain -------------------------------------------------------------------------------------------

const BLOB_VERSION: u8 = 1;

/// What the keychain item holds: the password, the one server it was given for, and the one for sending the
/// person turned on with it. Never printed.
#[derive(Serialize, Deserialize)]
struct Kept {
    v: u8,
    server: Place,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sends: Option<Place>,
    password: Secret,
}

pub fn password_key(address: &str) -> String {
    secrets::token_key_for(store::OWN_SERVER, store::SERVICE, &key_of(address))
        .expect("a mail server's account is a password-bearing pair")
}

fn blob(place: &Place, sends: Option<&Place>, password: &Secret) -> Result<String> {
    serde_json::to_string(&Kept {
        v: BLOB_VERSION,
        server: place.clone(),
        sends: sends.cloned(),
        password: password.clone(),
    })
    .map_err(|_| Error::Other("PM couldn't prepare the password to save it.".into()))
}

/// What a keychain item holds, if the password in it was given for `place`.
fn given_for(raw: &str, place: &Place) -> Option<Kept> {
    serde_json::from_str::<Kept>(raw)
        .ok()
        .filter(|kept| kept.v == BLOB_VERSION && kept.server == *place)
}

fn kept(address: &str, place: &Place) -> Result<Option<Kept>> {
    Ok(secrets::get_mail_server_secret_for(&password_key(address))?
        .and_then(|raw| given_for(raw.expose(), place)))
}

fn keep(address: &str, place: &Place, sends: Option<&Place>, password: &Secret) -> Result<()> {
    let blob: Secret = blob(place, sends, password)?.into();
    secrets::set_mail_server_secret_for(&password_key(address), blob.expose())
}

/// Save a password for its server. A new one for the same server is for the server for sending the old one was
/// for too, which is the answer. The caller holds the key's refresh lock.
pub fn store_password(wish: &Wish, password: &Secret) -> Result<Option<Place>> {
    let before = kept(&wish.address, &wish.place).ok().flatten();
    let sends = before.and_then(|kept| kept.sends);
    keep(&wish.address, &wish.place, sends.as_ref(), password)?;
    Ok(sends)
}

/// Let the mailbox's password be used for sending at `by` as well, if it is still `tried`, the one that server
/// took. The caller holds the key's refresh lock.
pub fn let_send_by(account: &Account, by: &Place, tried: &Secret) -> Result<()> {
    let place = account.sign_in.server.as_ref();
    let now = match place {
        Some(place) => read_password(&account.owner, place)?.map(|password| (place, password)),
        None => None,
    };
    match now {
        Some((place, password)) if password.expose() == tried.expose() => {
            keep(&account.owner, place, Some(by), &password)
        }
        _ => Err(Error::Other(
            "This mailbox's password changed meanwhile. Try again.".into(),
        )),
    }
}

fn read_password(address: &str, place: &Place) -> Result<Option<Secret>> {
    Ok(kept(address, place)?.map(|kept| kept.password))
}

const NOT_READ: MailError =
    MailError::Failed("PM couldn't read the password of this mail account.");

/// The password that opens an account's mailbox.
pub fn password_of(account: &Account) -> std::result::Result<Secret, MailError> {
    let place = account.sign_in.server.as_ref();
    let place = place.ok_or(MailError::SignedOut)?;
    read_password(&account.owner, place)
        .map_err(|_| NOT_READ)?
        .ok_or(MailError::SignedOut)
}

/// The server for sending of an account and the password for it, as long as the password was given for that
/// very server. `None` when it wasn't.
pub fn to_send(account: &Account) -> std::result::Result<Option<(Place, Secret)>, MailError> {
    let sign_in = &account.sign_in;
    let place = sign_in.server.as_ref().ok_or(MailError::SignedOut)?;
    let kept = kept(&account.owner, place)
        .map_err(|_| NOT_READ)?
        .ok_or(MailError::SignedOut)?;
    Ok(sends_as_said(kept, sign_in.sends_by.as_ref()))
}

fn sends_as_said(kept: Kept, by: Option<&Place>) -> Option<(Place, Secret)> {
    let by = by.filter(|by| kept.sends.as_ref() == Some(by))?;
    Some((by.clone(), kept.password))
}

/// Whether PM may hold what opens an account. A keychain that can't say counts as yes: what Connectors shows
/// must not ask for a new password then.
pub(super) fn may_have_password(account: &Account) -> bool {
    match &account.sign_in.server {
        Some(place) => !matches!(read_password(&account.owner, place), Ok(None)),
        None => false,
    }
}

#[cfg(test)]
#[path = "server_tests.rs"]
mod tests;
