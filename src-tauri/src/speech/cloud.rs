// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Speech to words on the internet, for somebody whose computer is too slow for the model or who would
//! rather not download it. **Off until the user chooses it**: then what they say leaves this computer, for
//! the one company they chose, and Settings and the "Listening" sign say so.
//!
//! [`Pieces`] records and sends what was said when a piece of it is done, so the words come after the user
//! stops. [`Live`] sends the sound as it comes and gets words back at once, which only a company's own key
//! allows. Both ask the daily limit (`llm_gateway::speech_call`) and both book what they cost.

use std::collections::VecDeque;
use std::future::Future;
use std::pin::Pin;
use std::sync::mpsc::{Receiver, RecvTimeoutError, TryRecvError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::dictation::Listener;
use super::line::{Event, Line, News, Protocol, Tokens};
use super::pauses::Pauses;
use super::resample::Resampler;
use super::spread::spread;
use super::{Heard, Passage, Trouble, Word, SAMPLE_RATE};
use crate::error::{Billing, Error, FailureClass};
use crate::llm_gateway::{speech_call, CallMeta, CloudProvider, Provider};
use crate::openrouter::{self, Completion, Usage};
use crate::secret::Secret;
use crate::{elevenlabs_speech, openai_speech};

/// Who turns speech into words. Stored in `voice.json`, so for this computer alone.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum By {
    /// The model on this computer.
    #[default]
    Here,
    OpenRouter,
    OpenAi,
    ElevenLabs,
}

impl By {
    /// A stored word this PM doesn't know is this computer: speech never leaves by accident.
    pub fn from_setting(word: Option<&str>) -> Self {
        match word {
            Some("openrouter") => Self::OpenRouter,
            Some("openai") => Self::OpenAi,
            Some("elevenlabs") => Self::ElevenLabs,
            _ => Self::Here,
        }
    }

    pub fn as_str(self) -> &'static str {
        self.company().map_or("here", CloudProvider::as_str)
    }

    pub fn company(self) -> Option<CloudProvider> {
        match self {
            Self::Here => None,
            Self::OpenRouter => Some(CloudProvider::OpenRouter),
            Self::OpenAi => Some(CloudProvider::OpenAi),
            Self::ElevenLabs => Some(CloudProvider::ElevenLabs),
        }
    }

    /// How a company gives words while somebody still speaks. The others hear a recording.
    pub fn live(self) -> Option<&'static Protocol> {
        match self {
            Self::Here | Self::OpenRouter => None,
            Self::OpenAi => Some(&openai_speech::LIVE),
            Self::ElevenLabs => Some(&elevenlabs_speech::LIVE),
        }
    }
}

/// What one request, or one line, cost: for the usage log.
pub struct Bill {
    pub model: String,
    pub usage: Usage,
    pub meta: CallMeta,
}

/// Puts a [`Bill`] in the log.
pub type Book = Arc<dyn Fn(Bill) + Send + Sync>;

pub(super) fn bill(provider: CloudProvider, model: &str, usage: Usage, took: Duration) -> Bill {
    Bill {
        model: model.to_owned(),
        usage,
        meta: CallMeta {
            provider: Provider::Cloud,
            latency_ms: took.as_millis() as u64,
            fallback: None,
            displaced_local_model: None,
            cloud_provider: Some(provider),
        },
    }
}

// ---- A piece at a time ----------------------------------------------------------------------------

/// What a company heard in a recording, and the same once more in its words when it says when each was said.
#[derive(Debug, Default)]
struct Answer {
    text: String,
    words: Vec<Word>,
}

type Words = Pin<Box<dyn Future<Output = Result<Answer, Trouble>> + Send>>;
/// Turns a WAV file, and how many seconds it lasts, into words.
type Send1 = Arc<dyn Fn(Vec<u8>, f64) -> Words + Send + Sync>;

/// How a piece reaches the company the user chose.
#[derive(Clone)]
pub struct Way {
    pub by: CloudProvider,
    pub key: Secret,
    /// OpenRouter's name for it. The others have one model for recordings.
    pub model: String,
    /// Two letters, or `None` for whichever it hears.
    pub language: Option<String>,
    /// Whether it is still the user's choice. Asked before each time something is sent, because a recording
    /// goes on for hours. It may read the disk.
    pub still: Still,
}

