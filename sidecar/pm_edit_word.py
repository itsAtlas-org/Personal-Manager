# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""A Word file opened for editing, and an edit written back into it.

The file is the person's own, often made and used with others in Word. So nothing is written again
from what PM understood of it: the edit is compared with what was opened (`pm_edit`), and only the
paragraphs that changed are touched. In those, every character that stayed keeps its own run with
all its settings, new text takes the settings of the text beside it, and bookmarks, comments, notes
and recorded changes stay where they were. Every other part of the file is copied byte for byte.

`open_word` gives the reader's own shapes with a number on each paragraph, row and cell (`k`) and on
each thing PM keeps but can't edit (`at`). A stretch PM can only keep whole, such as a table of
contents, is one `keep` block. The numbers are places in the file, so the same file always gives the
same ones; `save_word` reads it again and counts again.

Before the new file is handed over it is opened once more and compared with what was asked for. Text
that didn't come out right is an error, never a saved file.
"""

import copy
import hashlib
import io
import posixpath
import zipfile

import pm_edit
import pm_view as V
from pm_edit import CantSave, Changed
from pm_view import MC, PKG, R, W

MAX_FILE_BYTES = 40 * 1024 * 1024

XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"
TYPES = "{http://schemas.openxmlformats.org/package/2006/content-types}"
REL_KIND = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/"
PART_KIND = "application/vnd.openxmlformats-officedocument.wordprocessingml."

# The order Word wants inside `w:rPr` and `w:pPr`. One out of order makes it call a file damaged.
_RPR = (
    "rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof "
    "snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd "
    "fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange"
).split()
_PPR = (
    "pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr "
    "shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE "
    "autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents "
    "suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr "
    "sectPr pPrChange"
).split()

_RANGES = {
    W + "bookmarkStart": ("bookmark", 0),
    W + "bookmarkEnd": ("bookmark", 1),
    W + "commentRangeStart": ("comment", 0),
    W + "commentRangeEnd": ("comment", 1),
    W + "permStart": ("perm", 0),
    W + "permEnd": ("perm", 1),
    W + "moveFromRangeStart": ("from", 0),
    W + "moveFromRangeEnd": ("from", 1),
    W + "moveToRangeStart": ("to", 0),
    W + "moveToRangeEnd": ("to", 1),
}
# Notes Word leaves for itself and makes again.
_DROPPED = (W + "proofErr", W + "lastRenderedPageBreak")
_LINKS = (W + "hyperlink", W + "fldSimple")

_COLOR_NAMES = {value: key for key, value in V._HIGHLIGHTS.items()}
_JC = {"left": "left", "center": "center", "right": "right", "justify": "both"}
_STYLE_NAMES = {"title": "title", "subtitle": "subtitle", "quote": "quote", "caption": "caption"}
_STYLE_NAMES.update({f"h{n}": f"heading {n}" for n in range(1, 7)})
# A heading's own letters are its style's to say, so the editor is told only what differs.
_LOUD = ("b", "i", "u", "s", "v", "c", "h")


def _parse(raw):
    from lxml import etree

    parser = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)
    root = etree.fromstring(raw, parser)
    if root.getroottree().docinfo.doctype:
        raise ValueError("a Word file has no document type")
    return root


def _make(tag, **values):
    from lxml import etree

    el = etree.Element(W + tag)
    for key, value in values.items():
        el.set(W + key, str(value))
    return el


def _place(parent, el, order):
    """Puts a setting where the format wants it, in place of one of the same name."""
    for old in parent.findall(el.tag):
        parent.remove(old)
    rank = {W + name: n for n, name in enumerate(order)}
    mine = rank[el.tag]
    for at, child in enumerate(parent):
        if rank.get(child.tag, len(order)) > mine:
            parent.insert(at, el)
            return
    parent.append(el)


def _drop(parent, *tags):
    for tag in tags:
        for el in parent.findall(W + tag):
            parent.remove(el)


def _bare(el):
    """The element with what it says of itself and nothing in it."""
    from lxml import etree

    out = etree.Element(el.tag, nsmap=el.nsmap)
    for key, value in el.attrib.items():
        out.set(key, value)
    return out


class _FieldLink:
    """A link written as a field: what stands before its text and after it."""

    def __init__(self, before, after, href):
        self.before, self.after, self.href = before, after, href


class _NewLink:
    def __init__(self, href):
        self.href = href


class _Piece:
    """The smallest part of a paragraph: one character, or one element of a run or beside runs."""

    __slots__ = ("wraps", "run", "what", "rpr")

    def __init__(self, wraps, run, what, rpr=None):
        self.wraps, self.run, self.what, self.rpr = wraps, run, what, rpr


class _Item:
    """What the editor counts as one: a character, or a thing PM keeps (`at`). With `tok` None it is
    something the editor isn't told of, which only has to stay in its place."""

    __slots__ = ("tok", "pieces", "look", "href", "about")

    def __init__(self, tok, pieces, look=None, href=None, about=None):
        self.tok, self.pieces, self.look = tok, pieces, look or {}
        self.href, self.about = href, about


