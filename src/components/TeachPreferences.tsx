// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Preferences section of the Teach tab (structured preference model, spec §4.5 — PR 2). Lists
// the typed preference records that replaced the free-text "Learning You" blob, and lets the user
// state a new one (a structured form, or "in your own words" parsed by the model into the same
// fields), confirm a migrated/inferred one, edit, or delete. Every action calls the same backend the
// chat/migration use — no new write path — and reuses the Teach-tab list / modal / run-reload shape.

import { useEffect, useId, useState } from "react";
import {
  addPreference,
  confirmPreference,
  deletePreference,
  listPreferences,
  parsePreferenceStatement,
  updatePreference,
} from "../lib/ipc";
import type { Entity, Preference } from "../lib/types";
import { useDevMode } from "../lib/capabilities";
import { useDepth, useOptionalUserTime } from "../theme";
import { formatDateFull, formatDateOnly } from "../lib/format";
import { civilToday } from "../lib/meetings";
import { DevRaw } from "./dev/DevRaw";
import { DateField } from "./DateField";
import {
  Button,
  Callout,
  Card,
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

interface FormState {
  scope: string;
  entityId: number | null;
  condition: string;
  value: string;
  /** `YYYY-MM-DD`, or "" for no end. */
  endsOn: string;
}

const EMPTY_FORM: FormState = {
  scope: SCOPE_GLOBAL,
  entityId: null,
  condition: "",
  value: "",
  endsOn: "",
};

/** The Preferences section, rendered inside the Teach tab below the project list. `projects` is the
 *  Teach tab's already-loaded entity list, reused for the project picker (no extra query). */
export function TeachPreferences({ projects }: { projects: Entity[] }) {
  const { showPower } = useDepth();
  // null = first load (skeleton); [] = loaded-but-empty.
  const [prefs, setPrefs] = useState<Preference[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The add/edit modal: null = closed; { id: null } = adding; { id } = editing that record.
  const [editing, setEditing] = useState<{ id: number | null; form: FormState } | null>(null);
  const [deleting, setDeleting] = useState<Preference | null>(null);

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
  }, []);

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
        scope: p.scope,
        entityId: p.entity_id,
        condition: p.condition ?? "",
        value: p.value,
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
    const id = editing?.id ?? null;
    setEditing(null);
    await run(() =>
      id == null
        ? addPreference(form.scope, entityId, condition, value, endsOn)
        : updatePreference(id, form.scope, entityId, condition, value, endsOn),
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

  const live = prefs.filter((p) => !p.ended);
  const ended = prefs.filter((p) => p.ended);
  const row = (p: Preference) => (
    <PreferenceRow
      key={p.id}
      pref={p}
      showPower={showPower}
      busy={busy}
      onConfirm={() => void run(() => confirmPreference(p.id))}
      onEdit={() => openEdit(p)}
      onDelete={() => setDeleting(p)}
    />
  );

  return (
    <section className="mt-8 border-t border-rule pt-5" data-help="teach-preferences">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            <h2 className="pm-h2">{say("Preferences")}</h2>
            <Explain title={say("What are preferences?")}>
              <p>{say("Short notes on how you like things done.")}</p>
              <p>
                {say(
                  "PM uses the ones that fit when you chat, when it sorts files and in your briefing.",
                )}
              </p>
              <p>{say("A suggested one is not used until you keep it.")}</p>
            </Explain>
          </div>
          <p className="mt-0.5 text-sm text-ink3">{say("How you like things done.")}</p>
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

      {prefs.length === 0 ? (
        <div className="mt-4 flex flex-col items-start gap-2">
          <p className="text-sm text-ink3">
            {say(
              "Nothing yet. Tell PM how you work, for example “file invoices under Finances” or “keep replies short during work hours”.",
            )}
          </p>
          <Button variant="tertiary" onClick={openAdd} disabled={busy}>
            {say("Add your first preference")}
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
        title={say("Delete this preference?")}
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
        {deleting && <p className="text-ink2">“{deleting.value}”</p>}
      </ConfirmDialog>
    </section>
  );
}

function PreferenceRow({
  pref,
  showPower,
  busy,
  onConfirm,
  onEdit,
  onDelete,
}: {
  pref: Preference;
  showPower: boolean;
  busy: boolean;
  onConfirm: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  // A suggestion the user hasn't vouched for yet — offer a one-click confirm. Both migrated/inferred
  // records and ones PM noticed you state in chat (source "chat", card 7F) surface this way; a chat
  // one gets its own origin label so it's clear where the suggestion came from.
  const fromChat = pref.source === "chat";
  const fromImported = pref.source === "imported";
  const unconfirmed =
    (pref.source === "inferred" || fromChat || fromImported) && !pref.user_confirmed;
  const { devMode } = useDevMode();

  return (
    <li>
      <Card className="flex items-start justify-between gap-3 p-3" data-help="teach-pref">
        <div className="min-w-0 flex-1">
          {/* An ended one is greyed by its ink, not by opacity: it still has to be read. */}
          <p className={pref.ended ? "text-sm text-ink3" : "text-sm text-ink2"}>{pref.value}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
            <ScopeChip pref={pref} />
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
            {unconfirmed && (
              <span
                className="rounded-[var(--radius-sm)] border border-border px-1.5 py-0.5 text-ink3"
                title={
                  pref.ended
                    ? fromChat
                      ? say(
                          "PM noticed you said this in chat. It has ended; edit it to use it again.",
                        )
                      : fromImported
                        ? say(
                            "Imported from another AI's memory. It has ended; edit it to use it again.",
                          )
                        : say(
                            "PM carried this over from your earlier profile. It has ended; edit it to use it again.",
                          )
                    : fromChat
                      ? say("PM noticed you said this in chat — keep it if it's right.")
                      : fromImported
                        ? say("Imported from another AI's memory — keep it if it's right.")
                        : say(
                            "PM carried this over from your earlier profile — keep it if it's right.",
                          )
                }
              >
                {fromChat
                  ? say("Suggested from chat")
                  : fromImported
                    ? say("Imported")
                    : say("Suggested")}
              </span>
            )}
            {showPower && (
              <span
                className="font-num text-ink3"
                title={
                  pref.ends_on
                    ? say(
                        "Where it came from, how sure PM is of it, and its row id.\n\n{round}% is the confidence. A preference you typed in — or one you've since Kept — sits at 100% and is used in prompts until it ends. One PM distilled from a chat or an AI-memory import starts at 60% and is withheld from prompts until you Keep it.",
                        { round: Math.round(pref.confidence * 100) },
                      )
                    : say(
                        "Where it came from, how sure PM is of it, and its row id.\n\n{round}% is the confidence. A preference you typed in — or one you've since Kept — sits at 100% and is used in prompts. One PM distilled from a chat or an AI-memory import starts at 60% and is withheld from prompts until you Keep it.",
                        { round: Math.round(pref.confidence * 100) },
                      )
                }
              >
                {say("{source} · {round}% · id {id}", {
                  source: pref.source,
                  round: Math.round(pref.confidence * 100),
                  id: pref.id,
                })}
              </span>
            )}
          </div>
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
                ["ends_on", pref.ends_on],
              ]}
            />
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {/* Keeping an ended one wouldn't bring it back; Edit does, and confirms it. */}
          {unconfirmed && !pref.ended && (
            <Button variant="secondary" onClick={onConfirm} disabled={busy}>
              {say("✓ Keep")}
            </Button>
          )}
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
  return (
    <span
      className={
        pref.ended
          ? "rounded-[var(--radius-sm)] border border-border px-1.5 py-0.5 text-ink3"
          : "rounded-[var(--radius-sm)] bg-accent-soft px-1.5 py-0.5 text-accent-text"
      }
    >
      {label}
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
  const endsId = useId();
  const badDateId = useId();
  const passedId = useId();
  // The person's day in PM's zone, the one the backend ends a preference by. The day itself counts.
  const zone = useOptionalUserTime()?.timeZone;
  const passed = form.endsOn !== "" && form.endsOn < civilToday(zone, new Date());
  const dateNotes = [badDate && badDateId, passed && passedId].filter(Boolean).join(" ");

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
    (badDate && form.endsOn !== "");

  return (
    <Dialog
      open
      onClose={busy ? () => {} : onCancel}
      widthClassName="max-w-lg"
      title={isEdit ? say("Edit preference") : say("Add a preference")}
      footer={
        <>
          <Button variant="tertiary" onClick={onCancel} disabled={busy}>
            {say("Cancel")}
          </Button>
          <Button variant="primary" onClick={() => onSave(form)} disabled={busy || incomplete}>
            {busy ? say("Saving…") : isEdit ? say("Save") : say("Add preference")}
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
                placeholder={say("e.g. file invoices under Finances")}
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

      <div className="flex flex-col gap-3">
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

        <div>
          <label {...valueField.labelProps} className="block text-xs text-ink3">
            {say("Preference")}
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
        </div>
      </div>
    </Dialog>
  );
}
