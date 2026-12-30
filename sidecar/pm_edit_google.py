# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""A Google Doc opened for editing, and an edit turned into the few changes Google has to make.

The document stays Google's: PM never uploads one. It reads what the Docs API says is in it, and a
save is a list of requests (`documents.batchUpdate`) that touch only what was edited, so comments,
suggestions, typefaces and everything PM doesn't know stay as they are. The app sends them; this
module has no network, and works on the JSON alone. `save_google` is sent with the version it was
read at, so Google refuses it when somebody changed the document in between.

Google counts a document in UTF-16 units, and every request moves what follows it. So the requests
go from the end of the document to its start: whatever is still to be changed stands where it stood.

What the API can't do is refused by name (`CantSave`), never left out in silence.
"""

import bisect
import hashlib
import json

import pm_edit
import pm_view as V
from pm_edit import CantSave, Changed

_STYLES = {
    "TITLE": "title",
    "SUBTITLE": "subtitle",
    **{f"HEADING_{n}": f"h{n}" for n in range(1, 7)},
}
_STYLE_NAMES = {value: key for key, value in _STYLES.items()}
_ALIGN = {"CENTER": "center", "END": "right", "JUSTIFIED": "justify"}
_ALIGN_NAMES = {"left": "START", **{value: key for key, value in _ALIGN.items()}}
_NUMBERS = {
    "DECIMAL": "decimal",
    "ZERO_DECIMAL": "decimalZero",
    "UPPER_ALPHA": "upperLetter",
    "ALPHA": "lowerLetter",
    "UPPER_ROMAN": "upperRoman",
    "ROMAN": "lowerRoman",
}
_LOUD = ("b", "i", "u", "s", "v", "c", "h")

# Everything a request can say of text and of a paragraph. New text gets all of it from its
# neighbour: a field that is named and not given goes back to what the paragraph's style says.
_TEXT_FIELDS = (
    "bold italic underline strikethrough smallCaps backgroundColor foregroundColor fontSize "
    "weightedFontFamily baselineOffset link"
).split()
_PARAGRAPH_FIELDS = (
    "namedStyleType alignment lineSpacing direction spacingMode spaceAbove spaceBelow "
    "borderBetween borderTop borderBottom borderLeft borderRight indentFirstLine "
    "indentStart indentEnd keepLinesTogether keepWithNext avoidWidowAndOrphan shading"
).split()

_MOVED = (
    "Something in this document can't be moved to another place from PM. Move it in Google Docs."
)
_CANT = "There is something in this document PM can't save to Google Docs."


def _units(text):
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


class _Tok:
    __slots__ = ("tok", "start", "size", "style", "look", "href", "about", "home")

    def __init__(self, tok, start, size, style=None, look=None, href=None, about=None):
        self.tok, self.start, self.size = tok, start, size
        self.style, self.look = style or {}, look or {}
        self.href, self.about, self.home = href, about, None


class _Para:
    def __init__(self, start, toks, end_mark, style, block, listed):
        self.start, self.toks, self.end_mark = start, toks, end_mark
        self.style, self.block, self.listed = style, block, listed


class _Doc:
    """What the Docs API answered, read into the editor's shapes, with the place of everything."""

    def __init__(self, doc):
        self.count = self.atoms = 0
        self.chars_left, self.blocks_left = V.MAX_CHARS, V.MAX_BLOCKS
        self.blocks = []
        self.tabs = []  # (tab id, its units), a unit: ("p" | "table" | "keep" | "break", ...)
        tabs = list(self._all_tabs(doc.get("tabs") or []))
        if not tabs:
            tabs = [(None, "", doc)]
        for tab_id, title, content in tabs:
            self._styles(content)
            if len(tabs) > 1:
                k = self.number()
                self.blocks.append({"t": "keep", "k": k, "what": "tab", "x": V._clean(title)[:200]})
            units, blocks = self.contents((content.get("body") or {}).get("content") or [], False)
            self.tabs.append((tab_id, units))
            self.blocks.extend(blocks)
        self.several = len(tabs) > 1

    def _all_tabs(self, tabs):
        for tab in tabs:
            about = tab.get("tabProperties") or {}
            if tab.get("documentTab"):
                yield about.get("tabId"), about.get("title") or "", tab["documentTab"]
            yield from self._all_tabs(tab.get("childTabs") or [])

    def number(self):
        self.count += 1
        return self.count

    def _styles(self, content):
        self.lists = content.get("lists") or {}
        self.objects = content.get("inlineObjects") or {}
        self.counts = {}
        self.named = {
            style.get("namedStyleType"): style
            for style in (content.get("namedStyles") or {}).get("styles") or []
        }

    def _named(self, kind, name):
        base = (self.named.get("NORMAL_TEXT") or {}).get(kind) or {}
        return {**base, **((self.named.get(name) or {}).get(kind) or {})}

    # -- reading

    def contents(self, content, inside):
        units, blocks = [], []
        for el in content:
            start, end = el.get("startIndex") or 0, el.get("endIndex") or 0
            if "paragraph" in el:
                para = self._paragraph(el["paragraph"], start)
                units.append(("p", para))
                blocks.append(para.block)
            elif "table" in el and not inside:
                block, cells = self._table(el["table"])
                units.append(("table", start, end, block, cells))
                blocks.append(block)
            elif "sectionBreak" in el:
                units.append(("break", start, end, None))
            else:
                text = "contents" if "tableOfContents" in el else "table"
                held = (el.get("tableOfContents") or {}).get("content") or []
                block = {"t": "keep", "k": self.number(), "what": text}
                block["b"] = [self._shown(p["paragraph"]) for p in held if "paragraph" in p]
                units.append(("keep", start, end, block))
                blocks.append(block)
        return units, blocks

    @staticmethod
    def _shown(paragraph):
        text = "".join(
            (part.get("textRun") or {}).get("content") or ""
            for part in paragraph.get("elements") or []
        )
        return {"t": "p", "r": [{"x": V._clean(text.replace("\n", ""))}]}

    def _paragraph(self, paragraph, start):
        self.blocks_left -= 1
        style = paragraph.get("paragraphStyle") or {}
        name = style.get("namedStyleType") or "NORMAL_TEXT"
        facts = _paragraph_facts({**self._named("paragraphStyle", name), **style})
        look = _text_facts(self._named("textStyle", name))
        block = {"t": "p", "k": self.number()}
        V._put(block, "s", _STYLES.get(name))
        for key, value in facts.items():
            V._put(block, key, value)
        listed = self._listed(paragraph.get("bullet"))
        V._put(block, "li", listed)
        toks, at, end_mark = [], start, None
        for part in paragraph.get("elements") or []:
            at = part.get("startIndex", at)
            size = (part.get("endIndex") or at) - at
            for tok in self._element(part, at, size, look):
                if tok.tok == "\r":
                    tok.tok = "\0"
                    end_mark = tok
                else:
                    toks.append(tok)
            at += size
        if end_mark is None:
            raise CantSave("PM can't read this document well enough to edit it.")
        self.chars_left -= len(toks)
        if self.chars_left < 0 or self.blocks_left < 0:
            raise CantSave("This document is too long to edit in PM.")
        inherent = {}
        if block.get("s"):
            inherent = {key: look.get(key) for key in _LOUD if look.get(key)}
        own = {key: look[key] for key in ("f", "ff", *inherent) if look.get(key)}
        V._put(block, "look", own or None)
        block["r"] = pm_edit.shown(toks, look, inherent)
        return _Para(
            start, toks, end_mark, style, block, (paragraph.get("bullet") or {}).get("listId")
        )

    def _element(self, part, at, size, base):
        """One element as tokens. The mark at the end of a paragraph comes out as a carriage return,
        which no text of Google's has."""
        kind = next((key for key in part if key not in ("startIndex", "endIndex")), "")
        held = part.get(kind) or {}
        style = held.get("textStyle") or {}
        look = {**base, **_text_facts(style)}
        href = V._address((style.get("link") or {}).get("url"))
        gone = bool(held.get("suggestedDeletionIds"))
        if kind == "textRun":
            for char in held.get("content") or "":
                units = _units(char)
                if char == "\n":
                    yield _Tok("\r", at, units, style, look)
                elif gone:
                    yield _Tok(None, at, units, style)
                elif char == "\ue907":
                    yield self._atom(at, units, {"what": "field"})
                elif V._clean(char) or char == "\x0b":
                    tok = "\n" if char == "\x0b" else char
                    yield _Tok(tok, at, units, style, look, href)
                else:
                    yield _Tok(None, at, units, style)
                at += units
            return
        if gone or size <= 0:
            if size > 0:
                yield _Tok(None, at, size)
            return
        about = {"what": "field"}
        if kind == "inlineObjectElement":
            about = self._picture(held.get("inlineObjectId"))
        elif kind == "footnoteReference":
            about = {"what": "note", "x": V._clean(held.get("footnoteNumber") or "")[:20]}
        elif kind == "horizontalRule":
            about = {"what": "rule"}
        elif kind == "pageBreak":
            about = {"what": "page"}
        elif kind == "equation":
            about = {"what": "formula", "x": "…"}
        else:
            for facts in held.values():
                if isinstance(facts, dict):
                    text = facts.get("name") or facts.get("title") or facts.get("displayText")
                    text = text or facts.get("email") or ""
                    if text:
                        about["x"] = V._clean(text)[:300]
                        break
        yield self._atom(at, size, about)

    def _atom(self, at, size, about):
        self.atoms += 1
        return _Tok(("at", self.atoms), at, size, about=about)

    def _picture(self, object_id):
        held = (self.objects.get(object_id) or {}).get("inlineObjectProperties") or {}
        held = held.get("embeddedObject") or {}
        out = {"what": "picture"}
        for key, name in (("w", "width"), ("h", "height")):
            V._put(out, key, _points((held.get("size") or {}).get(name)))
        V._put(out, "alt", V._clean(held.get("description") or held.get("title") or "")[:500])
        return out

    def _listed(self, bullet):
        if not bullet:
            return None
        level = min(int(bullet.get("nestingLevel") or 0), 8)
        held = (self.lists.get(bullet.get("listId")) or {}).get("listProperties") or {}
        levels = held.get("nestingLevels") or []
        shape = levels[level] if level < len(levels) else {}
        how = _NUMBERS.get(shape.get("glyphType"))
        counts = self.counts.setdefault(bullet.get("listId"), {})
        counts[level] = counts.get(level, int(shape.get("startNumber") or 1) - 1) + 1
        for deeper in [n for n in counts if n > level]:
            del counts[deeper]
        if how is None:
            marker = V._bullet(shape.get("glyphSymbol") or "", level)
            return {"m": marker if shape.get("glyphSymbol") else "☐", "l": level, "o": False}
        marker = shape.get("glyphFormat") or f"%{level}."
        for n in range(9):
            kind = _NUMBERS.get((levels[n] if n < len(levels) else {}).get("glyphType"), "decimal")
            marker = marker.replace(f"%{n}", V.number_as(counts.get(n, 1), kind))
        return {"m": V._clean(marker)[:24], "l": level, "o": True}

    def _table(self, table):
        k = self.number()
        rows, cells, plain = [], {}, True
        for tr in table.get("tableRows") or []:
            row = {"c": [], "k": self.number()}
            for tc in tr.get("tableCells") or []:
                style = tc.get("tableCellStyle") or {}
                number = self.number()
                units, blocks = self.contents(tc.get("content") or [], True)
                cells[number] = (tc.get("startIndex") or 0, tc.get("endIndex") or 0, units)
                cell = {"b": blocks, "k": number}
                for key, name in (("cs", "columnSpan"), ("rs", "rowSpan")):
                    if (style.get(name) or 1) > 1:
                        cell[key], plain = style[name], False
                V._put(cell, "bg", _color(style.get("backgroundColor")))
                row["c"].append(cell)
            V._put(row, "h", bool((tr.get("tableRowStyle") or {}).get("tableHeader")))
            rows.append(row)
        plain = plain and len({len(row["c"]) for row in rows}) == 1
        plain = plain and not table.get("suggestedInsertionIds")
        out = {"t": "table", "k": k, "rows": rows, "w": []}
        widths = (table.get("tableStyle") or {}).get("tableColumnProperties") or []
        widths = [_points(column.get("width")) for column in widths]
        if all(widths):
            out["w"] = widths
        V._put(out, "fixed", not plain)
        return out, cells


