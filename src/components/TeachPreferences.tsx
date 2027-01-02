// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM remembers about the person, in the Teach tab (#1714; the preferences of spec §4.5 grew into it): preferences,
// facts, decisions and plans, each with who said it, from and until when it holds, whom it is about and the line in
// the chat it was said in. The person can search them, state a new one (a structured form, or "in your own words"
// parsed by the model into the same fields), edit and delete. What PM picked up by itself stands above the list,
// saved with an Undo or waiting for a yes (#1713, #1715). It reuses the Teach-tab list / modal / run-reload shape.

import { useEffect, useId, useState, type ReactNode } from "react";
import {
  addPreference,
  deletePreference,
  listPreferences,
  onAssistantChanged,
  parsePreferenceStatement,
  updatePreference,
} from "../lib/ipc";
import type { Entity, MemoryKind, Preference } from "../lib/types";
import { isMemory, MEMORY_KIND } from "./assistant/changeWords";
import { PersonPicker } from "./people/PersonPicker";
import { useWaitingChanges, WaitingChanges } from "./assistant/WaitingChanges";
import { useDevMode } from "../lib/capabilities";
import { useDepth, useOptionalUserTime } from "../theme";
import { formatDate, formatDateFull, formatDateOnly } from "../lib/format";
import { civilToday } from "../lib/meetings";
import { DevRaw } from "./dev/DevRaw";
import { DateField } from "./DateField";
import {
  Button,
  Callout,
  Card,
  cn,
  Collapsible,
  ConfirmDialog,
  Dialog,
  Explain,
  Input,
  Select,
  Skeleton,
  Textarea,
  useFieldA11y,
} from "./ui";
import { say } from "../kit/lib/words";
import { projectName } from "../lib/projectName";

const SCOPE_GLOBAL = "global";
const SCOPE_PROJECT = "project";
const SCOPE_CONTEXT = "context";

const NOBODY: ReadonlySet<number> = new Set();

interface FormState {
  kind: MemoryKind;
  person: { id: number; name: string } | null;
  scope: string;
  entityId: number | null;
  condition: string;
  value: string;
  /** `YYYY-MM-DD`, or "" for since it was said, and for no end. */
  startsOn: string;
  endsOn: string;
}

const EMPTY_FORM: FormState = {
  kind: "preference",
  person: null,
  scope: SCOPE_GLOBAL,
  entityId: null,
  condition: "",
  value: "",
  startsOn: "",
  endsOn: "",
};

/** What the search looks through: all that a row shows. */
const wordsOf = (p: Preference) =>
  [p.value, p.condition, p.project_name, p.person, MEMORY_KIND[p.kind]].join(" ").toLowerCase();

/** What PM remembers, rendered inside the Teach tab below the project list. `projects` is the
 *  Teach tab's already-loaded entity list, reused for the project picker (no extra query). */
