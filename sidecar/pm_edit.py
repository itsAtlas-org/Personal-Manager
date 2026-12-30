# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""What saving into a Word file (`pm_edit_word`) and into a Google Doc (`pm_edit_google`) share:
finding what of the opened text is still there in the edited one.

A connected document belongs to the person, and PM can't show everything in it. So a save never
writes the document again from what the editor holds. It gets the document as the editor opened it
and as it is now, finds every character that is still there, and changes only the rest. A character
that stayed keeps all it had, a typeface PM doesn't know included.

A paragraph, as the editor sends it: `{"t": "p", "k": its number, "s": its style, "a": alignment,
"li": {"o": numbered, "l": level}, "r": [runs]}`. One made in the editor has no `k`, or a `k` that
is there twice (the second half of a split one). A run is `{"x": text}` with its marks (`MARKS`), or
`{"at": n}` for something PM keeps and can't edit: a picture, a note's number, a field.
"""

import difflib
import re

from pm_view import _put

MARKS = ("b", "i", "u", "s", "v", "c", "h", "href", "code")

# How many pairs of words may be compared for one stretch. Past it, only what is the same at its
# start and end is found, so what lies between is written as new.
MAX_PAIRS = 30_000_000

_WORD = re.compile(r"\w+|\s+|.", re.DOTALL)


class CantSave(ValueError):
    """The edit can't be written without harm. The message is one the page may show."""


class Changed(CantSave):
    """The document isn't the one that was opened any more. The newer one stands."""

    def __init__(self):
        super().__init__("This document has changed since you opened it.")


def marks_of(run):
    return {key: run[key] for key in MARKS if run.get(key) not in (None, False, "")}


def tokens(block):
    """A paragraph, one entry a character or kept thing, and the marks of each."""
    toks, marks = [], []
    for run in block.get("r") or ():
        if run.get("at") is not None:
            toks.append(("at", run["at"]))
            marks.append({})  # what it looks like isn't the editor's to change
            continue
        own = marks_of(run)
        text = str(run.get("x") or "")
        toks.extend(text)
        marks.extend([own] * len(text))
    return toks, marks


def _words(toks):
    """Text in words, so that a new word isn't pieced together from letters of an old one."""
    out, at = [], 0
    while at < len(toks):
        if not isinstance(toks[at], str):
            out.append((at, 1, toks[at]))
            at += 1
            continue
        end = at
        while end < len(toks) and isinstance(toks[end], str) and toks[end] != "\0":
            end += 1
        for word in _WORD.finditer("".join(toks[at:end])):
            out.append((at + word.start(), word.end() - word.start(), word.group()))
        if end < len(toks) and toks[end] == "\0":
            out.append((end, 1, "\0"))
            end += 1
        at = end
    return out


def same(old, new):
    """For each place in `new`, its place in `old`, or None for what is new."""
    out = [None] * len(new)
    start, most = 0, min(len(old), len(new))
    while start < most and old[start] == new[start]:
        out[start] = start
        start += 1
    end = 0
    while end < most - start and old[-1 - end] == new[-1 - end]:
        out[len(new) - 1 - end] = len(old) - 1 - end
        end += 1
    a = _words(old[start : len(old) - end])
    b = _words(new[start : len(new) - end])
    if not a or not b or len(a) * len(b) > MAX_PAIRS:
        return out
    found = difflib.SequenceMatcher(None, [w[2] for w in a], [w[2] for w in b], autojunk=False)
    for block in found.get_matching_blocks():
        for n in range(block.size):
            if a[block.a + n][2] == " " and block.size == 1:
                continue  # one space alone in the middle of a rewritten sentence says nothing
            for c in range(a[block.a + n][1]):
                out[start + b[block.b + n][0] + c] = start + a[block.a + n][0] + c
    return out


def _groups(was, now):
    """Paragraphs that belong together, `(places in was, places in now)`: one that is in both, then
    what followed it and is only in one of them."""
    first = {}
    for n, block in enumerate(now):
        if block.get("k") is not None:
            first.setdefault(block["k"], n)
    old_at = {block["k"]: n for n, block in enumerate(was)}
    homes = {n: old_at[k] for k, n in first.items() if k in old_at}
    groups, by_old = [([], [])], {}
    for n in range(len(now)):
        if n in homes:
            groups.append(([homes[n]], []))
            by_old[homes[n]] = groups[-1]
        groups[-1][1].append(n)
    last = None
    for n in range(len(was)):
        if n in by_old:
            last = by_old[n]
        elif last is not None:
            last[0].append(n)
        else:
            groups[0][0].append(n)
    head_old, head_new = groups[0]
    if (head_old or head_new) and len(groups) > 1 and not (head_old and head_new):
        groups[1] = (head_old + groups[1][0], head_new + groups[1][1])
        groups.pop(0)
    return [(sorted(a), b) for a, b in groups if b]


