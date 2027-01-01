// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Web search for one chat message (PA-5, #593): ask Brave, and hand back a few short excerpts as
//! sources for the answer. The person asks for it with the message, or, where they have said PM may, the
//! chat's model decides from what they typed alone (`web_decide`).
//!
//! PM makes the search itself instead of letting a model provider do it, because web pages are the most
//! hostile text PM reads. Results come back here first and become ordinary [`RetrievedChunk`]s, so they
//! go through the same fences, marker clean-up and "this is data" contract as everything else
//! (`retrieval::grounding_sources`) before a model sees a word of them.
//!
//! What this module holds to:
//!   * **What leaves comes from what the person typed, and nothing else.** [`Search::run`] takes a
//!     [`Query`], which has two makers: the message as typed (or its beginning, where Brave takes no
//!     more), or the words of an accepted [`Decision`], written by a model that was shown only what the
//!     person typed in this chat. No file, no reply, no summary, no learned preference, no place, no
//!     language. That makes Brave a second reader of something the person wrote, never of something PM
//!     worked out about them from what it keeps.
//!   * **Only when the person said so.** For a message they switched it on for, or, where they turned
//!     "Let PM decide when to search" on, one the model says needs the web. [`for_message`] is the one
//!     way to get a [`Search`], and a [`Search`] is spent by its one request: one message, one search at
//!     most. The chat's send is the only caller: no background job, mod or connected app has a way here
//!     (a test reads the source tree for one).
//!   * **It never stops a reply.** Every failure is a [`Trouble`], a closed list of PM's own sentences.
//!     Nothing Brave says is ever quoted, so no error or log can carry the key, the question or a page.
//!   * **Excerpts only.** PM never opens a page it found, so a result can't make it fetch anything.
//!   * **One message is paid for once.** What a search brought back waits in memory ([`Unanswered`]) for
//!     a message whose reply failed, so sending it again doesn't buy the same search again.
//!   * **Nothing Brave gave is stored.** An answer's page titles and addresses stay in memory while PM
//!     is open ([`Links`]); the database keeps only that a web page was there, and when.
//!
//! One provider, on purpose: there is no second one to abstract over.
//!
//! Read at Brave on 26-12-2026 (api-dashboard.search.brave.com): the endpoint and its fields under
//! "Web Search", the codes under "Rate limiting" (only a successful request is billed), and the privacy
//! notice of 3 November 2026, by which Brave keeps a record of search queries for at most 90 days, for
//! billing and troubleshooting. The words about that in Settings and Help are the page's
//! (`WebSearchSettings.tsx`, `help.ts`): read the notice again before changing them.
//!
//! PM sends no `search_lang`, and Brave's reference then says "en": results for English. Most questions
//! in another language are in the Latin script, where PM can't tell the language from a line of text, and
//! sending the computer's own would tell Brave something the person didn't type. Settings says so.

use std::collections::{BTreeMap, HashMap};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use chrono::{DateTime, Utc};
use futures_util::StreamExt;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::Result;
use crate::location::opt_in;
use crate::retrieval::{Citation, RetrievedChunk, SOURCE_TYPE_WEB};
use crate::secret::Secret;
use crate::web_decide::Decision;

/// The switch in Settings > Search. On unless it was turned off: what lets PM search is a saved key and
/// the toggle on a message, and both are the person's own act.
pub const ENABLED_KEY: &str = "web_search_enabled";

/// What a send asks of the web. A send that says nothing gets [`WebChoice::Off`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WebChoice {
    /// Web was pressed for this message.
    On,
    #[default]
    Off,
    /// PM decides, where the setting is on when the message is sent ([`decides_on_its_own`]): the
    /// backend's to say, never the page's.
    Auto,
}

/// A const, so the key can only ever go to this host. The question goes in the body of a POST and not in
/// the address, which ends up in logs.
const ENDPOINT: &str = "https://api.search.brave.com/res/v1/web/search";