pub type Still = Arc<dyn Fn() -> bool + Send + Sync>;

impl Way {
    fn sender(self, book: Book) -> Send1 {
        let way = Arc::new(self);
        Arc::new(move |wav, seconds| {
            let (way, book) = (way.clone(), book.clone());
            Box::pin(async move {
                let mut tries = 0;
                loop {
                    tries += 1;
                    let still = way.still.clone();
                    let still =
                        crate::blocking::spawn_blocking_result("voice", move || Ok(still()));
                    if !still.await.unwrap_or(false) {
                        return Err(Trouble::Unpaid(format!(
                            "PM no longer sends your voice to {}.",
                            way.by.display_name()
                        )));
                    }
                    match way.once(&wav, seconds, &book).await {
                        Ok(words) => return Ok(words),
                        Err(e) if tries < 3 && may_ask_again(&e) => {
                            tokio::time::sleep(Duration::from_secs(2 * tries)).await;
                        }
                        Err(e) => return Err(said(way.by, &e)),
                    }
                }
            })
        })
    }

    async fn once(&self, wav: &[u8], seconds: f64, book: &Book) -> crate::error::Result<Answer> {
        let began = Instant::now();
        let (key, language) = (self.key.expose(), self.language.as_deref());
        let mut words = Vec::new();
        let answer: Completion = match self.by {
            CloudProvider::OpenAi => {
                speech_call(
                    self.by,
                    openai_speech::FILES_MODEL,
                    openai_speech::transcribe(key, wav, seconds, language),
                )
                .await?
            }
            CloudProvider::ElevenLabs => {
                let (answer, its_words) = speech_call(
                    self.by,
                    elevenlabs_speech::FILES_MODEL,
                    elevenlabs_speech::transcribe(key, wav, seconds, language),
                )
                .await?;
                words = its_words;
                answer
            }
            _ => {
                speech_call(
                    self.by,
                    &self.model,
                    openrouter::transcribe(key, &self.model, wav, language),
                )
                .await?
            }
        };
        let model = answer.model.as_deref().unwrap_or(&self.model);
        book(bill(self.by, model, answer.usage, began.elapsed()));
        Ok(Answer {
            text: answer.text,
            words,
        })
    }
}

/// Only what surely cost nothing is asked again (I-41), and only what a moment may cure.
pub(super) fn may_ask_again(e: &Error) -> bool {
    e.provider_failure().is_some_and(|f| {
        f.billing != Billing::MaybeBilled
            && matches!(
                f.class,
                FailureClass::Busy | FailureClass::RateLimited | FailureClass::Other
            )
    })
}

/// A failure, for somebody who was speaking.
pub(crate) fn said(by: CloudProvider, e: &Error) -> Trouble {
    let company = by.display_name();
    let Some(f) = e.provider_failure() else {
        return Trouble::Other(e.to_string());
    };
    let why = match f.class {
        FailureClass::Other if f.billing == Billing::NeverLeft => {
            format!("PM couldn't reach {company}. Check your internet connection.")
        }
        // Its key and its model have no page but Voice, and its own words say so.
        _ if by == CloudProvider::ElevenLabs => f.message.clone(),
        // PM chose the model here, so it isn't gone: the key's project doesn't have it.
        FailureClass::ModelGone if by == CloudProvider::OpenAi => {
            "Your OpenAI key can't use OpenAI's speech model. Allow it for the key's project at \
             platform.openai.com, or choose another way in Settings, under Voice."
                .into()
        }
        FailureClass::ModelGone => {
            format!("{company} no longer offers this speech model. Choose another one in Settings, under Voice.")
        }
        FailureClass::KeyBad if by == CloudProvider::OpenAi => {
            "OpenAI doesn't accept your key for speech: it is wrong, or it isn't allowed to use audio. \
             Look at it in Settings, under AI & Models."
                .into()
        }
        FailureClass::KeyBad => {
            format!("{company} doesn't accept your key. Look at it in Settings, under AI & Models.")
        }
        _ => f.message.clone(),
    };
    if f.billing == Billing::MaybeBilled {
        Trouble::Other(why)
    } else {
        Trouble::Unpaid(why)
    }
}