def _points(size):
    value = (size or {}).get("magnitude")
    return round(float(value), 1) if isinstance(value, (int, float)) else None


def _color(color):
    parts = ((color or {}).get("color") or {}).get("rgbColor")
    if parts is None:
        return None
    levels = [min(max(float(parts.get(n) or 0), 0), 1) for n in ("red", "green", "blue")]
    return "#" + "".join(f"{round(level * 255):02x}" for level in levels)


def _text_facts(style):
    facts = {}
    for name, key in (
        ("bold", "b"),
        ("italic", "i"),
        ("underline", "u"),
        ("strikethrough", "s"),
        ("smallCaps", "small"),
    ):
        if name in style:
            facts[key] = bool(style[name])
    if "foregroundColor" in style:
        facts["c"] = _color(style["foregroundColor"])
    if "backgroundColor" in style:
        facts["h"] = _color(style["backgroundColor"])
    if "fontSize" in style:
        facts["f"] = _points(style["fontSize"])
    if "weightedFontFamily" in style:
        facts["ff"] = V._family((style["weightedFontFamily"] or {}).get("fontFamily") or "")
    if "baselineOffset" in style:
        facts["v"] = {"SUPERSCRIPT": "sup", "SUBSCRIPT": "sub"}.get(style["baselineOffset"])
    return facts