class _EditWord(V._Word):
    parse_xml = staticmethod(_parse)

    def __init__(self, path):
        self.units = {}  # number: ("p" | "table" | "rule" | "keep" | "row" | "cell", element(s))
        self.items = {}  # number of a paragraph: its items
        self.starts = {}  # number of a paragraph: what its runs start from
        self.count = 0
        self.atoms = 0
        self.open_fields = 0
        super().__init__(path)
        self.folder_name = self.folder

    def number(self, kind, els):
        self.count += 1
        self.units[self.count] = (kind, els)
        return self.count

    # -- opening

    def open(self):
        self.root = self._read(self.part)
        self.body = self.root.find(W + "body") if self.root is not None else None
        if self.body is None:
            raise ValueError("this Word document has no text part")
        blocks = self._blocks(self.body, 0)
        if self.cut:
            raise CantSave("This document is too long to edit in PM.")
        out = {"kind": "flow", "blocks": blocks, "pictures": self.pictures.sent}
        notes = [self._note_shown(kind, note_id) for kind, note_id in self.notes[:2_000]]
        V._put(out, "notes", notes)
        return out

    def _note_shown(self, kind, note_id):
        self._note_only = True
        try:
            return self._note(kind, note_id)
        finally:
            self._note_only = False

    _note_only = False

    def _blocks(self, parent, depth):
        if self._note_only:
            return super()._blocks(parent, depth)
        out = []
        for el in self.children(parent):
            if self.blocks_left <= 0 or self.chars_left <= 0 or depth > V.MAX_DEPTH:
                self.cut = True
                break
            before = self.open_fields
            for mark in el.iter(W + "fldChar"):
                kind = mark.get(W + "fldCharType")
                self.open_fields += {"begin": 1, "end": -1}.get(kind, 0)
            self.open_fields = max(self.open_fields, 0)
            nested = el.tag == W + "tbl" and depth > 0
            if before or self.open_fields or nested or self._locked(el):
                shown = self._only_shown(el, depth)
                if before and out and out[-1]["t"] == "keep":
                    self.units[out[-1]["k"]][1].append(el)
                    out[-1]["b"].extend(shown)
                else:
                    out.append({"t": "keep", "k": self.number("keep", [el]), "b": shown})
            elif el.tag == W + "tbl":
                table = self._table(el, depth)
                if table:
                    out.append(table)
            else:
                out.append(self._editable(el))
        return out

    def children(self, parent):
        """The paragraphs and tables of a body or a cell, those inside content controls included."""
        for el in parent:
            if el.tag in (W + "p", W + "tbl"):
                yield el
            elif el.tag == W + "sdt":
                inner = el.find(W + "sdtContent")
                if inner is not None:
                    yield from self.children(inner)
            elif el.tag in (W + "customXml", W + "ins", W + "moveTo"):
                yield from self.children(el)

    @staticmethod
    def _locked(el):
        for above in el.iterancestors(W + "sdt"):
            lock = V._val(above.find(W + "sdtPr"), "lock")
            if lock in ("contentLocked", "sdtContentLocked"):
                return True
        return False

    def _only_shown(self, el, depth):
        """What the reader shows for it, without numbers."""
        self._note_only = True
        try:
            if el.tag == W + "tbl":
                table = self._table(el, depth)
                return [table] if table else []
            return self._paragraph(el, depth)
        finally:
            self._note_only = False

    def _table(self, el, depth):
        if self._note_only:
            return super()._table(el, depth)
        k = self.number("table", el)
        table = super()._table(el, depth)
        if table is None:
            return None
        table["k"] = k
        plain = all(child.tag == W + "tr" for child in el if child.find(f"{W}tc") is not None)
        for tag in ("vMerge", "hMerge", "gridSpan", "gridBefore", "gridAfter"):
            plain = plain and next(el.iter(W + tag), None) is None
        plain = plain and len({len(row["c"]) for row in table["rows"]}) == 1
        plain = plain and len(table["rows"][0]["c"]) == len(el.findall(f"{W}tblGrid/{W}gridCol"))
        V._put(table, "fixed", not plain)
        return table

    def _seen(self, el, shown):
        if not self._note_only:
            shown["k"] = self.number("row" if el.tag == W + "tr" else "cell", el)

    def _editable(self, el):
        block, runs, facts = self._about(el)
        inherent = {}
        if str(block.get("s") or "").startswith(("h", "title", "subtitle")):
            inherent = {key: runs.get(key) for key in _LOUD if runs.get(key)}
        items = self._items(el, runs)
        self.chars_left -= len(items)
        own = V._paragraph_facts(el.find(W + "pPr"))
        num = own.get("num") or facts.get("num")
        if block.get("li"):
            how = self.lists.lists.get(num[0], (None, {}))[1].get(str(block["li"]["l"]), {})
            block["li"] = {**block["li"], "o": how.get("how") not in ("bullet", "none", None)}
        if facts.get("rule") and not any(item.tok for item in items):
            k = self.number("rule", el)
            self.items[k], self.starts[k] = items, runs
            return {"t": "rule", "k": k}
        block["k"] = k = self.number("p", el)
        self.items[k], self.starts[k] = items, runs
        look = {key: runs[key] for key in ("f", "ff", *inherent) if runs.get(key)}
        V._put(block, "look", look or None)
        block["r"] = pm_edit.shown(items, runs, inherent)
        return block

    # -- a paragraph taken apart

    def _pieces(self, parent, wraps):
        for el in parent:
            tag = el.tag
            if not isinstance(tag, str) or tag in _DROPPED or tag == W + "pPr":
                continue
            if tag == W + "r":
                for child in el:
                    if child.tag == W + "rPr" or child.tag in _DROPPED:
                        continue
                    if child.tag == W + "t":
                        text = child.text or ""
                        if child.get(XML_SPACE) != "preserve":
                            text = text.strip(" \t\r\n")
                        for char in V._clean(text.replace("\n", " ").replace("\r", " ")):
                            yield _Piece(wraps, el, " " if char == "\t" else char)
                    else:
                        yield _Piece(wraps, el, child)
            elif tag in V._RUN_WRAPPERS or tag == W + "hyperlink":
                yield from self._pieces(el, (*wraps, el))
            elif tag == W + "fldSimple" and V._field_link(el.get(W + "instr")):
                yield from self._pieces(el, (*wraps, el))
            elif tag == W + "sdt" and self._free(el):
                yield from self._pieces(el.find(W + "sdtContent"), (*wraps, el))
            else:
                yield _Piece(wraps, None, el)

    @staticmethod
    def _free(sdt):
        """Whether what is in a content control is ordinary text, not a choice or a date."""
        about = sdt.find(W + "sdtPr")
        if sdt.find(W + "sdtContent") is None:
            return False
        if about is None:
            return True
        if V._val(about, "lock") in ("contentLocked", "sdtContentLocked"):
            return False
        held = (
            "comboBox date docPartList docPartObj dropDownList picture dataBinding showingPlcHdr"
        ).split()
        return all(about.find(W + tag) is None for tag in held) and not any(
            str(child.tag).endswith(("}checkbox", "}dataBinding")) for child in about
        )

    def _href(self, wraps):
        for wrap in reversed(wraps):
            if isinstance(wrap, (_FieldLink, _NewLink)):
                return wrap.href
            if wrap.tag == W + "hyperlink":
                target = V._address(self.rels.get(wrap.get(R + "id"), ("", ""))[0])
                if target:
                    return target
            elif wrap.tag == W + "fldSimple":
                return V._field_link(wrap.get(W + "instr"))
        return None

    def _items(self, el, start):
        out, looks = [], {}

        def look_of(run):
            if run is None:
                return {}
            if id(run) not in looks:
                looks[id(run)] = self._run_look(run.find(W + "rPr"), start)
            return looks[id(run)]

        pieces = list(self._pieces(el, ()))
        at = 0
        while at < len(pieces):
            piece = pieces[at]
            if self._field_mark(piece) == "begin":
                end = self._field_end(pieces, at)
                if end is None:
                    raise CantSave("This document has a part PM can't read well enough to edit.")
                self._field(pieces[at : end + 1], out, look_of)
                at = end + 1
                continue
            self._item(piece, out, look_of(piece.run))
            at += 1
        return out

    @staticmethod
    def _field_mark(piece):
        if isinstance(piece.what, str) or piece.what.tag != W + "fldChar":
            return None
        return piece.what.get(W + "fldCharType")

    def _field_end(self, pieces, at):
        depth = 0
        for n in range(at, len(pieces)):
            mark = self._field_mark(pieces[n])
            depth += {"begin": 1, "end": -1}.get(mark, 0)
            if depth == 0:
                return n
        return None

    def _field(self, pieces, out, look_of):
        """A field is one thing to the editor: Word works its text out. A link written as a field is
        ordinary text with a link."""
        marks = [self._field_mark(piece) for piece in pieces]
        split = marks.index("separate") if "separate" in marks else len(pieces) - 1
        code = "".join(
            p.what.text or ""
            for p in pieces[:split]
            if not isinstance(p.what, str) and p.what.tag == W + "instrText"
        )
        href = V._field_link(code)
        wraps = pieces[0].wraps
        if (
            href
            and marks.count("begin") == 1
            and all(p.wraps[: len(wraps)] == wraps for p in pieces)
        ):
            link = _FieldLink(pieces[: split + 1], pieces[-1:], href)
            for piece in pieces[split + 1 : -1]:
                inner = (*wraps, link, *piece.wraps[len(wraps) :])
                self._item(_Piece(inner, piece.run, piece.what), out, look_of(piece.run))
            return
        shown, look = "", {}
        for piece in pieces[split + 1 :]:
            if isinstance(piece.what, str):
                shown += piece.what
                look = look or look_of(piece.run)
            elif piece.what.tag == W + "tab":
                shown += " "
        self._atom(pieces, out, look, {"what": "field", "x": shown[:300]})

    def _atom(self, pieces, out, look, about, href=None):
        self.atoms += 1
        look = {k: v for k, v in look.items() if k != "gone"}
        out.append(_Item(("at", self.atoms), pieces, look, href, about))

    def _item(self, piece, out, look):
        href = self._href(piece.wraps)
        what = piece.what
        if look.get("gone"):
            out.append(_Item(None, [piece]))
        elif isinstance(what, str):
            out.append(_Item(what, [piece], look, href))
        elif what.tag in (W + "tab", W + "noBreakHyphen", W + "cr"):
            text = {W + "tab": "\t", W + "cr": "\n"}.get(what.tag, "\u2011")
            out.append(_Item(text, [piece], look, href))
        elif what.tag == W + "br":
            kind = what.get(W + "type")
            if kind == "page":
                self._atom([piece], out, {}, {"what": "page"})
            elif kind == "column":
                out.append(_Item(None, [piece]))
            else:
                out.append(_Item("\n", [piece], look, href))
        elif what.tag == W + "sym":
            self._atom([piece], out, look, {"what": "symbol", "x": "•"}, href)
        elif what.tag in (W + "footnoteReference", W + "endnoteReference"):
            kind = "footnote" if what.tag == W + "footnoteReference" else "endnote"
            self.notes.append((kind, what.get(W + "id")))
            n = len(self.notes)
            self._atom([piece], out, {}, {"what": "note", "x": str(n), "n": n})
        elif what.tag in (W + "drawing", W + "pict", W + "object", MC + "AlternateContent"):
            self._atom([piece], out, {}, self._drawn(what), href)
        elif what.tag in (V.M + "oMath", V.M + "oMathPara"):
            text = V._clean("".join(t.text or "" for t in what.iter(V.M + "t")))
            self._atom([piece], out, {}, {"what": "formula", "x": text[:300]})
        elif what.tag in (W + "sdt", W + "fldSimple", W + "ruby"):
            text = V._clean("".join(t.text or "" for t in what.iter(W + "t")))
            self._atom([piece], out, {}, {"what": "field", "x": text[:300]})
        else:
            out.append(_Item(None, [piece]))

    def _drawn(self, el):
        """A picture as the reader shows it, or what a text box or a drawing says."""
        found = []
        text = " ".join(
            "".join(t.text or "" for t in p.iter(W + "t"))
            for box in list(el.iter(W + "txbxContent"))[:1]
            for p in box.iter(W + "p")
        )
        if not text:
            self._drawing(el, found, [], V.MAX_DEPTH)
        if not found:
            return {"what": "box", "x": V._clean(text)[:300]}
        return {"what": "picture", **found[0]}


