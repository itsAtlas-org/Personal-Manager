// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Keeps ONE issue in line with what a scheduled check found: opened when there is something to say,
// edited when that changes, closed when it is settled. Used by the document engine's monthly check
// (sidecar-lock-drift.mjs) and the weekly look at the local models (model-list-check.mjs). Issues are
// public, so what goes in `body` is the caller's to check.
//
// Pure Node built-ins, ESM, no dependencies (INVARIANTS.md I-18).

import { createHash } from "node:crypto";

/**
 * `found` is a list of strings that say what was found, and is what "the same as last week" is judged
 * on. `body(fingerprint)` writes the issue, and has to hold the marker and the fingerprint.
 * Returns what it did.
 */
export function keepOneIssue({
  env,
  gh,
  label,
  marker,
  title,
  description,
  found,
  body,
  clear,
  changed,
}) {
  const repo = env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("one-issue: GITHUB_REPOSITORY is not set");
  // By label, which only somebody with write access can set, then by the body's marker.
  const open = JSON.parse(
    gh(["api", `repos/${repo}/issues?labels=${label}&state=open&per_page=5`]),
  ).find((i) => !i.pull_request && i.body?.includes(marker));
  const onIssue = (verb, args, input) =>
    gh(["issue", verb, String(open.number), "--repo", repo, ...args], input && { input });
  const comment = (text) => onIssue("comment", ["--body-file", "-"], text);

  if (!found.length) {
    if (!open) return "clear (no issue open)";
    comment(clear);
    onIssue("close", ["--reason", "completed"]);
    return "clear (issue closed)";
  }
  const fingerprint = `<!-- fp:${createHash("sha256").update(found.join("\n")).digest("hex")} -->`;
  const text = body(fingerprint);
  if (open) {
    if (open.body.includes(fingerprint)) return "issue already open, unchanged";
    onIssue("edit", ["--body-file", "-"], text);
    comment(changed);
    return "issue updated";
  }
  const about = ["--description", description];
  gh(["label", "create", label, "--repo", repo, "--force", "--color", "5319e7", ...about]);
  gh(
    [
      ...["issue", "create", "--repo", repo, "--body-file", "-"],
      ...["--title", title],
      ...["--assignee", "BBYU26", "--label", label],
    ],
    { input: text },
  );
  return "issue opened";
}
