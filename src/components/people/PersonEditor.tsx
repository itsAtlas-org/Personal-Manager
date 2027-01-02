// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The editor: one dialog for adding a person and changing one, with Save and Cancel and no
// autosave (E6: one save is one change). It holds the person as text (`personDraft.ts` turns that
// into a draft and checks it in plain words) and sends the WHOLE record on Save.
//
// A save carries the `updated_at` the person had when the dialog opened. When the backend says the
// record moved since (a sync edited it, or another window), the dialog stays open with everything
// the person typed, says so, and offers to load the latest. It never saves over the newer copy, and
// loading the latest is the person's own choice: it replaces their edits.
//
// "Add details" on a record opens this at the section it names (`section`), scrolled to and focused.

import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPerson, getPerson, updatePerson } from "../../lib/ipc";
import { LeapDayChoice } from "./LeapDayChoice";
import { PartialDateFields } from "./PartialDateFields";
import { ARROW_END, DetailRow } from "./DetailRow";
import { errorWords, labelWords } from "../../lib/people";
import { loadPhoneLib, savedPhone, zoneCountry } from "../../lib/phoneNumber";
import {
  chooseAccount,
  readAddTo,
  readLastAccount,
  writeAddTo,
  writeLastAccount,
} from "../../lib/contactsPrefs";
import {
  CONTACT_PROVIDERS,
  contactsBookName,
  providerName,
  type ContactProvider,
} from "../../lib/contactsProvider";
import {
  blankRow,
  isChangedElsewhere,
  modelFromPerson,
  modelToDraft,
  readsLeapDay,
  rowsOfSection,
  sameGroup,
  sameModel,
  stepRow,
  validateModel,
  type EditorModel,
  type EditorRow,
} from "../../lib/personDraft";
import { DEFAULT_SECTIONS, movePast, sectionTitle, type SectionId } from "../../lib/personRecord";
import { SOCIAL_SUGGESTIONS, isSocial, networkOf, siteName } from "../../lib/social";
import { relationWord, sameRelation } from "../../lib/relations";
import { boxesIn } from "../../lib/storedWhere";
import type { Person, PersonDetailKind } from "../../lib/types";
import {
  Button,
  Callout,
  ConfirmDialog,
  Dialog,
  Field,
  Input,
  Popover,
  Select,
  intoPanel,
  outOfPanel,
} from "../ui";
import { RelationPicker } from "./RelationPicker";
import { NoBoxNotes } from "./StoredNotes";
import { useContactsWrites } from "./useContactsWrites";
import { useLinkedBoxes } from "./useLinkedBoxes";
import { say, sayAs, sayEither } from "../../kit/lib/words";

const NotesEditor = lazy(() => import("./NotesEditor").then((m) => ({ default: m.NotesEditor })));

/** What each kind is called, for the row names a screen reader hears ("Email 2"). */
const KIND_NAMES: Record<PersonDetailKind, string> = {
  email: say("Email"),
  phone: say("Phone"),
  address: say("Address"),
  web: sayAs("a web address", "Link"),
  work: say("Work"),
  school: say("School"),
  nickname: say("Nickname"),
  former_name: say("Former name"),
  date: say("Date"),
  relation: say("Their relation"),
  custom: say("Custom field"),
  location: say("Place"),
  to_you: say("Relation to you"),
};

/** A group of rows, as its arrows name it. */
const GROUP_WORDS: Partial<Record<PersonDetailKind, string>> = {
  email: say("emails"),
  phone: say("phone numbers"),
  address: say("addresses"),
  web: say("links"),
  nickname: say("nicknames"),
  former_name: say("former names"),
  work: say("work"),
  school: say("schools"),
};

/** The buttons that add a row, per section. */
const ADD: Partial<Record<SectionId, { kind: PersonDetailKind; words: string }[]>> = {
  name: [
    { kind: "nickname", words: say("Add a nickname") },
    { kind: "former_name", words: say("Add a former name") },
  ],
  contact: [
    { kind: "email", words: say("Add an email") },
    { kind: "phone", words: say("Add a phone number") },
    { kind: "address", words: say("Add an address") },
    { kind: "web", words: say("Add a link") },
  ],
  work: [
    { kind: "work", words: say("Add work") },
    { kind: "school", words: say("Add school") },
  ],
  dates: [{ kind: "date", words: say("Add a date") }],
  now: [{ kind: "location", words: say("Add a place") }],
  relations: [{ kind: "relation", words: say("Add their relation") }],
  custom: [{ kind: "custom", words: say("Add a custom field") }],
};

