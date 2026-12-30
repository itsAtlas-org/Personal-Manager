# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""A file as the document reader shows it: formatted, not as the plain text PM searches.

`pm_sidecar.do_convert` makes the Markdown PM indexes, and that is all it is for: it drops colour,
alignment, pictures, column widths and pages. This module reads the same files for the screen. It is
imported only when a document is opened, and it runs in the same sealed worker, so a hostile file is
opened where it has no network and can read nothing else.

What comes back is data, never markup: plain text with a few formatting facts, checked here
(`#rrggbb`, a number, a name from a short list) and once more by the page, which draws each fact
with its own elements. Pictures are decoded and encoded again, so none of a file's own bytes reach
the page.

Four shapes, by `kind`:

- `flow`: a Word document (and a Google Doc, which Google exports as one). Paragraphs, lists, tables
  and pictures that wrap to the reader's width.
- `pages`: a PDF. Only the sizes of the pages; `view_pages` draws the ones on screen, with the words
  and links laid over each, so they can be selected and pressed.
- `slides`: a PowerPoint file. Boxes at their places on each slide.
- `sheets`: a workbook or a CSV. Cells as the spreadsheet app shows them, with widths and merges.
- `image`: any picture Pillow can open, as one every web engine can show.

A formatting detail that can't be read is left out, never a reason to fail: the text matters most.
"""

import base64
import colorsys
import datetime
import io
import math
import posixpath
import re
import zipfile

# The reply is one line of JSON and the reader on the other side takes 64 MiB. Pictures are what can
# fill it, so they get a budget of their own; one that doesn't fit is shown as an empty frame.
PICTURE_BUDGET = 24 * 1024 * 1024
PICTURE_MAX_PX = 1600
# Text and structure. A document past this is cut, and says so (`truncated`).
MAX_BLOCKS = 20_000
MAX_CHARS = 6_000_000
MAX_DEPTH = 12  # tables in tables, groups in groups

MAX_PART_BYTES = 200 * 1024 * 1024

MAX_PDF_PAGES = 5_000
MAX_PAGES_AT_ONCE = 6
MAX_PAGE_PX = 3_000

MAX_SLIDES = 500

MAX_SHEETS = 60
MAX_SHEET_ROWS = 5_000
MAX_SHEET_COLS = 200
MAX_CELLS = 200_000
MAX_CELL_CHARS = 5_000

_HEX = re.compile(r"^[0-9A-Fa-f]{6}$")


def _clean(text):
    """Text that survives JSON and the page: no lone surrogates, no control characters but tab and
    line feed."""
    text = str(text).encode("utf-8", "ignore").decode("utf-8", "ignore")
    return re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", text)


def _hex(value):
    """`#rrggbb`, or None for anything else ("auto" included)."""
    value = str(value or "").lstrip("#")
    if len(value) == 8:  # openpyxl's aRGB
        value = value[2:]
    return f"#{value.lower()}" if _HEX.match(value) else None


def _put(target, key, value):
    """Sets a fact only when there is one: most runs have none, and a document has many runs."""
    if value not in (None, False, "", 0):
        target[key] = value


class _Pictures:
    """Pictures on their way to the page: decoded, made small enough, encoded again, within the
    budget. Each is sent once however often a document shows it."""

    def __init__(self):
        self.left = PICTURE_BUDGET
        self.sent = []
        self.known = {}

    def add(self, key, read):
        """The number of a picture in `sent`, or None when it can't be shown. `read` returns its
        bytes and is only called for one not seen before."""
        if key in self.known:
            return self.known[key]
        self.known[key] = None
        try:
            encoded = encode_picture(io.BytesIO(read()))
        except Exception:
            return None  # A drawing format no web engine shows (EMF, WMF), or a damaged file.
        if len(encoded["data"]) > self.left:
            return None
        self.left -= len(encoded["data"])
        self.sent.append(encoded)
        self.known[key] = len(self.sent) - 1
        return self.known[key]


# What a picture inside a document, or one opened by itself, may be. Named, so a file can't choose
# one of Pillow's rarer readers (the same rule as `pm_sidecar._open_image`).
_PICTURE_FORMATS = ("PNG", "JPEG", "GIF", "BMP", "TIFF", "WEBP", "HEIF", "MPO")
_MAX_PIXELS = 120_000_000


def encode_picture(source, most=PICTURE_MAX_PX):
    """A picture as WebP (JPEG where this Pillow has no WebP), upright, at most `most` pixels wide
    or high."""
    from PIL import Image, ImageOps

    Image.init()
    formats = tuple(f for f in _PICTURE_FORMATS if f in Image.OPEN)
    with Image.open(source, formats=formats) as img:
        width, height = img.size
        if width * height > _MAX_PIXELS:
            raise ValueError("the picture is too large to show")
        img = ImageOps.exif_transpose(img)
        if img.mode not in ("RGB", "RGBA"):
            see_through = "transparency" in img.info or img.mode in ("LA", "PA")
            img = img.convert("RGBA" if see_through else "RGB")
        img.thumbnail((most, most))
        return _encoded(img)


def _encoded(img, quality=88):
    from PIL import features

    out = io.BytesIO()
    if features.check("webp"):
        img.save(out, "WEBP", quality=quality, method=2)
        mime = "image/webp"
    else:
        img.convert("RGB").save(out, "JPEG", quality=quality)
        mime = "image/jpeg"
    return {
        "mime": mime,
        "data": base64.b64encode(out.getvalue()).decode("ascii"),
        "w": img.width,
        "h": img.height,
    }


# --- Word ----------------------------------------------------------------------------------------

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
WP = "{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}"
MC = "{http://schemas.openxmlformats.org/markup-compatibility/2006}"
M = "{http://schemas.openxmlformats.org/officeDocument/2006/math}"
V = "{urn:schemas-microsoft-com:vml}"
PKG = "{http://schemas.openxmlformats.org/package/2006/relationships}"

# Word writes the same things under other names in "Strict" files.
_STRICT = {
    b"http://purl.oclc.org/ooxml/wordprocessingml/main": W[1:-1].encode(),
    b"http://purl.oclc.org/ooxml/drawingml/main": A[1:-1].encode(),
    b"http://purl.oclc.org/ooxml/officeDocument/relationships": R[1:-1].encode(),
    b"http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing": WP[1:-1].encode(),
    b"http://purl.oclc.org/ooxml/officeDocument/math": M[1:-1].encode(),
}

_HIGHLIGHTS = {
    "yellow": "#ffff00",
    "green": "#00ff00",
    "cyan": "#00ffff",
    "magenta": "#ff00ff",
    "blue": "#0000ff",
    "red": "#ff0000",
    "darkBlue": "#00008b",
    "darkCyan": "#008b8b",
    "darkGreen": "#006400",
    "darkMagenta": "#8b008b",
    "darkRed": "#8b0000",
    "darkYellow": "#808000",
    "darkGray": "#a9a9a9",
    "lightGray": "#d3d3d3",
    "black": "#000000",
}

_ALIGN = {
    "center": "center",
    "right": "right",
    "end": "right",
    "both": "justify",
    "distribute": "justify",
}


def _twips(value):
    """Word's twentieths of a point, as points."""
    try:
        return round(float(value) / 20, 1)
    except (TypeError, ValueError):
        return None


def _on(parent, tag):
    """A yes-or-no setting: absent (None), on, or switched off by name."""
    el = parent.find(W + tag) if parent is not None else None
    if el is None:
        return None
    return el.get(W + "val", "true") not in ("0", "false", "off", "none")


def _val(parent, tag):
    el = parent.find(W + tag) if parent is not None else None
    return el.get(W + "val") if el is not None else None


def _shade(parent):
    el = parent.find(W + "shd") if parent is not None else None
    return _hex(el.get(W + "fill")) if el is not None else None


def _run_facts(rpr):
    """What one `w:rPr` says, only what it says: None of it inherited."""
    facts = {}
    if rpr is None:
        return facts
    for tag, key in (("b", "b"), ("i", "i"), ("strike", "s"), ("dstrike", "s"), ("vanish", "gone")):
        on = _on(rpr, tag)
        if on is not None:
            facts[key] = on
    for tag, key in (("caps", "caps"), ("smallCaps", "small")):
        on = _on(rpr, tag)
        if on is not None:
            facts[key] = on
    underline = _val(rpr, "u")
    if underline is not None:
        facts["u"] = underline != "none"
    el = rpr.find(W + "color")
    if el is not None:
        facts["c"] = _hex(el.get(W + "val"))
    mark = _val(rpr, "highlight")
    if mark is not None:
        facts["h"] = _HIGHLIGHTS.get(mark)
    elif rpr.find(W + "shd") is not None:
        facts["h"] = _shade(rpr)
    size = _val(rpr, "sz")
    if size is not None:
        try:
            facts["f"] = float(size) / 2
        except ValueError:
            pass
    level = _val(rpr, "vertAlign")
    if level is not None:
        facts["v"] = {"superscript": "sup", "subscript": "sub"}.get(level)
    fonts = rpr.find(W + "rFonts")
    if fonts is not None:
        name = fonts.get(W + "ascii") or fonts.get(W + "hAnsi")
        if name:
            facts["ff"] = _family(name)
    return facts


