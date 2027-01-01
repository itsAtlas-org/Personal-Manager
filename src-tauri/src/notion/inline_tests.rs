// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Formatted text as Markdown. That it means the same to PM's reader is tested over there, with the same
//! text (`src/lib/notionText.test.ts`, `fixtures/`).

use serde_json::json;

use super::super::markdown::{FileRef, Placed, Target};
use super::*;

struct Nowhere;

impl Around for Nowhere {
    fn page(&mut self, id: &PageId, written: Option<&str>) -> Target {
        Target {
            title: Some("Gear".into()),
            address: written.and_then(address).unwrap_or_else(|| id.at_notion()),
        }
    }
    fn file(&mut self, _: &FileRef) -> Placed {
        Placed::Nowhere
    }
}

fn run(text: &str, marks: &str) -> Value {
    let on = |mark: &str| marks.split(' ').any(|m| m == mark);
    let colour = marks.split(' ').find_map(|m| m.strip_prefix("c:"));
    json!({
        "type": "text",
        "plain_text": text,
        "href": marks.split(' ').find_map(|m| m.strip_prefix("to:")),
        "annotations": {
            "bold": on("bold"), "italic": on("italic"), "strikethrough": on("strike"),
            "underline": on("under"), "code": on("code"), "color": colour.unwrap_or("default"),
        },
    })
}

fn said(runs: &[(&str, &str)]) -> String {
    let runs: Vec<Value> = runs.iter().map(|(text, marks)| run(text, marks)).collect();
    inline(&json!(runs), Stands::default(), &mut Nowhere)
}

#[test]
fn marks_go_round_the_words_and_not_the_spaces() {
    assert_eq!(
        said(&[("Pack ", ""), ("the tent ", "bold"), ("first", "")]),
        "Pack **the tent** first"
    );
    assert_eq!(said(&[(" ", "bold"), ("a", ""), (" ", "italic")]), "a");
    assert_eq!(said(&[("one ", "italic"), ("two", "italic")]), "*one two*");
}

#[test]
fn marks_that_cross_are_nested() {
    assert_eq!(
        said(&[("a", "bold"), ("b", "bold italic"), ("c", "italic")]),
        "**a*b***c",
        "the slant that can't be told apart goes, the words stay"
    );
    assert_eq!(
        said(&[("a ", "bold"), ("b", "bold under"), (" c", "under")]),
        "**a <u>b</u>**<u> c</u>"
    );
    assert_eq!(said(&[("a", "strike"), ("b", "strike bold")]), "~~a**b**~~");
}

#[test]
fn a_letter_beside_a_mark_that_would_break_it_is_an_entity() {
    assert_eq!(said(&[("(a)", "bold"), ("b", "")]), "**(a)**&#98;");
    assert_eq!(said(&[("b", ""), ("(a)", "bold")]), "&#98;**(a)**");
    assert_eq!(said(&[("a", "bold"), ("b", "")]), "**a**b");
}

#[test]
fn words_that_look_like_markdown_stay_words() {
    for (text, md) in [
        ("# no heading", "\\# no heading"),
        ("#tag", "#tag"),
        ("- no point", "\\- no point"),
        ("1. no number", "1\\. no number"),
        ("2026. was", "2026\\. was"),
        ("> no quote", "\\> no quote"),
        ("a * b", "a * b"),
        ("a*b*c", "a\\*b\\*c"),
        ("snake_case_name", "snake_case_name"),
        ("_a_", "\\_a\\_"),
        ("`a`", "\\`a\\`"),
        ("[a](b)", "\\[a](b)"),
        ("a [b] c", "a [b] c"),
        ("[ ] no box", "\\[ ] no box"),
        ("<b>", "\\<b>"),
        ("1 < 2", "1 < 2"),
        ("&amp; & R&D;", "\\&amp; & R\\&D;"),
        ("---", "\\---"),
        ("===", "\\==="),
        ("| a |", "\\| a |"),
        ("C:\\x", "C:\\\\x"),
        ("~5", "\\~5"),
    ] {
        assert_eq!(said(&[(text, "")]), md);
    }
    assert_eq!(said(&[("one\n- two\n", "")]), "one\\\n\\- two");
}

#[test]
fn a_bare_address_takes_no_marks_with_it() {
    assert_eq!(
        said(&[("see http://k.example/a_b now", "")]),
        "see http://k.example/a_b now"
    );
    assert_eq!(
        said(&[("http://k.example/a*", "")]),
        "http&#58;//k.example/a\\*"
    );
    assert_eq!(
        said(&[("www.k.example", "bold"), ("x", "")]),
        "**www&#46;k.example**x"
    );
}

#[test]
fn a_run_that_closes_and_opens_stands_between_two_of_a_kind() {
    assert_eq!(said(&[("…", "bold"), ("b", "italic")]), "**…***&#98;*");
    assert_eq!(said(&[("a", "bold"), ("(", "italic")]), "**&#97;***(*");
}

