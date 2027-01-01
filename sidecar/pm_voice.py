# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""PM speech worker: sound in and words out, or words in and sound out, on this computer.

A second long-lived helper process beside `pm_sidecar.py`, with a virtual environment of its own
(`requirements-voice.lock`). It is separate on purpose: words have to keep coming while the document
engine works through a folder, its memory (about 1 GB with a model loaded) goes back the moment it
is stopped, and the native code it loads never sits beside the code that parses documents.

It turns 16 kHz sound that Rust hands it into words with a streaming speech model (sherpa-onnx), and
with another one reads a sentence aloud, and nothing else. It never opens the microphone or a
loudspeaker, never writes a file, and never reaches the network: Rust downloads the models and runs
this process confined, like the document worker.

Protocol: newline-delimited JSON over stdio, the same as `pm_sidecar.py`. Methods:

    ping             {}                                    -> {"pong": true}
    worker_selftest  {}                                    -> {"ok": true}
    load             {model, threads}                      -> {"seconds"}
    start            {session, model, threads, language}   -> {}
    feed             {session, audio}                      -> {"done": [...], "text", "words"}
    finish           {session}                             -> the same, with nothing left to say
    cancel           {session}                             -> {}
    load_voice       {voice, kind, threads}                -> {"seconds"}
    say              {voice, kind, threads, speaker, speed, language, text} -> {"rate", "audio"}
    stats            {}                                    -> {"cpu_seconds", "peak_bytes"}

`audio` is base64 of 16-bit little-endian mono samples at 16 kHz. `done` holds the passages a pause
has closed, each `{"text", "start", "end", "words"}` in seconds since the session began, and they
never come again. `text` is the passage being spoken; it only grows until it is closed. `words` are
the text once more, in pieces that put together are exactly it, each `[piece, when it was said]`.
What `say` gives is base64 of 32-bit little-endian floats, one channel, `rate` of them a second.

The words are untrusted data: whatever was said, or played into the room, and whatever is read
aloud.
"""

import base64
import contextlib
import json
import os
import re
import sys
import time
import traceback
from array import array

# The same posture as pm_sidecar.py, and hard-assigned for the same reason (an inherited "0" must
# not win). sherpa-onnx carries an ONNX Runtime of its own, built without Microsoft's uploader
# (checked for 2.0.4 on Windows, macOS and Linux; check it again on every bump), so these are the
# second wall, not the first.
os.environ["ORT_DISABLE_TELEMETRY"] = "1"
os.environ["ORT_RUNNING_UNIT_TESTS"] = "1"
os.environ["DO_NOT_TRACK"] = "1"

SAMPLE_RATE = 16000

# A streaming model can swallow the first word when speech starts on the very first sample, so every
# session begins with this much silence (measured with Nemotron 3.5: "gold" came out as "cool"
# without it). It is taken off the times that are reported.
LEAD_SECONDS = 0.5
# The model looks a little ahead, so the last word needs some silence after it to come out.
TAIL_SECONDS = 0.8
# The model writes a word down a little after it was said (measured with Nemotron 3.5 on speech
# whose words have known times: 0.16 s on average). It is taken off the words' times.
LATE_SECONDS = 0.15
# How long a pause closes a passage. Closing starts the model afresh, which is what keeps it right
# over a long time: one endless stream lost the first word after a pause, and a stream whose memory
# was kept across the pause garbled it.
PAUSE_SECONDS = 1.2
# Effectively never: a passage is closed by a pause, not by how long it has gone on, because
# starting afresh in the middle of a word loses it.
NEVER = 1.0e9

# Dictation is one session. The meeting recorder may run beside it, and nothing needs more.
MAX_SESSIONS = 4

# What a model folder must hold, each under one of these names: a publisher leaves a small part as
# it was. Rust checks each file's size and SHA-256 when it downloads them.
MODEL_FILES = {
    "encoder": ("encoder.int8.onnx",),
    "decoder": ("decoder.int8.onnx", "decoder.onnx"),
    "joiner": ("joiner.int8.onnx",),
    "tokens": ("tokens.txt",),
}

# The same for a model that reads aloud, by its kind. The ones after the "," in a name go together.
VOICE_FILES = {
    "supertonic": {
        "duration_predictor": "duration_predictor.int8.onnx",
        "text_encoder": "text_encoder.int8.onnx",
        "vector_estimator": "vector_estimator.int8.onnx",
        "vocoder": "vocoder.int8.onnx",
        "tts_json": "tts.json",
        "unicode_indexer": "unicode_indexer.bin",
        "voice_style": "voice.bin",
    },
    "kokoro": {
        "model": "model.onnx",
        "voices": "voices.bin",
        "tokens": "tokens.txt",
        "lexicon": "lexicon-us-en.txt,lexicon-zh.txt",
        "rules": "date-zh.fst,number-zh.fst,phone-zh.fst",
    },
}
# A sentence, and a long one. Rust sends one at a time, so that the first can be heard while the
# next is made.
MAX_TEXT = 600
# How often Supertonic goes over the sound. With 2 the words slur, and 8 take half as long again and
# sound the same (measured by having Nemotron 3.5 write down what was said).
STEPS = 5


class NoSession(Exception):
    """The session isn't here: the worker was restarted, or the session has ended."""


