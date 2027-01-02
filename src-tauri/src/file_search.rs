// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One look through the person's files for an answer: embed the searches, take the candidates of each,
//! put the text of connected files in their summaries' place, and let the reranker judge what is there.
//!
//! Chat and the Focus box ask through `commands::conversations::retrieve_grounding`, and the test bench
//! (`search_bench`) through the same [`Look::search`], so what the bench measures is what an answer gets.

use std::future::Future;

use crate::error::Result;
use crate::model_gateway::ModelGateway;
use crate::retrieval::{self, Reranker, RetrievedChunk, Search};
use crate::tags::PinnedTag;
use crate::AppState;

/// What is looked for, and how.
pub(crate) struct Look<'a> {
    /// The searches the answer makes ([`retrieval::searches_for`]), the one that says most last.
    pub(crate) searches: &'a [Search],
    pub(crate) project: Option<String>,
    pub(crate) pinned_tags: Vec<PinnedTag>,
    /// How many passages the answer gets, which is the person's own setting.
    pub(crate) k: usize,
    pub(crate) rerank: bool,
}

/// Every candidate of each search, best first, with the best score among them.
pub(crate) struct Judged(pub(crate) Vec<(Vec<RetrievedChunk>, Option<f32>)>);

impl Judged {
    /// The passages the answer gets, and the best score of any candidate: the confidence gate's signal.
    pub(crate) fn choose(self, k: usize) -> (Vec<RetrievedChunk>, Option<f32>) {
        let found = self.0.into_iter();
        let chosen = found.map(|(ranked, top)| (retrieval::select_top_k(ranked, k), top));
        retrieval::select_together(chosen.collect(), k)
    }
}

impl Look<'_> {
    /// `read` gives a connected file's text, or is `None` where connected files aren't read for this
    /// answer. `join` adds what was found elsewhere to the last search. `None` when the embedder didn't
    /// answer for every search. Blocking, and no DB guard is held across the sidecar or a read.
    pub(crate) fn search<F>(
        self,
        state: &AppState,
        gateway: &ModelGateway<'_>,
        read: Option<impl FnMut(i64, Vec<usize>) -> F>,
        join: Option<impl FnOnce(Vec<RetrievedChunk>) -> Result<Vec<RetrievedChunk>>>,
    ) -> Result<Option<Judged>>
    where
        F: Future<Output = Result<String>> + Send + 'static,
    {
        let (searches, k) = (self.searches, self.k);
        let texts: Vec<String> = searches.iter().map(|s| s.text.clone()).collect();
        // Without the model (not downloaded, or a file of it wasn't the one PM knows) the words still
        // find a lot, and an answer from them is better than one that saw no file.
        let embeddings = gateway.embed_query(&texts).unwrap_or_else(|e| {
            eprintln!("file-search: searching by words only: {e}");
            vec![Vec::new(); texts.len()]
        });
        if embeddings.len() != searches.len() {
            return Ok(None);
        }

        // Fuse under the lock, then drop it before reranking: the cross-encoder is a sidecar call that
        // can block on a model download.
        let pools = {
            let conn = state.conn()?;
            searches
                .iter()
                .zip(&embeddings)
                .map(|(search, embedding)| {
                    let q = retrieval::RetrieveQuery {
                        text: &search.text,
                        embedding,
                        k,
                        filters: retrieval::Filters {
                            project: self.project.clone(),
                            pinned_tags: self.pinned_tags.clone(),
                            exclude_chat: search.exclude_chat,
                            echoes_of: search.echoes_of.clone(),
                            ..Default::default()
                        },
                        strategy: retrieval::Strategy::HybridRrf,
                    };
                    retrieval::retrieve_fused(&conn, &q)
                })
                .collect::<Result<Vec<_>>>()?
        };
        let mut pools = match read {
            Some(read) => {
                crate::connector_text::read_into(state, gateway, searches, pools, k, read)?
            }
            None => pools,
        };
        join_last(&mut pools, join)?;
        // The whole pool is judged, and only then cut to `k` ([`Judged::choose`]). Reranking off falls
        // back to the fused order.
        let reranker = self.rerank.then_some(gateway as &dyn Reranker);
        let judged = searches
            .iter()
            .zip(pools)
            .map(|(search, pool)| {
                retrieval::rerank_scored(reranker, &search.text, retrieval::one_summary_each(pool))
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(Some(Judged(judged)))
    }
}

/// What `join` adds goes among the passages of the last search, the one that says most. Without it they
/// all stay as they are.
fn join_last<P: Default>(
    pools: &mut Vec<P>,
    join: Option<impl FnOnce(P) -> Result<P>>,
) -> Result<()> {
    if let Some(join) = join {
        let pool = pools.pop().unwrap_or_default();
        pools.push(join(pool)?);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_live_search_joins_the_last_search_and_without_one_every_passage_stays() {
        let add = |mut pool: Vec<u8>| {
            pool.push(9);
            Ok(pool)
        };
        let mut pools = vec![vec![1], vec![2, 3]];
        join_last(&mut pools, false.then_some(add)).unwrap();
        assert_eq!(pools, [vec![1], vec![2, 3]]);
        join_last(&mut pools, Some(add)).unwrap();
        assert_eq!(pools, [vec![1], vec![2, 3, 9]]);
    }
}