/// A piece is sent at the first pause after this many samples, and without one after so many more.
/// Two minutes are quick to answer; five are far below what each service takes.
const ENOUGH: usize = 120 * SAMPLE_RATE;
const MOST: usize = 300 * SAMPLE_RATE;
/// The same where PM has to guess when each word was said ([`spread`]): the shorter, the better the guess.
const ENOUGH_TO_GUESS: usize = 20 * SAMPLE_RATE;
const MOST_TO_GUESS: usize = 45 * SAMPLE_RATE;
/// A pause long enough to cut in, in seconds. Halfway to the most a [`GAP`] will do.
const CUT_IN: f64 = 0.5;

/// Records, and sends each piece when it is done. Nothing in it is ever written to the disk.
pub struct Pieces {
    send: Send1,
    /// Where the piece begins, in samples since the first.
    from: usize,
    piece: Vec<i16>,
    pauses: Pauses,
    under_way: VecDeque<Sent>,
    /// What was sent and never came back as words, and the first reason why.
    unsent: Vec<i16>,
    trouble: Option<Trouble>,
    /// Never more than one under way, for sound that waits by itself: a piece that fails then takes no
    /// other with it that was paid for.
    one_by_one: bool,
    /// Whether the words need times.
    timed: bool,
    enough: usize,
    most: usize,
}

/// A piece that is under way. The sound stays until its words are there.
struct Sent {
    passage: Passage,
    sound: Vec<i16>,
    words: Receiver<Result<Answer, Trouble>>,
}

impl Pieces {
    pub fn new(way: Way, book: Book) -> Self {
        Self::with(way.sender(book))
    }

    /// For a recording, whose sound is kept until it is written down. `timed` when somebody asks who said
    /// which words.
    pub fn one_by_one(way: Way, book: Book, timed: bool) -> Self {
        let tells = way.by == CloudProvider::ElevenLabs;
        let pieces = Self {
            one_by_one: true,
            timed,
            ..Self::new(way, book)
        };
        if timed && !tells {
            pieces.in_short()
        } else {
            pieces
        }
    }

    fn in_short(self) -> Self {
        Self {
            enough: ENOUGH_TO_GUESS,
            most: MOST_TO_GUESS,
            ..self
        }
    }

    fn with(send: Send1) -> Self {
        Self {
            send,
            from: 0,
            piece: Vec::new(),
            pauses: Pauses::default(),
            under_way: VecDeque::new(),
            unsent: Vec::new(),
            trouble: None,
            one_by_one: false,
            timed: false,
            enough: ENOUGH,
            most: MOST,
        }
    }

    /// Send what there is, if anything was said in it.
    fn cut(&mut self) {
        let sound = std::mem::take(&mut self.piece);
        let from = self.from;
        self.from += sound.len();
        let spoken = self.pauses.spoken();
        self.pauses.forget();
        if !spoken {
            return;
        }
        let seconds = |samples: usize| samples as f64 / SAMPLE_RATE as f64;
        let passage = Passage {
            start: seconds(from),
            end: seconds(self.from),
            ..Passage::default()
        };
        let answer = (self.send)(wav(&sound), seconds(sound.len()));
        let (give, words) = std::sync::mpsc::channel();
        tauri::async_runtime::spawn(async move {
            let _ = give.send(answer.await);
        });
        self.under_way.push_back(Sent {
            passage,
            sound,
            words,
        });
    }

    /// The words that have come, in the order they were said.
    fn come(&mut self) -> Result<Heard, Trouble> {
        self.answers(|words| match words.try_recv() {
            Ok(answer) => Some(answer),
            Err(TryRecvError::Empty) => None,
            Err(TryRecvError::Disconnected) => Some(Err(Trouble::Lost)),
        })
    }

