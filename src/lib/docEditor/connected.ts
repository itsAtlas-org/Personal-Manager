// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A connected document in the editor: one in a watched folder, in Google Drive or in OneDrive. It is read
// where it lives and saved there. An edit of one in the cloud is on this computer first and goes there
// when it can (`kept`), and what was changed there meanwhile comes back with it (`joined`).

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
import type { EditBlock } from "./connectedTypes";
import type { PageKind } from "./editing";
import {
  DocumentSession,
  type ElsewhereFile,
  type ElsewhereSaved,
  pageAsText,
  projectShown,
  type TextStore,
} from "./session";
import { say } from "../../kit/lib/words";
import { placeOf } from "./keptEdit";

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

const theirsLost = (place: string) =>
  say(
    "Saved. The same was changed in {place} too, and yours is the later change, so it stands. The other is under Earlier versions.",
    { place },
  );
const yoursLost = (place: string) =>
  say(
    "The same was changed in {place} too, and that one stands. Yours is under Earlier versions.",
    { place },
  );
const bothLost = (place: string) =>
  say(
    "Saved, with a part of yours and a part of what was changed in {place}. Both are whole under Earlier versions.",
    { place },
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
  policy: DocumentEditPolicy,
) {
  const place = placeOf(policy.elsewhere?.home);
  if (done.apart) {
    return say(
      "This document was changed in {place} too, so your edit is a document of its own in PM now.",
      { place },
    );
  }
  if (done.lost.includes("here") && done.lost.includes("there")) return bothLost(place);
  if (done.lost.length > 0) return done.lost[0] === "there" ? theirsLost(place) : yoursLost(place);
  if (done.joined) return say("Saved, together with what was changed in {place}.", { place });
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
  /** The page as it was read: what an edit is the difference to. */
  private base!: PMNode;
  note?: string;
  readonly kind: PageKind;
  private reading!: Reading;
  mark = "";
  /** What each number of an earlier reading is now. */
  private names = new Map<string, string>();

  constructor(
    readonly row: Document,
    readonly policy: DocumentEditPolicy,
    private readonly of: "word" | "google_doc",
    opened: ConnectedOpened,
  ) {
    this.kind = KINDS[of];
    this.opened(opened);
  }

  private opened({ mark, page, edited }: ConnectedOpened): void {
    this.reading = new Reading(page!.pictures ?? []);
    this.base = this.page = this.reading.page(page!.blocks);
    this.mark = mark;
    this.note = page!.tracked ? TRACKED : undefined;
    // What the page holds has to be what the file says before anything is changed on it.
    const same = JSON.stringify(outline(this.blocks(this.page)));
    if (same !== JSON.stringify(outline(page!.blocks))) throw new Error(NOT_EXACT);
    if (edited) this.page = this.reading.page(edited);
  }

  private blocks(page: PMNode) {
    const number = (key: string | null) => this.reading.number((key && this.names.get(key)) ?? key);
    return toBlocks(page, this.base, number, { styles: this.of === "google_doc" });
  }

  save = async (page: PMNode, anyway: boolean, typedAt: number): Promise<ElsewhereSaved> => {
    let change: ConnectedChange;
    try {
      change = { kind: "page", was: this.blocks(this.base), now: this.blocks(page) };
    } catch (e) {
      if (!(e instanceof CantSay)) throw e;
      return { status: "refused", because: "not_editable", message: e.message };
    }
    const done = await saveConnectedDocument(
      this.row.id,
      this.mark,
      change,
      anyway,
      since(typedAt),
    );
    if (done.status === "refused") return done;
    if (done.status === "kept") return { status: "saved", document: done.document, kept: done };
    return {
      status: "saved",
      document: done.document,
      text: remark(done, this.of, this.policy),
      joined: done.joined,
      adopt: (state) => {
        this.opened(done.opened);
        const fresh = this.page;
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
    this.opened(got);
    return this.page;
  };

  toDraft = (page: PMNode): string | null => {
    try {
      return JSON.stringify(this.blocks(page));
    } catch (e) {
      if (e instanceof CantSay) return null;
      throw e;
    }
  };

  fromDraft = (written: string): PMNode => this.reading.page(JSON.parse(written) as EditBlock[]);
}

/** How long ago that was. */
const since = (typedAt: number) => Math.max(0, Math.round(Date.now() - typedAt));

const editOf = (
  row: Document,
  policy: DocumentEditPolicy,
  { body, mark }: ConnectedOpened,
): DocumentEdit => ({ id: row.id, title: row.title, policy, body: body ?? "", base_hash: mark });

/** A Markdown or a text file: the editor has its text, as it has that of a document PM holds. */
const textStore = (row: Document, policy: DocumentEditPolicy, onlyText: boolean): TextStore => ({
  onlyText,
  save: async (mark, text, anyway, typedAt) => {
    const change: ConnectedChange = { kind: "text", text };
    const done = await saveConnectedDocument(row.id, mark, change, anyway, since(typedAt));
    if (done.status === "refused") return done;
    const { document } = done;
    const saved = { status: "saved", document, original_gone: false } as const;
    if (done.status === "kept") return { ...saved, base_hash: mark, changed: true, kept: done };
    const { opened, changed } = done;
    return {
      ...saved,
      base_hash: opened.mark,
      changed,
      text: remark(done, opened.kind, policy),
      joined: done.joined ? (opened.body ?? "") : undefined,
    };
  },
  read: async () => editOf(row, policy, await fetchIt(row.id)),
});

/** What was typed in a page that no version of its file fits any more, as Markdown. */
export const textOfPage = (written: string): string =>
  pageAsText(new Reading([]).page(JSON.parse(written) as EditBlock[]));

/** Open a connected document for editing. What it throws is said to the person. */
export async function openConnected(row: Document): Promise<DocumentSession> {
  const got = await fetchIt(row.id);
  if (got.kind === "word" || got.kind === "google_doc") {
    return DocumentSession.elsewhere(new ConnectedPage(row, got.policy, got.kind, got));
  }
  const store = textStore(row, got.policy, got.kind === "text");
  return DocumentSession.of(editOf(row, got.policy, got), projectShown(row.project), row, store);
}
