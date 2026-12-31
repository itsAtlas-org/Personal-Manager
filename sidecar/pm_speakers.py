# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Who speaks when in a meeting's recording: up to eight voices, numbered as they are first heard.

The model is NVIDIA's Nemotron 3 Diarization, on this computer. It takes about half a minute of
sound at a time and says for each 80 ms how likely each voice is speaking. What keeps voice 1 voice
1 over hours is a memory of 264 short moments of the voices so far, which it is given again with
every piece. That memory follows, step by step and with NumPy, `Nemotron3DiarizationSpeakerCache` of
Hugging Face Transformers: copyright 2026 The HuggingFace Inc. team, licensed under the Apache
License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0).

**Nothing of a voice is kept.** The memory lives in this process while one recording is worked
through, and goes with it: nothing is written, nothing is compared between recordings, and no name
is known here. What comes back is numbers.

`pm_sidecar` imports this only when a recording comes. The sound comes from PM over the pipe, never
as a file, in pieces of half a minute, so that whatever else PM wants of its document engine waits
for half a second at most.
"""

import base64
import json
import math
import os

import numpy as np

SAMPLE_RATE = 16_000
VOICES = 8

HOP = 160  # samples of a mel frame, 10 ms
HALF = 256  # half of the window around it
STEP = 8  # mel frames of one of the model's own, 80 ms

# In the model's frames, as its makers run it on a recording that is finished.
CHUNK = 340
AHEAD = 40
RECENT = 40  # the newest ones that wait before they may join the memory
MOVES = 300  # how many of them join at once
MEMORY = 264

# What stays in the memory when it is full.
SILENCES = 1  # places for silence per voice
SHARE = MEMORY // VOICES - SILENCES
STRONG, WEAK, ENOUGH = int(SHARE * 0.75), int(SHARE * 1.5), int(SHARE * 0.5)
UNSURE = 0.25
NEWER = 0.05

FILES = ("diar_step.int8.onnx", "diar_frontend.onnx", "diar_config.json")


class Voices:
    """One recording, worked through from its beginning to its end."""

    def __init__(self, folder, threads=2):
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        # It would keep the most it ever needed.
        options.enable_cpu_mem_arena = False
        step, mel, config = (os.path.join(folder, name) for name in FILES)
        with open(config, encoding="utf-8") as f:
            silence = json.load(f)["silence_embed"]
        self._silence = np.asarray(silence, dtype=np.float32)[None]
        self._step = ort.InferenceSession(step, options, providers=["CPUExecutionProvider"])
        self._mel = ort.InferenceSession(mel, options, providers=["CPUExecutionProvider"])
        # The sound from half a window before the next frame, and one sample before that.
        self._sound = np.zeros(HALF + 1, dtype=np.float32)
        self._samples = 0
        self._frames = 0
        width = len(self._silence[0])
        self._memory = np.zeros((0, width), dtype=np.float32)
        self._memory_heard = np.zeros((0, VOICES), dtype=np.float32)
        self._recent = np.zeros((0, width), dtype=np.float32)
        self._is_full = False

    def feed(self, sound):
        """The next piece of the recording, 16-bit samples, of any length. Returns how likely each
        voice speaks in each 80 ms that is decided now, as an array of (frames, 8). Often of none:
        it looks 3 s ahead."""
        sound = np.asarray(sound, dtype=np.int16)
        self._samples += len(sound)
        self._sound = np.concatenate([self._sound, sound.astype(np.float32) / 32768])
        heard = []
        while len(self._sound) >= self._needs(CHUNK + AHEAD):
            heard.append(self._chunk(CHUNK, AHEAD))
        return _join(heard)

    def finish(self):
        """What is left at the end of the recording."""
        left = self._samples // HOP // STEP - self._frames
        # Silence after the end, as much as the last window reaches over it.
        self._sound = np.concatenate([self._sound, np.zeros(HALF, dtype=np.float32)])
        heard = []
        while left > 0:
            now = min(left, CHUNK)
            heard.append(self._chunk(now, min(left - now, AHEAD)))
            left -= now
        return _join(heard)

    @staticmethod
    def _needs(frames):
        return 1 + (frames * STEP - 1) * HOP + 2 * HALF

    def _chunk(self, frames, ahead):
        sound = self._sound[: self._needs(frames + ahead)]
        # The mel part of the model has neither this filter nor the edges in it.
        sharp = sound[1:] - 0.97 * sound[:-1]
        mel = self._mel.run(None, {"audio": sharp[None]})[0][:, : (frames + ahead) * STEP]
        before = np.concatenate([self._memory, self._recent])
        chunk, _, heard = self._step.run(None, {"features": mel, "cache_embeds": before[None]})
        self._remember(chunk[0, :frames], heard[0, : len(before) + frames])
        self._sound = self._sound[frames * STEP * HOP :]
        self._frames += frames
        return heard[0, len(before) : len(before) + frames]

    def _remember(self, chunk, heard):
        recent = np.concatenate([self._recent, chunk])
        if len(recent) > RECENT:
            moves = min(len(recent), max(MOVES, len(recent) - RECENT))
            known = len(self._memory)
            # Until the memory was full once, it is the recording itself, and the newest look at it
            # is the best.
            said = self._memory_heard if self._is_full else heard[:known]
            memory = np.concatenate([self._memory, recent[:moves]])
            said = np.concatenate([said, heard[known : known + moves]])
            recent = recent[moves:]
            if len(memory) > MEMORY:
                memory, said = self._most_telling(memory, said)
                self._is_full = True
            self._memory, self._memory_heard = memory, said
        self._recent = recent

    def _most_telling(self, memory, said):
        """The moments in which each voice is heard most clearly, by voice."""
        sure = np.log(np.maximum(said, UNSURE))
        not_sure = np.log(np.maximum(1 - said, UNSURE))
        # High for one voice alone.
        scores = sure - not_sure + not_sure.sum(axis=1, keepdims=True) - math.log(0.5)
        speaks = said > 0.5
        alone = scores > 0
        enough = alone.sum(axis=0, keepdims=True) >= ENOUGH
        scores = np.where(speaks & (alone | ~enough), scores, -np.inf)
        scores[MEMORY:] += NEWER
        for best, more in ((STRONG, 2 * math.log(2)), (WEAK, math.log(2))):
            top = np.argpartition(-scores, best - 1, axis=0)[:best]
            np.put_along_axis(scores, top, np.take_along_axis(scores, top, axis=0) + more, axis=0)
        # A place for silence after each voice, and in every place nobody has.
        silent = len(memory)
        scores = np.concatenate([scores, np.full((SILENCES, VOICES), np.inf, dtype=scores.dtype)])
        flat = scores.T.reshape(-1)
        best = np.argpartition(-flat, MEMORY - 1)[:MEMORY]
        kept = np.sort(best[flat[best] > -np.inf]) % len(scores)
        kept = np.concatenate([np.minimum(kept, silent), np.full(MEMORY - len(kept), silent)])
        memory = np.concatenate([memory, self._silence])
        said = np.concatenate([said, np.zeros((1, VOICES), dtype=said.dtype)])
        return memory[kept], said[kept]


def _join(heard):
    return np.concatenate(heard) if heard else np.zeros((0, VOICES), dtype=np.float32)


# The recording that is being worked through: PM has one at a time.
_session = None
_voices = None


def folder_of(models, model):
    """The model's folder, with all its files in it. Each was checked when it came."""
    if not models or not model or os.path.basename(model) != model or model in (".", ".."):
        raise ValueError("no such model")
    folder = os.path.join(models, "speakers", model, "int8")
    for name in FILES:
        if not os.path.isfile(os.path.join(folder, name)):
            raise ValueError(f"the model that tells voices apart is missing {name}")
    return folder


def start(session, folder, threads=2):
    global _session, _voices
    cancel(_session)  # let go of its memory first
    _voices = Voices(folder, threads)
    _session = session
    return {}


def cancel(session):
    global _session, _voices
    if session == _session:
        _session = _voices = None
    return {}


def _answer(heard):
    """One byte for each voice in each 80 ms, from 0 for silent to 255 for speaking."""
    raw = np.rint(np.clip(heard, 0, 1) * 255).astype(np.uint8).tobytes()
    return {"heard": base64.b64encode(raw).decode("ascii")}


def feed(session, audio):
    """`audio` is base64 of 16-bit little-endian samples. A worker that was started again knows
    nothing of the recording, and says so: PM then begins once more."""
    if session is None or session != _session:
        return {"gone": True}
    return _answer(_voices.feed(np.frombuffer(base64.b64decode(audio, validate=True), "<i2")))


def finish(session):
    if session is None or session != _session:
        return {"gone": True}
    heard = _voices.finish()
    cancel(session)
    return _answer(heard)
