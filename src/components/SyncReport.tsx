// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import type { SyncReport as SyncReportData } from "../lib/types";
import { say } from "../kit/lib/words";

/**
 * The **post-sync summary** shared by every index-only connector (Drive / OneDrive / local folders):
 * how many files were indexed/updated/removed, and an expandable list of any that couldn't be
 * (unsupported types, fetch/read errors) so the user knows exactly what was left out. `helpId` scopes
 * the connector-specific help anchor (e.g. `settings-drive-report`).
 */
export function SyncReport({
  report,
  helpId,
  onDismiss,
}: {
  report: SyncReportData;
  helpId: string;
  onDismiss: () => void;
}) {
  const [showIssues, setShowIssues] = useState(false);
  const touched = report.indexed + report.updated + report.removed;
  const issueCount = report.issues.length;
  return (
    <div className="mt-3 rounded-[var(--radius)] border border-border p-3" data-help={helpId}>
      <div className="flex items-start justify-between gap-2">
        <div className="text-xs text-ink2">
          {report.cancelled ? (
            <span className="font-medium text-ink">{say("Indexing stopped.")}</span>
          ) : (
            <span className="font-medium text-ink">{say("Sync complete.")}</span>
          )}{" "}
          <span className="text-ink3">
            {touched === 0
              ? say("Indexed {indexed} · updated {updated} · removed {removed} · nothing new.", {
                  indexed: report.indexed,
                  updated: report.updated,
                  removed: report.removed,
                })
              : say("Indexed {indexed} · updated {updated} · removed {removed}.", {
                  indexed: report.indexed,
                  updated: report.updated,
                  removed: report.removed,
                })}
          </span>
          {report.cancelled && (
            <span className="text-ink4">
              {" "}
              {say("Everything indexed so far is kept — sync again to finish.")}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={say("Dismiss summary")}
          className="shrink-0 text-ink4 hover:text-ink2"
        >
          ×
        </button>
      </div>

      {report.issues.length > 0 && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowIssues((v) => !v)}
            className="text-xs font-medium text-ink2 hover:text-ink"
          >
            {issueCount === 1 && !report.issues_truncated
              ? say("{x} {issueCount}{x2} thing to look at", {
                  x: showIssues ? "▾" : "▸",
                  issueCount,
                  x2: report.issues_truncated ? "+" : "",
                })
              : say("{x} {issueCount}{x2} things to look at", {
                  x: showIssues ? "▾" : "▸",
                  issueCount,
                  x2: report.issues_truncated ? "+" : "",
                })}
          </button>
          {showIssues && (
            <ul className="mt-1.5 max-h-40 space-y-1 overflow-auto">
              {report.issues.map((iss, i) => (
                <li key={i} className="text-[0.6875rem] leading-tight">
                  <span className="text-ink2">{iss.name}</span>
                  <span className="text-ink4"> — {iss.reason}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <p className="mt-2 text-[0.6875rem] text-ink4">
        {say("Indexed files are searchable and appear in Documents.")}
      </p>
    </div>
  );
}
