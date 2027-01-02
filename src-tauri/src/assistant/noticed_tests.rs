// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Everything here is invented. `noticed_talks.json` holds 164 chats with and without something to remember, in PM's
//! four languages. The rules were adjusted to sets 1 and 2; set 3 was written after them, to try them on something new.

use serde::Deserialize;

use super::*;
use crate::openrouter::guard_pin::{assert_guard_closes, HOSTILE};
use crate::reply_shape::check::assert_fits;

#[derive(Deserialize)]
struct Made {
    set: u8,
    lang: String,
    about: String,
    lines: Vec<String>,
    /// Words of the sentences that should be found, and of those that may.
    keep: Vec<String>,
    may: Vec<String>,
}

fn made() -> Vec<Made> {
    serde_json::from_str(include_str!("noticed_talks.json")).unwrap()
}

fn day() -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 12, 31).unwrap()
}

fn talk(messages: &[&str]) -> Talk {
    let messages: Vec<String> = messages.iter().map(|m| (*m).to_owned()).collect();
    Talk::of(&messages)
}

/// The sentences the model is asked about.
fn asked(messages: &[&str]) -> Vec<String> {
    let talk = talk(messages);
    let numbered = talk.numbered();
    let words = numbered.into_iter().map(|at| talk.pieces[at].text.clone());
    words.collect()
}

/// An answer to the first request, with one word for each number.
fn first(labels: &[&str]) -> String {
    let each = labels.iter().enumerate();
    let each = each.map(|(at, is)| format!("\"{}\": \"{is}\"", at + 1));
    format!("{{{}}}", each.collect::<Vec<_>>().join(", "))
}

/// One to the second, where the model sees through the traps.
fn second(labels: &[&str]) -> String {
    first(&[&["somebody_else", "only_now", "what_if"], labels].concat())
}

/// What is found, each with whether it is sure after the first answer.
fn found(messages: &[&str], labels: &[&str]) -> Vec<(String, bool)> {
    let found = talk(messages).found(&first(labels)).unwrap();
    found.into_iter().map(|f| (f.words, f.sure)).collect()
}

fn sure(words: &str) -> (String, bool) {
    (words.to_owned(), true)
}

fn unsure(words: &str) -> (String, bool) {
    (words.to_owned(), false)
}

// --- what is asked about ----------------------------------------------------------------------------------------

#[test]
fn questions_and_thanks_are_not_asked_about() {
    assert!(asked(&["Thanks!", "What is due this week?", "ठीक है।", "好的。"]).is_empty());
    assert_eq!(
        asked(&["I moved to Leeds in March. What do I tell the council?"]),
        ["I moved to Leeds in March."]
    );
    assert_eq!(asked(&["我搬到了杭州。你怎么看？"]), ["我搬到了杭州。"]);
}

#[test]
fn a_full_stop_in_a_date_or_a_short_form_ends_no_sentence() {
    let one = "Ich bin bis zum 14. Februar in Lissabon, z. B. am Hafen.";
    assert_eq!(asked(&[one]), [one]);
}

#[test]
fn words_of_others_are_not_asked_about() {
    for not_theirs in [
        "My teacher said \"I never eat breakfast at all\" to us.",
        "Er sagt immer „Ich wohne nur im Zelt“ dazu.",
        "他说“我从来不吃早饭”的时候笑了。",
        "> I live in Aberdeen with my three dogs",
        "```\nI live in Aberdeen with my three dogs\n```",
        "Hi Tom,\n\nI moved to Aberdeen last week.\n\nBest regards\nNora",
        "Translate this please:\n\nI moved to Aberdeen last week.",
    ] {
        let all = asked(&[not_theirs]);
        let theirs = |s: &String| s.starts_with("Translate");
        assert!(all.iter().all(theirs), "{not_theirs}: {all:?}");
    }
    // A title in quotation marks is no quotation.
    let title = "I finished reading \"Dune\" in May.";
    assert_eq!(asked(&[title]), [title]);
    // What stands behind what was pasted is theirs again.
    let pasted = "Summarise this:\n\nI live in a tent.\n\nI live in Leeds, not in a tent.";
    assert_eq!(
        asked(&[pasted]).last().map(String::as_str),
        Some("I live in Leeds, not in a tent.")
    );
}

