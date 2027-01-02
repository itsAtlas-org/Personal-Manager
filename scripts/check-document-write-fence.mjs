// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Only the document editor can change a file of the person's, and nothing that talks to a model can.
//
// WHY. A connected document is edited where it lives: the file in a watched folder, in Google Drive or in
// OneDrive itself. Everywhere else PM only reads those files, and the person said yes to exactly that: a
// change they made in the editor, when they press Save. The next change to PM's code could break this
// without anyone noticing: a chat that "just fixes the typo" through the command, a sync that writes back
// what it read, a mod's call that finds the function. Each would compile. (The calendar and contacts
// fences beside this one are for the same reason.)
//
// So the write path has a fixed shape, checked here as text:
//   1. The command names appear only where they are defined and registered, and in ipc.ts, where each is
//      invoked exactly once, by its own wrapper; the wrappers only in the editor's own modules.
//   2. What changes a file is named only on the write path: the module (`connected_edit`), OneDrive's one
//      write request (`file_request`), Google's Docs API, the replacement of a person's file on disk, the
//      permissions to write, and the document engine's three calls. Each other module that has business
//      there has its own short list.
//   3. No module on a model path, and none of a mod's side of PM, names any of it.
//   4. The write path calls no model.
// And the lists are held against the code: the commands the module defines are the ones listed here, and
// each guarded name still exists.
//
// ZERO-DEPENDENCY (INVARIANTS.md I-18): plain text matching, no parser — pr.yml's `hygiene` job runs with
// no `npm ci`.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

const RUST_ROOT = "src-tauri/src";
const WEB_ROOT = "src";
const COMMANDS_RS = "src-tauri/src/commands/connected_edit.rs";
/** The edits that are kept here first and sent, by PM itself too. */
const KEPT_RS = "src-tauri/src/commands/kept_edits.rs";
/** The documents of PM's own that stay in step with a file in the cloud. */
const LINKED_RS = "src-tauri/src/commands/linked_documents.rs";
const COMMAND_FILES = [COMMANDS_RS, KEPT_RS, LINKED_RS];
const CORE_DIR = "src-tauri/src/connected_edit/";
const LIB_RS = "src-tauri/src/lib.rs";
const MODS_DIR = "src-tauri/src/mods/";
const IPC_TS = "src/lib/ipc.ts";
const EDITOR = "src/lib/docEditor/";
const IN_READER = "src/components/docView/DocumentEdits.tsx";
const READER = "src/components/DocumentReader.tsx";
/** What becomes of documents whose account is disconnected. */
const PARTED = "src/components/PartedDocuments.tsx";
/** Where a document's text is saved over. For one that has an original, the original follows. */
const SAVES_RS = "src-tauri/src/ingest/edit.rs";

/** The commands, as Rust and as ipc.ts name them, who may call the wrapper, and which file defines them if
 *  it isn't COMMANDS_RS. */
export const COMMANDS = [
  ["open_connected_document", "openConnectedDocument", [`${EDITOR}connected.ts`]],
  ["save_connected_document", "saveConnectedDocument", [`${EDITOR}connected.ts`]],
  [
    "allow_connected_editing",
    "allowConnectedEditing",
    [`${EDITOR}shown.ts`, `${EDITOR}session.ts`],
  ],
  ["list_document_versions", "documentVersions", [IN_READER], KEPT_RS],
  ["view_document_version", "viewDocumentVersion", [IN_READER], KEPT_RS],
  ["keep_document_version", "keepDocumentVersion", [IN_READER], KEPT_RS],
  ["delete_document_version", "deleteDocumentVersion", [IN_READER], KEPT_RS],
  ["send_document_edit", "sendDocumentEdit", [IN_READER], KEPT_RS],
  ["look_before_turning", "lookBeforeTurning", [`${EDITOR}shown.ts`], LINKED_RS],
  ["turn_into_document", "turnIntoDocument", [`${EDITOR}shown.ts`], LINKED_RS],
  ["leave_as_file", "leaveAsFile", [`${EDITOR}shown.ts`], LINKED_RS],
  ["follow_original", "followOriginal", [`${EDITOR}shown.ts`, READER], LINKED_RS],
  ["end_document_link", "endDocumentLink", [IN_READER], LINKED_RS],
  ["documents_parted_by", "documentsPartedBy", [PARTED], LINKED_RS],
  ["delete_parted_documents", "deletePartedDocuments", [PARTED], LINKED_RS],
  ["join_document_text", "joinDocumentText", [`${EDITOR}session.ts`], LINKED_RS],
];

/** What lib.rs starts: it sends what the person saved and PM kept. */
const PM_S_OWN = ["spawn_edit_sender"];

/** What the write path is made of, and who beside it may name each thing. `strip` is what a file may still
 *  say: the reading half. */