/// How much of the web an answer gets: about 5,000 characters with the labels (some 1,300 tokens of
/// English), so a turn with web search doesn't crowd the person's own files out or trip the context meter
/// by itself.
const MAX_PAGES: usize = 6;
const MAX_EXCERPT_CHARS: usize = 600;
const MAX_TITLE_CHARS: usize = 160;
/// An address longer than this is a tracking link at best. It is for the link under the answer; the
/// prompt gets the host alone (`retrieval::grounding_sources`).
const MAX_URL_CHARS: usize = 1_000;

/// Brave's reference says 600 characters and 75 words. An older page of theirs still says 400 and 50,
/// and over the limit the whole search is refused, so PM stays inside both.
const MAX_QUERY_CHARS: usize = 400;
const MAX_QUERY_WORDS: usize = 50;

/// From the first byte sent to the last one read. The person is waiting for a reply.
const DEADLINE: Duration = Duration::from_secs(8);
const MAX_ANSWER_BYTES: usize = 512 * 1024;

/// No redirect is followed: reqwest drops only the standard credential headers when one leaves the
/// host, so Brave's own header would carry the key to wherever a redirect pointed. No `User-Agent`
/// and no attribution header either, as on every request PM makes with a person's key.
static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .https_only(!cfg!(test))
        .build()
        .expect("reqwest client with static settings should build")
});

/// Why a message that asked for the web got none. A closed list: each says what the person can do about
/// it, in PM's words.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trouble {
    /// Switched off in Settings since the toggle was pressed.
    Off,
    NoKey,
    KeyUnreadable,
    KeyRefused,
    NoPlan,
    OutOfCredit,
    LimitReached,
    TooFast,
    /// Brave wouldn't take the question.
    QuestionRefused,
    /// Brave answered, but not with a search: its own trouble, or something between it and PM.
    Unavailable,
    Unreachable,
    TooSlow,
    /// Brave said yes, and its answer broke off or stalled on the way.
    CutShort,
    /// An answer too big, or in no shape PM knows.
    Unreadable,
    NothingFound,
    /// PM didn't ask, because no model could have answered (the daily limit): a search is paid for.
    NoReplyToGive,
}

impl Trouble {
    /// The quiet line under the answer.
    pub fn line(self) -> String {
        let why = match self {
            Trouble::NothingFound => {
                return "The web search found nothing for this message.".into()
            }
            Trouble::Off => "it is turned off in Settings > Search",
            Trouble::NoKey => "there is no Brave key in Settings > Search",
            Trouble::KeyUnreadable => "PM can't read your Brave key from the keychain",
            Trouble::KeyRefused => "Brave didn't accept your key. Check it in Settings > Search",
            Trouble::NoPlan => "your Brave account has no plan that includes web search",
            Trouble::OutOfCredit => "your Brave account has run out of credit",
            Trouble::LimitReached => "your Brave account has reached its limit for this month",
            Trouble::TooFast => "Brave got too many searches at once. Try again in a moment",
            Trouble::QuestionRefused => "Brave couldn't search for this message",
            Trouble::Unavailable => "Brave's search isn't working right now",
            Trouble::Unreachable => "PM couldn't reach Brave",
            Trouble::TooSlow => "Brave took too long to answer",
            Trouble::CutShort => "Brave's answer broke off halfway",
            Trouble::Unreadable => "PM couldn't read Brave's answer",
            // Only seen when the pause ended between the question and the reply: midnight for the daily
            // limit, some seconds or minutes for a model on this computer that is resting.
            Trouble::NoReplyToGive => "your models were paused when you sent it. Send it again",
        };
        format!("PM couldn't search the web for this answer: {why}.")
    }

    /// Whether the message reached Brave all the same: `None` when PM can't tell.
    pub fn reached_brave(self) -> Option<bool> {
        match self {
            Trouble::Off | Trouble::NoKey | Trouble::KeyUnreadable | Trouble::NoReplyToGive => {
                Some(false)
            }
            Trouble::Unreachable | Trouble::TooSlow => None,
            _ => Some(true),
        }
    }

