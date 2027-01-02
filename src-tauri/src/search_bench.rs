// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The test bench for search (#1708): PM's own search, with its real models, over made-up files in four
//! languages, and how often the right passage is found. Run by hand with `just search-bench`, never in CI:
//! it downloads the models and takes its time. `tests/search-bench/README.md` says how to use it.
//!
//! The files go into a store as an import and a connector put them there, and each question goes through
//! [`Look::search`], which is what Chat and the Focus box ask. Only the models' answers are remembered
//! between runs ([`engine`]), so a run always measures the search as the code has it now.

mod engine;
mod questions;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use serde::Serialize;

use self::engine::Engine;
use self::questions::{Bench, Needed, Question, LANGUAGES};
use crate::error::{Error, Result};
use crate::file_search::{Judged, Look};
use crate::index_only::PointerInput;
use crate::model_gateway::ModelGateway;
use crate::retrieval::{self, Before, Reranker, RetrievedChunk};
use crate::{db, ingest, registry, AppState};

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/// How many questions are asked once more to time them, with no remembered answers.
const TIMED: usize = 9;

/// A candidate the reranker judged, in the order the search left them.
#[derive(Serialize)]
struct Candidate {
    /// Which of the needed passages it is.
    answers: Vec<usize>,
    /// It is the replaced version's passage about the same.
    old: bool,
    score: f32,
    replaced: bool,
}

#[derive(Serialize)]
struct Asked<'a> {
    kind: &'a str,
    text: &'a str,
    /// Whether any of the files that answer is a connected one.
    connected: bool,
    needs: usize,
    /// The place of each needed passage, from 1: those the answer gets, then the other candidates.
    places: Vec<Option<usize>>,
    /// The place of the replaced version's passage.
    old_place: Option<usize>,
    /// How many passages the answer gets, and their characters.
    sent: usize,
    characters: usize,
    top_score: Option<f32>,
    candidates: Vec<Candidate>,
}

#[derive(Serialize)]
struct Run<'a> {
    embedder: &'a str,
    reranker: &'a str,
    language: &'a str,
    files: usize,
    passages: i64,
    /// Below this best score the confidence gate calls a match weak.
    threshold: f32,
    /// A question from its words to its passages, in the middle of [`TIMED`].
    seconds: f64,
    /// The engine's memory with both models at work.
    memory: u64,
    asked: Vec<Asked<'a>>,
}

/// The files of one language in a store of their own.
struct Filled {
    state: AppState,
    /// What each document says, for when a connected one is read for an answer.
    texts: Arc<HashMap<i64, String>>,
    /// The document of each of the bench's files.
    ids: Vec<i64>,
    // After the state, so the store is closed before its folder goes.
    _folder: tempfile::TempDir,
}

fn fill(bench: &Bench, engine: Engine, embedder: &registry::ModelEntry) -> Filled {
    let folder = tempfile::tempdir().unwrap();
    let state = AppState::for_tests(folder.path(), KEY);
    std::fs::create_dir_all(state.markdown_io_to_read().unwrap().0).unwrap();
    {
        let conn = state.conn().unwrap();
        db::set_selected_embedder(&conn, embedder.id).unwrap();
        db::ensure_vec_dim(&conn, embedder.dimension).unwrap();
    }
    let mut engine = engine;
    let answer = move |method: &str, params: &_| engine.answer(method, params);
    state.sidecar.answer_with(answer);

    let gateway = state.gateway(&state.conn().unwrap()).unwrap();
    let ids: Vec<i64> = bench
        .files
        .iter()
        .enumerate()
        .map(|(n, file)| match file.connected {
            true => {
                let found = PointerInput {
                    source_id: format!("gdrive:someone@example.com:F{n}"),
                    title: file.title.clone(),
                    external_ref: None,
                    source_modified_at: None,
                    source_content_hash: None,
                    body: file.text.clone(),
                    read_by: None,
                    source_parent_folder_id: None,
                    source_parent_folder_name: None,
                    source_folder_path: None,
                    source_author: None,
                    source_last_modified_by: None,
                    source_created_at: None,
                    source_size_bytes: None,
                };
                let added = crate::index_only::register_pointer(&state, &gateway, found);
                added.unwrap().document.id
            }
            false => ingest::import_text(&state, &gateway, &file.title, &file.text).unwrap(),
        })
        .collect();
    for (file, old) in bench.files.iter().zip(&ids) {
        if let Some(new) = file.replaced_by {
            crate::versions::mark(&state.conn().unwrap(), *old, ids[new]).unwrap();
        }
    }
    let texts = ids.iter().zip(&bench.files);
    // Trimmed, as `fetch_index_only_body`'s reading does: any other text counts as a changed file.
    let texts = texts.map(|(id, file)| (*id, file.text.trim().to_string()));
    let texts = texts.collect();
    Filled {
        state,
        texts: Arc::new(texts),
        ids,
        _folder: folder,
    }
}

