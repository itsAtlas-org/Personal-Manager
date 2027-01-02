// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Two edits of one document, made into one: what changed here and what changed where it lives, since the
//! last version both had.
//!
//! It works on paragraphs, and on the blocks beside them (a table, a line, a thing PM only keeps), as the
//! document engine hands them out; a text file is given as one paragraph a line. A paragraph that only one
//! side touched is taken from that side, in a table each cell on its own. One that both changed is a
//! [`Clash`]: one side's stands, and the other's is told. Nothing here decides which, or throws anything
//! away unsaid.
//!
//! The answer is in the numbers of the newer file (`theirs`), so the engine can write it there: `was` is
//! that file, `now` what it shall be.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Map, Value};

/// Whose words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Side {
    /// Written in PM.
    Here,
    /// Where the document lives.
    There,
}

/// A place both changed.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Clash {
    /// What was there before, and what each made of it. Empty: it wasn't there, or was deleted.
    pub base: String,
    pub here: String,
    pub there: String,
    /// Whose stands.
    pub taken: Side,
}

#[derive(Debug, Default, PartialEq)]
pub struct Joined {
    pub was: Vec<Value>,
    pub now: Vec<Value>,
    pub clashes: Vec<Clash>,
}

/// Something that can't be carried into the other file: a picture or a note that isn't in it any more.
struct Cant;

/// The edit that made `was` into `now` here, and the one that made `base` into `theirs` there, as one.
/// `base` and `was` are the same document, as the engine gave it and as the editor says it. `takes` is asked
/// at each clash, by its number and what it is, whose stands. `None` when it can't be done.
pub fn join(
    base: &[Value],
    was: &[Value],
    now: &[Value],
    theirs: &[Value],
    takes: &mut dyn FnMut(usize, &Clash) -> Side,
) -> Option<Joined> {
    if base.len() != was.len() {
        return None;
    }
    let mut found = Vec::new();
    let (was, now) = Join {
        base,
        was,
        now,
        theirs,
        there: aligned(base, theirs),
        numbers: Numbers::default(),
        takes,
        clashes: &mut found,
    }
    .run()
    .ok()?;
    Some(Joined {
        was,
        now,
        clashes: found,
    })
}

/// The same two edits with nothing of `theirs` in the answer: what was made here, for the newer file. `None`
/// when something in it can't be carried there.
pub fn over(
    base: &[Value],
    was: &[Value],
    now: &[Value],
    theirs: &[Value],
) -> Option<(Vec<Value>, Vec<Value>)> {
    if base.len() != was.len() {
        return None;
    }
    let mut numbers = Numbers::default();
    for (i, there) in aligned(base, theirs).into_iter().enumerate() {
        if let Some((j, _)) = there {
            numbers.learn(&base[i], &theirs[j]);
        }
    }
    let now: Result<Vec<Value>, Cant> = now.iter().map(|block| numbers.carry(block)).collect();
    Some((theirs.to_vec(), now.ok()?))
}

/// Whether two documents say and show the same, as far as the editor can tell.
pub fn same(a: &[Value], b: &[Value]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| plain(a) == plain(b))
}

/// The lines of a text as the blocks of a page, and the text again.
pub fn lines(text: &str) -> Vec<Value> {
    text.split('\n')
        .enumerate()
        .map(|(n, line)| json!({ "t": "p", "k": n, "r": [{ "x": line }] }))
        .collect()
}

pub fn text_of(lines: &[Value]) -> String {
    lines.iter().map(words).collect::<Vec<_>>().join("\n")
}

/// Gives the lines of `now` the numbers they have in `was`. The editor of a text knows none.
pub fn numbered(was: &[Value], mut now: Vec<Value>) -> Vec<Value> {
    let pairs = aligned(was, &now);
    for line in &mut now {
        remove(line, "k");
    }
    for (place, pair) in pairs.iter().enumerate() {
        if let Some((n, _)) = pair {
            now[*n]["k"] = was[place]["k"].clone();
        }
    }
    now
}

// --- what a block says ---------------------------------------------------------------------------

pub(crate) const MARKS: [&str; 9] = ["b", "i", "u", "s", "v", "c", "h", "href", "code"];

fn kind(block: &Value) -> &str {
    block["t"].as_str().unwrap_or_default()
}

pub(crate) fn list<'a>(of: &'a Value, name: &str) -> &'a [Value] {
    of[name].as_array().map_or(&[], Vec::as_slice)
}

/// The same, to change them.
pub(crate) fn many<'a>(of: &'a mut Value, name: &str) -> impl Iterator<Item = &'a mut Value> {
    let list = of.get_mut(name).and_then(Value::as_array_mut);
    list.into_iter().flatten()
}

fn number(block: &Value) -> Option<i64> {
    block["k"].as_i64()
}

pub(crate) fn remove(of: &mut Value, name: &str) {
    if let Some(of) = of.as_object_mut() {
        of.remove(name);
    }
}

