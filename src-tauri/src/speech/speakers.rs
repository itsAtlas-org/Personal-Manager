// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who said which words of a meeting, as far as sound tells it.
//!
//! There are two ways to know, and each works without the other:
//! - **The two sides of a call.** What the microphone heard is the user, and what the computer played is the
//!   others. PM notes how loud each side was ([`Sides`]) before the two become one sound, so this is known
//!   while somebody still speaks.
//! - **The voices.** Once the meeting is over, a model on this computer (`sidecar/pm_speakers.py`) says for
//!   each moment how likely each of up to eight voices is speaking ([`Chances`]). It hears that somebody else
//!   speaks, and not who.
//!
//! Nothing of a voice is kept: what is left of all this is the word beside the text, "You" or "Speaker 2".

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};

use super::recorder::Voices;
use super::{catalogue, Passage, Word, SAMPLE_RATE};
use crate::app_language::{say, say_with};
use crate::error::Error;
use crate::sidecar::SidecarManager;

/// How long a stretch is whose loudness is noted, in samples, and how many there are in a second.
pub const SLOT: usize = SAMPLE_RATE / 10;
const SLOTS: f64 = 10.0;

/// How loud the microphone and the computer were in one [`SLOT`], in decibels above silence. As they went into
/// the recording: a microphone that was turned down is quieter here too.
pub type Loud = [u8; 2];

/// The loudest there can be: a sample is one of 65,536 steps.
const LOUDEST: f64 = 96.0;
/// The computer plays something from here on, 40 decibels below the loudest.
const PLAYS: u8 = 56;
/// It is a call once it has played for so many slots, and for one in [`RARELY`] of all there were: a "ding" is
/// none, nor are those of a long meeting taken together.
const CALL: usize = 20;
const RARELY: usize = 100;
/// The other side is only taken for the one that speaks when it is this much louder, in decibels.
const SURELY: f64 = 6.0;

/// Adds up samples until a slot is full.
#[derive(Default)]
pub struct Meter {
    own: f64,
    played: f64,
    samples: usize,
}

impl Meter {
    /// Take in one sample of the recording, and how much of it was played. A slot, once it is full.
    pub fn take(&mut self, whole: i16, played: i16) -> Option<Loud> {
        let of_one = |s: i32| (f64::from(s) / 32_768.0).powi(2);
        self.own += of_one(i32::from(whole) - i32::from(played));
        self.played += of_one(i32::from(played));
        self.samples += 1;
        (self.samples == SLOT).then(|| self.slot())
    }

    /// What there is of one, at the end of the recording.
    pub fn rest(&mut self) -> Option<Loud> {
        (self.samples > 0).then(|| self.slot())
    }

    fn slot(&mut self) -> Loud {
        let all = std::mem::take(self);
        let loud = |sum: f64| {
            let decibels = 10.0 * (sum / all.samples as f64).log10() + LOUDEST;
            decibels.round().clamp(0.0, LOUDEST) as u8
        };
        [loud(all.own), loud(all.played)]
    }
}

/// How loud both sides of a recording were, or of a part of it.
#[derive(Debug, Default, Clone)]
pub struct Sides {
    /// The number of the first slot.
    pub from: usize,
    pub loud: Vec<Loud>,
    /// For how many slots of the whole recording the computer played something.
    pub played: usize,
}

/// Whether the computer plays something in this slot.
pub fn plays(loud: Loud) -> bool {
    loud[1] >= PLAYS
}

/// Who somebody is, before the user has given anybody a name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(into = "String")]
pub enum Who {
    /// Whoever sits at the microphone of a call.
    You,
    /// Everybody else in it, while nothing tells them apart.
    Others,
    Speaker(usize),
}

/// In PM's language, as the document has it. The page knows these names in all of them (src/lib/speakers.ts).
impl std::fmt::Display for Who {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::You => f.write_str(&say("You")),
            Self::Others => f.write_str(&say("Others")),
            Self::Speaker(n) => f.write_str(&say_with("Speaker {n}", &[("n", &n.to_string())])),
        }
    }
}

impl From<Who> for String {
    fn from(who: Who) -> Self {
        who.to_string()
    }
}

/// Words that one of them said without a pause, and when, in seconds since the meeting began.
#[derive(Debug, Clone, PartialEq)]
pub struct Said {
    /// `None` where nobody can tell, or where there is only one.
    pub who: Option<Who>,
    pub text: String,
    pub start: f64,
    pub end: f64,
}

