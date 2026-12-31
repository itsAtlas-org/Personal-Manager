// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

fn english(line: &str) -> String {
    in_english(&fold(line))
}

fn left(line: &str) -> Vec<String> {
    read(&fold(line)).left
}

#[test]
fn a_line_in_english_comes_back_as_it_is() {
    for line in [
        "what was decided in the harbour meeting?",
        "die in rome",
        "i am in berlin, what is on?",
        "bring me the plan",
        "the post is new",
        "harbour status?",
        "remind me to call anna tomorrow",
        "wat moet ik nog doen voor rio?",
        "",
        "12-5",
        // Japanese shares characters with Chinese, and not what they say.
        "明日の会議は何時ですか",
    ] {
        assert_eq!(in_english(line), line);
    }
}

#[test]
fn words_end_where_a_reader_says_they_do() {
    let all = |text: &'static str| words(text).collect::<Vec<_>>();
    assert_eq!(all("मीटिंग कल है।"), ["मीटिंग", "कल", "है"]);
    assert_eq!(all("PM能做什么？"), ["PM", "能做什么"]);
    assert_eq!(all("don't stop ✔️ 3pm"), ["don", "t", "stop", "3pm"]);
    assert_eq!(pieces("和小明 ok"), ["和小", "小明", "ok"]);
}

#[test]
fn every_phrase_is_read_as_its_own_language_writes_it() {
    // A phrase with a sign in it would lose the sign, and be another phrase.
    for lang in [Lang::German, Lang::Hindi, Lang::Chinese] {
        let table = table(lang);
        assert!(!table.phrases.contains_key(""), "{lang:?}");
        for (first, then, meant) in &table.apart {
            assert!(!first.is_empty() && !then.is_empty(), "{lang:?} {meant}");
        }
    }
}

#[test]
fn german() {
    for (line, says) in [
        ("Was steht heute an?", "what s on"),
        (
            "Welche Termine habe ich nächste Woche?",
            "appointments have i next week",
        ),
        ("Was ist bis Freitag fällig?", "by friday is due"),
        ("Was habe ich gestern gemacht?", "did i do"),
        (
            "Neue Aufgabe: Angebot für Harbour schreiben",
            "new task: angebot",
        ),
        ("Füge eine Aufgabe hinzu: Milch kaufen", "add task: milch"),
        ("Aufgabe: Milch", "todo: milch"),
        ("Was gibt es Neues?", "what s new?"),
        ("Was habe ich vor zwei Wochen getan?", "two weeks ago"),
        ("Habe ich am 12.5. Zeit?", "12-5"),
        ("Wann ist die Rechnung vom 03.02.2027 fällig?", "3-2-2027"),
        ("Was ist naechste Woche?", "next week"),
        ("Termine im März", "in march"),
        ("Termine am 5. Mai", "5 may"),
        ("Und am Mittwoch?", "and on wednesday?"),
        ("Guten Morgen", "good morning"),
        (
            "Erinnere mich daran, die Bank anzurufen",
            "remind me to bank",
        ),
    ] {
        assert!(english(line).contains(says), "{line}: {}", english(line));
    }
    assert_eq!(
        left("Was ist mit dem Angebot für Harbour am Freitag?"),
        ["angebot", "harbour"]
    );
    assert_eq!(left("Wann ist der Flug?"), ["flug"]);
}

#[test]
fn hindi() {
    for (line, says) in [
        ("आज मेरी कौन सी मीटिंग हैं?", "my what meeting"),
        ("कल कोई मीटिंग है?", "tomorrow any meeting do i have"),
        ("कल मैंने क्या किया?", "yesterday did i do"),
        ("परसों कौन सी मीटिंग थी?", "before yesterday"),
        ("शुक्रवार तक क्या पूरा करना है?", "friday"),
        ("अगले 5 दिनों में मेरा शेड्यूल क्या है?", "next 5 days"),
        ("3 दिन पहले क्या हुआ?", "3 days ago"),
        ("५ मार्च को क्या है?", "5 march"),
        ("मार्च में क्या है?", "in march"),
        ("और बुधवार को?", "and wednesday?"),
        ("नया काम: दूध लाना", "new task: दूध"),
    ] {
        assert!(english(line).contains(says), "{line}: {}", english(line));
    }
    assert!(english("मुझे याद दिलाना कि कल बैंक जाना है").starts_with("remind me to tomorrow"));
    assert_eq!(left("अनीता का जन्मदिन कब है?"), ["अनीता"]);
}

#[test]
fn chinese() {
    for (line, says) in [
        ("我今天有什么会议？", "my today"),
        ("明天有会吗", "tomorrow have meeting do i have?"),
        ("昨天我做了什么？", "did i do"),
        ("提醒我明天给银行打电话", "remind me to tomorrow 银行"),
        ("添加任务：写报价", "add task: 写报价"),
        ("待办：买牛奶", "todo: 买牛奶"),
        ("下周三之前要完成什么？", "by next wednesday"),
        ("未来3天我的日程", "next 3 days my schedule"),
        ("两周前我们讨论了什么？", "2 weeks ago"),
        ("三天后", "in 3 days"),
        ("5月12日我有空吗？", "12-5"),
        ("2027年1月5日有什么安排", "2027-1-5"),
        ("十月有哪些节日？", "in october"),
        ("二十五号之前", "二十五"),
        ("那周四呢？", "how about thursday?"),
        ("改到下午三点半", "move to afternoon 3 half"),
        ("我怎么连接日历？", "how do i 连接 calendar?"),
    ] {
        assert!(english(line).contains(says), "{line}: {}", english(line));
    }
    // A question where English has one: at its start, and with its mark.
    assert!(english("小明的生日是什么时候").starts_with("when "));
    assert!(english("小明的生日是什么时候").ends_with('?'));
    // The weather of a day is nobody's own.
    assert!(!english("明天有雨吗").contains("do i have"));
    // What names something stays whole, though its characters mean something by themselves.
    assert_eq!(left("张和平的电话是多少"), ["张和平"]);
    assert_eq!(left("把和小明的会议改到周五"), ["小明"]);
    assert_eq!(left("我妈妈的生日"), ["妈妈"]);
}

#[test]
fn what_asks_is_not_put_on_the_list() {
    assert!(english("提醒我明天有什么会议？").starts_with("tell me"));
    assert!(english("Erinnere mich, was heute ansteht?").starts_with("tell me"));
}

#[test]
fn passages_of_chinese_follow_each_other_without_a_space() {
    let all = ["开会。", "明天", "见", "Ann", "and", "你", "good.", "好"].map(String::from);
    assert_eq!(joined(&all), "开会。明天见 Ann and 你 good. 好");
    assert_eq!(joined(&[]), "");
}