    /// What a refusal means, from its status and Brave's own code for it. The code is only compared,
    /// never shown.
    fn of_refusal(status: u16, code: &str) -> Self {
        match (status, code) {
            // Brave answers a wrong key with a 422, which is also its answer to a bad question.
            (401 | 403, _) | (422, "SUBSCRIPTION_TOKEN_INVALID") => Trouble::KeyRefused,
            (404, "SUBSCRIPTION_NOT_FOUND") => Trouble::NoPlan,
            (402, "USAGE_LIMIT_EXCEEDED") | (429, "QUOTA_LIMITED") => Trouble::LimitReached,
            (402, _) => Trouble::OutOfCredit,
            (429, _) => Trouble::TooFast,
            (400 | 422, _) => Trouble::QuestionRefused,
            _ => Trouble::Unavailable,
        }
    }
}

impl From<reqwest::Error> for Trouble {
    fn from(e: reqwest::Error) -> Self {
        if e.is_timeout() {
            Trouble::TooSlow
        } else {
            Trouble::Unreachable
        }
    }
}

/// Said under an answer whose search went ahead with only the beginning of the message.
pub const SHORTENED: &str =
    "Your message was long, so PM searched the web for the beginning of it only.";

/// What a search is for. Its two makers are the only ones (a test reads the source tree).
pub struct Query {
    words: String,
    /// The typed message was longer than Brave takes.
    shortened: bool,
    /// PM wrote the words.
    by_pm: bool,
}

impl Query {
    /// The message exactly as the person typed it, or as the assistant wrote it and they read it and pressed
    /// Search (`assistant/lookup.rs`): either way the chat's own message.
    pub fn typed(typed: &str) -> Self {
        let (words, shortened) = query_of(typed);
        Self {
            words: words.to_string(),
            shortened,
            by_pm: false,
        }
    }

    /// What the model said to search for. Cut to what Brave takes like any query, with no line about
    /// it: the person's message wasn't what was cut.
    pub fn decided(decision: &Decision) -> Self {
        Self {
            words: query_of(decision.words()).0.to_string(),
            shortened: false,
            by_pm: true,
        }
    }

    /// What would be sent.
    pub(crate) fn into_words(self) -> String {
        self.words
    }

    /// The words, when they are PM's: what the person is told it searched for.
    pub fn pm_words(&self) -> Option<&str> {
        self.by_pm.then_some(self.words.as_str())
    }
}

/// A search PM made by itself, held with its answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnSearch {
    /// What it searched for. The next question whether to search is shown it, so that a follow-up
    /// keeps its year (`web_decide::Question`).
    pub words: String,
    /// The line under the answer.
    pub line: String,
}

/// The line under an answer PM searched the web for by itself.
pub fn searched_line(words: &str) -> String {
    format!("PM searched the web for “{words}”.")
}

/// [`searched_line`], where PM can't tell whether the words reached Brave.
pub fn may_have_searched_line(words: &str) -> String {
    format!("PM may have searched the web for “{words}”.")
}

/// Whether "Let PM decide when to search" is on for this computer (`device`, its raw id). Off unless
/// the person turns it on: with it, words can go to Brave for a message they didn't press Web for. The
/// yes is recorded per computer (`location::opt_in`), so neither a restore nor a shared vault brings
/// it switched on, and a computer PM can't name reads as off.
pub(crate) fn decides_on_its_own(conn: &Connection, device: Option<&str>) -> Result<bool> {
    device.map_or(Ok(false), |device| {
        opt_in::WEB_SEARCH_AUTO.is_on(conn, device)
    })
}

/// Leave to ask Brave once, for one message. Only [`for_message`] gives it, and [`Search::run`] uses
/// it up.
pub struct Search {
    key: Secret,
    url: String,
    deadline: Duration,
}