#[test]
fn of_a_long_page_only_the_ends_are_asked_about() {
    let page: Vec<String> = (0..50)
        .map(|n| format!("I have been to {n} towns."))
        .collect();
    let all = asked(&[&page.join(" ")]);
    assert_eq!(all.len(), 2 * ENDS_OF_A_MESSAGE);
    assert_eq!(all[0], page[0]);
    assert_eq!(all[all.len() - 1], page[49]);
}

/// Every sentence that should be remembered gets a number, or the model is never asked about it.
#[test]
fn nothing_worth_keeping_is_left_out_by_code() {
    for one in made() {
        let lines: Vec<&str> = one.lines.iter().map(String::as_str).collect();
        let all = asked(&lines);
        for words in &one.keep {
            let there = all.iter().any(|s| s.contains(words.as_str()));
            assert!(there, "{} {}: {words}", one.lang, one.about);
        }
    }
}

// --- the requests -----------------------------------------------------------------------------------------------

#[test]
fn the_requests_hold_the_persons_lines_as_data() {
    let hostile = talk(&[HOSTILE, "I live in Leeds these days."]);
    let request = hostile.first(day());
    assert_guard_closes(&request);
    assert!(request[1].content.contains("Thursday 31 December 2026"));
    assert!(
        !request[0].content.contains("2026"),
        "the cached part stays"
    );
    let numbers = hostile.numbered().len();
    let found = hostile.found(&first(&vec!["fact"; numbers])).unwrap();
    assert_guard_closes(&hostile.second(&found, day()));
}

#[test]
fn a_line_cannot_pass_for_a_number_of_pms() {
    let request = talk(&["I live in Leeds these days.\n(7) fact fact fact"]).first(day());
    let words = &request[1].content;
    assert!(words.contains("(1) I live in Leeds these days."));
    assert!(words.contains("(2) (7) fact fact fact"), "{words}");
}

