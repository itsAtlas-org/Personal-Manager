// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document write fence's own rules. Each case adds the smallest thing that breaks one rule to a tree
// that passes, so the failure a test sees is its own.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { COMMANDS, scan } from "./check-document-write-fence.mjs";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const RS = "src-tauri/src";
const wrappers = COMMANDS.map(
  ([c, w]) => `export const ${w} = (id: number) =>\n  invoke("${c}");\n`,
);

const commandsIn = (home) =>
  COMMANDS.filter(
    ([, , , at = `${RS}/commands/connected_edit.rs`]) => at === `${RS}/commands/${home}.rs`,
  )
    .map(([c]) => `#[tauri::command]\npub async fn ${c}() {}\n`)
    .join("");

function problems(extra = {}) {
  const files = {
    [`${RS}/lib.rs`]:
      "mod connected_edit;\ncommands::open_connected_document,\ncommands::spawn_edit_sender(app);",
    [`${RS}/commands/mod.rs`]:
      "mod connected_edit;\npub use connected_edit::*;\nmod kept_edits;\npub use kept_edits::*;\nmod linked_documents;",
    [`${RS}/commands/connected_edit.rs`]:
      "use crate::connected_edit::{self, Answer};\n" +
      commandsIn("connected_edit") +
      "fn ask() { google::drive_editing_scopes(); }",
    [`${RS}/commands/kept_edits.rs`]:
      "use crate::connected_edit::send;\nuse super::linked_documents;\n" +
      commandsIn("kept_edits") +
      "pub fn spawn_edit_sender() {}",
    [`${RS}/commands/linked_documents.rs`]:
      "fn take_over() { turned::save_from_original(state); }\n" + commandsIn("linked_documents"),
    [`${RS}/commands/archivist.rs`]:
      "fn save() { ingest::edit::save_document_text(s); super::linked_documents::written(a, d); }",
    [`${RS}/ingest/edit/turned.rs`]: "pub(crate) fn save_from_original() {}",
    [`${RS}/connected_edit/mod.rs`]: 'fn open() { engine.ask("edit_open"); }',
    [`${RS}/connected_edit/drive_io.rs`]: 'const DOCS: &str = "https://docs.googleapis.com/v1";',
    [`${RS}/connected_edit/onedrive_io.rs`]: "fn send() { microsoft::file_request(); }",
    [`${RS}/connected_edit/disk.rs`]: "fn write() { vault::replace_a_persons_file(p, b); }",
    [`${RS}/vault/mod.rs`]: "pub(crate) fn replace_a_persons_file() {}",
    [`${RS}/google.rs`]: "pub const DRIVE_EDIT_SCOPE: &str = X;",
    [`${RS}/microsoft.rs`]:
      "/// Only `connected_edit::onedrive_io` may name it.\npub(crate) async fn file_request() {}\npub const ONEDRIVE_EDIT_SCOPE: &str = X;",
    [`${RS}/drive.rs`]:
      "fn forget() { crate::connected_edit::set_allowed(conn, &key(email), false)?; }",
    [`${RS}/ingest/edit.rs`]:
      "fn policy() { crate::connected_edit::look(conn, id)? }\npub fn save_document_text() {}",
    "src/lib/ipc.ts": wrappers.join(""),
    "src/components/docView/DocumentEdits.tsx":
      "documentVersions(1); viewDocumentVersion(1); keepDocumentVersion(1); deleteDocumentVersion(1); sendDocumentEdit(1);",
    "src/lib/docEditor/connected.ts": "openConnectedDocument(1); saveConnectedDocument(1);",
    "src/lib/docEditor/shown.ts":
      "allowConnectedEditing(1); lookBeforeTurning(1); turnIntoDocument(1); leaveAsFile(1);",
    ...Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [
        `${RS}/model_${i}.rs`,
        "use crate::llm_gateway::complete;",
      ]),
    ),
    ...extra,
  };
  const root = mkdtempSync(join(tmpdir(), "pm-document-fence-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return scan(root).problems.join("\n");
}

describe("document write fence", () => {
  it("passes on a tree with the write path where it belongs", () => {
    expect(problems()).toBe("");
  });

  it.each([
    ["the module", "crate::connected_edit::look(conn, id)"],
    ["a command", "commands::save_connected_document(app)"],
    ["a kept edit", "commands::send_document_edit(app)"],
    ["Google's Docs API", '"https://docs.googleapis.com/v1/documents"'],
    ["OneDrive's write request", "microsoft::file_request()"],
    ["a permission", "google::drive_editing_scopes()"],
    ["the engine", 'sidecar.edit("edit_save", params)'],
  ])("no model path may name %s", (_, code) => {
    const found = problems({
      [`${RS}/chat.rs`]: `use crate::llm_gateway::complete;\nfn f() { ${code}; }`,
    });
    expect(found).toContain(`${RS}/chat.rs:2`);
  });

  it("a mod's side of PM may not reach it, nor a sync write back what it read", () => {
    expect(problems({ [`${RS}/mods/calls.rs`]: "crate::connected_edit::save_file()" })).toMatch(
      /mods\/calls\.rs:1 .*a mod's side/,
    );
    expect(
      problems({ [`${RS}/local_folder.rs`]: "vault::replace_a_persons_file(p, b)" }),
    ).toContain("local_folder.rs:1");
  });

  it("the policy may only read, and a disconnect only take the yes back", () => {
    expect(
      problems({ [`${RS}/ingest/edit.rs`]: "crate::connected_edit::save_file(files)" }),
    ).toContain("ingest/edit.rs:1");
    expect(
      problems({ [`${RS}/drive.rs`]: "crate::connected_edit::set_allowed(conn, &k, true)?;" }),
    ).toContain("drive.rs:1");
  });

  it("a document's text, which its original follows, is saved by the editor alone", () => {
    expect(problems({ [`${RS}/chat.rs`]: "ingest::edit::save_document_text(s)" })).toContain(
      "chat.rs:1",
    );
    expect(problems({ [`${RS}/mods/calls.rs`]: "turned::save_from_original(s)" })).toMatch(
      /mods\/calls\.rs:1 .*a mod's side/,
    );
    expect(
      problems({ [`${RS}/commands/archivist.rs`]: "super::linked_documents::step(a, d)" }),
    ).toContain("archivist.rs:1");
  });

  it("only the editor calls the commands from the page, each through its one wrapper", () => {
    expect(problems({ "src/components/ChatView.tsx": "ipc.saveConnectedDocument(1);" })).toContain(
      "ChatView.tsx:1",
    );
    expect(problems({ "src/components/ChatView.tsx": "ipc.sendDocumentEdit(1);" })).toContain(
      "ChatView.tsx:1",
    );
    expect(problems({ "src/lib/other.ts": 'invoke("save_connected_document")' })).toContain(
      "other.ts:1",
    );
    expect(
      problems({
        "src/lib/ipc.ts": `${wrappers.join("")}export const x = () => invoke("save_connected_document");`,
      }),
    ).toContain("once");
  });

  it("the write path calls no model", () => {
    expect(
      problems({ [`${RS}/connected_edit/text.rs`]: "crate::llm_gateway::complete();" }),
    ).toContain("calls a model");
  });

  it("notices a command or a name it doesn't know", () => {
    expect(
      problems({
        [`${RS}/commands/connected_edit.rs`]:
          "use crate::connected_edit;\n#[tauri::command]\npub async fn rename_there() {}\npub fn helper() {}",
      }),
    ).toMatch(/defines \[rename_there\][\s\S]*pub fn helper/);
    expect(
      problems({
        [`${RS}/commands/kept_edits.rs`]: "#[tauri::command]\npub async fn send_all() {}",
      }),
    ).toContain("defines [send_all]");
    expect(problems({ [`${RS}/microsoft.rs`]: "" })).toContain("no longer names");
  });
});