def match(was, now):
    """For each paragraph of `now`, a list with one entry a token: `(paragraph, token)` in `was`, or
    None for what is new."""
    old = [tokens(block)[0] for block in was]
    new = [tokens(block)[0] for block in now]
    out = [[None] * len(toks) for toks in new]
    # A paragraph whose text didn't change is that paragraph, whatever else reads like it.
    old_at = {block["k"]: n for n, block in enumerate(was)}
    pinned, pinned_old = set(), set()
    for n, block in enumerate(now):
        place = old_at.get(block.get("k"))
        if place is not None and place not in pinned_old and old[place] == new[n]:
            out[n] = [(place, t) for t in range(len(new[n]))]
            pinned.add(n)
            pinned_old.add(place)
    for from_, to in _groups(was, now):
        a, a_at, b, b_at = [], [], [], []
        for places, toks, done, flat, flat_at in (
            (from_, old, pinned_old, a, a_at),
            (to, new, pinned, b, b_at),
        ):
            for n, place in enumerate(p for p in places if p not in done):
                if n:
                    flat.append("\0")
                    flat_at.append(None)
                flat.extend(toks[place])
                flat_at.extend((place, t) for t in range(len(toks[place])))
        for place, source in enumerate(same(a, b)):
            if source is not None and b_at[place] is not None:
                out[b_at[place][0]][b_at[place][1]] = a_at[source]
    # A picture or a note's number that went somewhere else is still the same one.
    taken = {source for line in out for source in line if source}
    kept = {
        tok[1]: (p, t) for p, toks in enumerate(old) for t, tok in enumerate(toks) if tok[0] == "at"
    }
    for line, toks in zip(out, new):
        for t, tok in enumerate(toks):
            if line[t] is None and tok[0] == "at":
                source = kept.get(tok[1])
                if source is None:
                    raise CantSave("Something in this document can't be copied to another place.")
                if source not in taken:
                    line[t] = source
                    taken.add(source)
    return out


def sources(matched, was, now):
    """Which paragraph of `was` each paragraph of `now` is: the one most of its text comes from, or
    the one whose number it has. Each is given once; the rest are None."""
    counts = []
    for n, line in enumerate(matched):
        seen = {}
        for source in line:
            if source:
                seen[source[0]] = seen.get(source[0], 0) + 1
        counts += [(-count, n, place) for place, count in seen.items()]
    out, used = [None] * len(now), set()
    for _, n, place in sorted(counts):
        if out[n] is None and place not in used:
            out[n] = place
            used.add(place)
    old_at = {block["k"]: n for n, block in enumerate(was)}
    for n, block in enumerate(now):
        place = old_at.get(block.get("k"))
        if out[n] is None and place is not None and place not in used:
            out[n] = place
            used.add(place)
    return out


def changed_marks(before, after):
    """What was switched: `{mark: its new value, None for off}`."""
    return {
        key: after.get(key)
        for key in MARKS
        if (after.get(key) or None) != (before.get(key) or None)
    }


def shown(items, start, inherent):
    """The runs the editor gets: marks it can switch, and under `look` what it can only show."""
    out = []
    for item in items:
        if item.tok is None:
            continue
        run, look = {}, {}
        for key, value in item.look.items():
            if key in ("f", "ff", "small", "caps"):
                if value != start.get(key):
                    _put(look, key, value)
            elif key in inherent:
                if value != inherent[key]:
                    _put(run if value else look, key, value or "none")
            else:
                _put(run, key, value)
        _put(run, "href", item.href)
        _put(run, "look", look or None)
        if isinstance(item.tok, str):
            if out and "x" in out[-1] and {k: v for k, v in out[-1].items() if k != "x"} == run:
                out[-1]["x"] += item.tok
            else:
                out.append({"x": item.tok, **run})
        else:
            out.append({"at": item.tok[1], **item.about, **run})
    return out


def outline(blocks):
    """Text and shape, without looks: what must come out exactly."""
    out = []
    for block in blocks:
        if block["t"] == "p":
            toks = tokens(block)[0]
            out.append("".join(tok if isinstance(tok, str) else "\0" for tok in toks))
        elif block["t"] == "table":
            out.append([[outline(cell["b"]) for cell in row["c"]] for row in block["rows"]])
        else:
            out.append((block["t"],))
    return out


def layout(was, now):
    """For a table whose rows or columns changed: for each column, which one it was, or None for
    a new one. None when the table has the shape it had."""
    rows = {row["k"]: row for row in was["rows"]}
    if [row.get("k") for row in now["rows"]] == list(rows) and all(
        [cell.get("k") for cell in row["c"]] == [cell.get("k") for cell in rows[row["k"]]["c"]]
        for row in now["rows"]
    ):
        return None
    if was.get("fixed"):
        raise CantSave(
            "This table has joined cells, so PM can change its text but not its rows and columns."
        )
    bad = CantSave("There is a table in this document PM can't save.")
    kept = [row["k"] for row in now["rows"] if row.get("k") is not None]
    widths = {len(row["c"]) for row in now["rows"]}
    if len(widths) != 1 or 0 in widths or len(set(kept)) != len(kept) or set(kept) - set(rows):
        raise bad
    out = None
    for row in now["rows"]:
        if row.get("k") is None:
            if any(cell.get("k") is not None for cell in row["c"]):
                raise bad
            continue
        place = {cell["k"]: n for n, cell in enumerate(rows[row["k"]]["c"])}
        own = [place.get(cell.get("k")) for cell in row["c"]]
        if out is not None and out != own:
            raise bad
        out = own
    if out is None:
        raise bad
    return out
