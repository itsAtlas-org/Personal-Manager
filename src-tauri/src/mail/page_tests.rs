// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What may stay of a sender's page, and that nothing else does.

use super::*;

/// The tree in short: `div[class=a]{color:red}(words)`.
fn drawn(html: &str) -> String {
    fn one(n: &Node, out: &mut String) {
        let e = match n {
            Node::Words(w) => return out.push_str(w),
            Node::Element(e) => e,
        };
        out.push_str(e.tag);
        for (a, v) in &e.attrs {
            out.push_str(&format!("[{a}={v}]"));
        }
        for (s, v) in &e.style {
            out.push_str(&format!("{{{s}:{v}}}"));
        }
        if let Some(n) = e.picture {
            out.push_str(&format!("#{n}"));
        }
        out.push('(');
        e.inside.iter().for_each(|n| one(n, out));
        out.push(')');
    }
    let mut out = String::new();
    read(html).nodes.iter().for_each(|n| one(n, &mut out));
    out
}

#[test]
fn a_page_keeps_how_it_looks() {
    assert_eq!(
        drawn(
            "<!DOCTYPE html><html><head><title>No</title><meta charset=utf-8></head>\
             <body bgcolor=\"#FFFFFF\" class=\"main\" style=\"margin:0; color : #333\">\
             <h1 style='font-family:\"Segoe UI\", Arial; font-size: 24px !important'>Hello&nbsp;Sam &amp; co</h1>\
             <table width=\"600\" cellpadding=0 border=\"0\" align=center><tr><td colspan=2 valign=top>Pier</td></tr></table>\
             </body></html>"
        ),
        "div[bgcolor=#FFFFFF][class=pm-mail-body main]{margin:0}{color:#333}(\
         h1{font-family:\"Segoe UI\", Arial}{font-size:24px}(Hello\u{a0}Sam & co)\
         table[align=center][border=0][cellpadding=0][width=600](tr(td[colspan=2][valign=top](Pier))))"
    );
}

#[test]
fn nothing_that_runs_asks_or_covers_gets_through() {
    for (html, left) in [
        ("<script>alert(1)</script>a", "a"),
        ("<SCRIPT src=x>a</b></ScRiPt >b", "b"),
        ("<script>a", ""),
        ("<style>p{}</style><p>a", "p(a)"),
        ("<iframe src=\"https://example.org\">x</iframe>a", "a"),
        ("<svg><script>1</script><a href=\"https://example.org\">x</a></svg>a", "a"),
        ("<math><mi>x</mi></math>a", "a"),
        ("<object data=x><p>x</p></object>a", "a"),
        ("<embed src=x><link rel=stylesheet href=x><base href=x>a", "a"),
        ("<meta http-equiv=refresh content=\"0;url=https://example.org\">a", "a"),
        ("<form action=\"https://example.org\"><input name=pw><button onclick=x>Go</button></form>", "span(Go)"),
        ("<textarea><p>x</p></textarea><select><option>x</select>a", "a"),
        ("<p onclick=\"x\" onmouseover=x data-x=1 contenteditable tabindex=1 name=x>a</p>", "p(a)"),
        ("<video src=x autoplay><p>a</p></video>", "p(a)"),
        ("<noscript><img src=\"https://example.org/x.png\"></noscript>a", "a"),
        ("<!-- <p>x</p> -->a<!-->b<!--->c", "abc"),
        ("<p>a<!-- x", "p(a)"),
        ("<div style=\"display:none\">x<div>x</div></div>a", "a"),
        ("<div hidden>x</div>a<img hidden src=\"https://example.org/x.png\">", "a"),
        ("&lt;script&gt;x&lt;/script&gt;", "<script>x</script>"),
        ("a < b <3 </ 4", "a < b <3 </ 4"),
        ("<plaintext>a", "a"),
    ] {
        assert_eq!(drawn(html), left, "{html}");
    }
}

#[test]
fn a_style_is_one_from_the_list_with_a_plain_value() {
    let style = |css: &str| drawn(&format!("<p style=\"{css}\">a"));
    for gone in [
        "position:fixed",
        "position:absolute;top:0;left:0",
        "z-index:99",
        "transform:scale(9)",
        "background-image:url(https://example.org/x)",
        "background:url(https://example.org/x)",
        "color:expression(alert(1))",
        "behavior:url(x)",
        "-moz-binding:url(x)",
        "content:'x'",
        "width:url(x)",
        "width:var(--x)",
        "color:\\72 ed",
        "color:red}p{color:red",
        "font-family:&quot;x",
        "width:99999px",
        "margin-top:-9999px",
        "display:grid",
        "color:attr(x)",
        "color:rgb(1,2,3",
        "list-style:url(x)",
        "cursor:url(x)",
        "animation:x 1s",
        "filter:blur(1px)",
        "color:/*x*/red",
        "font-size:1e9px;color",
        "border-image:url(x)",
        "pointer-events:none",
        "--x:red",
        "color:",
    ] {
        let left = style(gone);
        assert!(
            left == "p(a)" || left == "p{font-size:1e9px}(a)",
            "{gone}: {left}"
        );
    }
    for (css, left) in [
        ("COLOR: Red", "{color:Red}"),
        (
            "background:#fff url('https://example.org/x;y.png') no-repeat",
            "{background-color:#fff}",
        ),
        ("background: none", "{background-color:transparent}"),
        (
            "background:rgba(0, 0, 0, .5)",
            "{background-color:rgba(0, 0, 0, .5)}",
        ),
        (
            "width:calc(100% - (2 * 8px))",
            "{width:calc(100% - (2 * 8px))}",
        ),
        (
            "border:1px solid #dddddd;;padding:0 4px",
            "{border:1px solid #dddddd}{padding:0 4px}",
        ),
        ("margin:0 auto", "{margin:0 auto}"),
        ("&#99;olor:red", "{color:red}"),
    ] {
        assert_eq!(style(css), format!("p{left}(a)"), "{css}");
    }
}

