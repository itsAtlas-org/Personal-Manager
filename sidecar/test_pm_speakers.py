# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Tests for telling a meeting's voices apart (`pm_speakers.py`), with a pretend model.

They hold down what the model is given and what comes back: every 80 ms of the recording once, in
order, however the sound is cut; a memory that never grows past its size and keeps each voice; and
nothing left of a recording that is over. How well real voices are told apart was measured on public
recordings of meetings, which aren't here.

They need NumPy, so they are skipped on a plain Python and run under `PM_REQUIRE_FASTEMBED=1`
(`test_pm_sidecar.py` says how).

Run: `python sidecar/test_pm_speakers.py` (or `just sidecar-test`).
"""

import base64
import importlib.util
import json
import os
import sys
import tempfile
import types
import unittest
from unittest import mock

_HAS_NUMPY = importlib.util.find_spec("numpy") is not None
if _HAS_NUMPY:
    import numpy as np
    import pm_sidecar as S
    import pm_speakers as V

FRAME = 1280  # samples in 80 ms
WIDTH = 8


def loud(voice):
    """The level at which the pretend model hears this voice."""
    return (voice + 1) * 2000


class _Session:
    """A frame's embedding is the level of its sound, and the voice of that level speaks."""

    def __init__(self, path, _options, providers):
        assert providers == ["CPUExecutionProvider"]
        self.is_step = "step" in os.path.basename(path)
        self.before = []

    def run(self, _names, given):
        if not self.is_step:
            # The filter that sharpens leaves 3 % of a steady level. The middle of the window is the
            # frame.
            sound = given["audio"][0] / 0.03
            frames = 1 + (len(sound) - 2 * V.HALF) // V.HOP
            level = [sound[V.HALF + n * V.HOP + V.HOP // 2] for n in range(frames)]
            return [np.asarray(level, dtype=np.float32)[None, :, None]]
        features, before = given["features"][0], given["cache_embeds"][0]
        assert len(features) % V.STEP == 0
        self.before.append(len(before))
        chunk = np.repeat(features.reshape(-1, V.STEP)[:, 4:5], WIDTH, axis=1)
        everything = np.concatenate([before, chunk])
        voice = np.rint(everything[:, 0] * 32768 / 2000).astype(int) - 1
        heard = np.full((len(everything), V.VOICES), 0.01, dtype=np.float32)
        for at, v in enumerate(voice):
            if v >= 0:
                heard[at, v] = 0.99
        return [chunk[None], None, heard[None]]


@unittest.skipUnless(
    _HAS_NUMPY or os.environ.get("PM_REQUIRE_FASTEMBED") == "1",
    "NumPy isn't installed",
)
class Speakers(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.model = os.path.join(folder.name, "speakers", "one", "int8")
        os.makedirs(self.model)
        for name in V.FILES:
            with open(os.path.join(self.model, name), "w") as f:
                json.dump({"silence_embed": [0.0] * WIDTH}, f)
        self.sessions = []

        def session(*args, **options):
            self.sessions.append(_Session(*args, **options))
            return self.sessions[-1]

        ort = types.ModuleType("onnxruntime")
        ort.SessionOptions = types.SimpleNamespace
        ort.InferenceSession = session
        for patch in (
            mock.patch.dict(sys.modules, {"onnxruntime": ort}),
            mock.patch.object(S, "_MODELS_DIR", folder.name),
            mock.patch.multiple(V, _session=None, _voices=None),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def sound(self, *turns):
        """`(voice, frames)`, with None for silence."""
        return np.concatenate(
            [np.full(n * FRAME, 0 if v is None else loud(v), dtype=np.int16) for v, n in turns]
        )

    def heard(self, sound, piece):
        """Who speaks in each frame, by way of the requests PM makes."""
        call = S.HANDLERS
        self.assertEqual(call["speakers_start"]({"session": 1, "model": "one"}), {})
        raw = b""
        for at in range(0, len(sound), piece):
            audio = base64.b64encode(sound[at : at + piece].astype("<i2").tobytes()).decode()
            raw += base64.b64decode(call["speakers_feed"]({"session": 1, "audio": audio})["heard"])
        raw += base64.b64decode(call["speakers_finish"]({"session": 1})["heard"])
        frames = np.frombuffer(raw, np.uint8).reshape(-1, V.VOICES)
        return [int(f.argmax()) if f.max() > 127 else None for f in frames]

    def test_every_moment_comes_back_once_however_the_sound_is_cut(self):
        turns = [(0, 100), (1, 200), (None, 50), (2, 400), (0, 90)]
        expected = [v for v, n in turns for _ in range(n)]
        for piece in (30 * V.SAMPLE_RATE, 7777, 10**9):
            heard = self.heard(self.sound(*turns), piece)
            self.assertEqual(len(heard), len(expected))
            # The first frame of a turn may still be the one before's: its window begins earlier.
            wrong = sum(a != b for a, b in zip(heard, expected))
            self.assertLessEqual(wrong, len(turns), piece)

    def test_a_short_recording_and_an_empty_one(self):
        self.assertEqual(self.heard(self.sound((3, 5)), 1000)[1:], [3] * 4)
        self.assertEqual(self.heard(np.zeros(0, np.int16), 1000), [])
        self.assertEqual(self.heard(np.zeros(FRAME - 1, np.int16), 1000), [])

    def test_the_memory_keeps_its_size_and_every_voice(self):
        # One who speaks once at the beginning, and then nobody hears from them for a quarter of an
        # hour.
        sound = self.sound((0, 60), *[(1 + n % 3, 200) for n in range(56)])
        V.start(1, V.folder_of(S._MODELS_DIR, "one"))
        voices = V._voices
        for at in range(0, len(sound), 30 * V.SAMPLE_RATE):
            voices.feed(sound[at : at + 30 * V.SAMPLE_RATE])
            self.assertLessEqual(len(voices._memory), V.MEMORY)
            self.assertLessEqual(len(voices._recent), V.CHUNK)
        self.assertTrue(voices._is_full)
        kept = voices._memory_heard.argmax(axis=1)[voices._memory_heard.max(axis=1) > 0.5]
        places = np.bincount(kept, minlength=V.VOICES)
        self.assertGreaterEqual(places[0], V.STRONG)
        self.assertEqual(list(kept), sorted(kept), "by voice")

    def test_nothing_is_left_of_a_recording_that_is_over(self):
        self.heard(self.sound((0, 10)), 5000)
        self.assertIsNone(V._voices)
        for method in ("speakers_feed", "speakers_finish"):
            self.assertEqual(S.HANDLERS[method]({"session": 1, "audio": ""}), {"gone": True})
        S.HANDLERS["speakers_start"]({"session": 2, "model": "one"})
        S.HANDLERS["speakers_cancel"]({"session": 1})
        self.assertIsNotNone(V._voices, "another's")
        S.HANDLERS["speakers_cancel"]({"session": 2})
        self.assertIsNone(V._voices)

    def test_only_a_whole_model_in_its_own_folder(self):
        os.remove(os.path.join(self.model, V.FILES[0]))
        for model in ("one", "two", "", None, "..", "../speakers/one"):
            with self.assertRaises(ValueError):
                S.HANDLERS["speakers_start"]({"session": 1, "model": model})


if __name__ == "__main__":
    unittest.main()