/// How likely each voice speaks in 80 ms, from 0 to 255.
pub type Chances = [u8; VOICES];
pub const VOICES: usize = 8;
const FRAMES: f64 = 12.5;

/// What changing to another voice between two words costs, and how that wears off with the seconds between
/// them. Without it a cough makes a speaker. More where the times are guessed: the words around a change of
/// speakers are off by a second or two, and would go back and forth.
///
/// Measured with the engine on this computer and public recordings of meetings: of the words during which only
/// one person speaks, more than 99 in 100 are given to the right one, and 86 to 95 with guessed times.
const CHANGE: f64 = 2.0;
const CHANGE_GUESSED: f64 = 8.0;
const WEARS_OFF: f64 = 1.0;
/// The least a voice counts for where it isn't heard.
const FAINT: f64 = 0.02;
/// A voice that is on the other side of the call than the word counts for this much of what it did.
const OTHER_SIDE: f64 = 0.1;
/// A voice with fewer words than this in all is somebody else's cough.
const FEW: usize = 3;
/// Whoever says this share of the words at the microphone counts as somebody who sits there.
const SITS_THERE: f64 = 0.1;

/// One word, and what is known about who said it.
struct Known<'a> {
    text: &'a str,
    start: f64,
    /// Until the next word of its passage, or its own length.
    end: f64,
    passage: usize,
    guessed: bool,
    /// Whether it came from the computer. `None` without a call.
    played: Option<bool>,
}

impl Sides {
    fn is_call(&self) -> bool {
        self.played >= CALL.max((self.from + self.loud.len()) / RARELY)
    }

    /// How much louder the computer was than the microphone from `start` to `end`, in decibels.
    fn ahead(&self, start: f64, end: f64) -> f64 {
        let slot = |at: f64| ((at.max(0.0) * SLOTS) as usize).saturating_sub(self.from);
        let from = slot(start).min(self.loud.len());
        let to = (slot(end) + 1).clamp(from, self.loud.len());
        let sum = |side: usize| -> f64 {
            let slots = self.loud[from..to].iter();
            slots.map(|l| 10f64.powf(f64::from(l[side]) / 10.0)).sum()
        };
        if from == to {
            return 0.0;
        }
        10.0 * (sum(1) / sum(0)).log10()
    }
}

/// The longest a word is taken to be: after it nobody speaks, though the next one comes later.
const LONGEST_WORD: f64 = 0.8;

fn known<'a>(passages: &'a [Passage], sides: &Sides) -> Vec<Known<'a>> {
    let mut all = Vec::new();
    for (n, passage) in passages.iter().enumerate() {
        if passage.words.is_empty() {
            all.push(Known {
                text: &passage.text,
                start: passage.start,
                end: passage.end,
                passage: n,
                guessed: passage.guessed,
                played: None,
            });
        }
        for (i, Word(text, start)) in passage.words.iter().enumerate() {
            let next = passage.words.get(i + 1).map_or(passage.end, |w| w.1);
            all.push(Known {
                text,
                start: *start,
                end: next.clamp(start + 0.1, start + LONGEST_WORD),
                passage: n,
                guessed: passage.guessed,
                played: None,
            });
        }
    }
    if sides.is_call() {
        // Whoever spoke goes on, unless the other side is surely the louder one.
        let mut before = None;
        for word in &mut all {
            let ahead = sides.ahead(word.start, word.end);
            if before.is_none() || ahead.abs() >= SURELY {
                before = Some(ahead > 0.0);
            }
            word.played = before;
        }
    }
    all
}

/// The words by the two sides of a call, while it goes on. Without a call nobody is named.
pub fn by_side(passages: &[Passage], sides: &Sides) -> Vec<Said> {
    let words = known(passages, sides);
    let who = |w: &Known| w.played.map(|p| if p { Who::Others } else { Who::You });
    together(&words, &words.iter().map(who).collect::<Vec<_>>())
}