#[test]
fn a_link_goes_to_the_web_or_to_a_new_mail() {
    let href = |to: &str| drawn(&format!("<a href=\"{to}\" target=_top ping=x>a</a>"));
    for gone in [
        "javascript:alert(1)",
        "java&#115;cript:alert(1)",
        " JAVASCRIPT:x",
        "data:text/html,x",
        "file:///etc/passwd",
        "//example.org",
        "/x",
        "pmmod://localhost",
        "tel:123",
        "vbscript:x",
        "https://exam\u{202e}ple.org",
        "mailto:nobody",
        "blob:https://example.org/x",
        "",
    ] {
        assert_eq!(href(gone), "a(a)", "{gone}");
    }
    assert_eq!(
        href("https://example.org/?a=1&amp;b=2"),
        "a[href=https://example.org/?a=1&b=2](a)"
    );
    assert_eq!(
        href("MAILTO:ann@example.org"),
        "a[href=mailto:ann@example.org](a)"
    );
}

#[test]
fn a_picture_is_a_number_and_a_pixel_that_watches_is_none() {
    let page = read(
        "<img src=\"cid:%50ier@example.org\" alt=\"The pier\"><img src=\"https://example.org/a.png?x=1&amp;y=2\">\
         <img src=\"HTTP://example.org/b.gif\"><img src='cid:pier@example.org'>\
         <img src=\"data:image/png;base64,AA\nBB\"><img src=\"data:image/svg+xml,x\"><img src=\"/x.png\"><img>\
         <img src=\"https://example.org/open.gif\" width=1 height=1>\
         <img src=\"https://example.org/open.gif\" width=\"300\" style=\"width:1px;height:0\">\
         <img src=\"cid:dot\" width=1 height=1>",
    );
    assert_eq!(
        page.pictures,
        [
            Picture::Sent("pier@example.org".into()),
            Picture::Web("https://example.org/a.png?x=1&y=2".into()),
            Picture::Web("HTTP://example.org/b.gif".into()),
            Picture::Written("AABB".into()),
            Picture::Sent("dot".into()),
        ]
    );
    let numbers: Vec<_> = page
        .nodes
        .iter()
        .map(|n| match n {
            Node::Element(e) => e.picture,
            Node::Words(_) => None,
        })
        .collect();
    assert_eq!(
        numbers,
        [Some(0), Some(1), Some(2), Some(0), Some(3), Some(4)]
    );
    // The window is told a number. Where a picture is on the web stays in Rust.
    let told = serde_json::to_string(&page.nodes).unwrap();
    assert!(told.contains("The pier") && !told.contains("example.org") && !told.contains("cid"));
}

#[test]
fn ends_that_are_left_out_or_in_the_wrong_place_are_put_right() {
    for (html, tree) in [
        ("<p>a<p>b", "p(a)p(b)"),
        (
            "<ul><li>a<li>b<ul><li>c</ul><li>d</ul>e",
            "ul(li(a)li(bul(li(c)))li(d))e",
        ),
        (
            "<table> <tr> <td>a<td>b<tr><td>c</table>d",
            "table(tr(td(a)td(b))tr(td(c)))d",
        ),
        // A stray end inside a cell doesn't end what the table stands in.
        (
            "<div><table><tr><td>a</div>b</td></tr></table>c</div>d",
            "div(table(tr(td(ab)))c)d",
        ),
        ("<b>a<i>b</b>c</i>d", "b(ai(b))cd"),
        ("</p></table>a</body>b</html>c", "abc"),
        ("<body>a</body>b", "div[class=pm-mail-body](ab)"),
        (
            "<a href=x>a<a href=\"https://example.org\">b",
            "a(a)a[href=https://example.org](b)",
        ),
        ("<dl><dt>a<dd>b<dt>c</dl>", "dl(dt(a)dd(b)dt(c))"),
        ("a<br/>b<hr>c", "abr()bhr()c"),
        ("<o:p>a</o:p><v:rect>b</v:rect>", "ab"),
    ] {
        assert_eq!(drawn(html), tree, "{html}");
    }
}