    /// All that are under way, however long they take.
    fn all(&mut self) -> Result<Heard, Trouble> {
        self.answers(|words| Some(words.recv().unwrap_or(Err(Trouble::Lost))))
    }

    /// `take` each answer until it gives none. A piece that fails takes no other with it: the words of the
    /// others are told first, and why it failed is there for [`Listener::trouble`].
    fn answers(
        &mut self,
        take: impl Fn(&Receiver<Result<Answer, Trouble>>) -> Option<Result<Answer, Trouble>>,
    ) -> Result<Heard, Trouble> {
        let mut heard = Heard::default();
        while let Some(answer) = self.under_way.front().and_then(|sent| take(&sent.words)) {
            let Some(mut sent) = self.under_way.pop_front() else {
                break;
            };
            match answer {
                Ok(Answer { text, words }) => {
                    let mut passage = sent.passage;
                    text.trim().clone_into(&mut passage.text);
                    if self.timed {
                        passage.guessed = words.is_empty();
                        passage.words = match passage.guessed {
                            true => spread(&passage.text, &sent.sound),
                            false => words,
                        };
                        passage.words.iter_mut().for_each(|w| w.1 += passage.start);
                    }
                    if !passage.text.is_empty() {
                        heard.done.push(passage);
                    }
                }
                Err(trouble) => {
                    self.unsent.append(&mut sent.sound);
                    self.trouble.get_or_insert(trouble);
                }
            }
        }
        if heard.done.is_empty() {
            return self.trouble.take().map_or(Ok(heard), Err);
        }
        Ok(heard)
    }
}

impl Listener for Pieces {
    fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
        self.piece.extend_from_slice(sound);
        self.pauses.take(sound);
        let long = self.piece.len() >= (self.enough + self.most) / 2;
        let pause = if long { GAP } else { CUT_IN };
        let done = self.piece.len() >= self.enough && self.pauses.quiet_for() >= pause;
        if done || self.piece.len() >= self.most {
            self.cut();
        }
        if self.one_by_one {
            self.all()
        } else {
            self.come()
        }
    }

    fn finish(&mut self) -> Result<Heard, Trouble> {
        self.cut();
        self.all()
    }

    fn speaking(&self) -> bool {
        self.pauses.quiet_for() < 1.0
    }

    fn waits(&self) -> bool {
        true
    }

    fn trouble(&mut self) -> Option<Trouble> {
        self.trouble.take()
    }

    fn unsent(&mut self) -> Vec<i16> {
        let mut unsent = std::mem::take(&mut self.unsent);
        for sent in self.under_way.drain(..) {
            unsent.extend(sent.sound);
        }
        unsent.append(&mut self.piece);
        unsent
    }
}

/// `sound` as a WAV file, which every service reads.
pub fn wav(sound: &[i16]) -> Vec<u8> {
    let mut file = wav_head(sound.len());
    file.extend(sound.iter().flat_map(|s| s.to_le_bytes()));
    file
}

/// What a WAV file with this many samples begins with.
pub fn wav_head(samples: usize) -> Vec<u8> {
    let bytes = (samples * 2) as u32;
    let rate = SAMPLE_RATE as u32;
    let mut file = Vec::with_capacity(44);
    file.extend_from_slice(b"RIFF");
    file.extend_from_slice(&(36 + bytes).to_le_bytes());
    file.extend_from_slice(b"WAVEfmt ");
    file.extend_from_slice(&16u32.to_le_bytes());
    for half in [1u16, 1] {
        file.extend_from_slice(&half.to_le_bytes());
    }
    file.extend_from_slice(&rate.to_le_bytes());
    file.extend_from_slice(&(rate * 2).to_le_bytes());
    for half in [2u16, 16] {
        file.extend_from_slice(&half.to_le_bytes());
    }
    file.extend_from_slice(b"data");
    file.extend_from_slice(&bytes.to_le_bytes());
    file
}

// ---- While somebody speaks ------------------------------------------------------------------------

