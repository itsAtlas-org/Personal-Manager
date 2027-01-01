# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Tests for writing an edit back into a connected document (`pm_edit*.py`), on files
made here.

The promise under test: what wasn't edited is the same afterwards, to the letter, and what PM
doesn't show (a typeface, a bookmark, a comment, the end of a section) is still there.

Run: `python sidecar/test_pm_edit.py` (or `just sidecar-test`).
"""

import base64
import copy
import importlib.util
import io
import os
import random
import re
import tempfile
import unittest
import zipfile
from unittest import mock

import fake_google_docs
import pm_edit
import pm_edit_google as G
import pm_edit_word as E
import pm_sidecar
from pm_edit import CantSave

_HAS_LIBRARIES = all(importlib.util.find_spec(name) for name in ("lxml", "PIL"))

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
TYPES = "http://schemas.openxmlformats.org/package/2006/content-types"
STYLES = f"""<w:styles xmlns:w="{W}">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Kop1"><w:name w:val="heading 1"/>
<w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
</w:styles>"""

FONT = '<w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"/><w:spacing w:val="12"/></w:rPr>'


def p(*runs, about=""):
    return f"<w:p>{f'<w:pPr>{about}</w:pPr>' if about else ''}{''.join(runs)}</w:p>"


def r(text, look=""):
    return f'<w:r>{look}<w:t xml:space="preserve">{text}</w:t></w:r>'


def said(blocks):
    return ["".join(run.get("x", "#") for run in b.get("r", ())) for b in blocks]


@unittest.skipUnless(
    _HAS_LIBRARIES or os.environ.get("PM_REQUIRE_FASTEMBED") == "1",
    "the document engine's libraries aren't installed",
)
class WordTests(unittest.TestCase):
    def setUp(self):
        self._dir = tempfile.TemporaryDirectory()
        self.addCleanup(self._dir.cleanup)
        self.path = os.path.join(self._dir.name, "a.docx")

    def open(self, *body, extra=None):
        with zipfile.ZipFile(self.path, "w") as z:
            z.writestr("[Content_Types].xml", f'<Types xmlns="{TYPES}"/>')
            z.writestr(
                "word/document.xml",
                f'<w:document xmlns:w="{W}" xmlns:r="{R}"><w:body>{"".join(body)}</w:body>'
                "</w:document>",
            )
            z.writestr("word/styles.xml", STYLES)
            z.writestr("word/theme/theme1.xml", "<theme/>")
            for name, text in (extra or {}).items():
                z.writestr(name, text)
        self.shown = E.open_word(self.path)
        return copy.deepcopy(self.shown["blocks"])

    def save(self, now, was=None):
        data, differs = E.save_word(
            self.path, self.shown["mark"], was or copy.deepcopy(self.shown["blocks"]), now
        )
        self.assertEqual(differs, 0)
        self.zip = zipfile.ZipFile(io.BytesIO(data))
        text = self.zip.read("word/document.xml").decode()
        return re.search(r"<w:body>(.*)</w:body>", text, re.S).group(1)

    def test_new_words_look_like_those_beside_them_and_the_rest_stays(self):
        first = p(r("Left alone", FONT))
        now = self.open(first, p(r("Plain "), r("fancy", FONT), r(" end")))
        now[1]["r"] = [{"x": "Plain very fancy hat end now"}]
        out = self.save(now)
        self.assertIn(first, out)
        self.assertIn(r("fancy", FONT).replace(' xml:space="preserve"', ""), out)
        self.assertEqual(out.count("Garamond"), 4)
        self.assertEqual(self.zip.read("word/theme/theme1.xml"), b"<theme/>")

    def test_a_mark_changes_only_that_setting(self):
        now = self.open(p(r("one two", FONT)))
        now[0]["r"] = [{"x": "one "}, {"x": "two", "b": True, "c": "#ff0000", "h": "#ffff00"}]
        out = self.save(now)
        self.assertEqual(out.count("Garamond"), 4)
        self.assertRegex(
            out, r"<w:rFonts[^>]*/><w:b/><w:bCs/><w:color [^>]*FF0000[^>]*/><w:spacing [^>]*/>"
        )
        self.assertIn('<w:highlight w:val="yellow"/>', out)

    def test_bold_is_switched_off_by_name_where_the_style_is_bold(self):
        now = self.open(
            p(r("Loud"), about='<w:pStyle w:val="Shout"/>'),
            extra={},
        )
        self.assertEqual(now[0]["r"], [{"x": "Loud"}])
        styles = STYLES.replace(
            "</w:styles>",
            '<w:style w:type="paragraph" w:styleId="Shout"><w:name w:val="Shout"/>'
            "<w:rPr><w:b/></w:rPr></w:style></w:styles>",
        )
        with mock.patch(f"{__name__}.STYLES", styles):
            now = self.open(p(r("Loud"), about='<w:pStyle w:val="Shout"/>'))
        self.assertEqual(now[0]["r"], [{"x": "Loud", "b": True}])
        now[0]["r"] = [{"x": "Loud"}]
        self.assertIn('<w:b w:val="0"/>', self.save(now))

    def test_a_paragraph_split_in_two_keeps_both_looks_and_its_section(self):
        section = '<w:sectPr><w:pgSz w:w="100" w:h="200"/></w:sectPr>'
        now = self.open(
            p(r("First "), r("second", FONT), about=f'<w:jc w:val="center"/>{section}'),
            p(r("After")),
        )
        half = {**now[0], "r": [{"x": "second"}]}
        now[0]["r"] = [{"x": "First "}]
        out = self.save([now[0], half, now[1]])
        first, second, _ = out.split("</w:p>", 2)
        self.assertNotIn("sectPr", first)
        self.assertIn("sectPr", second)
        self.assertIn("Garamond", second)
        self.assertEqual(out.count('<w:jc w:val="center"/>'), 2)

    def test_two_paragraphs_joined_keep_both_looks(self):
        now = self.open(p(r("One ")), p(r("two", FONT)))
        now[0]["r"] = [{"x": "One two"}]
        out = self.save(now[:1])
        self.assertEqual(out.count("<w:p>"), 1)
        self.assertIn("Garamond", out)

    def test_deleting_a_paragraph_keeps_the_section_that_ended_in_it(self):
        now = self.open(p(r("Stays")), p(r("Goes"), about="<w:sectPr/>"), p(r("Last")))
        out = self.save([now[0], now[2]])
        self.assertNotIn("Goes", out)
        self.assertIn("sectPr", out.split("</w:p>")[0])

    def test_what_the_page_does_not_show_stays_in_its_place(self):
        now = self.open(
            p(
                '<w:bookmarkStart w:id="1" w:name="here"/>',
                r("Marked"),
                '<w:bookmarkEnd w:id="1"/>',
                '<w:commentRangeStart w:id="2"/>',
                r(" noted"),
                '<w:commentRangeEnd w:id="2"/><w:r><w:commentReference w:id="2"/></w:r>',
                '<w:del w:id="3"><w:r><w:delText>gone</w:delText></w:r></w:del>',
                r("secret", "<w:rPr><w:vanish/></w:rPr>"),
            )
        )
        self.assertEqual(said(now), ["Marked noted"])
        now[0]["r"] = [{"x": "Marked noted well"}]
        out = self.save(now)
        for part in ("bookmarkStart", "bookmarkEnd", "commentReference", "delText", "secret"):
            self.assertIn(part, out)
        self.assertLess(out.index("bookmarkEnd"), out.index("commentRangeStart"))

    def test_a_bookmark_that_reaches_into_a_deleted_paragraph_keeps_its_end(self):
        now = self.open(
            p('<w:bookmarkStart w:id="1" w:name="x"/>', r("Stays")),
            p(r("Goes"), '<w:bookmarkEnd w:id="1"/>'),
            p('<w:bookmarkStart w:id="2" w:name="y"/><w:bookmarkEnd w:id="2"/>', r("Too")),
        )
        out = self.save(now[:1])
        self.assertIn('<w:bookmarkEnd w:id="1"/>', out)
        self.assertNotIn('w:id="2"', out)

    def test_a_field_is_one_thing_and_a_link_field_is_text(self):
        def field(code, shown):
            return (
                '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
                f"<w:r><w:instrText>{code}</w:instrText></w:r>"
                '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
                f'{r(shown)}<w:r><w:fldChar w:fldCharType="end"/></w:r>'
            )

        now = self.open(
            p(r("Page "), field("PAGE", "4"), r(" of it")),
            p(field(' HYPERLINK "https://example.com/" ', "a site")),
        )
        self.assertEqual(now[0]["r"][1]["what"], "field")
        self.assertEqual(now[1]["r"], [{"x": "a site", "href": "https://example.com/"}])
        now[0]["r"][2]["x"] = " of this"
        now[1]["r"][0]["x"] = "a good site"
        out = self.save(now)
        self.assertEqual(out.count("instrText"), 4)
        self.assertIn("good", out)
        now[1]["r"] = [{"x": "a good site"}]
        self.assertEqual(self.save(now).count("instrText"), 2)

    def test_a_table_of_contents_is_kept_whole(self):
        now = self.open(
            p('<w:r><w:fldChar w:fldCharType="begin"/></w:r>', r("One")),
            p(r("Two"), '<w:r><w:fldChar w:fldCharType="end"/></w:r>'),
            p(r("Text")),
        )
        self.assertEqual([b["t"] for b in now], ["keep", "p"])
        self.assertEqual(said(now[0]["b"])[1], "Two")
        out = self.save([{"t": "keep", "k": now[0]["k"]}, {"t": "p", "r": [{"x": "New"}]}, now[1]])
        self.assertLess(out.index("Two"), out.index("New"))
        self.assertNotIn("fldChar", self.save([now[1]]))

    def test_a_link_is_made_and_taken_off(self):
        now = self.open(p(r("See this page")))
        now[0]["r"] = [
            {"x": "See "},
            {"x": "this", "href": "https://example.com/a"},
            {"x": " page"},
        ]
        out = self.save(now)
        self.assertRegex(out, r'<w:hyperlink r:id="rIdPm1"[^>]*><w:r>.*Hyperlink.*this')
        rels = self.zip.read("word/_rels/document.xml.rels").decode()
        self.assertIn('Target="https://example.com/a"', rels)
        now[0]["r"][1]["href"] = "file:///etc/passwd"
        with self.assertRaises(CantSave):
            self.save(now)

    def test_styles_and_lists_a_file_never_had_are_added_to_it(self):
        now = self.open(p(r("Title")), p(r("a")), p(r("b")), p(r("c")))
        now[0]["s"] = "h1"
        now[1]["s"] = "h2"
        now[2]["li"] = {"o": True, "l": 0}
        now[3]["li"] = {"o": True, "l": 1}
        out = self.save(now)
        self.assertIn('<w:pStyle w:val="Kop1"/>', out)  # its own, by whatever name
        self.assertIn('<w:pStyle w:val="Heading2"/>', out)
        self.assertEqual(out.count('<w:numId w:val="1"/>'), 2)
        types = self.zip.read("[Content_Types].xml").decode()
        self.assertIn("/word/numbering.xml", types)

    TABLE = (
        '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="10"/><w:gridCol w:w="20"/></w:tblGrid>'
        + "".join(
            "<w:tr>"
            + "".join(
                f'<w:tc><w:tcPr><w:shd w:fill="{fill}"/></w:tcPr>{p(r(f"{n}{at}"))}</w:tc>'
                for at, fill in (("a", "AAAAAA"), ("b", "BBBBBB"))
            )
            + "</w:tr>"
            for n in (1, 2)
        )
        + "</w:tbl>"
    )

    def test_a_table_gets_a_row_and_loses_a_column(self):
        now = self.open(self.TABLE)
        rows = now[0]["rows"]
        self.assertNotIn("fixed", now[0])
        for row in rows:
            row["c"].pop(0)
        rows.insert(1, {"c": [{"b": [{"t": "p", "r": [{"x": "new"}]}]}]})
        out = self.save(now)
        self.assertEqual(re.findall(r"<w:t[^>]*>(\w+)<", out), ["1b", "new", "2b"])
        self.assertEqual((out.count("BBBBBB"), out.count("AAAAAA")), (3, 0))
        self.assertEqual(re.findall(r"gridCol w:w=\"(\d+)", out), ["20"])

    def test_joined_cells_keep_their_shape(self):
        now = self.open(self.TABLE.replace("<w:tcPr>", '<w:tcPr><w:gridSpan w:val="1"/>', 1))
        self.assertTrue(now[0]["fixed"])
        now[0]["rows"][0]["c"][0]["b"][0]["r"] = [{"x": "other"}]
        self.assertIn("other", self.save(now))
        now[0]["rows"].pop()
        with self.assertRaises(CantSave):
            self.save(now)

    def test_files_that_must_not_be_changed_are_refused(self):
        locked = f'<w:settings xmlns:w="{W}"><w:documentProtection w:enforcement="1"/></w:settings>'
        for extra in ({"word/settings.xml": locked}, {"_xmlsignatures/sig1.xml": "<s/>"}):
            with self.assertRaises(CantSave):
                self.open(p(r("x")), extra=extra)

    def test_a_file_that_changed_meanwhile_is_not_written(self):
        now = self.open(p(r("x")))
        with open(self.path, "ab") as file:
            file.write(b" ")
        with self.assertRaises(CantSave):
            self.save(now)


def _cut(runs, at):
    """A paragraph's runs, split before this token."""
    left, right = [], []
    for run in runs:
        size = 1 if "at" in run else len(run["x"])
        if "at" in run or at <= 0 or at >= size:
            (left if at > 0 else right).append(run)
        else:
            left.append({**run, "x": run["x"][:at]})
            right.append({**run, "x": run["x"][at:]})
        at -= size
    return left, right