#[test]
fn a_style_sheet_keeps_plain_rules() {
    let sheet = read(
        "<style type=\"text/css\"><!-- /* a } */ @import url(https://example.org/x.css);\
         body, .a > p, TD.b #c { color: red; position: fixed; }\
         html body.x { margin: 0 !important }\
         a:hover, p::before { color: red } [class~=x] { color: red }\
         @font-face { font-family: X; src: url(https://example.org/x) }\
         @media only screen and (max-width: 600px) { .a { width: 100% } }\
         @media only screen and (min-width:480px) { .half { width: 50% !important; max-width: 50% } }\
         @media (prefers-color-scheme: dark) { .a { color: white } }\
         .d { background: #eee url(x) } .e { } .f { color: re</styl } --></style><style>.g{color:blue}",
    )
    .sheet;
    assert_eq!(
        sheet,
        ".pm-mail-body,.a > p,TD.b #c{color:red;}\n\
         .pm-mail-body.x{margin:0 !important;}\n\
         @container (max-width:600px){.a{width:100%;}\n}\n\
         @container (min-width:480px){.half{width:50% !important;max-width:50%;}\n}\n\
         .d{background-color:#eee;}\n\
         .g{color:blue;}\n"
    );
    for bad in [
        "@",
        "{",
        "}",
        "a{",
        "@media{",
        "a{b",
        "/*",
        "*/a{color:red}",
        "a{color:red}}b{color:red}",
    ] {
        let out = read(&format!("<style>{bad}</style>")).sheet;
        assert!(
            !out.contains(['@', '<', '\\']) && out.matches('{').count() == out.matches('}').count()
        );
    }
}

#[test]
fn a_rule_for_a_phone_goes_by_the_columns_width() {
    for (asked, widths) in [
        ("screen and (max-width:480px)", Some("(max-width:480px)")),
        (
            "(MIN-WIDTH: 481px) and (max-width: 599.98px)",
            Some("(min-width:481px) and (max-width:599.98px)"),
        ),
        (
            "only screen and (max-device-width:480px), only screen and (max-width:480px)",
            Some("(max-width:480px)"),
        ),
        (
            "only screen and (max-width:480px) and (orientation:portrait)",
            None,
        ),
        ("not screen and (max-width:480px)", None),
        ("print", None),
        ("screen", None),
        ("(max-width:NaNpx)", None),
        ("(max-width:30em)", None),
        ("(max-width:480px;x)", None),
    ] {
        let sheet = read(&format!(
            "<style>@media {asked} {{ .a {{ color: red }} }}</style>"
        ))
        .sheet;
        let wanted = widths.map(|w| format!("@container {w}{{.a{{color:red;}}\n}}\n"));
        assert_eq!(sheet, wanted.unwrap_or_default(), "{asked}");
    }
}

#[test]
fn a_page_made_to_hurt_costs_little() {
    let deep = read(&"<div>".repeat(200_000));
    let depth = |p: &Page| {
        let (mut n, mut at) = (0, &p.nodes);
        while let Some(Node::Element(e)) = at.first() {
            (n, at) = (n + 1, &e.inside);
        }
        n
    };
    assert!(depth(&deep) <= MAX_DEPTH + 1);
    // Ends that match nothing, tags with no end, quotes that never close.
    for piece in [
        "</b>",
        "<b ",
        "<a href=\"",
        "<!--",
        "<style>",
        "&",
        "<svg>",
        "é<",
        "<table><tr><td>",
    ] {
        let _ = read(&piece.repeat(60_000));
    }
    let many = read(&"<i>a</i>".repeat(100_000));
    assert!(many.nodes.len() <= MAX_NODES);
    let css = format!("<style>{}</style>", ".a{color:red}".repeat(50_000));
    assert!(read(&css).sheet.len() <= MAX_SHEET);
}

#[test]
fn a_page_with_nothing_to_see_is_empty() {
    assert!(read(
        "<html><body> <div>&nbsp;</div><img src=\"https://example.org/x\" width=1 height=1></body>"
    )
    .is_empty());
    assert!(read("").is_empty());
    assert!(!read("<p>a").is_empty());
    assert!(!read("<img src=\"cid:x\">").is_empty());
}

#[test]
fn a_page_of_nothing_but_broken_tags_is_read_at_once() {
    for (first, again) in [
        ("", "<a"),
        ("", "</a"),
        ("", "<a \">\""),
        ("", "<x '>'"),
        ("<div hidden>", "<a"),
        ("<svg>", "<a \">\""),
        ("<svg>", "<a \""),
    ] {
        let html = format!("{first}{}", again.repeat(512 * 1024 / again.len()));
        let began = std::time::Instant::now();
        let _ = read(&html);
        // It takes a fraction of a second. Looking through the rest for each tag took minutes.
        let took = began.elapsed().as_secs();
        assert!(took < 20, "{first}{again} took {took} s");
    }
}