fn in_one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

impl Filled {
    fn gateway(&self) -> ModelGateway<'_> {
        self.state.gateway(&self.state.conn().unwrap()).unwrap()
    }

    /// What PM finds for `question`, as it would for an answer.
    fn look(&self, gateway: &ModelGateway<'_>, question: &Question, k: usize) -> Judged {
        let before = Before::of(question.before.as_deref(), None);
        let searches = retrieval::searches_for(&question.text, before.as_ref(), None);
        let look = Look {
            searches: &searches,
            project: None,
            pinned_tags: Vec::new(),
            k,
            rerank: true,
            mod_visible: false,
        };
        let read = |id, _pages| {
            let text = self.texts.get(&id).cloned();
            async move { text.ok_or_else(|| Error::Other("no such file".into())) }
        };
        let nothing_more = None::<fn(Vec<RetrievedChunk>) -> Result<Vec<RetrievedChunk>>>;
        let found = look.search(&self.state, gateway, Some(read), nothing_more);
        found.unwrap().expect("the embedder answered")
    }

    fn answers(&self, chunk: &RetrievedChunk, needed: &Needed) -> bool {
        chunk.document_id == self.ids[needed.file]
            && !chunk.summary_only
            && in_one_line(&chunk.content).contains(&in_one_line(&needed.words))
    }

    fn ask<'a>(
        &self,
        bench: &'a Bench,
        gateway: &ModelGateway<'_>,
        question: &'a Question,
        k: usize,
    ) -> Asked<'a> {
        let judged = self.look(gateway, question, k);
        let all: Vec<RetrievedChunk> = judged.0.iter().flat_map(|(c, _)| c.clone()).collect();
        let (chosen, top_score) = judged.choose(k);
        let (sent, characters) = (
            chosen.len(),
            chosen.iter().map(|c| c.content.chars().count()).sum(),
        );
        let mut order = chosen;
        for chunk in all {
            if !order.iter().any(|c| c.chunk_id == chunk.chunk_id) {
                order.push(chunk);
            }
        }
        let place = |needed: &Needed| {
            let at = order.iter().position(|c| self.answers(c, needed));
            at.map(|at| at + 1)
        };
        let texts: Vec<String> = order.iter().map(retrieval::rerank_text).collect();
        let texts: Vec<&str> = texts.iter().map(String::as_str).collect();
        let scores = gateway.scores(&question.text, &texts).unwrap().unwrap();
        let candidates = order.iter().zip(scores).map(|(chunk, score)| Candidate {
            answers: (0..question.needs.len())
                .filter(|&n| self.answers(chunk, &question.needs[n]))
                .collect(),
            old: question
                .old
                .as_ref()
                .is_some_and(|o| self.answers(chunk, o)),
            score,
            replaced: chunk.replaced_by.is_some(),
        });
        Asked {
            kind: question.kind,
            text: &question.text,
            connected: question.needs.iter().any(|n| bench.files[n.file].connected),
            needs: question.needs.len(),
            places: question.needs.iter().map(place).collect(),
            old_place: question.old.as_ref().and_then(place),
            sent,
            characters,
            top_score,
            candidates: candidates.collect(),
        }
    }
}

