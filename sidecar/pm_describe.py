# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Says in a few English sentences what a photo shows, with Microsoft's Florence-2 (base, MIT).

PM's own steps around the model's four parts, with numpy and Pillow: one sees the picture, one turns
words into numbers, one thinks about both, and one writes the answer a word at a time. It was chosen
for describing plainly what is there on a processor alone (#1704); models of its size that know more
languages made things up in them.

Nothing here opens a file but the models, and nothing reaches the network.
"""

import os

import numpy as np

SEE = "vision_encoder_int8.onnx"
WORDS = "embed_tokens_int8.onnx"
THINK = "encoder_model_int8.onnx"
WRITE = "decoder_model_merged_int8.onnx"
LETTERS = "tokenizer.json"

# What the model was taught to answer with a paragraph.
_ASK = "Describe with a paragraph what is shown in the image."
_SIDE = 768
_MEAN = (0.485, 0.456, 0.406)
_SPREAD = (0.229, 0.224, 0.225)
# The marks around an answer, and the most it may be long.
_START, _FIRST, _END = 2, 0, 2
_MOST_WORDS = 160


def _session(path):
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.log_severity_level = 4
    options.enable_cpu_mem_arena = False
    return ort.InferenceSession(path, sess_options=options, providers=["CPUExecutionProvider"])


def _for_model(pixels):
    """The picture squeezed into the square the model sees."""
    from PIL import Image

    small = Image.fromarray(pixels).resize((_SIDE, _SIDE), Image.Resampling.BICUBIC)
    values = np.asarray(small, dtype=np.float32) / 255
    values = (values - np.array(_MEAN, np.float32)) / np.array(_SPREAD, np.float32)
    return values.transpose(2, 0, 1)[None]


def _not_again(scores, written):
    """Rule out every word that would make three in a row that were written before: a small model
    can go round in circles."""
    last = written[-2:]
    for at in range(len(written) - 2):
        if written[at : at + 2] == last:
            scores[written[at + 2]] = -np.inf


def _whole_sentences(text):
    """Without the sentence the longest answer stopped in."""
    end = text.rfind(". ")
    return text if text.endswith(".") or end < 0 else text[: end + 1]


class Describer:
    """The model, loaded out of `folder`."""

    def __init__(self, folder):
        from tokenizers import Tokenizer

        self._see, self._words, self._think, self._write = (
            _session(os.path.join(folder, name)) for name in (SEE, WORDS, THINK, WRITE)
        )
        self._letters = Tokenizer.from_file(os.path.join(folder, LETTERS))
        self._ask = self._as_numbers(self._letters.encode(_ASK).ids)
        # What the last part remembers of what it wrote, in the order it gives it back.
        self._memory = [o.name for o in self._write.get_outputs()][1:]
        # Each is one batch × so many heads × no words yet × so many numbers.
        self._nothing_yet = {
            i.name: np.zeros((1, i.shape[1], 0, i.shape[3]), np.float32)
            for i in self._write.get_inputs()
            if i.name.startswith("past_key_values")
        }

    def _as_numbers(self, words):
        return self._words.run(None, {"input_ids": np.array([words], np.int64)})[0]

    def describe(self, pixels):
        """What the picture shows. `pixels` is height × width × 3, in RGB."""
        seen = self._see.run(None, {"pixel_values": _for_model(pixels)})[0]
        both = np.concatenate([seen, self._ask], axis=1)
        mask = np.ones(both.shape[:2], np.int64)
        thought = self._think.run(None, {"attention_mask": mask, "inputs_embeds": both})[0]
        memory, written, word = dict(self._nothing_yet), [], _START
        for step in range(_MOST_WORDS):
            scores, *remembered = self._write.run(
                None,
                {
                    "encoder_attention_mask": mask,
                    "encoder_hidden_states": thought,
                    "inputs_embeds": self._as_numbers([word]),
                    "use_cache_branch": np.array([step > 0]),
                    **memory,
                },
            )
            for name, value in zip(self._memory, remembered):
                # What it thinks of the picture comes with the first word only.
                if step == 0 or ".encoder." not in name:
                    memory[name.replace("present", "past_key_values")] = value
            scores = scores[0, -1]
            _not_again(scores, written)
            word = _FIRST if step == 0 else int(scores.argmax())
            if word == _END:
                break
            written.append(word)
        return _whole_sentences(" ".join(self._letters.decode(written).split()))