/// What a message may do on the web: `None` when the person neither switched the toggle on for it nor
/// left PM to decide, and then nothing is read, not even the key. `key` is the keychain read, which must
/// not happen under the database guard.
pub fn for_message(
    toggled: bool,
    enabled: bool,
    key: impl FnOnce() -> Result<Option<Secret>>,
) -> Option<std::result::Result<Search, Trouble>> {
    if !toggled {
        return None;
    }
    if !enabled {
        return Some(Err(Trouble::Off));
    }
    Some(match key() {
        Ok(Some(key)) => Ok(Search {
            key,
            url: ENDPOINT.to_string(),
            deadline: DEADLINE,
        }),
        Ok(None) => Err(Trouble::NoKey),
        Err(_) => Err(Trouble::KeyUnreadable),
    })
}

/// How long a search waits for a second try once the reply it was made for has failed. Brave's terms
/// allow no storing or caching of results "other than transient storage required for operation" (Terms
/// of Service, read 26-12-2026), so this is as long as a second try takes, in memory only, and never a
/// cache for another message.
const KEPT_MINUTES: i64 = 5;

/// The oldest a search gets, however long its reply took to fail (a model on this computer can think for
/// many minutes) and however often it was tried.
const OLDEST_MINUTES: i64 = 30;

/// What became of a search, and when.
#[derive(Clone, Debug)]
pub struct Searched {
    pub outcome: std::result::Result<Found, Trouble>,
    pub at: DateTime<Utc>,
    /// What PM searched for, when it chose the words ([`Query::pm_words`]).
    pub query: Option<String>,
}

impl Searched {
    /// Whether it is worth keeping: Brave bills an answer and not a refusal, so an answer with no pages,
    /// or one PM can't read, was paid for, and asking again would buy the same. One that broke off was
    /// paid for too and isn't kept, because asking again can bring the pages.
    fn is_an_answer(&self) -> bool {
        matches!(
            self.outcome,
            Ok(_) | Err(Trouble::NothingFound | Trouble::Unreadable)
        )
    }
}

/// A search whose message has no reply yet.
struct Waiting {
    /// The message exactly as typed.
    typed: String,
    searched: Searched,
    /// When its reply failed. `None` while one is being written, however long that takes.
    since: Option<DateTime<Utc>>,
}

impl Waiting {
    /// A clock put back makes it old, not new.
    fn is_fresh(&self, now: DateTime<Utc>) -> bool {
        let within = |from: DateTime<Utc>, minutes| {
            let age = now - from;
            age >= chrono::Duration::zero() && age < chrono::Duration::minutes(minutes)
        };
        within(self.searched.at, OLDEST_MINUTES)
            && self.since.is_none_or(|since| within(since, KEPT_MINUTES))
    }
}

/// The searches of messages that have no reply yet, at most one for each chat. Sending such a message
/// again (a click on the "not working" card, the queue's "Try again") is given what the first try paid
/// for. A search goes when its message is answered or replaced by another, when its chat is deleted or
/// the vault closes, and [`KEPT_MINUTES`] after the reply failed.
#[derive(Default)]
pub struct Unanswered(Mutex<Shelf>);

#[derive(Default)]
struct Shelf {
    /// The store (`AppState::store_epoch`) the chats below are of.
    epoch: u64,
    /// By conversation.
    chats: HashMap<i64, Waiting>,
}

/// The chat a message is asked in: a conversation of one store, since the next vault has a conversation
/// by the same number.
#[derive(Clone, Copy, Debug)]
pub struct InChat {
    pub epoch: u64,
    pub conversation_id: i64,
}

impl Unanswered {
    /// What this same message's search came to, if one was kept.
    pub fn find(&self, chat: InChat, typed: &str) -> Option<Searched> {
        self.find_at(chat, typed, Utc::now())
    }

    fn find_at(&self, chat: InChat, typed: &str, now: DateTime<Utc>) -> Option<Searched> {
        let shelf = self.0.lock().ok()?;
        let waiting = shelf.chats.get(&chat.conversation_id)?;
        (shelf.epoch == chat.epoch && waiting.typed == typed && waiting.is_fresh(now))
            .then(|| waiting.searched.clone())
    }