export const GUARDED = [
  {
    re: /\bconnected_edit\b/,
    what: "the module that changes connected documents",
    home: COMMANDS_RS,
    may: {
      [LIB_RS]: /\bmod connected_edit;/g,
      "src-tauri/src/commands/mod.rs": /\b(mod|use) connected_edit\b/g,
      // The policy the reader shows, and whether a save goes on to an original. Nothing that writes.
      [SAVES_RS]: /\bconnected_edit::(look|Elsewhere|linked::goes_on)\b/g,
      // A document that goes takes its link with it.
      "src-tauri/src/ingest.rs": /\bconnected_edit::linked::forget\b/g,
      // A disconnected account takes the person's yes with it.
      "src-tauri/src/drive.rs": /\bconnected_edit::set_allowed\(conn, [^;]*, false\)/g,
      "src-tauri/src/onedrive.rs": /\bconnected_edit::set_allowed\(conn, [^;]*, false\)/g,
      // "Link everything at once": the yes to that page is the yes to this too, and what is left to ask.
      "src-tauri/src/commands/connectors.rs":
        /\bconnected_edit::(drive|onedrive)_allowed_with_everything\b/g,
      "src-tauri/src/commands/everything.rs": /\bconnected_edit::files_may_change\b/g,
    },
  },
  {
    re: /\bfile_request\b/,
    what: "the one request that can change a file in OneDrive",
    home: "src-tauri/src/microsoft.rs",
    only: [`${CORE_DIR}onedrive_io.rs`],
  },
  {
    re: /\bdocs\.googleapis\.com\b/,
    what: "the Google Docs API",
    home: `${CORE_DIR}drive_io.rs`,
    // The check that an address is Google's.
    may: { "src-tauri/src/google.rs": /"docs\.googleapis\.com"/g },
  },
  {
    re: /\breplace_a_persons_file\b/,
    what: "the replacement of a person's own file",
    home: "src-tauri/src/vault/mod.rs",
    only: [`${CORE_DIR}disk.rs`],
  },
  {
    re: /\bDRIVE_EDIT_SCOPE\b|\bdrive_editing_scopes\b/,
    what: "the permission to change files in Google Drive",
    home: "src-tauri/src/google.rs",
  },
  {
    re: /\bONEDRIVE_EDIT_SCOPE\b|\bONEDRIVE_WRITE_PERMISSION\b/,
    what: "the permission to change files in OneDrive",
    home: "src-tauri/src/microsoft.rs",
  },
  {
    re: /\blinked_documents\b/,
    what: "what brings a document's text to its original",
    home: KEPT_RS,
    may: {
      "src-tauri/src/commands/mod.rs": /\b(mod|use) linked_documents\b/g,
      // A save in the editor.
      "src-tauri/src/commands/archivist.rs": /\blinked_documents::written\b/g,
    },
  },
  {
    re: /\bsave_document_text\b/,
    what: "the save over a document's text, which goes on to its original if it has one",
    home: SAVES_RS,
    may: {
      // The editor's own command.
      "src-tauri/src/commands/archivist.rs": /\bsave_document_text\b/g,
      [LIB_RS]: /\bcommands::save_document_text\b/g,
      // An import that brings a conversation up to date: PM's own file, which has no original.
      "src-tauri/src/commands/chat_documents.rs": /\bsave_document_text\b/g,
      "src-tauri/src/ingest/edit/tests.rs": /\bsave_document_text\b/g,
    },
  },
  {
    re: /\b(save_from_original|document_of_file)\b/,
    what: "the save of what came from a document's original",
    home: "src-tauri/src/ingest/edit/turned.rs",
  },
  {
    re: /"edit_(open|save|check)"/,
    what: "a document engine call for editing",
    home: `${CORE_DIR}mod.rs`,
    only: ["src-tauri/src/sidecar.rs", `${CORE_DIR}send.rs`],
  },
];

const MODEL_PATH = /\b(llm_gateway|openrouter|openai_compat|model_gateway)::/;
const MODEL_GATEWAYS = new Set(
  ["llm_gateway", "openrouter", "openai_compat", "model_gateway"].map(
    (m) => `${RUST_ROOT}/${m}.rs`,
  ),
);
/** Fewest model-path modules there can plausibly be; below this the matching has broken. */
const MODEL_PATH_FLOOR = 10;

function walk(root, dir, keep) {
  const out = [];
  const visit = (abs) => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const path = join(abs, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== "target") visit(path);
      } else if (keep(entry.name)) out.push(relative(root, path).split(sep).join("/"));
    }
  };
  visit(join(root, dir));
  return out.sort();
}

const isTest = (path) => /\.test\.(ts|tsx)$/.test(path) || /(^|[/_])tests?(\.rs$|\/)/.test(path);
const onPath = (path) => COMMAND_FILES.includes(path) || path.startsWith(CORE_DIR);
/** `text` with its whole-line comments blanked: a doc comment may say where something is done. */
const uncommented = (text) => text.replace(/^[ \t]*(\/\/|\*|\/\*).*$/gm, "");