class NoModel(Exception):
    """The model's files aren't all on this computer."""


class Session:
    """One stream of sound and the passages it has given so far."""

    def __init__(self, recognizer, language):
        self.recognizer = recognizer
        self.stream = recognizer.create_stream()
        if language and language != "auto":
            self.stream.set_option("language", language)
        self.samples = 0  # of the caller's sound, without the silence PM adds
        self.began = None  # when the passage being spoken had its first word
        self._push([0.0] * int(LEAD_SECONDS * SAMPLE_RATE))

    def _push(self, samples):
        self.stream.accept_waveform(SAMPLE_RATE, samples)
        while self.recognizer.is_ready(self.stream):
            self.recognizer.decode_stream(self.stream)

    def _now(self):
        return round(self.samples / SAMPLE_RATE, 2)

    def _words(self):
        """The passage being spoken, as `words_of` has it."""
        words = words_of(self.recognizer.get_result_all(self.stream))
        if words and self.began is None:
            self.began = self._now()
        return words

    def _passage(self, words):
        return {"text": joined(words), "start": self.began, "end": self._now(), "words": words}

    def _close(self, words, done):
        if words:
            done.append(self._passage(words))
        self.recognizer.reset(self.stream)
        self.began = None

    def feed(self, samples):
        """Take in a piece of sound. Returns the passages it closed and the one being spoken."""
        done = []
        words = []
        # In steps of 100 ms however much came at once, so that a pause inside a long piece (a
        # recording being caught up on) still closes its passage where the pause was.
        step = SAMPLE_RATE // 10
        for at in range(0, len(samples), step):
            piece = samples[at : at + step]
            self._push(piece)
            self.samples += len(piece)
            words = self._words()
            if self.recognizer.is_endpoint(self.stream):
                self._close(words, done)
                words = []
        return {"done": done, "text": joined(words), "words": words}

    def finish(self):
        """The sound has ended: the last words, all closed."""
        done = []
        self.stream.accept_waveform(SAMPLE_RATE, [0.0] * int(TAIL_SECONDS * SAMPLE_RATE))
        self.stream.input_finished()
        while self.recognizer.is_ready(self.stream):
            self.recognizer.decode_stream(self.stream)
        words = self._words()
        if words:
            done.append(self._passage(words))
        return {"done": done, "text": "", "words": []}


_recognizer = None
_loaded = None
_sessions = {}
_speaker = None
_speaks = None


# Scripts written without spaces between words, where every token is a piece of its own. (Hangul
# isn't here: Korean has spaces.)
UNSPACED = (
    (0x0E00, 0x0EFF),  # Thai, Lao
    (0x1000, 0x109F),  # Myanmar
    (0x1780, 0x17FF),  # Khmer
    (0x2E80, 0x312F),  # CJK radicals, kana, bopomofo
    (0x3190, 0xA4CF),  # Han and others
    (0xF900, 0xFAFF),
    (0xFF66, 0xFF9F),  # half-width kana
    (0x20000, 0x3FFFF),
)


