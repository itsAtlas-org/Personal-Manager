// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The tone an answer is read in. Some voices take a word such as `[warm]` in front of a sentence and say it
//! that way; any other would read the word out. So these words are PM's own from end to end: the assistant is
//! asked for them only when the voice takes them, [`Tones`] takes them out of its answer before anybody sees
//! or keeps it, and from there on the tone travels beside the sentence as a [`Tone`]. Only
//! [`in_tone`] writes one back, for a voice that [`takes_tone`].

use serde::{Deserialize, Serialize};

/// How a sentence is said.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    Warm,
    Cheerful,
    Excited,
    Calm,
    Gentle,
    Encouraging,
    Serious,
    Concerned,
    Apologetic,
    Curious,
    Playful,
}

impl Tone {
    pub const ALL: [Self; 11] = [
        Self::Warm,
        Self::Cheerful,
        Self::Excited,
        Self::Calm,
        Self::Gentle,
        Self::Encouraging,
        Self::Serious,
        Self::Concerned,
        Self::Apologetic,
        Self::Curious,
        Self::Playful,
    ];

    /// The word for it, which the assistant writes and the voice reads.
    pub fn word(self) -> &'static str {
        match self {
            Self::Warm => "warm",
            Self::Cheerful => "cheerful",
            Self::Excited => "excited",
            Self::Calm => "calm",
            Self::Gentle => "gentle",
            Self::Encouraging => "encouraging",
            Self::Serious => "serious",
            Self::Concerned => "concerned",
            Self::Apologetic => "apologetic",
            Self::Curious => "curious",
            Self::Playful => "playful",
        }
    }

    /// Also for "warmly", and for what a model writes instead.
    fn of(word: &str) -> Option<Self> {
        let word = word.trim().to_lowercase();
        let plain = word.strip_suffix("ly").unwrap_or(&word);
        Self::ALL
            .into_iter()
            .find(|t| t.word() == word || t.word() == plain)
            .or(match word.as_str() {
                "friendly" => Some(Self::Warm),
                "happy" | "happily" => Some(Self::Cheerful),
                "gently" | "sympathetic" | "soft" | "softly" => Some(Self::Gentle),
                "reassuring" | "reassuringly" => Some(Self::Calm),
                "worried" => Some(Self::Concerned),
                "apologetically" | "sorry" => Some(Self::Apologetic),
                _ => None,
            })
    }

    /// The first of "warm, calm" or "warm/calm", and of "warm". Not of a list that holds anything else.
    fn first_of(words: &str) -> Option<Self> {
        let mut tones = words.split([',', '/', '，', '、']).map(Self::of);
        let first = tones.next()??;
        tones.all(|t| t.is_some()).then_some(first)
    }
}

/// The brackets around a tone. A model that answers in Chinese may take its own.
const OPENING: [char; 3] = ['[', '［', '【'];
const CLOSING: [char; 3] = [']', '］', '】'];

/// Whether the model called `id`, at ElevenLabs or at OpenRouter, says a sentence in the tone in front of it.
/// The others read the word out.
pub fn takes_tone(id: &str) -> bool {
    let id = id.to_ascii_lowercase().replace('_', "-");
    id.rsplit('/')
        .next()
        .is_some_and(|name| name.starts_with("eleven-v4") || name.starts_with("eleven-v3"))
}

/// `text` for a voice that [`takes_tone`]. What stands in square brackets there is an order to it, so a task
/// named "[shouting] Call the bank" goes in round ones, and so does a sound between two strokes, which would
/// be read as phonetic signs.
pub fn in_tone(text: &str, tone: Option<Tone>) -> String {
    let mut plain: String = text
        .chars()
        .map(|c| match c {
            _ if OPENING.contains(&c) => '(',
            _ if CLOSING.contains(&c) => ')',
            _ => c,
        })
        .collect();
    let between = |part: &str| {
        !part.is_empty() && !part.contains(|c: char| c.is_whitespace() || c.is_ascii_digit())
    };
    let parts: Vec<&str> = plain.split('/').collect();
    if parts.len() > 2 && parts[1..parts.len() - 1].iter().any(|p| between(p)) {
        plain = parts.join(", ").replace(" , ", ", ");
    }
    match tone {
        Some(tone) => format!("[{}] {plain}", tone.word()),
        None => plain,
    }
}

