# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Reads the text in a picture: PM's own steps around PaddleOCR's three models.

One model marks where a picture has text, one tells whether a line stands on its head, one reads a
line. What lies between them (scaling, finding the marked spots, cutting each line out straight,
turning the last model's answer into letters) follows PaddleOCR and rapidocr, both Apache-2.0, and
is written here with numpy and Pillow alone. rapidocr does the same with OpenCV, whose packages
bundle video codecs under the GPL, binary-only parts and an OpenSSL without fixes (#1730). PM still
installs rapidocr's package, but only for the models in it: none of its code runs.

Nothing here opens a file but the models, and nothing reaches the network.
"""

import importlib.util
import math
import os

import numpy as np

# The models, as rapidocr's package names them.
FIND = "PP-OCRv6_det_small.onnx"
TURN = "ch_ppocr_mobile_v2.0_cls_mobile.onnx"
READ = "PP-OCRv6_rec_small.onnx"

# A picture is read at this size at most and at least, in pixels along a side.
_LONGEST = 2000
_SHORTEST = 30
# The shorter side the first model wants at least, and the multiple both sides must be of.
_FIND_SHORTEST = 736
_FIND_STEP = 32
# And the longer side it is given at most: a strip of dots would otherwise grow to one of millions.
_FIND_LONGEST = 4000
# A strip wider than this many times its height gets room above and below, or no text is found.
_WIDEST = 8
# How sure the first model must be of a dot, and on average of a whole spot.
_DOT = 0.3
_SPOT = 0.5
# It marks the middle of a line. This is how far a spot grows to hold the whole line.
_GROW = 1.6
_MOST_SPOTS = 1000
# Lines closer than this from top to top stand beside each other.
_SAME_LINE = 10
# How sure the second model must be before a line is turned round.
_UPSIDE_DOWN = 0.9
_LINE_HEIGHT = 48
_TURN_WIDTH = 192
_READ_WIDTH = 320
_AT_ONCE = 6


class Line:
    """One line of text: its four corners in the picture (from the top left, clockwise), the piece
    of the picture it was read from, what it says and how sure the model is."""

    __slots__ = ("box", "pixels", "text", "score")

    def __init__(self, box, pixels, text, score):
        self.box, self.pixels, self.text, self.score = box, pixels, text, score


def models_dir():
    """Where rapidocr's package keeps its models, or None where it isn't installed. Finds the
    package without running any of it."""
    spec = importlib.util.find_spec("rapidocr")
    places = list(spec.submodule_search_locations or []) if spec else []
    return os.path.join(places[0], "models") if places else None


def _session(path):
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.log_severity_level = 4
    options.enable_cpu_mem_arena = False
    return ort.InferenceSession(path, sess_options=options, providers=["CPUExecutionProvider"])


def _run(session, batch):
    return session.run(None, {session.get_inputs()[0].name: batch})[0]


def _scaled(pixels, width, height):
    """`pixels` at another size, each new dot mixed from the four nearest and no more, also where
    the picture shrinks: that is how the models saw pictures when they learnt. Smoother ways read
    the small signs of Hindi worse (#1730)."""
    from PIL import Image

    down, across = pixels.shape[:2]
    if (across, down) == (width, height):
        return pixels
    way_back = (across / width, 0, 0, 0, down / height, 0)
    return np.asarray(
        Image.fromarray(pixels).transform(
            (width, height), Image.Transform.AFFINE, way_back, Image.Resampling.BILINEAR
        )
    )


def _for_model(pixels):
    """The numbers a model wants: -1 to 1, a layer a colour."""
    return (pixels.astype(np.float32) / 127.5 - 1).transpose(2, 0, 1)


def _stepped(length):
    return max(int(round(length / _FIND_STEP)) * _FIND_STEP, _FIND_STEP)


def _within_bounds(pixels):
    height, width = pixels.shape[:2]
    ratio = 1.0
    if max(height, width) > _LONGEST:
        ratio = _LONGEST / max(height, width)
    elif min(height, width) < _SHORTEST:
        # Never past the longest: a line of dots three high would become a picture of gigabytes.
        ratio = min(_SHORTEST / min(height, width), _LONGEST / max(height, width))
    if ratio == 1.0:
        return pixels
    return _scaled(pixels, _stepped(width * ratio), _stepped(height * ratio))


def _spots(mask):
    """The separate spots of a mask, biggest first, each as the (x, y) ends of its rows: all that
    its outline needs. Dots that touch at a corner belong together."""
    height, width = mask.shape
    edges = np.diff(np.pad(mask.astype(np.int8), ((0, 0), (1, 1))), axis=1)
    rows, starts = np.nonzero(edges == 1)
    ends = np.nonzero(edges == -1)[1]  # one past the last dot
    if not len(rows):
        return []
    # Which strips touch one in the row above. Strips are in order, so a search finds the first
    # and the last of them.
    wide = width + 2
    above = (rows - 1) * wide
    first = np.searchsorted(rows * wide + ends, above + starts, "left")
    last = np.searchsorted(rows * wide + starts, above + ends, "right")
    touching = np.maximum(last - first, 0)
    here = np.repeat(np.arange(len(rows)), touching)
    skipped = np.repeat(np.cumsum(touching) - touching, touching)
    there = np.repeat(first, touching) + np.arange(len(here)) - skipped
    # Every strip takes the lowest number among those it is joined to.
    number = np.arange(len(rows))
    while True:
        one, other = number[here], number[there]
        if np.array_equal(one, other):
            break
        np.minimum.at(number, np.maximum(one, other), np.minimum(one, other))
        while True:
            further = number[number]
            if np.array_equal(further, number):
                break
            number = further
    order = np.argsort(number, kind="stable")
    cuts = np.nonzero(np.diff(number[order]))[0] + 1
    spots = [
        np.concatenate(
            [np.stack([starts[s], rows[s]], axis=1), np.stack([ends[s] - 1, rows[s]], axis=1)]
        )
        for s in np.split(order, cuts)
    ]
    spots.sort(key=len, reverse=True)
    return spots


def _outline(points):
    """The corners of the rubber band around points."""
    points = sorted({(int(x), int(y)) for x, y in points})
    if len(points) < 3:
        return np.array(points, dtype=np.float64)

    def half(run):
        out = []
        for x, y in run:
            while len(out) > 1:
                (ax, ay), (bx, by) = out[-2], out[-1]
                if (bx - ax) * (y - ay) - (by - ay) * (x - ax) > 0:
                    break
                out.pop()
            out.append((x, y))
        return out[:-1]

    return np.array(half(points) + half(reversed(points)), dtype=np.float64)


def _tightest_box(points):
    """The smallest rectangle, at any angle, around points: its middle, the directions of its two
    sides, and their lengths. One of its sides always lies along the outline."""
    corners = _outline(points)
    if len(corners) < 2:
        return corners[0], np.eye(2), np.zeros(2)
    sides = np.roll(corners, -1, axis=0) - corners
    sides = sides / np.linalg.norm(sides, axis=1, keepdims=True)
    across = np.stack([-sides[:, 1], sides[:, 0]], axis=1)
    u, v = corners @ sides.T, corners @ across.T
    low = np.stack([u.min(axis=0), v.min(axis=0)], axis=1)
    high = np.stack([u.max(axis=0), v.max(axis=0)], axis=1)
    best = int(np.argmin(np.prod(high - low, axis=1)))
    axes = np.stack([sides[best], across[best]])
    return (low[best] + high[best]) / 2 @ axes, axes, high[best] - low[best]


def _corners(middle, axes, lengths):
    u, v = axes[0] * lengths[0] / 2, axes[1] * lengths[1] / 2
    return np.array([middle - u - v, middle + u - v, middle + u + v, middle - u + v])


def _clockwise(box):
    """Four corners, from the top left round."""
    left, right = np.split(box[np.argsort(box[:, 0], kind="stable")], 2)
    top_left, bottom_left = left[np.argsort(left[:, 1], kind="stable")]
    top_right, bottom_right = right[np.argsort(right[:, 1], kind="stable")]
    return np.array([top_left, top_right, bottom_right, bottom_left])


def _mean_inside(sure, middle, axes, lengths):
    """How sure the model is on average of what lies in a rectangle."""
    box = _corners(middle, axes, lengths)
    height, width = sure.shape
    left, top = np.maximum(np.floor(box.min(axis=0)).astype(int), 0)
    right, bottom = np.ceil(box.max(axis=0)).astype(int) + 1
    part = sure[top : min(bottom, height), left : min(right, width)]
    y, x = np.mgrid[top : top + part.shape[0], left : left + part.shape[1]]
    off = np.stack([x - middle[0], y - middle[1]], axis=-1) @ axes.T
    inside = (np.abs(off) <= lengths / 2 + 0.5).all(axis=-1)
    return float(part[inside].mean()) if inside.any() else 0.0


def _boxes(sure, width, height):
    """Where the lines are in a picture of this size, from how sure the model is of each dot."""
    mask = sure > _DOT
    wider = mask.copy()
    wider[:, 1:] |= mask[:, :-1]
    wider[1:] |= wider[:-1].copy()
    scale = np.array([width / sure.shape[1], height / sure.shape[0]])
    edge = np.array([width - 1, height - 1])
    boxes = []
    for spot in _spots(wider)[:_MOST_SPOTS]:
        middle, axes, lengths = _tightest_box(spot)
        if lengths.min() < 3 or _mean_inside(sure, middle, axes, lengths) < _SPOT:
            continue
        grown = lengths + 2 * _GROW * lengths.prod() / (2 * lengths.sum())
        if grown.min() < 5:
            continue
        box = _clockwise(np.round(_corners(middle, axes, grown) * scale))
        box = np.clip(box, 0, edge)
        if min(np.linalg.norm(box[0] - box[1]), np.linalg.norm(box[0] - box[3])) < 4:
            continue
        boxes.append(box)
    return _in_order(boxes)


def _in_order(boxes):
    """From the top down, and lines beside each other from the left."""
    boxes = sorted(boxes, key=lambda b: b[0][1])
    line, keyed, above = 0, [], None
    for box in boxes:
        if above is not None and box[0][1] - above >= _SAME_LINE:
            line += 1
        above = box[0][1]
        keyed.append((line, box[0][0], len(keyed), box))
    return [k[-1] for k in sorted(keyed, key=lambda k: k[:3])]


def _cut_out(picture, box):
    """The piece of a picture within four corners, straightened. A line that runs up or down is
    laid on its side."""
    from PIL import Image

    side = lambda a, b: np.linalg.norm(box[a] - box[b])  # noqa: E731
    width = max(int(max(side(0, 1), side(2, 3))), 1)
    height = max(int(max(side(0, 3), side(1, 2))), 1)
    # Pillow asks for the way back: where in the picture each dot of the piece comes from.
    rows, wanted = [], []
    for (x, y), (u, v) in zip([(0, 0), (width, 0), (width, height), (0, height)], box):
        x, y, u, v = x + 0.5, y + 0.5, u + 0.5, v + 0.5
        rows += [[x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]]
        wanted += [u, v]
    way_back = np.linalg.solve(np.array(rows), np.array(wanted))
    piece = np.asarray(
        picture.transform(
            (width, height),
            Image.Transform.PERSPECTIVE,
            way_back,
            Image.Resampling.BICUBIC,
        )
    )
    return np.rot90(piece) if height >= width * 1.5 else piece


def _line_batch(pieces, width):
    batch = np.zeros((len(pieces), 3, _LINE_HEIGHT, width), dtype=np.float32)
    for n, piece in enumerate(pieces):
        height, across = piece.shape[:2]
        new = min(math.ceil(_LINE_HEIGHT * across / height), width)
        batch[n, :, :, :new] = _for_model(_scaled(piece, new, _LINE_HEIGHT))
    return batch


def _in_batches(pieces):
    """Lines of about the same length together, so short ones aren't read as wide as long ones."""
    order = sorted(range(len(pieces)), key=lambda n: pieces[n].shape[1] / pieces[n].shape[0])
    return [order[n : n + _AT_ONCE] for n in range(0, len(order), _AT_ONCE)]


class LineReader:
    """The model that reads lines. `letters` are those it knows, where the model's own file
    doesn't say."""

    def __init__(self, path, letters=None):
        self._model = _session(path)
        if letters is None:
            about = self._model.get_modelmeta().custom_metadata_map
            letters = about["character"].splitlines()
        # The model's first answer means "no letter", its last a space.
        self._letters = ["", *letters, " "]

    def read(self, pieces):
        """What each piece says, and how sure the model is of it."""
        out = [("", 0.0)] * len(pieces)
        for batch in _in_batches(pieces):
            longest = max(pieces[n].shape[1] / pieces[n].shape[0] for n in batch)
            width = max(int(_LINE_HEIGHT * longest), _READ_WIDTH)
            answers = _run(self._model, _line_batch([pieces[n] for n in batch], width))
            best, sure = answers.argmax(axis=-1), answers.max(axis=-1)
            for n, letters, how_sure in zip(batch, best, sure):
                # It answers for each narrow slice of the line: a letter over several is one.
                new = letters != 0
                new[1:] &= letters[1:] != letters[:-1]
                text = "".join(self._letters[i] for i in letters[new])
                out[n] = (text, float(how_sure[new].mean()) if new.any() else 0.0)
        return out


class Reader:
    """All three models, loaded."""

    def __init__(self, folder):
        self._find = _session(os.path.join(folder, FIND))
        self._turn = _session(os.path.join(folder, TURN))
        self._lines = LineReader(os.path.join(folder, READ))

    def read(self, pixels):
        """The lines in a picture (height, width, 3 colours), as they stand from the top down.
        Every line found is in it, also one that nothing could be read in."""
        from PIL import Image

        full = pixels.shape[:2]
        pixels = _within_bounds(pixels)
        height, width = pixels.shape[:2]
        room = 0
        if height <= _SHORTEST or width > height * _WIDEST:
            room = abs(max(width // _WIDEST, _SHORTEST) * 2 - height) // 2
            pixels = np.pad(pixels, ((room, room), (0, 0), (0, 0)))
        boxes = self._where(pixels)
        picture = Image.fromarray(pixels)
        pieces = [_cut_out(picture, box) for box in boxes]
        answers = self._lines.read(self._upright(pieces))
        scale = np.array([full[1] / width, full[0] / height])
        return [
            Line(np.clip((box - [0, room]) * scale, 0, full[::-1]), piece, text, score)
            for box, piece, (text, score) in zip(boxes, pieces, answers)
        ]

    def _where(self, pixels):
        height, width = pixels.shape[:2]
        ratio = min(_FIND_SHORTEST / min(height, width), _FIND_LONGEST / max(height, width))
        ratio = max(ratio, 1)
        small = _scaled(pixels, _stepped(width * ratio), _stepped(height * ratio))
        return _boxes(_run(self._find, _for_model(small)[np.newaxis])[0, 0], width, height)

    def _upright(self, pieces):
        out = list(pieces)
        for batch in _in_batches(pieces):
            middles = []
            for n in batch:
                # The middle of a long line, not the whole of it squeezed together.
                height, width = pieces[n].shape[:2]
                keep = math.ceil(height * _TURN_WIDTH / _LINE_HEIGHT)
                left = max((width - keep) // 2, 0)
                middles.append(pieces[n][:, left : left + keep])
            for n, sure in zip(batch, _run(self._turn, _line_batch(middles, _TURN_WIDTH))):
                if sure[1] > max(_UPSIDE_DOWN, sure[0]):
                    out[n] = pieces[n][::-1, ::-1]
        return out
