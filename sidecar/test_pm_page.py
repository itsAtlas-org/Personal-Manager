# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Tests for the order a scanned page is read in (`pm_page.py`), on lines placed here by hand. Needs
nothing but Python.

Run: `python sidecar/test_pm_page.py` (or `just sidecar-test`).
"""

import math
import random
import time
import unittest

import pm_page

_LETTER = 11
_HEIGHT = 24


def _box(left, top, text, width=None, height=_HEIGHT, tilt=0.0):
    """A line's corners, as `pm_ocr` gives them, on a page turned by `tilt` degrees."""
    right = left + (width or len(text) * _LETTER)
    cos, sin = math.cos(math.radians(tilt)), math.sin(math.radians(tilt))
    corners = [(left, top), (right, top), (right, top + height), (left, top + height)]
    return [[x * cos - y * sin, x * sin + y * cos] for x, y in corners]


def _read(placed, tilt=0.0):
    placed = list(placed)
    random.Random(1).shuffle(placed)
    return pm_page.in_order(
        [_box(left, top, text, tilt=tilt) for left, top, text in placed],
        [text for _, _, text in placed],
    )


def _column(left, top, *lines, step=30):
    return [(left, top + n * step, line) for n, line in enumerate(lines)]


LEFT = (
    "The meeting room stays closed",
    "until the painters are done",
    "in the middle of May, and",
    "the small one is open.",
)
RIGHT = (
    "Members who keep a canoe here",
    "over the winter should tell us",
    "before the first of October,",
    "or by letter.",
)


class ColumnsTest(unittest.TestCase):
    def test_columns_are_read_one_after_the_other(self):
        title = "A title that goes from one side of the page right to the other one"
        for offset in (0, 13):
            for tilt in (0, 1.5, -1.5):
                page = [
                    (50, 20, title),
                    *_column(50, 80, *LEFT),
                    *_column(420, 80 + offset, *RIGHT),
                ]
                with self.subTest(offset=offset, tilt=tilt):
                    self.assertEqual(_read(page, tilt), "\n".join([title, *LEFT, *RIGHT]))

    def test_a_short_line_above_three_columns_does_not_hide_the_first_gap(self):
        above = "This line ends over the second column"
        page = [
            (50, 20, above),
            *_column(50, 80, *LEFT),
            *_column(390, 80, *RIGHT),
            *_column(750, 80, *LEFT),
        ]
        self.assertEqual(_read(page), "\n".join([above, *LEFT, *RIGHT, *LEFT]))

    def test_words_beside_each_other_stay_on_one_line(self):
        page = [
            (50, 20, "Customer number"),
            (400, 22, "88-2041"),
            (50, 60, "Total to pay"),
            (400, 58, "1204.50"),
        ]
        self.assertEqual(_read(page), "Customer number 88-2041\nTotal to pay 1204.50")


class TablesInColumnsTest(unittest.TestCase):
    """Two columns of the page, each with a table of its own over its text."""

    def _table(self, left, top, name):
        rows = [(name, "2025", "2026"), ("Members", "412", "430"), ("Boats", "38", "41")]
        return [
            (left + shift, top + n * 32, cell)
            for n, row in enumerate(rows)
            for shift, cell in zip((0, 170, 260), row)
        ]

    def _markdown(self, name):
        rows = [f"| {name} | 2025 | 2026 |", "| --- | --- | --- |", "| Members | 412 | 430 |"]
        return "\n".join([*rows, "| Boats | 38 | 41 |"])

    def test_each_half_of_the_page_is_read_to_its_end(self):
        page = [
            *self._table(50, 60, "Harbour"),
            *_column(50, 180, *LEFT),
            *self._table(440, 67, "River"),
            *_column(440, 187, *RIGHT),
        ]
        whole = [self._markdown("Harbour"), *LEFT, "", self._markdown("River"), *RIGHT]
        self.assertEqual(_read(page).replace("\n\n", "\n"), "\n".join(whole).replace("\n\n", "\n"))

    def test_a_table_across_the_page_is_not_cut_where_the_columns_are(self):
        across = [
            ("Item", "Ordered", "Price"),
            *((f"Rope {n}", f"{n}0", f"{n}.50") for n in range(1, 5)),
        ]
        page = [
            *_column(50, 60, *LEFT),
            *_column(440, 60, *RIGHT),
            *(
                (left, 220 + n * 32, cell)
                for n, row in enumerate(across)
                for left, cell in zip((50, 520, 700), row)
            ),
        ]
        out = _read(page)
        self.assertTrue(out.startswith("\n".join([*LEFT, *RIGHT])), out)
        self.assertIn("| Rope 4 | 40 | 4.50 |", out)