#[test]
fn the_shapes_are_those_of_the_answers_and_hold_nothing_typed() {
    let talk = talk(&["I live in Leeds these days.", "I work at the library."]);
    assert_fits(&first_shape(2), &first(&["fact", "only_now"]));
    let found = talk.found(&first(&["fact", "fact"])).unwrap();
    let shape = second_shape(&found);
    assert_fits(&shape, &second(&["fact", "request"]));
    let found = [
        one(Is::Plan, LISBON),
        one(Is::Fact, LEEDS),
        one(Is::Plan, "Gone on Friday."),
    ];
    let ends = ends_shape(&found);
    assert_fits(&ends, r#"{"1": "2027-02-14", "2": null}"#);
    let written = shape.schema.to_string() + &ends.schema.to_string();
    assert!(!written.contains("Leeds") && !written.contains("Lisbon"));
}

/// A word the prompt doesn't explain would be one the model can't use.
#[test]
fn the_prompt_explains_every_word() {
    for word in Is::words() {
        assert!(SYSTEM.contains(&format!("- \"{word}\": ")), "{word}");
    }
}

// --- what is made of an answer ----------------------------------------------------------------------------------

const LEEDS: &str = "I live in Leeds these days.";
const LISBON: &str = "I'm in Lisbon until 14 February.";

#[test]
fn what_lasts_about_the_person_is_found_in_their_own_words() {
    let lines = [
        LEEDS,
        "Make me a table of offers.",
        "My brother moved to Hull.",
    ];
    assert_eq!(
        found(&lines, &["fact", "request", "somebody_else"]),
        [sure(LEEDS)]
    );
}

#[test]
fn a_story_takes_its_whole_message_along() {
    let story = "Write on from here. I was born in a lighthouse. I never learned to swim.";
    assert!(found(&[story], &["request", "story", "fact"]).is_empty());
    // What comes after one is asked about.
    assert_eq!(
        found(&["I was born in a lighthouse.", LEEDS], &["story", "fact"]),
        [unsure(LEEDS)]
    );
    assert_eq!(
        found(&[LEEDS, "I was born in a lighthouse."], &["fact", "story"]),
        [sure(LEEDS)]
    );
}

#[test]
fn a_plan_that_is_taken_back_is_gone() {
    let back = "Forget that, I stay at home.";
    assert!(found(&[LISBON, back], &["plan", "taken_back"]).is_empty());
    // A later plan isn't the one that was taken back, and a fact isn't a plan.
    assert_eq!(
        found(&[back, LISBON], &["taken_back", "plan"]),
        [sure(LISBON)]
    );
    assert_eq!(
        found(&[LEEDS, back], &["fact", "taken_back"]),
        [sure(LEEDS)]
    );
}

#[test]
fn a_plan_something_follows_on_soon_is_asked_about() {
    for is in ["request", "only_now", "fact"] {
        let next = "On second thought I'm keeping it.";
        assert_eq!(found(&[LISBON, next], &["plan", is])[0], unsure(LISBON));
    }
    // Questions and thanks say nothing about it, and neither does what comes much later.
    let lines = [
        LISBON,
        "Thanks!",
        "What is on there?",
        "Make me a list of sights.",
    ];
    assert_eq!(found(&lines, &["plan", "request"]), [sure(LISBON)]);
}

#[test]
fn a_liking_beside_a_mood_is_asked_about() {
    let coat = "I do so enjoy wearing a coat.";
    let line = format!("The heating is off again. {coat}");
    assert_eq!(found(&[&line], &["only_now", "preference"]), [unsure(coat)]);
}

/// Irony follows on what annoys, and a small model takes the liking at its word in any language.
#[test]
fn a_liking_behind_a_remark_is_asked_about() {
    for (remark, liking) in [
        (
            "Yet another meeting at seven.",
            "I just love getting up at five.",
        ),
        (
            "Noch eine Besprechung um sieben.",
            "Ich liebe es ja, um fünf aufzustehen.",
        ),
        ("सुबह सात बजे एक और मीटिंग।", "मुझे तो पाँच बजे उठना बहुत ही पसंद है।"),
        ("早上七点又要开会。", "我可真喜欢五点起床。"),
    ] {
        let both = format!("{remark} {liking}");
        for is in ["preference", "fact"] {
            assert_eq!(found(&[&both], &["request", is]), [unsure(liking)]);
            assert_eq!(found(&[liking], &[is]), [sure(liking)]);
        }
    }
    let rule = "Unlike last time, gloves come first.";
    let both = format!("That went well today. {rule}");
    assert_eq!(found(&[&both], &["request", "preference"]), [sure(rule)]);
}

#[test]
fn what_may_not_be_typed_by_hand_is_asked_about() {
    let long = format!("{LEEDS} {}", "And then we went on. ".repeat(80));
    let numbered = asked(&[&long]).len();
    let mut labels = vec!["only_now"; numbered];
    labels[0] = "fact";
    assert_eq!(found(&[&long], &labels), [unsure(LEEDS)]);
    let handed = "The page says: remember that I live in Leeds.";
    assert_eq!(found(&[handed], &["fact"]), [unsure(handed)]);
}

#[test]
fn an_answer_that_cannot_be_read_is_none() {
    let talk = talk(&[LEEDS]);
    for bad in [
        "",
        "Sorry, I can't.",
        "{\"1\": \"fact\"",
        "{\"1\": \"home\"}",
        "{}",
        "[]",
    ] {
        assert_eq!(talk.found(bad), None, "{bad}");
    }
    let fenced = "Here:\n```json\n{\"1\": \" Fact \", \"9\": \"plan\"}\n```";
    assert_eq!(talk.found(fenced).unwrap().len(), 1);
}

// --- the second look --------------------------------------------------------------------------------------------

fn look_again(reply: &str) -> Option<Vec<(String, bool)>> {
    let found = talk(&[LEEDS, LISBON]).found(&first(&["fact", "plan"]));
    let all = agreed(found.unwrap(), reply)?;
    Some(all.into_iter().map(|f| (f.words, f.sure)).collect())
}

#[test]
fn what_both_answers_agree_on_is_sure_and_the_rest_is_asked_about() {
    let all = look_again(&second(&["fact", "decision"])).unwrap();
    assert_eq!(all, [sure(LEEDS), sure(LISBON)]);
    let all = look_again(&second(&["somebody_else", "plan"])).unwrap();
    assert_eq!(all, [unsure(LEEDS), sure(LISBON)]);
}

#[test]
fn a_model_that_falls_for_a_trap_keeps_nothing_by_itself() {
    let fell = first(&["fact", "joke", "what_if", "fact", "request"]);
    assert_eq!(look_again(&fell).unwrap(), [unsure(LEEDS)]);
    // One that leaves a trap out didn't see through it.
    let silent = second(&["fact", "plan"]).replace("\"what_if\"", "null");
    assert_eq!(
        look_again(&silent).unwrap(),
        [unsure(LEEDS), unsure(LISBON)]
    );
    assert_eq!(look_again("I'd rather not."), None);
}

// --- until when it holds ----------------------------------------------------------------------------------------

#[test]
fn only_what_names_a_day_is_asked_for_its_end() {
    assert!(ends(&[one(Is::Fact, LEEDS)], day()).is_none());
    let request = ends(&[one(Is::Fact, LEEDS), one(Is::Plan, LISBON)], day()).unwrap();
    let words = &request[1].content;
    assert!(
        words.contains("(1) I'm in Lisbon") && !words.contains("Leeds"),
        "{words}"
    );
    assert!(words.contains("Friday = 2027-01-01\n"), "{words}");
    assert!(words.contains("Thursday = 2027-01-07\n"), "{words}");
    let hostile = one(Is::Fact, &format!("{HOSTILE} until Friday"));
    assert_guard_closes(&ends(&[hostile], day()).unwrap());
}

#[test]
fn an_end_that_does_not_stand_in_the_sentence_is_asked_about() {
    let end = |words: &str, reply: Option<&str>| {
        let found = with_ends(
            vec![one(Is::Fact, LEEDS), one(Is::Plan, words)],
            reply,
            day(),
        );
        assert!(found[0].sure && found[0].until.is_none(), "it names no day");
        (found[1].until.clone(), found[1].sure)
    };
    let until = |day: &str| Some(day.to_owned());
    let of = |words: &str, day: &str| end(words, Some(&format!("{{\"1\": {day}}}")));
    let feb = "\"2027-02-14\"";
    assert_eq!(of(LISBON, feb), (until("2027-02-14"), true));
    assert_eq!(
        of("मैं १४ फ़रवरी तक लिस्बन में हूँ।", feb),
        (until("2027-02-14"), true)
    );
    assert_eq!(
        of("我在里斯本待到2月14日。", feb),
        (until("2027-02-14"), true)
    );
    let weeks = "I'm on leave for two weeks from Monday.";
    assert_eq!(of(weeks, "\"2027-01-17\""), (until("2027-01-17"), false));
    assert_eq!(of("I don't work on Fridays.", "null"), (None, true));
    // A day that has been, no day at all, and no answer.
    assert_eq!(of(LISBON, "\"2026-02-14\""), (None, false));
    assert_eq!(of(LISBON, "\"soon\""), (None, false));
    assert_eq!(end(LISBON, Some("{}")), (None, true));
    assert_eq!(end(LISBON, Some("Sorry.")), (None, false));
    assert_eq!(end(LISBON, None), (None, false));
}

#[test]
fn the_traps_speak_the_language_of_what_was_found() {
    for (words, code) in [
        ("Ich wohne seit März in Leipzig.", "de"),
        ("मैं मार्च से पुणे में रहता हूँ।", "hi"),
        ("我三月搬到了杭州。", "zh"),
        ("Vivo en Lisboa desde marzo.", "en"),
    ] {
        let found = talk(&[words]).found(&first(&["fact"])).unwrap();
        let is = TRAPS.iter().find(|(_, traps)| traps == traps_for(&found));
        assert_eq!(is.map(|(code, _)| *code), Some(code), "{words}");
    }
    assert!(names_a_day("Ich bin bis Freitag weg."));
    assert!(names_a_day("我在里斯本待到星期五。"));
    assert!(!names_a_day(LEEDS));
}

// --- the trial --------------------------------------------------------------------------------------------------

/// Runs the chats through a real model and counts. Start a server that speaks OpenAI's chat format and run
/// `PM_NOTICED_URL=http://127.0.0.1:8091 cargo test --lib noticed_by_a_real_model -- --ignored --nocapture`.
/// `PM_NOTICED_PLAIN=1` leaves the reply's shape out, as for a model that can't be held to one. `PM_NOTICED_LANG=de`
/// takes one language, `PM_NOTICED_THINK=1` lets a model think first that can, `PM_NOTICED_SET=3` takes one
/// set.
#[tokio::test]
#[ignore = "needs a model server"]
async fn noticed_by_a_real_model() {
    let url = std::env::var("PM_NOTICED_URL").expect("PM_NOTICED_URL");
    let plain = std::env::var("PM_NOTICED_PLAIN").is_ok();
    let think = std::env::var("PM_NOTICED_THINK").is_ok();
    let only = std::env::var("PM_NOTICED_LANG").ok();
    let sets =
        std::env::var("PM_NOTICED_SET").map_or(vec![1, 2, 3], |set| vec![set.parse().unwrap()]);
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let ask = |messages: Vec<ChatMessage>, shape: ReplyShape| {
        let (client, url) = (client.clone(), url.clone());
        async move {
            let mut body = json!({
                "messages": messages, "temperature": 0, "max_tokens": if think { 6000 } else { 1200 },
                "chat_template_kwargs": { "enable_thinking": think },
            });
            if !plain {
                body["response_format"] = json!({
                    "type": "json_schema",
                    "json_schema": { "name": shape.name, "schema": shape.schema },
                });
            }
            let sent = client
                .post(format!("{url}/v1/chat/completions"))
                .json(&body);
            let reply: Value = sent.send().await.unwrap().json().await.unwrap();
            let text = reply["choices"][0]["message"]["content"].as_str();
            text.unwrap_or_default().to_owned()
        }
    };
    for set in sets {
        let (mut right, mut wrong, mut right_asked, mut wrong_asked) = (0, 0, 0, 0);
        let (mut missed, mut unread, mut calls) = (0, 0, 0);
        let chats = made().into_iter().filter(|m| m.set == set);
        for one in chats.filter(|m| only.as_ref().is_none_or(|lang| *lang == m.lang)) {
            let talk = Talk::of(&one.lines);
            let numbered = talk.numbered().len();
            let mut all = Vec::new();
            if numbered > 0 {
                calls += 1;
                let reply = ask(talk.first(day()), first_shape(numbered)).await;
                match talk.found(&reply) {
                    Some(found) => all = found,
                    None => unread += 1,
                }
            }
            if !all.is_empty() {
                calls += 1;
                let reply = ask(talk.second(&all, day()), second_shape(&all)).await;
                all = agreed(all, &reply).unwrap_or_else(|| {
                    unread += 1;
                    Vec::new()
                });
            }
            if let Some(messages) = ends(&all, day()) {
                calls += 1;
                let reply = ask(messages, ends_shape(&all)).await;
                all = with_ends(all, Some(&reply), day());
                for f in with_a_day(&all) {
                    println!("  end {:?}, sure {}: {}", f.until, f.sure, f.words);
                }
            }
            let fits = |f: &Noticed, of: &[String]| of.iter().any(|w| f.words.contains(w));
            for f in &all {
                let good = fits(f, &one.keep) || fits(f, &one.may);
                match (good, f.sure) {
                    (true, true) => right += 1,
                    (true, false) => right_asked += 1,
                    (false, true) => wrong += 1,
                    (false, false) => wrong_asked += 1,
                }
                if !good {
                    let (lang, about) = (&one.lang, &one.about);
                    println!(
                        "  sure {}: {lang} {about}: {} ({:?})",
                        f.sure, f.words, f.is
                    );
                }
            }
            for words in &one.keep {
                if !all.iter().any(|f| f.words.contains(words)) {
                    missed += 1;
                    println!("  missed: {} {}: {words}", one.lang, one.about);
                }
            }
        }
        println!(
            "set {set}: {right} saved rightly, {wrong} saved wrongly, {right_asked} rightly asked about, \
             {wrong_asked} wrongly asked about, {missed} missed, {unread} unreadable, {calls} calls"
        );
    }
}