def _family(name):
    """The kind of typeface, not the typeface: the reader has PM's own fonts, and one named by a
    file may not be on this computer."""
    low = name.lower()
    if any(w in low for w in ("courier", "consol", "mono", "menlo", "code")):
        return "mono"
    if any(
        w in low
        for w in (
            "times",
            "georgia",
            "garamond",
            "cambria",
            "serif",
            "palatino",
            "baskerville",
            "book antiqua",
            "merriweather",
            "playfair",
            "lora",
        )
    ):
        return None if "sans" in low else "serif"
    return None


def _paragraph_facts(ppr):
    facts = {}
    if ppr is None:
        return facts
    align = _val(ppr, "jc")
    if align is not None:
        facts["a"] = _ALIGN.get(align)
    indent = ppr.find(W + "ind")
    if indent is not None:
        left = _twips(indent.get(W + "left") or indent.get(W + "start"))
        first = _twips(indent.get(W + "firstLine"))
        hanging = _twips(indent.get(W + "hanging"))
        if left is not None:
            facts["in"] = left
        if first is not None:
            facts["fi"] = first
        elif hanging is not None:
            facts["fi"] = -hanging
    spacing = ppr.find(W + "spacing")
    if spacing is not None:
        for name, key in (("before", "sb"), ("after", "sa")):
            points = _twips(spacing.get(W + name))
            if points is not None:
                facts[key] = points
        if spacing.get(W + "lineRule", "auto") == "auto" and spacing.get(W + "line"):
            try:
                facts["lh"] = round(float(spacing.get(W + "line")) / 240, 2)
            except ValueError:
                pass
    if ppr.find(W + "shd") is not None:
        facts["bg"] = _shade(ppr)
    level = _val(ppr, "outlineLvl")
    if level is not None and level.isdigit():
        facts["o"] = int(level)
    border = ppr.find(W + "pBdr")
    if border is not None:
        facts["rule"] = any(
            border.find(W + side) is not None
            and border.find(W + side).get(W + "val") not in (None, "none", "nil")
            for side in ("bottom", "top")
        )
    numbered = ppr.find(W + "numPr")
    if numbered is not None:
        facts["num"] = (_val(numbered, "numId"), _val(numbered, "ilvl"))
    return facts


def _roman(n):
    out = ""
    for value, letters in (
        (1000, "m"),
        (900, "cm"),
        (500, "d"),
        (400, "cd"),
        (100, "c"),
        (90, "xc"),
        (50, "l"),
        (40, "xl"),
        (10, "x"),
        (9, "ix"),
        (5, "v"),
        (4, "iv"),
        (1, "i"),
    ):
        while n >= value:
            out += letters
            n -= value
    return out