/// See `tests/search-bench/README.md`. `PM_BENCH_FOLDER` is where the engine, its models and what they
/// answered are kept, `PM_BENCH_OUT` the file the numbers go to; `PM_BENCH_LANGUAGES`, `PM_BENCH_MODELS`
/// (`english`, `multilingual`), `PM_BENCH_ARTICLES` (a folder) and `PM_BENCH_PASSAGES` are optional.
#[test]
#[ignore = "downloads the search models and takes its time; run by hand with `just search-bench`"]
fn measure_the_search() {
    // A panic and not a return, which would pass having proved nothing.
    let needed = |name: &str| {
        let set = std::env::var(name);
        PathBuf::from(set.unwrap_or_else(|_| panic!("set {name}, or run `just search-bench`")))
    };
    let list = |name: &str| -> Option<Vec<String>> {
        let set = std::env::var(name).ok().filter(|set| !set.is_empty())?;
        Some(set.split(',').map(str::to_owned).collect())
    };
    let (folder, out) = (needed("PM_BENCH_FOLDER"), needed("PM_BENCH_OUT"));
    let languages = list("PM_BENCH_LANGUAGES").unwrap_or(LANGUAGES.map(String::from).to_vec());
    let models = list("PM_BENCH_MODELS").unwrap_or(vec!["english".into(), "multilingual".into()]);
    let articles = std::env::var("PM_BENCH_ARTICLES").ok().map(PathBuf::from);
    let passages = std::env::var("PM_BENCH_PASSAGES").ok();
    let k = passages.map_or(retrieval::DEFAULT_TOP_K, |k| k.parse().unwrap());

    let benches: Vec<(String, Bench)> = languages
        .into_iter()
        .map(|language| {
            let mut bench = Bench::of(&language);
            if let Some(articles) = &articles {
                let file = articles.join(format!("{language}.json"));
                let file = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
                bench.add_articles(&file);
            }
            (language, bench)
        })
        .collect();
    let mut runs = Vec::new();
    for embedder in registry::selectable_embedders() {
        let name = if embedder.multilingual {
            "multilingual"
        } else {
            "english"
        };
        if !models.iter().any(|m| m == name) {
            continue;
        }
        for (language, bench) in &benches {
            // The English models aren't offered for anything else.
            if embedder.multilingual || language == "en" {
                eprintln!("{name}, {language}: {} questions", bench.questions.len());
                runs.push(run(&folder, &embedder, language, bench, k));
            }
        }
    }
    let result = serde_json::json!({
        "passages": k,
        "runs": runs,
        "downloads": engine::downloads(&folder),
    });
    std::fs::write(out, serde_json::to_vec(&result).unwrap()).unwrap();
}

fn run<'a>(
    folder: &Path,
    embedder: &registry::ModelEntry,
    language: &'a str,
    bench: &'a Bench,
    k: usize,
) -> Run<'a> {
    let asks_again = Arc::new(AtomicBool::new(false));
    let engine = Engine::in_folder(folder, asks_again.clone());
    let filled = fill(bench, engine, embedder);
    let gateway = filled.gateway();
    let passages = {
        let conn = filled.state.conn().unwrap();
        let count = "SELECT count(*) FROM chunk_vec";
        conn.query_row(count, [], |r| r.get(0)).unwrap()
    };
    eprintln!("  {} files, {passages} passages indexed", bench.files.len());
    let questions = bench.questions.iter();
    let asked = questions
        .map(|question| filled.ask(bench, &gateway, question, k))
        .collect();

    asks_again.store(true, Ordering::Relaxed);
    let apart = bench.questions.len().div_ceil(TIMED + 1);
    let mut times: Vec<f64> = bench
        .questions
        .iter()
        .step_by(apart)
        .map(|question| {
            let start = Instant::now();
            filled.look(&gateway, question, k).choose(k);
            start.elapsed().as_secs_f64()
        })
        .collect();
    // The first one loaded the models.
    times.remove(0);
    times.sort_by(f64::total_cmp);
    Run {
        embedder: embedder.id,
        reranker: registry::reranker_for(embedder).id,
        language,
        files: bench.files.len(),
        passages,
        threshold: registry::weak_below(&registry::reranker_for(embedder)),
        seconds: times[times.len() / 2],
        memory: engine::memory(),
        asked,
    }
}
