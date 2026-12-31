// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A connected document in the editor: one in a watched folder, in Google Drive or in OneDrive. It is read
// where it lives and saved there, and that file is always the truth. PM keeps no draft of it.

import type { Node as PMNode } from "prosemirror-model";

import { openConnectedDocument, saveConnectedDocument } from "../ipc";
import type {
  ConnectedChange,
  ConnectedOpened,
  ConnectedWrite,
  Document,
  DocumentEdit,
  DocumentEditPolicy,
  DocumentElsewhere,
} from "../types";
import { adopt, CantSay, outline, Reading, toBlocks } from "./connectedPage";
import type { PageKind } from "./editing";
import {
  DocumentSession,
  type ElsewhereFile,
  type ElsewhereSaved,
  projectShown,
  type TextStore,
} from "./session";
import { say } from "../../kit/lib/words";

/** What Google Docs or Word has no way to say, or only in a way PM can't reach. */
const KINDS: Record<"word" | "google_doc", PageKind> = {
  word: { markdown: false, without: ["checkbox"] },
  google_doc: { markdown: false, without: ["checkbox", "quote", "codeBlock", "rule"] },
};

const TRACKED = say(
  "Word is set to record changes in this file. What you change here is saved without being recorded.",
);

const NOT_EXACT = say(
  "PM can't show this document well enough to edit it. Edit it where it lives.",
);

async function fetchIt(id: number) {
  const got = await openConnectedDocument(id);
  if (got.status === "refused") throw new Error(got.message);
  return got;
}

/** What to say after a save that isn't only "Saved". */
function remark(
  done: Extract<ConnectedWrite, { status: "saved" }>,
  kind: DocumentElsewhere["kind"],
) {
  if (done.came_back_different) {
    const app = kind === "google_doc" ? say("Google Docs") : say("Word");
    return say(
      "Saved. {app} shows a few things another way than you made them, so they look that way here now.",
      { app },
    );
  }
  return done.indexed ? undefined : say("Saved. Search finds the new text after the next sync.");
}

/** A Word file or a Google Doc. */
class ConnectedPage implements ElsewhereFile {
  page!: PMNode;
  note?: string;
  readonly kind: PageKind;
  private reading!: Reading;
  private mark = "";
  /** What each number of an earlier reading is now. */
  private names = new Map<string, string>();

  constructor(
    readonly row: Document,
    readonly policy: DocumentEditPolicy,
    private readonly of: "word" | "google_doc",
    opened: ConnectedOpened,
  ) {
    this.kind = KINDS[of];
    this.take(opened);
  }

  private take({ mark, page }: ConnectedOpened): void {
    this.reading = new Reading(page!.pictures ?? []);
    this.page = this.reading.page(page!.blocks);
    this.mark = mark;
    this.note = page!.tracked ? TRACKED : undefined;
    // What the page holds has to be what the file says before anything is changed on it.
    const same = JSON.stringify(outline(this.blocks(this.page)));
    if (same !== JSON.stringify(outline(page!.blocks))) throw new Error(NOT_EXACT);
  }

  private blocks(page: PMNode) {
    const number = (key: string | null) => this.reading.number((key && this.names.get(key)) ?? key);
    return toBlocks(page, this.page, number, { styles: this.of === "google_doc" });
  }

  save = async (page: PMNode, anyway: boolean): Promise<ElsewhereSaved> => {
    let change: ConnectedChange;
    try {
      change = { kind: "page", was: this.blocks(this.page), now: this.blocks(page) };
    } catch (e) {
      if (!(e instanceof CantSay)) throw e;
      return { status: "refused", because: "not_editable", message: e.message };
    }
    const done = await saveConnectedDocument(this.row.id, this.mark, change, anyway);
    if (done.status === "refused") return done;
    this.take(done.opened);
    const fresh = this.page;
    return {
      status: "saved",
      document: done.document,
      text: remark(done, this.of),
      page: fresh,
      adopt: (state) => {
        const now = new Map<string, string>();
        const tr = adopt(state, page, fresh, (from, to) => now.set(from, to));
        for (const [from, to] of this.names) now.set(from, now.get(to) ?? to);
        this.names = now;
        return tr;
      },
    };
  };

  read = async (): Promise<PMNode> => {
    const got = await fetchIt(this.row.id);
    this.names.clear();
    this.take(got);
    return this.page;
  };
}

const editOf = (
  row: Document,
  policy: DocumentEditPolicy,
  { body, mark }: ConnectedOpened,
): DocumentEdit => ({ id: row.id, title: row.title, policy, body: body ?? "", base_hash: mark });

/** A Markdown or a text file: the editor has its text, as it has that of a document PM holds. */
const textStore = (row: Document, policy: DocumentEditPolicy, onlyText: boolean): TextStore => ({
  onlyText,
  save: async (mark, text, anyway) => {
    const done = await saveConnectedDocument(row.id, mark, { kind: "text", text }, anyway);
    if (done.status === "refused") return done;
    const { document, opened, changed } = done;
    return {
      status: "saved",
      document,
      base_hash: opened.mark,
      changed,
      original_gone: false,
      text: remark(done, opened.kind),
    };
  },
  read: async () => editOf(row, policy, await fetchIt(row.id)),
});

/** Open a connected document for editing. What it throws is said to the person. */
export async function openConnected(row: Document): Promise<DocumentSession> {
  const got = await fetchIt(row.id);
  if (got.kind === "word" || got.kind === "google_doc") {
    return DocumentSession.elsewhere(new ConnectedPage(row, got.policy, got.kind, got));
  }
  const store = textStore(row, got.policy, got.kind === "text");
  return DocumentSession.of(editOf(row, got.policy, got), projectShown(row.project), row, store);
}