    /// A reply to `typed` is being written, until what this gives is dropped, on whichever way out: the
    /// minutes don't run meanwhile. What waited for another message goes.
    pub fn replying(&self, chat: InChat, typed: &str) -> Replying<'_> {
        self.replying_at(chat, typed, Utc::now());
        Replying { shelf: self, chat }
    }

    fn replying_at(&self, chat: InChat, typed: &str, now: DateTime<Utc>) {
        let Ok(mut shelf) = self.0.lock() else { return };
        if shelf.epoch != chat.epoch {
            return;
        }
        match shelf.chats.get_mut(&chat.conversation_id) {
            Some(waiting) if waiting.typed == typed && waiting.is_fresh(now) => {
                waiting.since = None;
            }
            _ => {
                shelf.chats.remove(&chat.conversation_id);
            }
        }
    }

    /// The reply ended. If its search is still here, it failed.
    fn ended_at(&self, chat: InChat, now: DateTime<Utc>) {
        let Ok(mut shelf) = self.0.lock() else { return };
        if shelf.epoch != chat.epoch {
            return;
        }
        if let Some(waiting) = shelf.chats.get_mut(&chat.conversation_id) {
            waiting.since = Some(now);
        }
    }

    /// Keep a search that was paid for until its message is answered. Not once the vault it was asked in
    /// has closed: the search may have come back after that.
    pub fn keep(&self, chat: InChat, typed: &str, searched: &Searched) {
        let Ok(mut shelf) = self.0.lock() else { return };
        if shelf.epoch != chat.epoch {
            return;
        }
        shelf.chats.remove(&chat.conversation_id);
        if searched.is_an_answer() {
            let waiting = Waiting {
                typed: typed.to_string(),
                searched: searched.clone(),
                since: None,
            };
            shelf.chats.insert(chat.conversation_id, waiting);
        }
    }

    /// The chat's message has its reply, or the chat is gone.
    pub fn forget(&self, conversation_id: i64) {
        if let Ok(mut shelf) = self.0.lock() {
            shelf.chats.remove(&conversation_id);
        }
    }

    /// Let go of what is too old to be used. Asked every minute, so nothing outlives its time for long.
    pub fn drop_old(&self) {
        self.drop_old_at(Utc::now());
    }

    fn drop_old_at(&self, now: DateTime<Utc>) {
        if let Ok(mut shelf) = self.0.lock() {
            shelf.chats.retain(|_, waiting| waiting.is_fresh(now));
        }
    }

    /// The store closed or another opened: `epoch` is the one from here on.
    pub fn vault_changed(&self, epoch: u64) {
        if let Ok(mut shelf) = self.0.lock() {
            *shelf = Shelf {
                epoch,
                chats: HashMap::new(),
            };
        }
    }
}

/// A reply being written ([`Unanswered::replying`]).
pub struct Replying<'a> {
    shelf: &'a Unanswered,
    chat: InChat,
}

impl Drop for Replying<'_> {
    fn drop(&mut self) {
        self.shelf.ended_at(self.chat, Utc::now());
    }
}

/// How many answers' links are held at once. The oldest go first.
const MOST_ANSWERS: usize = 200;

/// The web pages under answers given since PM opened, and what PM searched for where it chose to.
/// Brave's terms allow no storing of what a search found beyond "transient storage", so the database
/// gets none of it (`retrieval::without_web_results`) and this is the only place a title or an address
/// stays. Never written anywhere. A chat's go when it is deleted, and all go when the vault closes.
#[derive(Default)]
pub struct Links(Mutex<LinkShelf>);

#[derive(Default)]
struct LinkShelf {
    /// The store (`AppState::store_epoch`) the answers below are of.
    epoch: u64,
    /// By message id, which only ever grows, so the first is the oldest.
    answers: BTreeMap<i64, Answer>,
}

struct Answer {
    conversation_id: i64,
    /// The web sources, each with its place in the answer's list.
    pages: Vec<(usize, Citation)>,
    /// For an answer PM searched by itself.
    searched: Option<OwnSearch>,
}