/// The words of a block.
pub fn words(block: &Value) -> String {
    match kind(block) {
        "p" => list(block, "r")
            .iter()
            .filter_map(|run| run["x"].as_str())
            .collect(),
        "table" => list(block, "rows")
            .iter()
            .map(|row| {
                let cells = list(row, "c").iter();
                cells
                    .map(|cell| all_words(list(cell, "b"), " "))
                    .collect::<Vec<_>>()
                    .join(" | ")
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => match block["x"].as_str() {
            Some(words) => words.to_string(),
            None => all_words(list(block, "b"), "\n"),
        },
    }
}

fn all_words(blocks: &[Value], between: &str) -> String {
    blocks.iter().map(words).collect::<Vec<_>>().join(between)
}

/// A block without what is only its place in the file, and without the looks the editor can't change: what
/// has to differ for it to count as changed.
pub(crate) fn plain(block: &Value) -> Value {
    let mut out = Map::new();
    out.insert("t".into(), block["t"].clone());
    match kind(block) {
        "p" => {
            let style = block["s"].as_str().unwrap_or_default();
            let side = block["a"].as_str().unwrap_or("left");
            out.insert("s".into(), json!([style, side]));
            if block["li"].is_object() {
                let li = &block["li"];
                out.insert("li".into(), json!([li["o"] == true, li["l"]]));
            }
            let mut runs: Vec<(Value, String)> = Vec::new();
            for run in list(block, "r") {
                if !run["at"].is_null() {
                    runs.push((json!({ "at": run["what"] }), String::new()));
                    continue;
                }
                let text = run["x"].as_str().unwrap_or_default();
                let marks: Map<String, Value> = MARKS
                    .iter()
                    .filter_map(|name| {
                        let value = &run[*name];
                        let off = value.is_null() || *value == false || *value == "";
                        let value = match value.as_str() {
                            Some(colour) if matches!(*name, "c" | "h") => {
                                colour.to_lowercase().into()
                            }
                            _ => value.clone(),
                        };
                        (!off).then(|| (name.to_string(), value))
                    })
                    .collect();
                match runs.last_mut() {
                    Some((last, held)) if *last == Value::Object(marks.clone()) => {
                        held.push_str(text);
                    }
                    _ if text.is_empty() => {}
                    _ => runs.push((Value::Object(marks), text.to_string())),
                }
            }
            out.insert("r".into(), json!(runs));
        }
        "table" => {
            let rows: Vec<Value> = list(block, "rows")
                .iter()
                .map(|row| {
                    let cells = list(row, "c").iter();
                    cells
                        .map(|cell| list(cell, "b").iter().map(plain).collect::<Value>())
                        .collect::<Value>()
                })
                .collect();
            out.insert("rows".into(), rows.into());
        }
        _ => {
            out.insert("x".into(), words(block).into());
        }
    }
    Value::Object(out)
}

// --- which is which ------------------------------------------------------------------------------

/// The most pairs compared one by one.
const MAX_PAIRS: usize = 1_000_000;
/// From here on two paragraphs are the same one, rewritten.
const ALIKE: f64 = 0.35;

/// For each block of `old`, the one in `new` it is now, and whether it didn't change.
pub(crate) fn aligned(old: &[Value], new: &[Value]) -> Vec<Option<(usize, bool)>> {
    let key = |block: &Value| plain(block).to_string();
    let a: Vec<String> = old.iter().map(key).collect();
    let b: Vec<String> = new.iter().map(key).collect();
    let mut out = vec![None; old.len()];
    let mut pairs = Vec::new();
    common(&a, &b, 0, 0, &mut pairs);
    for &(i, j) in &pairs {
        out[i] = Some((j, true));
    }
    // Between two that stayed are those that were rewritten, and those that came or went.
    pairs.push((old.len(), new.len()));
    let (mut i, mut j) = (0, 0);
    for (to_i, to_j) in pairs {
        for (x, y) in rewritten(&old[i..to_i], &new[j..to_j]) {
            out[i + x] = Some((j + y, false));
        }
        (i, j) = (to_i + 1, to_j + 1);
    }
    out
}

/// The longest run of equal entries in both, in order.
pub(crate) fn common(
    a: &[String],
    b: &[String],
    i: usize,
    j: usize,
    out: &mut Vec<(usize, usize)>,
) {
    let head = a.iter().zip(b).take_while(|(a, b)| a == b).count();
    out.extend((0..head).map(|n| (i + n, j + n)));
    let (a, b, i, j) = (&a[head..], &b[head..], i + head, j + head);
    let tail = a
        .iter()
        .rev()
        .zip(b.iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let (rest_a, rest_b) = (&a[..a.len() - tail], &b[..b.len() - tail]);
    if !rest_a.is_empty() && !rest_b.is_empty() {
        if rest_a.len() * rest_b.len() <= MAX_PAIRS {
            out.extend(
                best(rest_a.len(), rest_b.len(), |x, y| {
                    f64::from(rest_a[x] == rest_b[y])
                })
                .into_iter()
                .map(|(x, y)| (i + x, j + y)),
            );
        } else {
            // Too much to compare: by what is there only once in both, and what lies between.
            let (mut x, mut y) = (0, 0);
            for (to_x, to_y) in only_once(rest_a, rest_b) {
                common(&rest_a[x..to_x], &rest_b[y..to_y], i + x, j + y, out);
                out.push((i + to_x, j + to_y));
                (x, y) = (to_x + 1, to_y + 1);
            }
            if x > 0 {
                common(&rest_a[x..], &rest_b[y..], i + x, j + y, out);
            }
        }
    }
    let (from_a, from_b) = (i + rest_a.len(), j + rest_b.len());
    out.extend((0..tail).map(|n| (from_a + n, from_b + n)));
}

fn only_once(a: &[String], b: &[String]) -> Vec<(usize, usize)> {
    fn places(all: &[String]) -> HashMap<&String, Option<usize>> {
        let mut out = HashMap::new();
        for (n, entry) in all.iter().enumerate() {
            out.entry(entry)
                .and_modify(|at| *at = None)
                .or_insert(Some(n));
        }
        out
    }
    let there = places(b);
    let mut pairs: Vec<(usize, usize)> = places(a)
        .into_iter()
        .filter_map(|(entry, at)| Some((at?, (*there.get(entry)?)?)))
        .collect();
    pairs.sort_unstable();
    let order: Vec<usize> = pairs.iter().map(|pair| pair.1).collect();
    rising(&order).into_iter().map(|n| pairs[n]).collect()
}

/// The longest part of `places` that only rises, by where its entries stand.
fn rising(places: &[usize]) -> Vec<usize> {
    let mut ends: Vec<usize> = Vec::new();
    let mut before = vec![None; places.len()];
    for (n, place) in places.iter().enumerate() {
        let at = ends.partition_point(|&end| places[end] < *place);
        before[n] = at.checked_sub(1).map(|at| ends[at]);
        if at == ends.len() {
            ends.push(n);
        } else {
            ends[at] = n;
        }
    }
    let mut out = Vec::new();
    let mut at = ends.last().copied();
    while let Some(n) = at {
        out.push(n);
        at = before[n];
    }
    out.reverse();
    out
}

/// The pairs, in order, that are worth most together. Those worth nothing are none.
fn best(a: usize, b: usize, worth: impl Fn(usize, usize) -> f64) -> Vec<(usize, usize)> {
    let wide = b + 1;
    let mut sums = vec![0.0f64; (a + 1) * wide];
    for x in (0..a).rev() {
        for y in (0..b).rev() {
            let own = worth(x, y);
            let paired = if own > 0.0 {
                own + sums[(x + 1) * wide + y + 1]
            } else {
                0.0
            };
            sums[x * wide + y] = paired
                .max(sums[(x + 1) * wide + y])
                .max(sums[x * wide + y + 1]);
        }
    }
    let (mut x, mut y, mut out) = (0, 0, Vec::new());
    while x < a && y < b {
        let here = sums[x * wide + y];
        if here == sums[(x + 1) * wide + y] {
            x += 1;
        } else if here == sums[x * wide + y + 1] {
            y += 1;
        } else {
            out.push((x, y));
            (x, y) = (x + 1, y + 1);
        }
    }
    out
}

/// Which blocks of a stretch became which, when none of them stayed as it was.
fn rewritten(old: &[Value], new: &[Value]) -> Vec<(usize, usize)> {
    if old.is_empty() || new.is_empty() {
        return Vec::new();
    }
    let alone = old.len() == 1 && new.len() == 1;
    if old.len() * new.len() > MAX_PAIRS / 100 {
        return Vec::new();
    }
    let bag = |block: &Value| -> HashMap<String, usize> {
        let mut out = HashMap::new();
        for word in words(block).split_whitespace() {
            *out.entry(word.to_lowercase()).or_default() += 1;
        }
        out
    };
    let a: Vec<_> = old.iter().map(bag).collect();
    let b: Vec<_> = new.iter().map(bag).collect();
    best(old.len(), new.len(), |x, y| {
        if kind(&old[x]) != kind(&new[y]) {
            return 0.0;
        }
        let size = |bag: &HashMap<String, usize>| bag.values().sum::<usize>();
        let all = size(&a[x]) + size(&b[y]);
        let both: usize = a[x]
            .iter()
            .map(|(word, n)| *n.min(b[y].get(word).unwrap_or(&0)))
            .sum();
        #[allow(clippy::cast_precision_loss)]
        let alike = if all == 0 {
            1.0
        } else {
            (2 * both) as f64 / all as f64
        };
        // One in the place of one is that one, whatever it says now.
        if alike >= ALIKE {
            alike
        } else if alone {
            0.1
        } else {
            0.0
        }
    })
}

// --- the numbers of the newer file ---------------------------------------------------------------

/// What each number of the older file is in the newer one: blocks, and the things kept in a line.
#[derive(Default)]
struct Numbers {
    blocks: HashMap<i64, i64>,
    kept: HashMap<i64, i64>,
}

fn same_shape(a: &Value, b: &Value) -> bool {
    let widths = |of: &Value| -> Vec<usize> {
        list(of, "rows")
            .iter()
            .map(|row| list(row, "c").len())
            .collect()
    };
    widths(a) == widths(b)
}

impl Numbers {
    /// `old` is `new` now.
    fn learn(&mut self, old: &Value, new: &Value) {
        if let (Some(a), Some(b)) = (number(old), number(new)) {
            self.blocks.insert(a, b);
        }
        match kind(old) {
            "p" => {
                let kept = |of: &Value| -> Vec<i64> {
                    list(of, "r")
                        .iter()
                        .filter_map(|run| run["at"].as_i64())
                        .collect()
                };
                let (a, b) = (kept(old), kept(new));
                if a.len() == b.len() {
                    self.kept.extend(a.into_iter().zip(b));
                }
            }
            "table" if same_shape(old, new) => {
                for (row, other) in list(old, "rows").iter().zip(list(new, "rows")) {
                    self.learn(row, other);
                    for (cell, other) in list(row, "c").iter().zip(list(other, "c")) {
                        self.learn(cell, other);
                        let (a, b) = (list(cell, "b"), list(other, "b"));
                        if a.len() == b.len() {
                            for (a, b) in a.iter().zip(b) {
                                if kind(a) == kind(b) {
                                    self.learn(a, b);
                                }
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }

    /// A block written here, for the newer file.
    fn carry(&self, block: &Value) -> Result<Value, Cant> {
        let mut out = block.clone();
        let known = self.all_known(block);
        self.renumber(&mut out, known)?;
        Ok(out)
    }

    /// Whether everything in a table that had a number still has one. If not, it is a new table there.
    fn all_known(&self, block: &Value) -> bool {
        let known = |of: &Value| number(of).is_none_or(|k| self.blocks.contains_key(&k));
        kind(block) != "table"
            || (known(block)
                && list(block, "rows")
                    .iter()
                    .all(|row| known(row) && list(row, "c").iter().all(known)))
    }

    fn renumber(&self, block: &mut Value, keep: bool) -> Result<(), Cant> {
        let to = number(block).and_then(|k| self.blocks.get(&k)).copied();
        let is = kind(block).to_string();
        match to {
            Some(k) if keep => block["k"] = k.into(),
            _ if is == "keep" || (is == "table" && block["fixed"] == true) => return Err(Cant),
            _ => remove(block, "k"),
        }
        if is == "p" {
            for run in many(block, "r") {
                if let Some(at) = run["at"].as_i64() {
                    run["at"] = (*self.kept.get(&at).ok_or(Cant)?).into();
                }
            }
        }
        for row in many(block, "rows") {
            self.renumber(row, keep)?;
            for cell in many(row, "c") {
                self.renumber(cell, keep)?;
                for inner in many(cell, "b") {
                    self.renumber(inner, true)?;
                }
            }
        }
        Ok(())
    }
}

// --- the join ------------------------------------------------------------------------------------

/// What became here of one block of the older file.
#[derive(Clone, Default)]
struct Mine {
    /// Where it stands now: itself, and the rest of it when it was split.
    at: Vec<usize>,
    /// It was taken to another place.
    moved: bool,
}

/// What one block of the older file comes to.
#[derive(Default)]
struct Outcome {
    was: Option<Value>,
    now: Vec<Value>,
}

struct Join<'a> {
    base: &'a [Value],
    was: &'a [Value],
    now: &'a [Value],
    theirs: &'a [Value],
    there: Vec<Option<(usize, bool)>>,
    numbers: Numbers,
    takes: &'a mut dyn FnMut(usize, &Clash) -> Side,
    clashes: &'a mut Vec<Clash>,
}

impl Join<'_> {
    fn run(mut self) -> Result<(Vec<Value>, Vec<Value>), Cant> {
        for (i, there) in self.there.iter().enumerate() {
            if let Some((j, _)) = there {
                self.numbers.learn(&self.base[i], &self.theirs[*j]);
            }
        }
        let (mine, new_here) = self.mine();
        let mut outcomes = Vec::with_capacity(self.base.len());
        for (i, mine) in mine.iter().enumerate() {
            outcomes.push(self.outcome(i, mine)?);
        }

        // What is new there, by the block of the older file it stands before.
        let mut new_there: Vec<Vec<usize>> = vec![Vec::new(); self.base.len() + 1];
        let stayed: HashMap<usize, usize> = self
            .there
            .iter()
            .enumerate()
            .filter_map(|(i, there)| there.map(|(j, _)| (j, i)))
            .collect();
        let mut before = 0;
        for j in 0..self.theirs.len() {
            match stayed.get(&j) {
                Some(i) => before = i + 1,
                None => new_there[before].push(j),
            }
        }

        let (mut was, mut now) = (Vec::new(), Vec::new());
        for i in 0..=self.base.len() {
            let came: Vec<&Value> = new_there[i].iter().map(|&j| &self.theirs[j]).collect();
            was.extend(came.iter().map(|block| (*block).clone()));
            now.extend(came.iter().map(|block| (*block).clone()));
            let came: HashSet<String> = came
                .iter()
                .filter(|block| !words(block).trim().is_empty())
                .map(|block| plain(block).to_string())
                .collect();
            for new in &new_here[i] {
                match new {
                    // Both wrote the same there.
                    New::Block(n) if came.contains(&plain(&self.now[*n]).to_string()) => {}
                    New::Block(n) => now.push(self.numbers.carry(&self.now[*n])?),
                    New::Moved(from) => now.append(&mut outcomes[*from].now),
                }
            }
            if let Some(outcome) = outcomes.get_mut(i) {
                was.extend(outcome.was.take());
                if !mine[i].moved {
                    now.append(&mut outcome.now);
                }
            }
        }
        Ok((was, now))
    }

    /// Where each block of the older file is here now, and what is new, by the block it stands before.
    fn mine(&self) -> (Vec<Mine>, Vec<Vec<New>>) {
        let place: HashMap<i64, usize> = self
            .was
            .iter()
            .enumerate()
            .filter_map(|(i, block)| Some((number(block)?, i)))
            .collect();
        let of: Vec<Option<usize>> = self
            .now
            .iter()
            .map(|block| place.get(&number(block)?).copied())
            .collect();
        let mut seen = HashSet::new();
        let first: Vec<(usize, usize)> = of
            .iter()
            .enumerate()
            .filter_map(|(n, i)| i.filter(|i| seen.insert(*i)).map(|i| (n, i)))
            .collect();
        let order: Vec<usize> = first.iter().map(|pair| pair.1).collect();
        let stay: HashSet<usize> = rising(&order).into_iter().map(|n| first[n].0).collect();
        let first: HashSet<usize> = first.into_iter().map(|pair| pair.0).collect();

        let mut mine = vec![Mine::default(); self.was.len()];
        let mut new: Vec<Vec<New>> = (0..=self.was.len()).map(|_| Vec::new()).collect();
        let (mut before, mut last) = (0, None);
        for (n, i) in of.into_iter().enumerate() {
            match i {
                Some(i) if first.contains(&n) => {
                    mine[i].at.push(n);
                    if stay.contains(&n) {
                        before = i + 1;
                    } else {
                        mine[i].moved = true;
                        new[before].push(New::Moved(i));
                    }
                }
                // The rest of one that was split.
                Some(i) if last == Some(i) => mine[i].at.push(n),
                _ => new[before].push(New::Block(n)),
            }
            last = i;
        }
        (mine, new)
    }

    fn outcome(&mut self, i: usize, mine: &Mine) -> Result<Outcome, Cant> {
        let here: Vec<&Value> = mine.at.iter().map(|&n| &self.now[n]).collect();
        let untouched = here.len() == 1 && *here[0] == self.was[i];
        let there = self.there[i].map(|(j, same)| (&self.theirs[j], same));
        let keep = |block: &Value| Outcome {
            was: Some(block.clone()),
            now: vec![block.clone()],
        };
        match there {
            None if untouched || here.is_empty() => Ok(Outcome::default()),
            Some((block, _)) if untouched => Ok(keep(block)),
            Some((block, true)) if here.is_empty() => Ok(Outcome {
                was: Some(block.clone()),
                now: Vec::new(),
            }),
            Some((_, true)) => Ok(Outcome {
                was: Some(self.numbers.carry(&self.was[i])?),
                now: self.carry(&here)?,
            }),
            there => {
                let block = there.map(|(block, _)| block);
                if let Some(block) = block {
                    if here.len() == 1 {
                        if plain(here[0]) == plain(block) {
                            return Ok(keep(block));
                        }
                        if let Some(table) = self.cells(i, here[0], block)? {
                            return Ok(table);
                        }
                    }
                }
                let mut clash = Clash {
                    base: words(&self.base[i]),
                    here: here
                        .iter()
                        .map(|block| words(block))
                        .collect::<Vec<_>>()
                        .join("\n"),
                    there: block.map(words).unwrap_or_default(),
                    taken: Side::There,
                };
                let carried = self.carry(&here);
                let side = (self.takes)(self.clashes.len(), &clash);
                let mut out = Outcome {
                    was: block.cloned(),
                    now: block.cloned().into_iter().collect(),
                };
                if let (Side::Here, Ok(carried)) = (side, carried) {
                    clash.taken = Side::Here;
                    out.now = carried;
                }
                self.clashes.push(clash);
                Ok(out)
            }
        }
    }

    fn carry(&self, blocks: &[&Value]) -> Result<Vec<Value>, Cant> {
        blocks
            .iter()
            .map(|block| self.numbers.carry(block))
            .collect()
    }

    /// A table both changed, cell by cell, when it has the same rows and columns everywhere.
    fn cells(&mut self, i: usize, here: &Value, there: &Value) -> Result<Option<Outcome>, Cant> {
        let (base, was) = (&self.base[i], &self.was[i]);
        let numbers = |of: &Value| -> Vec<Vec<Option<i64>>> {
            let rows = list(of, "rows").iter();
            rows.map(|row| {
                let cells = list(row, "c").iter().map(number);
                std::iter::once(number(row)).chain(cells).collect()
            })
            .collect()
        };
        if kind(base) != "table"
            || kind(there) != "table"
            || !same_shape(base, there)
            || numbers(was) != numbers(here)
            || numbers(base) != numbers(was)
        {
            return Ok(None);
        }
        let (mut old, mut new) = (there.clone(), there.clone());
        for r in 0..list(base, "rows").len() {
            for c in 0..list(&base["rows"][r], "c").len() {
                let blocks = |of: &'_ Value| list(&of["rows"][r]["c"][c], "b").to_vec();
                let (base, was, now, theirs) =
                    (blocks(base), blocks(was), blocks(here), blocks(there));
                if was == now {
                    continue;
                }
                if base.len() != was.len() {
                    return Ok(None);
                }
                let (was, now) = Join {
                    base: &base,
                    was: &was,
                    now: &now,
                    theirs: &theirs,
                    there: aligned(&base, &theirs),
                    numbers: Numbers::default(),
                    takes: &mut *self.takes,
                    clashes: &mut *self.clashes,
                }
                .run()?;
                old["rows"][r]["c"][c]["b"] = was.into();
                new["rows"][r]["c"][c]["b"] = now.into();
            }
        }
        Ok(Some(Outcome {
            was: Some(old),
            now: vec![new],
        }))
    }
}

/// Something that stands where nothing of the older file stood.
enum New {
    Block(usize),
    Moved(usize),
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(k: i64, text: &str) -> Value {
        json!({ "t": "p", "k": k, "r": [{ "x": text }] })
    }
    fn fresh(text: &str) -> Value {
        json!({ "t": "p", "r": [{ "x": text }] })
    }
    fn page(texts: &[&str]) -> Vec<Value> {
        texts.iter().zip(1..).map(|(text, k)| p(k, text)).collect()
    }
    /// The same page in a file whose numbers are others.
    fn elsewhere(texts: &[&str]) -> Vec<Value> {
        let blocks = texts.iter().zip(101..);
        blocks.map(|(text, k)| p(k, text)).collect()
    }
    fn says(blocks: &[Value]) -> Vec<String> {
        blocks.iter().map(words).collect()
    }
    fn with(base: &[Value], now: &[Value], theirs: &[Value], side: Side) -> Joined {
        let joined = join(base, base, now, theirs, &mut |_, _| side).unwrap();
        // What is written over has to be what is there, or the engine refuses.
        assert_eq!(says(&joined.was), says(theirs));
        joined
    }

    const OLD: [&str; 4] = [
        "The plan for spring",
        "We meet on Monday at nine",
        "Bring the long list",
        "Ask about the garden",
    ];

    #[test]
    fn what_each_changed_is_in_it() {
        let base = page(&OLD);
        let mut now = base.clone();
        now[1] = p(2, "We meet on Tuesday at nine");
        now.push(fresh("And the keys"));
        let theirs = elsewhere(&[
            "News",
            "The plan for spring",
            "We meet on Monday at nine",
            "Bring the short list",
            "Ask about the garden",
        ]);
        let joined = with(&base, &now, &theirs, Side::Here);
        assert_eq!(
            says(&joined.now),
            [
                "News",
                "The plan for spring",
                "We meet on Tuesday at nine",
                "Bring the short list",
                "Ask about the garden",
                "And the keys"
            ]
        );
        assert_eq!(joined.clashes, []);
        // In the newer file's numbers: that is what it is written with.
        assert_eq!(joined.now[2]["k"], 103);
        assert!(joined.now[5]["k"].is_null());
    }

    #[test]
    fn nothing_new_there_is_the_edit_as_it_was_made() {
        let base = page(&OLD);
        let now = vec![
            base[2].clone(),
            base[0].clone(),
            p(4, "Ask about"),
            p(4, "the garden"),
            fresh("x"),
        ];
        let joined = with(&base, &now, &base, Side::There);
        assert_eq!((joined.was, joined.now), (base, now));
    }

    #[test]
    fn one_paragraph_that_both_changed_is_told_and_one_side_stands() {
        let base = page(&OLD);
        let mut now = base.clone();
        now[1] = p(2, "We meet on Tuesday at nine");
        let mut there = OLD;
        there[1] = "We meet on Monday at ten";
        for (side, stands) in [
            (Side::Here, "Tuesday at nine"),
            (Side::There, "Monday at ten"),
        ] {
            let joined = with(&base, &now, &elsewhere(&there), side);
            assert!(says(&joined.now)[1].ends_with(stands));
            assert_eq!(joined.now.len(), 4);
            assert_eq!(
                joined.clashes,
                [Clash {
                    base: OLD[1].into(),
                    here: "We meet on Tuesday at nine".into(),
                    there: there[1].into(),
                    taken: side,
                }]
            );
        }
        // Both made the same change: that is no clash.
        now[1] = p(2, there[1]);
        assert_eq!(
            with(&base, &now, &elsewhere(&there), Side::Here).clashes,
            []
        );
    }

    #[test]
    fn what_one_deleted_and_the_other_rewrote_is_asked_about() {
        let base = page(&OLD);
        let without: Vec<Value> = [0, 2, 3].map(|n| base[n].clone()).into();
        let mut there = OLD;
        there[1] = "We meet on Monday at ten";
        let joined = with(&base, &without, &elsewhere(&there), Side::There);
        assert_eq!(says(&joined.now), there);
        assert_eq!(joined.clashes[0].here, "");

        let mut now = base.clone();
        now[1] = p(2, "We meet on Tuesday at nine");
        let theirs = elsewhere(&[OLD[0], OLD[2], OLD[3]]);
        let joined = with(&base, &now, &theirs, Side::Here);
        assert_eq!(says(&joined.now), says(&now));
        assert!(joined.now[1]["k"].is_null());
        assert_eq!(joined.clashes[0].there, "");
        // Deleted there and untouched here, it is gone without a question.
        assert_eq!(with(&base, &base, &theirs, Side::Here).clashes, []);
    }

    #[test]
    fn a_paragraph_that_was_moved_here_and_changed_there_is_both() {
        let base = page(&OLD);
        let now: Vec<Value> = [1, 2, 3, 0].map(|n| base[n].clone()).into();
        let mut there = OLD;
        there[0] = "The plan for summer";
        let joined = with(&base, &now, &elsewhere(&there), Side::Here);
        assert_eq!(
            says(&joined.now),
            [OLD[1], OLD[2], OLD[3], "The plan for summer"]
        );
        assert_eq!(joined.clashes, []);
    }

    fn table(first: i64, cells: [[&str; 2]; 2]) -> Value {
        let mut k = first;
        let mut next = || {
            k += 1;
            k
        };
        let rows: Vec<Value> = cells
            .iter()
            .map(|row| {
                let row_k = next();
                let row: Vec<Value> = row
                    .iter()
                    .map(|text| json!({ "k": next(), "b": [p(next(), text)] }))
                    .collect();
                json!({ "k": row_k, "c": row })
            })
            .collect();
        json!({ "t": "table", "k": first, "rows": rows })
    }

    #[test]
    fn a_table_is_joined_cell_by_cell_and_as_a_whole_when_its_shape_changed() {
        let base = [table(1, [["a one", "b one"], ["c one", "d one"]])];
        let now = [table(1, [["a one", "b two"], ["c one", "d one"]])];
        let theirs = [table(51, [["a one", "b one"], ["c two", "d one"]])];
        let joined = with(&base, &now, &theirs, Side::Here);
        assert_eq!(says(&joined.now), ["a one | b two\nc two | d one"]);
        assert_eq!(joined.clashes, []);
        assert_eq!(joined.now[0]["rows"][0]["c"][1]["k"], 55);

        let mut longer = theirs.clone();
        let row = json!({ "k": 90, "c": [{ "k": 91, "b": [p(92, "e")] }, { "k": 93, "b": [p(94, "f")] }] });
        longer[0]["rows"].as_array_mut().unwrap().push(row);
        let joined = with(&base, &now, &longer, Side::There);
        assert_eq!((joined.now, joined.clashes.len()), (longer.to_vec(), 1));
        // Ours over it is a new table there: its rows aren't that file's.
        let joined = with(&base, &now, &longer, Side::Here);
        assert!(joined.now[0]["k"].is_null() && joined.now[0]["rows"][0]["k"].is_null());
    }

    #[test]
    fn a_picture_goes_with_its_paragraph_and_one_that_is_gone_cant() {
        let pic = |k: i64, at: i64, text: &str| json!({ "t": "p", "k": k, "r": [{ "x": text }, { "at": at, "what": "picture" }] });
        let base = [pic(1, 1, "See the map here"), p(2, "and the end")];
        let now = [pic(1, 1, "See the new map here"), p(2, "and the end")];
        let theirs = [
            p(7, "Above"),
            pic(8, 5, "See the map here"),
            p(9, "and the end"),
        ];
        let joined = with(&base, &now, &theirs, Side::Here);
        assert_eq!(joined.now[1]["r"][1]["at"], 5);

        let theirs = [p(8, "See the map over here"), p(9, "and the end")];
        let joined = with(&base, &now, &theirs, Side::Here);
        assert_eq!(joined.now, theirs);
        assert_eq!(joined.clashes[0].taken, Side::There);
    }

    #[test]
    fn looks_the_editor_cant_change_make_no_difference() {
        let base = [json!({ "t": "p", "k": 1, "in": 10, "r": [
            { "x": "Two ", "c": "#FF0000", "look": { "f": 12 } }, { "x": "words", "c": "#ff0000" }
        ] })];
        let was = [json!({ "t": "p", "k": 1, "r": [{ "x": "Two words", "c": "#ff0000" }] })];
        let now = [json!({ "t": "p", "k": 1, "r": [{ "x": "Two more words", "c": "#ff0000" }] })];
        let mut theirs = base.clone();
        theirs[0]["in"] = 40.into();
        theirs[0]["k"] = 3.into();
        assert!(same(&base, &was));
        let joined = join(&base, &was, &now, &theirs, &mut |_, _| unreachable!()).unwrap();
        assert_eq!(joined.was[0]["r"], was[0]["r"]);
        assert_eq!(joined.now[0]["r"], now[0]["r"]);
        assert_eq!(joined.now[0]["k"], 3);
    }

    #[test]
    fn a_text_is_joined_line_by_line() {
        let base = lines("one line here\ntwo lines there\n\nthree of them");
        let mine = "one line here now\ntwo lines there\n\nthree of them\nfour";
        let now = numbered(&base, lines(mine));
        let theirs = lines("one line here\ntwo lines there\n\nthree of these");
        let joined = join(&base, &base, &now, &theirs, &mut |_, _| unreachable!()).unwrap();
        assert_eq!(
            text_of(&joined.now),
            "one line here now\ntwo lines there\n\nthree of these\nfour"
        );
    }

    /// Whatever two people do, the words of both are in the result or told as a clash.
    #[test]
    fn nothing_is_lost_unsaid() {
        let mut seed = 7u64;
        let mut roll = |most: usize| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            usize::try_from(seed >> 33).unwrap() % most
        };
        for round in 0..400 {
            let base: Vec<Value> = (0..8)
                .map(|n| p(n, &format!("line {n} says some words about n{n}")))
                .collect();
            let mut edit = |who: &str, numbers: bool| {
                let mut out = base.clone();
                let mut added = Vec::new();
                for step in 0..3 {
                    let at = roll(out.len());
                    let word = format!("{who}{round}x{step}");
                    match roll(4) {
                        0 => {
                            out.remove(at);
                        }
                        1 => {
                            let block = fresh(&format!("a new line of {word}"));
                            out.insert(at, block);
                            added.push(word);
                        }
                        2 => {
                            let block = out.remove(at);
                            let to = roll(out.len() + 1);
                            out.insert(to, block);
                        }
                        _ => {
                            let text = format!("{} {word}", words(&out[at]));
                            out[at]["r"] = json!([{ "x": text }]);
                            added.push(word);
                        }
                    }
                }
                if !numbers {
                    for (n, block) in out.iter_mut().enumerate() {
                        block["k"] = (100 + n).into();
                    }
                }
                let there: String = all_words(&out, " ");
                added.retain(|word| there.contains(word.as_str()));
                (out, added)
            };
            let (now, mine) = edit("here", true);
            let (theirs, other) = edit("there", false);
            let side = [Side::Here, Side::There][round % 2];
            let joined = with(&base, &now, &theirs, side);
            let clashes = serde_json::to_string(&joined.clashes).unwrap();
            let result = all_words(&joined.now, " ") + &clashes;
            for word in mine.iter().chain(&other) {
                assert!(
                    result.contains(word.as_str()),
                    "{word} is lost in round {round}"
                );
            }
        }
    }

    #[test]
    fn one_edit_over_the_other_has_its_numbers() {
        let base = page(&OLD);
        let now = [
            p(2, "We meet on Tuesday at nine"),
            base[0].clone(),
            fresh("New"),
        ];
        let theirs = elsewhere(&["News", OLD[0], "We meet on Monday at ten", OLD[2]]);
        let (was, now) = over(&base, &base, &now, &theirs).unwrap();
        assert_eq!(was, theirs);
        assert_eq!(says(&now), ["We meet on Tuesday at nine", OLD[0], "New"]);
        assert_eq!((&now[0]["k"], &now[1]["k"]), (&json!(103), &json!(102)));
    }

    #[test]
    fn a_long_text_is_compared_too() {
        let old: Vec<String> = (0..4_000).map(|n| format!("line {n}")).collect();
        let mut here = old.clone();
        here[10] = "line 10 changed here".into();
        here.insert(3_000, "new here".into());
        let mut there = old.clone();
        there[3_990] = "line 3990 changed there".into();
        there.remove(20);
        let base = lines(&old.join("\n"));
        let now = numbered(&base, lines(&here.join("\n")));
        let joined = with(&base, &now, &lines(&there.join("\n")), Side::Here);
        assert_eq!(joined.clashes, []);
        let text = text_of(&joined.now);
        for wanted in ["line 10 changed here\n", "\nnew here\n", "changed there"] {
            assert!(text.contains(wanted));
        }
        assert!(!text.contains("line 20\n") && joined.now.len() == 4_000);
    }
}
