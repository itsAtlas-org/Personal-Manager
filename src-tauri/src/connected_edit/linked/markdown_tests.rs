// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

fn blocks(text: &str) -> Vec<Value> {
    read(text).into_iter().map(|placed| placed.block).collect()
}

const PICTURE: &str = "pictures/0123456789abcdef0123456789abcdef.png";

fn sample() -> String {
    format!(
        "# The plan\n\nWe **meet** *at 5 \\* 2* [here](https://example.org/a) and <u>there</u>.\n\n\
         - one\n- [ ] two\n   1. <span style=\"color:#c5221f\">deep</span>\n- [x] three\n\n\
         > said\n> twice\n\n<div align=\"center\">\n\nin the middle\n\n</div>\n\n\
         ```\nlet a = 1;\n\nlet b = 2;\n```\n\n![a map|400]({PICTURE})\n\n---\n\n\
         | a | b\\|c |\n| --- | --- |\n| **d** |  |\n\nend\\\nof it"
    )
}

#[test]
fn a_text_is_read_as_the_engines_blocks() {
    let read = blocks(&sample());
    let wanted = json!([
        { "t": "p", "s": "h1", "r": [{ "x": "The plan" }] },
        { "t": "p", "r": [
            { "x": "We " }, { "x": "meet", "b": true }, { "x": " " }, { "x": "at 5 * 2", "i": true },
            { "x": " " }, { "x": "here", "href": "https://example.org/a" }, { "x": " and " },
            { "x": "there", "u": true }, { "x": "." }
        ] },
        { "t": "p", "li": { "o": false, "l": 0 }, "r": [{ "x": "one" }] },
        { "t": "p", "li": { "o": false, "l": 0 }, "r": [{ "x": "☐ two" }] },
        { "t": "p", "li": { "o": true, "l": 1 }, "r": [{ "x": "deep", "c": "#c5221f" }] },
        { "t": "p", "li": { "o": false, "l": 0 }, "r": [{ "x": "☑ three" }] },
        { "t": "p", "s": "quote", "r": [{ "x": "said twice" }] },
        { "t": "p", "a": "center", "r": [{ "x": "in the middle" }] },
        { "t": "p", "s": "code", "r": [{ "x": "let a = 1;" }] },
        { "t": "p", "s": "code", "r": [] },
        { "t": "p", "s": "code", "r": [{ "x": "let b = 2;" }] },
        { "t": "p", "r": [{ "at": 0, "what": PICTURE, "alt": "a map", "w": 400 }] },
        { "t": "rule" },
        { "t": "table", "rows": [
            { "c": [{ "b": [{ "t": "p", "r": [{ "x": "a" }] }] }, { "b": [{ "t": "p", "r": [{ "x": "b|c" }] }] }] },
            { "c": [{ "b": [{ "t": "p", "r": [{ "x": "d", "b": true }] }] }, { "b": [{ "t": "p", "r": [] }] }] }
        ] },
        { "t": "p", "r": [{ "x": "end\nof it" }] }
    ]);
    for (n, (got, want)) in read.iter().zip(wanted.as_array().unwrap()).enumerate() {
        assert_eq!(got, want, "block {n}");
    }
    assert_eq!(read.len(), wanted.as_array().unwrap().len());
}

#[test]
fn what_is_written_reads_the_same_again() {
    let read = blocks(&sample());
    let text = markdown(&read);
    assert_eq!(blocks(&text), read, "{text}");
    assert_eq!(markdown(&blocks(&text)), text);
}

#[test]
fn one_block_changes_and_every_other_letter_stays() {
    let text = "Title\n=====\n\n* one\n* two   \n\n\n__bold__ stays\n\n~~~js\na\nb\n~~~\n\nlast\n";
    let placed = read(text);
    let all = |n: usize| Piece::Kept(n);
    let same: Vec<Piece> = (0..placed.len()).map(all).collect();
    assert_eq!(written(text, &placed, &same), text);

    let mut one: Vec<Piece> = (0..placed.len()).map(all).collect();
    one[2] = Piece::New(json!({ "t": "p", "li": { "o": false, "l": 0 }, "r": [{ "x": "2" }] }));
    assert_eq!(
        written(text, &placed, &one),
        "Title\n=====\n\n* one\n- 2\n\n__bold__ stays\n\n~~~js\na\nb\n~~~\n\nlast\n"
    );

    // A line of the code is new, so all of it is written again, and the rest stays.
    let mut code: Vec<Piece> = (0..placed.len()).map(all).collect();
    code[4] = Piece::New(json!({ "t": "p", "s": "code", "r": [{ "x": "A" }] }));
    assert_eq!(
        written(text, &placed, &code),
        "Title\n=====\n\n* one\n* two   \n\n\n__bold__ stays\n\n```\nA\nb\n```\n\nlast\n"
    );
}

#[test]
fn letters_that_markdown_would_read_stay_letters() {
    for words in [
        "1. not a list",
        "# nor this",
        "- or this",
        "a*b*c",
        "<u>x</u>",
        "AT&T; &amp; co",
        "snake_case_name",
        "a\\",
        "`tick`",
        "| a | b |",
        "+ 1",
        "=====",
        "> no",
        "[x](y)",
        "![x](y)",
        "~~no~~",
        "https://x.org/a_b_c",
        "2) no",
        "    four spaces",
        "***",
        "---",
        "a\n- b\n# c",
    ] {
        let block = json!({ "t": "p", "r": [{ "x": words }] });
        let text = markdown(std::slice::from_ref(&block));
        let again = blocks(&text);
        assert_eq!(again.len(), 1, "{words:?} as {text:?}");
        assert_eq!(words_of(&again[0]), words.trim(), "{text:?}");
    }
}

#[test]
fn marks_that_cant_be_told_from_letters_go_and_the_words_stay() {
    let block = json!({ "t": "p", "r": [{ "x": "a." , "b": true }, { "x": "b" }] });
    let said = as_said(&block).unwrap();
    assert_eq!(words_of(&said), "a.b");
}
