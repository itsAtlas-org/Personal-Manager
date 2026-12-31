# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Tests for the speech worker: the session logic and the stdio protocol.

They run on the standard library alone, with a pretend engine in place of sherpa-onnx, so they say
nothing about how well speech is recognised. "Try it on this computer" in PM is the check for that.
One test loads the real engine's libraries, and is skipped where it isn't installed, unless
`PM_REQUIRE_SPEECH=1` makes that a failure: CI sets it in a venv built from requirements-voice.lock.

Run: `python sidecar/test_pm_voice.py` (or `just sidecar-test`).
"""

import base64
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import types
import unittest
from unittest import mock

import pm_voice as V

LOUD = 16384  # one word per 100 ms of it, to the pretend engine


class _Stream:
    def __init__(self):
        self.options = {}
        self.samples = []
        self.ended = False
        self.words = 0
        self.quiet = 0.0
        self.now = self.began = 0.0
        self.times = []

    def set_option(self, key, value):
        self.options[key] = value

    def accept_waveform(self, rate, samples):
        assert rate == V.SAMPLE_RATE
        self.samples.extend(samples)

    def input_finished(self):
        self.ended = True


class _Recognizer:
    """Hears a word in every 100 ms that isn't silent, and closes at the pause it was built with."""

    built = []

    def __init__(self, **options):
        self.options = options
        self.resets = 0
        self.streams = []

    @classmethod
    def from_transducer(cls, **options):
        # The plain names, found from where the worker is now.
        for part in ("encoder", "decoder", "joiner", "tokens"):
            assert options[part] == os.path.basename(options[part])
            assert os.path.isfile(options[part])
        cls.built.append(cls(**options))
        return cls.built[-1]

    def create_stream(self):
        self.streams.append(_Stream())
        return self.streams[-1]

    def is_ready(self, stream):
        return len(stream.samples) >= 1600

    def decode_stream(self, stream):
        piece, stream.samples = stream.samples[:1600], stream.samples[1600:]
        stream.now += 0.1
        if any(piece):
            stream.words += 1
            stream.times.append(stream.now - stream.began)
            stream.quiet = 0.0
        else:
            stream.quiet += 0.1

    def get_result_all(self, stream):
        """Two tokens a word, as a real model has them, their times counted from the last reset."""
        words = range(1, stream.words + 1)
        return types.SimpleNamespace(
            text="".join(f" w{n}. " for n in words),
            tokens=[t for n in words for t in (f" w{n}", ".")],
            timestamps=[t for t in stream.times for _ in range(2)],
            start_time=stream.began,
        )

    def is_endpoint(self, stream):
        rule = "rule2" if stream.words else "rule1"
        return stream.quiet >= self.options[f"{rule}_min_trailing_silence"] - 1e-6

    def reset(self, stream):
        self.resets += 1
        stream.words, stream.quiet = 0, 0.0
        stream.began, stream.times = stream.now, []


def sound(*parts):
    """`(seconds, level)` pieces as the base64 the worker takes."""
    raw = b"".join(
        int(level).to_bytes(2, "little", signed=True) * round(seconds * V.SAMPLE_RATE)
        for seconds, level in parts
    )
    return base64.b64encode(raw).decode()