def _letters(n):
    """a to z, then aa, bb: how Word counts."""
    return chr(97 + (n - 1) % 26) * ((n - 1) // 26 + 1)


def number_as(n, how):
    n = max(0, min(int(n), 9_999))
    if how == "none" or n == 0 and how != "decimal":
        return ""
    if how == "lowerRoman":
        return _roman(n)
    if how == "upperRoman":
        return _roman(n).upper()
    if how == "lowerLetter":
        return _letters(n)
    if how == "upperLetter":
        return _letters(n).upper()
    if how == "decimalZero":
        return f"{n:02d}"
    return str(n)


class _Lists:
    """`numbering.xml`: what stands before each list item, counted as Word counts it."""

    def __init__(self, root):
        self.lists = {}
        self.counts = {}
        if root is None:
            return
        shapes = {}
        for shape in root.findall(W + "abstractNum"):
            shapes[shape.get(W + "abstractNumId")] = self._levels(shape)
        for num in root.findall(W + "num"):
            of = _val(num, "abstractNumId")
            levels = dict(shapes.get(of, {}))
            restarted = False
            for change in num.findall(W + "lvlOverride"):
                at = change.get(W + "ilvl")
                own = change.find(W + "lvl")
                if own is not None:
                    levels[at] = self._level(own)
                start = _val(change, "startOverride")
                if start and start.lstrip("-").isdigit() and at in levels:
                    levels[at] = {**levels[at], "start": int(start)}
                    restarted = True
            # Two lists of one shape go on counting together, unless one says where it starts.
            key = num.get(W + "numId") if restarted else f"shape:{of}"
            self.lists[num.get(W + "numId")] = (key, levels)

    def _levels(self, shape):
        return {lvl.get(W + "ilvl"): self._level(lvl) for lvl in shape.findall(W + "lvl")}

    @staticmethod
    def _level(lvl):
        start = _val(lvl, "start")
        return {
            "how": _val(lvl, "numFmt") or "decimal",
            "text": _val(lvl, "lvlText") or "",
            "start": int(start) if start and start.isdigit() else 1,
            "facts": _paragraph_facts(lvl.find(W + "pPr")),
        }

    def next(self, num_id, level):
        """The marker of the next item (`m`), whether it is a bullet, and the level's own indent."""
        known = self.lists.get(num_id)
        level = level if level and level.isdigit() else "0"
        if num_id in (None, "0") or known is None or level not in known[1]:
            return None
        key, levels = known
        depth = int(level)
        counts = self.counts.setdefault(key, {})
        counts[depth] = counts.get(depth, levels[level]["start"] - 1) + 1
        for deeper in [d for d in counts if d > depth]:
            del counts[deeper]
        shape = levels[level]
        if shape["how"] == "bullet":
            marker = _bullet(shape["text"], depth)
        else:

            def part(found):
                at = int(found.group(1)) - 1
                of = levels.get(str(at))
                if of is None:
                    return ""
                return number_as(counts.get(at, of["start"]), of["how"])

            marker = re.sub(r"%(\d)", part, shape["text"])
        return {"m": _clean(marker)[:24], "l": min(depth, 8)}, shape["facts"]


def _bullet(text, depth):
    """Word's bullets are often letters of a symbol font, which are other letters without it."""
    if text and all(0x2000 <= ord(c) < 0xE000 or c in "-*>·" for c in text):
        return text
    return ("•", "◦", "▪")[depth % 3]


# What stands between a paragraph and its runs without changing how they look: accepted changes,
# tags, and the direction of a stretch of text.
_RUN_WRAPPERS = tuple(W + t for t in ("ins", "moveTo", "smartTag", "customXml", "bdo", "dir"))


class _Word:
    def __init__(self, path):
        self.zip = zipfile.ZipFile(path)
        self.names = set(self.zip.namelist())
        self.pictures = _Pictures()
        self.blocks_left = MAX_BLOCKS
        self.chars_left = MAX_CHARS
        self.cut = False
        self.part = self._main_part()
        self.rels = self._rels(self.part)
        folder = posixpath.dirname(self.part)
        self.styles, self.run_base, self.para_base = self._styles(
            self._read(f"{folder}/styles.xml")
        )
        self.doc_run, self.doc_para = self.run_base, self.para_base
        self.lists = _Lists(self._read(f"{folder}/numbering.xml"))
        self.folder = folder
        self.notes = []
        self.note_texts = {}

    @staticmethod
    def parse_xml(raw):
        from defusedxml import ElementTree

        return ElementTree.fromstring(raw)

    def _main_part(self):
        for target, kind in self._rels("").values():
            if kind.endswith("/officeDocument"):
                return target.lstrip("/")
        return "word/document.xml"

    def _read(self, name):
        name = name.lstrip("/")
        if name not in self.names or self.zip.getinfo(name).file_size > MAX_PART_BYTES:
            return None
        raw = self.zip.read(name)
        head = raw[:20_000]
        if any(strict in head for strict in _STRICT):
            for strict, usual in _STRICT.items():
                raw = raw.replace(strict, usual)
        return self.parse_xml(raw)

    def _rels(self, part):
        folder, name = posixpath.split(part)
        root = self._read(posixpath.join(folder, "_rels", f"{name}.rels"))
        rels = {}
        for rel in root.findall(PKG + "Relationship") if root is not None else ():
            target = rel.get("Target") or ""
            if rel.get("TargetMode") != "External" and not target.startswith("/"):
                target = posixpath.normpath(posixpath.join(folder, target))
            rels[rel.get("Id")] = (target, rel.get("Type") or "")
        return rels

    def _styles(self, root):
        styles, run_base, para_base = {}, {}, {}
        if root is None:
            return styles, run_base, para_base
        defaults = root.find(W + "docDefaults")
        if defaults is not None:
            run_base = _run_facts(defaults.find(f"{W}rPrDefault/{W}rPr"))
            para_base = _paragraph_facts(defaults.find(f"{W}pPrDefault/{W}pPr"))
        self.default_style = None
        for style in root.findall(W + "style"):
            styles[style.get(W + "styleId")] = {
                "name": (_val(style, "name") or "").lower(),
                "on": _val(style, "basedOn"),
                "run": _run_facts(style.find(W + "rPr")),
                "para": _paragraph_facts(style.find(W + "pPr")),
            }
            if style.get(W + "type") == "table":
                styles[style.get(W + "styleId")]["table"] = _table_style(style)
            if style.get(W + "type") == "paragraph" and style.get(W + "default") in ("1", "true"):
                self.default_style = style.get(W + "styleId")
        return styles, run_base, para_base

    def _chain(self, style_id):
        """A style and those it is based on, the furthest first."""
        chain, seen = [], set()
        while style_id in self.styles and style_id not in seen:
            seen.add(style_id)
            chain.append(self.styles[style_id])
            style_id = self.styles[style_id]["on"]
        return chain[::-1]

    # -- the text

    def view(self):
        root = self._read(self.part)
        body = root.find(W + "body") if root is not None else None
        if body is None:
            raise ValueError("this Word document has no text part")
        blocks = self._blocks(body, 0)
        out = {"kind": "flow", "blocks": blocks, "pictures": self.pictures.sent}
        notes = [self._note(kind, note_id) for kind, note_id in self.notes[:2_000]]
        _put(out, "notes", notes)
        _put(out, "truncated", self.cut)
        return out

    def _note(self, kind, note_id):
        if kind not in self.note_texts:
            root = self._read(f"{self.folder}/{kind}s.xml")
            self.note_texts[kind] = {
                el.get(W + "id"): el for el in (root.findall(W + kind) if root is not None else ())
            }
        el = self.note_texts[kind].get(note_id)
        return self._blocks(el, 1) if el is not None else []

    def _blocks(self, parent, depth):
        out = []
        if depth > MAX_DEPTH:
            return out
        for el in parent:
            if self.blocks_left <= 0 or self.chars_left <= 0:
                self.cut = True
                break
            if el.tag == W + "p":
                out.extend(self._paragraph(el, depth))
            elif el.tag == W + "tbl":
                table = self._table(el, depth)
                if table:
                    out.append(table)
            elif el.tag == W + "sdt":
                inner = el.find(W + "sdtContent")
                if inner is not None:
                    out.extend(self._blocks(inner, depth + 1))
            elif el.tag in (W + "customXml", W + "ins", W + "moveTo"):
                out.extend(self._blocks(el, depth + 1))
        return out

    def _about(self, el):
        """What is said of a paragraph as a whole: its block, still without text, what its runs
        start from, and every fact of it."""
        self.blocks_left -= 1
        ppr = el.find(W + "pPr")
        style_id = _val(ppr, "pStyle") or getattr(self, "default_style", None)
        chain = self._chain(style_id)
        own = _paragraph_facts(ppr)
        styled, runs = dict(self.para_base), dict(self.run_base)
        name = ""
        for style in chain:
            styled.update(style["para"])
            runs.update(style["run"])
            name = style["name"] or name
        num = own.get("num") or styled.get("num")
        listed = None
        facts = dict(styled)
        if num and num[0]:
            level = num[1] if num[1] is not None else (styled.get("num") or (None, None))[1]
            found = self.lists.next(num[0], level)
            if found:
                listed, indents = found
                facts.update({k: v for k, v in indents.items() if k in ("in", "fi")})
        facts.update(own)

        block = {"t": "p"}
        _put(block, "s", self._role(name, facts))
        _put(block, "li", listed)
        for key in ("a", "in", "fi", "sb", "sa", "lh", "bg"):
            _put(block, key, facts.get(key))
        return block, runs, facts

    def _paragraph(self, el, depth):
        block, runs, facts = self._about(el)
        after = []  # what a paragraph holds but can't draw in its line: text boxes
        out_runs = self._runs(el, runs, None, after, depth)
        block["r"] = self._joined(out_runs)
        out = []
        if any(r.get("br") == "page" for r in block["r"]):
            block["r"] = [r for r in block["r"] if r.get("br") != "page"]
            if not block["r"]:
                return [{"t": "page"}, *after]
            out.append({"t": "page"})
        if facts.get("rule") and not block["r"]:
            return [{"t": "rule"}, *after]
        out.append(block)
        return out + after

    @staticmethod
    def _role(name, facts):
        found = re.match(r"heading (\d)", name)
        if found:
            return f"h{min(max(int(found.group(1)), 1), 6)}"
        if name in ("title", "subtitle"):
            return name
        if "quote" in name:
            return "quote"
        if name in ("caption",):
            return "caption"
        if "o" in facts and facts["o"] < 6:
            return f"h{facts['o'] + 1}"
        return None

    def _runs(self, parent, base, href, after, depth):
        """Every run under `parent`, links, fields and accepted changes included. Text somebody
        proposes to delete is left out, as Word shows a document with its changes accepted."""
        out = []
        field = None  # inside a complex field: its instruction, until its result starts
        link = href
        for el in parent:
            tag = el.tag
            if tag == W + "r":
                kind = el.find(W + "fldChar")
                if kind is not None:
                    state = kind.get(W + "fldCharType")
                    if state == "begin":
                        field = ""
                    elif state == "separate":
                        link = _field_link(field) or link
                        field = None
                    elif state == "end":
                        link, field = href, None
                    continue
                if field is not None:
                    field += "".join(t.text or "" for t in el.findall(W + "instrText"))
                    continue
                out.extend(self._run(el, base, link, after, depth))
            elif tag == W + "hyperlink":
                target = self.rels.get(el.get(R + "id"), ("", ""))[0]
                out.extend(self._runs(el, base, _address(target) or href, after, depth))
            elif tag == W + "fldSimple":
                target = _field_link(el.get(W + "instr")) or href
                out.extend(self._runs(el, base, target, after, depth))
            elif tag == W + "sdt":
                inner = el.find(W + "sdtContent")
                if inner is not None:
                    out.extend(self._runs(inner, base, href, after, depth))
            elif tag in _RUN_WRAPPERS:
                out.extend(self._runs(el, base, href, after, depth))
            elif tag in (M + "oMath", M + "oMathPara"):
                text = _clean("".join(t.text or "" for t in el.iter(M + "t")))
                if text:
                    out.append({"x": text, "i": True})
        return out

    def _run_look(self, rpr, base):
        """What a run looks like: what its paragraph gives it, its own style, then its own facts."""
        facts = dict(base)
        for style in self._chain(_val(rpr, "rStyle")):
            facts.update(style["run"])
        facts.update(_run_facts(rpr))
        return facts

    def _run(self, el, base, href, after, depth):
        facts = self._run_look(el.find(W + "rPr"), base)
        if facts.pop("gone", None):
            return []
        caps = facts.pop("caps", None)
        look = {}
        for key, value in facts.items():
            _put(look, key, value)
        _put(look, "href", href)
        out = []

        def say(text):
            text = _clean(text)
            if caps:
                text = text.upper()
            self.chars_left -= len(text)
            if text:
                out.append({"x": text, **look})

        for part in el:
            tag = part.tag
            if tag == W + "t":
                say(part.text or "")
            elif tag == W + "tab":
                say("\t")
            elif tag == W + "cr" or tag == W + "br":
                if part.get(W + "type") == "page":
                    out.append({"br": "page"})
                elif part.get(W + "type") != "column":
                    say("\n")
            elif tag == W + "noBreakHyphen":
                say("\u2011")
            elif tag == W + "sym":
                say("•")
            elif tag in (W + "footnoteReference", W + "endnoteReference"):
                kind = "footnote" if tag == W + "footnoteReference" else "endnote"
                self.notes.append((kind, part.get(W + "id")))
                out.append({"x": str(len(self.notes)), "v": "sup", "n": len(self.notes)})
            elif tag in (W + "drawing", W + "pict", W + "object", MC + "AlternateContent"):
                self._drawing(part, out, after, depth)
        return out

    def _drawing(self, el, out, after, depth):
        if el.tag == MC + "AlternateContent":
            el = el.find(MC + "Choice") if el.find(MC + "Choice") is not None else el
        if depth < MAX_DEPTH:
            for box in el.iter(W + "txbxContent"):
                after.append({"t": "box", "blocks": self._blocks(box, depth + 2)})
                return
        size = next(el.iter(WP + "extent"), None)
        about = next(el.iter(WP + "docPr"), None)
        ids = [blip.get(R + "embed") for blip in el.iter(A + "blip")]
        ids += [data.get(R + "id") for data in el.iter(V + "imagedata")]
        for rel in ids[:20]:
            target = self.rels.get(rel, ("", ""))[0]
            if target not in self.names:
                continue
            picture = {"img": self.pictures.add(target, lambda name=target: self._bytes(name))}
            if size is not None:
                # English Metric Units, 12,700 to a point.
                for key, name in (("w", "cx"), ("h", "cy")):
                    if (size.get(name) or "").isdigit():
                        picture[key] = round(int(size.get(name)) / 12_700, 1)
            if about is not None:
                _put(picture, "alt", _clean(about.get("descr") or "")[:500])
            out.append(picture)

    def _bytes(self, name):
        if self.zip.getinfo(name).file_size > MAX_PART_BYTES:
            raise ValueError("too large")
        return self.zip.read(name)

    @staticmethod
    def _joined(runs):
        """Neighbours that look alike as one: Word splits a sentence at every edit."""
        out = []
        for run in runs:
            if out and "x" in run and "x" in out[-1] and "n" not in run and "n" not in out[-1]:
                if {k: v for k, v in run.items() if k != "x"} == {
                    k: v for k, v in out[-1].items() if k != "x"
                }:
                    out[-1]["x"] += run["x"]
                    continue
            out.append(run)
        return out

    def _table(self, el, depth):
        """A table, with what its style says of its cells. That lies under what the paragraphs in it
        say, as in Word, so for the time of a cell it is part of what they start from."""
        bases = self.para_base, self.run_base
        try:
            return self._table_in(el, depth, _TableLook(el, self))
        finally:
            self.para_base, self.run_base = bases

    def _table_in(self, el, depth, look):
        rows = []
        height = sum(1 for _ in self._rows(el))
        grid = [_twips(c.get(W + "w")) or 0 for c in el.findall(f"{W}tblGrid/{W}gridCol")][:200]
        open_cells = {}  # column: the cell above that a "continue" cell belongs to
        for at, tr in enumerate(self._rows(el)):
            if self.blocks_left <= 0:
                self.cut = True
                break
            cells, column = [], 0
            before = _val(tr.find(W + "trPr"), "gridBefore")
            if before and before.isdigit():
                column = min(int(before), 200)
                cells.append({"cs": column, "b": []})
            for tc in self._cells(tr):
                tcpr = tc.find(W + "tcPr")
                span = _val(tcpr, "gridSpan")
                span = min(max(int(span), 1), 200) if span and span.isdigit() else 1
                merged = tcpr.find(W + "vMerge") if tcpr is not None else None
                if merged is not None and merged.get(W + "val") != "restart":
                    above = open_cells.get(column)
                    if above is not None:
                        above["rs"] = above.get("rs", 1) + 1
                    column += span
                    continue
                facts = look.of(at, height, column, span, len(grid))
                self.para_base = {**self.doc_para, **facts["para"]}
                self.run_base = {**self.doc_run, **facts["run"]}
                cell = {"b": self._blocks(tc, depth + 1)}
                self._seen(tc, cell)
                if span > 1:
                    cell["cs"] = span
                _put(cell, "bg", _shade(tcpr) or facts["bg"])
                _put(cell, "va", {"center": "middle", "bottom": "bottom"}.get(_val(tcpr, "vAlign")))
                cells.append(cell)
                if merged is not None:
                    open_cells[column] = cell
                else:
                    open_cells.pop(column, None)
                column += span
            row = {"c": cells}
            self._seen(tr, row)
            _put(row, "h", _on(tr.find(W + "trPr"), "tblHeader"))
            rows.append(row)
        if not rows:
            return None
        table = {"t": "table", "rows": rows, "w": grid}
        line = look.line(el)
        _put(table, "plain", line is None)
        _put(table, "line", line)
        return table

    def _seen(self, el, shown):
        """Called with each row and cell of a table and what is shown for it. The editor
        (`pm_edit_word`) gives them their numbers here."""

    def _rows(self, el):
        for child in el:
            if child.tag == W + "tr":
                yield child
            elif child.tag == W + "sdt" and child.find(W + "sdtContent") is not None:
                yield from self._rows(child.find(W + "sdtContent"))
            elif child.tag == W + "ins":
                yield from self._rows(child)

    def _cells(self, tr):
        for child in tr:
            if child.tag == W + "tc":
                yield child
            elif child.tag == W + "sdt" and child.find(W + "sdtContent") is not None:
                yield from self._cells(child.find(W + "sdtContent"))


def _borders(el):
    """The colour of a table's lines, "" for the usual one, or None when it has none. `el` holds the
    sides."""
    seen = None
    for side in el if el is not None else ():
        if side.get(W + "val") in (None, "none", "nil"):
            continue
        color = _hex(side.get(W + "color"))
        if color:
            return color
        seen = ""
    return seen


def _table_style(style):
    """What a table style says: of every cell, and of those in some rows and columns."""

    def said(el):
        return {
            "run": _run_facts(el.find(W + "rPr")),
            "para": _paragraph_facts(el.find(W + "pPr")),
            "bg": _shade(el.find(W + "tcPr")),
        }

    parts = {part.get(W + "type"): said(part) for part in style.findall(W + "tblStylePr")}
    parts[""] = said(style)
    return {"parts": parts, "borders": style.find(f"{W}tblPr/{W}tblBorders")}


class _TableLook:
    """A table's style on its cells: headings, every other row, the first column."""

    # Which parts of its style a table uses, as bits of `tblLook`.
    _BITS = {
        "firstRow": 0x20,
        "lastRow": 0x40,
        "firstColumn": 0x80,
        "lastColumn": 0x100,
        "noHBand": 0x200,
        "noVBand": 0x400,
    }

    def __init__(self, el, word):
        tblpr = el.find(W + "tblPr")
        chain = word._chain(_val(tblpr, "tblStyle"))
        self.styles = [style["table"] for style in chain if "table" in style]
        look = tblpr.find(W + "tblLook") if tblpr is not None else None
        try:
            bits = int(look.get(W + "val") or "0", 16) if look is not None else 0x04A0
        except ValueError:
            bits = 0
        self.uses = {name: bool(bits & bit) for name, bit in self._BITS.items()}
        for name in self._BITS:
            if look is not None and look.get(W + name) is not None:
                self.uses[name] = look.get(W + name) in ("1", "true", "on")

    def of(self, row, height, column, span, width):
        """What the style says of the cell at this place, the stronger parts last."""
        uses = self.uses
        parts = [""]
        if not uses["noVBand"]:
            parts.append("band2Vert" if (column - uses["firstColumn"]) % 2 else "band1Vert")
        if not uses["noHBand"]:
            parts.append("band2Horz" if (row - uses["firstRow"]) % 2 else "band1Horz")
        if uses["firstColumn"] and column == 0:
            parts.append("firstCol")
        if uses["lastColumn"] and column + span >= width:
            parts.append("lastCol")
        if uses["firstRow"] and row == 0:
            parts.append("firstRow")
        if uses["lastRow"] and row == height - 1:
            parts.append("lastRow")
        out = {"run": {}, "para": {}, "bg": None}
        for part in parts:
            for style in self.styles:
                found = style["parts"].get(part)
                if found:
                    out["run"].update(found["run"])
                    out["para"].update(found["para"])
                    out["bg"] = found["bg"] or out["bg"]
        return out

    def line(self, el):
        """The colour of its lines, or None for one without any, as people use to lay out a page."""
        own = el.find(f"{W}tblPr/{W}tblBorders")
        line = _borders(own)
        if own is None:
            for style in self.styles:
                if style["borders"] is not None:
                    line = _borders(style["borders"])
        if line is None:
            for sides in el.iterfind(f"{W}tr/{W}tc/{W}tcPr/{W}tcBorders"):
                line = _borders(sides)
                if line is not None:
                    break
        return line


def _address(target):
    """A web or mail address, or None: a link to anything else in a file is not one to press."""
    target = str(target or "").strip()
    return target[:4_000] if re.match(r"(?i)^(https?://|mailto:)", target) else None


def _field_link(instruction):
    found = re.match(r'\s*HYPERLINK\s+"([^"]+)"', instruction or "")
    return _address(found.group(1)) if found else None


def view_word(path):
    return _Word(path).view()


# --- PDF -----------------------------------------------------------------------------------------


def _open_pdf(path):
    import pypdfium2 as pdfium

    try:
        return pdfium.PdfDocument(path)
    except pdfium.PdfiumError as exc:
        if "password" in str(exc).lower():
            raise ValueError("this PDF is locked with a password") from exc
        raise ValueError("this PDF can't be opened") from exc


def view_pdf(path):
    pdf = _open_pdf(path)
    try:
        count = min(len(pdf), MAX_PDF_PAGES)
        sizes = [[round(side, 1) for side in pdf.get_page_size(n)] for n in range(count)]
        out = {"kind": "pages", "pages": sizes}
        _put(out, "truncated", len(pdf) > count)
        return out
    finally:
        pdf.close()


def view_pdf_pages(path, pages, width):
    """The pages asked for, drawn `width` pixels wide, each with its words and links in place."""
    pdf = _open_pdf(path)
    try:
        try:
            pdf.init_forms()  # What was typed into a form is drawn only with this.
        except Exception:
            pass
        out = []
        for n in list(pages)[:MAX_PAGES_AT_ONCE]:
            if isinstance(n, int) and 0 <= n < min(len(pdf), MAX_PDF_PAGES):
                out.append(_draw_page(pdf, n, width))
        return {"pages": out}
    finally:
        pdf.close()


def _draw_page(pdf, n, width):
    page = pdf[n]
    try:
        across, down = page.get_size()
        scale = min(max(int(width), 100), MAX_PAGE_PX) / max(across, 1)
        scale = min(
            scale, MAX_PAGE_PX * 1.5 / max(down, 1)
        )  # one long receipt is not one huge picture
        drawn = page.render(scale=scale).to_pil().convert("RGB")
        page_out = {"n": n, **_encoded(drawn, quality=90)}
        try:
            page_out["text"] = _page_words(page)
        except Exception:
            page_out["text"] = []  # The page can be read, only not selected.
        try:
            page_out["links"] = _page_links(pdf, page)
        except Exception:
            page_out["links"] = []
        return page_out
    finally:
        page.close()


def _on_page(page, left, bottom, right, top):
    """A box in the page's own coordinates, as left, top, width and height on the page as it is
    drawn: rotated, and cropped."""
    across, down = page.get_size()
    x0, y0, x1, y1 = page.get_cropbox()
    turned = page.get_rotation()
    corners = [(left - x0, bottom - y0), (right - x0, top - y0)]
    wide, high = x1 - x0, y1 - y0
    if turned == 90:
        corners = [(y, wide - x) for x, y in corners]
    elif turned == 180:
        corners = [(wide - x, high - y) for x, y in corners]
    elif turned == 270:
        corners = [(high - y, x) for x, y in corners]
    xs, ys = sorted(c[0] for c in corners), sorted(c[1] for c in corners)
    return [
        round(v, 5)
        for v in (
            xs[0] / across,
            (down - ys[1]) / down,
            (xs[1] - xs[0]) / across,
            (ys[1] - ys[0]) / down,
        )
    ]


MAX_PIECES = 6_000


def _page_words(page):
    """The page's text in pieces, each with its box: a transparent copy laid over the picture is
    what makes it possible to select and copy."""
    words = page.get_textpage()
    try:
        out = []
        for i in range(min(words.count_rects(), MAX_PIECES)):
            box = words.get_rect(i)
            text = _clean(words.get_text_bounded(*box)).strip()
            if text and "\n" not in text:
                out.append([*_on_page(page, *box), text])
        return out
    finally:
        words.close()


def _page_links(pdf, page):
    import ctypes

    import pypdfium2.raw as raw

    out = []
    at, link = ctypes.c_int(0), raw.FPDF_LINK()
    while len(out) < 500 and raw.FPDFLink_Enumerate(page.raw, at, link):
        box = raw.FS_RECTF()
        if not raw.FPDFLink_GetAnnotRect(link, box):
            continue
        place = _on_page(page, box.left, box.bottom, box.right, box.top)
        action = raw.FPDFLink_GetAction(link)
        kind = raw.FPDFAction_GetType(action) if action else 0
        if kind == raw.PDFACTION_URI:
            size = raw.FPDFAction_GetURIPath(pdf.raw, action, None, 0)
            held = ctypes.create_string_buffer(min(size, 8_192))
            raw.FPDFAction_GetURIPath(pdf.raw, action, held, len(held))
            address = _address(_clean(held.value.decode("utf-8", "ignore")))
            if address:
                out.append([*place, address])
            continue
        dest = raw.FPDFLink_GetDest(pdf.raw, link)
        if not dest and kind == raw.PDFACTION_GOTO:
            dest = raw.FPDFAction_GetDest(pdf.raw, action)
        if dest:
            target = raw.FPDFDest_GetDestPageIndex(pdf.raw, dest)
            if target >= 0:
                out.append([*place, target])
    return out


# --- PowerPoint ----------------------------------------------------------------------------------

P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"

_SLIDE_ALIGN = {"ctr": "center", "r": "right", "just": "justify", "dist": "justify"}
_ANCHOR = {"ctr": "middle", "b": "bottom"}
_COLOR_NAMES = {
    "black": "000000",
    "white": "ffffff",
    "red": "ff0000",
    "green": "008000",
    "blue": "0000ff",
    "yellow": "ffff00",
    "gray": "808080",
    "grey": "808080",
}


class _Colors:
    """A deck's theme colours by the names its slides use."""

    def __init__(self, master):
        self.scheme = {}
        self.map = {}
        try:
            from defusedxml import ElementTree

            for rel in master.part.rels.values():
                if rel.reltype.endswith("/theme"):
                    theme = ElementTree.fromstring(rel.target_part.blob)
                    for entry in theme.find(f"{A}themeElements/{A}clrScheme"):
                        value = entry[0].get("lastClr") or entry[0].get("val")
                        self.scheme[entry.tag[len(A) :]] = value
            mapping = master._element.find(P + "clrMap")
            self.map = dict(mapping.attrib) if mapping is not None else {}
        except Exception:
            pass  # Without a theme the slides show in black on white.

    def of(self, fill, placeholder=None):
        """The colour in a `solidFill` (or a gradient's first stop), with its shade worked out."""
        if fill is None:
            return None
        for el in fill:
            name = el.tag[len(A) :]
            if name == "srgbClr":
                value = el.get("val")
            elif name == "sysClr":
                value = el.get("lastClr")
            elif name == "prstClr":
                value = _COLOR_NAMES.get(el.get("val"))
            elif name == "schemeClr":
                key = el.get("val")
                if key == "phClr":
                    value = (placeholder or "").lstrip("#")
                else:
                    value = self.scheme.get(self.map.get(key, key))
            else:
                continue
            return _shaded(value, el) if value and _HEX.match(value) else None
        return None


def _shaded(value, el):
    r, g, b = (int(value[i : i + 2], 16) / 255 for i in (0, 2, 4))
    for change in el:
        try:
            by = int(change.get("val", "")) / 100_000
        except ValueError:
            continue
        name = change.tag[len(A) :]
        if name in ("lumMod", "lumOff", "satMod"):
            h, lum, s = colorsys.rgb_to_hls(r, g, b)
            if name == "lumMod":
                lum *= by
            elif name == "lumOff":
                lum += by
            else:
                s *= by
            r, g, b = colorsys.hls_to_rgb(h, min(max(lum, 0), 1), min(max(s, 0), 1))
        elif name == "shade":
            r, g, b = r * by, g * by, b * by
        elif name == "tint":
            r, g, b = (1 - (1 - c) * by for c in (r, g, b))
    return "#" + "".join(f"{round(min(max(c, 0), 1) * 255):02x}" for c in (r, g, b))


# The shapes people use most that aren't boxes, as corners in hundredths of their own frame, with
# the adjustments PowerPoint starts them with.
_POLYGONS = {
    "triangle": "50 0 100 100 0 100",
    "rtTriangle": "0 0 100 100 0 100",
    "diamond": "50 0 100 50 50 100 0 50",
    "flowChartDecision": "50 0 100 50 50 100 0 50",
    "parallelogram": "25 0 100 0 75 100 0 100",
    "trapezoid": "25 0 75 0 100 100 0 100",
    "pentagon": "50 0 100 38 81 100 19 100 0 38",
    "hexagon": "25 0 75 0 100 50 75 100 25 100 0 50",
    "homePlate": "0 0 75 0 100 50 75 100 0 100",
    "chevron": "0 0 75 0 100 50 75 100 0 100 25 50",
    "rightArrow": "0 25 60 25 60 0 100 50 60 100 60 75 0 75",
    "leftArrow": "100 25 40 25 40 0 0 50 40 100 40 75 100 75",
    "upArrow": "25 100 25 40 0 40 50 0 100 40 75 40 75 100",
    "downArrow": "25 0 25 60 0 60 50 100 100 60 75 60 75 0",
}
_PATH_STEPS = {"moveTo": "M", "lnTo": "L", "cubicBezTo": "C", "quadBezTo": "Q"}


def _outline(look):
    """A shape that isn't a box, as `[width, height, SVG path]`: None for one that is, and an empty
    list for one whose outline can't be worked out (it is then drawn without a fill)."""
    named = look.find(A + "prstGeom") if look is not None else None
    if named is not None and named.get("prst") in _POLYGONS:
        return [100, 100, f"M{_POLYGONS[named.get('prst')]}Z"]
    own = look.find(f"{A}custGeom/{A}pathLst") if look is not None else None
    if own is None:
        return None
    paths, frame = [], None
    for path in own.findall(A + "path")[:50]:
        size = (path.get("w", "0"), path.get("h", "0"))
        if not all(v.isdigit() for v in size) or size == ("0", "0") or frame not in (None, size):
            return []
        frame = size
        for step in list(path)[:5_000]:
            name = step.tag[len(A) :]
            if name == "close":
                paths.append("Z")
                continue
            numbers = [v for pt in step.findall(A + "pt") for v in (pt.get("x"), pt.get("y"))]
            # A place worked out by a formula, or an arc: more than this reads.
            if name not in _PATH_STEPS or not all(re.match(r"^-?\d+$", v or "") for v in numbers):
                return []
            paths.append(_PATH_STEPS[name] + " ".join(numbers))
    text = "".join(paths)
    if not text or len(text) > 60_000:
        return []
    return [max(int(frame[0]), 1), max(int(frame[1]), 1), text]


class _Slides:
    def __init__(self, path):
        from pptx import Presentation

        self.deck = Presentation(path)
        self.wide = self.deck.slide_width or 9_144_000
        self.high = self.deck.slide_height or 6_858_000
        self.pictures = _Pictures()
        self.colors = {}

    def view(self):
        slides = list(self.deck.slides)
        out = {
            "kind": "slides",
            "ratio": round(self.wide / self.high, 4),
            "slides": [self._slide(s) for s in slides[:MAX_SLIDES]],
        }
        out["pictures"] = self.pictures.sent
        _put(out, "truncated", len(slides) > MAX_SLIDES)
        return out

    def _slide(self, slide):
        layout = slide.slide_layout
        master = layout.slide_master
        if master.part.partname not in self.colors:
            self.colors[master.part.partname] = _Colors(master)
        self.color = self.colors[master.part.partname]
        self.master = master
        out = {"shapes": []}
        for source in (slide, layout, master):
            ground = self._ground(source)
            if ground:
                out.update(ground)
                break
        shown = [slide]
        if slide._element.get("showMasterSp") != "0":
            shown.insert(0, layout)
            if layout._element.get("showMasterSp") != "0":
                shown.insert(0, master)
        for source in shown:
            for shape in source.shapes:
                # A layout's own placeholders are the empty frames of the slide's.
                if source is slide or not shape.is_placeholder:
                    self._shape(shape, out["shapes"], None, 0)
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
            _put(out, "notes", _clean(slide.notes_slide.notes_text_frame.text)[:20_000].strip())
        return out

    def _ground(self, source):
        ground = source._element.find(f"{P}cSld/{P}bg")
        if ground is None:
            return None
        look = ground.find(P + "bgPr")
        if look is None:
            ref = ground.find(P + "bgRef")
            color = self.color.of(ref)
            return {"bg": color} if color else None
        picture = look.find(f"{A}blipFill/{A}blip")
        if picture is not None:
            number = self._embedded(source.part, picture.get(R + "embed"))
            if number is not None:
                return {"pic": number}
        color = self._fill(look)
        return {"bg": color} if color else None

    def _fill(self, el):
        """A shape's colour: a plain one, or a gradient's first."""
        if el is None:
            return None
        solid = el.find(A + "solidFill")
        if solid is not None:
            return self.color.of(solid)
        stops = el.find(f"{A}gradFill/{A}gsLst")
        if stops is not None and len(stops):
            return self.color.of(stops[0])
        return None

    def _embedded(self, part, rel_id):
        try:
            blob = part.related_part(rel_id)
            return self.pictures.add(str(blob.partname), lambda: blob.blob)
        except Exception:
            return None

    def _shape(self, shape, out, group, depth):
        """One shape with its place as hundredths of the slide. `group` turns a place inside a group
        into one on the slide."""
        if depth > MAX_DEPTH or len(out) > 2_000:
            return
        try:
            box = (shape.left, shape.top, shape.width, shape.height)
            if None in box:
                return
            x, y, w, h = (float(v) for v in box)
            if group:
                x, y, w, h = group(x, y, w, h)
            place = {
                "x": round(x / self.wide * 100, 3),
                "y": round(y / self.high * 100, 3),
                "w": round(w / self.wide * 100, 3),
                "h": round(h / self.high * 100, 3),
            }
            _put(place, "rot", round(float(getattr(shape, "rotation", 0) or 0), 1))
            tag = shape._element.tag
            if tag == P + "grpSp":
                inner = self._group(shape._element, group)
                for child in shape.shapes:
                    self._shape(child, out, inner, depth + 1)
            elif tag == P + "pic":
                blip = shape._element.find(f"{P}blipFill/{A}blip")
                number = self._embedded(shape.part, blip.get(R + "embed"))
                out.append({**place, "img": number, **self._crop(shape)})
            elif getattr(shape, "has_table", False) and shape.has_table:
                out.append({**place, "table": self._table(shape.table, shape)})
            elif getattr(shape, "has_chart", False) and shape.has_chart:
                out.append({**place, "chart": self._chart(shape.chart)})
            else:
                drawn = self._drawn(shape)
                if drawn:
                    out.append({**place, **drawn})
        except Exception:
            return  # One shape that can't be read leaves the rest of the slide.

    @staticmethod
    def _crop(shape):
        crop = [shape.crop_left, shape.crop_top, shape.crop_right, shape.crop_bottom]
        if not any(crop) or min(crop) < 0 or crop[0] + crop[2] >= 1 or crop[1] + crop[3] >= 1:
            return {}
        return {"crop": [round(c, 4) for c in crop]}

    @staticmethod
    def _group(el, outer):
        xfrm = el.find(f"{P}grpSpPr/{A}xfrm")

        def pair(tag, one, two):
            at = xfrm.find(A + tag)
            return float(at.get(one)), float(at.get(two))

        if xfrm is None or xfrm.find(A + "chExt") is None:
            return outer
        (ox, oy), (ow, oh) = pair("off", "x", "y"), pair("ext", "cx", "cy")
        (cx, cy), (cw, ch) = pair("chOff", "x", "y"), pair("chExt", "cx", "cy")
        by_x, by_y = ow / cw if cw else 1, oh / ch if ch else 1

        def place(x, y, w, h):
            found = ox + (x - cx) * by_x, oy + (y - cy) * by_y, w * by_x, h * by_y
            return outer(*found) if outer else found

        return place

    def _drawn(self, shape):
        """A box, a line or words: what it is filled with, and its text."""
        el = shape._element
        look = el.find(P + "spPr")
        out = {}
        geometry = look.find(A + "prstGeom") if look is not None else None
        name = geometry.get("prst") if geometry is not None else ""
        if name == "ellipse":
            out["geom"] = "ellipse"
        elif name.startswith("round"):
            out["geom"] = "round"
        elif name in ("line", "straightConnector1") or el.tag == P + "cxnSp":
            out["geom"] = "line"
        outline = _outline(look)
        style = el.find(P + "style")
        filled = self._fill(look)
        if filled is None and style is not None and look.find(A + "noFill") is None:
            ref = style.find(A + "fillRef")
            filled = self.color.of(ref) if ref is not None and ref.get("idx") != "0" else None
        _put(out, "bg", filled)
        line = look.find(A + "ln") if look is not None else None
        edge = self._fill(line)
        if edge is None and style is not None and (line is None or line.find(A + "noFill") is None):
            ref = style.find(A + "lnRef")
            edge = self.color.of(ref) if ref is not None and ref.get("idx") != "0" else None
        _put(out, "line", edge)
        if outline:
            out["path"] = outline
        elif outline is not None:
            out.pop("bg", None)
            out.pop("line", None)
        if out.get("geom") == "line":
            flip = look.find(A + "xfrm") if look is not None else None
            if flip is not None and (flip.get("flipV") == "1") != (flip.get("flipH") == "1"):
                out["flip"] = True
            return out if edge else None
        words = el.find(P + "txBody")
        if words is not None:
            font = None
            if style is not None and style.find(A + "fontRef") is not None:
                font = self.color.of(style.find(A + "fontRef"))
            self._words(words, shape, out, font)
        if "ps" not in out and "bg" not in out and "line" not in out:
            return None
        return out

    # -- the words, and the settings they take from the layout and the master

    def _sources(self, shape):
        """Where a paragraph's settings come from after its own, the nearest first."""
        sources = [shape._element.find(f"{P}txBody/{A}lstStyle")]
        kind = "otherStyle"
        if getattr(shape, "is_placeholder", False):
            role = str(shape.placeholder_format.type or "")
            kind = "titleStyle" if "TITLE" in role and "SUB" not in role else "bodyStyle"
            if any(w in role for w in ("DATE", "FOOTER", "SLIDE_NUMBER")):
                kind = "otherStyle"
            above = shape
            for _ in range(3):
                above = getattr(above, "_base_placeholder", None)
                if above is None:
                    break
                sources.append(above._element.find(f"{P}txBody/{A}lstStyle"))
        sources.append(self.master._element.find(f"{P}txStyles/{P}{kind}"))
        defaults = self.deck.part._element.find(P + "defaultTextStyle")
        sources.append(defaults)
        return [s for s in sources if s is not None]

    def _body(self, shape):
        """The text frame's own settings, down through its placeholders."""
        found, at = [], shape
        for _ in range(4):
            if at is None:
                break
            el = at._element.find(f"{P}txBody/{A}bodyPr")
            if el is not None:
                found.append(el)
            at = (
                getattr(at, "_base_placeholder", None) if getattr(at, "is_placeholder", 0) else None
            )
        return found

    def _words(self, body, shape, out, font):
        frames = self._body(shape) or [body.find(A + "bodyPr")]
        shrink = frames[0].find(A + "normAutofit") if frames[0] is not None else None
        scale = int(shrink.get("fontScale", 100_000)) / 100_000 if shrink is not None else 1
        anchor = next((f.get("anchor") for f in frames if f is not None and f.get("anchor")), None)
        sources = self._sources(shape)
        paragraphs, counts = [], {}
        for p in body.findall(A + "p")[:2_000]:
            paragraphs.append(self._line(p, sources, scale, font, counts, shape))
        if any(line["r"] for line in paragraphs):
            out["ps"] = paragraphs
            _put(out, "va", _ANCHOR.get(anchor))
            _put(
                out, "wrap", next((f.get("wrap") for f in frames if f is not None), None) == "none"
            )

    def _line(self, p, sources, scale, font, counts, shape):
        own = p.find(A + "pPr")
        level = int(own.get("lvl", 0)) if own is not None else 0
        chain = [own] + [s.find(f"{A}lvl{level + 1}pPr") for s in sources]
        chain = [c for c in chain if c is not None]
        line = {}
        align = next((c.get("algn") for c in chain if c.get("algn")), None)
        _put(line, "a", _SLIDE_ALIGN.get(align))
        _put(line, "l", min(level, 8))
        runs = []
        for part in p:
            if part.tag == A + "br":
                runs.append({"x": "\n"})
            elif part.tag in (A + "r", A + "fld"):
                text = part.find(A + "t")
                run = {"x": _clean(text.text or "") if text is not None else ""}
                if not run["x"]:
                    continue
                own_look = part.find(A + "rPr")
                looks = [own_look] + [c.find(A + "defRPr") for c in chain]
                looks = [x for x in looks if x is not None]
                self._look(run, own_look, looks, scale, font, shape)
                runs.append(run)
        line["r"] = _Word._joined(runs)
        marker = None
        for c in chain:
            if c.find(A + "buNone") is not None:
                break
            if c.find(A + "buChar") is not None:
                marker = _bullet(c.find(A + "buChar").get("char"), level)
                break
            if c.find(A + "buAutoNum") is not None:
                marker = self._numbered(c.find(A + "buAutoNum"), level, counts)
                break
        if marker is None or not line["r"]:
            counts.pop(level, None)
        if line["r"]:
            _put(line, "m", marker)
        return line

    @staticmethod
    def _numbered(el, level, counts):
        for deeper in [k for k in counts if k > level]:
            del counts[deeper]
        counts[level] = counts.get(level, int(el.get("startAt", 1)) - 1) + 1
        kind = el.get("type", "arabicPeriod")
        how = {
            "alphaLc": "lowerLetter",
            "alphaUc": "upperLetter",
            "romanLc": "lowerRoman",
            "romanUc": "upperRoman",
        }.get(kind[:7], "decimal")
        n = number_as(counts[level], how)
        if kind.endswith("ParenBoth"):
            return f"({n})"
        return f"{n})" if kind.endswith("ParenR") else f"{n}."

    def _look(self, run, own_look, looks, scale, font, shape):
        def first(name):
            return next((x.get(name) for x in looks if x.get(name) is not None), None)

        for name, key in (("b", "b"), ("i", "i")):
            _put(run, key, first(name) in ("1", "true"))
        _put(run, "u", first("u") not in (None, "none"))
        _put(run, "s", first("strike") not in (None, "noStrike"))
        raised = first("baseline")
        if raised and raised.lstrip("-").isdigit() and int(raised):
            run["v"] = "sup" if int(raised) > 0 else "sub"
        size = first("sz")
        points = int(size) / 100 if size and size.isdigit() else 18
        # Of the slide's width, so the letters keep their size against it however wide it is drawn.
        run["f"] = round(points * scale * 12_700 / self.wide * 100, 3)
        # A shape's own colour for its words goes before what the deck says for all words.
        own = own_look.find(A + "solidFill") if own_look is not None else None
        color = self.color.of(own) if own is not None else font
        if color is None:
            color = next(
                (c for c in (self.color.of(x.find(A + "solidFill")) for x in looks) if c), None
            )
        _put(run, "c", color)
        latin = next((x.find(A + "latin") for x in looks if x.find(A + "latin") is not None), None)
        if latin is not None:
            _put(run, "ff", _family(latin.get("typeface") or ""))
        click = own_look.find(A + "hlinkClick") if own_look is not None else None
        if click is not None:
            try:
                _put(run, "href", _address(shape.part.rels[click.get(R + "id")].target_ref))
            except (KeyError, AttributeError):
                pass

    def _table(self, table, shape):
        widths = [round(c.width / self.wide * 100, 3) for c in table.columns]
        rows = []
        sources = [
            s for s in [self.deck.part._element.find(P + "defaultTextStyle")] if s is not None
        ]
        for r, row in enumerate(list(table.rows)[:500]):
            cells = []
            for cell in row.cells:
                if cell.is_spanned:
                    continue
                made = {"ps": []}
                counts = {}
                for p in cell._tc.findall(f"{A}txBody/{A}p"):
                    made["ps"].append(self._line(p, sources, 1, None, counts, shape))
                if cell.is_merge_origin:
                    made["cs"], made["rs"] = cell.span_width, cell.span_height
                _put(made, "bg", self._fill(cell._tc.find(A + "tcPr")))
                cells.append(made)
            made_row = {"c": cells}
            _put(made_row, "h", r == 0 and table.first_row)
            rows.append(made_row)
        return {"rows": rows, "w": widths}

    @staticmethod
    def _chart(chart):
        """A chart as its numbers. Drawing one as PowerPoint does is a program of its own."""
        plot = chart.plots[0]
        names = [_clean(c)[:200] for c in list(plot.categories)[:200]]
        series = [
            {
                "name": _clean(s.name or "")[:200],
                "v": [_plain_number(v) for v in list(s.values)[:200]],
            }
            for s in list(plot.series)[:30]
        ]
        title = chart.chart_title.text_frame.text if chart.has_title else ""
        return {"title": _clean(title)[:300], "names": names, "series": series}


def view_slides(path):
    return _Slides(path).view()


# --- spreadsheets --------------------------------------------------------------------------------


def _plain_number(value):
    if value is None:
        return ""
    if isinstance(value, float):
        if not math.isfinite(value):
            return ""
        return f"{value:.10g}"
    return str(value)


_CURRENCY = re.compile(r"\[\$([^\]-]*)[^\]]*\]")


def shown_as(value, code):
    """A cell's value as the spreadsheet app shows it, near enough: its dates, percent, thousands,
    decimals and currency. A format this doesn't know shows the plain value."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    code = code or "General"
    if isinstance(value, datetime.datetime | datetime.date | datetime.time):
        return _shown_date(value, code)
    if isinstance(value, datetime.timedelta):
        minutes, seconds = divmod(int(value.total_seconds()), 60)
        hours, minutes = divmod(minutes, 60)
        return f"{hours}:{minutes:02d}:{seconds:02d}"
    if not isinstance(value, int | float) or code in ("General", "@"):
        return _plain_number(value)
    if isinstance(value, float) and not math.isfinite(value):
        return ""
    parts = code.split(";")
    part = parts[0]
    amount = value
    if value < 0 and len(parts) > 1 and parts[1]:
        part, amount = parts[1], -value
    elif value == 0 and len(parts) > 2:
        part = parts[2]
    part = _CURRENCY.sub(lambda m: m.group(1), part)
    part = re.sub(r"\[[^\]]*\]", "", part)  # colours and conditions
    part = re.sub(r"_.|\*.", "", part)  # space for alignment
    if "E+" in part.upper() or "?/" in part:
        return _plain_number(value)
    found = re.search(r"[#0][#0,]*(\.[0#?]+)?,*", part)
    if not found:
        return re.sub(r'["\\]', "", part) if part.strip() else ""
    digits = found.group(0)
    if part.count("%"):
        amount *= 100 ** part.count("%")
    for _ in range(len(digits) - len(digits.rstrip(","))):
        amount /= 1_000
    decimals = found.group(1) or ""
    most, least = len(decimals) - 1 if decimals else 0, decimals.count("0")
    text = f"{abs(amount):{',' if ',' in digits.rstrip(',') else ''}.{most}f}"
    if most > least and "." in text:
        whole, rest = text.split(".")
        rest = rest[:least] + rest[least:].rstrip("0")
        text = f"{whole}.{rest}" if rest else whole
    whole = digits.split(".")[0].replace(",", "")
    zeros = whole.count("0")
    if zeros > 1:
        text = text.rjust(len(text) + zeros - len(text.split(".")[0]), "0")
    before = re.sub(r'["\\]', "", part[: found.start()])
    after = re.sub(r'["\\]', "", part[found.end() :])
    sign = "-" if amount < 0 and float(text.replace(",", "") or 0) else ""
    return f"{sign}{before}{text}{after}".strip()


def _shown_date(value, code):
    low = re.sub(r'"[^"]*"|\[[^\]]*\]', "", code.lower())
    has_date = any(c in low for c in "yd") or code == "General"
    has_time = "h" in low or "s" in low
    if isinstance(value, datetime.time):
        return value.strftime("%H:%M:%S" if "s" in low else "%H:%M")
    if not isinstance(value, datetime.datetime):
        value = datetime.datetime(value.year, value.month, value.day)
    month = "%b" if "mmm" in low and "mmmm" not in low else "%B" if "mmmm" in low else "%m"
    out = ""
    if has_date or not has_time:
        if month == "%m":
            order = [c for c in dict.fromkeys(re.sub(r"[^ymd]", "", low))] or ["d", "m", "y"]
            names = {"y": "%Y", "m": "%m", "d": "%d"}
            joint = "/" if "/" in low else "." if "." in low else "-"
            out = joint.join(value.strftime(names[c]) for c in order)
        else:
            bits = (["%d"] if "d" in low else []) + [month] + (["%Y"] if "y" in low else [])
            out = value.strftime(" ".join(bits))
    if has_time:
        clock = value.strftime("%H:%M:%S" if "s" in low else "%H:%M")
        out = f"{out} {clock}".strip()
    return out


class _Cells:
    """The styles a workbook's cells use, each sent once and named by its number."""

    def __init__(self):
        self.left = MAX_CELLS
        self.styles = []
        self.numbers = {}

    def style(self, look):
        if not look:
            return None
        key = tuple(sorted(look.items()))
        if key not in self.numbers:
            if len(self.styles) >= 5_000:
                return None
            self.numbers[key] = len(self.styles)
            self.styles.append(look)
        return self.numbers[key]


def _cell_look(cell, theme):
    look = {}
    font = cell.font
    if font is not None:
        _put(look, "b", bool(font.b))
        _put(look, "i", bool(font.i))
        _put(look, "u", bool(font.u))
        _put(look, "s", bool(font.strike))
        color = _cell_color(font.color, theme)
        _put(look, "c", color if color != "#000000" else None)
        if font.sz and abs(font.sz - 11) > 1.5:
            look["f"] = min(max(float(font.sz), 6), 48)
    fill = cell.fill
    if fill is not None and getattr(fill, "fill_type", None) == "solid":
        color = _cell_color(fill.fgColor, theme)
        _put(look, "bg", color if color != "#ffffff" else None)
    place = cell.alignment
    if place is not None:
        _put(
            look, "a", place.horizontal if place.horizontal in ("center", "right", "left") else None
        )
        _put(look, "w", bool(place.wrap_text))
    return look


def _cell_color(color, theme):
    if color is None:
        return None
    if color.type == "rgb":
        return _hex(color.rgb) if isinstance(color.rgb, str) else None
    if color.type == "indexed":
        from openpyxl.styles.colors import COLOR_INDEX

        if color.indexed < len(COLOR_INDEX) and color.indexed not in (64, 65):
            return _hex(COLOR_INDEX[color.indexed])
        return None
    if color.type == "theme" and color.theme < len(theme):
        base = theme[color.theme]
        if not base:
            return None
        r, g, b = (int(base[i : i + 2], 16) / 255 for i in (0, 2, 4))
        h, lum, s = colorsys.rgb_to_hls(r, g, b)
        tint = color.tint or 0
        lum = lum * (1 + tint) if tint < 0 else lum + (1 - lum) * tint
        return "#" + "".join(
            f"{round(c * 255):02x}" for c in colorsys.hls_to_rgb(h, min(max(lum, 0), 1), s)
        )
    return None


def _theme_colors(book):
    """A workbook's theme colours in the order cells number them: light and dark change places."""
    raw = getattr(book, "loaded_theme", None)
    if not raw:
        return []
    try:
        from defusedxml import ElementTree

        scheme = ElementTree.fromstring(raw).find(f"{A}themeElements/{A}clrScheme")
        found = [(c[0].get("lastClr") or c[0].get("val") or "") for c in scheme]
        found = [c if _HEX.match(c) else None for c in found]
        return [found[1], found[0], found[3], found[2], *found[4:]]
    except Exception:
        return []


def _row_of(cells, budget, theme):
    """One row as `[text, style, is a number]`, short where there is nothing to say, without the
    empty cells at its end."""
    out = []
    for cell in cells[:MAX_SHEET_COLS]:
        text = _clean(shown_as(cell.value, cell.number_format))[:MAX_CELL_CHARS]
        style = budget.style(_cell_look(cell, theme)) if cell.has_style else None
        number = isinstance(cell.value, int | float) and not isinstance(cell.value, bool)
        number = number or isinstance(cell.value, datetime.date | datetime.time)
        if not text and style is None:
            out.append(0)
        elif style is None and not number:
            out.append(text)
        else:
            out.append([text, -1 if style is None else style, 1 if number else 0])
    while out and out[-1] == 0:
        out.pop()
    budget.left -= max(len(out), 1)
    return out


def view_workbook(path):
    from openpyxl import load_workbook

    book = load_workbook(path, data_only=True)
    theme = _theme_colors(book)
    budget = _Cells()
    sheets = []
    for ws in book.worksheets[:MAX_SHEETS]:
        if ws.sheet_state != "visible":
            continue
        rows = []
        for cells in ws.iter_rows(max_row=min(ws.max_row, MAX_SHEET_ROWS)):
            if budget.left <= 0:
                break
            rows.append(_row_of(cells, budget, theme))
        while rows and not rows[-1]:
            rows.pop()
        sheet = {"name": _clean(ws.title)[:200], "rows": rows}
        _put(sheet, "widths", _widths(ws))
        merges = [
            [m.min_row - 1, m.min_col - 1, m.max_row - m.min_row + 1, m.max_col - m.min_col + 1]
            for m in list(ws.merged_cells.ranges)[:5_000]
            if m.min_row <= len(rows) and m.min_col <= MAX_SHEET_COLS
        ]
        _put(sheet, "merges", merges)
        if ws.max_row > len(rows) and (len(rows) >= MAX_SHEET_ROWS or budget.left <= 0):
            sheet["of"] = ws.max_row
        if ws.freeze_panes:
            from openpyxl.utils.cell import coordinate_from_string

            _put(sheet, "frozen", min(coordinate_from_string(ws.freeze_panes)[1] - 1, 5))
        sheets.append(sheet)
    if not sheets:
        raise ValueError("this workbook has no sheets PM can read")
    return {"kind": "sheets", "sheets": sheets, "styles": budget.styles}


def _widths(ws):
    """Columns with a width of their own, in pixels (Excel counts in digits, about 7 pixels each).
    A hidden one is 0."""
    from openpyxl.utils import column_index_from_string

    out = {}
    for letter, dim in ws.column_dimensions.items():
        first = dim.min or column_index_from_string(letter)
        for column in range(first, min(dim.max or first, MAX_SHEET_COLS) + 1):
            if dim.hidden:
                out[column - 1] = 0
            elif dim.customWidth or dim.width != 13:
                out[column - 1] = round(min(max(dim.width, 2), 80) * 7 + 5)
    return out


def view_table_text(path, encoding):
    """A CSV or TSV file as a sheet."""
    import csv

    with open(path, encoding=encoding, errors="replace", newline="") as fh:
        sample = fh.read(65_536)
        fh.seek(0)
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
        except csv.Error:
            dialect = csv.excel_tab if str(path).lower().endswith(".tsv") else csv.excel
        rows, left, total = [], MAX_CELLS, 0
        for row in csv.reader(fh, dialect):
            total += 1
            if len(rows) >= MAX_SHEET_ROWS or left <= 0:
                continue
            cells = [_clean(c)[:MAX_CELL_CHARS] for c in row[:MAX_SHEET_COLS]]
            left -= max(len(cells), 1)
            rows.append([[c, -1, 1] if _NUMBER.match(c) else c or 0 for c in cells])
    sheet = {"name": "", "rows": rows}
    _put(sheet, "of", total if total > len(rows) else None)
    return {"kind": "sheets", "sheets": [sheet], "styles": []}


_NUMBER = re.compile(r"^\s*[-+]?[£$€]?\d[\d,. ]*%?\s*$")


# --- which reader --------------------------------------------------------------------------------

PICTURE_EXTS = ("png", "jpg", "jpeg", "gif", "bmp", "tif", "tiff", "webp", "heic", "heif")


def view(path, ext, encoding_of):
    """The view of one file. `encoding_of` is the worker's own guess at a text file's encoding."""
    if ext == "docx":
        return view_word(path)
    if ext == "pdf":
        return view_pdf(path)
    if ext == "pptx":
        return view_slides(path)
    if ext in ("xlsx", "xlsm"):
        return view_workbook(path)
    if ext in ("csv", "tsv"):
        return view_table_text(path, encoding_of(path))
    if ext in PICTURE_EXTS:
        return {"kind": "image", **encode_picture(path, most=2_400)}
    raise ValueError("PM has no formatted view of this kind of file")