def scribble(rng, blocks):
    """A few of the things a person does in an editor."""
    for _ in range(rng.randint(1, 5)):
        boxes = [blocks]
        boxes += [
            cell["b"] for b in blocks if b["t"] == "table" for row in b["rows"] for cell in row["c"]
        ]
        box = rng.choice(boxes)
        n = rng.choice([i for i, b in enumerate(box) if b["t"] == "p"])
        block = box[n]
        size = len(pm_edit.tokens(block)[0])
        at, to = sorted((rng.randint(0, size), rng.randint(0, size)))
        left, rest = _cut(block["r"], at)
        middle, right = _cut(rest, to - at)
        what = rng.choice("type type cut mark split join new delete style side list".split())
        if what == "type":
            block["r"] = [*left, {"x": rng.choice(["new ", "ü€", "😀", "a\nb", "\t"])}, *rest]
        elif what == "cut":
            block["r"] = left + right
        elif what == "mark":
            key, value = rng.choice([("i", True), ("c", "#12ab34"), ("h", "#ffff00"), ("s", True)])
            middle = [{**run, key: value} if "x" in run else run for run in middle]
            block["r"] = left + middle + right
        elif what == "split":
            block["r"] = left
            box.insert(n + 1, {**block, "r": rest})
        elif what == "join" and n + 1 < len(box) and box[n + 1]["t"] == "p":
            block["r"] = block["r"] + box.pop(n + 1)["r"]
        elif what == "new":
            box.insert(n + 1, {"t": "p", "r": [{"x": "A new one"}]})
        elif what == "delete" and sum(b["t"] == "p" for b in box) > 1:
            box.pop(n)
        elif what == "style":
            block["s"] = rng.choice(["h1", "h3", "title", ""])
        elif what == "side":
            block["a"] = rng.choice(["left", "center", "justify"])
        elif what == "list":
            block["li"] = rng.choice([None, {"o": True, "l": 1}, {"o": False, "l": 0}])

    def test_what_a_document_of_pms_cant_hold_is_counted(self):
        from PIL import Image

        png, bmp = io.BytesIO(), io.BytesIO()
        Image.new("RGB", (4, 3), "red").save(png, "PNG")
        Image.new("RGB", (4, 3), "blue").save(bmp, "BMP")
        drawn = (
            '<w:r><w:drawing xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            '<a:blip r:embed="{}"/></w:drawing></w:r>'
        )
        body = (
            p(r("one"), '<w:r><w:footnoteReference w:id="2"/></w:r>', drawn.format("r1")),
            p(
                drawn.format("r2"),
                drawn.format("r3"),
                '<w:ins w:id="1"><w:r><w:t>x</w:t></w:r></w:ins>',
            ),
            "<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid><w:tr><w:tc><w:tcPr>"
            f'<w:gridSpan w:val="2"/></w:tcPr>{p(r("wide"))}</w:tc></w:tr></w:tbl>',
            p(),
        )
        kind = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"
        rels = "".join(
            f'<Relationship Id="r{n}" Type="{kind}" Target="media/{name}"/>'
            for n, name in enumerate(("a.png", "b.bmp", "c.emf"), 1)
        )
        home = "http://schemas.openxmlformats.org/package/2006/relationships"
        extra = {
            "word/_rels/document.xml.rels": f'<Relationships xmlns="{home}">{rels}</Relationships>',
            "word/media/a.png": png.getvalue(),
            "word/media/b.bmp": bmp.getvalue(),
            "word/media/c.emf": b"not one PM can read",
            "word/comments.xml": f'<w:comments xmlns:w="{W}"><w:comment/><w:comment/></w:comments>',
            "word/header1.xml": f'<w:hdr xmlns:w="{W}">{p(r("Page"))}</w:hdr>',
            "word/footer1.xml": f'<w:ftr xmlns:w="{W}">{p()}</w:ftr>',
        }
        blocks = self.open(*body, extra=extra)
        said = pm_sidecar.do_edit_holds({"path": self.path, "pictures": True})
        self.assertEqual(
            said["holds"],
            {"notes": 1, "joined": 1, "suggestions": 1, "comments": 2, "margins": 1, "pictures": 1},
        )
        first, second = said["pictures"]
        self.assertEqual(first["at"], blocks[0]["r"][-1]["at"])
        self.assertEqual(base64.b64decode(first["data"]), png.getvalue())
        # One in a form PM doesn't keep is the one the reader shows.
        self.assertNotEqual(base64.b64decode(second["data"]), bmp.getvalue())
        Image.open(io.BytesIO(base64.b64decode(second["data"]))).load()
        self.assertEqual(pm_sidecar.do_edit_holds({"path": self.path})["pictures"], [])


