// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Import…'s "From a vCard file…" (spec 5.2): pick a vCard file, see what is in it, then import it.
// Three steps in one dialog, each a state of the same component so a close at any point drops
// everything:
//   picking   the backend opens the file picker (the path never passes through the webview); a
//             cancelled picker closes the dialog without a word, a refusal (a file over 128 MB, a
//             file that can't be opened) is said and the file can be picked again;
//   preview   what the file holds, counted by the backend, and the one option (a label for
//             everyone imported); nothing is written until Import;
//   done      what the import did: who came back from Trash, where PM kept its own details, and
//             "Review possible duplicates".
// The parse is held in the backend for ten minutes. If it has gone stale when Import is pressed the
// backend refuses in plain words, writes nothing, and the dialog offers to pick the file again. A
// dialog that closes without importing (Cancel, Escape, the backdrop, or simply going away) tells
// the backend to forget the file at once, so its contacts don't sit in memory for the ten minutes.
//
// The file's name and the people's names come from outside: they are rendered as text only.

import { useEffect, useId, useRef, useState } from "react";
import { commitVcardImport, discardVcardPreview, pickVcardAndPreview } from "../../lib/ipc";
import { listed } from "../../lib/labelChangeWords";
import { errorWords, foldName } from "../../lib/people";
import { labelsAddedTooFor, namedUnder } from "../../lib/peopleLabels";
import {
  KEPT_SHOWN,
  importedLine,
  isStalePreview,
  keptLine,
  previewHeading,
  previewLines,
  restoredLine,
} from "../../lib/peopleTransfer";
import { chooseAccount, readLastAccount, writeLastAccount } from "../../lib/contactsPrefs";
import {
  CONTACT_PROVIDERS,
  contactsBookName,
  providerName,
  type ContactProvider,
} from "../../lib/contactsProvider";
import {
  offerAddedWords,
  offerCount,
  offerReviewWords,
  offerTickWords,
} from "../../lib/contactsWords";
import type { PeopleImportPreview, PeopleImportResult, PersonLabel } from "../../lib/types";
import { Button, Callout, Dialog, Input, Select } from "../ui";
import { useContactsWrites } from "./useContactsWrites";
import { say, sayCount, sayEither, sayList } from "../../kit/lib/words";

/** The "A new label…" choice in the label picker. */
const NEW_LABEL = "new";

/** What one tick did after the import: the account and how many were added, or `null` when it
 *  couldn't be done (the import itself stands). */
interface Outcome {
  provider: ContactProvider;
  account: string;
  added: number | null;
}

type Step =
  | { kind: "picking" }
  | { kind: "failed"; words: string }
  | { kind: "preview"; preview: PeopleImportPreview }
  | { kind: "done"; result: PeopleImportResult; outcomes: Outcome[] };

interface Props {
  /** Every label there is, for the "Label everyone imported" choice. */
  labels: readonly PersonLabel[];
  /** Close the dialog (after a cancelled picker, Cancel or Close). */
  onClose: () => void;
  /** "Review possible duplicates" was pressed after an import: the tab opens its panel. Left out where
   *  there is no such panel (setup), and then not offered. */
  onReview?: () => void;
  /** The Google accounts PM is sending for. With none, the "Also add to Google" tick isn't drawn and
   *  an import only fills PM (P1). */
  googleAccounts?: readonly string[];
  /** The same of the Apple accounts, which get a tick of their own. */
  icloudAccounts?: readonly string[];
  /** The providers where a label on a synced person goes too: an account there is sending and keeps
   *  its lists in sync. */
  labelProviders?: readonly string[];
}