#[test]
fn code_has_more_ticks_than_stand_in_it() {
    assert_eq!(said(&[("a", "code")]), "`a`");
    assert_eq!(said(&[("a`b``c", "code")]), "```a`b``c```");
    assert_eq!(said(&[("`a", "code")]), "`` `a ``");
    assert_eq!(said(&[("a\nb", "code")]), "`a b`");
}

#[test]
fn only_web_and_mail_addresses_are_links() {
    assert_eq!(
        said(&[("here", "to:https://example.com/a(b)|c")]),
        "[here](https://example.com/a%28b%29%7Cc)"
    );
    assert_eq!(
        said(&[("write", "to:mailto:a@example.com")]),
        "[write](mailto:a@example.com)"
    );
    for bad in [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "data:text/html,x",
        "x",
    ] {
        assert_eq!(said(&[("here", &format!("to:{bad}"))]), "here");
    }
    assert_eq!(
        said(&[("a]b[c", "to:https://example.com/")]),
        "[a\\]b\\[c](https://example.com/)"
    );
    assert_eq!(
        said(&[("wow!", ""), ("x", "to:https://example.com/")]),
        "wow\\![x](https://example.com/)"
    );
}

#[test]
fn colours_are_ones_pms_editor_keeps() {
    assert_eq!(
        said(&[("red", "c:red"), (" and ", ""), ("lit", "c:yellow_background")]),
        "<span style=\"color:#c5221f\">red</span> and <mark style=\"background-color:#fff176\">lit</mark>"
    );
    assert_eq!(said(&[("x", "c:mauve")]), "x");
}

#[test]
fn mentions_say_what_they_mean() {
    let id = "0123456789abcdef0123456789abcdef";
    let mention = |kind: &str, what: Value, text: &str| {
        json!([{ "type": "mention", "mention": { "type": kind, kind: what }, "plain_text": text,
                 "annotations": {}, "href": null }])
    };
    let said = |runs: Value| inline(&runs, Stands::default(), &mut Nowhere);
    assert_eq!(
        said(mention(
            "date",
            json!({ "start": "2026-05-01", "end": null }),
            "2026-05-01"
        )),
        "01-05-2026"
    );
    assert_eq!(
        said(mention("user", json!({ "id": "x" }), "@Kim Example")),
        "@Kim Example"
    );
    assert_eq!(
        said(mention("page", json!({ "id": id }), "Untitled")),
        format!("[Gear](https://www.notion.so/{id})")
    );
}

#[test]
fn a_cell_is_one_line_without_bars() {
    let stands = Stands {
        cell: true,
        ..Stands::default()
    };
    let runs = json!([run("a|b\nc", ""), run("x|y", "code")]);
    assert_eq!(inline(&runs, stands, &mut Nowhere), "a\\|b c`x\\|y`");
}

/// Formatting in every mixture, which Markdown has few rules for and many traps. `fixtures/mixtures.json` has
/// the runs and what they become, and the page's own reader says whether that looks the same
/// (`src/lib/notionText.test.tsx`).
///
/// After a change here, try many more than are kept: `PM_WRITE_FIXTURES=20000 cargo test mixtures`, then
/// `npx vitest run src/lib/notionText.test.tsx`, then `PM_WRITE_FIXTURES=1` for the ones that are kept.
#[test]
fn mixtures_of_formatting() {
    let at = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/src/notion/fixtures/mixtures.json"
    );
    let write = std::env::var("PM_WRITE_FIXTURES").ok();
    let many = write.as_ref().and_then(|n| n.parse().ok()).unwrap_or(0);
    let mut seed = 7u64;
    let mut pick = |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % n as u64) as usize
    };
    let words = [
        "a",
        "tent",
        " ",
        "b ",
        " c",
        "(d)",
        "“e”",
        "f.",
        "*",
        "_g_",
        "`",
        "[h]",
        "](",
        "!",
        "1.",
        "- i",
        "#",
        "é",
        "你好",
        "x_y",
        "<u>",
        "&amp;",
        "~",
        "\\",
        "\n",
        "|",
        "…",
        "http://k.example/l_m",
        "www.k.example",
        "j_k@l.example",
        ":",
        ")",
        "न",
    ];
    let marks = [
        "bold",
        "italic",
        "strike",
        "under",
        "code",
        "c:red",
        "c:blue_background",
        "to:https://example.com/p",
    ];
    let mut lines = Vec::new();
    for _ in 0..many.max(250) {
        let mut runs: Vec<(String, String)> = Vec::new();
        for _ in 0..1 + pick(5) {
            let text: String = (0..1 + pick(3)).map(|_| words[pick(words.len())]).collect();
            let marks: Vec<&str> = marks.iter().filter(|_| pick(5) == 0).copied().collect();
            runs.push((text, marks.join(" ")));
        }
        let given: Vec<(&str, &str)> = runs.iter().map(|(t, m)| (t.as_str(), m.as_str())).collect();
        lines.push(json!([given, said(&given)]).to_string());
    }
    let all = format!("[\n{}\n]\n", lines.join(",\n"));
    if write.is_some() {
        std::fs::write(at, &all).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string(at).unwrap().replace("\r\n", "\n"),
        all
    );
}
