# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""A Google Doc that lives in a test: it answers as `documents.get` does and carries out what
`documents.batchUpdate` is asked, with the rules Google's reference states (where text can go,
what can't be deleted, which request moves what). Where the reference leaves something open,
such as whose settings two joined paragraphs get, it picks at random, so a plan that counts on
either is caught.

Used by `test_pm_edit.py`. Not part of the app.
"""

import copy
import random


class Refused(Exception):
    pass


_LEVELS = {
    "NUMBERED_DECIMAL_ALPHA_ROMAN": [{"glyphType": t} for t in ("DECIMAL", "ALPHA", "ROMAN")] * 3,
    "BULLET_DISC_CIRCLE_SQUARE": [{"glyphSymbol": s} for s in "●○■"] * 3,
}


class Doc:
    """One entry of `units` for each index: a UTF-16 unit of text, the end of a paragraph (`nl`), a
    kept thing (`atom`), or a border of a table (`table`, `row`, `cell`, `end`) or section."""

    def __init__(self, seed=0):
        self.rng = random.Random(seed)
        self.units = [{"k": "break"}]
        self.lists = {}
        self.presets = {}

    # -- making one

    def text(self, text, **style):
        for char in text:
            for n in range(len(char.encode("utf-16-le")) // 2):
                self.units.append({"k": "char", "ch": char if n == 0 else "", "style": dict(style)})
        return self

    def atom(self, kind="inlineObjectElement"):
        self.units.append({"k": "atom", "kind": kind, "style": {}})
        return self

    def end(self, style="NORMAL_TEXT", bullet=None, **about):
        self.units.append(
            {
                "k": "nl",
                "style": {},
                "p": {"namedStyleType": style, **about},
                "bullet": copy.deepcopy(bullet),
            }
        )
        return self

    def mark(self, kind):
        self.units.append({"k": kind})
        return self

    def new_list(self, preset):
        name = f"kix.{len(self.lists)}"
        self.lists[name] = {"listProperties": {"nestingLevels": copy.deepcopy(_LEVELS[preset])}}
        self.presets[name] = preset
        return name

    # -- documents.get

    def json(self):
        self.at = 0
        content = self._content(top=True)
        assert self.at == len(self.units)
        return {
            "revisionId": "r1",
            "body": {"content": content},
            "lists": copy.deepcopy(self.lists),
            "namedStyles": {
                "styles": [
                    {"namedStyleType": "NORMAL_TEXT", "textStyle": {"fontSize": {"magnitude": 11}}},
                    {"namedStyleType": "HEADING_1", "textStyle": {"bold": True}},
                ]
            },
        }

    def _content(self, top=False):
        out = []
        while self.at < len(self.units):
            unit, start = self.units[self.at], self.at
            if unit["k"] in ("cell", "row", "end"):
                break
            if unit["k"] == "break":
                self.at += 1
                out.append({"startIndex": start, "endIndex": self.at, "sectionBreak": {}})
            elif unit["k"] == "table":
                out.append(self._table())
            else:
                out.append(self._paragraph())
        if not out or "paragraph" not in out[-1]:
            raise Refused("a body or cell has to end with a paragraph")
        for one, other in zip(out, out[1:]):
            if "paragraph" not in one and "paragraph" not in other and one["startIndex"]:
                raise Refused("a paragraph has to stand between")
            if "sectionBreak" in other or ("table" in other and "sectionBreak" not in one):
                if "paragraph" not in one:
                    raise Refused("a paragraph has to stand before")
        return out

    def _table(self):
        start = self.at
        self.at += 1
        rows = []
        while self.units[self.at]["k"] == "row":
            row = self.at
            self.at += 1
            cells = []
            while self.units[self.at]["k"] == "cell":
                cell = self.at
                self.at += 1
                content = self._content()
                cells.append({"startIndex": cell, "endIndex": self.at, "content": content})
            rows.append({"startIndex": row, "endIndex": self.at, "tableCells": cells})
        if self.units[self.at]["k"] != "end" or not rows:
            raise Refused("a damaged table")
        self.at += 1
        return {"startIndex": start, "endIndex": self.at, "table": {"tableRows": rows}}

    def _paragraph(self):
        start, parts = self.at, []
        while True:
            if self.at >= len(self.units) or self.units[self.at]["k"] not in ("char", "atom", "nl"):
                raise Refused("a paragraph without an end")
            unit = self.units[self.at]
            self.at += 1
            if unit["k"] == "atom":
                held = {"textStyle": copy.deepcopy(unit["style"])}
                parts.append({"startIndex": self.at - 1, "endIndex": self.at, unit["kind"]: held})
                continue
            char = "\n" if unit["k"] == "nl" else unit["ch"]
            last = parts[-1].get("textRun") if parts else None
            if last and (last["textStyle"] == unit["style"] or char in ("", "\n")):
                last["content"] += char
                parts[-1]["endIndex"] = self.at
            else:
                run = {"content": char, "textStyle": copy.deepcopy(unit["style"])}
                parts.append({"startIndex": self.at - 1, "endIndex": self.at, "textRun": run})
            if unit["k"] == "nl":
                out = {"elements": parts, "paragraphStyle": copy.deepcopy(unit["p"])}
                if unit["bullet"]:
                    out["bullet"] = copy.deepcopy(unit["bullet"])
                return {"startIndex": start, "endIndex": self.at, "paragraph": out}

    # -- documents.batchUpdate

    def update(self, requests):
        for request in requests:
            ((kind, what),) = request.items()
            getattr(self, f"_{kind}")(**copy.deepcopy(what))
            self.json()  # still a whole document after each

    def _end_of(self, at):
        while self.units[at]["k"] != "nl":
            if self.units[at]["k"] not in ("char", "atom"):
                raise Refused("not inside a paragraph")
            at += 1
        return at

    def _start_of(self, at):
        while at > 0 and self.units[at - 1]["k"] in ("char", "atom"):
            at -= 1
        return at

    def _insertText(self, location, text):
        at = location["index"]
        end = self.units[self._end_of(at)]
        if at and self.units[at]["k"] == "char" and self.units[at]["ch"] == "":
            raise Refused("inside a surrogate pair")
        new = Doc()
        new.units = []
        for char in text:
            if char == "\n":
                new.units.append({**copy.deepcopy(end), "style": {}})
            elif char == "\x0b" or char == "\t" or ord(char) >= 32:
                new.text(char, italic=True, fontSize={"magnitude": 99})  # "in most cases"
        self.units[at:at] = new.units

    def _deleteContentRange(self, range):
        start, end = range["startIndex"], range["endIndex"]
        if not 0 < start < end < len(self.units):
            raise Refused("out of range")
        if self.units[end].get("ch") == "" or self.units[start].get("ch") == "":
            raise Refused("half a surrogate pair")
        gone = self.units[start:end]
        kinds = [unit["k"] for unit in gone]
        if kinds.count("table") != kinds.count("end") or "break" in kinds:
            raise Refused("part of a table")
        if "table" in kinds and kinds[0] != "table" and kinds[-1] != "nl":
            raise Refused("part of a table")
        joined = "nl" in kinds and self.units[start - 1]["k"] in ("char", "atom")
        settings = [unit for unit in gone if unit["k"] == "nl"][-1:]
        del self.units[start:end]
        if joined and self.units[start]["k"] in ("char", "atom", "nl"):
            unit = self.units[self._end_of(start)]
            other = self.rng.choice([unit, settings[0]])
            unit["p"], unit["bullet"] = copy.deepcopy((other["p"], other["bullet"]))

    def _paragraphs_in(self, range):
        at = self._start_of(range["startIndex"])
        while at < range["endIndex"]:
            if self.units[at]["k"] in ("char", "atom", "nl"):
                end = self._end_of(at)
                yield at, end
                at = end + 1
            else:
                at += 1

    @staticmethod
    def _set(old, new, fields):
        for field in fields.split(","):
            old.pop(field, None)
            if field in new:
                old[field] = copy.deepcopy(new[field])
        if set(new) - set(fields.split(",")):
            raise Refused("a value without its field")

    def _updateTextStyle(self, textStyle, fields, range):
        for unit in self.units[range["startIndex"] : range["endIndex"]]:
            if unit["k"] in ("char", "atom"):
                self._set(unit["style"], textStyle, fields)

    def _updateParagraphStyle(self, paragraphStyle, fields, range):
        for _, end in self._paragraphs_in(range):
            self._set(self.units[end]["p"], paragraphStyle, fields)

    def _deleteParagraphBullets(self, range):
        for _, end in self._paragraphs_in(range):
            if self.units[end]["bullet"]:
                self.units[end]["bullet"] = None
                self.units[end]["p"]["indentStart"] = {"magnitude": 36}

    def _createParagraphBullets(self, range, bulletPreset):
        paras = list(self._paragraphs_in(range))
        before = paras[0][0] - 1
        above = self.units[before].get("bullet") if self.units[before]["k"] == "nl" else None
        name = above and above["listId"]
        if self.presets.get(name) != bulletPreset:
            name = self.new_list(bulletPreset)
        for start, end in reversed(paras):
            level = 0
            while self.units[start + level].get("ch") == "\t":
                level += 1
            self.units[end]["bullet"] = {"listId": name, "nestingLevel": level}
            self.units[end]["p"]["indentStart"] = {"magnitude": 36 * (level + 1)}
            del self.units[start : start + level]

    def _cells(self, where):
        """Where each cell of a table starts, by row, and the index after the table's last cell."""
        at = where["tableStartLocation"]["index"]
        if self.units[at]["k"] != "table":
            raise Refused("no table there")
        rows, at = [], at + 1
        while self.units[at]["k"] != "end":
            if self.units[at]["k"] == "row":
                rows.append([at])
            elif self.units[at]["k"] == "cell":
                rows[-1].append(at)
            at += 1
        return rows, at

    @staticmethod
    def _blank():
        return [{"k": "cell"}, *Doc().end().units[1:]]

    def _insertTableRow(self, tableCellLocation, insertBelow):
        rows, end = self._cells(tableCellLocation)
        n = tableCellLocation["rowIndex"] + insertBelow
        if tableCellLocation["rowIndex"] >= len(rows):
            raise Refused("no such row")
        at = rows[n][0] if n < len(rows) else end
        self.units[at:at] = [{"k": "row"}] + [u for _ in rows[0][1:] for u in self._blank()]

    def _insertTableColumn(self, tableCellLocation, insertRight):
        rows, end = self._cells(tableCellLocation)
        n = tableCellLocation["columnIndex"] + insertRight
        if tableCellLocation["columnIndex"] >= len(rows[0]) - 1:
            raise Refused("no such column")
        for r in reversed(range(len(rows))):
            after = rows[r + 1][0] if r + 1 < len(rows) else end
            at = rows[r][1 + n] if 1 + n < len(rows[r]) else after
            self.units[at:at] = self._blank()

    def _deleteTableRow(self, tableCellLocation):
        rows, end = self._cells(tableCellLocation)
        n = tableCellLocation["rowIndex"]
        del self.units[rows[n][0] : rows[n + 1][0] if n + 1 < len(rows) else end]

    def _deleteTableColumn(self, tableCellLocation):
        rows, end = self._cells(tableCellLocation)
        n = tableCellLocation["columnIndex"] + 1
        for r in reversed(range(len(rows))):
            after = rows[r + 1][0] if r + 1 < len(rows) else end
            del self.units[rows[r][n] : rows[r][n + 1] if n + 1 < len(rows[r]) else after]

    def _insertTable(self, rows, columns, location):
        at = location["index"]
        end = copy.deepcopy(self.units[self._end_of(at)])
        row = [{"k": "row"}] + [u for _ in range(columns) for u in self._blank()]
        table = [
            {"k": "table"},
            *(u for _ in range(rows) for u in copy.deepcopy(row)),
            {"k": "end"},
        ]
        self.units[at:at] = [end, *table]