/// A part of an answer on its way to the page.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Piece {
    Words {
        text: String,
    },
    /// What follows is said like that.
    Tone {
        tone: Tone,
    },
}

impl Piece {
    pub fn words(text: &str) -> Self {
        Self::Words { text: text.into() }
    }
}

/// The longest a tone may be, in letters. What is longer is part of the answer.
const LONGEST: usize = 24;

/// Takes the tones out of an answer while it is being written, wherever its pieces are cut.
pub struct Tones<'a> {
    /// What the assistant was given to read. A word in brackets that stands there is quoted from it.
    given: &'a str,
    /// From a bracket on, until it is known what it is.
    held: String,
    /// The last letter that was passed on.
    last: Option<char>,
    /// A sentence begins here.
    begins: bool,
    /// A tone was taken out, and the space behind it goes too.
    skip: bool,
}

/// What the brackets at the beginning of something hold.
enum Held {
    /// It isn't all there yet.
    Open,
    Tone(Option<Tone>, usize),
    /// Words of the answer, up to here.
    Words(usize),
}

impl<'a> Tones<'a> {
    pub fn new(given: &'a str) -> Self {
        Self {
            given,
            held: String::new(),
            last: None,
            begins: true,
            skip: false,
        }
    }

    /// The next piece of the answer. What can be passed on goes to `each`.
    pub fn take(&mut self, words: &str, each: &mut impl FnMut(Piece)) {
        self.held.push_str(words);
        self.pass_on(false, each);
    }

    /// That was all of it.
    pub fn end(mut self, each: &mut impl FnMut(Piece)) {
        self.pass_on(true, each);
    }

    fn pass_on(&mut self, ended: bool, each: &mut impl FnMut(Piece)) {
        loop {
            if self.skip {
                let rest = self.held.trim_start().len();
                self.held.drain(..self.held.len() - rest);
                self.skip = self.held.is_empty();
            }
            let at = self.held.find(OPENING).unwrap_or(self.held.len());
            self.words(at, each);
            if self.held.is_empty() {
                return;
            }
            match self.look(ended) {
                Held::Open => return,
                Held::Words(to) => self.words(to, each),
                Held::Tone(tone, to) => {
                    self.held.drain(..to);
                    self.skip =
                        (self.last).is_none_or(|c| c.is_whitespace() || matches!(c, '*' | '_'));
                    if let Some(tone) = tone {
                        each(Piece::Tone { tone });
                    }
                }
            }
        }
    }

    /// The first `to` bytes of what is held are words.
    fn words(&mut self, to: usize, each: &mut impl FnMut(Piece)) {
        if to == 0 {
            return;
        }
        let words: String = self.held.drain(..to).collect();
        for c in words.chars() {
            self.begins = match c {
                '.' | '!' | '?' | '…' | '。' | '！' | '？' | '।' | ':' | '\n' => true,
                // A list's mark, the end of a quotation, and Markdown.
                '-' | '*' | '•' | '>' | '#' | '_' | '"' | '“' | '”' | '„' | '\'' | ')' => {
                    self.begins
                }
                _ if c.is_whitespace() => self.begins,
                _ => false,
            };
            self.last = Some(c);
        }
        each(Piece::Words { text: words });
    }