function where(path, text, re) {
  const m = new RegExp(re.source, re.flags.replace("g", "")).exec(text);
  return m ? `${path}:${text.slice(0, m.index).split("\n").length}` : null;
}

export function scan(root) {
  const load = (dir, keep) =>
    walk(root, dir, keep).map((p) => [p, uncommented(readFileSync(join(root, p), "utf8"))]);
  const rust = load(RUST_ROOT, (n) => n.endsWith(".rs"));
  const web = load(WEB_ROOT, (n) => /\.(ts|tsx)$/.test(n));
  const sources = new Map([...rust, ...web]);
  const problems = [];

  // 1. The commands and their wrappers.
  const ipc = sources.get(IPC_TS) ?? "";
  for (const [command, wrapper, callers, home = COMMANDS_RS] of COMMANDS) {
    for (const [path, text] of sources) {
      if (path !== home && path !== LIB_RS && path !== IPC_TS && !isTest(path)) {
        const at = where(path, text, new RegExp(`\\b${command}\\b`));
        if (at) problems.push(`${at} names the command \`${command}\``);
      }
      if (path !== IPC_TS && !callers.includes(path) && !isTest(path)) {
        const at = where(path, text, new RegExp(`\\b${wrapper}\\b`));
        if (at)
          problems.push(`${at} names \`${wrapper}\`, which only ${callers.join(" and ")} may`);
      }
    }
    const declared = new RegExp(`export const ${wrapper} =[^;]*?"${command}"`).test(ipc);
    if (!declared || ipc.split(`"${command}"`).length !== 2) {
      problems.push(`${IPC_TS} has to invoke "${command}" once, in \`export const ${wrapper}\``);
    }
  }

  // 2. The pieces, each only where it belongs. 3. Never for a model or a mod.
  const modelPath = rust.filter(
    ([path, text]) => path !== LIB_RS && (MODEL_GATEWAYS.has(path) || MODEL_PATH.test(text)),
  );
  const onModelPath = new Set(modelPath.map(([path]) => path));
  for (const { re, what, home, only = [], may = {} } of GUARDED) {
    if (!where(home, sources.get(home) ?? "", re)) {
      problems.push(`${home} no longer names ${what} the way this fence looks for it (${re})`);
    }
    for (const [path, text] of rust) {
      if (path === home || only.includes(path)) continue;
      // The commands put the pieces together; a sender stays inside the core.
      if (onPath(path) && !only.length) continue;
      if (isTest(path) && path.startsWith(CORE_DIR)) continue;
      const at = where(path, may[path] ? text.replace(may[path], "") : text, re);
      if (!at) continue;
      const who = onModelPath.has(path)
        ? " and is on a model path: no model's output may come near a person's file"
        : path.startsWith(MODS_DIR)
          ? " and is a mod's side of PM"
          : "";
      problems.push(`${at} names ${what}${who}`);
    }
  }
  if (modelPath.length < MODEL_PATH_FLOOR) {
    problems.push(
      `only ${modelPath.length} model-path modules found (expected at least ${MODEL_PATH_FLOOR}): ` +
        `the matching has stopped working, not the model calls gone away`,
    );
  }

  // 4. The write path calls no model.
  for (const [path, text] of rust) {
    const at = onPath(path) && where(path, text, MODEL_PATH);
    if (at) problems.push(`${at} changes a person's file and calls a model`);
  }

  // The list above is the two modules' own.
  for (const file of COMMAND_FILES) {
    const module = sources.get(file) ?? "";
    const defined = [
      ...module.matchAll(/#\[tauri::command\]\s*pub\s+(?:async\s+)?fn\s+(\w+)/g),
    ].map((m) => m[1]);
    const listed = COMMANDS.filter(([, , , home = COMMANDS_RS]) => home === file).map(([c]) => c);
    if ([...defined].sort().join() !== [...listed].sort().join()) {
      problems.push(
        `${file} defines [${defined.join(", ")}] but this fence lists [${listed.join(", ")}]`,
      );
    }
    // `commands/mod.rs` re-exports the module with a glob, so any other `pub fn` is within reach of all.
    for (const m of module.matchAll(/^pub\s+(?:async\s+)?fn\s+(\w+)/gm)) {
      if (!listed.includes(m[1]) && !PM_S_OWN.includes(m[1])) {
        problems.push(`${file} has a plain \`pub fn ${m[1]}\``);
      }
    }
  }

  return { problems, rust: rust.length, web: web.length, modelPath: modelPath.length };
}

function main() {
  const { problems, rust, web, modelPath } = scan(repoRoot);
  if (problems.length > 0) {
    console.error("✗ document write fence (INVARIANTS.md I-43):\n");
    for (const p of problems) console.error(`  • ${p}`);
    process.exit(1);
  }
  console.log(
    `✓ document write fence: ${rust} Rust and ${web} TypeScript files checked; none of the ` +
      `${modelPath} model-path modules reaches a person's own file`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
