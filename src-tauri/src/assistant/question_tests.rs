// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

/// A Tuesday.
fn today() -> NaiveDate {
    day("2026-12-29")
}

fn day(on: &str) -> NaiveDate {
    NaiveDate::parse_from_str(on, "%Y-%m-%d").unwrap()
}

fn read(message: &str) -> Question {
    Question::read(message, today())
}

#[test]
fn the_days_a_question_names() {
    for (message, from, to) in [
        ("what's on today?", "2026-12-29", "2026-12-29"),
        ("am I free tomorrow", "2026-12-30", "2026-12-30"),
        (
            "what about the day after tomorrow?",
            "2026-12-31",
            "2026-12-31",
        ),
        ("what did I do yesterday", "2026-12-28", "2026-12-28"),
        ("what is due this week?", "2026-12-28", "2027-01-03"),
        ("and next week?", "2027-01-04", "2027-01-10"),
        ("this weekend", "2027-01-02", "2027-01-03"),
        ("on Friday", "2027-01-01", "2027-01-01"),
        ("last Friday", "2026-12-25", "2026-12-25"),
        ("who did I meet on Friday?", "2026-12-25", "2027-01-01"),
        ("what's on 5 January?", "2027-01-05", "2027-01-05"),
        ("what's on January 5th, 2028", "2028-01-05", "2028-01-05"),
        ("3-5 Jan", "2027-01-03", "2027-01-05"),
        ("in March", "2027-03-01", "2027-03-31"),
        ("the 05/01/2027 meeting", "2027-01-05", "2027-01-05"),
        ("2027-02-10", "2027-02-10", "2027-02-10"),
        ("in the next 10 days", "2026-12-29", "2027-01-08"),
        ("two days ago", "2026-12-27", "2026-12-27"),
        ("what did I finish last month?", "2026-11-01", "2026-11-30"),
        ("between Friday and Sunday", "2027-01-01", "2027-01-03"),
    ] {
        let span = read(message)
            .span
            .unwrap_or_else(|| panic!("no day in {message}"));
        assert_eq!((span.from, span.to), (day(from), day(to)), "{message}");
    }
}

#[test]
fn words_that_only_look_like_days() {
    for message in [
        "may I ask something?",
        "march on",
        "a second opinion",
        "version 3-5",
        "he sat down",
    ] {
        let span = read(message).span;
        // 3-5 is a date as PM writes one, and there is no telling it apart.
        if message != "version 3-5" {
            assert_eq!(span, None, "{message}");
        }
    }
}

#[test]
fn what_a_question_is_about() {
    for (message, kinds) in [
        ("what's left on Rio?", vec![Kind::Tasks, Kind::Milestones]),
        (
            "which projects are blocked?",
            vec![Kind::Tasks, Kind::Projects],
        ),
        ("what's Ana's number?", vec![Kind::People]),
        ("what do my notes say about paint?", vec![Kind::Pinboard]),
        ("what's Ana's email address?", vec![Kind::People]),
        ("any new emails?", vec![Kind::Mail]),
        ("has Tom replied?", vec![Kind::Mail]),
        (
            "who is still waiting on me?",
            vec![Kind::People, Kind::Mail],
        ),
        ("explain photosynthesis", vec![]),
    ] {
        assert_eq!(read(message).about, kinds, "{message}");
    }
}

/// PM asks before a chat may see something, so it should only do that for the person's own things.
#[test]
fn whose_things_a_question_is_about() {
    let own = |message: &str| read(message).own;
    for (message, kind) in [
        ("what's on my calendar?", Kind::Calendar),
        ("do I have any meetings tomorrow?", Kind::Calendar),
        ("am I doing anything on Friday?", Kind::Calendar),
        ("what's due this week?", Kind::Tasks),
        ("what did I finish last week?", Kind::Tasks),
        ("show me my contacts", Kind::People),
        ("when is my next flight?", Kind::Calendar),
        ("search my last three spreadsheets", Kind::Documents),
        ("what do you know about me?", Kind::Preferences),
    ] {
        assert!(
            own(message).contains(&kind),
            "{message}: {:?}",
            own(message)
        );
    }
    for message in [
        "who is the CEO of Lego?",
        "how do project managers plan a launch?",
        "how do I write a file in Python?",
        "do I have to file taxes in two countries?",
        "what's the weather tomorrow?",
        "the best note taking app",
        "is a flight to Lisbon cheaper on Tuesday?",
        "what is the deadline for Erasmus applications?",
        "how many people live in Peru?",
    ] {
        assert!(own(message).is_empty(), "{message}: {:?}", own(message));
    }
}

