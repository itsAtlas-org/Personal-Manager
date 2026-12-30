// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A mail server the person names: a work or school mailbox, a domain of their own, or a provider that
//! lets apps in with a password, such as Yahoo and Fastmail (#1500). Read with the same client and the
//! same pass as iCloud Mail.
//!
//! **Where the password may go** (INVARIANTS.md I-49). To the one server it was given for, and only once that
//! server has shown a certificate for its name on a line that is encrypted from the first byte. The
//! keychain item holds the server's name beside the password, and [`read_password`] gives it out for that
//! name alone: a row that names another server, by a restored vault or a repaired one, has no password.
//! PM finds a server without the password ([`find`]), and asks nobody but the address's own domain.
//!
//! **Who can't be linked.** Google, Microsoft and Apple have a sign-in of their own in PM. Proton, Tuta and
//! HEY let no other app in, or only through a program of theirs. [`Whose`] says so before anything is
//! asked.
//!
//! PM only reads such a mailbox so far: it can't file in it (`filed::can_file`) or send from it.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::imap::{self, Client, MailError, Unreached, Wire};
use super::letter::is_address;
use super::store::{self, Account};
use crate::contacts_accounts::key_of;
use crate::error::{Error, Result};
use crate::secret::Secret;
use crate::secrets;

/// Where mail servers listen for a line that is encrypted from the first byte.
const PORT: u16 = 993;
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
        let typed = typed.trim().to_ascii_lowercase();
        let typed = typed.strip_prefix("imaps://").unwrap_or(&typed);
        let typed = typed.trim_end_matches('/');
        let (host, port) = match typed.rsplit_once(':') {
            Some((host, port)) => (host, port.parse().ok().filter(|p| *p > 0)),
            None => (typed, Some(PORT)),
        };
        let host = host.trim_end_matches('.');
        let odd = || {
            Error::Other(
                "That isn't the name of a server. It looks like imap.example.org, with a port after \
                 a colon if it isn't 993."
                    .into(),
            )
        };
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
        Ok(Place {
            host: host.into(),
            port: port.ok_or_else(odd)?,
        })
    }

    /// As the person would type it.
    pub fn shown(&self) -> String {
        match self.port {
            PORT => self.host.clone(),
            port => format!("{}:{port}", self.host),
        }
    }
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
/// anything is saved. Network, so no lock may be held.
pub async fn opens(wish: &Wish, password: &Secret) -> Result<()> {
    let try_it = async {
        let mut client = enter(&wish.place, &wish.login, password).await?;
        let folders = client.folders().await?;
        client.logout().await;
        let inbox = folders.iter().any(|f| f.path.eq_ignore_ascii_case("INBOX"));
        inbox.then_some(()).ok_or(Trouble::NotMail)
    };
    try_it
        .await
        .map_err(|trouble: Trouble| Error::Other(trouble.words(&wish.place)))
}

/// Sign in to an account's mailbox with the password the keychain has for its server.
pub(super) async fn signed_in(account: &Account) -> std::result::Result<imap::Line, MailError> {
    let place = account.sign_in.server.as_ref();
    let place = place.ok_or(MailError::SignedOut)?;
    let password = read_password(&account.owner, place)
        .map_err(|_| MailError::Failed("PM couldn't read the password of this mail account."))?
        .ok_or(MailError::SignedOut)?;
    enter(place, &account.sign_in.login, &password)
        .await
        .map_err(Trouble::quiet)
}

// --- the keychain -------------------------------------------------------------------------------------------

const BLOB_VERSION: u8 = 1;

/// What the keychain item holds: the password, and the one server it was given for. Never printed.
#[derive(Serialize, Deserialize)]
struct Kept {
    v: u8,
    server: Place,
    password: Secret,
}

pub fn password_key(address: &str) -> String {
    secrets::token_key_for(store::OWN_SERVER, store::SERVICE, &key_of(address))
        .expect("a mail server's account is a password-bearing pair")
}

fn blob(place: &Place, password: &Secret) -> Result<String> {
    serde_json::to_string(&Kept {
        v: BLOB_VERSION,
        server: place.clone(),
        password: password.clone(),
    })
    .map_err(|_| Error::Other("PM couldn't prepare the password to save it.".into()))
}

/// The password in a keychain item, if it was given for `place`.
fn given_for(raw: &str, place: &Place) -> Option<Secret> {
    serde_json::from_str::<Kept>(raw)
        .ok()
        .filter(|kept| kept.v == BLOB_VERSION && kept.server == *place)
        .map(|kept| kept.password)
}

/// Save a password for its server. The caller holds the key's refresh lock.
pub fn store_password(wish: &Wish, password: &Secret) -> Result<()> {
    let blob: Secret = blob(&wish.place, password)?.into();
    secrets::set_mail_server_secret_for(&password_key(&wish.address), blob.expose())
}

fn read_password(address: &str, place: &Place) -> Result<Option<Secret>> {
    Ok(secrets::get_mail_server_secret_for(&password_key(address))?
        .and_then(|raw| given_for(raw.expose(), place)))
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
