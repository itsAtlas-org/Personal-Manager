// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page: a box to add quotes in, and the list, newest first.

import { useId, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { Button, Input } from "../../../../src/kit";
import type { Quote } from "../quotes/read";
import { FromDocument } from "./FromDocument";
import type { QuotesStore } from "../quotes/store";
import { say, sayWith } from "../../../../src/kit/lib/words";

const LABEL = "mb-1 block text-xs font-medium text-ink2";

function AddBox({ store }: { store: QuotesStore }) {
  const id = useId();
  const { paper } = useSyncExternalStore(store.subscribe, store.get);
  const [text, setText] = useState("");
  /** Beside what is in the box already. */
  const keep = (more: string) =>
    setText((was) => [was.trimEnd(), more].filter((part) => part !== "").join("\n"));
  const add = (e: FormEvent) => {
    e.preventDefault();
    setText(store.add(text));
  };
  return (
    <>
      <form data-help="quotes-add" onSubmit={add}>
        <label htmlFor={id} className={LABEL}>
          {say("Add quotes")}
        </label>
        <textarea
          id={id}
          rows={3}
          value={text}
          aria-describedby={`${id}-hint`}
          onChange={(e) => setText(e.target.value)}
          className="pm-input w-full resize-y rounded-[var(--radius-sm)] border border-ink4 bg-surface px-3 py-2 text-sm text-ink2 outline-none transition focus:border-accent-text"
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p id={`${id}-hint`} className="text-xs text-ink3">
            {say("One on each line, with the author after a dash.")}
          </p>
          <div className="flex gap-2">
            <Button onClick={() => store.pickDocument()}>{say("From a document…")}</Button>
            <Button type="submit" variant="primary" disabled={text.trim() === ""}>
              {say("Add")}
            </Button>
          </div>
        </div>
      </form>
      {paper && (
        <FromDocument
          paper={paper}
          onClose={store.closeDocument}
          onText={(words) => {
            store.closeDocument();
            keep(words);
          }}
          onAdd={(read) => {
            store.closeDocument();
            keep(store.addRead(read));
          }}
        />
      )}
    </>
  );
}

function EditRow({
  quote,
  store,
  onDone,
}: {
  quote: Quote;
  store: QuotesStore;
  onDone: () => void;
}) {
  const id = useId();
  const [text, setText] = useState(quote.text);
  const [author, setAuthor] = useState(quote.author);
  const [problem, setProblem] = useState<string | null>(null);
  const save = (e: FormEvent) => {
    e.preventDefault();
    const wrong = store.edit(quote.id, text, author);
    setProblem(wrong);
    if (wrong === null) onDone();
  };
  return (
    <form
      onSubmit={save}
      onKeyDown={(e) => {
        if (e.key === "Escape") onDone();
      }}
      className="space-y-2 py-3"
    >
      <div>
        <label htmlFor={id} className={LABEL}>
          {say("Quote")}
        </label>
        <Input id={id} autoFocus value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <div>
        <label htmlFor={`${id}-by`} className={LABEL}>
          {say("Author")}
        </label>
        <Input id={`${id}-by`} value={author} onChange={(e) => setAuthor(e.target.value)} />
      </div>
      {problem && (
        <p role="alert" className="text-xs text-hot-text">
          {problem}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" size="sm">
          {say("Save")}
        </Button>
        <Button variant="tertiary" size="sm" onClick={onDone}>
          {say("Cancel")}
        </Button>
      </div>
    </form>
  );
}

export function QuotesView({ store }: { store: QuotesStore }) {
  const { ready, locked, quotes } = useSyncExternalStore(store.subscribe, store.get);
  const [editing, setEditing] = useState<string | null>(null);
  const pane = useRef<HTMLElement>(null);
  if (!ready) return <main className="flex-1" aria-busy="true" aria-label={say("Daily quote")} />;
  return (
    <main
      ref={pane}
      tabIndex={-1}
      aria-label={say("Daily quote")}
      className="pm-scrollbars min-h-0 flex-1 overflow-y-auto"
    >
      <div className="mx-auto max-w-[46rem] space-y-6 px-4 py-4">
        {!locked && <AddBox store={store} />}
        {!locked && quotes.length === 0 && (
          <p className="text-sm text-ink3">
            {say("No quotes yet. Add some, and PM shows one a day at the top of Focus.")}
          </p>
        )}
        {quotes.length > 0 && (
          <section data-help="quotes-day" aria-labelledby="quotes">
            <h2 id="quotes" className="font-head text-lg font-semibold text-ink">
              {sayWith("Your quotes <span>{n}</span>", {
                span: (c) => <span className="font-num text-sm text-ink3">{c}</span>,
                n: quotes.length,
              })}
            </h2>
            <ul className="mt-1 divide-y divide-rule">
              {[...quotes].reverse().map((quote) => (
                <li key={quote.id}>
                  {editing === quote.id ? (
                    <EditRow quote={quote} store={store} onDone={() => setEditing(null)} />
                  ) : (
                    <div className="flex items-start justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <p className="pm-quote-text text-ink">{quote.text}</p>
                        {quote.author && (
                          <p className="break-words text-xs text-ink3">{quote.author}</p>
                        )}
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <Button
                          variant="tertiary"
                          size="xs"
                          aria-label={say("Edit: {text}", { text: quote.text })}
                          onClick={() => setEditing(quote.id)}
                        >
                          {say("Edit")}
                        </Button>
                        <Button
                          variant="tertiary"
                          size="xs"
                          aria-label={say("Remove: {text}", { text: quote.text })}
                          onClick={() => {
                            store.remove(quote.id);
                            // The button goes with its row, and the keyboard's place with it.
                            pane.current?.focus();
                          }}
                        >
                          {say("Remove")}
                        </Button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </main>
  );
}
