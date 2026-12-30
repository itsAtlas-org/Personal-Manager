// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the small always-on-top window shows: the pieces a request names, alone or together.
//!
//! It is one window (`tray.rs`), whatever is in it. The tray and "Always on top" in Settings ask for
//! [`Panel::USUAL`], the key for what was ticked, and a command for what it says. `src/lib/panelParts.ts`
//! reads and writes the same words.

use std::fmt;

/// How the assistant's answers show there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Replies {
    /// As chosen for Focus, in the Assistant page in Settings.
    AsOnFocus,
    /// The last answer only.
    One,
    /// All of them, like messages.
    Texting,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Panel {
    pub briefing: bool,
    pub tasks: bool,
    pub upcoming: bool,
    pub assistant: Option<Replies>,
}

impl Panel {
    const EMPTY: Self = Self {
        briefing: false,
        tasks: false,
        upcoming: false,
        assistant: None,
    };

    /// The briefing with the assistant's box under it.
    pub const USUAL: Self = Self {
        briefing: true,
        assistant: Some(Replies::AsOnFocus),
        ..Self::EMPTY
    };

    /// The pieces in `text`, such as `briefing+upcoming`. `None` when one isn't known or is there twice:
    /// never half of what was asked for.
    pub fn read(text: &str) -> Option<Self> {
        let mut panel = Self::EMPTY;
        for word in text.split('+') {
            let twice = match word {
                "briefing" => std::mem::replace(&mut panel.briefing, true),
                "tasks" => std::mem::replace(&mut panel.tasks, true),
                "upcoming" => std::mem::replace(&mut panel.upcoming, true),
                _ => {
                    let replies = match word {
                        "assistant" => Replies::AsOnFocus,
                        "assistant-one" => Replies::One,
                        "assistant-texting" => Replies::Texting,
                        _ => return None,
                    };
                    panel.assistant.replace(replies).is_some()
                }
            };
            if twice {
                return None;
            }
        }
        Some(panel)
    }

    /// The window's name, for the window manager and a screen reader. `kwin.rs` finds the window by it, so no
    /// other window of PM's has a name that starts with one of these.
    pub fn title(self) -> &'static str {
        match self {
            Self {
                briefing: true,
                tasks: false,
                upcoming: false,
                ..
            } => "Briefing — Today",
            Self {
                briefing: false,
                tasks: true,
                upcoming: false,
                ..
            } => "Tasks — PM",
            Self {
                briefing: false,
                tasks: false,
                upcoming: true,
                ..
            } => "Upcoming — PM",
            Self {
                briefing: false,
                tasks: false,
                upcoming: false,
                ..
            } => "Assistant — PM",
            _ => "Today — PM",
        }
    }

    /// How big the window comes up when it is asked for something it wasn't showing (logical pixels). What
    /// doesn't fit scrolls, so that it stays a small window.
    pub fn size(self) -> (f64, f64) {
        let height = [
            (self.briefing, 330.0),
            (self.tasks, 240.0),
            (self.upcoming, 340.0),
            (self.assistant.is_some(), 110.0),
        ]
        .into_iter()
        .filter_map(|(on, height)| on.then_some(height))
        .sum::<f64>();
        // A day's times need more room beside them than a paragraph does.
        let width = if self.upcoming { 420.0 } else { 360.0 };
        (width, height.clamp(320.0, 680.0))
    }
}

impl fmt::Display for Panel {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let assistant = self.assistant.map(|replies| match replies {
            Replies::AsOnFocus => "assistant",
            Replies::One => "assistant-one",
            Replies::Texting => "assistant-texting",
        });
        let words = [
            self.briefing.then_some("briefing"),
            self.tasks.then_some("tasks"),
            self.upcoming.then_some("upcoming"),
            assistant,
        ];
        f.write_str(&words.into_iter().flatten().collect::<Vec<_>>().join("+"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pieces_read_back_in_one_order_and_nothing_else_does() {
        for (text, wanted) in [
            ("briefing", "briefing"),
            ("assistant+briefing", "briefing+assistant"),
            (
                "assistant-texting+upcoming+tasks+briefing",
                "briefing+tasks+upcoming+assistant-texting",
            ),
            ("assistant-one", "assistant-one"),
        ] {
            assert_eq!(Panel::read(text).unwrap().to_string(), wanted);
        }
        assert_eq!(Panel::read("briefing+assistant"), Some(Panel::USUAL));
        for text in [
            "",
            "+",
            "briefing+",
            "briefing+briefing",
            "assistant+assistant-one",
            "Briefing",
            "briefing upcoming",
            "projects",
        ] {
            assert_eq!(Panel::read(text), None, "{text:?}");
        }
    }

    #[test]
    fn the_usual_window_is_as_it_was_and_none_grows_past_a_laptop() {
        assert_eq!(Panel::USUAL.title(), "Briefing — Today");
        assert_eq!(Panel::USUAL.size(), (360.0, 440.0));
        let all = Panel::read("briefing+tasks+upcoming+assistant").unwrap();
        assert_eq!(all.size(), (420.0, 680.0));
        assert_eq!(all.title(), "Today — PM");
        assert_eq!(Panel::read("assistant").unwrap().size(), (360.0, 320.0));
    }

    /// The page offers these pieces, in this order.
    #[test]
    fn the_pages_pieces_are_these() {
        let page = include_str!("../../../src/lib/panelParts.ts");
        let mut at = 0;
        for word in ["briefing", "tasks", "upcoming", "assistant"] {
            let found = page[at..].find(&format!("id: \"{word}\""));
            at += found.unwrap_or_else(|| panic!("{word} is missing or out of order"));
        }
        for word in ["assistant-one", "assistant-texting"] {
            assert!(page.contains(&format!("\"{word}\"")), "{word}");
        }
    }
}
