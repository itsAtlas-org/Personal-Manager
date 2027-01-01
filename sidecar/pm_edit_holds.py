# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""What a Word file or a Google Doc holds that a document of PM's own can't.

The app asks before it turns one into the other, so that the person knows what will only be in the
original. What is counted is said by name. Where the pages end, and the typefaces, are never
counted: no document of PM's has them.

Counted are things, not places: a comment with three answers is four, and a table with one joined
cell is one.
"""

import base64
import io

import pm_edit_google
from pm_edit_word import W, _EditWord, _guard, _load

# The largest picture a document of PM's takes (`pictures::MAX_BYTES`), and all of one file together
# as they travel.
MOST_BYTES = 25 * 1024 * 1024
PICTURES_BUDGET = 120 * 1024 * 1024

_SUGGESTED = (W + "ins", W + "del", W + "moveFrom", W + "moveTo")
_LOOKS_CHANGED = (W + "rPrChange", W + "pPrChange", W + "tblPrChange", W + "sectPrChange")
# What stands in a line under which name here.
_IN_LINE = {"note": "notes", "formula": "formulas", "field": "fields", "box": "boxes"}


def _count(out, name, more=1):
    if more:
        out[name] = out.get(name, 0) + more


def _walk(blocks, out):
    """What the blocks themselves tell."""
    for block in blocks:
        if block["t"] == "keep":
            what = block.get("what")
            if what in ("contents", "tab"):
                _count(out, "contents" if what == "contents" else "tabs")
            continue
        for run in block.get("r") or ():
            if run.get("at") is not None:
                _count(out, _IN_LINE.get(run.get("what"), ""), run.get("what") in _IN_LINE)
        cells = [cell for row in block.get("rows") or () for cell in row["c"]]
        if any((cell.get("cs") or 1) > 1 or (cell.get("rs") or 1) > 1 for cell in cells):
            _count(out, "joined")
        for cell in cells:
            # A cell of PM's is one line, without a table in it.
            _count(out, "nested", sum(inner["t"] in ("table", "keep") for inner in cell["b"]))
            _walk(cell["b"], out)


class _Seen(pm_edit_google._Doc):
    """A Google Doc that remembers which of its objects each picture is."""

    def __init__(self, doc):
        self.pictures = []
        super().__init__(doc)

    def _picture(self, object_id):
        # Its number is the next one given out.
        self.pictures.append((self.atoms + 1, self.objects.get(object_id) or {}))
        return super()._picture(object_id)


def holds_google(doc):
    held = _Seen(doc)
    out, pictures, suggested = {}, [], set()
    _walk(held.blocks, out)
    contents = [content for _, _, content in held._all_tabs(doc.get("tabs") or [])] or [doc]
    for content in contents:
        # Those that don't stand in a line, but somewhere on the page.
        _count(out, "pictures", len(content.get("positionedObjects") or {}))
        for part in ("headers", "footers"):
            for one in (content.get(part) or {}).values():
                _count(out, "margins", _says(one.get("content")))
        _suggestions(content, suggested)
    _count(out, "suggestions", len(suggested))
    for at, known in held.pictures:
        embedded = (known.get("inlineObjectProperties") or {}).get("embeddedObject") or {}
        address = (embedded.get("imageProperties") or {}).get("contentUri")
        if address:
            pictures.append({"at": at, "id": known.get("objectId") or "", "from": address})
        else:
            _count(out, "pictures")  # a drawing
    return {"holds": out, "pictures": pictures}


def _says(content):
    """1 when there is a word in it."""
    for el in content or ():
        for part in (el.get("paragraph") or {}).get("elements") or ():
            text = (part.get("textRun") or {}).get("content")
            if text is None and part.keys() - {"startIndex", "endIndex"} or (text or "").strip():
                return 1
        if "table" in el:
            return 1
    return 0


def _suggestions(held, out):
    """The ids of everything somebody suggested, each once however many places it is in."""
    waiting = [held]
    while waiting:
        one = waiting.pop()
        if isinstance(one, list):
            waiting.extend(one)
        elif isinstance(one, dict):
            for key, value in one.items():
                if key.startswith("suggested") and value:
                    out.update(value if isinstance(value, (list, dict)) else [str(value)])
                else:
                    waiting.append(value)


def holds_word(path, bytes_too=False):
    word = _EditWord(io.BytesIO(_load(path)))
    _guard(word)
    opened = word.open()
    out = {}
    _walk(opened["blocks"], out)
    for el in word.root.iter(*_SUGGESTED, *_LOOKS_CHANGED):
        # The mark on a paragraph's own end goes with what was written or taken there.
        if el.tag in _LOOKS_CHANGED or len(el):
            _count(out, "suggestions")
    comments = word._read(f"{word.folder}/comments.xml")
    if comments is not None:
        _count(out, "comments", len(comments.findall(W + "comment")))
    for name in sorted(word.names):
        part = name.rsplit("/", 1)[-1]
        if part.startswith(("header", "footer")) and part.endswith(".xml"):
            root = word._read(name)
            words = root is not None and any((t.text or "").strip() for t in root.iter(W + "t"))
            _count(out, "margins", int(words))
    pictures = []
    names = {number: name for name, number in word.pictures.known.items()}
    left = PICTURES_BUDGET
    for run in _runs(opened["blocks"]):
        if run.get("what") != "picture":
            continue
        if run.get("img") is None:
            _count(out, "pictures")
        elif bytes_too:
            shown = word.pictures.sent[run["img"]]["data"]
            data = _as_it_is(word, names[run["img"]], left) or shown
            left -= len(data)
            pictures.append({"at": run["at"], "data": data})
    return {"holds": out, "pictures": pictures}


def _as_it_is(word, name, left):
    """A picture's own bytes, when PM keeps its kind. Otherwise it is the one the reader shows."""
    raw = word._bytes(name)
    kept = raw.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff", b"GIF87a", b"GIF89a"))
    kept = kept or raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"
    if not kept or len(raw) > MOST_BYTES or len(raw) * 4 // 3 > left:
        return None
    return base64.b64encode(raw).decode("ascii")


def _runs(blocks):
    for block in blocks:
        yield from block.get("r") or ()
        for row in block.get("rows") or ():
            for cell in row["c"]:
                yield from _runs(cell["b"])


def holds(params):
    """The answer to `edit_holds`: how many of each, and the pictures by the number the editor knows
    each by: where Google keeps it, or, when asked for (`pictures`), its bytes in a Word file."""
    if params.get("google") is not None:
        return holds_google(params["google"])
    return holds_word(params["path"], bool(params.get("pictures")))