def _paragraph_facts(style):
    start, first = _points(style.get("indentStart")), _points(style.get("indentFirstLine"))
    spacing = style.get("lineSpacing")
    return {
        "a": _ALIGN.get(style.get("alignment")),
        "in": start,
        "fi": round((first or 0) - (start or 0), 1) if first is not None else None,
        "sb": _points(style.get("spaceAbove")),
        "sa": _points(style.get("spaceBelow")),
        "lh": round(spacing / 100, 2) if isinstance(spacing, (int, float)) else None,
        "bg": _color((style.get("shading") or {}).get("backgroundColor")),
    }


# --- the requests --------------------------------------------------------------------------------


class _Plan:
    def __init__(self, tab):
        self.tab, self.requests = tab, []

    def _at(self, index):
        return {"index": index, **({"tabId": self.tab} if self.tab else {})}

    def _range(self, start, end):
        out = {"startIndex": start, "endIndex": end}
        return {**out, **({"tabId": self.tab} if self.tab else {})}

    def ask(self, kind, **what):
        self.requests.append({kind: what})

    # -- a body or a cell

    def container(self, units, was, now):
        """Asks for everything that makes `units` read as `now`, the last first. Returns how much
        longer it is afterwards."""
        old = [b for b in was if b["t"] == "p"]
        new = [b for b in now if b["t"] == "p"]
        matched = pm_edit.match(old, new)
        homes = pm_edit.sources(matched, old, new)
        paras = [unit[1] for unit in units if unit[0] == "p"]
        for one, other in zip(paras, old):
            one.block = other  # as the editor sent it back, marks and all

        pieces = self._pieces(units, now, homes, {id(p): n for n, p in enumerate(paras)})
        grown = 0
        for kind, *held in reversed(pieces):
            if kind == "delete":
                self.ask("deleteContentRange", range=self._range(*held))
                grown -= held[1] - held[0]
            elif kind == "table":
                unit, block = held
                grown += self._table(unit, block)
            else:
                grown += self._region(*held, _Matched(old, new, matched, homes, paras))
        return grown

    def _pieces(self, units, now, homes, place):
        """The document cut where text can't cross: tables, tables of contents and section breaks.
        Between two cuts stand paragraphs, as they were and as they shall be."""
        keys = {b.get("k") for b in now if b["t"] in ("table", "keep")}
        stays = [u for u in units if u[0] in ("table", "keep") and u[3]["k"] in keys]
        shall = [b for b in now if b["t"] == "keep" or b["t"] == "table" and b.get("k") is not None]
        if [u[3]["k"] for u in stays] != [b.get("k") for b in shall]:
            raise CantSave(_MOVED)
        chunks, count = [[]], 0  # what the new text has between the cuts that stay
        for block in now:
            if block in shall and any(block is b for b in shall):
                chunks.append([])
            elif block["t"] == "p":
                chunks[-1].append((count, block))
                count += 1
            elif block["t"] == "table":
                chunks[-1].append((None, block))
            else:
                raise CantSave("Google Docs doesn't let PM add a line. Add it in Google Docs.")

        out, regions, cuts = [], [[]], []
        turn = iter(zip(shall, chunks[1:]))

        def close(blocks):
            """Shares new paragraphs out over the regions between two cuts that stay."""
            region_of = {place[id(para)]: n for n, region in enumerate(regions) for para in region}
            shares, at = [[] for _ in regions], 0
            for number, block in blocks:
                home = homes[number] if number is not None else None
                at = max(at, region_of.get(home, at))
                shares[at].append((number, block))
            for n, (region, share) in enumerate(zip(regions, shares)):
                if region:
                    out.append(("region", region, share))
                elif share:
                    raise CantSave("Text can't be added at this place from PM.")
                if n < len(cuts) and cuts[n] is not None:
                    out.append(("delete", *cuts[n]))

        chunk = chunks[0]
        for unit in units:
            if unit[0] == "p":
                regions[-1].append(unit[1])
            elif unit[0] == "break" or unit not in stays:
                cuts.append(None if unit[0] == "break" else (unit[1], unit[2]))
                regions.append([])
            else:
                close(chunk)
                block, chunk = next(turn)
                regions, cuts = [[]], []
                if unit[0] == "table":
                    out.append(("table", unit, block))
        close(chunk)
        return out

    # -- paragraphs that follow each other

    def _region(self, region, share, about):
        """`region` is paragraphs as they stand, `share` the new ones with their numbers, and new
        tables among them."""
        tables, news = [], []
        for number, block in share:
            if number is None:
                tables.append((len(news) - 1, block))
            else:
                news.append((number, block))
        if not news:
            news = [(None, {"t": "p", "r": []})]  # the text between two cuts is never nothing
        flat = []
        for para in region:
            for tok in (*para.toks, para.end_mark):
                tok.home = para
                flat.append(tok)
        begin = region[0].start
        place = {id(tok): n for n, tok in enumerate(flat)}

        # The new text: (token, its source, whether that source may stay where it is, its marks).
        line, ends = [], []
        for number, block in news:
            toks, marks = pm_edit.tokens(block)
            for t, tok in enumerate(toks):
                source = about.matched[number][t] if number is not None else None
                line.append([tok, about.tok(source), marks[t], about.marks(source)])
            ends.append(len(line))
            line.append(["\0", None, {}, {}])
        self._end_marks(region, news, about, line, ends, place)
        stays = _rising([place.get(id(item[1])) if item[1] else None for item in line])
        for n, item in enumerate(line):
            if n not in stays and not isinstance(item[0], str):
                raise CantSave(_MOVED)

        gone = self._gone(flat, {place[id(line[n][1])] for n in stays})
        final = self._text(flat, line, stays, gone, begin)
        spans = self._spans(news, line, ends, stays, flat, gone, place, final, begin)
        base = None
        for n, (number, block) in enumerate(news):
            base = self._paragraph(
                number, block, spans[n], about, base, news[n - 1][1] if n else {}
            )
        self._looks(line, stays, final, news, ends, about)
        self._lists(news, spans)
        for after, block in reversed(tables):
            self._new_table(block, spans[after][1] - 1 if after >= 0 else begin)
        size = sum(tok.size for tok in flat)
        return spans[-1][1] - begin - size

    def _end_marks(self, region, news, about, line, ends, place):
        """Which old end of a paragraph each new one is: the one its last old text stood before."""
        last_of = {}
        for n, item in enumerate(line):
            if item[1] is not None and id(item[1]) in place:
                last_of[item[1].home] = max(
                    last_of.get(item[1].home, (-1, 0)),
                    (place[id(item[1])], bisect.bisect_left(ends, n)),
                )
        for old in region[:-1]:
            if old in last_of:
                n = last_of[old][1]
            else:
                n = next((i for i, (at, _) in enumerate(news) if about.home(at) is old), None)
            if n is not None and n < len(news) - 1:
                line[ends[n]][1] = old.end_mark
        line[ends[-1]][1] = region[-1].end_mark  # the last one can't go

    @staticmethod
    def _gone(flat, kept):
        """Places in the old text that go. What PM can't show goes only with the text round it."""
        gone = {n for n, tok in enumerate(flat) if tok.tok is not None and n not in kept}
        hidden = []
        before = False
        for n, tok in enumerate(flat):
            if tok.tok is None:
                hidden.append(n)
                continue
            if hidden and before and n in gone:
                gone.update(hidden)
            hidden, before = [], n in gone
        return gone

    def _text(self, flat, line, stays, gone, begin):
        """The words that go and come. Returns where each new token stands afterwards."""
        steps, new = [], []
        index = {id(tok): n for n, tok in enumerate(flat)}
        at = -1  # the last old token that stays, before the gap looked at
        for n, item in enumerate(line):
            if n in stays:
                here = index[id(item[1])]
                steps.append((at, here, new))
                at, new = here, []
            else:
                new.append(item[0])
        for before, here, words in reversed(steps):
            n = here - 1
            while n > before:
                if n not in gone:
                    n -= 1
                    continue
                end = n
                while n - 1 > before and n - 1 in gone:
                    n -= 1
                last = flat[end]
                self.ask(
                    "deleteContentRange", range=self._range(flat[n].start, last.start + last.size)
                )
                n -= 1
            if words:
                spot = begin if before < 0 else flat[before].start + flat[before].size
                self.ask("insertText", location=self._at(spot), text=_said(words))
        final, spot, seen = [], begin, 0
        for n, item in enumerate(line):
            if n in stays:
                here = index[id(item[1])]
                spot += sum(flat[m].size for m in range(seen, here) if m not in gone)
                final.append(spot)
                spot += flat[here].size
                seen = here + 1
            else:
                final.append(spot)
                spot += _units(_said([item[0]]))
        return final

    @staticmethod
    def _spans(news, line, ends, stays, flat, gone, place, final, begin):
        """For each new paragraph: where it starts and ends, and the old paragraph whose settings
        Google gave it, or None where two were run together and that isn't said anywhere."""
        out, start = [], begin
        # Paragraphs run into one another: any of their settings may have become another's.
        mixed, joined = set(), False
        for n, tok in enumerate(flat):
            if n in gone and tok.tok == "\0":
                top = n
                while top - 1 in gone:
                    top -= 1
                joined = joined or (top > 0 and flat[top - 1].tok != "\0")
            if joined:
                mixed.add(tok.home)
            if n not in gone and tok.tok == "\0":
                joined = False
        for end in ends:
            if end in stays:
                given = flat[place[id(line[end][1])]].home
            else:
                before = max((place[id(line[n][1])] for n in range(end) if n in stays), default=-1)
                lands = (
                    before + 1
                )  # after a paragraph that goes, new text lands in the one after it
                while lands in gone and (before < 0 or flat[before].tok == "\0"):
                    lands += 1
                given = flat[lands].home
            stop = final[end] + 1
            out.append((start, stop, None if given in mixed else given))
            start = stop
        return out

    def _paragraph(self, number, block, span, about, previous, above):
        """Settings of one paragraph. Returns them, for a new one after it."""
        start, stop, given = span
        base = about.base(number, block)
        said, held = (base.block, base.style) if base else ({}, {})
        if base is None and previous is not None:
            if (above.get("s") or "") == (block.get("s") or ""):
                said, held = above, previous
        style = {k: v for k, v in held.items() if k in _PARAGRAPH_FIELDS}
        changed = []
        wanted = block.get("s") or ""
        if (said.get("s") or "") != wanted or not said:
            if wanted and wanted not in _STYLE_NAMES:
                raise CantSave("Google Docs has no such style. Use a heading or plain text.")
            style["namedStyleType"] = _STYLE_NAMES.get(wanted, "NORMAL_TEXT")
            changed.append("namedStyleType")
        if (said.get("a") or "left") != (block.get("a") or "left"):
            if (block.get("a") or "left") not in _ALIGN_NAMES:
                raise CantSave(_CANT)
            style["alignment"] = _ALIGN_NAMES[block.get("a") or "left"]
            changed.append("alignment")
        fields = changed
        if base is None or given is not base:
            fields = _PARAGRAPH_FIELDS
        if said.get("li") and not block.get("li"):
            style = {k: v for k, v in style.items() if k not in ("indentStart", "indentFirstLine")}
            fields = [*fields, *(f for f in ("indentStart", "indentFirstLine") if f not in fields)]
            self.ask("deleteParagraphBullets", range=self._range(start, stop))
        elif not block.get("li") and (given is None or given.listed):
            self.ask("deleteParagraphBullets", range=self._range(start, stop))
        if fields:
            self.ask(
                "updateParagraphStyle",
                paragraphStyle={k: style[k] for k in fields if k in style},
                fields=",".join(fields),
                range=self._range(start, stop),
            )
        return style

    def _looks(self, line, stays, final, news, ends, about):
        """Typefaces and marks: of new text everything, of the rest only what was switched."""
        spans = []
        para = 0
        for n, (tok, source, marks, had) in enumerate(line):
            while n > ends[para]:
                para += 1
            if n == ends[para] or not isinstance(tok, str):
                continue
            if n in stays:
                style, fields = {}, []
            else:
                near, had = (source, had) if source else self._beside(line, n, para, ends, marks)
                style = {k: v for k, v in (near.style if near else {}).items() if k in _TEXT_FIELDS}
                fields = _TEXT_FIELDS
            switched = pm_edit.changed_marks(had, marks)
            if switched:
                style, fields = dict(style), list(fields)
                self._switch(style, fields, switched)
            if not fields:
                continue
            end = final[n] + _units(tok)
            if spans and spans[-1][1] == final[n] and spans[-1][2:] == [style, fields]:
                spans[-1][1] = end
            else:
                spans.append([final[n], end, style, fields])
        for start, end, style, fields in spans:
            self.ask(
                "updateTextStyle",
                textStyle=style,
                fields=",".join(fields),
                range=self._range(start, end),
            )

    @staticmethod
    def _beside(line, n, para, ends, marks):
        """The old text a new letter takes its look from: the side more like what was asked for."""
        first = ends[para - 1] + 1 if para else 0

        def usable(m):
            return line[m][1] is not None and isinstance(line[m][0], str)

        left = next((m for m in range(n - 1, first - 1, -1) if usable(m)), None)
        right = next((m for m in range(n + 1, ends[para]) if usable(m)), None)
        sides = [m for m in (left, right) if m is not None]
        if not sides and para:
            before = ends[para - 2] + 1 if para > 1 else 0
            sides = [m for m in range(first - 2, before - 1, -1) if usable(m)][:1]
        if not sides:
            return None, {}
        best = min(sides, key=lambda m: len(pm_edit.changed_marks(line[m][3], marks)))
        return line[best][1], line[best][3]

    @staticmethod
    def _switch(style, fields, switched):
        def put(field, value):
            if field not in fields:
                fields.append(field)
            style.pop(field, None)
            if value is not None:
                style[field] = value

        def colour(value):
            if value is None:
                return None
            found = V._hex(value)
            if not found:
                raise CantSave("There is a colour in this document PM can't save.")
            parts = [int(found[n : n + 2], 16) / 255 for n in (1, 3, 5)]
            return {"color": {"rgbColor": dict(zip(("red", "green", "blue"), parts))}}

        if "href" in switched:
            href = switched["href"]
            if href and not V._address(href):
                raise CantSave("A link has to start with https://, http:// or mailto:.")
            put("link", {"url": href} if href else None)
            # As Google Docs draws a link, and as it takes one off again.
            put("underline", True if href else None)
            put("foregroundColor", colour("#1155cc") if href else None)
        for key, name in (("b", "bold"), ("i", "italic"), ("s", "strikethrough")):
            if key in switched:
                put(name, bool(switched[key]))
        if "u" in switched:
            put("underline", bool(switched["u"]))
        if "c" in switched and ("href" not in switched or switched["c"]):
            put("foregroundColor", colour(switched["c"]))
        if "h" in switched:
            put("backgroundColor", colour(switched["h"]))
        if "v" in switched:
            names = {"sup": "SUPERSCRIPT", "sub": "SUBSCRIPT"}
            put("baselineOffset", names.get(switched["v"], "NONE"))
        if "code" in switched:
            put("weightedFontFamily", {"fontFamily": "Courier New"} if switched["code"] else None)

    def _lists(self, news, spans):
        """Bullets and numbers. Google reads the level from tabs before the text, and takes them
        out, so this comes when everything else is in place."""
        runs = []
        for n, ((_, block), (start, stop, given)) in enumerate(zip(news, spans)):
            wanted = block.get("li")
            has = (given.block.get("li") if given else None) or None
            if not wanted or has and (bool(has["o"]), has["l"]) == (bool(wanted["o"]), wanted["l"]):
                continue
            text = "".join(run.get("x") or "\0" for run in block.get("r") or ())
            tabs = len(text) - len(text.lstrip("\t"))
            item = (start, stop, min(max(int(wanted["l"] or 0), 0), 8), has or given is None, tabs)
            if runs and runs[-1][0] == bool(wanted["o"]) and runs[-1][2] == n - 1:
                runs[-1][1].append(item)
                runs[-1][2] = n
            else:
                runs.append([bool(wanted["o"]), [item], n])
        for numbered, items, _ in reversed(runs):
            start, stop = items[0][0], items[-1][1]
            if any(item[3] for item in items):
                self.ask("deleteParagraphBullets", range=self._range(start, stop))
                self.ask(
                    "updateParagraphStyle",
                    paragraphStyle={},
                    fields="indentStart,indentFirstLine",
                    range=self._range(start, stop),
                )
            for at, _, level, _, tabs in reversed(items):
                if level > tabs:
                    self.ask("insertText", location=self._at(at), text="\t" * (level - tabs))
                elif level < tabs:
                    self.ask("deleteContentRange", range=self._range(at, at + tabs - level))
                stop += level - tabs
            kind = "NUMBERED_DECIMAL_ALPHA_ROMAN" if numbered else "BULLET_DISC_CIRCLE_SQUARE"
            self.ask("createParagraphBullets", range=self._range(start, stop), bulletPreset=kind)
            for at, _, _, _, tabs in items:  # tabs of the text's own, taken out with the others
                if tabs:
                    self.ask("insertText", location=self._at(at), text="\t" * tabs)
                    self.ask(
                        "updateTextStyle",
                        textStyle={},
                        fields=",".join(_TEXT_FIELDS),
                        range=self._range(at, at + tabs),
                    )

    # -- tables

    def _table(self, unit, block):
        _, start, end, was, cells = unit
        old = {c["k"]: c for row in was["rows"] for c in row["c"]}
        kept = [c for row in block["rows"] for c in row["c"] if c.get("k") is not None]
        if any(c["k"] not in old for c in kept) or len({c["k"] for c in kept}) != len(kept):
            raise CantSave(_MOVED)
        layout = pm_edit.layout(was, block)
        grown = {}
        for cell in sorted(kept, key=lambda c: -cells[c["k"]][0]):
            home = old[cell["k"]]
            if home["b"] != cell["b"]:
                units = cells[cell["k"]][2]
                grown[cell["k"]] = self.container(units, home["b"], cell["b"])
        if layout is None:
            return sum(grown.values())
        self._shape(start, was, block, layout)
        spot, fresh, size = start + 1, [], 0
        for row in block["rows"]:
            spot += 1
            for cell in row["c"]:
                if cell.get("k") is None:
                    fresh.append((spot + 1, cell["b"]))
                    size = 2
                else:
                    first, last, _ = cells[cell["k"]]
                    size = last - first + grown.get(cell["k"], 0)
                spot += size
        longer = spot - start
        for at, blocks in reversed(fresh):
            longer += self._fill(at, blocks)
        last_row = max(last for _, last, _ in cells.values())
        return longer + (end - last_row) - (end - start)

    def _shape(self, start, was, block, layout):
        def cell(row, column):
            return {
                "tableStartLocation": self._at(start),
                "rowIndex": row,
                "columnIndex": column,
            }

        keys = [row["k"] for row in was["rows"]]
        stay = [row["k"] for row in block["rows"] if row.get("k") is not None]
        if stay != [k for k in keys if k in stay] or not stay:
            raise CantSave("Rows can't change places in a Google Doc from PM.")
        columns = [n for n in layout if n is not None]
        if columns != sorted(columns) or not columns:
            raise CantSave("Columns can't change places in a Google Doc from PM.")
        for n in reversed(range(len(keys))):
            if keys[n] not in stay:
                self.ask("deleteTableRow", tableCellLocation=cell(n, 0))
        for n in reversed(range(len(was["rows"][0]["c"]))):
            if n not in columns:
                self.ask("deleteTableColumn", tableCellLocation=cell(0, n))
        lead = next(n for n, row in enumerate(block["rows"]) if row.get("k") is not None)
        for _ in range(lead):
            self.ask("insertTableRow", tableCellLocation=cell(0, 0), insertBelow=False)
        for n, row in enumerate(block["rows"]):
            if n > lead and row.get("k") is None:
                self.ask("insertTableRow", tableCellLocation=cell(n - 1, 0), insertBelow=True)
        lead = next(n for n, column in enumerate(layout) if column is not None)
        for _ in range(lead):
            self.ask("insertTableColumn", tableCellLocation=cell(0, 0), insertRight=False)
        for n, column in enumerate(layout):
            if n > lead and column is None:
                self.ask("insertTableColumn", tableCellLocation=cell(0, n - 1), insertRight=True)

    def _fill(self, at, blocks):
        """Text into a new, empty cell."""
        if any(block["t"] != "p" for block in blocks):
            raise CantSave(_CANT)
        blocks = [{k: v for k, v in block.items() if k != "k"} for block in blocks]
        if not blocks or len(blocks) == 1 and not blocks[0].get("r"):
            return 0
        empty = {"t": "p", "k": 0, "r": []}
        para = _Para(at, [], _Tok("\0", at, 1), {}, empty, None)
        return self.container([("p", para)], [empty], blocks)

    def _new_table(self, block, at):
        rows, columns = len(block["rows"]), max((len(r["c"]) for r in block["rows"]), default=0)
        if not columns:
            raise CantSave(_CANT)
        self.ask("insertTable", rows=rows, columns=columns, location=self._at(at))
        start = at + 1
        for n in reversed(range(rows)):
            for c in reversed(range(len(block["rows"][n]["c"]))):
                spot = start + 3 + n * (1 + 2 * columns) + 2 * c
                self._fill(spot, block["rows"][n]["c"][c]["b"])