class TablesTest(unittest.TestCase):
    HEAD = [(50, 100, "Item"), (350, 100, "Supplier"), (600, 100, "Price")]

    def _rows(self, *rows, top=140, step=40):
        return [
            (left, top + n * step, cell)
            for n, row in enumerate(rows)
            for left, cell in zip((50, 350, 600), row)
            if cell
        ]

    def test_each_cell_stands_under_the_name_of_its_column(self):
        rows = [
            ("Bread rolls", "Nordlicht", "4.50"),
            ("Ladder", "", "60.90"),
            ("Coffee", "Dunbar", "7.25"),
        ]
        before, after = (
            "What the boat club has ordered this spring:",
            "All prices are in pounds, with tax.",
        )
        page = [(50, 40, before), *self.HEAD, *self._rows(*rows), (50, 280, after)]
        table = (
            "| Item | Supplier | Price |\n| --- | --- | --- |\n| Bread rolls | Nordlicht | 4.50 |\n"
            "| Ladder |  | 60.90 |\n| Coffee | Dunbar | 7.25 |"
        )
        for tilt in (0, 1.5):
            self.assertEqual(_read(page, tilt), f"{before}\n\n{table}\n\n{after}")

    def test_a_cell_of_two_lines_is_one_cell(self):
        rows = [
            ("Hose with a brass", "Nordlicht", "4.50"),
            ("Ladder", "Dunbar", "60.90"),
            ("Coffee", "Dunbar", "7.25"),
        ]
        for middle in (0, 13):  # its neighbours beside the first line, or between the two
            page = [
                *self.HEAD,
                *(
                    (left, top + (middle if left > 50 else 0), t)
                    for left, top, t in self._rows(*rows[:1])
                ),
                (50, 166, "nozzle"),
                *self._rows(*rows[1:], top=215, step=50),
            ]
            with self.subTest(middle=middle):
                self.assertIn(
                    "| Hose with a brass nozzle | Nordlicht | 4.50 |\n| Ladder |", _read(page)
                )

    def test_names_the_reader_ran_together_go_to_their_columns(self):
        rows = [(f"Item {n}", "Nordlicht", f"{n}.50") for n in range(1, 7)]
        page = [(left, top, t) for left, top, t in self._rows(*rows)]
        boxes = [_box(*spot) for spot in page] + [
            _box(50, 100, "Item"),
            _box(345, 100, "", width=310),
        ]
        text = pm_page.in_order(boxes, [t for _, _, t in page] + ["Item", "Supplier Price"])
        self.assertTrue(text.startswith("| Item | Supplier | Price |"), text)

    def test_a_table_beside_a_column_of_text_is_read_on_its_own(self):
        text = [f"Line {n} of the text that stands beside it, without an end" for n in range(8)]
        rows = [("Bread", "4.50", "4.20"), ("Ladder", "60.90", "58.00"), ("Coffee", "7.25", "7.10")]
        cells = [("Item", "2026", "2025"), *rows, ("Paint", "9.00", "8.80")]
        page = [
            (50 + 130 * m, 110 + 30 * n, c)
            for n, row in enumerate(cells)
            for m, c in enumerate(row)
        ]
        out = _read([*page, *_column(460, 70, *text)])
        self.assertIn("| Item | 2026 | 2025 |\n| --- | --- | --- |\n| Bread | 4.50 | 4.20 |", out)
        self.assertIn("\n".join(text), out)

    def test_long_names_in_the_first_column_are_not_taken_for_text(self):
        names = [f"Loans that are due after {n} years, in all ......" for n in range(1, 7)]
        page = [
            (left, 80 + 40 * n, c)
            for n, name in enumerate(names)
            for left, c in ((50, name), (680, f"{n}1.5"), (800, f"{n}7.2"))
        ]
        self.assertIn(f"| {names[3]} | 31.5 | 37.2 |", _read(page))

    def test_a_bar_in_a_cell_does_not_make_a_column(self):
        rows = [("a | b", "Nordlicht", "1"), ("c", "Dunbar", "2"), ("d", "Dunbar", "3")]
        self.assertIn("| a / b | Nordlicht | 1 |", _read([*self.HEAD, *self._rows(*rows)]))


class AnyPageTest(unittest.TestCase):
    def test_every_piece_comes_out_whatever_the_page(self):
        for seed in range(60):
            r = random.Random(seed)
            placed = [
                (
                    r.choice([50, 300, 550, r.randrange(900)]),
                    r.randrange(40) * 22,
                    f"w{n}" * r.randrange(1, 9),
                )
                for n in range(r.randrange(1, 60))
            ]
            out = _read(placed, tilt=r.uniform(-2, 2))
            words = sorted(out.replace("|", " ").replace("---", " ").split())
            self.assertEqual(words, sorted(text for _, _, text in placed), seed)

    def test_boxes_without_a_size_are_no_trouble(self):
        self.assertEqual(pm_page.in_order([], []), "")
        self.assertEqual(
            pm_page.in_order([[[5, 5]] * 4] * 3, ["a", "b", "c"]).split(), ["a", "b", "c"]
        )

    def test_a_page_full_of_specks_is_over_soon(self):
        r = random.Random(1)
        for many in (400, pm_page._MOST_PIECES + 1):
            boxes = [
                _box(r.random() * 1100, r.random() * 2400, "", width=9, height=6)
                for _ in range(many)
            ]
            start = time.monotonic()
            pm_page.in_order(boxes, ["x"] * many)
            self.assertLess(time.monotonic() - start, 10)


if __name__ == "__main__":
    unittest.main()