    /// What is held begins with a bracket.
    fn look(&self, ended: bool) -> Held {
        let opening = self.held.chars().next().map_or(0, char::len_utf8);
        let inside = &self.held[opening..];
        let fits =
            |c: char| c.is_alphabetic() || matches!(c, ' ' | '-' | '\'' | ',' | '/' | '，' | '、');
        let Some((n, (at, c))) = inside
            .char_indices()
            .enumerate()
            .find(|(_, (_, c))| !fits(*c))
        else {
            // A tone that was cut off is no more part of the answer than a whole one.
            return match inside.chars().count() {
                n if n > LONGEST => Held::Words(opening),
                _ if !ended => Held::Open,
                _ if self.begins && self.may_be_one() && !self.given.contains(&self.held) => {
                    Held::Tone(None, self.held.len())
                }
                _ => Held::Words(self.held.len()),
            };
        };
        if !CLOSING.contains(&c) || n > LONGEST {
            return Held::Words(opening);
        }
        let (word, end) = (&inside[..at], opening + at + c.len_utf8());
        match self.held[end..].chars().next() {
            None if !ended => return Held::Open,
            // The name of a link.
            Some('(') => return Held::Words(end),
            _ => {}
        }
        let given = self.given.contains(&self.held[..end]);
        match Tone::first_of(word) {
            Some(tone) if !given => Held::Tone(Some(tone), end),
            // It stands in what was read too, perhaps in front of other words: then it isn't quoted.
            Some(tone) if self.begins => match self.is_quoted(end, ended) {
                None => Held::Open,
                Some(true) => Held::Words(end),
                Some(false) => Held::Tone(Some(tone), end),
            },
            // One that PM doesn't know, which nobody is to hear or see either.
            None if !given
                && self.may_be_one()
                && (self.begins && is_a_word(word) || is_a_sound(word)) =>
            {
                Held::Tone(None, end)
            }
            _ => Held::Words(end),
        }
    }

    /// Only a tone that PM knows stands in other brackets than these: in Chinese they hold headings too.
    fn may_be_one(&self) -> bool {
        self.held.starts_with('[')
    }

    /// Whether the brackets, which are `end` bytes long and stand in what was read, are quoted from there: the
    /// word behind them is the same one. `None` while that word isn't here yet.
    fn is_quoted(&self, end: usize, ended: bool) -> Option<bool> {
        let (mut to, mut seen) = (end, 0);
        let mut rest = self.held[end..].chars();
        // Its first letters do. A Chinese sign says as much as two of them.
        let over = loop {
            match rest.next() {
                _ if seen >= 4 => break true,
                Some(c) if c.is_alphanumeric() => seen += if c < '\u{2e80}' { 1 } else { 2 },
                Some(_) if seen > 0 => break true,
                Some(_) => {}
                None => break ended,
            }
            to = self.held.len() - rest.as_str().len();
        };
        let word_ends = |at: usize| {
            let next = self.given[at..].chars().next();
            seen >= 4 || !next.is_some_and(char::is_alphanumeric)
        };
        let same = self
            .given
            .match_indices(&self.held[..to])
            .any(|(at, found)| !over || word_ends(at + found.len()));
        (!same || over).then_some(same)
    }
}

/// More than the mark in a box, and no short name such as "VAT" or list such as "Ann, Ben".
fn is_a_word(word: &str) -> bool {
    let word = word.trim();
    word.chars().count() > 1
        && !word.contains([',', '/', '，', '、'])
        && !word.chars().skip(1).any(char::is_uppercase)
}

/// What a voice is told to do beside speaking. A model writes it in the middle of a sentence too.
fn is_a_sound(word: &str) -> bool {
    const SOUNDS: [&str; 13] = [
        "laugh",
        "chuckle",
        "giggle",
        "sigh",
        "whisper",
        "pause",
        "gasp",
        "breathe",
        "inhale",
        "exhale",
        "smile",
        "clears throat",
        "clearing throat",
    ];
    let word = word.trim().to_lowercase();
    let word = ["short ", "long ", "brief "]
        .iter()
        .find_map(|how| word.strip_prefix(how))
        .unwrap_or(&word);
    SOUNDS.iter().any(|sound| {
        let stem = sound.strip_suffix('e').unwrap_or(sound);
        word == *sound
            || word.strip_suffix('s') == Some(*sound)
            || word.strip_suffix("ing") == Some(stem)
            || word
                .strip_suffix("ly")
                .is_some_and(|w| w.strip_suffix("ing") == Some(stem))
    })
}