class _Matched:
    """What was found of the old paragraphs in the new ones, for one body or cell."""

    def __init__(self, old, new, matched, homes, paras):
        self.old, self.new, self.matched, self.homes, self.paras = old, new, matched, homes, paras
        self.seen, self.had = {}, {}

    def tok(self, source):
        if source is None:
            return None
        para, t = source
        if para not in self.seen:
            self.seen[para] = [tok for tok in self.paras[para].toks if tok.tok is not None]
        return self.seen[para][t]

    def marks(self, source):
        if source is None:
            return {}
        para, t = source
        if para not in self.had:
            self.had[para] = pm_edit.tokens(self.old[para])[1]
        return self.had[para][t]

    def home(self, number):
        place = self.homes[number] if number is not None else None
        return self.paras[place] if place is not None else None

    def base(self, number, block):
        """The paragraph a new one takes its settings from."""
        if number is None:
            return None
        found = self.home(number)
        if found:
            return found
        source = next((s for s in self.matched[number] if s), None)
        if source:
            return self.paras[source[0]]
        return next((p for p in self.paras if p.block["k"] == block.get("k")), None)


def _said(words):
    return "".join({"\0": "\n", "\n": "\x0b"}.get(word, word) for word in words)


def _rising(places):
    """The most of `places` that stand in order, as indexes: what can stay where it is."""
    tails, ends, before = [], [], {}
    for n, place in enumerate(places):
        if place is None:
            continue
        at = bisect.bisect_left(tails, place)
        before[n] = ends[at - 1] if at else None
        if at == len(tails):
            tails.append(place)
            ends.append(n)
        else:
            tails[at], ends[at] = place, n
    out, n = set(), ends[-1] if ends else None
    while n is not None:
        out.add(n)
        n = before[n]
    return out


