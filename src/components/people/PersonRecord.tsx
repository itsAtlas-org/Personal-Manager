// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The right pane's record: the name block (name, other names, when you last met, star and labels),
// then a section for each kind of thing PM holds about them. A section with nothing in it is not
// drawn; "Add details" offers those, and opens the editor at the one chosen. Each section folds, and
// the fold is remembered on this device.
//
// The record re-reads its person whenever `version` moves (the tab bumps it on every change notice
// and after every write of its own), so it follows an edit from anywhere. Until the first read lands
// the header is drawn from the list's row, so the pane never flashes empty.
//
// Everything a contact's text says is untrusted (a file or a sync wrote it), so it renders as React
// text only. A web value opens only through `openLink` and only when `linkTarget` accepts it
// (http, https or mailto); anything else, a handle or a `javascript:` string, is text with Copy.
// There are no `tel:` links.

import {
  Fragment,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { copyViaHost, openContextMenu } from "../../lib/contextMenu";
import { meMenuItem } from "../../lib/personMenu";
import { useRememberedFold } from "../../lib/foldPrefs";
import { formatDate } from "../../lib/format";
import { getPerson, personPhoto, updatePerson } from "../../lib/ipc";
import { openLink } from "../../lib/linkFailure";
import {
  formatPartial,
  describeBirthday,
  isLeapDayBirthday,
  LEAP_DAY_WORDS,
} from "../../lib/partialDate";
import { labelWords } from "../../lib/people";
import { chipNames } from "../../lib/peopleLabels";
import { isChangedElsewhere, modelFromPerson, modelToDraft } from "../../lib/personDraft";
import { loadPhoneLib, typePhone } from "../../lib/phoneNumber";
import { isSocial, networkOf, shownName, siteName, socialAddress } from "../../lib/social";
import { relationWords } from "../../lib/relations";
import type { PlaceKeys } from "../../lib/showPlace";
import {
  copiedWords,
  detailsOfKinds,
  detailsOfSection,
  emptySections,
  lastMetLine,
  linkTarget,
  mailTarget,
  rangeText,
  recordOrder,
  sectionHasContent,
  sectionTitle,
  SECTION_KINDS,
  type SectionId,
} from "../../lib/personRecord";
import type {
  LeapDay,
  MergedIn as Merged,
  Person,
  PersonDetail,
  PersonLabel,
  PersonRow,
} from "../../lib/types";
import { Button, Callout, Collapsible, Popover, Skeleton } from "../ui";
import { AddressPin } from "./AddressPin";
import { ChangesToCheck } from "./ChangesToCheck";
import { LabelChipName } from "./LabelChipName";
import { LabelPicker } from "./LabelPicker";
import { PersonCircle } from "./PersonCircle";
import { PersonProjects } from "./PersonProjects";
import { PersonTasks } from "./PersonTasks";
import { SourcesSection } from "./SourcesSection";
import { MergedIn } from "./MergedIn";
import { ClosingLine, HeaderNotes, OwnNote, StoredNote, StoredWhereProvider } from "./StoredNotes";
import { PersonTimeLine } from "./TimeThere";
import { usePersonTasks } from "./usePersonTasks";
import { YouBadge } from "./YouBadge";
import { gateOf, NO_CONTACTS, sourcesWorthShowing, type ContactsState } from "./useContactsState";
import { say, sayAs, sayCommas } from "../../kit/lib/words";

const FormattedNotes = lazy(() =>
  import("./FormattedNotes").then((m) => ({ default: m.FormattedNotes })),
);

interface Props {
  /** The list's row for them: the header until their full record arrives. */
  row: PersonRow;
  /** Moves whenever something may have changed them; the record reads again. */
  version: number;
  /** Every label there is, for the picker and what each chip says. */
  labels: readonly PersonLabel[];
  /** One write; the tab says its failure and reads the list again. Resolves to whether it worked. */
  run: (write: () => Promise<unknown>) => Promise<boolean>;
  onEdit: (person: Person, section?: SectionId) => void;
  onStar: (starred: boolean) => void;
  onToggleLabel: (labelId: number, on: boolean) => void;
  /** Ask for a new label's name, starting from what was typed in the picker. */
  onNewLabel: (typed: string) => void;
  onOpenProject?: (project: string) => void;
  /** Open the map on one of their places (showPlace.ts). Without it there is no "Show on map". */
  onShowPlace?: (place: PlaceKeys) => void;
  /** Open somebody they are related to. Without it their names are plain words. */
  onOpenPerson?: (id: number) => void;
  /** The Timeline section, under Projects, drawn from the full record. When it is given it carries
   *  the "Last met" line, so the header leaves it out rather than say it twice. */
  timeline?: (person: Person, today: Date) => ReactNode;
  /** "Log a meeting": open the entry dialog for this person. Without it the button is not drawn. */
  onLogMeeting?: () => void;
  /** Mark this person as the user, or nobody; the ⋯ menu shows only when it is given. */
  onSetMe?: (on: boolean) => void;
  /** Take a merge apart again. Without it a record doesn't say who was merged into it. */
  onSeparate?: (person: Person, merge: Merged) => Promise<void>;
  /** What the tab knows about Google Contacts: the accounts, which are sending, and what waits.
   *  Without it the record draws no Google controls. */
  contacts?: ContactsState;
}

/** A person from `getPerson`, or null when what came back isn't one. */
function asPerson(value: unknown): Person | null {
  return value !== null && typeof value === "object" && Array.isArray((value as Person).details)
    ? (value as Person)
    : null;
}

/** The kind's word where a detail has no label of its own. */
const KIND_WORD: Partial<Record<PersonDetail["kind"], string>> = {
  email: say("Email"),
  phone: say("Phone"),
  address: say("Address"),
  web: sayAs("a web address", "Link"),
  date: say("Date"),
  relation: say("Relation"),
  custom: say("Field"),
};

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export function PersonRecord({
  row,
  version,
  labels,
  run,
  onEdit,
  onStar,
  onToggleLabel,
  onNewLabel,
  onOpenProject,
  onShowPlace,
  onOpenPerson,
  timeline,
  onLogMeeting,
  onSetMe,
  onSeparate,
  contacts = NO_CONTACTS,
}: Props) {
  const [person, setPerson] = useState<Person | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const sent = useRef(0);

  useEffect(() => {
    const n = ++sent.current;
    getPerson(row.id)
      .then((p) => {
        if (n !== sent.current) return;
        const found = asPerson(p);
        setPerson(found);
        setFailed(found === null);
      })
      .catch(() => {
        if (n === sent.current) setFailed(true);
      });
  }, [row.id, version, attempt]);

  // What the header shows comes from the full record once it is here, and from the row before.
  const name = person?.display_name ?? row.display_name;
  const ident = person?.uid ?? row.uid;
  const starred = person?.starred ?? row.starred;
  const trashed = (person?.trashed_at ?? row.trashed_at) !== null;
  const isMe = person?.is_me ?? row.is_me ?? false;
  const carried = person?.labels ?? row.labels;
  const chips = useMemo(() => chipNames(labels), [labels]);
  const today = new Date();

  // Taking a chip off unmounts the button that has focus, which would drop it to the page: once the
  // label is gone, focus moves to the chip that took its place (or the one before, or the picker).
  // Only when focus really did fall to the page, so a click elsewhere in the meantime is not undone.
  const labelsAt = useRef<HTMLDivElement>(null);
  const refocusChip = useRef<number | null>(null);
  const carriedKey = carried.map((l) => l.id).join(",");
  useEffect(() => {
    const at = refocusChip.current;
    if (at === null) return;
    refocusChip.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const xs = labelsAt.current?.querySelectorAll<HTMLElement>("button[data-chip-x]");
    const next = xs && xs.length > 0 ? xs[Math.min(at, xs.length - 1)] : null;
    (next ?? labelsAt.current?.querySelector<HTMLElement>("button:not([data-chip-x])"))?.focus();
  }, [carriedKey]);

  const record = (
    <section
      aria-label={row.display_name}
      data-help="people-record"
      className="flex flex-col gap-5 p-6"
    >
      <header className="flex flex-col gap-3">
        {/* In a narrow pane the name, then the buttons, go on lines of their own. */}
        <div className="flex flex-wrap items-start gap-4">
          <PersonCircle
            id={row.id}
            ident={ident}
            name={name}
            photo={person ? person.photo : row.photo}
            load={personPhoto}
            className="h-14 w-14 text-lg"
          />
          <div className="min-w-[min(100%,8rem)] flex-1">
            <h2 className="pm-person-name flex items-center gap-2 break-words font-head text-xl font-semibold text-ink">
              <span className="min-w-0 break-words">{name}</span>
              {isMe && <YouBadge />}
            </h2>
            {person && <NameLines person={person} today={today} lastMet={!timeline && !isMe} />}
            {person && !trashed && !isMe && <PersonTimeLine person={person} />}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {!trashed && (
              <Button
                variant="tertiary"
                size="xs"
                aria-pressed={starred}
                aria-label={starred ? say("Unstar this person") : say("Star this person")}
                onClick={() => onStar(!starred)}
              >
                {starred ? "★" : "☆"}
              </Button>
            )}
            {person && !trashed && !isMe && onLogMeeting && (
              <Button variant="secondary" size="xs" onClick={onLogMeeting}>
                {say("Log a meeting")}
              </Button>
            )}
            {person && !trashed && (
              <Button variant="secondary" size="xs" onClick={() => onEdit(person)}>
                {say("Edit")}
              </Button>
            )}
            {person && !trashed && onSetMe && (
              <Button
                variant="tertiary"
                size="xs"
                aria-haspopup="menu"
                aria-label={say("More for {name}", { name })}
                onClick={(e) =>
                  openContextMenu(e, say("More for {name}", { name }), [meMenuItem(isMe, onSetMe)])
                }
              >
                ⋯
              </Button>
            )}
          </div>
        </div>

        {/* The picker comes before the chips: it hangs off its button, and one tick can put on several
            labels at once, which would move a button after them, and the box being ticked with it. */}
        <div ref={labelsAt} data-help="people-labels" className="flex items-start gap-1.5">
          {!trashed && (
            <LabelPicker
              labels={labels}
              targets={[{ labels: carried }]}
              buttonLabel={say("Add label")}
              onToggle={onToggleLabel}
              onNew={onNewLabel}
            />
          )}
          {carried.length > 0 && (
            <ul
              aria-label={say("Labels")}
              className="m-0 mt-0.5 flex min-w-0 flex-1 list-none flex-wrap gap-1.5 p-0"
            >
              {carried.map((l, i) => (
                <li
                  key={l.id}
                  title={l.name}
                  className="relative inline-flex max-w-full items-center gap-1 rounded-full border border-ink4 px-2 py-0.5 text-xs text-ink3"
                >
                  <LabelChipName label={l} names={chips} />
                  {!trashed && (
                    <button
                      type="button"
                      data-chip-x
                      className="text-ink3 hover:text-ink"
                      aria-label={say("Remove the label {name}", { name: l.name })}
                      onClick={() => {
                        refocusChip.current = i;
                        onToggleLabel(l.id, false);
                      }}
                    >
                      ×
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        {person && <HeaderNotes person={person} />}
      </header>

      {person?.trashed_at && (
        <Callout tone="info" size="sm" body="ink">
          {say(
            "In Trash since {trashedAt}. Restore them from the Trash filter to change anything.",
            { trashedAt: formatDate(person.trashed_at) },
          )}
        </Callout>
      )}

      {person ? (
        <>
          {/* Fields both sides changed, and a contact of theirs that changed before PM could delete
              it: the answers sit here, on the person. A contact deleted at its provider is answered
              on its Sources row, so it isn't asked twice on one screen. */}
          <ChangesToCheck
            changes={contacts.changes.filter(
              (c) =>
                (c.kind === "conflicts" || c.kind === "delete_changed") &&
                c.person_id === person.id,
            )}
            gateFor={(provider, acct) => gateOf(contacts, provider, acct)}
            showPerson={false}
            onAnswered={() => {
              contacts.reload();
            }}
            className="rounded-[var(--radius)] border border-border p-3"
          />
          <Sections
            person={person}
            today={today}
            trashed={trashed}
            run={run}
            onEdit={onEdit}
            onOpenProject={onOpenProject}
            onShowPlace={onShowPlace}
            onOpenPerson={onOpenPerson}
          />
          {timeline?.(person, today)}
          {sourcesWorthShowing(person, contacts, trashed) && (
            <RecordSection id="sources">
              <SourcesSection person={person} contacts={contacts} trashed={trashed} run={run} />
            </RecordSection>
          )}
          {/* Outside the section, so folding Sources doesn't hide what the notes above leave out. */}
          <ClosingLine person={person} />
          {onSeparate && !trashed && (
            <MergedIn person={person} onSeparate={(merge) => onSeparate(person, merge)} />
          )}
        </>
      ) : failed ? (
        <Callout tone="danger" size="sm">
          <span>{say("PM couldn't read this person just now.")}</span>{" "}
          <Button variant="tertiary" size="xs" onClick={() => setAttempt((n) => n + 1)}>
            {say("Try again")}
          </Button>
        </Callout>
      ) : (
        <div role="status" aria-label={say("Reading this person")} className="flex flex-col gap-3">
          <Skeleton className="h-5" />
          <Skeleton className="h-5" />
          <Skeleton className="h-5" />
        </div>
      )}
    </section>
  );
  return (
    <StoredWhereProvider person={person} contacts={contacts}>
      {record}
    </StoredWhereProvider>
  );
}

/** Other names, the name in parts when it differs, and when you last met. */
function NameLines({
  person,
  today,
  lastMet,
}: {
  person: Person;
  today: Date;
  /** Say when you last met: not when the Timeline section does, and never on your own record. */
  lastMet: boolean;
}) {
  const parts = [
    person.name_prefix,
    person.given_name,
    person.middle_name,
    person.family_name,
    person.name_suffix,
  ]
    .filter((s) => s.trim() !== "")
    .join(" ");
  // Nicknames and former names, in the person's own order.
  const otherNames = recordOrder(person.order).name.map((kind) => ({
    lead: kind === "nickname" ? say("Also known as") : say("Formerly"),
    names: detailsOfKinds(person, [kind]).map((d) => d.value),
  }));
  // Yours, if you chose one before saying this is you, is hidden.
  const toYou = person.is_me ? [] : detailsOfKinds(person, ["to_you"]).map((d) => d.value);
  return (
    <div className="mt-0.5 flex flex-col gap-0.5 text-sm text-ink3">
      {toYou.length > 0 && (
        <div className="break-words text-ink2">
          <p>
            <span className="sr-only">{say("Relation to you:")} </span>
            {relationWords(toYou)}
          </p>
          <OwnNote what={say("Relation to you")} />
        </div>
      )}
      {parts !== "" && parts !== person.display_name && <p className="break-words">{parts}</p>}
      {otherNames.map(
        ({ lead, names }) =>
          names.length > 0 && (
            <p key={lead} className="break-words">
              {lead} {sayCommas(names)}
            </p>
          ),
      )}
      {lastMet && <p>{lastMetLine(person.last_met, today)}</p>}
    </div>
  );
}

// --- sections ------------------------------------------------------------------------------------------

/** One folding section; the fold is remembered on this device. */
function RecordSection({
  id,
  isMe,
  count,
  children,
}: {
  id: SectionId | "projects" | "tasks" | "sources";
  /** The user's own record words some titles differently. */
  isMe?: boolean;
  count?: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useRememberedFold(`people.record.${id}`, true);
  const title =
    id === "projects"
      ? say("Projects")
      : id === "tasks"
        ? say("Open tasks")
        : id === "sources"
          ? say("Sources")
          : sectionTitle(id, isMe);
  return (
    <section aria-label={title} className="pm-person-section">
      <Collapsible title={title} open={open} onOpenChange={setOpen} meta={count}>
        <div className="mt-2 pl-5">{children}</div>
      </Collapsible>
    </section>
  );
}

function Sections({
  person,
  today,
  trashed,
  run,
  onEdit,
  onOpenProject,
  onShowPlace,
  onOpenPerson,
}: {
  person: Person;
  today: Date;
  trashed: boolean;
  run: Props["run"];
  onEdit: Props["onEdit"];
  onOpenProject?: (project: string) => void;
  onShowPlace?: Props["onShowPlace"];
  onOpenPerson?: Props["onOpenPerson"];
}) {
  // Somebody in Trash is a name until they are restored.
  const personLink = (id: number | undefined, name: string) =>
    id !== undefined && onOpenPerson ? (
      <button
        type="button"
        className="break-words text-left text-accent-text underline underline-offset-2"
        onClick={() => onOpenPerson(id)}
      >
        {name}
      </button>
    ) : (
      name
    );
  const tasks = usePersonTasks(person.id, trashed);
  const has = (id: SectionId) => sectionHasContent(person, id);
  // Beside each row that is on the map, and no other: one that ended, or a place they moved on from, has
  // no pin to open (`Person.on_map`).
  const showOnMap = (d: PersonDetail) =>
    onShowPlace && person.on_map?.includes(d.id) ? (
      <Button
        variant="tertiary"
        size="xs"
        aria-label={say("Show on map: {value}", { value: oneLine(d.value) })}
        onClick={() =>
          onShowPlace({
            person: person.uid,
            kind: d.kind === "location" ? "now" : "address",
            id: String(d.id),
          })
        }
      >
        {say("Show on map")}
      </Button>
    ) : null;
  const offers = emptySections(person);
  const birthday = describeBirthday(person.birthday, today, person.leap_day);
  const leapling = isLeapDayBirthday(person.birthday);

  // Answering the question unmounts the button that has focus, which would drop it to the page: once
  // the re-read brings the answer, focus moves to the line that replaced the question. Only when
  // focus really did fall to the page, so a click elsewhere in the meantime is not undone.
  const answerAt = useRef<HTMLLIElement>(null);
  const refocusAnswer = useRef(false);
  // A question answered just before the record moved to someone else must not pull focus when that
  // person's own answer shows. Declared before the effect below, so it runs first.
  useEffect(() => {
    refocusAnswer.current = false;
  }, [person.id]);
  useEffect(() => {
    if (!refocusAnswer.current || person.leap_day === null) return;
    refocusAnswer.current = false;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    answerAt.current?.focus();
  }, [person.leap_day]);

  // Drawn in the person's own order; an empty one is not drawn.
  // As typed: words without formatting are not Markdown, and a file's are untrusted.
  const plainNotes = (
    <p className="whitespace-pre-wrap break-words text-sm text-ink2">{person.notes}</p>
  );
  const blocks: Partial<Record<SectionId, ReactNode>> = {
    contact: has("contact") && (
      <RecordSection id="contact">
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {detailsOfSection(person, "contact").map((d) => (
            <ContactLine key={d.id} d={d} action={showOnMap(d)} />
          ))}
        </ul>
        {detailsOfKinds(person, SECTION_KINDS.contact).some((d) => d.place) && (
          <div className="mt-1.5">
            <OwnNote what={say("Map pins")} />
          </div>
        )}
      </RecordSection>
    ),
    social: has("social") && (
      <RecordSection id="social">
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {detailsOfSection(person, "social").map((d) => (
            <ContactLine key={d.id} d={d} />
          ))}
        </ul>
      </RecordSection>
    ),
    work: has("work") && (
      <RecordSection id="work">
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {detailsOfSection(person, "work").map((d) => {
            const role = sayCommas(
              [d.parts?.title ?? d.parts?.field, d.parts?.department].filter(
                (s): s is string => !!s,
              ),
            );
            const span = rangeText(d);
            return (
              <li key={d.id} className="text-sm">
                <p className="break-words font-medium text-ink">{d.value}</p>
                {role !== "" && <p className="break-words text-ink3">{role}</p>}
                {span !== "" && <p className="text-xs text-ink3">{span}</p>}
                <StoredNote field="detail" id={d.id} />
              </li>
            );
          })}
        </ul>
      </RecordSection>
    ),
    dates: has("dates") && (
      <RecordSection id="dates">
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {birthday !== null && (
            <Pair name={say("Birthday")} value={birthday} note={<StoredNote field="birthday" />} />
          )}
          {leapling && person.leap_day !== null && (
            <li
              ref={answerAt}
              tabIndex={-1}
              className="flex items-baseline gap-2 text-sm outline-none"
            >
              <span className="w-24 shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1 break-words text-ink2">
                <span>
                  {say("In years without 29 February, marked on {leapDay}.", {
                    leapDay: LEAP_DAY_WORDS[person.leap_day],
                  })}
                </span>
                <OwnNote />
              </div>
            </li>
          )}
          {leapling && person.leap_day === null && !trashed && (
            <LeapDayQuestion
              person={person}
              run={run}
              onAnswered={() => {
                refocusAnswer.current = true;
              }}
            />
          )}
          {detailsOfKinds(person, SECTION_KINDS.dates).map((d) => (
            <Pair
              key={d.id}
              name={d.label || say("Date")}
              value={formatPartial(d.value)}
              note={<StoredNote field="detail" id={d.id} />}
            />
          ))}
        </ul>
      </RecordSection>
    ),
    // You did not meet yourself: what was typed before stays with the record, unshown.
    met: has("met") && !person.is_me && (
      <RecordSection id="met">
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {person.met_where.trim() !== "" && (
            <Pair
              name={say("Place")}
              value={<span className="whitespace-pre-line">{person.met_where}</span>}
            />
          )}
          {person.met_on && <Pair name={say("When")} value={formatPartial(person.met_on)} />}
        </ul>
        <OwnNote />
      </RecordSection>
    ),
    now: has("now") && (
      <RecordSection id="now" isMe={person.is_me}>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {detailsOfKinds(person, SECTION_KINDS.now).map((d) => (
            <li key={d.id} className="flex flex-wrap items-baseline gap-2 text-sm">
              {/* "Place" with no date, not "Now": an earlier place can be listed too. */}
              <span className="w-24 shrink-0 break-words text-xs text-ink3">
                {d.from_date
                  ? say("Since {fromDate}", { fromDate: formatPartial(d.from_date) })
                  : say("Place")}
              </span>
              <div className="min-w-[min(100%,8rem)] flex-1 break-words text-ink2">
                <span>{d.value}</span>
                <AddressPin d={d} />
              </div>
              {showOnMap(d)}
            </li>
          ))}
        </ul>
        <OwnNote />
      </RecordSection>
    ),
    relations: has("relations") && (
      <RecordSection id="relations" isMe={person.is_me}>
        <ul data-help="people-relations" className="m-0 flex list-none flex-col gap-1.5 p-0">
          {detailsOfKinds(person, SECTION_KINDS.relations).map((d) => (
            <Pair
              key={d.id}
              name={d.label || say("Relation")}
              value={personLink(d.linked && !d.linked.in_trash ? d.linked.id : undefined, d.value)}
              note={<StoredNote field="detail" id={d.id} />}
            />
          ))}
          {/* Written on the other person's record, and only read here. */}
          {person.related_to?.map((r) => (
            <Pair
              key={`${r.id}:${r.label}`}
              name={
                r.label
                  ? say("{relation} of", { relation: r.label[0].toUpperCase() + r.label.slice(1) })
                  : say("Related to")
              }
              value={personLink(r.id, r.is_me ? say("You") : r.name)}
            />
          ))}
        </ul>
      </RecordSection>
    ),
    custom: has("custom") && (
      <RecordSection id="custom">
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {detailsOfKinds(person, SECTION_KINDS.custom).map((d) => (
            <Pair
              key={d.id}
              name={d.label || say("Field")}
              value={d.value}
              note={<StoredNote field="detail" id={d.id} />}
            />
          ))}
        </ul>
      </RecordSection>
    ),
    notes: has("notes") && (
      <RecordSection id="notes">
        {person.note_blocks?.length ? (
          <Suspense fallback={plainNotes}>
            <FormattedNotes notes={person.notes} blocks={person.note_blocks} />
          </Suspense>
        ) : (
          plainNotes
        )}
        <StoredNote field="notes" />
      </RecordSection>
    ),
  };

  return (
    <>
      {recordOrder(person.order).sections.map((id) => (
        <Fragment key={id}>{blocks[id]}</Fragment>
      ))}

      {/* Projects is always drawn: it is where a person gets linked, so it can't wait to be offered. */}
      <RecordSection id="projects" count={person.projects.length || undefined}>
        <PersonProjects
          personId={person.id}
          projects={person.projects}
          run={run}
          onOpenProject={onOpenProject}
          readOnly={trashed}
        />
        {person.projects.length > 0 && <OwnNote />}
      </RecordSection>

      {/* Only when there are some: people are put on a task in the task. */}
      {tasks.length > 0 && (
        <RecordSection id="tasks" count={tasks.length}>
          <PersonTasks tasks={tasks} today={today} run={run} onOpenProject={onOpenProject} />
        </RecordSection>
      )}

      {!trashed && offers.length > 0 && (
        <div>
          <Popover
            ariaLabel={say("Add details")}
            trigger={({ open, toggle }) => (
              <Button
                variant="secondary"
                size="xs"
                aria-haspopup="true"
                aria-expanded={open}
                onClick={toggle}
              >
                {say("Add details")}
              </Button>
            )}
            panelClassName="min-w-[12rem] p-2"
          >
            {({ close }) => (
              <div className="flex flex-col gap-1">
                {offers.map((id) => (
                  <Button
                    key={id}
                    variant="tertiary"
                    size="xs"
                    className="justify-start"
                    onClick={() => {
                      close();
                      onEdit(person, id);
                    }}
                  >
                    {id === "name" ? say("Other names") : sectionTitle(id, person.is_me)}
                  </Button>
                ))}
              </div>
            )}
          </Popover>
        </div>
      )}
    </>
  );
}

/** A person who arrived with a 29 February birthday and no answer (a file, a merge of two
 *  unanswered people, a sync) is asked here, with two buttons (E22). One click saves it through
 *  `updatePerson` on the record as it was read (`base_updated_at`); if the record moved since, it
 *  says so and the re-read brings the latest, rather than saving over it. Until answered, PM marks
 *  the day on 28 February and says nothing else. */
function LeapDayQuestion({
  person,
  run,
  onAnswered,
}: {
  person: Person;
  run: Props["run"];
  onAnswered: () => void;
}) {
  const [moved, setMoved] = useState(false);
  async function choose(leap: LeapDay) {
    setMoved(false);
    await run(async () => {
      try {
        await updatePerson(
          person.id,
          modelToDraft({ ...modelFromPerson(person), leap }),
          person.updated_at,
        );
        onAnswered();
      } catch (err) {
        // The record moved under the question: say so in place of the tab's general line. The
        // re-read that follows every write shows their latest, and the question again if it stands.
        if (!isChangedElsewhere(err)) throw err;
        setMoved(true);
      }
    });
  }
  return (
    <li className="flex flex-col gap-1.5 text-sm">
      <p className="text-ink2">
        {say("Born on 29 February. Which day should PM mark in other years?")}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="xs" onClick={() => void choose("feb28")}>
          {say("28 February")}
        </Button>
        <Button variant="secondary" size="xs" onClick={() => void choose("mar1")}>
          {say("1 March")}
        </Button>
      </div>
      {moved && (
        <p role="status" className="text-xs text-ink3">
          {person.is_me
            ? say(
                "Your record was changed somewhere else, so the latest details are showing. Choose again.",
              )
            : say(
                "They were changed somewhere else, so their latest details are showing. Choose again.",
              )}
        </p>
      )}
    </li>
  );
}

/** A name and a value on one line, and where it is stored under the value. */
function Pair({ name, value, note }: { name: string; value: ReactNode; note?: ReactNode }) {
  return (
    <li className="flex flex-wrap items-baseline gap-2 text-sm">
      <span className="w-24 shrink-0 break-words text-xs text-ink3">{name}</span>
      <div className="min-w-[min(100%,8rem)] flex-1 break-words text-ink2">
        <span>{value}</span>
        {note}
      </div>
    </li>
  );
}

/** A "+" number laid out the way its country writes it, once the phone library has loaded; the
 *  text itself until then, and null for nothing. */
function useLaidOutNumber(number: string | null): string | null {
  const [laid, setLaid] = useState<{ of: string; words: string } | null>(null);
  useEffect(() => {
    if (!number?.startsWith("+")) return;
    let live = true;
    loadPhoneLib().then(
      (lib) => live && setLaid({ of: number, words: typePhone(lib, number, null, true).value }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [number]);
  return laid && laid.of === number ? laid.words : number;
}

/** One email, phone, address or web value. An address shows as written, line breaks and all. */
function ContactLine({ d, action }: { d: PersonDetail; action?: ReactNode }) {
  const social = d.kind === "web" && isSocial(d.label, d.value);
  const network = social ? networkOf(d.label, d.value) : null;
  // A social row shows its username (a WhatsApp number laid out) and opens the profile.
  const name = shownName(network, d.value);
  const shown = useLaidOutNumber(network === "whatsapp" && name !== d.value ? name : null) ?? name;
  const address = social ? socialAddress(network, d.value) : d.value;
  const href =
    d.kind === "email"
      ? mailTarget(d.value)
      : d.kind === "web" && address !== null
        ? linkTarget(address)
        : null;
  const generic = ["", "website"].includes(d.label.trim().toLowerCase());
  return (
    <li className="flex flex-wrap items-baseline gap-2 text-sm">
      <span className="w-24 shrink-0 break-words text-xs text-ink3">
        {(social && generic && siteName(d.value)) || labelWords(d.label) || KIND_WORD[d.kind]}
      </span>
      <div className="min-w-[min(100%,8rem)] flex-1 break-words text-ink2">
        {href ? (
          <button
            type="button"
            className="break-all text-left text-accent-text underline underline-offset-2"
            onClick={() => openLink(href)}
          >
            {shown}
          </button>
        ) : (
          <span className="whitespace-pre-line">{shown}</span>
        )}
        <StoredNote field="detail" id={d.id} />
        {d.kind === "address" && <AddressPin d={d} />}
      </div>
      {action}
      <Button
        variant="tertiary"
        size="xs"
        aria-label={say("Copy {shown}", { shown: oneLine(shown) })}
        onClick={() =>
          copyViaHost(
            shown,
            name === d.value
              ? copiedWords(d.kind === "web" && href === null ? "custom" : d.kind)
              : name.startsWith("+")
                ? say("Phone number copied")
                : say("Username copied"),
          )
        }
      >
        {say("Copy")}
      </Button>
    </li>
  );
}