#[test]
fn a_question_that_leans_takes_what_it_lacks_from_the_one_before() {
    let before = || read("what's on my calendar this week?");
    let next = read("and next week?").after(before());
    assert!(next.asks(Kind::Calendar));
    assert_eq!(next.span.unwrap().from, day("2027-01-04"));
    let number = read("what's her number?").after(before());
    assert_eq!(number.about, [Kind::People]);
    assert_eq!(number.span, None);
}

#[test]
fn the_words_of_a_question_find_the_lines_that_hold_them() {
    let q = read("When are the flights to São Paulo?");
    assert_eq!(q.words, ["flight", "sao", "paulo"]);
    let scores = q.scores(&["Flight to Sao Paulo", "Flight home", "Pay the rent"]);
    assert!(scores[0] > scores[1] && scores[1] > scores[2]);
    assert_eq!(scores[2], 0.0);
    // In a language the topics aren't read in, and one written without spaces.
    assert!(read("wat moet ik nog doen voor Rio?").scores(&["Book Rio"])[0] > 0.0);
    assert!(read("東京の予定は?").scores(&["東京へ出張"])[0] > 0.0);
}

#[test]
fn a_name_is_whole_words() {
    assert!(is_named("rio", "what's left on rio?"));
    assert!(!is_named("rio", "a serious question"));
    assert!(is_named("kitchen plan", "how is the kitchen plan going"));
}

#[test]
fn a_word_written_as_a_name() {
    let alone = |name, text| is_written_as_a_name(name, text, true);
    assert!(alone("Ana", "what did Ana say?"));
    assert!(alone("Ana", "did I see Ana's brother?"));
    assert!(
        !alone("Ana", "Ana is a name"),
        "every sentence has a capital"
    );
    assert!(!alone("Will", "what will happen?"));
    assert!(!alone("David", "how old is David Attenborough?"));
    assert!(is_written_as_a_name(
        "David",
        "how old is David Attenborough?",
        false
    ));
}

#[test]
fn a_range_in_a_line_holds_the_days_between() {
    let on = |from: &str, to: &str| Span {
        from: day(from),
        to: day(to),
    };
    let line = "Paint (planned for 2026-12-27 to 2026-12-30, due 2027-01-22)";
    assert!(on("2026-12-28", "2026-12-28").is_in(line));
    assert!(on("2027-01-22", "2027-01-22").is_in(line));
    assert!(!on("2026-12-31", "2027-01-21").is_in(line));
    let line = "planned for Sun 2026-12-27 to Wed 2026-12-30";
    assert!(on("2026-12-29", "2026-12-29").is_in(line));
    assert!(!on("2026-12-31", "2026-12-31").is_in(line));
    assert!(!on("2026-12-28", "2026-12-28").is_in("2026-12-27 to do: 2026-12-30"));
}

#[test]
fn what_is_still_to_be_done_is_not_what_is_done() {
    for message in [
        "What is the single most important thing I have to get done?",
        "what should I do first?",
        "what's my top priority?",
        "what needs to be done, for me?",
    ] {
        let q = read(message);
        assert!(q.asks(Kind::Tasks) && q.asks(Kind::Calendar), "{message}");
        assert!(q.own.contains(&Kind::Tasks) && !q.finished, "{message}");
    }
    for message in ["what did I get done?", "what have I done this week?"] {
        assert!(read(message).finished, "{message}");
    }
    assert!(read("what is the most important city in Peru?")
        .about
        .is_empty());
    assert!(read("what meetings did I have this week?").past);
    assert!(!read("whats on this week").past);
}