impl Links {
    /// Hold the web sources of the answer just written, and what PM searched for by itself. Not once
    /// its vault has closed.
    pub fn keep(
        &self,
        chat: InChat,
        message_id: i64,
        citations: &[Citation],
        searched: Option<OwnSearch>,
    ) {
        let pages: Vec<_> = citations
            .iter()
            .enumerate()
            .filter(|(_, source)| matches!(source, Citation::Web { .. }))
            .map(|(at, source)| (at, source.clone()))
            .collect();
        let Ok(mut shelf) = self.0.lock() else { return };
        if shelf.epoch != chat.epoch || (pages.is_empty() && searched.is_none()) {
            return;
        }
        let answer = Answer {
            conversation_id: chat.conversation_id,
            pages,
            searched,
        };
        shelf.answers.insert(message_id, answer);
        while shelf.answers.len() > MOST_ANSWERS {
            shelf.answers.pop_first();
        }
    }

    /// Put the pages still held back over the stored ones of one answer.
    pub fn restore(&self, epoch: u64, message_id: i64, citations: &mut [Citation]) {
        let Ok(shelf) = self.0.lock() else { return };
        let Some(answer) = shelf.answers.get(&message_id) else {
            return;
        };
        if shelf.epoch != epoch {
            return;
        }
        for (at, page) in &answer.pages {
            if let Some(stored @ Citation::Web { .. }) = citations.get_mut(*at) {
                *stored = page.clone();
            }
        }
    }

    /// The line about PM's own search under one answer, while it is held.
    pub fn searched(&self, epoch: u64, message_id: i64) -> Option<String> {
        let shelf = self.0.lock().ok()?;
        (shelf.epoch == epoch)
            .then(|| {
                Some(
                    shelf
                        .answers
                        .get(&message_id)?
                        .searched
                        .as_ref()?
                        .line
                        .clone(),
                )
            })
            .flatten()
    }

    /// What PM last searched for by itself for one of these answers, given newest first.
    pub fn last_words(&self, epoch: u64, answers: &[i64]) -> Option<String> {
        let shelf = self.0.lock().ok()?;
        if shelf.epoch != epoch {
            return None;
        }
        let own = |id| shelf.answers.get(id)?.searched.as_ref();
        answers.iter().find_map(own).map(|own| own.words.clone())
    }

    /// The chat is gone.
    pub fn forget(&self, conversation_id: i64) {
        if let Ok(mut shelf) = self.0.lock() {
            shelf
                .answers
                .retain(|_, answer| answer.conversation_id != conversation_id);
        }
    }

    /// The store closed or another opened: `epoch` is the one from here on.
    pub fn vault_changed(&self, epoch: u64) {
        if let Ok(mut shelf) = self.0.lock() {
            *shelf = LinkShelf {
                epoch,
                answers: BTreeMap::new(),
            };
        }
    }
}

/// A page Brave found, cleaned and cut.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Page {
    title: String,
    url: String,
    excerpt: String,
}

/// What a search brought back: at least one page.
#[derive(Clone, Debug)]
pub struct Found {
    pages: Vec<Page>,
    /// The message was longer than Brave takes ([`SHORTENED`]).
    pub shortened: bool,
}

impl Found {
    /// The pages as sources, to go AFTER the person's own files, which keep their ranking and numbers.
    ///
    /// The ids are stand-ins, below zero so that they can't be a row's, and different for every page, so
    /// that each is a source of its own. Nothing may store them (`RetrievedChunk::is_web`).
    pub fn into_chunks(self, fetched_at: &str) -> Vec<RetrievedChunk> {
        (1i64..)
            .zip(self.pages)
            .map(|(n, page)| RetrievedChunk {
                chunk_id: -n,
                document_id: -n,
                title: page.title,
                source_path: Some(page.url),
                vault_path: String::new(),
                heading: None,
                content: page.excerpt,
                ordinal: 0,
                source_type: Some(SOURCE_TYPE_WEB.to_string()),
                chat_turn_id: None,
                chunk_at: Some(fetched_at.to_string()),
                conversation_id: None,
                summary_only: false,
                replaced_by: None,
                written_by: crate::written_by::WrittenBy::NotKnown,
            })
            .collect()
    }
}