/// The words by voice, and by the two sides of a call where there was one.
pub fn by_voice(passages: &[Passage], sides: &Sides, voices: &[Chances]) -> Vec<Said> {
    let words = known(passages, sides);
    // How likely each voice said each word.
    let mut chances: Vec<[f64; VOICES]> = words.iter().map(|w| mean(voices, w)).collect();
    let mut there = [true; VOICES];
    let mut said = most_likely(&words, &chances, &there);
    // Which side of the call each voice is on, by what it says when nobody asks about sides.
    let count = |said: &[usize], played: Option<bool>| {
        let mut words_of = [0usize; VOICES];
        for (word, voice) in words.iter().zip(said) {
            words_of[*voice] += usize::from(played.is_none() || word.played == played);
        }
        words_of
    };
    if sides.is_call() {
        let (own, played) = (count(&said, Some(false)), count(&said, Some(true)));
        for (word, chances) in words.iter().zip(&mut chances) {
            for (voice, chance) in chances.iter_mut().enumerate() {
                let is_played = played[voice] > own[voice];
                if word.played.is_some_and(|p| p != is_played) {
                    *chance *= OTHER_SIDE;
                }
            }
        }
        said = most_likely(&words, &chances, &there);
    }
    // One at a time: the words of a voice that goes may be what another needs to stay.
    loop {
        let all = count(&said, None);
        let few = (0..VOICES).filter(|v| there[*v] && all[*v] > 0 && all[*v] < FEW);
        let Some(fewest) = few.min_by_key(|v| all[*v]) else {
            break;
        };
        if all.iter().filter(|n| **n > 0).count() == 1 {
            break;
        }
        there[fewest] = false;
        said = most_likely(&words, &chances, &there);
    }

    let (own, played) = (count(&said, Some(false)), count(&said, Some(true)));
    let at_the_microphone: usize = own.iter().sum();
    let sits_there =
        |v: &usize| own[*v] > played[*v] && own[*v] as f64 > at_the_microphone as f64 * SITS_THERE;
    let mut sitting = (0..VOICES).filter(sits_there);
    let you = match (sitting.next(), sitting.next()) {
        _ if !sides.is_call() => You::Unknown,
        (Some(one), None) => You::Voice(one),
        // Nobody sits there by voice, for they said too little, or the model took them for one of the others.
        (None, _) if at_the_microphone > 1 => You::AtTheMicrophone,
        // Where several do, nobody can say which of them is the user.
        _ => You::Unknown,
    };
    let mut numbers = Vec::new();
    let mut who: Vec<Option<Who>> = Vec::with_capacity(said.len());
    for (word, voice) in words.iter().zip(&said) {
        who.push(Some(if you.said(word, *voice) {
            Who::You
        } else {
            let number = numbers.iter().position(|v| v == voice).unwrap_or_else(|| {
                numbers.push(*voice);
                numbers.len() - 1
            });
            Who::Speaker(number + 1)
        }));
    }
    if matches!(you, You::Unknown) && numbers.len() == 1 {
        // Somebody who speaks alone needs no name beside each paragraph.
        who.fill(None);
    }
    together(&words, &who)
}

/// What tells the user's words from those of the others in a call.
enum You {
    Voice(usize),
    AtTheMicrophone,
    Unknown,
}

impl You {
    fn said(&self, word: &Known, voice: usize) -> bool {
        match self {
            Self::Voice(yours) => voice == *yours,
            Self::AtTheMicrophone => word.played == Some(false),
            Self::Unknown => false,
        }
    }
}

/// How likely each voice speaks during `word`, from 0 to 1.
fn mean(voices: &[Chances], word: &Known) -> [f64; VOICES] {
    let frame = |at: f64| (at.max(0.0) * FRAMES) as usize;
    let from = frame(word.start).min(voices.len());
    let to = (frame(word.end) + 1).min(voices.len());
    let mut mean = [0.0; VOICES];
    for frame in &voices[from..to] {
        for (sum, chance) in mean.iter_mut().zip(frame) {
            *sum += f64::from(*chance) / 255.0 / (to - from) as f64;
        }
    }
    mean
}

/// The voice of each word that makes the whole most likely (Viterbi), of the voices that are `there`.
fn most_likely(words: &[Known], chances: &[[f64; VOICES]], there: &[bool; VOICES]) -> Vec<usize> {
    let mut best = [0.0f64; VOICES];
    // For each word, the voice of the word before it on the best way to each voice.
    let mut from: Vec<[usize; VOICES]> = Vec::with_capacity(words.len());
    let mut before: Option<f64> = None;
    for (word, chances) in words.iter().zip(chances) {
        let pause = before.map_or(f64::MAX, |end| (word.start - end).max(0.0));
        let change = if word.guessed { CHANGE_GUESSED } else { CHANGE };
        let change = change * (-pause / WEARS_OFF).exp();
        let (top, highest) = (0..VOICES)
            .map(|v| (v, best[v]))
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .expect("there are eight");
        let mut came = [0; VOICES];
        let mut next = [f64::NEG_INFINITY; VOICES];
        for voice in (0..VOICES).filter(|v| there[*v]) {
            let stays = best[voice] >= highest - change;
            came[voice] = if stays { voice } else { top };
            let so_far = if stays { best[voice] } else { highest - change };
            next[voice] = so_far + chances[voice].max(FAINT).ln();
        }
        from.push(came);
        best = next;
        before = Some(word.end);
    }
    let mut voice = (0..VOICES)
        .max_by(|a, b| best[*a].total_cmp(&best[*b]))
        .expect("there are eight");
    let mut said = vec![0; words.len()];
    for (at, came) in from.iter().enumerate().rev() {
        said[at] = voice;
        voice = came[voice];
    }
    said
}

