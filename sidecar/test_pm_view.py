# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Tests for the formatted view of a file (`pm_view.py`), on files made here.

What they hold down is what a person would notice: a heading, a list's numbers, a table, a picture,
a number as the spreadsheet writes it, the words over a PDF's page; and what keeps a hostile file
from doing harm: no address but a web or mail one, no way out of a limit, no entity expansion.

They need the document engine's own libraries, so they are skipped on a plain Python and run under
`PM_REQUIRE_FASTEMBED=1` (`test_pm_sidecar.py` says how).

Run: `python sidecar/test_pm_view.py` (or `just sidecar-test`).
"""

import base64
import importlib.util
import io
import os
import tempfile
import unittest
import zipfile
from unittest import mock

import pm_sidecar as S
import pm_view as V

_LIBRARIES = ("lxml", "PIL", "pptx", "openpyxl", "pypdfium2")
_HAS_LIBRARIES = all(importlib.util.find_spec(name) for name in _LIBRARIES)

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
RELS = "http://schemas.openxmlformats.org/package/2006/relationships"

STYLES = f"""<w:styles xmlns:w="{W}">
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>
<w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
</w:styles>"""

NUMBERING = f"""<w:numbering xmlns:w="{W}">
<w:abstractNum w:abstractNumId="0">
<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1.%2)"/>
</w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>"""


def picture_bytes(kind="PNG", size=(4, 3)):
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", size, (200, 30, 30)).save(out, kind)
    return out.getvalue()


@unittest.skipUnless(
    _HAS_LIBRARIES or os.environ.get("PM_REQUIRE_FASTEMBED") == "1",
    "the document engine's libraries aren't installed",
)
class ViewTests(unittest.TestCase):
    def setUp(self):
        self._dir = tempfile.TemporaryDirectory()
        self.addCleanup(self._dir.cleanup)

    def path(self, name):
        return os.path.join(self._dir.name, name)

    def view(self, path):
        return S.do_view({"path": path, "ext": os.path.splitext(path)[1]})

    def word(self, body, rels="", extra=None):
        """A Word file with this inside its body."""
        path = self.path("a.docx")
        with zipfile.ZipFile(path, "w") as z:
            z.writestr(
                "word/document.xml",
                f'<w:document xmlns:w="{W}" xmlns:r="{R}"><w:body>{body}</w:body></w:document>',
            )
            z.writestr("word/styles.xml", STYLES)
            z.writestr("word/numbering.xml", NUMBERING)
            z.writestr(
                "word/_rels/document.xml.rels",
                f'<Relationships xmlns="{RELS}">{rels}</Relationships>',
            )
            for name, data in (extra or {}).items():
                z.writestr(name, data)
        return self.view(path)

    # --- Word

    def test_a_heading_keeps_its_level_and_a_word_its_look(self):
        view = self.word(
            '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Plan</w:t></w:r></w:p>'
            '<w:p><w:r><w:t xml:space="preserve">Buy </w:t></w:r>'
            '<w:r><w:rPr><w:i/><w:color w:val="C00000"/></w:rPr><w:t>paint</w:t></w:r></w:p>'
        )
        heading, words = view["blocks"][:2]
        self.assertEqual(view["kind"], "flow")
        self.assertEqual(heading["s"], "h1")
        self.assertEqual(heading["r"][0]["x"], "Plan")
        self.assertTrue(heading["r"][0]["b"])
        self.assertEqual(words["r"][0]["x"], "Buy ")
        self.assertEqual(
            (words["r"][1]["x"], words["r"][1]["i"], words["r"][1]["c"]),
            ("paint", True, "#c00000"),
        )

    def test_lists_are_numbered_as_word_numbers_them(self):
        def item(level):
            return (
                f'<w:p><w:pPr><w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="1"/></w:numPr>'
                "</w:pPr><w:r><w:t>x</w:t></w:r></w:p>"
            )

        view = self.word("".join(item(level) for level in (0, 1, 1, 0, 1)))
        self.assertEqual(
            [b["li"]["m"] for b in view["blocks"]], ["1.", "1.a)", "1.b)", "2.", "2.a)"]
        )

    def test_a_table_keeps_its_cells_and_what_they_cover(self):
        view = self.word(
            '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="1000"/></w:tblGrid>'
            '<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:shd w:val="clear" w:fill="EEEEEE"/>'
            "</w:tcPr><w:p><w:r><w:t>Both</w:t></w:r></w:p></w:tc></w:tr>"
            "<w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>"
            "<w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
        )
        table = view["blocks"][0]
        self.assertEqual(table["t"], "table")
        self.assertEqual(table["w"], [100, 50])
        self.assertEqual((table["rows"][0]["c"][0]["cs"], len(table["rows"][1]["c"])), (2, 2))
        self.assertEqual(table["rows"][0]["c"][0]["bg"], "#eeeeee")

    def test_a_table_style_reaches_its_cells(self):
        style = (
            '<w:style w:type="table" w:styleId="Grid"><w:name w:val="Grid"/><w:tblPr><w:tblBorders>'
            '<w:top w:val="single" w:color="4F81BD"/></w:tblBorders></w:tblPr>'
            '<w:tblStylePr w:type="firstRow"><w:rPr><w:b/></w:rPr></w:tblStylePr>'
            '<w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:fill="D3DFEE"/></w:tcPr>'
            "</w:tblStylePr></w:style></w:styles>"
        )
        row = "<w:tr><w:tc><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc></w:tr>"
        with mock.patch(f"{__name__}.STYLES", STYLES.replace("</w:styles>", style)):
            view = self.word(
                '<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblLook w:val="0420"/></w:tblPr>'
                f"{row * 3}</w:tbl><w:tbl>{row}</w:tbl>"
                "<w:p><w:r><w:t>after</w:t></w:r></w:p>"
            )
        table, bare, after = view["blocks"]
        self.assertEqual(table["line"], "#4f81bd")
        cells = [r["c"][0] for r in table["rows"]]
        self.assertEqual([c["b"][0]["r"][0].get("b") for c in cells], [True, None, None])
        self.assertEqual([c.get("bg") for c in cells], [None, "#d3dfee", None])
        self.assertTrue(bare["plain"])
        self.assertNotIn("b", after["r"][0])

    def test_what_was_deleted_stays_out_and_what_was_added_is_in(self):
        view = self.word(
            "<w:p><w:ins><w:r><w:t>new</w:t></w:r></w:ins>"
            "<w:del><w:r><w:delText>old</w:delText></w:r></w:del></w:p>"
        )
        self.assertEqual("".join(r["x"] for r in view["blocks"][0]["r"]), "new")

    def test_only_a_web_or_mail_address_is_a_link(self):
        def rel(name, target):
            return f'<Relationship Id="{name}" Target="{target}" TargetMode="External" Type="x"/>'

        def link(name):
            return f'<w:hyperlink r:id="{name}"><w:r><w:t>go</w:t></w:r></w:hyperlink>'

        view = self.word(
            f"<w:p>{link('a')}{link('b')}{link('c')}</w:p>",
            rel("a", "https://example.org/")
            + rel("b", "javascript:alert(1)")
            + rel("c", "file:///etc/passwd"),
        )
        links = [r.get("href") for r in view["blocks"][0]["r"]]
        self.assertIn("https://example.org/", links)
        self.assertFalse([h for h in links if h and not h.startswith("https:")])

    def test_an_entity_is_refused_and_not_expanded(self):
        path = self.path("b.docx")
        with zipfile.ZipFile(path, "w") as z:
            z.writestr(
                "word/document.xml",
                '<!DOCTYPE d [<!ENTITY a "SECRET">]>'
                f'<w:document xmlns:w="{W}"><w:body><w:p><w:r><w:t>&a;</w:t></w:r></w:p></w:body>'
                "</w:document>",
            )
        try:
            shown = str(self.view(path))
        except Exception:
            return
        self.assertNotIn("SECRET", shown)

    def test_a_very_long_document_ends_and_says_so(self):
        with mock.patch.object(V, "MAX_BLOCKS", 5):
            view = self.word("<w:p><w:r><w:t>x</w:t></w:r></w:p>" * 50)
        self.assertTrue(view["truncated"])
        self.assertLess(len(view["blocks"]), 10)

    # --- spreadsheets

    def test_a_sheet_shows_its_values_as_the_spreadsheet_writes_them(self):
        import datetime

        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill

        book = Workbook()
        ws = book.active
        ws.title = "Costs"
        ws.append(["Item", "Price", "Due"])
        ws.append(["Paint", 1234.5, datetime.date(2026, 3, 9)])
        ws["A1"].font = Font(bold=True)
        ws["A1"].fill = PatternFill("solid", fgColor="FFFF00")
        ws["B2"].number_format = "£#,##0.00"
        ws["C2"].number_format = "dd/mm/yyyy"
        ws.merge_cells("A3:B4")
        ws["A3"] = "Total"
        ws.freeze_panes = "A2"
        ws.column_dimensions["B"].width = 20
        book.create_sheet("Secret").sheet_state = "hidden"
        path = self.path("a.xlsx")
        book.save(path)

        view = self.view(path)
        self.assertEqual([s["name"] for s in view["sheets"]], ["Costs"])
        sheet = view["sheets"][0]
        head = sheet["rows"][0][0]
        self.assertEqual(head[0], "Item")
        self.assertEqual(view["styles"][head[1]], {"b": True, "bg": "#ffff00"})
        self.assertEqual([c[0] for c in sheet["rows"][1][1:]], ["£1,234.50", "09/03/2026"])
        self.assertEqual(sheet["rows"][1][1][2], 1)
        self.assertEqual(sheet["merges"], [[2, 0, 2, 2]])
        self.assertEqual((sheet["frozen"], sheet["widths"][1]), (1, 145))

    def test_a_table_as_text_is_a_sheet_whatever_parts_its_columns(self):
        for sep in (",", ";", "\t"):
            path = self.path("a.csv")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(sep.join(["Name", "Age"]) + "\n" + sep.join(["Ann", "42"]) + "\n")
            sheet = self.view(path)["sheets"][0]
            self.assertEqual(sheet["rows"], [["Name", "Age"], ["Ann", ["42", -1, 1]]])

    def test_rows_past_the_limit_are_counted(self):
        path = self.path("long.csv")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("a,b\n" * 30)
        with mock.patch.object(V, "MAX_SHEET_ROWS", 10):
            sheet = self.view(path)["sheets"][0]
        self.assertEqual((len(sheet["rows"]), sheet["of"]), (10, 30))

    # --- slides

    def test_a_slide_has_its_text_pictures_and_notes_in_their_places(self):
        from pptx import Presentation
        from pptx.util import Inches, Pt

        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        box = slide.shapes.add_textbox(Inches(1), Inches(1.5), Inches(5), Inches(1))
        run = box.text_frame.paragraphs[0].add_run()
        run.text, run.font.size = "Kitchen", Pt(36)
        shape = slide.shapes.add_shape(1, 0, Inches(6), Inches(2), Inches(1))
        shape.text_frame.text = "Best"
        slide.shapes.add_picture(io.BytesIO(picture_bytes()), Inches(5), 0, Inches(5), Inches(3))
        slide.notes_slide.notes_text_frame.text = "Say hello"
        path = self.path("a.pptx")
        deck.save(path)

        view = self.view(path)
        text, shape, picture = view["slides"][0]["shapes"]
        self.assertAlmostEqual(view["ratio"], 4 / 3, places=2)
        self.assertAlmostEqual(text["x"], 10, places=1)
        self.assertAlmostEqual(text["y"], 20, places=1)
        self.assertEqual(text["ps"][0]["r"][0]["x"], "Kitchen")
        self.assertAlmostEqual(text["ps"][0]["r"][0]["f"], 5, places=1)  # 36 of 720 points
        # A shape's words are white by its own style, whatever the deck's are.
        self.assertEqual(shape["ps"][0]["r"][0]["c"], "#ffffff")
        self.assertEqual((picture["img"], round(picture["w"])), (0, 50))
        self.assertEqual(view["slides"][0]["notes"], "Say hello")

    # --- PDFs

    def pdf(self, words="Hello page"):
        """A PDF of one page, 200 by 100 points, with these words on it."""
        stream = f"BT /F1 20 Tf 20 40 Td ({words}) Tj ET".encode()
        parts = [
            b"<</Type/Catalog/Pages 2 0 R>>",
            b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
            b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R"
            b"/Resources<</Font<</F1 5 0 R>>>>/Annots[6 0 R 7 0 R]>>",
            b"<</Length %d>>stream\n%s\nendstream" % (len(stream), stream),
            b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
            b"<</Type/Annot/Subtype/Link/Rect[20 40 120 60]"
            b"/A<</S/URI/URI(https://example.org/)>>>>",
            b"<</Type/Annot/Subtype/Link/Rect[0 0 10 10]"
            b"/A<</S/URI/URI(javascript:alert\\(1\\))>>>>",
        ]
        out, at = b"%PDF-1.4\n", []
        for i, part in enumerate(parts, 1):
            at.append(len(out))
            out += b"%d 0 obj%s\nendobj\n" % (i, part)
        xref = len(out)
        out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(parts) + 1)
        out += b"".join(b"%010d 00000 n \n" % a for a in at)
        out += b"trailer<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % (len(parts) + 1, xref)
        path = self.path("a.pdf")
        with open(path, "wb") as fh:
            fh.write(out)
        return path

    def test_a_page_is_drawn_with_its_words_and_links_in_place(self):
        path = self.pdf()
        self.assertEqual(self.view(path), {"kind": "pages", "pages": [[200, 100]]})
        page = S.do_view_pages({"path": path, "pages": [0], "width": 400})["pages"][0]
        self.assertEqual((page["n"], page["w"], page["h"]), (0, 400, 200))
        self.assertTrue(base64.b64decode(page["data"]))
        x, y, w, h, words = page["text"][0]
        self.assertEqual(words, "Hello page")
        self.assertAlmostEqual(x, 0.1, delta=0.02)
        self.assertTrue(0.3 < y < 0.5 and 0.3 < w < 0.7 and h < 0.3)
        self.assertEqual([link[4] for link in page["links"]], ["https://example.org/"])

    def test_pages_that_arent_there_and_a_width_past_the_limit_do_no_harm(self):
        path = self.pdf()
        pages = S.do_view_pages({"path": path, "pages": [0, 5], "width": 10**9})["pages"]
        self.assertEqual([p["n"] for p in pages], [0])
        self.assertLessEqual(pages[0]["w"], V.MAX_PAGE_PX)

    # --- pages that are pictures of text (`do_scanned_pages`, `do_read_page`)

    def scan(self, *pages):
        """A PDF of these pages: "scan" has nothing but a picture, others have these words."""
        import pypdfium2 as pdfium

        out = pdfium.PdfDocument.new()
        for what in pages:
            if what == "scan":
                path = self.path("scan.pdf")
                with open(path, "wb") as fh:
                    fh.write(picture_bytes("PDF", size=(300, 400)))
            else:
                path = self.pdf(what)
            page = pdfium.PdfDocument(path)
            out.import_pages(page)
            page.close()
        path = self.path("pages.pdf")
        out.save(path)
        out.close()
        return path

    def test_only_pages_without_words_of_their_own_are_scanned(self):
        words = "These words are written on the page itself"
        path = self.scan(words, "scan", words, "scan")
        self.assertEqual(S.do_scanned_pages({"path": path}), {"scanned": [1, 3]})
        # A page with next to nothing on it, and no picture either, has nothing to read.
        self.assertEqual(S.do_scanned_pages({"path": self.pdf("7")}), {"scanned": []})

    def test_a_pdf_that_cant_be_opened_has_no_scanned_pages(self):
        path = self.path("broken.pdf")
        with open(path, "wb") as fh:
            fh.write(b"%PDF-1.4 and no more")
        self.assertEqual(S.do_scanned_pages({"path": path}), {"scanned": []})

    def test_a_scanned_page_is_read_from_its_picture_row_by_row(self):
        seen = []

        class Found:
            boxes = [
                [[10, 10], [90, 10], [90, 30], [10, 30]],
                [[10, 50], [90, 50], [90, 70], [10, 70]],
                [[200, 12], [260, 12], [260, 32], [200, 32]],
                [[200, 50], [260, 50], [260, 70], [200, 70]],
            ]

        class Read:
            txts = ("Rent", "Deposit", "1,240", "smudge")
            scores = (0.99, 0.99, 0.98, 0.1)

        class Engine:
            def load_img(self, pixels):
                seen.append(pixels.shape)
                return pixels

            def preprocess_img(self, image):
                return image, {}

            def run_ocr_steps(self, image, record):
                return Found, None, Read, list(Read.txts)

        path = self.scan("scan")
        with (
            mock.patch.object(S, "get_ocr_engine", return_value=Engine()),
            mock.patch.object(S, "get_hindi_ocr", return_value=None),
        ):
            out = S.do_read_page({"path": path, "page": 0})
        self.assertEqual(out["text"], "Rent 1,240\nDeposit")
        self.assertEqual(len(seen), 1)
        self.assertLessEqual(seen[0][1], S._PAGE_PX + 1)

    # --- pictures

    def test_a_scan_becomes_a_picture_every_page_can_draw(self):
        path = self.path("a.tiff")
        with open(path, "wb") as fh:
            fh.write(picture_bytes("TIFF"))
        view = self.view(path)
        self.assertEqual((view["kind"], view["w"], view["h"]), ("image", 4, 3))
        self.assertIn(view["mime"], ("image/png", "image/jpeg", "image/webp"))

    def test_a_file_that_isnt_what_its_name_says_is_an_error_and_not_a_crash(self):
        for ext in ("docx", "pdf", "pptx", "xlsx", "png", "exe"):
            path = self.path(f"bad.{ext}")
            with open(path, "wb") as fh:
                fh.write(b"not a file of that kind")
            with self.assertRaises(Exception, msg=ext):
                self.view(path)


if __name__ == "__main__":
    unittest.main()