impl Search {
    /// Ask Brave for `query`.
    pub async fn run(self, query: Query) -> std::result::Result<Found, Trouble> {
        let Query {
            words, shortened, ..
        } = query;
        let mut token = reqwest::header::HeaderValue::from_str(self.key.expose())
            .map_err(|_| Trouble::KeyRefused)?;
        token.set_sensitive(true);
        let response = HTTP
            .post(&self.url)
            .header("X-Subscription-Token", token)
            .timeout(self.deadline)
            // `ALL`: Brave would assume the United States, and the person's country isn't sent.
            // `text_decorations` marks the matching words with tags unless it is off. Not said here:
            // `extra_snippets`, which is on by itself for a plan that has it.
            .json(&json!({
                "q": words,
                "count": MAX_PAGES,
                "country": "ALL",
                "text_decorations": false,
            }))
            .send()
            .await?;
        let status = response.status();
        let body = read_capped(response).await;
        if !status.is_success() {
            let code = body.as_deref().map(error_code).unwrap_or_default();
            return Err(Trouble::of_refusal(status.as_u16(), &code));
        }
        // It has the message by now, whatever becomes of the rest of its answer.
        let body = body.map_err(|trouble| match trouble {
            Trouble::Unreachable | Trouble::TooSlow => Trouble::CutShort,
            other => other,
        })?;
        Ok(Found {
            pages: pages_of(&body)?,
            shortened,
        })
    }
}

/// What is searched for: the message, or as much of its beginning as Brave takes, ending where a word
/// does. Never anything that isn't in the message. PURE.
fn query_of(typed: &str) -> (&str, bool) {
    let typed = typed.trim();
    let hard = typed
        .char_indices()
        .nth(MAX_QUERY_CHARS)
        .map_or(typed.len(), |(at, _)| at);
    // `split_whitespace` gives slices of `typed`, so where one ends is its address less the text's.
    let last_word = typed
        .split_whitespace()
        .nth(MAX_QUERY_WORDS - 1)
        .map_or(typed.len(), |w| {
            w.as_ptr() as usize - typed.as_ptr() as usize + w.len()
        });
    let end = if last_word <= hard {
        last_word
    } else {
        whole_words(&typed[..hard])
    };
    let query = typed[..end].trim_end();
    (query, query.len() < typed.len())
}

/// Where to end `head` so that its last word is whole. A script without spaces has no such place, or
/// only one far too early: then all of it.
fn whole_words(head: &str) -> usize {
    head.rfind(char::is_whitespace)
        .filter(|at| *at >= head.len() / 2)
        .unwrap_or(head.len())
}

/// The body, read only up to the cap. A length header is a hint; what arrives is what is counted.
async fn read_capped(response: reqwest::Response) -> std::result::Result<Vec<u8>, Trouble> {
    if response
        .content_length()
        .is_some_and(|n| n > MAX_ANSWER_BYTES as u64)
    {
        return Err(Trouble::Unreadable);
    }
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(part) = stream.next().await {
        let part = part?;
        if body.len() + part.len() > MAX_ANSWER_BYTES {
            return Err(Trouble::Unreadable);
        }
        body.extend_from_slice(&part);
    }
    Ok(body)
}

/// Brave's code for a refusal (`error.code`), or nothing when the body isn't its JSON.
fn error_code(body: &[u8]) -> String {
    serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|v| v["error"]["code"].as_str().map(str::to_string))
        .unwrap_or_default()
}