export function ImportVcardDialog({
  labels,
  onClose,
  onReview,
  googleAccounts = [],
  icloudAccounts = [],
  labelProviders = [],
}: Props) {
  const writes = useContactsWrites();
  const [step, setStep] = useState<Step>({ kind: "picking" });
  // P1: off until the user ticks it (an import's people start with no contacts row); the account
  // defaults to the last one used. A tick is for the account it named: should that one stop sending
  // while the dialog is open, another in its place starts unticked.
  const [ticked, setTicked] = useState<Partial<Record<ContactProvider, string | null>>>({});
  const [chosen, setChosen] = useState<Partial<Record<ContactProvider, string>>>({});
  const sendingAt = { google: googleAccounts, icloud: icloudAccounts };
  const offers = CONTACT_PROVIDERS.flatMap((provider) => {
    const accounts = sendingAt[provider];
    const account = chooseAccount(accounts, readLastAccount(provider), chosen[provider]);
    if (account === null) return [];
    return [{ provider, accounts, account, on: ticked[provider] === account }];
  });
  const labelBooks = sayList(
    CONTACT_PROVIDERS.filter((p) => labelProviders.includes(p)).map(contactsBookName),
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [labelling, setLabelling] = useState(false);
  // An existing label's id as text (the first, when there is one), or NEW_LABEL with a typed name.
  const [choice, setChoice] = useState<string>(labels[0] ? String(labels[0].id) : NEW_LABEL);
  const [typed, setTyped] = useState("");
  const base = useId();
  const picked = useRef(false);
  // True once the dialog has gone: a picker that answers late (or never) must not touch it. The
  // person can close the dialog while the picker is out, so a hidden or stuck picker never traps them.
  const gone = useRef(false);
  // The preview held in the backend that nothing has imported yet.
  const held = useRef<string | null>(null);

  /** Tell the backend to forget the file, once, if it is still held. A failure is no one's problem:
   *  the hold lapses by itself. */
  function discardHeld() {
    const id = held.current;
    if (id === null) return;
    held.current = null;
    discardVcardPreview(id).catch(() => {});
  }

  /** Close the dialog without importing (or after): the held file, if any, is let go first. */
  function close() {
    discardHeld();
    onClose();
  }

  /** Open the picker, then read the file. Nothing else is on screen while it is out. */
  async function pick() {
    setStep({ kind: "picking" });
    setProblem(null);
    try {
      const preview = await pickVcardAndPreview();
      if (gone.current) {
        // The dialog went while the picker was out: nothing will ever import this one.
        if (preview) discardVcardPreview(preview.preview_id).catch(() => {});
        return;
      }
      if (preview === null) {
        onClose();
        return;
      }
      held.current = preview.preview_id;
      setStep({ kind: "preview", preview });
    } catch (err) {
      if (gone.current) return;
      setStep({ kind: "failed", words: errorWords(err, say("PM couldn't read that file.")) });
    }
  }

  // The picker opens once, when the dialog does (a development double-mount mustn't open two).
  useEffect(() => {
    gone.current = false;
    if (!picked.current) {
      picked.current = true;
      void pick();
    }
    return () => {
      gone.current = true;
      discardHeld();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // "Friends / Hiking" is Friends/Hiking, under Friends.
  const named = namedUnder(labels, typed);
  /** The label's name as the backend takes it, or null when the option is off. */
  function labelName(): string | null {
    if (!labelling) return null;
    if (choice === NEW_LABEL) return (named?.name ?? typed.trim()) || null;
    return labels.find((l) => String(l.id) === choice)?.name ?? null;
  }
  const labelMissing = labelling && labelName() === null;
  // Imported onto a label under others, they get those that ask for its people too.
  const labelsToo = labelsAddedTooFor(labels, labelName() ?? "").map((l) => l.name);
  const typedWhole = foldName(named?.name ?? typed);

  async function commit(preview: PeopleImportPreview) {
    if (busy || labelMissing) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await commitVcardImport(preview.preview_id, { label: labelName() });
      // Imported: the backend let the parse go itself.
      held.current = null;
      // Only people the import created with no look-alike go to Google or iCloud; the rest are
      // listed for review. A failure here never undoes the import: it is said beside the result.
      const outcomes: Outcome[] = [];
      for (const { provider, account, on } of offers) {
        if (!on) continue;
        writeLastAccount(provider, account);
        let added: number | null = null;
        try {
          added = await writes.addPeople(provider, result.google_ids ?? [], account);
        } catch {
          // Said in the result.
        }
        outcomes.push({ provider, account, added });
      }
      setStep({ kind: "done", result, outcomes });
    } catch (err) {
      if (isStalePreview(err)) {
        // The backend no longer holds it.
        held.current = null;
        // Nothing was written: the file has to be read again, which is a new picker.
        setStep({ kind: "failed", words: errorWords(err) });
      } else {
        setProblem(errorWords(err, say("PM couldn't import that file. Nothing was changed.")));
      }
    } finally {
      setBusy(false);
    }
  }

  const locked = busy;

  let title = say("Import people");
  if (step.kind === "preview") title = previewHeading(step.preview);
  if (step.kind === "done") title = say("Import finished");

  let footer = (
    <Button variant="tertiary" onClick={close} disabled={locked}>
      {say("Cancel")}
    </Button>
  );
  if (step.kind === "preview") {
    footer = (
      <>
        <Button variant="tertiary" onClick={close} disabled={busy}>
          {say("Cancel")}
        </Button>
        <Button
          variant="primary"
          onClick={() => void commit(step.preview)}
          disabled={busy || step.preview.people === 0 || labelMissing}
        >
          {busy ? say("Importing…") : say("Import")}
        </Button>
      </>
    );
  } else if (step.kind === "failed") {
    footer = (
      <>
        <Button variant="tertiary" onClick={close}>
          {say("Cancel")}
        </Button>
        <Button variant="primary" onClick={() => void pick()}>
          {say("Pick the file again")}
        </Button>
      </>
    );
  } else if (step.kind === "done") {
    footer = (
      <>
        {onReview && step.result.review > 0 && (
          <Button
            variant="secondary"
            onClick={() => {
              onReview();
              close();
            }}
          >
            {say("Review possible duplicates")}
          </Button>
        )}
        <Button variant="primary" onClick={close}>
          {say("Done")}
        </Button>
      </>
    );
  }

  return (
    <Dialog
      open
      onClose={() => {
        if (!locked) close();
      }}
      title={title}
      helpId="people-import"
      widthClassName="max-w-lg"
      footer={footer}
    >
      {step.kind === "picking" && (
        <p role="status" className="mt-2 text-sm text-ink3">
          {say("Choose a contacts file in the window that opened…")}
        </p>
      )}

      {step.kind === "failed" && (
        <Callout tone="danger" size="sm" className="mt-3">
          {step.words}
        </Callout>
      )}

      {step.kind === "preview" && (
        <>
          <ul className="mt-2 flex flex-col gap-1.5">
            {previewLines(step.preview).map((l) => (
              <li
                key={l.key}
                className={l.tone === "warn" ? "text-sm text-ink" : "text-sm text-ink2"}
              >
                {l.text}
              </li>
            ))}
          </ul>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-sm text-ink2" htmlFor={`${base}-label`}>
              <input
                id={`${base}-label`}
                type="checkbox"
                className="accent-[var(--accent)]"
                checked={labelling}
                disabled={busy}
                onChange={(e) => setLabelling(e.target.checked)}
              />
              {say("Label everyone imported:")}
            </label>
            {labelling && (
              <>
                {labels.length > 0 && (
                  <Select
                    compact
                    aria-label={say("Label for everyone imported")}
                    value={choice}
                    disabled={busy}
                    onChange={(e) => setChoice(e.target.value)}
                  >
                    {labels.map((l) => (
                      <option key={l.id} value={String(l.id)}>
                        {l.name}
                      </option>
                    ))}
                    <option value={NEW_LABEL}>{say("A new label…")}</option>
                  </Select>
                )}
                {(labels.length === 0 || choice === NEW_LABEL) && (
                  <Input
                    aria-label={say("Name of the new label")}
                    placeholder={say("Label name")}
                    value={typed}
                    maxLength={80}
                    disabled={busy}
                    onChange={(e) => setTyped(e.target.value)}
                  />
                )}
              </>
            )}
          </div>
          {labelling && choice === NEW_LABEL && typed.trim() !== "" && (
            <p className="mt-1 text-xs text-ink3">
              {labels.some((l) => foldName(l.name) === typedWhole)
                ? say("You already have a label with that name, so PM uses it.")
                : named
                  ? say("PM makes this label under {name}.", { name: named.parent.name })
                  : say("PM makes this label.")}
            </p>
          )}
          {labelsToo.length > 0 && (
            <p className="mt-1 text-xs text-ink3">
              {say("They are also added to {labelsToo}.", { labelsToo: listed(labelsToo) })}
            </p>
          )}
          {/* Said with the label option itself, not a tick: a label also reaches people who are
              already synced, whether or not anyone in this file is offered to be added. */}
          {labelling && labelBooks !== "" && (
            <p className="mt-1 text-xs text-ink3">
              {say("A label on synced people also appears in {labelBooks}.", { labelBooks })}
            </p>
          )}
          {offers.length > 0 && offerCount(step.preview) > 0 && (
            <div className="mt-3 flex flex-col gap-1" data-help="people-import">
              {offers.map(({ provider, accounts, account, on }) => (
                <div key={provider} className="flex flex-wrap items-center gap-2">
                  <label
                    className="flex items-center gap-2 text-sm text-ink2"
                    htmlFor={`${base}-${provider}`}
                  >
                    <input
                      id={`${base}-${provider}`}
                      type="checkbox"
                      className="accent-[var(--accent)]"
                      checked={on}
                      disabled={busy}
                      onChange={(e) =>
                        setTicked((t) => ({ ...t, [provider]: e.target.checked ? account : null }))
                      }
                    />
                    {offerTickWords(offerCount(step.preview), account, provider)}
                  </label>
                  {accounts.length > 1 && (
                    <Select
                      compact
                      aria-label={say("{provider} account for these people", {
                        provider: providerName(provider),
                      })}
                      value={account}
                      disabled={busy || !on}
                      onChange={(e) => {
                        // (Only offered while it is ticked, and the tick goes with the choice.)
                        const to = e.target.value;
                        setChosen((c) => ({ ...c, [provider]: to }));
                        setTicked((t) => ({ ...t, [provider]: to }));
                      }}
                    >
                      {accounts.map((a) => (
                        <option key={a} value={a}>
                          {a}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>
              ))}
              <p className="text-xs text-ink3">
                {say(
                  "That is the most PM adds. Anyone who turns out to match someone you have, by email, phone or name, is held back, and the result says how many.",
                )}
              </p>
              {step.preview.look_alike > 0 && (
                <p className="text-xs text-ink3">
                  {say(
                    "{lookAlike}. People who look like someone you have are not added: merge them or mark them as different people first, then switch on their {join} row.",
                    {
                      lookAlike: offerReviewWords(
                        step.preview.look_alike,
                        offers.map((o) => o.provider),
                      ),
                      join: sayEither(offers.map((o) => providerName(o.provider))),
                    },
                  )}
                </p>
              )}
            </div>
          )}
        </>
      )}

      {step.kind === "done" && <ImportResultView result={step.result} outcomes={step.outcomes} />}

      {problem && (
        <Callout tone="danger" size="sm" className="mt-3">
          {problem}
        </Callout>
      )}
    </Dialog>
  );
}

function ImportResultView({
  result,
  outcomes,
}: {
  result: PeopleImportResult;
  outcomes: readonly Outcome[];
}) {
  const back = restoredLine(result.restored);
  const kept = result.kept;
  return (
    <div className="mt-2 flex flex-col gap-2 text-sm text-ink2">
      <p role="status" className="text-ink">
        {importedLine(result)}
      </p>
      {back && <p>{back}</p>}
      {outcomes.map(({ provider, account, added }) => (
        <p key={provider}>
          {added === null
            ? say(
                "PM couldn't add them to {provider} ({account}). Nothing was changed there: switch it on from each person's record.",
                { provider: contactsBookName(provider), account },
              )
            : offerAddedWords(added, account, provider)}
        </p>
      ))}
      {outcomes.length > 0 && (result.google_review ?? 0) > 0 && (
        <p>
          {offerReviewWords(
            result.google_review ?? 0,
            outcomes.map((o) => o.provider),
          )}
        </p>
      )}
      {(result.asked ?? 0) > 0 && (
        <p>
          {sayCount(
            result.asked ?? 0,
            "One thing differs from what you changed in PM. It waits under “Changes to check”, at the top of People.",
            "{n} things differ from what you changed in PM. They wait under “Changes to check”, at the top of People.",
          )}
        </p>
      )}
      {kept.length > 0 && (
        <div>
          <p>{say("Kept PM's details where they differed:")}</p>
          <ul className="mt-1 list-disc pl-5">
            {kept.slice(0, KEPT_SHOWN).map((k, i) => (
              <li key={`${i}-${k.name}`}>{keptLine(k)}</li>
            ))}
          </ul>
          {kept.length > KEPT_SHOWN && (
            <p className="mt-1 text-xs text-ink3">
              {say("and {x} more.", { x: kept.length - KEPT_SHOWN })}
            </p>
          )}
        </div>
      )}
      {result.review > 0 && (
        <p className="text-xs text-ink3">
          {sayCount(
            result.review,
            "1 of the people you imported may be someone you already have.",
            "{n} of the people you imported may be people you already have.",
          )}
        </p>
      )}
    </div>
  );
}