interface Props {
  /** The person to change, or null to add one. */
  person: Person | null;
  /** The section to open at (from "Add details"). */
  section?: SectionId;
  /** A new person's name, already typed elsewhere. It counts as unsaved, so closing asks. */
  initialName?: string;
  onClose: () => void;
  /** Saved: their id, whether they are new, and a notice when something beside the save needs
   *  saying. The dialog is closed by the owner. */
  onSaved: (id: number, created: boolean, notice?: string) => void;
  /** The Google accounts PM is sending for. A new person can be added to one (P1): with none, the
   *  tick isn't drawn and the person is a standalone PM person. */
  googleAccounts?: readonly string[];
  /** The same of the Apple accounts, which get a tick of their own. */
  icloudAccounts?: readonly string[];
  /** The user's IANA zone: a new phone number starts with that zone's country beside it. */
  zone?: string | null;
}

/** A row whose box holds a number: a phone, or a WhatsApp one (which may hold a username instead,
 *  and the phone rules leave that as typed). */
const takesNumber = (r: EditorRow) =>
  r.kind === "phone" || (r.social && networkOf(r.label, r.storedValue || r.value) === "whatsapp");

/** The phone numbers of a model in the form they are saved in: international, for a number that has
 *  a country (the one shown, or the one its "+" names). A number with none, and one that was never
 *  touched (its row carries no country), keeps its text. The phone library loads only when there is
 *  one to rewrite, and if it can't load the numbers are saved as typed: a save is never held up. */
async function withSavedPhones(model: EditorModel): Promise<EditorModel> {
  const todo = model.rows.filter((r) => takesNumber(r) && r.country && r.value.trim() !== "");
  if (todo.length === 0) return model;
  try {
    const lib = await loadPhoneLib();
    return {
      ...model,
      rows: model.rows.map((r) =>
        todo.includes(r) ? { ...r, value: savedPhone(lib, r.value, r.country) } : r,
      ),
    };
  } catch {
    return model;
  }
}