# --- writing --------------------------------------------------------------------------------------


class _Writer:
    def __init__(self, word):
        self.word = word
        self.parts = {}  # parts of the file that change: name -> its root element
        self.links = {}
        self.new_numbers = {}
        self.rprs = {}
        self.plain = _make("r")  # what new text is like where there is nothing beside it

    # -- blocks

    def fill(self, parent, was, now):
        """The body or a cell: `was` as it was opened, `now` as it shall be."""
        old = [b for b in was if b["t"] == "p"]
        new = [b for b in now if b["t"] == "p"]
        matched = pm_edit.match(old, new)
        homes = pm_edit.sources(matched, old, new)
        self.old, self.new, self.matched, self.homes = old, new, matched, homes
        waiting = self._waiting(old, matched, homes)
        # As they were: one is changed before the other half of it is made.
        self.settings = [copy.deepcopy(self.word.units[b["k"]][1].find(W + "pPr")) for b in old]
        before = {b["k"]: b for b in was if b.get("k") is not None}
        order = {el: n for n, el in enumerate(self.word.children(parent))}
        started = list(order)

        out, used, at = [], set(), -1
        previous = None
        for block in now:
            kind = block["t"]
            if kind == "p":
                at += 1
                home = homes[at]
                if home is not None and old[home] == {**block, "k": old[home]["k"]}:
                    el = self.word.units[old[home]["k"]][1]
                else:
                    el = self._paragraph(at, waiting, previous)
                els = [el]
                previous = (at, el)
            elif kind == "table":
                els = [self._table(before.get(block.get("k")), block, used)]
            elif kind == "rule" and block.get("k") not in used and block.get("k") in before:
                els = [self.word.units[block["k"]][1]]
                used.add(block["k"])
            elif kind == "rule":
                els = [self._rule()]
            elif kind == "keep":
                if block.get("k") in used or block.get("k") not in before:
                    raise CantSave("Something in this document can't be copied to another place.")
                used.add(block["k"])
                els = list(self.word.units[block["k"]][1])
            else:
                raise CantSave("There is something in this document PM can't save.")
            out.extend(els)
        self._sections(started, out)
        self._put_in(parent, started, order, out)

    def _waiting(self, old, matched, homes):
        """What the editor isn't told of (`_Item` without `tok`), and the place in the new text it
        stands at: before the next character that stayed, or after the last one."""
        places = {}
        for n, line in enumerate(matched):
            for t, source in enumerate(line):
                if source:
                    places[source] = (n, t)
        out = {"before": {}, "after": {}, "start": {}, "loose": {}}
        for p, block in enumerate(old):
            hidden, seen, pending = [], 0, []
            for item in self.word.items[block["k"]]:
                if item.tok is None:
                    pending.append(item)
                else:
                    if pending:
                        hidden.append((seen, pending))
                        pending = []
                    seen += 1
            if pending:
                hidden.append((seen, pending))
            for at, items in hidden:
                after = next(
                    (places[(p, t)] for t in range(at - 1, -1, -1) if (p, t) in places), None
                )
                follows = next((places[(p, t)] for t in range(at, seen) if (p, t) in places), None)
                if follows and (at == 0 or not after or (p, at) in places):
                    out["before"].setdefault(follows, []).extend(items)
                elif after:
                    out["after"].setdefault(after, []).extend(items)
                elif p in homes:
                    out["start"].setdefault(homes.index(p), []).extend(items)
                else:
                    out["loose"].setdefault(p, []).extend(items)
        return out

    def _put_in(self, parent, started, order, out):
        """The new order of paragraphs and tables, as few as possible taken out of place."""
        kept = set(out)
        last, highest = None, -1
        first = started[0] if started else None
        holes = []
        for el in started:
            if el not in kept:
                holes.append(el)
        for el in out:
            place = order.get(el)
            if place is not None and place > highest:
                highest = place
            else:
                if place is not None:
                    el.getparent().remove(el)
                if last is not None:
                    last.addnext(el)
                elif first is not None and first is not el:
                    first.addprevious(el)
                else:
                    parent.insert(1 if len(parent) and parent[0].tag == W + "tcPr" else 0, el)
            last = el
        self._remove(holes)
        if parent.tag == W + "tc" and (not len(parent) or parent[-1].tag != W + "p"):
            parent.append(_make("p"))
        if parent.tag == W + "body" and next(self.word.children(parent), None) is None:
            parent.insert(0, _make("p"))

    def _remove(self, holes):
        """Takes paragraphs and tables out. A bookmark or a comment that reaches into what
        stays keeps the end that was in them."""
        ends = {}
        for hole in holes:
            for el in hole.iter(*_RANGES):
                name, side = _RANGES[el.tag]
                ends.setdefault((name, el.get(W + "id")), set()).add(side)
        for hole in holes:
            for el in list(hole.iter(*_RANGES)):
                name, _ = _RANGES[el.tag]
                if ends[(name, el.get(W + "id"))] != {0, 1}:
                    hole.addprevious(copy.deepcopy(el))
            above = hole.getparent()
            above.remove(hole)
            # A content control with nothing in it is a damaged one.
            while above.tag == W + "sdtContent" and next(self.word.children(above), None) is None:
                sdt = above.getparent()
                above = sdt.getparent()
                above.remove(sdt)

    def _sections(self, started, out):
        """The end of a section (its page size, columns and headers) hangs on its last paragraph,
        which PM can't show, so it goes on to the paragraph before when that one is deleted."""
        kept = set(out)
        home = None
        for el in started:
            if el in kept:
                home = el
                continue
            section = el.find(f"{W}pPr/{W}sectPr") if el.tag == W + "p" else None
            if section is None:
                continue
            if home is None or home.tag != W + "p" or home.find(f"{W}pPr/{W}sectPr") is not None:
                carrier = _make("p")
                out.insert(out.index(home) + 1 if home is not None else 0, carrier)
                home = carrier
            _place(self._ppr(home), section, _PPR)

    # -- a paragraph

    @staticmethod
    def _ppr(el):
        ppr = el.find(W + "pPr")
        if ppr is None:
            ppr = _make("pPr")
            el.insert(0, ppr)
        return ppr

    def _paragraph(self, at, waiting, previous):
        block, line, home = self.new[at], self.matched[at], self.homes[at]
        word = self.word
        said = {}  # what the paragraph it starts from says of itself
        if home is not None:
            el = word.units[self.old[home]["k"]][1]
            said = self.old[home]
            start = home
        else:
            start = next((source[0] for source in line if source), None)
            if start is None:
                start = next((n for n, b in enumerate(self.old) if b["k"] == block.get("k")), None)
            el = _make("p")
            model = ppr = None
            if start is not None:
                said, model = self.old[start], word.units[self.old[start]["k"]][1]
                ppr = self.settings[start]
            elif previous is not None:
                before = self.new[previous[0]]
                if (
                    (before.get("s") or "") == (block.get("s") or "")
                    or block.get("s") is None
                    and (before.get("li") and block.get("li"))
                ):
                    said, ppr = before, previous[1].find(W + "pPr")
            if ppr is not None:
                ppr = copy.deepcopy(ppr)
                section = ppr.find(W + "sectPr")
                _drop(ppr, "sectPr", "pageBreakBefore", "pPrChange")
                el.append(ppr)
                own = model.find(f"{W}pPr/{W}sectPr") if model is not None else None
                # The second half of a split paragraph is now the last one of its section.
                if section is not None and own is not None:
                    model.find(W + "pPr").remove(own)
                    _place(ppr, own, _PPR)
        self._about(el, said, block, previous)
        base = self._start_of(el)
        toks, marks = pm_edit.tokens(block)
        was_marks = {}

        def before_of(source):
            if source[0] not in was_marks:
                was_marks[source[0]] = pm_edit.tokens(self.old[source[0]])[1]
            return was_marks[source[0]][source[1]]

        visible = {}

        def item_of(source):
            if source[0] not in visible:
                items = word.items[self.old[source[0]]["k"]]
                visible[source[0]] = [item for item in items if item.tok is not None]
            return visible[source[0]][source[1]]

        items = []
        for hidden in waiting["start"].get(at, ()):
            items.append((hidden.pieces, None))
        letters = [t for t, source in enumerate(line) if source and isinstance(toks[t], str)]
        for t, tok in enumerate(toks):
            for hidden in waiting["before"].get((at, t), ()):
                items.append((hidden.pieces, None))
            source = line[t]
            if source is not None:
                item, had = item_of(source), before_of(source)
                pieces = [self._marked(p, had, marks[t], base) for p in item.pieces]
            elif not isinstance(tok, str):
                raise CantSave("Something in this document can't be copied to another place.")
            else:
                pieces = [
                    self._typed(tok, t, marks[t], line, letters, item_of, before_of, base, at)
                ]
            items.append((pieces, tok))
            for hidden in waiting["after"].get((at, t), ()):
                items.append((hidden.pieces, None))
        self._write(el, [piece for pieces, _ in items for piece in pieces])
        return el

    def _start_of(self, el):
        """What the runs of this paragraph start from, now that its style may be another."""
        ppr = el.find(W + "pPr")
        style = V._val(ppr, "pStyle") or getattr(self.word, "default_style", None)
        facts = dict(self.word.doc_run)
        for one in self.word._chain(style):
            facts.update(one["run"])
        return facts

    def _typed(self, tok, t, wanted, line, letters, item_of, before_of, base, at):
        """New text: like the text beside it, the side that looks more like what was asked for."""
        left = next((n for n in reversed(letters) if n < t), None)
        right = next((n for n in letters if n > t), None)
        sides = [line[n] for n in (left, right) if n is not None]
        if not sides and at > 0:
            sides = [s for s in reversed(self.matched[at - 1]) if s][:1]
            if sides and (self.new[at - 1].get("s") or "") != (self.new[at].get("s") or ""):
                sides = []
        sides = [s for s in sides if isinstance(item_of(s).tok, str)]
        what = self._char(tok)
        if not sides:
            return self._marked(_Piece((), self.plain, what), {}, wanted, base)
        side = min(sides, key=lambda s: len(pm_edit.changed_marks(before_of(s), wanted)))
        near = item_of(side).pieces[0]
        return self._marked(_Piece(near.wraps, near.run, what), before_of(side), wanted, base)

    @staticmethod
    def _char(tok):
        if tok in ("\t", "\n", "\u2011"):
            return _make({"\t": "tab", "\n": "br"}.get(tok, "noBreakHyphen"))
        return tok

    def _marked(self, piece, had, wanted, base):
        switched = pm_edit.changed_marks(had, wanted)
        if not switched:
            return piece
        wraps = piece.wraps
        relink = "href" in switched
        if relink:
            wraps = tuple(
                w
                for w in wraps
                if not isinstance(w, (_FieldLink, _NewLink)) and w.tag not in _LINKS
            )
            if wanted.get("href"):
                href = V._address(wanted["href"])
                if not href:
                    raise CantSave("A link has to start with https://, http:// or mailto:.")
                # Outermost: a link may hold an accepted change, but not stand in one.
                wraps = (self.links.setdefault(href, _NewLink(href)), *wraps)
        if piece.run is None:
            return _Piece(wraps, None, piece.what)
        key = (piece.run, tuple(sorted((k, str(v)) for k, v in switched.items())), id(base))
        if key not in self.rprs:
            own = piece.run.find(W + "rPr")
            rpr = copy.deepcopy(own) if own is not None else _make("rPr")
            self._switch(rpr, switched, base)
            self.rprs[key] = (rpr, base)  # `base` is held on to, so its id stays its own
        return _Piece(wraps, piece.run, piece.what, self.rprs[key][0])

    def _switch(self, rpr, switched, base):
        """Turns marks on and off in a run's settings, and says so by name only where its style says
        the opposite."""
        if "href" in switched:
            style = V._val(rpr, "rStyle")
            named = self._style("hyperlink", "character")
            if switched["href"] and style is None:
                _place(rpr, _make("rStyle", val=named or self._link_style()), _RPR)
            elif not switched["href"] and style is not None and style == named:
                _drop(rpr, "rStyle")

        def now(key):
            return self.word._run_look(rpr, base).get(key) or None

        for key, wanted in switched.items():
            if key in ("b", "i"):
                _drop(rpr, key, f"{key}Cs")
                if bool(now(key)) != bool(wanted):
                    for tag in (key, f"{key}Cs"):
                        _place(rpr, _make(tag) if wanted else _make(tag, val=0), _RPR)
            elif key == "s":
                _drop(rpr, "strike", "dstrike")
                if bool(now("s")) != bool(wanted):
                    _place(rpr, _make("strike") if wanted else _make("strike", val=0), _RPR)
            elif key == "u":
                _drop(rpr, "u")
                if bool(now("u")) != bool(wanted):
                    _place(rpr, _make("u", val="single" if wanted else "none"), _RPR)
            elif key == "v":
                _drop(rpr, "vertAlign")
                if now("v") != wanted:
                    name = {"sup": "superscript", "sub": "subscript"}.get(wanted, "baseline")
                    _place(rpr, _make("vertAlign", val=name), _RPR)
            elif key == "c":
                _drop(rpr, "color")
                if now("c") != wanted:
                    _place(rpr, _make("color", val=self._hex(wanted) or "auto"), _RPR)
            elif key == "h":
                _drop(rpr, "highlight", "shd")
                if now("h") == wanted:
                    continue
                if wanted in _COLOR_NAMES:
                    _place(rpr, _make("highlight", val=_COLOR_NAMES[wanted]), _RPR)
                else:
                    fill = self._hex(wanted) or "auto"
                    _place(rpr, _make("shd", val="clear", color="auto", fill=fill), _RPR)
            elif key == "code":
                _drop(rpr, "rFonts")
                if wanted:
                    font = "Consolas"
                    _place(rpr, _make("rFonts", ascii=font, hAnsi=font, cs=font), _RPR)

    @staticmethod
    def _hex(color):
        if color is None:
            return None
        found = V._hex(color)
        if not found:
            raise CantSave("There is a colour in this document PM can't save.")
        return found[1:].upper()

    def _write(self, el, pieces):
        """Puts a paragraph together again: neighbours of one run in one run, and what stands in one
        link or content control in one."""
        for child in list(el):
            if child.tag != W + "pPr":
                el.remove(child)
        self._level(el, pieces, 0, {})

    def _level(self, into, pieces, depth, made):
        at = 0
        while at < len(pieces):
            piece = pieces[at]
            if len(piece.wraps) > depth:
                wrap = piece.wraps[depth]
                end = at
                while (
                    end < len(pieces)
                    and len(pieces[end].wraps) > depth
                    and pieces[end].wraps[depth] is wrap
                ):
                    end += 1
                self._wrap(into, wrap, pieces[at:end], depth, made)
                at = end
                continue
            if piece.run is None:
                into.append(self._own(piece.what))
                at += 1
                continue
            run = _bare(piece.run)
            rpr = piece.rpr if piece.rpr is not None else piece.run.find(W + "rPr")
            if rpr is not None and len(rpr):
                run.append(copy.deepcopy(rpr))
            text = ""
            first = piece
            while at < len(pieces):
                piece = pieces[at]
                if (
                    len(piece.wraps) != depth
                    or piece.run is not first.run
                    or piece.rpr is not first.rpr
                ):
                    break
                if isinstance(piece.what, str):
                    text += piece.what
                else:
                    self._text(run, text)
                    text = ""
                    run.append(self._own(piece.what))
                at += 1
            self._text(run, text)
            into.append(run)

    @staticmethod
    def _own(el):
        """The element itself the first time, so that nothing about it changes."""
        el = copy.deepcopy(el) if el.getparent() is not None else el
        el.tail = None
        return el

    @staticmethod
    def _text(run, text):
        if text:
            el = _make("t")
            el.text = text
            if text != text.strip() or "  " in text:
                el.set(XML_SPACE, "preserve")
            run.append(el)

    def _wrap(self, into, wrap, pieces, depth, made):
        if isinstance(wrap, _FieldLink):
            here = pieces[0].wraps[:depth]
            before = [_Piece(here, p.run, p.what) for p in wrap.before]
            after = [_Piece(here, p.run, p.what) for p in wrap.after]
            self._level(into, before, depth, made)
            self._level(into, pieces, depth + 1, made)
            self._level(into, after, depth, made)
            return
        if isinstance(wrap, _NewLink):
            el = _make("hyperlink")
            el.set(R + "id", self._link(wrap.href))
            el.set(W + "history", "1")
            into.append(el)
            self._level(el, pieces, depth + 1, made)
            return
        el = _bare(wrap)
        inner = el
        if wrap.tag == W + "sdt":
            for child in wrap:
                if child.tag == W + "sdtContent":
                    inner = _bare(child)
                    el.append(inner)
                else:
                    el.append(copy.deepcopy(child))
            if wrap in made and el.find(W + "sdtPr") is not None:
                _drop(el.find(W + "sdtPr"), "id")  # two controls can't have one number
        made[wrap] = True
        into.append(el)
        self._level(inner, pieces, depth + 1, made)

    # -- what is said of a whole paragraph

    def _about(self, el, said, block, previous):
        style = (block.get("s") or "") if block.get("s") != "p" else ""
        if (said.get("s") or "") != style:
            ppr = self._ppr(el)
            _drop(ppr, "pStyle", "outlineLvl")
            if style in _STYLE_NAMES:
                _place(ppr, _make("pStyle", val=self._named(style)), _PPR)
            elif style == "code":
                _place(ppr, _make("shd", val="clear", color="auto", fill="F2F2F2"), _PPR)
            elif style:
                raise CantSave("There is something in this document PM can't save.")
        if (said.get("a") or "left") != (block.get("a") or "left"):
            wanted = block.get("a") or "left"
            if wanted not in _JC:
                raise CantSave("There is something in this document PM can't save.")
            ppr = self._ppr(el)
            _drop(ppr, "jc")
            if (self._facts(el).get("a") or "left") != wanted:
                _place(ppr, _make("jc", val=_JC[wanted]), _PPR)
        had, wanted = said.get("li"), block.get("li")
        if had and not wanted:
            ppr = self._ppr(el)
            _drop(ppr, "numPr", "ind")
            if self._facts(el).get("num"):
                off = _make("numPr")
                off.append(_make("ilvl", val=0))
                off.append(_make("numId", val=0))
                _place(ppr, off, _PPR)
        elif wanted and (
            not had or bool(had.get("o")) != bool(wanted.get("o")) or had["l"] != wanted["l"]
        ):
            self._listed(el, had, wanted, previous)

    def _facts(self, el):
        ppr = el.find(W + "pPr")
        facts = dict(self.word.doc_para)
        style = V._val(ppr, "pStyle") or getattr(self.word, "default_style", None)
        for one in self.word._chain(style):
            facts.update(one["para"])
        facts.update(V._paragraph_facts(ppr))
        return facts

    def _listed(self, el, had, wanted, previous):
        numbered, level = bool(wanted.get("o")), min(max(int(wanted.get("l") or 0), 0), 8)
        number = None
        if had and bool(had.get("o")) == numbered:
            number = (self._facts(el).get("num") or (None,))[0]
        if number is None and previous is not None:
            above = self.new[previous[0]].get("li")
            if above and bool(above.get("o")) == numbered:
                number = (self._facts(previous[1]).get("num") or (None,))[0]
        if number is None:
            number = self._new_list(numbered)
        ppr = self._ppr(el)
        if had:
            _drop(ppr, "ind")
        listed = _make("numPr")
        listed.append(_make("ilvl", val=level))
        listed.append(_make("numId", val=number))
        _place(ppr, listed, _PPR)

    def _rule(self):
        el = _make("p")
        border = _make("pBdr")
        border.append(_make("bottom", val="single", sz=6, space=1, color="auto"))
        self._ppr(el).append(border)
        return el

    # -- tables

    def _table(self, was, block, used):
        if was is None or block.get("k") in used:
            return self._new_table(block)
        used.add(block["k"])
        el = self.word.units[block["k"]][1]
        if was == block:
            return el
        layout = pm_edit.layout(was, block)
        if layout is not None:
            self._shape(el, was, block, layout)
        for row in block["rows"]:
            for cell in row["c"]:
                home = next(
                    (c for r in was["rows"] for c in r["c"] if c.get("k") == cell.get("k")), None
                )
                if cell.get("k") is None:
                    self._fill_new(cell["el"], cell["b"])
                elif home["b"] != cell["b"]:
                    _Writer.of(self).fill(self.word.units[cell["k"]][1], home["b"], cell["b"])
        return el

    @staticmethod
    def of(writer):
        """A writer for one cell: its own paragraphs, the same file."""
        inner = copy.copy(writer)
        return inner

    def _fill_new(self, tc, blocks):
        inner = _Writer.of(self)
        inner.old, inner.new = [], [b for b in blocks if b["t"] == "p"]
        inner.matched = [[None] * len(pm_edit.tokens(b)[0]) for b in inner.new]
        inner.homes = [None] * len(inner.new)
        waiting = {"before": {}, "after": {}, "start": {}}
        first = tc.find(W + "p")
        ppr = first.find(W + "pPr") if first is not None else None
        for p in tc.findall(W + "p"):
            tc.remove(p)
        previous = None
        for at in range(len(inner.new)):
            el = inner._paragraph(at, waiting, previous)
            if ppr is not None and el.find(W + "pPr") is None:
                el.insert(0, copy.deepcopy(ppr))
            tc.append(el)
            previous = (at, el)
        if previous is None:
            tc.append(_make("p"))

    @staticmethod
    def _blank_cell(tc):
        """A new cell like the one beside it: its width, colour and lines, and an
        empty paragraph."""
        out = _make("tc")
        if tc.find(W + "tcPr") is not None:
            out.append(copy.deepcopy(tc.find(W + "tcPr")))
        p = _make("p")
        old = tc.find(f"{W}p/{W}pPr")
        if old is not None:
            p.append(copy.deepcopy(old))
            _drop(p[0], "sectPr", "pPrChange")
        out.append(p)
        return out

    def _shape(self, table, was, block, layout):
        """Rows and columns put in and taken out, for a table without joined cells."""
        units = self.word.units
        near, last = [], 0
        for column in layout:
            last = column if column is not None else last
            near.append(last)

        grid = table.find(W + "tblGrid")
        old_columns = list(grid)
        for child in old_columns:
            grid.remove(child)
        for column in near:
            grid.append(copy.deepcopy(old_columns[column]))

        trs = {row["k"]: units[row["k"]][1] for row in was["rows"]}
        model = next(iter(trs.values()))
        # A new row looks like an ordinary one, not like the heading, where there is one.
        body = [units[row["k"]][1] for row in was["rows"] if not row.get("h")]
        anchor = next(iter(trs.values())).getprevious()
        for tr in trs.values():
            table.remove(tr)
        out = []
        for row in block["rows"]:
            if row.get("k") is None:
                if model not in body and body:
                    model = body[0]
                tr = _bare(model)
                about = model.find(W + "trPr")
                if about is not None:
                    tr.append(copy.deepcopy(about))
                    _drop(tr[0], "ins", "del", "tblHeader")
                cells = model.findall(W + "tc")
                for n, cell in enumerate(row["c"]):
                    cell.pop("k", None)
                    cell["el"] = self._blank_cell(cells[min(near[n], len(cells) - 1)])
                    tr.append(cell["el"])
            else:
                model = tr = trs[row["k"]]
                cells = tr.findall(W + "tc")
                fresh = []
                for n, cell in enumerate(row["c"]):
                    if layout[n] is None:
                        cell["el"] = self._blank_cell(cells[near[n]])
                        fresh.append(cell["el"])
                    else:
                        fresh.append(cells[layout[n]])
                for tc in cells:
                    tr.remove(tc)
                for tc in fresh:
                    tr.append(tc)
            out.append(tr)
        for tr in out:
            if anchor is None:
                table.insert(0, tr)
            else:
                anchor.addnext(tr)
            anchor = tr

    def _new_table(self, block):
        width = max((len(row["c"]) for row in block["rows"]), default=0)
        if not width:
            raise CantSave("There is a table in this document PM can't save.")
        el = _make("tbl")
        about = _make("tblPr")
        about.append(_make("tblW", w=5000, type="pct"))
        lines = _make("tblBorders")
        for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
            lines.append(_make(side, val="single", sz=4, space=0, color="auto"))
        about.append(lines)
        el.append(about)
        grid = _make("tblGrid")
        for _ in range(width):
            grid.append(_make("gridCol", w=9000 // width))
        el.append(grid)
        for row in block["rows"]:
            tr = _make("tr")
            if row.get("h"):
                tr.append(_make("trPr"))
                tr[0].append(_make("tblHeader"))
            for n in range(width):
                tc = _make("tc")
                tc.append(_make("tcPr"))
                tc[0].append(_make("tcW", w=5000 // width, type="pct"))
                self._fill_new(tc, row["c"][n]["b"] if n < len(row["c"]) else [])
                tr.append(tc)
            el.append(tr)
        return el

    # -- the other parts of the file

    def _part(self, name):
        if name not in self.parts:
            root = self.word._read(name)
            if root is None:
                return None
            self.parts[name] = root
        return self.parts[name]

    def _add_part(self, name, root_tag, kind):
        """A part the file didn't have, with its place in the lists of what a file has."""
        from lxml import etree

        full = f"{self.word.folder}/{name}"
        root = etree.Element(W + root_tag, nsmap={"w": W[1:-1]})
        self.parts[full] = root
        types = self._part("[Content_Types].xml")
        if types is None:
            raise CantSave("PM can't change this Word file.")
        about = etree.SubElement(types, TYPES + "Override")
        about.set("PartName", f"/{full}")
        about.set("ContentType", f"{PART_KIND}{kind}+xml")
        self._relate(kind, name, False)
        return root

    def _relate(self, kind, target, outside):
        from lxml import etree

        folder, name = posixpath.split(self.word.part)
        path = posixpath.join(folder, "_rels", f"{name}.rels")
        root = self._part(path)
        if root is None:
            root = self.parts[path] = etree.Element(PKG + "Relationships", nsmap={None: PKG[1:-1]})
        used = {rel.get("Id") for rel in root}
        number = next(n for n in range(1, len(used) + 2) if f"rIdPm{n}" not in used)
        rel = etree.SubElement(root, PKG + "Relationship")
        rel.set("Id", f"rIdPm{number}")
        rel.set("Type", REL_KIND + kind)
        rel.set("Target", target)
        if outside:
            rel.set("TargetMode", "External")
        return rel.get("Id")

    def _link(self, href):
        key = ("link", href)
        if key not in self.new_numbers:
            self.new_numbers[key] = self._relate("hyperlink", href, True)
        return self.new_numbers[key]

    def _styles(self):
        name = f"{self.word.folder}/styles.xml"
        root = self._part(name)
        return root if root is not None else self._add_part("styles.xml", "styles", "styles")

    def _style(self, name, kind):
        root = self.word._read(f"{self.word.folder}/styles.xml")
        root = self.parts.get(f"{self.word.folder}/styles.xml", root)
        for style in root.findall(W + "style") if root is not None else ():
            if style.get(W + "type") == kind and (V._val(style, "name") or "").lower() == name:
                return style.get(W + "styleId")
        return None

    def _named(self, role):
        """The id of the document's own style for a role. Word leaves out those it never needed, so
        a missing one is written as Word has it."""
        name = _STYLE_NAMES[role]
        found = self._style(name, "paragraph")
        if found:
            return found
        style_id = name.title().replace(" ", "")
        style = _make("style", type="paragraph", styleId=style_id)
        style.append(_make("name", val=name if role.startswith("h") else name.title()))
        base = getattr(self.word, "default_style", None)
        if base:
            style.append(_make("basedOn", val=base))
            style.append(_make("next", val=base))
        style.append(_make("qFormat"))
        ppr, rpr = _make("pPr"), _make("rPr")
        if role.startswith("h"):
            level = int(role[1])
            ppr.append(_make("keepNext"))
            ppr.append(_make("spacing", before=240 if level == 1 else 160, after=80))
            ppr.append(_make("outlineLvl", val=level - 1))
            rpr.append(_make("b"))
            rpr.append(_make("sz", val=(32, 28, 26, 24, 22, 22)[level - 1]))
        elif role == "title":
            rpr.append(_make("sz", val=52))
        elif role in ("quote", "caption"):
            rpr.append(_make("i"))
            if role == "quote":
                ppr.append(_make("ind", left=720, right=720))
        style.append(ppr)
        style.append(rpr)
        self._styles().append(style)
        self.word.styles[style_id] = {
            "name": name,
            "on": base,
            "run": V._run_facts(rpr),
            "para": V._paragraph_facts(ppr),
        }
        return style_id

    def _link_style(self):
        style = _make("style", type="character", styleId="Hyperlink")
        style.append(_make("name", val="Hyperlink"))
        rpr = _make("rPr")
        rpr.append(_make("color", val="0563C1"))
        rpr.append(_make("u", val="single"))
        style.append(rpr)
        self._styles().append(style)
        self.word.styles["Hyperlink"] = {
            "name": "hyperlink",
            "on": None,
            "run": V._run_facts(rpr),
            "para": {},
        }
        return "Hyperlink"

    def _new_list(self, numbered):
        name = f"{self.word.folder}/numbering.xml"
        root = self._part(name)
        if root is None:
            root = self._add_part("numbering.xml", "numbering", "numbering")

        def highest(tag, key):
            ids = [el.get(W + key) or "" for el in root.findall(W + tag)]
            return max([int(i) for i in ids if i.isdigit()], default=0)

        shape = _make("abstractNum", abstractNumId=highest("abstractNum", "abstractNumId") + 1)
        shape.append(_make("multiLevelType", val="hybridMultilevel"))
        for level in range(9):
            lvl = _make("lvl", ilvl=level)
            lvl.append(_make("start", val=1))
            kinds = ("decimal", "lowerLetter", "lowerRoman")
            lvl.append(_make("numFmt", val=kinds[level % 3] if numbered else "bullet"))
            text = f"%{level + 1}." if numbered else "•◦▪"[level % 3]
            lvl.append(_make("lvlText", val=text))
            lvl.append(_make("lvlJc", val="left"))
            ppr = _make("pPr")
            ppr.append(_make("ind", left=720 * (level + 1), hanging=360))
            lvl.append(ppr)
            shape.append(lvl)
        shapes = root.findall(W + "abstractNum")
        if shapes:
            shapes[-1].addnext(shape)
        else:
            nums = root.find(W + "num")
            root.append(shape) if nums is None else nums.addprevious(shape)
        num = _make("num", numId=highest("num", "numId") + 1)
        num.append(_make("abstractNumId", val=shape.get(W + "abstractNumId")))
        nums = root.findall(W + "num")
        nums[-1].addnext(num) if nums else shape.addnext(num)
        return num.get(W + "numId")

    # -- the file

    def bytes(self):
        from lxml import etree

        def xml(root):
            return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)

        new = {name: xml(root) for name, root in self.parts.items()}
        new[self.word.part] = xml(self.word.root)
        out = io.BytesIO()
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
            for info in self.word.zip.infolist():
                data = new.pop(info.filename, None)
                target.writestr(info, self.word.zip.read(info) if data is None else data)
            for name, data in new.items():
                target.writestr(name, data)
        return out.getvalue()


# --- the two calls --------------------------------------------------------------------------------


def _guard(word):
    """Files PM shows and won't change."""
    raw = word.zip.read(word.part) if word.part in word.names else b""
    if any(name in raw[:20_000] for name in V._STRICT):
        raise CantSave("This Word file is in a rare form (Strict) that PM can show but not change.")
    if any(name.startswith("_xmlsignatures/") for name in word.names):
        raise CantSave("This document is signed. Changing it would break the signature.")
    settings = word._read(f"{word.folder}/settings.xml")
    if settings is None:
        return False
    locked = settings.find(W + "documentProtection")
    if locked is not None and locked.get(W + "enforcement") in ("1", "true", "on"):
        raise CantSave("This document is protected against changes in Word.")
    return bool(V._on(settings, "trackRevisions"))


def _load(path):
    with open(path, "rb") as file:
        data = file.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise CantSave("This file is too large to edit in PM.")
    return data


def open_word(path):
    """The document for the editor, with the mark of the exact file it was read from."""
    data = _load(path)
    word = _EditWord(io.BytesIO(data))
    tracked = _guard(word)
    out = word.open()
    out["mark"] = hashlib.sha256(data).hexdigest()
    V._put(out, "tracked", tracked)
    return out


def _paragraphs(blocks):
    for block in blocks:
        if block["t"] == "p":
            yield block
        elif block["t"] == "table":
            for row in block["rows"]:
                for cell in row["c"]:
                    yield from _paragraphs(cell["b"])


def save_word(path, mark, was, now):
    """The file with the edit in it, and how many places look different from what was asked for."""
    data = _load(path)
    if hashlib.sha256(data).hexdigest() != mark:
        raise Changed()
    word = _EditWord(io.BytesIO(data))
    _guard(word)
    opened = word.open()
    if pm_edit.outline(opened["blocks"]) != pm_edit.outline(was):
        raise Changed()
    writer = _Writer(word)
    wanted = copy.deepcopy(now)
    writer.fill(word.body, was, copy.deepcopy(now))
    saved = writer.bytes()

    check = _EditWord(io.BytesIO(saved)).open()["blocks"]
    if pm_edit.outline(check) != pm_edit.outline(wanted):
        raise CantSave("PM couldn't write this edit into the file safely, so nothing was saved.")
    return saved, _differs(check, wanted)


def _differs(got, wanted):
    """Paragraphs that don't look as asked. A new one may have more than was asked for (a cell in a
    row whose style is bold is bold), and so may one with a style of its own. A link is blue and
    underlined."""
    count = 0
    # A cell looks different, and should, when the table has other rows or columns round it.
    outside = {id(block) for block in wanted}
    for one, other in zip(_paragraphs(got), _paragraphs(wanted)):
        known = other.get("k") is not None and not other.get("s") and id(other) in outside
        count += (
            (one.get("s") or "") != (other.get("s") or "")
            or (known and (one.get("a") or "left") != (other.get("a") or "left"))
        ) or any(
            not _looks({**(one.get("look") or {}), **a}, b, known)
            for a, b in zip(pm_edit.tokens(one)[1], pm_edit.tokens(other)[1])
        )
    return count


def _looks(got, wanted, known):
    changed = pm_edit.changed_marks(wanted, got)
    if wanted.get("href"):
        changed = {k: v for k, v in changed.items() if k not in ("u", "c") or wanted.get(k)}
    return not any(wanted.get(k) or known for k in changed)