# The marks of Chinese and Japanese, which are as wide as a letter with the space already in them.
WIDE_MARKS = "，。？！、；："


def is_unspaced(char):
    return any(low <= ord(char) <= high for low, high in UNSPACED)


def joined(words):
    return "".join(piece for piece, _ in words)


def words_of(result):
    """What the engine has of a passage, in words, each with the second it was said in. A piece
    keeps the space before it."""
    # The model writes two spaces after a full stop, and one before the first word.
    text = " ".join(result.text.split())
    # A token the engine has no letters for has a time all the same, at the end of the list or in
    # it.
    times = result.timestamps[: len(result.tokens)]
    base = result.start_time - LEAD_SECONDS - LATE_SECONDS
    # When each character that isn't a space came, and whether it is the first of its token.
    chars = [
        (time, place == 0)
        for token, time in zip(result.tokens, times)
        for place, _ in enumerate(token.strip())
    ]
    words = []
    gap = False
    at = 0
    for char in text:
        if char == " ":
            gap = True
            continue
        # Never without one, whatever the engine makes of its tokens.
        time, first = chars[min(at, len(chars) - 1)] if chars else (0.0, False)
        at += 1
        # A mark in an unspaced script, a vowel sign or a full stop, belongs to the piece before it.
        begins = first and is_unspaced(char) and char.isalnum()
        if gap or begins or not words:
            # Chinese has no space after its marks, whatever the model writes.
            space = gap and not (words and words[-1][0][-1] in WIDE_MARKS)
            words.append([(" " if space else "") + char, max(0.0, round(base + time, 2))])
        else:
            words[-1][0] += char
        gap = False
    return words


def samples_of(audio):
    """Base64 of 16-bit little-endian samples, as the floats the engine takes."""
    raw = base64.b64decode(audio, validate=True)
    if len(raw) % 2:
        raise ValueError("the sound isn't whole 16-bit samples")
    ints = array("h")
    ints.frombytes(raw)
    if sys.byteorder == "big":
        ints.byteswap()
    return [s / 32768.0 for s in ints]


def sound_of(samples):
    """The engine's floats in base64, little-endian."""
    floats = array("f", samples)
    if sys.byteorder == "big":
        floats.byteswap()
    return base64.b64encode(floats.tobytes()).decode()


def model_dir(model):
    """The folder called `model`."""
    root = os.environ.get("PM_MODELS_DIR") or ""
    if not root or not model or os.path.basename(model) != model or model in (".", ".."):
        raise NoModel("no such speech model")
    return os.path.join(root, model)


def one_of(folder, names):
    """The first of `names` that is in `folder`. Checked here because sherpa-onnx ends the whole
    process over a missing or damaged file instead of raising."""
    for name in names:
        path = os.path.join(folder, name)
        if os.path.isfile(path) and os.path.getsize(path) > 0:
            return name
    raise NoModel(f"the speech model is missing {names[0]}")


@contextlib.contextmanager
def inside(folder):
    """Work from inside a model's folder, by the files' plain names: on Windows a path with a letter
    outside the system's own code page, as somebody's name can have, may not open in native code."""
    before = os.getcwd()
    os.chdir(folder)
    try:
        yield
    finally:
        os.chdir(before)


@contextlib.contextmanager
def without_a_word():
    """Keep what the native code prints off stderr, which PM passes on and a desktop may keep in
    its log: it prints each word that a voice doesn't know, and with an error the whole sentence."""
    try:
        before = os.dup(2)
    except OSError:  # There is no stderr, as in an app without a console.
        yield
        return
    try:
        # A pipe that nobody reads, as the sandbox may keep /dev/null from the worker. Python
        # ignores the signal for it, so that writing there fails and nothing else happens.
        end, nowhere = os.pipe()
        os.close(end)
        sys.stderr.flush()
        os.dup2(nowhere, 2)
        os.close(nowhere)
        yield
    finally:
        os.dup2(before, 2)
        os.close(before)