/// One recording with the model, in PM's document engine. That engine has the model's folder, and no way out
/// to the internet.
pub struct Model<'a> {
    engine: &'a SidecarManager,
    session: String,
}

/// Whether the engine's process ended instead of an answer.
fn ended(e: &Error) -> bool {
    e.to_string().contains(" IO error: ")
}

impl<'a> Model<'a> {
    pub fn begin(engine: &'a SidecarManager) -> Result<Self, String> {
        let session = uuid::Uuid::new_v4().to_string();
        let begin = json!({ "session": session, "model": catalogue::speakers().id });
        let start = || engine.call("speakers_start", begin.clone());
        // An engine that ended while nobody needed it is only noticed now, and the next call has a new one.
        start()
            .or_else(|e| if ended(&e) { start() } else { Err(e) })
            .map_err(|e| e.to_string())?;
        Ok(Self { engine, session })
    }

    fn ask(&self, method: &str, params: Value) -> Result<Option<Vec<Chances>>, String> {
        let answer = match self.engine.call(method, params) {
            Ok(answer) => answer,
            // Its process ended: the next one knows nothing of the recording.
            Err(e) if ended(&e) => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        if answer["gone"] == true {
            return Ok(None);
        }
        let heard = answer["heard"].as_str().and_then(|h| BASE64.decode(h).ok());
        let heard = heard.ok_or("it answered in a way PM doesn't know")?;
        Ok(Some(heard.as_chunks().0.to_vec()))
    }
}

impl Voices for Model<'_> {
    fn hear(&mut self, sound: &[i16]) -> Result<Option<Vec<Chances>>, String> {
        let sound: Vec<u8> = sound.iter().flat_map(|s| s.to_le_bytes()).collect();
        let sound = json!({ "session": self.session, "audio": BASE64.encode(sound) });
        self.ask("speakers_feed", sound)
    }

    fn finish(&mut self) -> Result<Option<Vec<Chances>>, String> {
        self.ask("speakers_finish", json!({ "session": self.session }))
    }
}

/// What it remembers of the voices goes at once, also when nobody waited for the end.
impl Drop for Model<'_> {
    fn drop(&mut self) {
        let _ = self
            .engine
            .call("speakers_cancel", json!({ "session": self.session }));
    }
}