/// A whole answer without its tones, the same words that [`Tones`] passed on.
pub fn without_tones(answer: &str, given: &str) -> String {
    let mut words = String::with_capacity(answer.len());
    let mut taken = false;
    let mut each = |piece| match piece {
        Piece::Tone { .. } => taken = true,
        Piece::Words { text } => {
            if std::mem::take(&mut taken) && text.starts_with(['.', ',', ';', ':', '!', '?']) {
                words.truncate(words.trim_end_matches(' ').len());
            }
            words.push_str(&text);
        }
    };
    let mut tones = Tones::new(given);
    tones.take(answer, &mut each);
    tones.end(&mut each);
    words
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What the page gets of an answer that comes in `pieces`: its words, with each tone as `<warm>`.
    fn told(pieces: &[&str], given: &str) -> String {
        let mut out = String::new();
        let mut each = |piece| match piece {
            Piece::Words { text } => out.push_str(&text),
            Piece::Tone { tone } => out.push_str(&format!("<{}>", tone.word())),
        };
        let mut tones = Tones::new(given);
        for piece in pieces {
            tones.take(piece, &mut each);
        }
        tones.end(&mut each);
        out
    }

    #[test]
    fn a_tone_goes_beside_the_words_and_never_in_them() {
        for (answer, expected) in [
            ("[warm] Good morning.", "<warm>Good morning."),
            (
                "Good morning. [serious] The bank wrote. [Cheerfully] And it's Friday.",
                "Good morning. <serious>The bank wrote. <cheerful>And it's Friday.",
            ),
            ("Done.[calm] Next is lunch.", "Done.<calm> Next is lunch."),
            ("[calm]\n\nAll is quiet.", "<calm>All is quiet."),
            ("**[gentle] It was late.**", "**<gentle>It was late.**"),
            ("它取消了。[gentle]别担心。", "它取消了。<gentle>别担心。"),
            // In the middle and at the end too.
            (
                "So it's [playful] lunch then.",
                "So it's <playful>lunch then.",
            ),
            ("All done. [happy]", "All done. <cheerful>"),
            // Ones that PM doesn't know, and what was cut off.
            ("[in a low voice] It was late.", "It was late."),
            ("It was late. [sighs] Sorry.", "It was late. Sorry."),
            (
                "Well, [laughs] that is a full day, [short pause] and I'm [whispering] tired.",
                "Well, that is a full day, and I'm tired.",
            ),
            // More than one, and in the brackets of another keyboard.
            ("[warm, calm] You're free.", "<warm>You're free."),
            (
                "【温暖】好。【warm】你今晚没有安排。",
                "【温暖】好。<warm>你今晚没有安排。",
            ),
            ("［calm］ You're free.", "<calm>You're free."),
            ("Good morning. [chee", "Good morning. "),
        ] {
            assert_eq!(told(&[answer], ""), expected, "{answer}");
        }
    }

    #[test]
    fn what_else_stands_in_brackets_is_part_of_the_answer() {
        for answer in [
            "Lunch with Ann is at one [E12].",
            "[E12, T3] are both today.",
            "- [x] Milk\n- [ ] Bread",
            "[Ann's page](https://example.com) has it.",
            "[VAT] is due on Friday.",
            "[Ann, Ben] are both coming, and [warm, E1] is a list.",
            "【重要】 The bank wrote.",
            "It costs 5 [five] pounds, and a[i] is code.",
            "[this is far too long to be any kind of a tone] Yes.",
            "An open [ bracket, and [another",
        ] {
            assert_eq!(told(&[answer], ""), answer);
            assert_eq!(without_tones(answer, ""), answer);
        }
        // What was read says nothing about the voice, also where a tone would stand.
        let given = "T1: [urgent] Call the bank\nT2: Buy the [warm] coat\n\
                     M1: \"[playful] Your claim was refused\"\nE1: [serious] 开会\nT3: [calm]";
        for answer in [
            "[urgent] Call the bank is due.",
            "Buy the [warm] coat is due.",
            "The subject is: \"[playful] Your claim was refused\".",
            "[serious] 开会是明天。",
            "Your last task is: [calm]",
        ] {
            assert_eq!(told(&[answer], given), answer);
            let letters: Vec<String> = answer.chars().map(String::from).collect();
            let letters: Vec<&str> = letters.iter().map(String::as_str).collect();
            assert_eq!(told(&letters, given), answer);
        }
        // The same word in front of others is a tone.
        for (answer, expected) in [
            ("[warm] Hello.", "<warm>Hello."),
            ("[warm] Congratulations.", "<warm>Congratulations."),
            ("[playful] You are free.", "<playful>You are free."),
            ("[serious] 开了。", "<serious>开了。"),
        ] {
            assert_eq!(told(&[answer], given), expected);
        }
    }

    #[test]
    fn it_is_the_same_wherever_the_answer_is_cut() {
        let given = "[urgent] Call";
        let answer =
            "[warm] Hello. [sighs] [urgent] Call [E1]. Überall [excited] gut [calm]. [x] ok [warm";
        let whole = told(&[answer], given);
        assert_eq!(
            whole,
            "<warm>Hello. [urgent] Call [E1]. Überall <excited>gut <calm>. [x] ok [warm"
        );
        let cuts: Vec<usize> = (0..=answer.len())
            .filter(|i| answer.is_char_boundary(*i))
            .collect();
        for (n, &a) in cuts.iter().enumerate() {
            for &b in &cuts[n..] {
                let pieces = [&answer[..a], &answer[a..b], &answer[b..]];
                assert_eq!(told(&pieces, given), whole, "{pieces:?}");
            }
        }
        let letters: Vec<String> = answer.chars().map(String::from).collect();
        let letters: Vec<&str> = letters.iter().map(String::as_str).collect();
        assert_eq!(told(&letters, given), whole);
        assert_eq!(
            without_tones(answer, given),
            "Hello. [urgent] Call [E1]. Überall gut. [x] ok [warm"
        );
    }

    #[test]
    fn only_a_voice_that_takes_a_tone_is_given_one() {
        for id in [
            "eleven_v4_turbo",
            "eleven_v4",
            "elevenlabs/eleven-v4-turbo",
            "eleven_v3_conversational",
        ] {
            assert!(takes_tone(id), "{id}");
        }
        for id in [
            "eleven_flash_v2_5",
            "elevenlabs/eleven-flash-v2.5",
            "eleven_multilingual_v2",
            "microsoft/mai-voice-2.1",
            "somebody/eleven-v4-like/other",
            "",
        ] {
            assert!(!takes_tone(id), "{id}");
        }
    }

    /// A title is somebody else's text, and must not become an order to the voice.
    #[test]
    fn brackets_in_the_text_are_no_order_to_the_voice() {
        assert_eq!(
            in_tone("[shouting] Call the bank is due.", Some(Tone::Calm)),
            "[calm] (shouting) Call the bank is due."
        );
        assert_eq!(in_tone("Say 【laughs】 now.", None), "Say (laughs) now.");
        assert_eq!(in_tone("yes/no/maybe", None), "yes, no, maybe");
        for same in ["24/7", "50 km/h", "Ann and/or Ben", "1/2/2027"] {
            assert_eq!(in_tone(same, None), same);
        }
    }

    #[test]
    fn every_tone_is_known_by_its_own_word() {
        for tone in Tone::ALL {
            assert_eq!(Tone::of(tone.word()), Some(tone));
            assert_eq!(serde_json::to_value(tone).unwrap(), tone.word());
        }
    }
}