class _Case(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        for model in ("one", "two"):
            os.mkdir(os.path.join(folder.name, model))
            for names in V.MODEL_FILES.values():
                # The second has its small part under the other name.
                name = names[-1] if model == "two" else names[0]
                with open(os.path.join(folder.name, model, name), "wb") as f:
                    f.write(b"x")
        self.models = folder.name
        engine = types.ModuleType("sherpa_onnx")
        engine.OnlineRecognizer = _Recognizer
        _Recognizer.built = []
        for patch in (
            mock.patch.dict(sys.modules, {"sherpa_onnx": engine}),
            mock.patch.dict(os.environ, {"PM_MODELS_DIR": folder.name}),
            mock.patch.multiple(V, _recognizer=None, _loaded=None, _sessions={}),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def call(self, method, **params):
        return V.answer(json.dumps({"id": 7, "method": method, "params": params}))

    def ok(self, method, **params):
        reply = self.call(method, **params)
        self.assertTrue(reply["ok"], reply)
        return reply["result"]

    def start(self, session=1, model="one", language="auto"):
        return self.ok("start", session=session, model=model, threads=2, language=language)


class Sessions(_Case):
    def test_words_come_while_speaking_and_a_pause_closes_the_passage(self):
        self.start()
        first = self.ok("feed", session=1, audio=sound((0.2, LOUD)))
        self.assertEqual(first["done"], [])
        self.assertEqual(first["text"], "w1. w2.")
        # The pause is inside this piece: what was said before it is closed, what comes after isn't.
        more = self.ok("feed", session=1, audio=sound((0.1, LOUD), (1.3, 0), (0.1, LOUD)))
        self.assertEqual([d["text"] for d in more["done"]], ["w1. w2. w3."])
        self.assertEqual(more["text"], "w1.")
        end = self.ok("finish", session=1)
        self.assertEqual([d["text"] for d in end["done"]], ["w1."])
        self.assertEqual(end["text"], "")

    def test_times_count_the_callers_sound_and_not_the_silence_pm_adds(self):
        self.start()
        said = self.ok("feed", session=1, audio=sound((2.0, 0), (0.5, LOUD), (1.3, 0)))["done"]
        self.assertEqual(len(said), 1)
        self.assertAlmostEqual(said[0]["start"], 2.1)
        self.assertAlmostEqual(said[0]["end"], 3.7)

    def test_a_session_starts_with_silence_and_closing_starts_afresh(self):
        self.start()
        stream = _Recognizer.built[0].streams[0]
        self.assertAlmostEqual(stream.quiet, V.LEAD_SECONDS)
        self.ok("feed", session=1, audio=sound((0.1, LOUD), (1.2, 0)))
        self.assertEqual(_Recognizer.built[0].resets, 1)
        self.assertNotIn("keep_encoder_states", stream.options)

    def test_silence_alone_gives_no_passage(self):
        self.start()
        nothing = {"done": [], "text": "", "words": []}
        self.assertEqual(self.ok("feed", session=1, audio=sound((25, 0))), nothing)
        self.assertEqual(self.ok("finish", session=1), nothing)

    def test_each_word_has_the_time_it_was_said(self):
        self.start()
        heard = self.ok(
            "feed", session=1, audio=sound((2.0, 0), (0.2, LOUD), (1.3, 0), (0.1, LOUD))
        )
        # Half a second of silence before the sound is taken off, and what the model is late.
        self.assertEqual(heard["done"][0]["words"], [["w1.", 1.95], [" w2.", 2.05]])
        self.assertEqual(heard["words"], [["w1.", 3.45]])
        for passage in (heard["done"][0], heard):
            self.assertEqual("".join(w for w, _ in passage["words"]), passage["text"])

    def test_words_are_put_together_from_tokens(self):
        def words(text, tokens, times, start=0.65):
            return V.words_of(
                types.SimpleNamespace(text=text, tokens=tokens, timestamps=times, start_time=start)
            )

        self.assertEqual(
            words(" Good  morn ing.", [" Go", "od", " morn", " ing", "."], [1, 2, 3, 4, 5]),
            [["Good", 1.0], [" morn", 3.0], [" ing.", 4.0]],
        )
        # No spaces: a piece for each token, and a mark stays with the one before.
        self.assertEqual(
            words(" 今天很好。 OK", [" 今天", "很", "好", "。", " OK"], [1, 2, 3, 4, 5]),
            [["今天", 1.0], ["很", 2.0], ["好。", 3.0], ["OK", 5.0]],
        )
        # A model that puts a space after them too.
        self.assertEqual(
            words(
                "好， 是 Monday， OK. 行",
                ["好", "，", " 是", " Monday", "，", " OK", ".", " 行"],
                range(8),
            ),
            [["好，", 0], ["是", 2], [" Monday，", 3], ["OK.", 5], [" 行", 7]],
        )
        # A time more than there are tokens, and tokens that don't add up to the text.
        self.assertEqual(words("a b", ["a", " b"], [1, 2, 3]), [["a", 1.0], [" b", 2.0]])
        self.assertEqual(words("a bc d", ["a"], [1]), [["a", 1.0], [" bc", 1.0], [" d", 1.0]])
        self.assertEqual(words("a", [], []), [["a", 0.0]])
        self.assertEqual(words("a", ["a"], [0], start=0.0), [["a", 0.0]], "never before the start")
        self.assertEqual(words("  ", [], []), [])

    def test_two_sessions_do_not_mix(self):
        self.start(1)
        self.start(2)
        self.ok("feed", session=1, audio=sound((0.3, LOUD)))
        self.assertEqual(self.ok("feed", session=2, audio=sound((0.1, LOUD)))["text"], "w1.")
        self.assertEqual(self.ok("finish", session=1)["done"][0]["text"], "w1. w2. w3.")
        self.assertEqual(self.ok("feed", session=2, audio=sound((0.1, LOUD)))["text"], "w1. w2.")

    def test_a_session_that_ended_says_so(self):
        for end in ("finish", "cancel"):
            self.start()
            self.ok(end, session=1)
            reply = self.call("feed", session=1, audio=sound((0.1, LOUD)))
            self.assertEqual(reply["error_kind"], "no_session")
        self.ok("cancel", session=1)  # twice is not an error

    def test_only_so_many_sessions_at_once(self):
        for n in range(V.MAX_SESSIONS):
            self.start(n)
        reply = self.call("start", session="more", model="one", threads=2)
        self.assertFalse(reply["ok"])
        self.start(0)  # starting one again replaces it

    def test_the_language_is_the_streams_unless_it_is_to_be_worked_out(self):
        self.start(1, language="de-DE")
        self.start(2, language="auto")
        first, second = _Recognizer.built[0].streams
        self.assertEqual(first.options, {"language": "de-DE"})
        self.assertEqual(second.options, {})


class Models(_Case):
    def test_a_model_is_loaded_once_and_another_replaces_it(self):
        self.start()
        self.ok("load", model="one", threads=2)
        self.assertEqual(len(_Recognizer.built), 1)
        self.ok("load", model="two", threads=2)
        self.assertEqual(len(_Recognizer.built), 2)
        built = [r.options["decoder"] for r in _Recognizer.built]
        self.assertEqual(built, ["decoder.int8.onnx", "decoder.onnx"])
        reply = self.call("feed", session=1, audio=sound((0.1, LOUD)))
        self.assertEqual(reply["error_kind"], "no_session")

    def test_only_a_whole_model_in_the_models_folder_is_opened(self):
        for model in ("three", "../one", "", ".", None, os.path.join(self.models, "one")):
            self.assertEqual(self.call("load", model=model)["error_kind"], "no_model", model)
        os.truncate(os.path.join(self.models, "one", "tokens.txt"), 0)
        self.assertEqual(self.call("load", model="one")["error_kind"], "no_model")
        self.assertEqual(_Recognizer.built, [])

    def test_a_pause_and_not_length_closes_a_passage(self):
        self.ok("load", model="one", threads=99)
        options = _Recognizer.built[0].options
        self.assertEqual(options["rule2_min_trailing_silence"], V.PAUSE_SECONDS)
        self.assertGreater(options["rule3_min_utterance_length"], 1e6)
        self.assertEqual(options["num_threads"], 8)


@unittest.skipUnless(
    os.environ.get("PM_REQUIRE_SPEECH") == "1" or importlib.util.find_spec("sherpa_onnx"),
    "the speech engine isn't installed here",
)
class RealEngine(unittest.TestCase):
    def test_the_engine_loads_and_has_what_the_worker_calls(self):
        script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pm_voice.py")
        done = subprocess.run(
            [sys.executable, script],
            input='{"id": 1, "method": "worker_selftest"}\n{"id": 2, "method": "stats"}\n',
            capture_output=True,
            text=True,
            timeout=120,
        )
        replies = [json.loads(line) for line in done.stdout.splitlines()]
        self.assertEqual([r["ok"] for r in replies], [True, True], done.stderr)
        self.assertGreater(replies[1]["result"]["peak_bytes"], 1_000_000)

        import sherpa_onnx

        for name in ("create_stream", "is_ready", "decode_stream", "get_result_all", "is_endpoint"):
            self.assertTrue(callable(getattr(sherpa_onnx.OnlineRecognizer, name)), name)
        self.assertTrue(callable(sherpa_onnx.OnlineRecognizer.reset))


class Protocol(_Case):
    def test_bad_requests_are_answered(self):
        self.start()
        for audio in ("not base64!", base64.b64encode(b"odd").decode()):
            self.assertFalse(self.call("feed", session=1, audio=audio)["ok"])
        self.assertFalse(self.call("fly")["ok"])
        self.assertFalse(V.answer("{")["ok"])
        self.assertEqual(self.ok("feed", session=1, audio=sound((0.1, LOUD)))["text"], "w1.")

    def test_stats_have_the_processor_time_and_the_memory(self):
        stats = self.ok("stats")
        self.assertGreater(stats["cpu_seconds"], 0)
        self.assertGreater(stats["peak_bytes"], 1_000_000)

    def test_the_real_process_answers_and_a_release_has_no_probes(self):
        script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pm_voice.py")
        env = {k: v for k, v in os.environ.items() if k != "PM_SIDECAR_DEV"}
        env["PM_SIDECAR_MAX_LINE_CHARS"] = "200"
        lines = [
            json.dumps({"id": 1, "method": "ping"}),
            "",
            "x" * 300,
            json.dumps({"id": 2, "method": "net_selftest"}),
            json.dumps({"id": 3, "method": "fs_probe", "params": {"probe_path": script}}),
        ]
        done = subprocess.run(
            [sys.executable, script],
            input="\n".join(lines) + "\n",
            capture_output=True,
            text=True,
            env=env,
            timeout=60,
        )
        replies = [json.loads(line) for line in done.stdout.splitlines()]
        self.assertEqual([r["id"] for r in replies], [1, 2, 3])
        self.assertEqual([r["ok"] for r in replies], [True, False, False])

    def test_the_probes_are_there_in_a_development_build(self):
        script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pm_voice.py")
        request = {"id": 1, "method": "fs_probe", "params": {"probe_path": script}}
        done = subprocess.run(
            [sys.executable, script],
            input=json.dumps(request) + "\n",
            capture_output=True,
            text=True,
            env={**os.environ, "PM_SIDECAR_DEV": "1"},
            timeout=60,
        )
        self.assertFalse(json.loads(done.stdout)["result"]["denied"])


if __name__ == "__main__":
    unittest.main()