def get_recognizer(model, threads):
    """The model, loaded once. Another model, or another thread count, replaces it, and ends the
    sessions that ran on the old one."""
    global _recognizer, _loaded
    threads = max(1, min(int(threads or 2), 8))
    if _recognizer is not None and _loaded == (model, threads):
        return _recognizer
    folder = model_dir(model)
    files = {part: one_of(folder, names) for part, names in MODEL_FILES.items()}
    import sherpa_onnx

    _sessions.clear()
    _recognizer = None  # let go of the old one first: two at once would need twice the memory
    with inside(folder):
        _recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
            num_threads=threads,
            sample_rate=SAMPLE_RATE,
            enable_endpoint_detection=True,
            # Rule 1 closes a stretch with no words in it, which keeps the model fresh through a
            # long silence. Rule 2 closes a passage. Rule 3 would cut by length.
            rule1_min_trailing_silence=10.0,
            rule2_min_trailing_silence=PAUSE_SECONDS,
            rule3_min_utterance_length=NEVER,
            **files,
        )
    _loaded = (model, threads)
    return _recognizer


def get_speaker(voice, kind, threads):
    """The model that reads aloud, loaded once. Another one replaces it."""
    global _speaker, _speaks
    threads = max(1, min(int(threads or 2), 8))
    if _speaker is not None and _speaks == (voice, kind, threads):
        return _speaker
    parts = VOICE_FILES.get(kind)
    if parts is None:
        raise NoModel("no such kind of voice")
    folder = model_dir(voice)
    for names in parts.values():
        for name in names.split(","):
            one_of(folder, (name,))
    import sherpa_onnx as engine

    _speaker = None
    with inside(folder):
        if kind == "supertonic":
            one = engine.OfflineTtsSupertonicModelConfig(**parts)
            model = engine.OfflineTtsModelConfig(supertonic=one, num_threads=threads)
            config = engine.OfflineTtsConfig(model=model)
        else:
            own = {part: names for part, names in parts.items() if part != "rules"}
            one = engine.OfflineTtsKokoroModelConfig(**own)
            model = engine.OfflineTtsModelConfig(kokoro=one, num_threads=threads)
            config = engine.OfflineTtsConfig(model=model, rule_fsts=parts["rules"])
        _speaker = engine.OfflineTts(config)
    _speaks = (voice, kind, threads)
    return _speaker


def readable(text):
    """`text` as it may be read aloud: on one line, no longer than a long sentence, and with nothing
    in it that a model takes for an order, as Supertonic does with `<laugh>`."""
    text = "".join(" " if c.isspace() else c for c in text if c.isspace() or c.isprintable())
    text = re.sub(r"</?[A-Za-z][^<>]{0,40}>", " ", text).replace("<", " ").replace(">", " ")
    return " ".join(text.split())[:MAX_TEXT]


def do_ping(_params):
    return {"pong": True}


def do_worker_selftest(_params):
    """Whether this process can do its job where it runs. Rust asks a confined worker this before it
    trusts it with a request: load the engine's native libraries, and read the models' folder."""
    import sherpa_onnx  # noqa: F401 — the import is the test

    root = os.environ.get("PM_MODELS_DIR")
    if root and os.path.isdir(root):
        os.listdir(root)
    return {"ok": True}


def do_load(params):
    began = time.monotonic()
    get_recognizer(params.get("model"), params.get("threads"))
    return {"seconds": round(time.monotonic() - began, 3)}


def do_start(params):
    session = params["session"]
    recognizer = get_recognizer(params.get("model"), params.get("threads"))
    if session not in _sessions and len(_sessions) >= MAX_SESSIONS:
        raise ValueError("too much is being listened to at once")
    _sessions[session] = Session(recognizer, params.get("language"))
    return {}


def _session(params):
    found = _sessions.get(params.get("session"))
    if found is None:
        raise NoSession("the speech engine isn't listening any more")
    return found


def do_feed(params):
    return _session(params).feed(samples_of(params["audio"]))


def do_finish(params):
    session = _session(params)
    del _sessions[params["session"]]
    return session.finish()


def do_cancel(params):
    _sessions.pop(params.get("session"), None)
    return {}