class GoogleTests(unittest.TestCase):
    """Against a stand-in for Google's own server, `fake_google_docs`."""

    LORA = {"weightedFontFamily": {"fontFamily": "Lora"}}

    def open(self, doc):
        self.doc = doc
        self.json = doc.json()
        opened = G.open_google(self.json)
        self.blocks, self.mark = opened["blocks"], opened["mark"]
        return copy.deepcopy(self.blocks)

    def save(self, now):
        wanted = copy.deepcopy(now)
        requests = G.save_google(self.json, self.mark, copy.deepcopy(self.blocks), now)
        self.doc.update(requests)
        after = self.doc.json()
        self.assertTrue(G.check_google(after, wanted)["same"])
        self.after = G.open_google(after)["blocks"]
        return requests

    def test_one_new_word_is_one_new_word(self):
        doc = fake_google_docs.Doc().text("Plain ").text("fancy 😀", **self.LORA).atom().end().end()
        now = self.open(doc)
        self.assertEqual(now[0]["r"][2]["what"], "picture")
        now[0]["r"].insert(2, {"x": " hat"})
        requests = self.save(now)
        self.assertEqual([next(iter(r)) for r in requests], ["insertText", "updateTextStyle"])
        self.assertEqual(requests[0]["insertText"], {"location": {"index": 15}, "text": " hat"})
        self.assertEqual(requests[1]["updateTextStyle"]["textStyle"], self.LORA)

    def test_nothing_changed_asks_for_nothing(self):
        now = self.open(fake_google_docs.Doc().text("a", bold=True).end("HEADING_1").end())
        self.assertEqual(now[0]["r"], [{"x": "a"}])  # a heading's own look isn't the text's
        self.assertEqual(self.save(now), [])

    def test_a_link_and_a_mark(self):
        now = self.open(fake_google_docs.Doc().text("see here now").end())
        now[0]["r"] = [{"x": "see "}, {"x": "here", "href": "https://example.com/"}, {"x": " now"}]
        style = self.save(now)[0]["updateTextStyle"]
        self.assertEqual(style["textStyle"]["link"], {"url": "https://example.com/"})
        self.assertEqual(style["range"], {"startIndex": 5, "endIndex": 9})

    def test_lists_get_their_levels(self):
        now = self.open(fake_google_docs.Doc().text("a").end().text("b").end().text("c").end())
        for block, level in zip(now, (0, 1, 0)):
            block["li"] = {"o": True, "l": level}
        self.save(now)
        self.assertEqual([b["li"]["m"] for b in self.after], ["1.", "a.", "2."])

    def table(self):
        doc = fake_google_docs.Doc().text("above").end().mark("table")
        for row in "12":
            doc.mark("row")
            for column in "ab":
                doc.mark("cell").text(row + column).end()
        return doc.mark("end").text("below").end()

    def test_a_table_gets_a_row_and_loses_a_column(self):
        now = self.open(self.table())
        rows = now[1]["rows"]
        for row in rows:
            row["c"].pop(0)
        rows[1]["c"][0]["b"][0]["r"] = [{"x": "2b and more"}]
        rows.insert(1, {"c": [{"b": [{"t": "p", "r": [{"x": "new"}]}]}]})
        self.save(now)
        self.assertEqual(
            pm_edit.outline(self.after),
            ["above", [[["1b"]], [["new"]], [["2b and more"]]], "below"],
        )

    def test_a_new_table_and_one_that_goes(self):
        now = self.open(self.table())
        cell = {"b": [{"t": "p", "r": [{"x": "x", "b": True}]}]}
        now[1] = {"t": "table", "rows": [{"c": [cell, copy.deepcopy(cell)]}]}
        self.save(now)
        self.assertEqual(self.after[1]["rows"][0]["c"][1]["b"][0]["r"], [{"x": "x", "b": True}])

    def test_what_google_can_not_do_is_said(self):
        now = self.open(self.table())
        with self.assertRaises(CantSave):
            self.save([*now[:2], copy.deepcopy(now[1]), now[2]])
        with self.assertRaises(CantSave):
            self.save([*copy.deepcopy(now), {"t": "rule"}])

    def test_tabs_are_edited_each_in_its_place(self):
        one, two = self.table().json(), fake_google_docs.Doc().text("second").end().json()
        tabs = [
            {"tabProperties": {"tabId": f"t{n}", "title": f"Tab {n}"}, "documentTab": tab}
            for n, tab in enumerate((one, two))
        ]
        doc = {"revisionId": "r", "tabs": tabs}
        opened = G.open_google(doc)
        was, mark = opened["blocks"], opened["mark"]
        now = copy.deepcopy(was)
        now[-1]["r"] = [{"x": "second one"}]
        (request, _) = G.save_google(doc, mark, was, now)
        self.assertEqual(request["insertText"]["location"], {"index": 7, "tabId": "t1"})
        with self.assertRaises(CantSave):
            G.save_google(doc, mark, was, now[1:])

    def test_any_edit_comes_out_as_asked(self):
        for seed in range(400):
            rng = random.Random(seed)
            doc = fake_google_docs.Doc(seed)
            listed = [None, doc.new_list("BULLET_DISC_CIRCLE_SQUARE")]
            for n in range(rng.randint(2, 6)):
                doc.text(rng.choice(["one two ", "😀 x", ""])).text("Lora", **self.LORA)
                if rng.random() < 0.2:
                    doc.atom()
                name = rng.choice(listed)
                bullet = {"listId": name, "nestingLevel": 1} if name else None
                doc.end(rng.choice(["NORMAL_TEXT", "HEADING_1"]), bullet)
                if n == 1:
                    doc.mark("table").mark("row").mark("cell").text("in a cell").end().mark("end")
            doc.text("end").end()
            now = self.open(doc)
            scribble(rng, now)
            wanted = [b for b in copy.deepcopy(now) if b["t"] == "p" and b.get("r")]
            with self.subTest(seed=seed):
                try:
                    self.save(now)
                except CantSave:
                    continue
                after = [b for b in self.after if b["t"] == "p" and b.get("r")]
                for got, asked in zip(after, wanted):
                    if not pm_edit.tokens(asked)[0]:
                        break
                    self.assertEqual(got.get("s") or "", asked.get("s") or "")
                    li, wish = got.get("li"), asked.get("li")
                    self.assertEqual(li and (li["o"], li["l"]), wish and (wish["o"], wish["l"]))

    def test_what_a_document_of_pms_cant_hold_is_counted(self):
        doc = fake_google_docs.Doc().text("one").atom("footnoteReference").atom().atom().end()
        held = doc.json()
        elements = held["body"]["content"][-1]["paragraph"]["elements"]
        elements[0]["textRun"]["suggestedInsertionIds"] = ["s1"]
        pictures = [
            part["inlineObjectElement"] for part in elements if "inlineObjectElement" in part
        ]
        for name, part in zip(("drawn", "photo"), pictures):
            part["inlineObjectId"] = name
        address = "https://lh7-rt.googleusercontent.com/docsz/x"
        about = {"embeddedObject": {"imageProperties": {"contentUri": address}}}
        held["inlineObjects"] = {
            "drawn": {"objectId": "drawn", "inlineObjectProperties": {"embeddedObject": {}}},
            "photo": {"objectId": "photo", "inlineObjectProperties": about},
        }
        held["headers"] = {
            "h": {"content": [{"paragraph": {"elements": [{"textRun": {"content": "x"}}]}}]}
        }
        held["footers"] = {
            "f": {"content": [{"paragraph": {"elements": [{"textRun": {"content": "\n"}}]}}]}
        }
        said = pm_sidecar.do_edit_holds({"google": held})
        self.assertEqual(said["holds"], {"notes": 1, "margins": 1, "suggestions": 1, "pictures": 1})
        at = G.open_google(held)["blocks"][0]["r"][-1]["at"]
        self.assertEqual(said["pictures"], [{"at": at, "id": "photo", "from": address}])