/// A passage ends at a pause this long, in seconds: as the model on this computer does it.
const PASSAGE_ENDS: f64 = 1.2;
/// A passage without a pause ends all the same once it lasts as long as [`Protocol::longest`]: at the next gap
/// this long, in seconds, so that no word is cut in two, or after this many samples more without one.
const GAP: f64 = 0.2;
const NO_GAP: usize = 5 * SAMPLE_RATE;
/// Less than this is too little to be a passage: ElevenLabs wants three tenths of a second, OpenAI one.
const SHORTEST: usize = 3 * SAMPLE_RATE / 10;
/// How long the last words may take once the microphone is closed.
const LAST_WORDS: Duration = Duration::from_secs(15);

/// A passage as the company tells it.
#[derive(Default)]
struct Item {
    id: String,
    text: String,
    whole: bool,
}

/// What the company has said so far, apart from the line it came over.
#[derive(Default)]
struct Told {
    items: VecDeque<Item>,
    /// Passages that were closed and whose last word hasn't come.
    open: usize,
    /// Where PM closed each passage whose words haven't been given on, in seconds, and where the last one
    /// that were ended.
    closed: VecDeque<f64>,
    from: f64,
    /// Seconds of sound it says it has charged for, and the words' tokens when it counts those.
    seconds: f64,
    tokens: Tokens,
}

impl Told {
    /// The passage with this name that isn't whole yet, or a new one.
    fn item(&mut self, id: String) -> &mut Item {
        let at = self
            .items
            .iter()
            .position(|i| !i.whole && i.id == id)
            .unwrap_or_else(|| {
                self.items.push_back(Item {
                    id,
                    ..Item::default()
                });
                self.items.len() - 1
            });
        &mut self.items[at]
    }

    fn take(&mut self, event: Event) {
        match event {
            Event::Ready => {}
            Event::Begun { id } => {
                self.item(id);
            }
            Event::More { id, text } => self.item(id).text.push_str(&text),
            Event::SoFar { id, text } => self.item(id).text = text,
            Event::Whole {
                id,
                text,
                seconds,
                tokens,
            } => {
                let item = self.item(id);
                if let Some(text) = text {
                    item.text = text;
                }
                item.whole = true;
                self.open = self.open.saturating_sub(1);
                self.seconds += seconds;
                let add = |sum: &mut Option<i64>, more: Option<i64>| {
                    if let Some(more) = more {
                        *sum = Some(sum.unwrap_or(0) + more);
                    }
                };
                add(&mut self.tokens.0, tokens.0);
                add(&mut self.tokens.1, tokens.1);
            }
            Event::Empty => {
                self.open = self.open.saturating_sub(1);
                // The first one that has no words: its sound goes with the passage after it.
                if let Some(last) = self.closed.len().checked_sub(1) {
                    self.closed.remove(self.items.len().min(last));
                }
            }
        }
    }

    /// PM closed the passage that ends `at` so many seconds.
    fn close(&mut self, at: f64) {
        self.open += 1;
        self.closed.push_back(at);
    }

    /// The passages that are whole, in order, and the words after them. `at` is where the sound is by now, which
    /// is later than where they were said.
    fn heard(&mut self, at: f64) -> Heard {
        let mut heard = Heard::default();
        while self.items.front().is_some_and(|i| i.whole) {
            let text = self.items.pop_front().expect("there is one").text;
            let text = text.trim();
            // A company may end one by itself.
            let end = self.closed.pop_front().unwrap_or(at);
            let start = std::mem::replace(&mut self.from, end);
            if !text.is_empty() {
                heard.done.push(Passage {
                    text: text.to_owned(),
                    start,
                    end,
                    ..Passage::default()
                });
            }
        }
        let rest: Vec<&str> = self.items.iter().map(|i| i.text.trim()).collect();
        heard.text = rest.join(" ").trim().to_owned();
        heard
    }
}

/// A company's live words. Dropping it hangs up, and books what was sent.
pub struct Live {
    line: Line,
    told: Told,
    to: Resampler,
    pauses: Pauses,
    /// Samples since the last passage ended, and since the first.
    passage: usize,
    all: usize,
    began: Instant,
    book: Book,
}