/// The pages in an answer: the first few that are usable, each address once. An entry PM can't use is
/// passed over; an answer in no known shape is [`Trouble::Unreadable`]. PURE.
fn pages_of(body: &[u8]) -> std::result::Result<Vec<Page>, Trouble> {
    let answer: Value = serde_json::from_slice(body).map_err(|_| Trouble::Unreadable)?;
    let answer = answer.as_object().ok_or(Trouble::Unreadable)?;
    // Brave leaves `web` out when it found no page.
    let Some(web) = answer.get("web").filter(|web| !web.is_null()) else {
        return Err(Trouble::NothingFound);
    };
    let results = web["results"].as_array().ok_or(Trouble::Unreadable)?;
    let mut pages: Vec<Page> = Vec::new();
    for page in results.iter().filter_map(page_of) {
        if pages.len() == MAX_PAGES {
            break;
        }
        if !pages.iter().any(|p| p.url == page.url) {
            pages.push(page);
        }
    }
    if pages.is_empty() {
        return Err(Trouble::NothingFound);
    }
    Ok(pages)
}

/// One result, or `None` when it has no address PM would link to, or nothing to read.
fn page_of(result: &Value) -> Option<Page> {
    let (url, host) = safe_link(result["url"].as_str()?)?;
    let title = cut(
        &plain(result["title"].as_str().unwrap_or_default()),
        MAX_TITLE_CHARS,
    );
    // The description, then the further excerpts a plan may include.
    let mut excerpts: Vec<String> = Vec::new();
    let further = result["extra_snippets"].as_array();
    for text in std::iter::once(&result["description"]).chain(further.into_iter().flatten()) {
        let text = plain(text.as_str().unwrap_or_default());
        if !text.is_empty() && !excerpts.contains(&text) {
            excerpts.push(text);
        }
    }
    if excerpts.is_empty() {
        return None;
    }
    Some(Page {
        title: if title.is_empty() { host } else { title },
        url,
        excerpt: cut(&excerpts.join(" … "), MAX_EXCERPT_CHARS),
    })
}

/// An address PM will show as a link, and its host: an ordinary web address, with no user name or
/// password in it (`https://bank.example@evil.example` reads as the bank). Written back by the parser,
/// so a host in another script is shown in its ASCII form.
fn safe_link(raw: &str) -> Option<(String, String)> {
    let url = reqwest::Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let host = url.host_str()?.to_string();
    let url = String::from(url);
    (url.len() <= MAX_URL_CHARS).then_some((url, host))
}

/// A page's words as one line of plain text: the character references an answer can hold read out,
/// invisible characters gone (they can hide text or turn it around), and every control character and run
/// of space made one space, so a page can't lay out lines of its own in the prompt. The `[n]` markers
/// are defused where every source's are (`retrieval::grounding_sources`).
pub(crate) fn plain(text: &str) -> String {
    let text = text
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&nbsp;", " ")
        // Last, or what it uncovers would be read a second time.
        .replace("&amp;", "&");
    let visible: String = text
        .chars()
        .filter(|c| !crate::made_by::is_invisible(*c))
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    visible.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `text` in at most `max` characters: up to the end of a sentence if one ends in the second half, else
/// up to the end of a word.
fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    // One short, for the "…".
    let head: String = text.chars().take(max - 1).collect();
    let sentence = head
        .char_indices()
        .rev()
        .find(|(at, c)| {
            matches!(c, '。' | '！' | '？')
                || (matches!(c, '.' | '!' | '?') && head[at + 1..].starts_with(' '))
        })
        .map(|(at, c)| at + c.len_utf8())
        .filter(|end| *end >= head.len() / 2);
    match sentence {
        Some(end) => head[..end].to_string(),
        None => format!("{}…", head[..whole_words(&head)].trim_end()),
    }
}

/// Whether a pasted key is the right shape to keep: 20 to 300 visible ASCII characters, and not one
/// that is plainly another company's (`sk-` is OpenAI's, OpenRouter's and Anthropic's, `sk_` ElevenLabs',
/// `AIza` Google's), which would hand that key to Brave. No prefix is required: Brave documents none. PURE.
pub(crate) fn well_formed(key: &str) -> bool {
    let key = key.trim();
    (20..=300).contains(&key.len())
        && key.chars().all(|c| c.is_ascii_graphic())
        && !key.starts_with("sk-")
        && !key.starts_with("sk_")
        && !key.starts_with("AIza")
}

#[cfg(test)]
#[path = "websearch_tests.rs"]
pub(crate) mod tests;
