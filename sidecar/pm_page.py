# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Puts the lines read on a scanned page in the order a person reads them: column after column where
the page has columns, and a table as a table, each cell under the name of its column.

It goes by where the lines stand and nothing else. The reader (`pm_ocr.py`) finds each line, and
each half of "Total .... 420", on its own. Without this, a page in two columns was read
straight across, and a number in a table had lost the name of its column (#1703).
"""

import math
import statistics

# A gap between columns is at least this wide, in heights of a line.
_GUTTER = 0.6
# Text in columns fills this much of them, and its lines have at least so many letters.
_FILLED = 0.7
_PROSE = 20
# The same, of text beside a table: the names in a table's first column are no text.
_FILLED_BESIDE = 0.9
_PROSE_BESIDE = 32
# A table has at least so many rows, its head included.
_FEWEST_ROWS = 3
# Its cells are at least so far apart, and its rows at most, in heights of a line.
_CELLS_APART = 0.1
_ROWS_APART = 5
# A page of more pieces than this is no page of text, and looking for its tables would take long.
_MOST_PIECES = 1_500
# Columns within columns, so many times.
_DEEPEST = 3


class _Piece:
    """A line of text, level: its sides, its middle, its height."""

    __slots__ = ("left", "right", "middle", "height", "text")

    def __init__(self, left, right, middle, height, text):
        self.left, self.right, self.middle = left, right, middle
        self.height, self.text = height, text


def _letters(text):
    """How long a text is to read: a Chinese character says about as much as two letters, and the
    dots that lead to a number say nothing."""
    return sum(2 if ch >= "\u2e80" else 1 for ch in text if ch != ".")


def _level(boxes, texts):
    """The lines, with the page turned so that they are level. How far it is tilted is what most of
    its text says, a longer line more surely than a short one."""
    tilts = []
    for box in boxes:
        across, down = box[1][0] - box[0][0], box[1][1] - box[0][1]
        if across > 0 and abs(down) < across / 4:
            tilts.append((down / across, across))
    tilts.sort()
    half, tilt = sum(w for _, w in tilts) / 2, 0.0
    for slope, weight in tilts:
        half -= weight
        if half <= 0:
            tilt = math.atan(slope)
            break
    cos, sin = math.cos(tilt), math.sin(tilt)
    pieces = []
    for box, text in zip(boxes, texts):
        xs = [float(x) * cos + float(y) * sin for x, y in box]
        ys = [float(y) * cos - float(x) * sin for x, y in box]
        xs, ys = sorted(xs), sorted(ys)
        top, bottom = (ys[0] + ys[1]) / 2, (ys[2] + ys[3]) / 2
        left, right = (xs[0] + xs[1]) / 2, (xs[2] + xs[3]) / 2
        pieces.append(_Piece(left, right, (top + bottom) / 2, bottom - top, text))
    return pieces


def _over_each_other(a, b):
    """Whether one stands above the other, rather than beside it."""
    shared = min(a.right, b.right) - max(a.left, b.left)
    return shared > min(a.right - a.left, b.right - b.left) / 2


def _rows(pieces):
    """What stands beside each other, from the top down."""
    rows = []
    for piece in sorted(pieces, key=lambda p: p.middle):
        row = rows[-1] if rows else None
        near = row and abs(row[-1].middle - piece.middle) < min(row[-1].height, piece.height) / 2
        if near and not any(_over_each_other(p, piece) for p in row):
            row.append(piece)
        else:
            rows.append([piece])
    return [sorted(row, key=lambda p: p.left) for row in rows]


def _gaps(row, left, right):
    """Where a row has nothing, between the sides of the page."""
    gaps, at = [], left
    for piece in row:
        gaps.append((at, piece.left))
        at = max(at, piece.right)
    gaps.append((at, right))
    return [g for g in gaps if g[1] > g[0]]


def _shared(a, b, least):
    """What is empty in both, where it is wide enough."""
    both = [(max(x[0], y[0]), min(x[1], y[1])) for x in a for y in b]
    return [g for g in both if g[1] - g[0] >= least]


def _inner(gaps, rows):
    """The gaps that have text on both sides of them."""
    left = min(p.left for row in rows for p in row)
    right = max(p.right for row in rows for p in row)
    return [g for g in gaps if g[0] > left + 1 and g[1] < right - 1]


def _block(rows, at, left, right, least):
    """The rows from this one on that share their gaps: (where they end, the gaps)."""
    gaps, end = _gaps(rows[at], left, right), at + 1
    kept = _inner(gaps, rows[at:end])
    while end < len(rows):
        more = _shared(gaps, _gaps(rows[end], left, right), least)
        inner = _inner(more, rows[at : end + 1])
        if not inner or len(inner) < len(kept):
            break
        gaps, kept, end = more, inner, end + 1
    return (end, kept) if kept and end - at > 1 else (at + 1, [])


def _blocks(rows, size):
    """The rows in runs that share their gaps: (rows, gaps). A run without one has no gaps."""
    left = min(p.left for row in rows for p in row)
    right = max(p.right for row in rows for p in row)
    blocks, at = [], 0
    while at < len(rows):
        end, gaps = _block(rows, at, left, right, size * _GUTTER)
        if gaps:
            # A short line above the columns hides a gap it reaches across.
            later, more = _block(rows, at + 1, left, right, size * _GUTTER)
            if len(more) > len(gaps) and later >= end:
                end, gaps = at + 1, []
        blocks.append((rows[at:end], gaps))
        at = end
    return blocks


def _in_columns(rows, gaps):
    """The rows' pieces by the column they are in: for each row a list of lists."""
    middles = [(a + b) / 2 for a, b in gaps]
    out = []
    for row in rows:
        cells = [[] for _ in range(len(gaps) + 1)]
        for piece in row:
            # One that only just reaches over a gap is a long cell, not two.
            over = piece.height / 2
            first = sum(piece.left + over > a for a, _ in gaps)
            last = max(first, sum(piece.right - over > b for _, b in gaps))
            for n, part in _apart(piece, first, last, middles):
                cells[n].append(part)
        out.append(cells)
    return out


def _apart(piece, first, last, middles):
    """A piece by the columns it is in. The reader ran it together where it is in several: its words
    go to one column each, or to the one they stand in."""
    words = piece.text.split(" ")
    if first == last or len(words) == 1:
        centre = (piece.left + piece.right) / 2
        return [(sum(centre > m for m in middles), piece)]
    each, at, found = (piece.right - piece.left) / len(piece.text), piece.left, {}
    for n, word in enumerate(words):
        end = at + len(word) * each
        centre = (at + end) / 2
        one_each = len(words) == last - first + 1
        found.setdefault(first + n if one_each else sum(centre > m for m in middles), []).append(
            _Piece(at, end, piece.middle, piece.height, word)
        )
        at = end + each
    return [
        (n, _Piece(ps[0].left, ps[-1].right, piece.middle, piece.height, _plain(ps)))
        for n, ps in found.items()
    ]


def _is_prose(table, gaps):
    """Whether the columns hold running text, to be read one after the other."""
    full = sum(_is_running(table, n, 3, _FILLED, _PROSE) for n in range(len(gaps) + 1))
    return full * 2 > len(gaps) + 1


def _is_running(table, n, fewest, filled, letters):
    """Whether a column holds running text. Its lines fill it from side to side, which the cells of
    a table don't."""
    lines = [row[n] for row in table if row[n]]
    if len(lines) < fewest:
        return False
    wide = max(1, max(c[-1].right for c in lines) - min(c[0].left for c in lines))
    share = statistics.median_high((c[-1].right - c[0].left) / wide for c in lines)
    long = statistics.median_high(_letters(_plain(c)) for c in lines)
    return share >= filled and long >= letters


def _beside_text(table, cuts):
    """The gap between a table and the column of text it stands beside, if it does. Where a cell of
    a table goes on over several lines, its neighbours are empty beside most of them. Where numbers
    come next to it, it is the table's own first column, with long names."""
    last = len(cuts)
    for n, cut in ((0, cuts[0]), (last, cuts[-1])):
        others = [row for row in table if any(cell for m, cell in enumerate(row) if m != n)]
        text = [row for row in table if row[n]]
        if _is_running(table, n, 5, _FILLED_BESIDE, _PROSE_BESIDE):
            named = [any(ch.isalpha() for ch in _plain(row[1 - n // last])) for row in others]
            if len(others) * 10 >= len(text) * 6 and sum(named) * 2 > len(others):
                return cut
    return None


def _text(cell):
    return " ".join(p.text for p in cell)


def _joined(a, b):
    """Two lines of one cell."""
    if not a or not b:
        return a or b
    between = "" if a[-1] >= "\u2e80" and b[0] >= "\u2e80" else " "
    return a + between + b


def _cuts(rows, size):
    """Where nothing stands in any of the rows, but for a few that the reader ran together."""
    # The reader draws its boxes a little wide.
    slack = size * _CELLS_APART
    spans = [[(p.left + slack, p.right - slack) for p in row] for row in rows]
    sides = sorted({side for row in spans for span in row for side in span})
    empty = []
    for a, b in zip(sides, sides[1:]):
        crossing = sum(any(left < b and right > a for left, right in row) for row in spans)
        if crossing * 5 > len(rows):
            continue
        if empty and empty[-1][-1][1] == a:
            empty[-1].append((a, b, crossing))
        else:
            empty.append([(a, b, crossing)])
    kept, start = [], -math.inf
    for stretch in empty:
        a, b = stretch[0][0], stretch[-1][1]
        # A column that only one row has is a remark beside the table.
        beside = (
            sum(any(start <= (x + y) / 2 <= a for x, y in row) for row in spans),
            sum(any((x + y) / 2 >= b for x, y in row) for row in spans),
        )
        if b - a >= 3 * slack and min(beside) > 1:
            kept.append(_emptiest(stretch))
            start = b
    return kept


def _emptiest(stretch):
    """The widest part that the fewest rows cross."""
    fewest, parts = min(crossing for _, _, crossing in stretch), []
    for a, b, crossing in stretch:
        if crossing > fewest:
            continue
        if parts and parts[-1][1] == a:
            parts[-1] = (parts[-1][0], b)
        else:
            parts.append((a, b))
    return max(parts, key=lambda part: part[1] - part[0])


def _fits(row, cuts):
    """Whether a row's only text stays inside one column."""
    return not any(p.left < a and p.right > b for p in row for a, b in cuts)


def _table_at(rows, at, size):
    """The table that begins with this row: (where it ends, its cuts), or nothing."""
    if len(rows[at]) < 3:
        return None
    end, last = at + 1, at + 1
    while end < len(rows):
        step = _middle(rows[end]) - _middle(rows[end - 1])
        if step > size * _ROWS_APART:
            break
        if len(rows[end]) > 1:
            last = end + 1
        elif end - last >= 2:
            break
        end += 1
    while last - at >= _FEWEST_ROWS:
        several = [row for row in rows[at:last] if len(row) > 1]
        cuts = _cuts(several, size)
        odd = [n for n in range(at, last) if len(rows[n]) == 1 and not _fits(rows[n], cuts)]
        if len(cuts) >= 2 and not odd:
            # The last line of a cell, which stands alone under the table's last row.
            while last < end and _fits(rows[last], cuts) and _goes_on(rows, at, last, size):
                last += 1
            return last, cuts
        # Shorter by one row, or on a long page by more, so that it is over soon.
        shorter = last - max(1, (last - at) // 8)
        last = min(odd[0], shorter) if odd and len(cuts) >= 2 else shorter
    return None


def _middle(row):
    return statistics.mean(p.middle for p in row)


def _goes_on(rows, at, n, size):
    steps = [_middle(b) - _middle(a) for a, b in zip(rows[at:n], rows[at + 1 : n])]
    return _middle(rows[n]) - _middle(rows[n - 1]) < 0.8 * statistics.median(steps)


def _table(rows, cuts):
    """A table as Markdown. A line that is closer to the one above than the rows are to each other
    goes on with the cells above it."""
    table = [[_text(cell) for cell in row] for row in _in_columns(rows, cuts)]
    steps = [_middle(b) - _middle(a) for a, b in zip(rows, rows[1:])]
    most = max(sum(map(bool, cells)) for cells in table[1:])
    apart = statistics.median(
        step for step, cells in zip(steps, table[1:]) if sum(map(bool, cells)) == most
    )
    out = [table[0]]
    for step, cells in zip(steps, table[1:]):
        if step < 0.8 * apart and not all(cells):
            out[-1] = [_joined(a, b) for a, b in zip(out[-1], cells)]
        else:
            out.append(cells)
    return "\n".join(map(_line, [out[0], ["---"] * len(out[0]), *out[1:]]))


def _line(cells):
    return "| " + " | ".join(cell.replace("|", "/") for cell in cells) + " |"


def _plain(row):
    return " ".join(p.text for p in row)


def _is_its_head(row, first, cuts, size):
    """Whether a row names the columns of the table under it, if two names run together."""
    near = _middle(first) - _middle(row) <= size * _ROWS_APART
    return near and len(row) > 1 and all(_in_columns([row], cuts)[0])


def _parts(rows, size):
    """The rows from the top down, as (rows, cuts, gap): the tables with their cuts, a table and the
    text beside it with the gap between the two, and what stands between them with neither."""
    parts, at, since = [], 0, 0
    while at < len(rows):
        found = _table_at(rows, at, size)
        if not found:
            at += 1
            continue
        end, cuts = found
        if at > since and _is_its_head(rows[at - 1], rows[at], cuts, size):
            at -= 1
        table = _in_columns(rows[at:end], cuts)
        if not _is_prose(table, cuts):
            gap = _beside_text(table, cuts)
            if gap:
                while at > since and _fits(rows[at - 1], [gap]):
                    at -= 1
                while end < len(rows) and _fits(rows[end], [gap]):
                    end += 1
            parts += [(rows[since:at], None, None), (rows[at:end], cuts, gap)]
            since = end
        at = end
    return [part for part in [*parts, (rows[since:], None, None)] if part[0]]


def in_order(boxes, texts):
    """The page's text. `boxes` are each line's four corners, from its top left, clockwise."""
    pieces = _level(boxes, texts)
    if not pieces:
        return ""
    if len(pieces) > _MOST_PIECES:
        return "\n".join(map(_plain, _rows(pieces)))
    return "\n".join(_read(pieces, 0)).strip()


def _halves(rows, size):
    """The rows that stand in columns of the page itself: (from, to, the gaps), or nothing. Such a
    column has lines that go from one side of it to the other, and it may hold tables too. Where a
    table goes across the page below, its own columns start elsewhere."""
    left = min(p.left for row in rows for p in row)
    right = max(p.right for row in rows for p in row)
    at = 0
    while at < len(rows):
        gaps, end = _gaps(rows[at], left, right), at + 1
        while end < len(rows):
            more = _shared(gaps, _gaps(rows[end], left, right), size * _GUTTER)
            if not _inner(more, rows[at : end + 1]):
                break
            gaps, end = more, end + 1
        gaps = _inner(gaps, rows[at:end])
        if gaps and end - at >= _FEWEST_ROWS:
            columns = _in_columns(rows[at:end], gaps)
            edges = [_edge(column) for column in zip(*columns)]
            pages = [n for n, edge in enumerate(edges) if edge is not None]
            if len(pages) > 1 and len(pages) * 2 > len(edges):
                first, last = _stretch(columns, pages[-1], edges[pages[-1]], size)
                return at + first, at + last, gaps
        # A line above that reaches over a gap must not hide it.
        at += 1
    return None


def _edge(column):
    """Where the lines of a column of the page start, if it is one."""
    cells = [cell for cell in column if cell]
    if not cells:
        return None
    left, right = min(c[0].left for c in cells), max(c[-1].right for c in cells)
    whole = [
        p.left
        for cell in cells
        for p in cell
        if p.right - p.left >= (right - left) * _FILLED and _letters(p.text) >= _PROSE
    ]
    return statistics.median(whole) if len(whole) >= 3 else None


def _stretch(columns, n, edge, size):
    """From where to where the lines of column `n` start at this edge. Three in a row that don't are
    a table across the page, or something else, and so are the names of its columns above them."""
    cells = [row[n] for row in columns]
    near = [bool(cell) and abs(cell[0].left - edge) <= size for cell in cells]
    first = near.index(True) if True in near else 0
    last, elsewhere = first + 1, 0
    for at in range(first, len(cells)):
        if near[at]:
            last, elsewhere = at + 1, 0
        elif cells[at]:
            elsewhere += 1
            if elsewhere == 3:
                while last - 1 > first and sum(map(len, columns[last - 1])) > len(columns[0]):
                    last -= 1
                break
    # The other columns may begin a line higher and go on for longer.
    while first and not cells[first - 1] and _is_next(columns, first - 1, first, last):
        first -= 1
    while last < len(cells) and not cells[last] and _is_next(columns, last, last - 1, first - 1):
        last += 1
    return first, last


def _is_next(columns, at, nearest, farthest):
    """Whether a row goes on with its columns at the distance their lines have."""
    way = 1 if farthest > nearest else -1
    for n, cell in enumerate(columns[at]):
        lines = [_middle(columns[m][n]) for m in range(nearest, farthest, way) if columns[m][n]]
        steps = [abs(b - a) for a, b in zip(lines, lines[1:])]
        if cell and (not steps or abs(lines[0] - _middle(cell)) > statistics.median(steps) * 1.3):
            return False
    return True


def _read(pieces, depth):
    rows = _rows(pieces)
    size = statistics.median(p.height for p in pieces)
    found = _halves(rows, size) if depth < _DEEPEST else None
    if not found:
        return _across(rows, size, depth)
    at, end, gaps = found
    out = _across(rows[:at], size, depth) if at else []
    out += _one_by_one(_in_columns(rows[at:end], gaps), depth)
    below = [p for row in rows[end:] for p in row]
    return out + (_read(below, depth) if below else [])


def _across(rows, size, depth):
    out = []
    for part, cuts, gap in _parts(rows, size):
        if gap and depth < _DEEPEST:
            out += _one_by_one(_in_columns(part, [gap]), depth)
        elif cuts:
            out += ["", _table(part, cuts), ""]
        else:
            for rows, gaps in _blocks(part, size):
                columns = _in_columns(rows, gaps)
                if gaps and depth < _DEEPEST and _is_prose(columns, gaps):
                    out += _one_by_one(columns, depth)
                else:
                    out += map(_plain, rows)
    return out


def _one_by_one(columns, depth):
    """One column after the other."""
    out = []
    for column in zip(*columns):
        pieces = [p for cell in column for p in cell]
        if pieces:
            out += _read(pieces, depth + 1)
    return out