# --- the calls -----------------------------------------------------------------------------------


def open_google(doc):
    held = _Doc(doc)
    return {"kind": "flow", "blocks": held.blocks, "pictures": [], "mark": _mark(held)}


def _mark(held):
    """What names the document as it was opened. Google's own revision id only says that it may have
    changed: it is another one after a day, or for another account."""
    said = json.dumps(held.blocks, sort_keys=True, ensure_ascii=False).encode("utf-8", "replace")
    return hashlib.sha256(said).hexdigest()


def _by_tab(doc, blocks):
    if not doc.several:
        return [blocks]
    out = []
    for block in blocks:
        if block["t"] == "keep" and block.get("k") in doc.tab_keys:
            out.append([])
        elif out:
            out[-1].append(block)
        else:
            raise CantSave(_MOVED)
    return out


def save_google(doc, mark, was, now):
    """The requests that turn the document as it was read (`doc`) into the edited one."""
    held = _Doc(doc)
    if _mark(held) != mark or pm_edit.outline(held.blocks) != pm_edit.outline(was):
        raise Changed()
    held.tab_keys = [b["k"] for b in held.blocks if b.get("what") == "tab"]
    if held.several and [b["k"] for b in now if b.get("k") in held.tab_keys] != held.tab_keys:
        raise CantSave("The name of a tab can't be deleted here.")
    requests = []
    before, after = _by_tab(held, was), _by_tab(held, now)
    for (tab, units), one, other in zip(held.tabs, before, after):
        plan = _Plan(tab)
        plan.container(units, one, other)
        requests += plan.requests
    return requests


def check_google(doc, now):
    """Whether the document, read again after a save, has the text that was asked for, and how many
    paragraphs look different. Empty paragraphs don't count: Google keeps one after each table."""
    got = _Doc(doc).blocks
    same = _filled(pm_edit.outline(got)) == _filled(pm_edit.outline(now))
    return {"same": same}


def _filled(outline):
    out = []
    for line in outline:
        if isinstance(line, list):
            out.append([[_filled(cell) for cell in row] for row in line])
        elif line:
            out.append(line)
    return out