export function PersonEditor({
  person,
  section,
  initialName,
  onClose,
  onSaved,
  googleAccounts = [],
  icloudAccounts = [],
  zone,
}: Props) {
  const writes = useContactsWrites();
  // P1: the Add dialog starts with "In Google Contacts" (and "In iCloud Contacts") ticked the first
  // time, then follows the last choice on this device; with more than one account the select
  // defaults to the last one used.
  const [ticked, setTicked] = useState(() => ({
    google: readAddTo("google"),
    icloud: readAddTo("icloud"),
  }));
  const [chosen, setChosen] = useState<Partial<Record<ContactProvider, string>>>({});
  const sendingAt = { google: googleAccounts, icloud: icloudAccounts };
  const offers = CONTACT_PROVIDERS.flatMap((provider) => {
    const accounts = sendingAt[provider];
    const account = chooseAccount(accounts, readLastAccount(provider), chosen[provider]);
    if (person !== null || account === null) return [];
    return [{ provider, accounts, account, on: ticked[provider] }];
  });
  const linkedBoxes = useLinkedBoxes();
  // Where this person's details go: the accounts they are in or on their way to, or the ones ticked below.
  const into = person
    ? person.sources.filter((s) => s.state === "linked" || s.state === "pending_create")
    : offers.filter((offer) => offer.on);
  const [model, setModel] = useState<EditorModel>(() => {
    const stored = modelFromPerson(person);
    return initialName ? { ...stored, display: initialName } : stored;
  });
  // A name brought in is a change from the empty form.
  const [initial, setInitial] = useState<EditorModel>(() =>
    initialName ? { ...model, display: "" } : model,
  );
  // The `updated_at` this edit is based on; replaced when the person loads the latest.
  const [base, setBase] = useState(person?.updated_at ?? "");
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [moved, setMoved] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [reloading, setReloading] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const focusKey = useRef<number | null>(null);
  const socialButton = useRef<HTMLButtonElement>(null);
  const socialPanel = useRef<HTMLDivElement>(null);
  // The section whose add buttons take focus after its last row was removed.
  const focusAdders = useRef<SectionId | null>(null);
  // The arrow that moved something, to keep in view once the page is in its new order.
  const movedBy = useRef<HTMLElement | null>(null);

  const problems = useMemo(() => validateModel(model), [model]);
  const shown = attempted ? problems : {};
  const dirty = !sameModel(model, initial);

  const patch = (p: Partial<EditorModel>) => setModel((m) => ({ ...m, ...p }));
  const patchRow = (key: number, p: Partial<EditorRow>) =>
    setModel((m) => ({
      ...m,
      rows: m.rows.map((r) => {
        if (r.key !== key) return r;
        const next = { ...r, ...p };
        // A number saved before countries existed has none. Its first edit gives it the country of
        // the time zone, as a new number gets, so it is saved in international form like the rest.
        // Only the first edit: choosing "No country" afterwards must stick.
        const saved = initial.rows.find((i) => i.key === key);
        const firstEdit =
          takesNumber(next) &&
          !next.country &&
          r.country === null &&
          saved?.country === null &&
          saved.value === r.value &&
          p.value !== undefined &&
          p.value !== r.value;
        return firstEdit ? { ...next, country: zoneCountry(zone) } : next;
      }),
    }));
  const addRow = (kind: PersonDetailKind) => {
    const row = blankRow(kind);
    // A new number starts with the country of PM's time zone; none when the zone has none.
    if (kind === "phone") row.country = zoneCountry(zone);
    focusKey.current = row.key;
    setModel((m) => ({ ...m, rows: [...m.rows, row] }));
  };
  const addSocial = (label: string) => {
    const row = { ...blankRow("web"), social: true, label };
    if (takesNumber(row)) row.country = zoneCountry(zone);
    focusKey.current = row.key;
    setModel((m) => ({ ...m, rows: [...m.rows, row] }));
  };
  // What they are to you: a row per word, ticked and unticked in the picker.
  const relations = model.rows.filter((r) => r.kind === "to_you").map((r) => r.value);
  const relate = (value: string, on: boolean) =>
    setModel((m) => {
      const others = m.rows.filter((r) => r.kind !== "to_you" || !sameRelation(r.value, value));
      return { ...m, rows: on ? [...others, { ...blankRow("to_you"), value }] : others };
    });
  // The numbers a WhatsApp box can take in one press; an extension or a short code is no use there.
  const numbers = model.rows
    .filter((r) => r.kind === "phone" && /^\+?[\d\s().-]{7,}$/.test(r.value.trim()))
    .map((r) => ({
      value: r.value.trim(),
      country: r.country ?? (r.value.trim().startsWith("+") ? null : zoneCountry(zone)),
    }))
    .filter((n, i, all) => all.findIndex((o) => o.value === n.value) === i);

  // A new row takes focus, and so does a removed row's neighbour (or the section's add buttons when
  // it was the last): the button that was clicked is gone, and focus must not drop to the page
  // behind the dialog. "Add details" lands on its section.
  useEffect(() => {
    if (focusKey.current !== null) {
      const key = focusKey.current;
      focusKey.current = null;
      body.current
        ?.querySelector<HTMLElement>(`[data-row="${key}"] input, [data-row="${key}"] textarea`)
        ?.focus();
    } else if (focusAdders.current !== null) {
      const id = focusAdders.current;
      focusAdders.current = null;
      body.current
        ?.querySelector<HTMLElement>(`[data-section="${id}"] [data-adders] button`)
        ?.focus();
    }
  }, [model.rows]);
  // A move can carry the pressed arrow out of view. Focus stays on it by itself (React puts it
  // back), and React holds the scroll where it was, so follow it.
  useLayoutEffect(() => {
    movedBy.current?.scrollIntoView?.({ block: "nearest" });
    movedBy.current = null;
  }, [model.rows, model.order]);
  useEffect(() => {
    // Someone new starts at their name, not at Cancel, the dialog's first control.
    if (!person && !section) {
      const part = initialName ? "display" : "given";
      body.current?.querySelector<HTMLElement>(`[data-part="${part}"]`)?.focus();
    }
    if (!section) return;
    const at = body.current?.querySelector<HTMLElement>(`[data-section="${section}"]`);
    at?.scrollIntoView?.({ block: "start" });
    at?.querySelector<HTMLElement>("input, textarea, select, button:not([data-move])")?.focus();
    // Only the first draw lands on the section; later edits must not pull the dialog back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function close() {
    if (busy) return;
    if (dirty) setDiscarding(true);
    else onClose();
  }

  async function save() {
    if (busy) return;
    setAttempted(true);
    setRefusal(null);
    if (Object.keys(validateModel(model)).length > 0) return;
    setBusy(true);
    try {
      const saving = await withSavedPhones(model);
      // The international form is a little longer than what was typed: check it still fits.
      if (Object.keys(validateModel(saving)).length > 0) {
        setModel(saving);
        setBusy(false);
        return;
      }
      const draft = modelToDraft(saving);
      // Sent only when it was changed here, so a save leaves an order it never touched alone.
      const order =
        JSON.stringify(saving.order) === JSON.stringify(initial.order) ? undefined : saving.order;
      if (person) {
        await updatePerson(person.id, draft, base, order);
        onSaved(person.id, false);
      } else {
        const id = await createPerson(draft, order);
        const missed: string[] = [];
        for (const { provider, account, on } of offers) {
          // The tick is remembered whether or not it was used this time, and so is the account.
          writeAddTo(provider, on);
          if (!on) continue;
          writeLastAccount(provider, account);
          try {
            await writes.addPeople(provider, [id], account);
          } catch {
            // The person is saved either way: say what didn't happen, in place of an error that
            // would make the save look as though it failed.
            missed.push(contactsBookName(provider));
          }
        }
        if (missed.length > 0) {
          onSaved(
            id,
            true,
            say(
              "The person was added, but PM couldn't add them to {join}. Switch it on from their record.",
              { join: sayEither(missed) },
            ),
          );
        } else onSaved(id, true);
      }
    } catch (err) {
      if (isChangedElsewhere(err)) setMoved(true);
      else setRefusal(errorWords(err, say("PM couldn't save that. Try again.")));
      setBusy(false);
    }
  }

  /** Their latest details, in place of what was typed: only ever on the person's say-so. */
  async function loadLatest() {
    if (!person) return;
    setReloading(true);
    try {
      const fresh = await getPerson(person.id);
      const next = modelFromPerson(fresh);
      setModel(next);
      setInitial(next);
      setBase(fresh.updated_at);
      setMoved(false);
      setAttempted(false);
    } catch (err) {
      setRefusal(errorWords(err, say("PM couldn't read them just now. Try again.")));
    } finally {
      setReloading(false);
    }
  }

  // Your own record has no "Relation to you" and no "Where you met" (what was typed before is kept
  // and saved as it was), and speaks to you rather than of you.
  const you = person?.is_me === true;

  // A social also says which one it is ("Social 2, LinkedIn"): its label is a list of its own beside it,
  // and one from an address book may have none.
  const rowName = (r: EditorRow) => {
    const at = model.rows.filter((x) => sameGroup(x, r)).indexOf(r) + 1;
    if (!r.social) {
      return `${you && r.kind === "relation" ? say("Your relation") : KIND_NAMES[r.kind]} ${at}`;
    }
    const site = isSocial(r.label, "") ? labelWords(r.label) : siteName(r.storedValue);
    return site ? say("Social {at}, {site}", { at, site }) : say("Social {at}", { at });
  };

  function rowsFor(id: SectionId): ReactNode {
    const rows = rowsOfSection(model.rows, id, model.order);
    if (rows.length === 0) return null;
    return (
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {rows.map((r) => {
          const alone = model.rows.filter((x) => sameGroup(x, r)).length === 1;
          const up = stepRow(model, r.key, -1);
          const down = stepRow(model, r.key, 1);
          // A lone row is its group, so its own name says enough.
          const words = (step: typeof up, way: "up" | "down") =>
            step && "group" in step && !alone
              ? way === "up"
                ? say("Move all {kind} up", { kind: GROUP_WORDS[r.kind] })
                : say("Move all {kind} down", { kind: GROUP_WORDS[r.kind] })
              : undefined;
          return (
            <DetailRow
              key={r.key}
              row={r}
              name={rowName(r)}
              problems={shown}
              numbers={numbers}
              self={person?.id}
              first={!up}
              last={!down}
              upWords={words(up, "up")}
              downWords={words(down, "down")}
              onChange={(p) => patchRow(r.key, p)}
              onMove={(by, arrow) => {
                const step = by < 0 ? up : down;
                if (!step) return;
                movedBy.current = arrow;
                setModel((m) =>
                  "rows" in step
                    ? { ...m, rows: step.rows }
                    : { ...m, order: { ...m.order, [step.section]: step.group } },
                );
              }}
              onRemove={() => {
                const at = rows.indexOf(r);
                const next = rows[at + 1] ?? rows[at - 1];
                if (next) focusKey.current = next.key;
                else focusAdders.current = id;
                setModel((m) => ({ ...m, rows: m.rows.filter((x) => x.key !== r.key) }));
              }}
            />
          );
        })}
      </ul>
    );
  }

  const adders = (id: SectionId) => (
    <div data-adders className="flex flex-wrap gap-2">
      {(ADD[id] ?? []).map((a) => (
        <Button key={a.kind} variant="secondary" size="xs" onClick={() => addRow(a.kind)}>
          {you && a.kind === "relation" ? say("Add your relation") : a.words}
        </Button>
      ))}
    </div>
  );

  const text = (key: keyof EditorModel, label: string, extra?: string) => (
    <Field label={label} error={shown[key as string]} className="min-w-36 flex-1">
      {(c) => (
        <Input
          {...c}
          value={model[key] as string}
          data-part={key}
          placeholder={extra}
          onChange={(e) => patch({ [key]: e.target.value } as Partial<EditorModel>)}
        />
      )}
    </Field>
  );

  const heading = (id: SectionId, title = sectionTitle(id, you)) => (
    <h3 className="font-head text-sm font-semibold text-ink">{title}</h3>
  );

  const sections: Record<SectionId, ReactNode> = {
    name: (
      <>
        <div className="flex flex-wrap gap-3">
          {text("prefix", say("Prefix"), "Dr.")}
          {text("given", say("Given name"))}
          {text("middle", say("Middle name"))}
          {text("family", say("Family name"))}
          {text("suffix", say("Suffix"), "Jr.")}
        </div>
        {text("display", say("Display name"), say("PM puts it together from the parts above"))}
        {rowsFor("name")}
        {adders("name")}
      </>
    ),
    you: (
      <div data-help="people-relation" className="flex flex-wrap items-center gap-2">
        {relations.length > 0 && (
          <ul
            aria-label={say("Chosen relations")}
            className="m-0 flex list-none flex-wrap gap-1.5 p-0"
          >
            {relations.map((value) => (
              <li
                key={value}
                className="inline-flex max-w-full items-center gap-1 rounded-full border border-ink4 px-2 py-0.5 text-xs text-ink2"
              >
                <span className="min-w-0 break-words">{relationWord(value)}</span>
                <button
                  type="button"
                  className="text-ink3 hover:text-ink"
                  aria-label={say("Remove {value}", { value: relationWord(value) })}
                  onClick={(e) => {
                    // The chip goes: focus moves to its neighbour's ×, or to Choose.
                    const chip = e.currentTarget.closest("li");
                    const next = chip?.nextElementSibling ?? chip?.previousElementSibling;
                    const to =
                      next?.querySelector("button") ??
                      chip
                        ?.closest("[data-help]")
                        ?.querySelector<HTMLButtonElement>("[aria-haspopup]");
                    to?.focus();
                    relate(value, false);
                  }}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <RelationPicker
          withinDialog
          buttonLabel={say("Choose")}
          targets={[relations]}
          onToggle={relate}
        />
      </div>
    ),
    contact: (
      <>
        {rowsFor("contact")}
        {adders("contact")}
      </>
    ),
    social: (
      <div data-help="people-social" className="flex flex-col gap-3">
        {rowsFor("social")}
        <div data-adders>
          <Popover
            withinDialog
            escapeClipping
            ariaLabel={say("Add a social")}
            panelClassName="min-w-[12rem] p-2"
            trigger={({ open, toggle }) => (
              <Button
                ref={socialButton}
                variant="secondary"
                size="xs"
                aria-haspopup="true"
                aria-expanded={open}
                onClick={toggle}
                onKeyDown={(e) => {
                  if (open) intoPanel(e, socialPanel.current);
                }}
              >
                {say("Add a social")}
              </Button>
            )}
          >
            {({ close }) => (
              <div
                ref={socialPanel}
                className="flex flex-col gap-1"
                onKeyDown={(e) => outOfPanel(e, socialPanel.current, socialButton.current, close)}
              >
                {[...SOCIAL_SUGGESTIONS, say("Other")].map((s) => (
                  <Button
                    key={s}
                    variant="tertiary"
                    size="xs"
                    className="justify-start"
                    onClick={() => {
                      close();
                      addSocial(s === "Other" ? "" : s);
                    }}
                  >
                    {s}
                  </Button>
                ))}
              </div>
            )}
          </Popover>
        </div>
      </div>
    ),
    work: (
      <>
        {rowsFor("work")}
        {adders("work")}
      </>
    ),
    dates: (
      <>
        <div className="flex flex-col gap-1">
          <span className="text-sm text-ink2">{say("Birthday")}</span>
          <PartialDateFields
            name={say("Birthday")}
            fields={model.born}
            error={shown.born}
            // Changing the date away from 29 February hides the question and forgets the answer.
            onChange={(born) => patch({ born, ...(readsLeapDay(born) ? {} : { leap: null }) })}
          />
          {readsLeapDay(model.born) && (
            <LeapDayChoice
              value={model.leap}
              error={shown.leap}
              onChange={(leap) => patch({ leap })}
            />
          )}
        </div>
        {rowsFor("dates")}
        {adders("dates")}
      </>
    ),
    met: (
      // The heading says where you met, so the fields under it only say "Place" and "When".
      <div className="flex flex-wrap items-start gap-3">
        <Field label={say("Place")} error={shown.metWhere} className="min-w-48 flex-1">
          {(c) => (
            <Input
              {...c}
              value={model.metWhere}
              data-part="metWhere"
              onChange={(e) => patch({ metWhere: e.target.value })}
            />
          )}
        </Field>
        <div className="flex flex-col gap-1">
          <span className="text-sm text-ink2">{say("When")}</span>
          <PartialDateFields
            name={say("When you met")}
            fields={model.met}
            error={shown.met}
            onChange={(met) => patch({ met })}
          />
        </div>
      </div>
    ),
    now: (
      <>
        {rowsFor("now")}
        {adders("now")}
      </>
    ),
    relations: (
      <div data-help="people-relations" className="flex flex-col gap-3">
        {rowsFor("relations")}
        {adders("relations")}
      </div>
    ),
    custom: (
      <>
        {rowsFor("custom")}
        {adders("custom")}
      </>
    ),
    notes: (
      <div data-help="people-notes" className="flex flex-col gap-1">
        <Suspense
          fallback={
            <p className="min-h-32 whitespace-pre-wrap break-words rounded-[var(--radius-sm)] border border-ink4 px-3 py-2 text-sm text-ink2">
              {model.notes}
            </p>
          }
        >
          <NotesEditor
            key={base}
            notes={model.notes}
            blocks={model.noteBlocks}
            autoFocus={section === "notes"}
            onChange={({ notes, blocks }) => patch({ notes, noteBlocks: blocks })}
          />
        </Suspense>
        {shown.notes && (
          <p role="alert" className="text-xs text-st-due">
            {shown.notes}
          </p>
        )}
      </div>
    ),
  };

  // Names and Relation to you stay at the top; the rest follow the person's own order. You have
  // no relation to yourself and did not meet yourself; what was typed before stays with the record.
  const hidden = (id: SectionId) => you && (id === "you" || id === "met");
  const movable = model.order.sections.filter((id) => !hidden(id));
  const drawn = (["name", "you"] as SectionId[]).filter((id) => !hidden(id)).concat(movable);

  const sectionArrows = (id: SectionId) => {
    const at = movable.indexOf(id);
    if (at < 0) return null;
    return (
      <div className="flex shrink-0 items-center gap-0.5">
        {([-1, 1] as const).map((by) => {
          const end = movable[at + by] === undefined;
          return (
            <Button
              key={by}
              data-move
              variant="tertiary"
              size="xs"
              aria-label={
                by < 0
                  ? say("Move {id} up", { id: sectionTitle(id, you) })
                  : say("Move {id} down", { id: sectionTitle(id, you) })
              }
              aria-disabled={end}
              className={ARROW_END}
              onClick={(e) => {
                if (end) return;
                movedBy.current = e.currentTarget;
                setModel((m) => ({
                  ...m,
                  order: {
                    ...m.order,
                    sections: movePast(m.order.sections, id, by, movable, DEFAULT_SECTIONS),
                  },
                }));
              }}
            >
              {by < 0 ? "↑" : "↓"}
            </Button>
          );
        })}
      </div>
    );
  };

  const count = Object.keys(shown).length;
  return (
    <>
      <Dialog
        open
        chrome="bar"
        widthClassName="max-w-3xl"
        helpId="people-editor"
        title={
          person
            ? say("Edit {displayName}", { displayName: person.display_name })
            : say("Add a person")
        }
        closeLabel={say("Cancel")}
        closeDisabled={busy}
        onClose={close}
        footer={
          <Button disabled={busy || reloading} onClick={() => void save()}>
            {say("Save")}
          </Button>
        }
      >
        <div ref={body} className="flex flex-col gap-6">
          {moved && (
            <Callout tone="warning" size="sm" body="ink">
              <p>
                {you
                  ? say(
                      "Your record was changed somewhere else since you opened it. What you typed is still here, and nothing has been saved over your newer details.",
                    )
                  : say(
                      "This person was changed somewhere else since you opened them. What you typed is still here, and nothing has been saved over their newer details.",
                    )}
              </p>
              <div className="mt-2">
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={reloading}
                  onClick={() => void loadLatest()}
                >
                  {you ? say("Load your latest details") : say("Load their latest details")}
                </Button>{" "}
                <span className="text-xs text-ink3">{say("This replaces what you typed.")}</span>
              </div>
            </Callout>
          )}
          {refusal && (
            <Callout tone="danger" size="sm">
              {refusal}
            </Callout>
          )}
          {attempted && count > 0 && (
            <Callout tone="danger" size="sm">
              {shown.who ??
                shown.details ??
                (count === 1
                  ? say("One thing needs a look before you save.")
                  : say("{count} things need a look before you save.", { count }))}
            </Callout>
          )}
          {drawn.map((id) => (
            <section
              key={id}
              data-section={id}
              aria-label={sectionTitle(id, you)}
              className="flex flex-col gap-3"
            >
              <div className="flex items-center justify-between gap-2">
                {heading(id)}
                {sectionArrows(id)}
              </div>
              {sections[id]}
              <NoBoxNotes linked={linkedBoxes} into={into} boxes={boxesIn(model, id)} isMe={you} />
            </section>
          ))}
          {offers.map(({ provider, accounts, account, on }) => (
            <section
              key={provider}
              aria-label={contactsBookName(provider)}
              className="flex flex-col gap-2"
            >
              {heading("name", contactsBookName(provider))}
              <label className="flex items-center gap-2 text-sm text-ink2">
                <input
                  type="checkbox"
                  className="accent-[var(--accent)]"
                  checked={on}
                  disabled={busy}
                  onChange={(e) => setTicked((t) => ({ ...t, [provider]: e.target.checked }))}
                />
                {say("In {provider}", { provider: contactsBookName(provider) })}
              </label>
              {accounts.length > 1 && (
                <Select
                  compact
                  aria-label={say("{provider} account for this person", {
                    provider: providerName(provider),
                  })}
                  value={account}
                  disabled={busy || !on}
                  onChange={(e) => setChosen((c) => ({ ...c, [provider]: e.target.value }))}
                >
                  {accounts.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </Select>
              )}
              <p className="text-xs text-ink3">
                {on
                  ? say(
                      "PM adds them to {account} at its next send. You can switch it off on their record.",
                      { account },
                    )
                  : offers.some((o) => o.on)
                    ? say("Nothing about them is sent to {provider}.", {
                        provider: providerName(provider),
                      })
                    : say("They stay in PM only: nothing about them is sent to {provider}.", {
                        provider: providerName(provider),
                      })}
              </p>
            </section>
          ))}
        </div>
      </Dialog>
      <ConfirmDialog
        open={discarding}
        title={say("Throw away your changes?")}
        confirmLabel={say("Throw away")}
        cancelLabel={say("Keep editing")}
        danger
        initialFocus="cancel"
        onConfirm={() => {
          setDiscarding(false);
          onClose();
        }}
        onClose={() => setDiscarding(false)}
      >
        <p className="mt-2 text-sm text-ink2">
          {person
            ? say("What you changed here hasn't been saved.")
            : say("This person hasn't been added yet.")}
        </p>
      </ConfirmDialog>
    </>
  );
}