export function TeachPreferences({
  projects,
  onOpenChat,
}: {
  projects: Entity[];
  onOpenChat?: (conversationId: number, messageId: number | null) => void;
}) {
  const { showPower } = useDepth();
  // null = first load (skeleton); [] = loaded-but-empty.
  const [prefs, setPrefs] = useState<Preference[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The add/edit modal: null = closed; { id: null } = adding; { id } = editing that record.
  const [editing, setEditing] = useState<{ id: number | null; form: FormState } | null>(null);
  const [deleting, setDeleting] = useState<Preference | null>(null);
  const [search, setSearch] = useState("");

  async function load() {
    setError(null);
    try {
      setPrefs(await listPreferences());
    } catch (e) {
      setError(String(e));
      setPrefs((prev) => prev ?? []); // don't hang on the skeleton if the first load fails
    }
  }

  useEffect(() => {
    void load();
    // A yes to one of those above the list puts it there, and an undo takes it away.
    const stop = onAssistantChanged(() => void load());
    return () => void stop.then((off) => off());
  }, []);
  const asked = useWaitingChanges(true, isMemory);

  // Run a mutation, then reload so the UI reflects the true stored state (mirrors TeachView).
  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function openAdd() {
    setEditing({ id: null, form: { ...EMPTY_FORM } });
  }

  function openEdit(p: Preference) {
    setEditing({
      id: p.id,
      form: {
        kind: p.kind,
        person: p.person_id == null ? null : { id: p.person_id, name: p.person ?? "" },
        scope: p.scope,
        entityId: p.entity_id,
        condition: p.condition ?? "",
        value: p.value,
        startsOn: p.starts_on ?? "",
        endsOn: p.ends_on ?? "",
      },
    });
  }

  async function save(form: FormState) {
    const value = form.value.trim();
    if (!value) return;
    const entityId = form.scope === SCOPE_PROJECT ? form.entityId : null;
    const condition = form.scope === SCOPE_CONTEXT ? form.condition.trim() || null : null;
    const endsOn = form.endsOn || null;
    const more = {
      kind: form.kind,
      person_id: form.person?.id ?? null,
      starts_on: form.startsOn || null,
    };
    const id = editing?.id ?? null;
    setEditing(null);
    await run(() =>
      id == null
        ? addPreference(form.scope, entityId, condition, value, endsOn, more)
        : updatePreference(id, form.scope, entityId, condition, value, endsOn, more),
    );
  }

  if (prefs == null) {
    return (
      <section className="mt-8 border-t border-rule pt-5">
        <Skeleton className="h-5 w-28" />
        <Skeleton className="mt-3 h-14 w-full" />
      </section>
    );
  }

  const kept = prefs.filter(hasAYes);
  const asksFor = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = kept.filter((p) => asksFor.every((word) => wordsOf(p).includes(word)));
  const live = found.filter((p) => !p.ended);
  const ended = found.filter((p) => p.ended);
  const row = (p: Preference) => (
    <PreferenceRow
      key={p.id}
      pref={p}
      replacedBy={kept.find((other) => other.replaces === p.id)?.value}
      onOpenChat={onOpenChat}
      showPower={showPower}
      busy={busy}
      onEdit={() => openEdit(p)}
      onDelete={() => setDeleting(p)}
    />
  );

  return (
    <section className="mt-8 border-t border-rule pt-5" data-help="teach-preferences">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            <h2 className="pm-h2">{say("What PM remembers")}</h2>
            <Explain title={say("What does PM remember?")}>
              <p>{say("Short notes about you: preferences, facts, decisions and plans.")}</p>
              <p>
                {say(
                  "PM uses the ones that fit when you chat, when it sorts files and in your briefing.",
                )}
              </p>
              <p>
                {say(
                  "Once you have been quiet for a while, PM reads what you typed in a chat or the Focus box and picks out what will still matter later. What is clear it saves, and shows it with an Undo. Where it isn't sure, or it goes against something PM holds, it asks first.",
                )}
              </p>
              <p>
                {say(
                  "Only your own words count, never a mail, a file or a web page. What you delete here is gone for good.",
                )}
              </p>
            </Explain>
          </div>
          <p className="mt-0.5 text-sm text-ink3">
            {say("About you, and how you like things done.")}
          </p>
        </div>
        <Button variant="secondary" onClick={openAdd} disabled={busy}>
          {say("Add")}
        </Button>
      </div>

      {error && (
        <Callout size="md" className="mt-3">
          {error}
        </Callout>
      )}

      {asked.entries.length > 0 && (
        <ul
          className="mt-4 flex flex-col gap-2"
          aria-label={say("What PM picked up")}
          data-help="teach-pref-asked"
        >
          <WaitingChanges {...asked} from />
        </ul>
      )}

      {kept.length > 0 && (
        <Input
          type="search"
          className="mt-4 w-full"
          data-help="teach-memory-search"
          aria-label={say("Search what PM remembers")}
          placeholder={say("Search what PM remembers")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {kept.length > 0 && found.length === 0 && (
        <p role="status" className="mt-3 text-sm text-ink3">
          {say("PM remembers nothing with these words.")}
        </p>
      )}

      {kept.length === 0 ? (
        <div className="mt-4 flex flex-col items-start gap-2">
          <p className="text-sm text-ink3">
            {say(
              "Nothing yet. Tell PM about you, for example “I don't work on Fridays” or “file invoices under Finances”.",
            )}
          </p>
          <Button variant="tertiary" onClick={openAdd} disabled={busy}>
            {say("Add the first one")}
          </Button>
        </div>
      ) : (
        live.length > 0 && <ul className="mt-4 flex flex-col gap-2">{live.map(row)}</ul>
      )}

      {ended.length > 0 && (
        <div className="mt-4" data-help="teach-pref-ended">
          <Collapsible title={say("Ended ({n})", { n: ended.length })} defaultOpen={false}>
            <ul className="mt-2 flex flex-col gap-2">{ended.map(row)}</ul>
          </Collapsible>
        </div>
      )}

      {editing && (
        <PreferenceModal
          initial={editing.form}
          isEdit={editing.id != null}
          projects={projects}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={save}
        />
      )}

      <ConfirmDialog
        open={deleting != null}
        title={say("Delete what PM remembers?")}
        danger
        confirmLabel={say("Delete")}
        busy={busy}
        onConfirm={() => {
          const id = deleting?.id;
          setDeleting(null);
          if (id != null) void run(() => deletePreference(id));
        }}
        onClose={() => setDeleting(null)}
      >
        {deleting && (
          <>
            <p className="text-ink2">“{deleting.value}”</p>
            <p className="mt-2 text-sm text-ink3">
              {say("It is gone for good. PM doesn't learn it again from the same words.")}
            </p>
          </>
        )}
      </ConfirmDialog>
    </section>
  );
}

/** One that is used. Without a yes there is only what PM has no room yet to ask about. */
const hasAYes = (p: Preference) =>
  p.user_confirmed || !["inferred", "chat", "imported"].includes(p.source);

/** Who said it, and where: the chat, as long as it is there. */
function WhoSaid({
  pref,
  onOpenChat,
}: {
  pref: Preference;
  onOpenChat?: (conversationId: number, messageId: number | null) => void;
}) {
  const on = { date: formatDate(pref.created_at) };
  const chat = pref.conversation_id;
  return (
    <p className="mt-1 text-xs text-ink3">
      {pref.source === "inferred"
        ? say("PM noticed it and you said yes, {date}", on)
        : pref.source === "imported"
          ? say("From another AI, and you said yes, {date}", on)
          : say("You said it, {date}", on)}
      {chat != null && onOpenChat && (
        <>
          {" · "}
          <button
            type="button"
            className="text-accent-text underline underline-offset-2"
            onClick={() => onOpenChat(chat, pref.message_id)}
          >
            {say("Show it in the chat")}
          </button>
        </>
      )}
    </p>
  );
}

function PreferenceRow({
  pref,
  replacedBy,
  onOpenChat,
  showPower,
  busy,
  onEdit,
  onDelete,
}: {
  pref: Preference;
  /** What took its place, in its words. */
  replacedBy?: string;
  onOpenChat?: (conversationId: number, messageId: number | null) => void;
  showPower: boolean;
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { devMode } = useDevMode();

  return (
    <li>
      <Card className="flex items-start justify-between gap-3 p-3" data-help="teach-pref">
        <div className="min-w-0 flex-1">
          {/* An ended one is greyed by its ink, not by opacity: it still has to be read. */}
          <p className={pref.ended ? "text-sm text-ink3" : "text-sm text-ink2"}>{pref.value}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
            {pref.kind !== "preference" && <Chip ended={pref.ended}>{MEMORY_KIND[pref.kind]}</Chip>}
            {/* "Everywhere" says something of a preference only. */}
            {(pref.kind === "preference" || pref.scope !== SCOPE_GLOBAL) && (
              <ScopeChip pref={pref} />
            )}
            {pref.person && (
              <Chip ended={pref.ended}>{say("About {name}", { name: pref.person })}</Chip>
            )}
            {pref.starts_on && (
              <span className="text-ink3">
                {say("from {x}", {
                  x: pref.ended
                    ? formatDateFull(`${pref.starts_on}T12:00:00`)
                    : formatDateOnly(pref.starts_on),
                })}
              </span>
            )}
            {/* An ended one always says the year: "until 12-01" could be any January. */}
            {pref.ends_on && (
              <span className="text-ink3">
                {say("until {x}", {
                  x: pref.ended
                    ? formatDateFull(`${pref.ends_on}T12:00:00`)
                    : formatDateOnly(pref.ends_on),
                })}
              </span>
            )}
            {showPower && (
              <span
                className="font-num text-ink3"
                title={say(
                  "Where it came from, how sure PM is of it, and its row id. {round}% is the confidence: a preference you wrote or said yes to is at 100%.",
                  { round: Math.round(pref.confidence * 100) },
                )}
              >
                {say("{source} · {round}% · id {id}", {
                  source: pref.source,
                  round: Math.round(pref.confidence * 100),
                  id: pref.id,
                })}
              </span>
            )}
          </div>
          {replacedBy && (
            <p className="mt-1 text-xs text-ink3 [overflow-wrap:anywhere]">
              {say("Replaced by “{value}”", { value: replacedBy })}
            </p>
          )}
          <WhoSaid pref={pref} onOpenChat={onOpenChat} />
          {devMode && (
            <DevRaw
              label={say("preference")}
              fields={[
                ["id", pref.id],
                ["scope", pref.scope],
                ["entity_id", pref.entity_id],
                ["source", pref.source],
                ["confidence", `${Math.round(pref.confidence * 100)}%`],
                ["user_confirmed", pref.user_confirmed ? "yes" : "no"],
                ["kind", pref.kind],
                ["person_id", pref.person_id],
                ["starts_on", pref.starts_on],
                ["ends_on", pref.ends_on],
                ["replaces", pref.replaces],
                ["message_id", pref.message_id],
              ]}
            />
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="tertiary" onClick={onEdit} disabled={busy}>
            {say("Edit")}
          </Button>
          <Button variant="tertiary" onClick={onDelete} disabled={busy}>
            {say("Delete")}
          </Button>
        </div>
      </Card>
    </li>
  );
}

/** The scope chip: "Everywhere" / "Project: X" / "When …". */
function ScopeChip({ pref }: { pref: Preference }) {
  let label: string;
  if (pref.scope === SCOPE_PROJECT) {
    label = pref.project_name
      ? say("Project: {projectName}", { projectName: projectName(pref.project_name) })
      : say("A project");
  } else if (pref.scope === SCOPE_CONTEXT) {
    label = pref.condition
      ? say("When {condition}", { condition: pref.condition })
      : say("Situational");
  } else {
    label = say("Everywhere");
  }
  return <Chip ended={pref.ended}>{label}</Chip>;
}

function Chip({ ended, children }: { ended: boolean; children: ReactNode }) {
  return (
    <span
      className={
        ended
          ? "rounded-[var(--radius-sm)] border border-border px-1.5 py-0.5 text-ink3"
          : "rounded-[var(--radius-sm)] bg-accent-soft px-1.5 py-0.5 text-accent-text"
      }
    >
      {children}
    </span>
  );
}

function PreferenceModal({
  initial,
  isEdit,
  projects,
  busy,
  onCancel,
  onSave,
}: {
  initial: FormState;
  isEdit: boolean;
  projects: Entity[];
  busy: boolean;
  onCancel: () => void;
  onSave: (form: FormState) => void;
}) {
  const [form, setForm] = useState<FormState>(initial);
  const [sentence, setSentence] = useState("");
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  // Typed text the date field couldn't read: saving would silently keep the date from before, so it
  // blocks Save. With no date before there is nothing to keep, and it only says so.
  const [badDate, setBadDate] = useState(false);
  const [badStart, setBadStart] = useState(false);
  const [picking, setPicking] = useState(false);
  const startsId = useId();
  const badStartId = useId();
  const orderId = useId();
  const endsId = useId();
  const badDateId = useId();
  const passedId = useId();
  // The person's day in PM's zone, the one the backend ends a preference by. The day itself counts.
  const zone = useOptionalUserTime()?.timeZone;
  const passed = form.endsOn !== "" && form.endsOn < civilToday(zone, new Date());
  const backwards = form.startsOn !== "" && form.endsOn !== "" && form.startsOn > form.endsOn;
  const dateNotes = [badDate && badDateId, passed && passedId, backwards && orderId]
    .filter(Boolean)
    .join(" ");

  // Five label/control pairs that named nothing. The natural-language field also owns the dialog's
  // two loose paragraphs: the "PM turns it into the fields below" hint is its `description`, and the
  // parse failure its `error` — which is what gives that failure a `role="alert"`. Until now a
  // mis-parse rendered silently, so a blind user pressed "Fill in", nothing was announced, and the
  // fields below simply did not change.
  const parseHint = say("PM turns it into the fields below — check them before saving.");
  const noProjectsHint =
    projects.length === 0
      ? say("No projects yet — file some documents first, or pick a different scope.")
      : null;
  const sentenceField = useFieldA11y({ description: parseHint, error: parseError });
  const scopeField = useFieldA11y();
  const projectField = useFieldA11y({ description: noProjectsHint });
  const conditionField = useFieldA11y();
  const valueField = useFieldA11y();
  const kindField = useFieldA11y();

  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));

  // The "in your own words" path: a model call turns one sentence into the fields below, which the
  // user reviews before saving (so a mis-parse is corrected, never silently stored).
  async function parse() {
    const text = sentence.trim();
    if (!text) return;
    setParsing(true);
    setParseError(null);
    try {
      const d = await parsePreferenceStatement(text);
      setForm({
        ...form,
        kind: d.kind ?? "preference",
        scope: d.scope,
        entityId: d.entity_id,
        condition: d.condition ?? "",
        value: d.value,
        endsOn: d.ends_on ?? "",
      });
      setBadDate(false);
    } catch (e) {
      setParseError(String(e));
    } finally {
      setParsing(false);
    }
  }

  const incomplete =
    !form.value.trim() ||
    (form.scope === SCOPE_PROJECT && form.entityId == null) ||
    (badDate && form.endsOn !== "") ||
    (badStart && form.startsOn !== "") ||
    backwards;

  return (
    <Dialog
      open
      onClose={busy ? () => {} : onCancel}
      widthClassName="max-w-lg"
      title={isEdit ? say("Edit what PM remembers") : say("Tell PM something to remember")}
      footer={
        <>
          <Button variant="tertiary" onClick={onCancel} disabled={busy}>
            {say("Cancel")}
          </Button>
          <Button variant="primary" onClick={() => onSave(form)} disabled={busy || incomplete}>
            {busy ? say("Saving…") : say("Save")}
          </Button>
        </>
      }
    >
      {!isEdit && (
        <>
          <div className="mt-4" data-help="teach-pref-nl">
            <label {...sentenceField.labelProps} className="block text-xs text-ink3">
              {say("In your own words")}
            </label>
            <div className="mt-1 flex gap-2">
              <Input
                {...sentenceField.controlProps}
                value={sentence}
                onChange={(e) => setSentence(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void parse();
                  }
                }}
                placeholder={say("e.g. I don't work on Fridays")}
                className="flex-1"
                disabled={parsing}
              />
              <Button
                variant="secondary"
                onClick={() => void parse()}
                disabled={parsing || !sentence.trim()}
              >
                {parsing ? say("Reading…") : say("Fill in")}
              </Button>
            </div>
            {parseError && (
              <p {...sentenceField.errorProps} className="mt-1 text-xs text-st-due">
                {parseError}
              </p>
            )}
            <p {...sentenceField.descriptionProps} className="mt-1 text-xs text-ink3">
              {parseHint}
            </p>
          </div>
          <div className="my-4 border-t border-rule" />
        </>
      )}

      <div className={cn("flex flex-col gap-3", isEdit && "mt-4")}>
        <div>
          <label {...valueField.labelProps} className="block text-xs text-ink3">
            {say("What PM should remember")}
          </label>
          <Textarea
            {...valueField.controlProps}
            className="mt-1"
            rows={2}
            value={form.value}
            onChange={(e) => set({ value: e.target.value })}
            placeholder={say("keep replies short and to the point")}
          />
        </div>

        <div data-help="teach-memory-kind">
          <label {...kindField.labelProps} className="block text-xs text-ink3">
            {say("Kind")}
          </label>
          <Select
            {...kindField.controlProps}
            className="mt-1 w-full"
            value={form.kind}
            onChange={(e) => set({ kind: e.target.value as MemoryKind })}
          >
            {(Object.keys(MEMORY_KIND) as MemoryKind[]).map((kind) => (
              <option key={kind} value={kind}>
                {MEMORY_KIND[kind]}
              </option>
            ))}
          </Select>
        </div>

        <div>
          <label {...scopeField.labelProps} className="block text-xs text-ink3">
            {say("Applies")}
          </label>
          <Select
            {...scopeField.controlProps}
            className="mt-1 w-full"
            value={form.scope}
            onChange={(e) => set({ scope: e.target.value })}
          >
            <option value={SCOPE_GLOBAL}>{say("Everywhere")}</option>
            <option value={SCOPE_PROJECT}>{say("To one project")}</option>
            <option value={SCOPE_CONTEXT}>{say("In a situation")}</option>
          </Select>
        </div>

        {form.scope === SCOPE_PROJECT && (
          <div>
            <label {...projectField.labelProps} className="block text-xs text-ink3">
              {say("Project")}
            </label>
            <Select
              {...projectField.controlProps}
              className="mt-1 w-full"
              value={form.entityId ?? ""}
              onChange={(e) => set({ entityId: e.target.value ? Number(e.target.value) : null })}
            >
              <option value="">{say("Choose a project…")}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectName(p.canonical_name)}
                </option>
              ))}
            </Select>
            {noProjectsHint && (
              <p {...projectField.descriptionProps} className="mt-1 text-xs text-ink3">
                {noProjectsHint}
              </p>
            )}
          </div>
        )}

        {form.scope === SCOPE_CONTEXT && (
          <div>
            <label {...conditionField.labelProps} className="block text-xs text-ink3">
              {say("When")}
            </label>
            <Input
              {...conditionField.controlProps}
              className="mt-1 w-full"
              value={form.condition}
              onChange={(e) => set({ condition: e.target.value })}
              placeholder={say("during work hours")}
            />
          </div>
        )}

        <div data-help="teach-memory-person">
          <p className="text-xs text-ink3">{say("About somebody (optional)")}</p>
          {form.person ? (
            <div className="mt-1 flex items-center gap-2 text-sm text-ink">
              <span>{form.person.name}</span>
              <Button size="sm" variant="tertiary" onClick={() => set({ person: null })}>
                {say("Remove")}
              </Button>
            </div>
          ) : picking ? (
            <div className="mt-1">
              <PersonPicker
                exclude={NOBODY}
                leaveOutYou
                onPick={(p) => {
                  set({ person: { id: p.id, name: p.display_name } });
                  setPicking(false);
                }}
              />
            </div>
          ) : (
            <Button size="sm" className="mt-1" onClick={() => setPicking(true)}>
              {say("Choose a contact")}
            </Button>
          )}
        </div>

        <div data-help="teach-memory-starts">
          <label htmlFor={startsId} className="block text-xs text-ink3">
            {say("Starts on (optional)")}
          </label>
          <DateField
            id={startsId}
            ariaLabel={say("Starts on (optional)")}
            value={form.startsOn}
            onCommit={(startsOn) => set({ startsOn })}
            onReject={() => setBadStart(true)}
            onAccept={() => setBadStart(false)}
            refused={badStart}
            describedBy={badStart ? badStartId : undefined}
            wrapperClassName="mt-1 w-full"
            className="h-9 px-2 text-sm"
          />
          {badStart && (
            <p id={badStartId} role="alert" className="mt-1 text-xs text-st-due">
              {form.startsOn
                ? say("That isn’t a date. Type it as dd-mm-yyyy, pick one, or clear it.")
                : say("That isn’t a date, so none is set.")}
            </p>
          )}
        </div>

        <div data-help="teach-pref-ends">
          <label htmlFor={endsId} className="block text-xs text-ink3">
            {say("Ends on (optional)")}
          </label>
          <DateField
            id={endsId}
            ariaLabel={say("Ends on (optional)")}
            value={form.endsOn}
            onCommit={(endsOn) => set({ endsOn })}
            onReject={() => setBadDate(true)}
            onAccept={() => setBadDate(false)}
            refused={badDate}
            describedBy={dateNotes || undefined}
            wrapperClassName="mt-1 w-full"
            className="h-9 px-2 text-sm"
          />
          {badDate && (
            <p id={badDateId} role="alert" className="mt-1 text-xs text-st-due">
              {form.endsOn
                ? say("That isn’t a date. Type it as dd-mm-yyyy, pick one, or clear it.")
                : say("That isn’t a date, so none is set.")}
            </p>
          )}
          {passed && (
            <p id={passedId} className="mt-1 text-xs text-ink3">
              {say("That day has passed, so PM won’t use this.")}
            </p>
          )}
          {backwards && (
            <p id={orderId} role="alert" className="mt-1 text-xs text-st-due">
              {say("It would end before it starts.")}
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
