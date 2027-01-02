# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Tests for the reader of text in pictures (`pm_ocr.py`).

The steps between the models are tested on shapes made here and need only numpy and Pillow. The
reading itself is tested on `pictures/`, eight made-up ones with known text (`texts.json`): a photo
at an angle, a tilted scan, a screenshot, small print, a sign and a page upside down, in English,
German, Chinese and Hindi. That needs the optional component (`requirements-ocr.lock`), and the one
in Hindi a model PM fetches itself; each is skipped where its models aren't, unless PM_REQUIRE_OCR
is 1 (CI installs the component; Hindi is always skipped without its model).

Run: `python sidecar/test_pm_ocr.py` (or `just sidecar-test`).
"""

import importlib
import importlib.util
import json
import os
import unittest
from unittest import mock

import pm_sidecar as S

_HAS_ARRAYS = all(importlib.util.find_spec(name) for name in ("numpy", "PIL"))
# It needs numpy to be loaded at all.
pm_ocr = importlib.import_module("pm_ocr") if _HAS_ARRAYS else None
_REQUIRED = os.environ.get("PM_REQUIRE_OCR") == "1"
_HAS_MODELS = (
    _HAS_ARRAYS and pm_ocr.models_dir() is not None and importlib.util.find_spec("onnxruntime")
)
_PICTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pictures")


def _unlike(one, other):
    """How many letters have to change to make one of the other."""
    row = list(range(len(other) + 1))
    for i, a in enumerate(one, 1):
        before, row[0] = row[0], i
        for j, b in enumerate(other, 1):
            before, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, before + (a != b))
    return row[-1]


@unittest.skipUnless(_HAS_ARRAYS, "numpy/Pillow not installed")
class StepsTest(unittest.TestCase):
    """What lies between the models."""

    def _sure(self, height=200, width=320, *rectangles):
        import numpy as np

        sure = np.zeros((height, width), dtype=np.float32)
        for left, top, right, bottom in rectangles:
            sure[top:bottom, left:right] = 0.9
        return sure

    def test_spots_are_what_hangs_together(self):
        import numpy as np

        mask = np.array(
            [
                [1, 1, 0, 0, 0, 1],
                [0, 0, 1, 0, 0, 1],  # touches the first at a corner
                [0, 0, 0, 0, 0, 1],
                [1, 0, 1, 0, 0, 0],
                [1, 1, 1, 0, 0, 1],  # a cup: two strips above, one below
            ],
            dtype=bool,
        )
        spots = [{(int(x), int(y)) for x, y in spot} for spot in pm_ocr._spots(mask)]
        self.assertCountEqual(
            spots,
            [
                {(0, 0), (1, 0), (2, 1)},
                {(5, 0), (5, 1), (5, 2)},
                {(0, 3), (2, 3), (0, 4), (2, 4)},
                {(5, 4)},
            ],
        )
        self.assertEqual(pm_ocr._spots(np.zeros((3, 3), dtype=bool)), [])

    def test_a_chain_of_any_shape_is_one_spot(self):
        # A spiral: its strips are only joined a long way round.
        import numpy as np

        mask = np.zeros((41, 41), dtype=bool)
        x = y = 0
        dx, dy, length = 1, 0, 40
        mask[0, 0] = True
        while length > 0:
            for _ in range(length):
                x, y = x + dx, y + dy
                mask[y, x] = True
            dx, dy = -dy, dx
            if dy == 0 or length == 40:
                length -= 2
        self.assertEqual(len(pm_ocr._spots(mask)), 1)

    def test_the_tightest_box_follows_a_tilted_line(self):
        import numpy as np

        angle = np.radians(20)
        along, across = (
            np.array([np.cos(angle), np.sin(angle)]),
            np.array([-np.sin(angle), np.cos(angle)]),
        )
        points = [
            np.array([200, 200]) + a * along + b * across
            for a in range(-80, 81)
            for b in range(-10, 11)
        ]
        middle, axes, lengths = pm_ocr._tightest_box(np.round(points))
        self.assertTrue(np.allclose(middle, 200, atol=1))
        self.assertTrue(np.allclose(sorted(lengths), [20, 160], atol=2), lengths)
        long_side = axes[int(np.argmax(lengths))]
        self.assertGreater(abs(long_side @ along), 0.999)
        # One dot, and dots in a row, are boxes without a width.
        self.assertEqual(pm_ocr._tightest_box(np.array([[3, 4]]))[2].tolist(), [0, 0])
        self.assertEqual(min(pm_ocr._tightest_box(np.array([[3, 4], [9, 4]]))[2]), 0)

    def test_boxes_hold_the_whole_line_in_reading_order(self):
        import numpy as np

        # Two halves of one line, the right one a little higher, and a line below. The specks are
        # no text: one too small, one the model isn't sure of.
        sure = self._sure(200, 320, (180, 38, 300, 50), (20, 42, 120, 54), (20, 100, 220, 112))
        sure[150:152, 10:12] = 0.9
        sure[160:175, 100:200] = 0.35
        boxes = pm_ocr._boxes(sure, 640, 400)
        self.assertEqual([int(b[0][0] > 200) for b in boxes], [0, 1, 0])
        self.assertEqual([int(b[0][1] > 150) for b in boxes], [0, 0, 1])
        for box, (left, top, right, bottom) in zip(boxes, [(20, 42, 120, 54), (180, 38, 300, 50)]):
            self.assertLess(box[0][0], left * 2)
            self.assertLess(box[0][1], top * 2)
            self.assertGreater(box[2][0], right * 2 - 2)
            self.assertGreater(box[2][1], bottom * 2 - 2)
            self.assertTrue((box >= 0).all() and (box <= np.array([639, 399])).all())
        self.assertEqual(pm_ocr._boxes(self._sure(), 320, 200), [])

    def test_a_piece_is_cut_out_straight(self):
        import numpy as np
        from PIL import Image

        # Left half red, right half blue, turned by 30 degrees within a white picture.
        line = np.zeros((40, 200, 3), dtype=np.uint8)
        line[:, :100, 0] = line[:, 100:, 2] = 255
        picture = Image.new("RGB", (400, 400), "white")
        picture.paste(Image.fromarray(line), (100, 180))
        angle = np.radians(30)
        turned = picture.rotate(-30, Image.Resampling.BICUBIC)
        spin = np.array([[np.cos(angle), np.sin(angle)], [-np.sin(angle), np.cos(angle)]])
        corners = np.array([[100, 180], [300, 180], [300, 220], [100, 220]]) - 200
        piece = pm_ocr._cut_out(turned, corners @ spin + 200)
        self.assertLessEqual(abs(piece.shape[0] - 40) + abs(piece.shape[1] - 200), 2)
        self.assertGreater(piece[10:30, 10:90, 0].mean(), 250)
        self.assertGreater(piece[10:30, 110:190, 2].mean(), 250)
        self.assertLess(piece[10:30, 10:90, 2].mean(), 5)
        # A line that runs down the picture is laid on its side.
        down = pm_ocr._cut_out(picture, np.array([[100, 50], [120, 50], [120, 250], [100, 250]]))
        self.assertEqual(down.shape, (20, 200, 3))

    def test_no_picture_grows_without_end(self):
        # A strip of dots scaled until its short side can be read would be one of gigabytes.
        import numpy as np

        for height, width in [(3, 3000), (3000, 3), (1, 1), (20_000, 2), (4000, 3000), (40, 1100)]:
            seen = []
            reader = pm_ocr.Reader.__new__(pm_ocr.Reader)
            reader._find = reader._turn = None
            reader._lines = mock.Mock(read=lambda pieces: [])

            def run(_model, batch, seen=seen):
                seen.append(batch.shape)
                return np.zeros((1, 1, *batch.shape[2:]), dtype=np.float32)

            with mock.patch.object(pm_ocr, "_run", run):
                self.assertEqual(reader.read(np.zeros((height, width, 3), dtype=np.uint8)), [])
            ((_, _, down, across),) = seen
            self.assertLessEqual(down * across, 9_000_000, (height, width))
            self.assertEqual((down % 32, across % 32), (0, 0))


class PicturesTest(unittest.TestCase):
    """Made-up pictures with known text. The reader with OpenCV left 0.6 of 100 letters wrong at
    most, and 2.1 in Hindi; this one 0.3 and 3.9. The limits leave room for another computer."""

    @classmethod
    def setUpClass(cls):
        if not (_HAS_MODELS and _HAS_ARRAYS):
            if _REQUIRED:
                raise AssertionError("PM_REQUIRE_OCR is set and the component isn't installed")
            raise unittest.SkipTest("the component for text in photos isn't installed")
        with open(os.path.join(_PICTURES, "texts.json"), encoding="utf-8") as f:
            cls.texts = json.load(f)

    def _wrong(self, name):
        """Of 100 letters in a picture, how many are wrong."""
        read = S.do_analyze_image({"path": os.path.join(_PICTURES, name), "run_ocr": True})
        self.assertTrue(read["ocr_ran"])
        found = ["".join(line.split()) for line in read["ocr_text"].split("\n")]
        wrong = letters = 0
        for line in self.texts[name]:
            line = "".join(line.split())
            letters += len(line)
            wrong += min([len(line), *(_unlike(line, other) for other in found)])
        return 100 * wrong / letters

    def test_english_german_and_chinese_are_read(self):
        for name in self.texts:
            if not name.endswith("-hi.jpg"):
                with self.subTest(name):
                    self.assertLessEqual(self._wrong(name), 1)

    def test_hindi_is_read(self):
        if not S._hindi_ocr_is_here():
            self.skipTest("the model for Hindi isn't in PM_MODELS_DIR")
        self.assertLessEqual(self._wrong("photo-hi.jpg"), 5)


if __name__ == "__main__":
    unittest.main()