def do_load_voice(params):
    began = time.monotonic()
    get_speaker(params.get("voice"), params.get("kind"), params.get("threads"))
    return {"seconds": round(time.monotonic() - began, 3)}


def do_say(params):
    kind = params.get("kind")
    speaker = get_speaker(params.get("voice"), kind, params.get("threads"))
    text = readable(params["text"])
    # A text with nothing in it to say comes out as a murmur.
    if not any(c.isalnum() for c in text):
        return {"rate": speaker.sample_rate, "audio": ""}
    import sherpa_onnx

    how = sherpa_onnx.GenerationConfig()
    how.sid = max(0, min(int(params.get("speaker") or 0), speaker.num_speakers - 1))
    how.speed = max(0.5, min(float(params.get("speed") or 1.0), 2.0))
    if kind == "supertonic":
        how.num_steps = STEPS
        how.extra = {"lang": params.get("language") or "en"}
    with without_a_word():
        try:
            made = speaker.generate(text, how)
        except Exception as failed:
            # Its own message may have the sentence in it.
            raise RuntimeError(f"the voice failed ({type(failed).__name__})") from None
    return {"rate": speaker.sample_rate, "audio": sound_of(made.samples)}


def peak_bytes():
    """The most memory this process has used, or None where the system doesn't say."""
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD),
                ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        ask = kernel32.K32GetProcessMemoryInfo
        ask.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
        ask.restype = wintypes.BOOL
        counters = Counters()
        counters.cb = ctypes.sizeof(Counters)
        if not ask(kernel32.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
            return None
        return int(counters.PeakWorkingSetSize)
    import resource

    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return int(peak if sys.platform == "darwin" else peak * 1024)


def do_stats(_params):
    return {"cpu_seconds": round(time.process_time(), 3), "peak_bytes": peak_bytes()}


HANDLERS = {
    "ping": do_ping,
    "worker_selftest": do_worker_selftest,
    "load": do_load,
    "start": do_start,
    "feed": do_feed,
    "finish": do_finish,
    "cancel": do_cancel,
    "load_voice": do_load_voice,
    "say": do_say,
    "stats": do_stats,
}

# Development builds only, as in pm_sidecar.py, whose own probes these are: a shipped worker has no
# method that opens a socket or reads a path it is given.
if os.environ.get("PM_SIDECAR_DEV") == "1":

    def _probe(name):
        def run(params):
            import pm_sidecar

            return getattr(pm_sidecar, name)(params)

        return run

    HANDLERS["net_selftest"] = _probe("do_net_selftest")
    HANDLERS["fs_probe"] = _probe("do_fs_probe")

# Ten minutes of sound is about 26 million characters, and Rust sends a tenth of a second at a time.
MAX_LINE_CHARS = int(os.environ.get("PM_SIDECAR_MAX_LINE_CHARS", 32 * 1024 * 1024))


def answer(line):
    """The reply to one request line."""
    req_id = None
    try:
        req = json.loads(line)
        req_id = req.get("id")
        handler = HANDLERS.get(req.get("method"))
        if handler is None:
            raise ValueError(f"unknown method: {req.get('method')!r}")
        return {"id": req_id, "ok": True, "result": handler(req.get("params") or {})}
    except NoSession as gone:
        return {"id": req_id, "ok": False, "error": str(gone), "error_kind": "no_session"}
    except NoModel as missing:
        return {"id": req_id, "ok": False, "error": str(missing), "error_kind": "no_model"}
    except Exception as exc:  # report, never end the loop
        traceback.print_exc(file=sys.stderr)
        return {"id": req_id, "ok": False, "error": str(exc)}


def main():
    # Held before anything can print: stdout is the reply channel, so a stray print from a library
    # must land on stderr. Normal priority, unlike the document worker: somebody is talking to it.
    out = sys.stdout
    sys.stdout = sys.stderr
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        if len(line) > MAX_LINE_CHARS:
            sys.stderr.write("pm_voice: dropping oversized request line\n")
            sys.stderr.flush()
            continue
        out.write(json.dumps(answer(line)) + "\n")
        out.flush()


if __name__ == "__main__":
    main()