impl Live {
    /// Open the line. **Blocking**, for as long as the company takes to answer.
    pub fn open(
        protocol: &'static Protocol,
        key: &Secret,
        language: Option<&str>,
        book: Book,
    ) -> Result<Self, Trouble> {
        let call = speech_call(
            protocol.by,
            protocol.model,
            Line::open(protocol, key.expose(), language),
        );
        let line = tauri::async_runtime::block_on(call).map_err(|e| said(protocol.by, &e))?;
        Ok(Self::on(line, book))
    }

    fn on(line: Line, book: Book) -> Self {
        Self {
            to: Resampler::to(SAMPLE_RATE as u32, line.protocol.rate, 1),
            line,
            told: Told::default(),
            pauses: Pauses::default(),
            passage: 0,
            all: 0,
            began: Instant::now(),
            book,
        }
    }

    fn close_passage(&mut self) -> Result<(), Trouble> {
        if self.passage < SHORTEST {
            return Ok(());
        }
        let closed = self.line.close_passage();
        self.or_why(closed)?;
        self.told.close(self.all as f64 / SAMPLE_RATE as f64);
        self.passage = 0;
        self.pauses.forget();
        Ok(())
    }

    fn take(&mut self, news: News) -> Result<(), Trouble> {
        match news {
            News::Event(event) => {
                self.told.take(event);
                Ok(())
            }
            News::Over(e) => Err(self.wrong(&e)),
        }
    }

    fn heard(&mut self) -> Heard {
        self.told.heard(self.all as f64 / SAMPLE_RATE as f64)
    }

    /// What the company has said since the last time.
    fn take_news(&mut self) -> Result<(), Trouble> {
        while let Ok(news) = self.line.news.try_recv() {
            self.take(news)?;
        }
        Ok(())
    }

    /// A line that is closed doesn't know why. The company said it before it hung up.
    fn or_why(&mut self, sent: crate::error::Result<()>) -> Result<(), Trouble> {
        match sent {
            Ok(()) => Ok(()),
            Err(e) => self.take_news().and(Err(self.wrong(&e))),
        }
    }

    fn wrong(&self, e: &Error) -> Trouble {
        said(self.line.protocol.by, e)
    }
}

impl Listener for Live {
    fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
        self.pauses.take(sound);
        let mut out = Vec::with_capacity(sound.len() * 3 / 2 + 2);
        self.to
            .take(sound.iter().map(|s| f32::from(*s) / 32_768.0), &mut out);
        // In tenths of a second, so that what waits for a slow line can be counted.
        for piece in out.chunks(self.line.protocol.rate as usize / 10) {
            let sent = self.line.sound(piece);
            self.or_why(sent)?;
        }
        self.passage += sound.len();
        self.all += sound.len();
        let quiet = self.pauses.quiet_for();
        let pause = self.pauses.spoken() && quiet >= PASSAGE_ENDS;
        let longest = self.line.protocol.longest * SAMPLE_RATE;
        let gap = self.passage >= longest && quiet >= GAP;
        if pause || gap || self.passage >= longest + NO_GAP {
            self.close_passage()?;
        }
        self.take_news()?;
        Ok(self.heard())
    }

    fn finish(&mut self) -> Result<Heard, Trouble> {
        self.close_passage()?;
        let until = Instant::now() + LAST_WORDS;
        while self.told.open > 0 {
            match self
                .line
                .news
                .recv_timeout(until.saturating_duration_since(Instant::now()))
            {
                Ok(news) => self.take(news)?,
                // What has come is better than nothing.
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => return Err(Trouble::Lost),
            }
            if Instant::now() >= until {
                break;
            }
        }
        for item in &mut self.told.items {
            item.whole = true;
        }
        Ok(self.heard())
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        if self.all == 0 {
            return;
        }
        // What the company didn't account for was sent all the same.
        let sent = self.all as f64 / SAMPLE_RATE as f64;
        let protocol = self.line.protocol;
        let usage = (protocol.usage)(self.told.seconds.max(sent), self.told.tokens);
        (self.book)(bill(
            protocol.by,
            protocol.model,
            usage,
            self.began.elapsed(),
        ));
    }
}

#[cfg(test)]
#[path = "cloud_tests.rs"]
mod tests;