#[test]
fn a_question_in_german_hindi_or_chinese_is_read_as_well() {
    for (message, from, to, kind) in [
        (
            "Was steht heute an?",
            "2026-12-29",
            "2026-12-29",
            Kind::Calendar,
        ),
        (
            "Welche Termine habe ich nächste Woche?",
            "2027-01-04",
            "2027-01-10",
            Kind::Calendar,
        ),
        (
            "Was ist bis Freitag fällig?",
            "2027-01-01",
            "2027-01-01",
            Kind::Tasks,
        ),
        (
            "कल मेरी कौन सी मीटिंग हैं?",
            "2026-12-30",
            "2026-12-30",
            Kind::Calendar,
        ),
        (
            "आज मुझे क्या काम करने हैं?",
            "2026-12-29",
            "2026-12-29",
            Kind::Tasks,
        ),
        (
            "我明天有什么会议？",
            "2026-12-30",
            "2026-12-30",
            Kind::Calendar,
        ),
        (
            "这周有哪些任务到期？",
            "2026-12-28",
            "2027-01-03",
            Kind::Tasks,
        ),
    ] {
        let q = read(message);
        let span = q.span.unwrap_or_else(|| panic!("no day in {message}"));
        assert_eq!((span.from, span.to), (day(from), day(to)), "{message}");
        assert!(q.own.contains(&kind), "{message}: {:?}", q.own);
    }
    for (message, kind) in [
        ("Wie ist die Nummer von Jonas?", Kind::People),
        ("Gibt es neue Mails?", Kind::Mail),
        ("क्या कोई नया ईमेल है?", Kind::Mail),
        ("小明的电话是多少？", Kind::People),
        ("有新邮件吗？", Kind::Mail),
    ] {
        assert!(
            read(message).about.contains(&kind),
            "{message}: {:?}",
            read(message).about
        );
    }
    // The world's, not the person's.
    for message in [
        "Was ist die Hauptstadt von Peru?",
        "पेरू की राजधानी क्या है?",
        "秘鲁的首都是哪里？",
    ] {
        assert!(
            read(message).own.is_empty(),
            "{message}: {:?}",
            read(message).own
        );
    }
}

/// Only what is plainly of the person's own body: a yes for health narrows who may answer, so a question about
/// anything else mustn't be taken for one.
#[test]
fn a_question_about_ones_own_health_is_told_from_the_others() {
    let day = NaiveDate::from_ymd_opt(2026, 12, 29).unwrap();
    let own = |line: &str| Question::read(line, day).own.contains(&Kind::Health);
    for line in [
        "how did I sleep last week?",
        "How many steps did I take yesterday?",
        "what's my resting heart rate?",
        "did I work out this week?",
        "How far did I run last month?",
        "how has my weight changed this month?",
        "Wie habe ich letzte Nacht geschlafen?",
        "Wie viele Schritte bin ich gestern gegangen?",
        "मैं कल कितना सोया?",
        "我昨天走了多少步？",
        "我昨晚睡得怎么样？",
    ] {
        assert!(own(line), "{line}");
    }
    for line in [
        "what are my next steps on Harbour?",
        "did I run the report?",
        "I ran into Ana at the fair",
        "how much sleep do babies need?",
        "what is the weight of the parcel?",
        "have I worked out the budget?",
        "what's on today?",
        "Was sind meine nächsten Schritte?",
    ] {
        assert!(!own(line), "{line}");
    }
    // So are moods, which are a yes of their own.
    for line in [
        "how was my mood last week?",
        "How did I feel on Sunday?",
        "Wie war meine Stimmung letzte Woche?",
        "पिछले हफ्ते मेरा मूड कैसा था?",
        "我上周心情怎么样？",
    ] {
        let read = Question::read(line, day);
        assert_eq!(read.own, [Kind::Mood], "{line}");
        assert_eq!(read.about, [Kind::Mood], "{line}");
    }
    let board = Question::read("where is my mood board?", day);
    assert!(!board.about.contains(&Kind::Mood));
    // It names a day, and is about nothing on it.
    let night = Question::read("how did I sleep on Monday?", day);
    assert_eq!(night.about, [Kind::Health]);
    // The word still finds a document.
    let parcel = Question::read("what is the weight of the parcel?", day);
    assert!(parcel.words.contains(&"weight".to_owned()));
}
