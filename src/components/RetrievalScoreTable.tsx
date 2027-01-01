// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The hybrid-retrieval score table (card 7H) shared by the Developer-mode retrieval panel (DevView) and
// the in-chat "Explain retrieval" panel (RetrievalExplainPanel). Both render the same DevRetrievalRow[]
// with the same columns, so the table body + vec cell live here once. Each caller keeps its own summary
// line above the table and its own empty-state below — those legitimately differ (Dev shows rrf-k /
// half-life; the wording of the "no candidates" line differs), so they are NOT part of this component.

import type { DevRetrievalRow } from "../lib/types";
import { HScroll } from "./ui";
import { say } from "../kit/lib/words";

/** The vector branch's cell: the raw `vec0` distance (lower = nearer), with its KNN rank on hover.
 *  "—" when the chunk surfaced via the keyword branch only. */
export function vecCell(r: DevRetrievalRow): { text: string; title: string } {
  if (r.vector_rank == null) return { text: "—", title: say("not in the vector branch") };
  const dist = r.vector_distance != null ? r.vector_distance.toFixed(3) : "?";
  return { text: dist, title: say("vector rank {vectorRank}", { vectorRank: r.vector_rank }) };
}

/** The `# / chunk / vec / kw / fused / decay / rerank` table for a non-empty candidate set. */
export function RetrievalScoreTable({ rows }: { rows: DevRetrievalRow[] }) {
  return (
    <HScroll className="mt-2">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="text-ink3">
            <th className="py-1 pr-2 font-medium">#</th>
            <th className="py-1 pr-2 font-medium">{say("chunk")}</th>
            <th className="py-1 pr-2 text-right font-medium">{say("vec")}</th>
            <th className="py-1 pr-2 text-right font-medium">{say("kw")}</th>
            <th className="py-1 pr-2 text-right font-medium">{say("fused")}</th>
            <th className="py-1 pr-2 text-right font-medium">{say("decay")}</th>
            <th className="py-1 text-right font-medium">{say("rerank")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const vec = vecCell(r);
            return (
              <tr key={r.chunk_id} className="border-t border-rule align-top">
                <td className="py-1 pr-2 font-num text-ink3">{r.final_rank + 1}</td>
                <td className="py-1 pr-2">
                  <div className="text-ink2">
                    {r.title}
                    {r.heading ? <span className="text-ink3"> §{r.heading}</span> : null}
                    {/* A pinned chunk was fused twice (once globally, once through the pinned
                        sub-branches), so without saying so its fused score reads as unexplainable
                        against the vec/kw columns beside it. */}
                    {r.pinned ? (
                      <span
                        className="ml-1 text-[0.6875rem] text-accent-text"
                        title={say(
                          "lifted by an @tag pin — fused through the pinned sub-branches too",
                        )}
                      >
                        {say("pinned")}
                      </span>
                    ) : null}
                    {r.with_before ? (
                      <span
                        className="ml-1 text-[0.6875rem] text-accent-text"
                        title={say(
                          "found by searching this question together with the one before it",
                        )}
                      >
                        {say("with the question before")}
                      </span>
                    ) : null}
                  </div>
                  <div className="max-w-md whitespace-pre-wrap break-words text-ink3">
                    {r.preview}
                  </div>
                </td>
                <td className="py-1 pr-2 text-right font-num text-ink3" title={vec.title}>
                  {vec.text}
                </td>
                <td className="py-1 pr-2 text-right font-num text-ink3">{r.keyword_rank ?? "—"}</td>
                <td className="py-1 pr-2 text-right font-num text-ink3">
                  {r.fused_score.toFixed(4)}
                </td>
                <td className="py-1 pr-2 text-right font-num text-ink3">
                  {r.decay_factor.toFixed(2)}
                </td>
                <td className="py-1 text-right font-num text-ink3">
                  {r.reranker_score != null ? r.reranker_score.toFixed(3) : "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </HScroll>
  );
}