/// The words that follow each other in a passage and are the same one's, together.
fn together(words: &[Known], who: &[Option<Who>]) -> Vec<Said> {
    let mut all: Vec<Said> = Vec::new();
    let mut passage = None;
    for (word, who) in words.iter().zip(who) {
        match all.last_mut() {
            Some(last) if passage == Some(word.passage) && last.who == *who => {
                last.text.push_str(word.text);
                last.end = word.end;
            }
            _ => all.push(Said {
                who: *who,
                text: word.text.trim_start().to_owned(),
                start: word.start,
                end: word.end,
            }),
        }
        passage = Some(word.passage);
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How long each made-up word is, in seconds: five frames of the voices, four slots of the sides.
    const WORD: f64 = 0.4;

    /// A conversation: who says how many words in a row, by the number of their voice, and whether they come
    /// from the computer. Each turn is a passage, and there is no pause between them.
    fn talk(turns: &[(usize, bool, usize)]) -> (Vec<Passage>, Sides, Vec<Chances>) {
        let (mut passages, mut sides, mut voices) = (Vec::new(), Sides::default(), Vec::new());
        let mut at = 0;
        for (voice, played, words) in turns {
            let time = |n: usize| (at + n) as f64 * WORD;
            let words: Vec<Word> = (0..*words)
                .map(|n| {
                    let gap = if n > 0 { " " } else { "" };
                    Word(
                        format!("{gap}{}", ["a", "b", "c", "d"][*voice]),
                        time(n) + 0.01,
                    )
                })
                .collect();
            for _ in &words {
                let mut chances = [3; VOICES];
                chances[*voice] = 240;
                voices.extend([chances; 5]);
                let loud = if *played { [20, 75] } else { [75, 20] };
                sides.loud.extend([loud; 4]);
                sides.played += if *played { 4 } else { 0 };
            }
            passages.push(Passage {
                text: words.iter().map(|w| w.0.as_str()).collect(),
                start: time(0),
                end: time(words.len()),
                words: words.clone(),
                guessed: false,
            });
            at += words.len();
        }
        (passages, sides, voices)
    }

    fn told(said: &[Said]) -> Vec<(String, &str)> {
        let who = |s: &Said| s.who.map_or(String::new(), |w| w.to_string());
        said.iter().map(|s| (who(s), s.text.as_str())).collect()
    }

    fn are(said: &[Said], right: &[(&str, &str)]) {
        let right: Vec<_> = right.iter().map(|(w, t)| (w.to_string(), *t)).collect();
        assert_eq!(told(said), right);
    }

    #[test]
    fn a_call_has_two_sides() {
        let (passages, sides, _) = talk(&[(0, false, 3), (1, true, 6), (0, false, 1)]);
        let said = by_side(&passages, &sides);
        are(
            &said,
            &[("You", "a a a"), ("Others", "b b b b b b"), ("You", "a")],
        );
        assert!((said[1].start - 1.21).abs() < 1e-9 && (said[1].end - 3.6).abs() < 1e-9);
        // The page only asks for the last of it.
        let last = Sides {
            from: 36,
            loud: sides.loud[36..].to_vec(),
            ..sides
        };
        are(&by_side(&passages[2..], &last), &[("You", "a")]);
    }

    /// A sentence can begin on one side and end on the other: nobody paused.
    #[test]
    fn a_passage_is_cut_where_the_side_changes() {
        let (mut passages, sides, _) = talk(&[(0, false, 3), (1, true, 6)]);
        let second = passages.pop().unwrap();
        passages[0].words.extend(second.words);
        passages[0].words[3].0 = " b".into();
        passages[0].end = second.end;
        let said = by_side(&passages, &sides);
        are(&said, &[("You", "a a a"), ("Others", "b b b b b b")]);
    }

    #[test]
    fn without_a_call_nobody_is_named_while_it_goes_on() {
        // One "ding" of the computer is no call.
        let (passages, sides, _) = talk(&[(0, false, 3), (1, true, 4), (0, false, 2)]);
        let said = by_side(&passages, &sides);
        are(&said, &[("", "a a a"), ("", "b b b b"), ("", "a a")]);
        assert_eq!(told(&by_side(&passages, &Sides::default())), told(&said));
        assert!(by_side(&[], &sides).is_empty());
    }

    /// Mail and chat ring now and then while people talk around one computer.
    #[test]
    fn many_dings_in_a_long_meeting_are_no_call() {
        let turns: Vec<_> = (0..100).map(|i| (i % 3, i % 20 == 7, 9)).collect();
        let (passages, mut sides, _) = talk(&turns);
        assert!(sides.played > CALL && by_side(&passages, &sides)[0].who.is_some());
        // The same dings, in ten times as much talk.
        sides.loud.resize(sides.played * RARELY * 2, [70, 0]);
        assert!(by_side(&passages, &sides).iter().all(|s| s.who.is_none()));
    }

    /// The echo of what the computer played is quieter than that, and a pause has neither.
    #[test]
    fn whoever_spoke_goes_on_until_the_other_side_is_surely_louder() {
        let (passages, mut sides, _) = talk(&[(0, false, 3), (1, true, 6)]);
        sides.loud[4..8].fill([0, 0]);
        sides.loud[20..24].fill([70, 72]);
        let said = by_side(&passages, &sides);
        are(&said, &[("You", "a a a"), ("Others", "b b b b b b")]);
    }

    #[test]
    fn voices_in_a_room_are_numbered_as_they_come() {
        let turns = [(2, false, 4), (0, false, 5), (2, false, 3), (1, false, 4)];
        let (passages, sides, voices) = talk(&turns);
        let right = [
            ("Speaker 1", "c c c c"),
            ("Speaker 2", "a a a a a"),
            ("Speaker 1", "c c c"),
            ("Speaker 3", "b b b b"),
        ];
        are(&by_voice(&passages, &sides, &voices), &right);
    }

    #[test]
    fn somebody_alone_has_no_label() {
        let (passages, sides, voices) = talk(&[(0, false, 4), (0, false, 4)]);
        are(
            &by_voice(&passages, &sides, &voices),
            &[("", "a a a a"), ("", "a a a a")],
        );
        assert!(by_voice(&[], &sides, &voices).is_empty());
        // The recording can be a little longer than what the model said about it.
        are(
            &by_voice(&passages, &sides, &[]),
            &[("", "a a a a"), ("", "a a a a")],
        );
    }

    #[test]
    fn in_a_call_the_one_at_the_microphone_is_you() {
        let turns = [(1, true, 6), (0, false, 5), (2, true, 4), (0, false, 4)];
        let (passages, sides, voices) = talk(&turns);
        let right = [
            ("Speaker 1", "b b b b b b"),
            ("You", "a a a a a"),
            ("Speaker 2", "c c c c"),
            ("You", "a a a a"),
        ];
        are(&by_voice(&passages, &sides, &voices), &right);
        // Two people at one microphone: nobody can say which of them is the user.
        let turns = [(1, true, 6), (0, false, 5), (2, false, 4)];
        let (passages, sides, voices) = talk(&turns);
        let right = [
            ("Speaker 1", "b b b b b b"),
            ("Speaker 2", "a a a a a"),
            ("Speaker 3", "c c c c"),
        ];
        are(&by_voice(&passages, &sides, &voices), &right);
    }

    /// Somebody gives a talk, and the user only says thank you.
    #[test]
    fn whoever_speaks_from_the_computer_is_never_you() {
        for little in [2, 1] {
            let (passages, sides, voices) = talk(&[(1, true, 50), (0, false, little)]);
            let said = by_voice(&passages, &sides, &voices);
            let who: Vec<_> = said.iter().map(|s| s.who).collect();
            let one = [Some(Who::Speaker(1)), Some(Who::You)];
            // One word may be a noise. Then only one spoke, and needs no label.
            assert_eq!(who, if little == 2 { one } else { [None, None] });
        }
        let turns = [(1, true, 6), (2, true, 30), (0, false, 2)];
        let (passages, sides, voices) = talk(&turns);
        let said = by_voice(&passages, &sides, &voices);
        let who: Vec<_> = said.iter().filter_map(|s| s.who).collect();
        assert_eq!(who, [Who::Speaker(1), Who::Speaker(2), Who::You]);
    }

    /// The model takes the user and somebody else for one voice. The sides know better.
    #[test]
    fn one_voice_on_both_sides_is_two_people() {
        let (passages, sides, voices) = talk(&[(1, true, 6), (1, false, 4), (1, true, 5)]);
        let right = [
            ("Speaker 1", "b b b b b b"),
            ("You", "b b b b"),
            ("Speaker 1", "b b b b b"),
        ];
        are(&by_voice(&passages, &sides, &voices), &right);
    }

    /// Two voices the model isn't sure about, on either side of the call.
    #[test]
    fn the_side_of_the_call_helps_with_the_voice() {
        let turns = [(1, true, 8), (0, false, 8), (1, true, 4), (0, false, 4)];
        let (passages, sides, mut voices) = talk(&turns);
        for frame in &mut voices[80..] {
            // From here on it takes the user for the other one.
            (frame[0], frame[1]) = (100, 120);
        }
        let right = [
            ("Speaker 1", "b b b b b b b b"),
            ("You", "a a a a a a a a"),
            ("Speaker 1", "b b b b"),
            ("You", "a a a a"),
        ];
        are(&by_voice(&passages, &sides, &voices), &right);
    }

    #[test]
    fn a_cough_is_no_speaker() {
        let turns = [(0, false, 5), (3, false, 1), (1, false, 5), (3, false, 1)];
        let (passages, sides, mut voices) = talk(&turns);
        // What it might have been otherwise.
        voices[25..30].fill([90, 10, 0, 240, 0, 0, 0, 0]);
        voices[55..60].fill([10, 90, 0, 240, 0, 0, 0, 0]);
        let right = [
            ("Speaker 1", "a a a a a"),
            ("Speaker 1", "d"),
            ("Speaker 2", "b b b b b"),
            ("Speaker 2", "d"),
        ];
        are(&by_voice(&passages, &sides, &voices), &right);
    }

    /// One that says when, and not when each word: it is one piece.
    #[test]
    fn a_passage_without_words_goes_to_one() {
        let (mut passages, sides, _) = talk(&[(0, false, 5), (1, true, 6)]);
        passages.iter_mut().for_each(|p| p.words.clear());
        let right = [("You", "a a a a a"), ("Others", "b b b b b b")];
        are(&by_side(&passages, &sides), &right);
    }
}