class AnswerTests(unittest.TestCase):
    """What the app is told, by way of the handlers it asks."""

    def test_a_google_doc_somebody_changed_is_stale_and_one_only_renumbered_is_not(self):
        doc = fake_google_docs.Doc().text("one").end()
        opened = pm_sidecar.do_edit_open({"google": doc.json()})
        now = copy.deepcopy(opened["blocks"])
        now[0]["r"][0]["x"] = "one two"
        asked = {"mark": opened["mark"], "was": opened["blocks"], "now": now}
        later = {**doc.json(), "revisionId": "another name for the same"}
        requests = pm_sidecar.do_edit_save({"google": later, **asked})["requests"]
        doc.update(requests)
        self.assertTrue(pm_sidecar.do_edit_check({"google": doc.json(), "now": now})["same"])
        again = pm_sidecar.do_edit_save({"google": doc.json(), **asked})
        self.assertTrue(again["stale"])
        self.assertNotIn("requests", again)

    def test_what_can_not_be_done_is_an_answer(self):
        doc = fake_google_docs.Doc().text("one").end().json()
        opened = pm_sidecar.do_edit_open({"google": doc})
        now = [*copy.deepcopy(opened["blocks"]), {"t": "rule"}]
        asked = {"mark": opened["mark"], "was": opened["blocks"], "now": now}
        said = pm_sidecar.do_edit_save({"google": doc, **asked})
        self.assertFalse(said["stale"])
        self.assertIn("Google Docs", said["refused"])


class MatchTests(unittest.TestCase):
    def test_a_retyped_word_is_new_and_not_pieced_together(self):
        self.assertEqual(pm_edit.same(list("big cat sat"), list("old rat ate")), [None] * 11)
        self.assertEqual(pm_edit.same(list("cat"), list("cart")), [0, 1, None, 2])

    def test_a_kept_thing_can_move_but_not_be_made_up(self):
        was = [
            {"t": "p", "k": 1, "r": [{"at": 1}, {"x": "a"}]},
            {"t": "p", "k": 2, "r": [{"x": "b"}]},
        ]
        now = [{**was[0], "r": [{"x": "a"}]}, {**was[1], "r": [{"x": "b"}, {"at": 1}]}]
        self.assertEqual(pm_edit.match(was, now)[1], [(1, 0), (0, 0)])
        now[1]["r"][1]["at"] = 9
        with self.assertRaises(CantSave):
            pm_edit.match(was, now)


if __name__ == "__main__":
    unittest.main()
