// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The help registry is prose, so nothing compiled ever disagreed with it — which is how two entries
// went on teaching the retired "Part of" status for ~250 commits after #278 deleted it. The app's
// own help documented a state `ProjectStatus` cannot produce, and no type, lint or test could see it.
//
// These bind the two entries that ENUMERATE statuses to `STATUS_LABEL`, the single source for the
// strings a user actually sees. Both directions are checked on purpose: a missing label means a new
// status shipped undocumented, and an extra one means a retired status is still being taught. The
// extra-label direction is the one that was failing, and it is asserted WITHOUT naming "Part of" —
// the test derives the truth from the map rather than from a list of ghosts someone has to maintain.

import { describe, expect, it } from "vitest";

import { TUNING_TITLE } from "../components/localai/locate";
import { LOCALAI_SECTIONS } from "../components/localai/sections";
import { STATUS_LABEL } from "../components/ui/StatusBadge";
import { inCancelZone } from "./calendarDrag";
import { FORMAT_BUTTONS } from "./calendarEdit/formatKeys";
import { CHANGELOG } from "./changelog";
import { DOC_COLUMN_HELP_IDS, DOC_COLUMN_KEYS } from "./documentColumns";
import { HELP } from "./help";

const LABELS = Object.values(STATUS_LABEL);

describe("help copy agrees with the statuses the app can render", () => {
  it("focus-status-badge defines every status, and only statuses that exist", () => {
    // The body is a run of "<Label> = <explanation>." clauses, so the labels parse straight out.
    const body = HELP["focus-status-badge"].body;
    const defined = [...body.matchAll(/([A-Z][A-Za-z ]*?) = /g)].map((m) => m[1]);
    expect([...defined].sort()).toEqual([...LABELS].sort());
  });

  it("nav-focus lists every status, and only statuses that exist", () => {
    // "…whether to look at it now: Due soon, Quick win, … or On track. Click a project…"
    const body = HELP["nav-focus"].body;
    const enumeration = body.match(/look at it now:\s*(.+?)\./)?.[1];
    expect(enumeration, "nav-focus no longer lists the statuses").toBeDefined();
    const listed = enumeration!
      .split(/,| or /)
      .map((s) => s.trim())
      .filter(Boolean);
    expect([...listed].sort()).toEqual([...LABELS].sort());
  });
});

describe("help registry hygiene", () => {
  it("gives every entry a title and a body", () => {
    for (const [id, entry] of Object.entries(HELP)) {
      expect(entry.title.trim(), `${id} has no title`).not.toBe("");
      expect(entry.body.trim(), `${id} has no body`).not.toBe("");
    }
  });

  it("has an entry for the On battery section", () => {
    // HelpOverlay renders nothing at all for an id it can't find, so a section whose `data-help`
    // points nowhere is silently unexplained — and nothing but this would notice.
    const entry = HELP["settings-localai-power"];
    expect(entry, "no help entry for settings-localai-power").toBeDefined();
    expect(entry?.title).toBe("On battery");
    expect(entry?.body).toMatch(/reduces power use by not running inference on your GPU/);
  });

  it("explains the chat Thinking button and the fold it fills", () => {
    // Same silent-miss as above: ThinkingToggle and ThinkingBlock point their `data-help` here.
    for (const [id, title] of [
      ["chat-thinking-toggle", "Thinking"],
      ["chat-thinking", "The model's thinking"],
    ] as const) {
      const entry = HELP[id];
      expect(entry, `no help entry for ${id}`).toBeDefined();
      expect(entry?.title).toBe(title);
      expect(entry?.body.trim()).not.toBe("");
    }
    // The never-stored promise is the one a reader most needs to be able to find.
    expect(HELP["chat-thinking-toggle"].body).toContain("The thinking isn't saved");
  });

  it("explains web search where it is met, and says what goes to Brave in both places", () => {
    // WebToggle, ChatView and WebSearchSettings point here.
    expect(HELP["chat-web-note"]).toBeDefined();
    for (const id of ["chat-web-toggle", "settings-web-search"]) {
      expect(HELP[id]?.body, id).toMatch(
        /What you type in that message (then )?goes to Brave with your key, and nothing else does/,
      );
      expect(HELP[id].body, id).toContain("runs on a model on this computer");
    }
  });

  it("promises background work skips thinking only where PM can switch it off", () => {
    // LM Studio and llama-server are sent no switch, so background work there thinks if the server
    // is set up to. An unscoped "background work never thinks" told those users something PM can't
    // make true — so the sentence about it has to name them.
    const sentence = HELP["chat-thinking-toggle"].body
      .split(/(?<=\.) /)
      .find((s) => s.includes("background work"));
    expect(sentence, "the toggle's help no longer says what background work does").toBeDefined();
    expect(sentence).toContain("LM Studio and llama-server");
  });
});

describe("the Local AI tab's help", () => {
  it("has an entry for every section, titled with the section's own name", () => {
    // Each section's wrapper points its `data-help` at its row's id; an entry titled with an old name
    // would explain a heading the reader can't find.
    for (const { id, label, help } of LOCALAI_SECTIONS) {
      expect(HELP[help], `${id} → ${help}`).toBeDefined();
      expect(HELP[help].title).toBe(label);
    }
  });

  it("says nothing the redesign made untrue", () => {
    const bodies = LOCALAI_SECTIONS.map((s) => HELP[s.help].body).join(" ");
    // The speeds are estimates or rough guides now, never "conservative".
    expect(bodies).not.toContain("The numbers are conservative estimates.");
    // Sections are named, never pointed at by direction.
    expect(bodies).not.toMatch(/\b(above|below)\b/);
    // The fold it names is the one Model server shows.
    expect(HELP["settings-localai-endpoint"].body).toContain(`“${TUNING_TITLE}”`);
  });

  it("no Local AI help calls a speed a ceiling", () => {
    // A card's figure is an estimate scaled by PM's own tests, worded "about" wherever it is shown,
    // and it can be under or over the real speed — so a "ceiling" anywhere would tell the reader the
    // opposite of the line beside the number.
    for (const { help } of LOCALAI_SECTIONS) {
      expect(HELP[help].body, help).not.toMatch(/\bceilings?\b/);
      expect(HELP[help].body, help).not.toMatch(/up to \d/);
    }
  });

  it("never names the chat floor's figure", () => {
    // Help is static and the backend owns the floor (better_fit.rs `chat_floor_tps`), so a number
    // here could go on teaching one the pick no longer uses.
    for (const { help } of LOCALAI_SECTIONS) expect(HELP[help].body, help).not.toMatch(/tok\/s/);
  });

  it("says the limit on unloading is PM's, not the servers'", () => {
    // LM Studio can eject a model (in the app, `lms unload`, or its REST API since 0.4.0). What is
    // true is that PM only drives Ollama's unload.
    const body = HELP["settings-localai-lifecycle"].body;
    expect(body).not.toMatch(/Only Ollama can unload/);
    expect(body).toMatch(/PM can only ask Ollama to unload a model/);
  });
});

/** The calendar's help entries (#884, C20b): the tab's, its editing switch's, and every part's. */
const CALENDAR_HELP = Object.keys(HELP).filter(
  (id) =>
    id.startsWith("calendar-") ||
    id === "nav-calendar" ||
    id.startsWith("settings-calendar-editing"),
);

// The calendar's drag (#884, PR C): help and What's New say what it does, not more.
describe("calendar help agrees with the drag and its Undo", () => {
  const said = [
    ...CALENDAR_HELP.map((id) => HELP[id].body),
    ...CHANGELOG.flatMap((e) => e.highlights),
  ];

  it("puts an event back only where letting go does", () => {
    // Beside or above the calendar puts it back; below scrolls and drops, so "outside" says more.
    const box = { left: 0, top: 0, right: 100, bottom: 100 };
    expect([
      inCancelZone(box, -1, 50),
      inCancelZone(box, 100, 50),
      inCancelZone(box, 50, -1),
    ]).toEqual([true, true, true]);
    expect(inCancelZone(box, 50, 150)).toBe(false);
    for (const text of said) expect(text).not.toMatch(/let(ting)? go outside the calendar/);
    expect(HELP["calendar-view"].body).toMatch(/letting go beside or above the calendar/);
  });

  it("offers Undo after a save only where the backend does", () => {
    // One event or one occurrence, and never after a change to the guests, what they may do (the
    // backend's Undo leaves the permissions out) or the repeat.
    const saves = said.filter((t) => /After a save|works after saving/.test(t));
    expect(saves.length).toBeGreaterThan(0);
    for (const text of saves) {
      expect(text).toMatch(/one event,? or (of )?one occurrence/);
      expect(text).toMatch(/guests, what they may do, or how (it|the event) repeats/);
    }
  });
});

// The description's toolbar (#884, C19d): its help names every button and shortcut the toolbar has,
// in the toolbar's order, so the two can't drift apart.
describe("the description's formatting help agrees with its toolbar", () => {
  /** Whether `body` says each of `words`, in that order. */
  const inOrder = (body: string, words: readonly string[]) => {
    let at = 0;
    for (const w of words) {
      const next = body.indexOf(w, at);
      if (next < 0) return false;
      at = next + w.length;
    }
    return true;
  };
  const body = HELP["calendar-description-format"].body;

  it("names each button and its shortcut, in order", () => {
    // "Bulleted list" is said "bulleted and numbered lists".
    const named = FORMAT_BUTTONS.map((b) => b.label.toLowerCase().replace(/ list$/, ""));
    expect(inOrder(body, named), named.join(", ")).toBe(true);
    const keys = FORMAT_BUTTONS.map((b) => b.hint);
    expect(inOrder(body, keys), keys.join(", ")).toBe(true);
    expect(body).toContain("⌘ instead of Ctrl on a Mac");
  });

  it("doesn't claim the toolbar is Google Calendar's own (probe E11-0 hasn't said)", () => {
    expect(body).not.toMatch(/same (buttons )?as Google/i);
  });
});

// The calendar's help (#884, C20b §11): each part of the calendar explains itself on its own element,
// in a panel that can't scroll (HelpOverlay's is fixed with no height limit), and says nothing the
// editing stack made untrue.
describe("the calendar's help", () => {
  /** Every component's source, tests left out: where the help ids are put on elements. Plus lib/nav,
   *  where each sidebar tab names its literal id for SidebarNav to put on the tab. */
  const SHIPPED = Object.entries(
    import.meta.glob<string>(["../components/**/*.tsx", "./nav.ts"], {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  )
    .filter(([path]) => !/\.test\.tsx$/.test(path))
    .map(([, text]) => text)
    .join("\n");
  /** The parts of the calendar, each with an element of its own. */
  const PARTS = [
    "calendar-view",
    "calendar-header",
    "calendar-event",
    "calendar-editor",
    "calendar-new-event",
    "calendar-new-task",
    "calendar-choices",
    "calendar-delete",
    "calendar-description-format",
  ];

  it("has an entry for every part of the calendar, each put on an element", () => {
    for (const id of PARTS) expect(HELP[id], id).toBeDefined();
    // Both ways: no calendar entry is left with nothing to explain.
    for (const id of CALENDAR_HELP) expect(SHIPPED, id).toContain(`"${id}"`);
  });

  it("names only ids that exist", () => {
    // `data-help="x"`, `helpId="x"`, and `data-help={… ? "x" : …}`: every one in the calendar's
    // components, and every calendar id anywhere.
    const ids = (text: string) =>
      [...text.matchAll(/\b(?:data-help|helpId)=(?:"([^"]+)"|\{[^}]*?"([^"]+)")/g)].map(
        (m) => m[1] ?? m[2],
      );
    const calendar = Object.entries(
      import.meta.glob<string>("../components/calendar/**/*.tsx", {
        query: "?raw",
        import: "default",
        eager: true,
      }),
    )
      .filter(([path]) => !/\.test\.tsx$/.test(path))
      .flatMap(([, text]) => ids(text));
    expect(calendar.length).toBeGreaterThanOrEqual(PARTS.length);
    const named = [...calendar, ...ids(SHIPPED).filter((id) => id.startsWith("calendar-"))];
    for (const id of named) expect(HELP[id], id).toBeDefined();
  });

  it("fits on the screen", () => {
    for (const id of CALENDAR_HELP) {
      expect(HELP[id].body.length, id).toBeLessThanOrEqual(1000);
    }
  });

  it("says nothing the stack made untrue", () => {
    for (const id of CALENDAR_HELP) {
      const body = HELP[id].body;
      for (const stale of [
        "one-off",
        "without guests",
        "for now",
        "or label",
        "Settings → Google Calendar",
        "read-only",
        // Buttons the one top bar replaced.
        "Hide events",
        "Hide done",
        "+ Window",
        "+ Task",
      ]) {
        expect(body, `${id}: ${stale}`).not.toContain(stale);
      }
      // Parts are named, never pointed at by direction. Where letting go of a drag puts it back is a
      // place on the screen, pinned by the drag's own test above.
      expect(body.replace("beside or above the calendar", ""), id).not.toMatch(/\b(above|below)\b/);
    }
  });

  it("promises nothing that isn't built", () => {
    for (const id of CALENDAR_HELP) {
      const body = HELP[id].body;
      // The help never says it is complete.
      expect(body, id).not.toMatch(/\bfinal\b|\bcomplete\b/i);
    }
  });

  it("says where each thing is done", () => {
    // The grid: drags and clicks. The details: the ask. The editor: its buttons. A new event: both
    // ways of making one. The which-occurrences question: a delete's too.
    expect(HELP["calendar-view"].body).toMatch(/drag an event to move it/);
    expect(HELP["calendar-view"].body).toMatch(/Drag a milestone to change its date/);
    expect(HELP["calendar-event"].body).toMatch(/ask the owner for edit access/);
    expect(HELP["calendar-event"].body).toMatch(/when PM knows who owns it/);
    // Only what the copy's calendar list offers (C18 critique C2-L7).
    expect(HELP["calendar-event"].body).toMatch(/on any calendar you can create events on/);
    // Remove, where the button is and where its question is, each saying who hears of it.
    for (const id of ["calendar-event", "calendar-delete"]) {
      expect(HELP[id].body, id).toMatch(/off your calendar \(a repeating one, all of it\)/);
      expect(HELP[id].body, id).toMatch(/organiser (you|is told you) declined/);
    }
    // Its buttons have their own help (`calendar-description-format`, on the toolbar).
    expect(HELP["calendar-editor"].body).toMatch(/format the description with its buttons \(hover/);
    expect(HELP["calendar-editor"].body).toMatch(/Duplicate makes a copy to change/);
    expect(HELP["calendar-editor"].body).toMatch(/organiser's unless they let guests change it/);
    expect(HELP["calendar-new-event"].body).toMatch(/full editor.*quick box/);
    // A task made in the quick box: where it lives, and where its project and deadline are set.
    expect(HELP["calendar-new-task"].body).toMatch(/never goes to a calendar account/);
    expect(HELP["calendar-new-task"].body).toMatch(/More options opens the task editor/);
    // The top bar: the same five things in every view, with what differs inside Options and behind
    // the add button's arrow. Each entry names the control as it is labelled.
    expect(HELP["calendar-header"].body).toMatch(/the same in every view.*Options.*\+ New event/);
    expect(HELP["calendar-header"].body).toMatch(/\+ New task in Agenda/);
    expect(HELP["calendar-zones"].body).toMatch(/New time zone…/);
    expect(HELP["calendar-runway"].body).toMatch(/Options can hide the events.*New window/);
    expect(HELP["calendar-filters"].body).toMatch(/untick Show done.*Show events.*All-day/);
    expect(HELP["calendar-choices"].body).toMatch(/a delete offers the same choices/);
    expect(HELP["focus-agenda"].body).toContain("Settings → Connectors");
  });
});

// Help mode only shows what a `data-help` / `helpId` names AND HELP defines: a typo'd id, or an
// element that names an entry nobody wrote, shows nothing at all and no type or lint sees it. The
// calendar block above checks this for its own components; this is the same check over every
// component, so the sidebar, the Documents table and anything added later are held to it too.
describe("every help id a component names has an entry", () => {
  const SOURCES = Object.entries(
    import.meta.glob<string>("../components/**/*.tsx", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  ).filter(([path]) => !/\.test\.tsx$/.test(path));

  /** Every string literal given to `data-help=` / `helpId=`, directly or inside a `{…}`. An
   *  expression with no literal in it (`helpId={entry.helpId}`) is dynamic: its ids are named where
   *  they are defined, so there is nothing here to check. A call (`data-help={sectionHelp("sec-…")}`)
   *  is dynamic too, its string is an argument and not an id, and comment lines are skipped so a
   *  doc example (`helpId="settings-map-tab"`) or a `<id>` placeholder is not read as a use. */
  const literals = (text: string) =>
    [
      ...text
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
        .join("\n")
        .matchAll(/\b(?:data-help|helpId)=(?:"([^"]+)"|\{([^}()]*)\})/g),
    ].flatMap((m) =>
      m[1] != null ? [m[1]] : [...(m[2] ?? "").matchAll(/"([^"]+)"/g)].map((s) => s[1]),
    );

  it("names only ids that exist, in any component", () => {
    const named = SOURCES.flatMap(([path, text]) => literals(text).map((id) => ({ id, path })));
    // A glob that matched nothing would pass vacuously.
    expect(named.length).toBeGreaterThan(50);
    // Collected rather than asserted one at a time, so a failure lists every dangling id at once.
    const missing = named
      .filter(({ id }) => HELP[id] === undefined)
      .map((n) => `${n.id} (${n.path})`);
    expect(missing).toEqual([]);
  });

  it("tolerates a dynamic id, and still reads a conditional's literals", () => {
    expect(literals("<NavItem helpId={entry.helpId} />")).toEqual([]);
    expect(literals(`<div data-help={a ? "x-one" : "x-two"} data-help="x-three" />`)).toEqual([
      "x-one",
      "x-two",
      "x-three",
    ]);
  });
});

// The sidebar's small chrome and the Documents tab's controls and columns. The card can't scroll, so
// each body stays short, and parts are named rather than pointed at by direction.
describe("the sidebar and Documents help", () => {
  const NEW_IDS = [
    "sidebar-new-chat",
    "sidebar-new-project-chat",
    "sidebar-chat-move",
    "sidebar-chat-delete",
    "sidebar-whats-new",
    "sidebar-settings",
    "sidebar-resize",
    "panel-reopen",
    "documents-add",
    "documents-whatsapp",
    "documents-notion",
    "documents-reset",
    "documents-columns",
    "documents-col-title",
    "documents-source-badge",
    "documents-row-delete",
    "documents-row-edit",
    "documents-archived",
    "documents-dead-banner",
    "documents-activity",
    // Ids other views already named but HELP never defined; filled in alongside.
    "chat-answer-rating",
    "chat-provenance",
    "chat-prompt-inspect",
    "review-apply-folder",
    "review-folder-panel",
    ...Object.values(DOC_COLUMN_HELP_IDS),
    "people-time",
  ];

  it("has an entry for every one, short enough to read without scrolling", () => {
    for (const id of NEW_IDS) {
      expect(HELP[id], id).toBeDefined();
      expect(HELP[id].title.length, id).toBeGreaterThan(0);
      expect(HELP[id].body.length, id).toBeGreaterThan(0);
      expect(HELP[id].body.length, id).toBeLessThanOrEqual(600);
      expect(HELP[id].body, id).not.toMatch(/\b(above|below)\b/);
    }
  });

  // App returns the first-run screen before Help is mounted, so an entry there could never show.
  it("has none for the first-run screen", () => {
    expect(Object.keys(HELP).filter((id) => id.startsWith("onboarding-"))).toEqual([]);
  });

  it("gives every Documents column its own entry", () => {
    const ids = Object.values(DOC_COLUMN_HELP_IDS);
    expect(ids).toHaveLength(DOC_COLUMN_KEYS.length);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

// The travel check's flights: the strip's line and the Developer probe each fit on the card, say
// which buttons are left out and when, and use no word the calendar's own help doesn't.
describe("the travel check help", () => {
  it("keeps each entry short and free of direction words", () => {
    for (const id of ["zone-travel", "dev-flights", "settings-timezone"]) {
      expect(HELP[id], id).toBeDefined();
      expect(HELP[id].body.length, id).toBeLessThanOrEqual(600);
      expect(HELP[id].body, id).not.toMatch(/\b(above|below)\b/);
    }
  });

  it("says where Show time too is left out, both kinds of leg, and the 12-hour edge", () => {
    const body = HELP["zone-travel"].body;
    expect(body).toContain("adds a column in Day and Week, unless one shows that clock");
    expect(body).toContain("Not on this flight (or trip)");
    expect(body).toContain("12 hours or less apart");
    expect(body).not.toMatch(/now-line/);
  });

  it("says a location read can start the line too, only with the switch on", () => {
    expect(HELP["zone-travel"].body).toContain(
      "a flight in your calendar landed there, or, with the location switch on, this computer's location says so",
    );
    // And what the mismatch does.
    expect(HELP["zone-travel"].body).toContain("so its times are off");
    expect(HELP["settings-timezone"].body).toContain(
      "The location switch, off until you turn it on",
    );
  });
});

// Google Contacts (Contacts PR B, spec 10): the three new entries, and the People entries the new
// ticks and rows made longer. Each fits on the card, and none says it is the whole story.
describe("the Google Contacts help", () => {
  const NEW = [
    "settings-contacts",
    "settings-contacts-writing",
    "settings-apple-writing",
    "people-changes",
  ];
  const TOUCHED = [
    ...NEW,
    "people-import",
    "people-trash",
    "people-editor",
    "people-record",
    "people-labels",
    "people-list",
    "people-export",
    "people-social",
  ];

  it("has an entry, with a title, for each new id", () => {
    for (const id of NEW) {
      expect(HELP[id], id).toBeDefined();
      expect(HELP[id].title.trim(), id).not.toBe("");
    }
  });

  it("keeps every touched People entry within 1,000 characters and free of direction words", () => {
    for (const id of TOUCHED) {
      expect(HELP[id].body.length, id).toBeLessThanOrEqual(1000);
      expect(HELP[id].body, id).not.toMatch(/\b(above|below)\b/);
      expect(HELP[id].body, id).not.toMatch(/\bfinal\b|\bcomplete\b/i);
    }
  });

  it("says how a label goes under another, and what that means for who is in it", () => {
    const body = HELP["people-labels"].body;
    expect(body).toContain("A label can sit under another");
    expect(body).toContain("Clicking a label shows everyone in it and in those under it");
    expect(body).toContain("unless you turn that off");
    expect(body).toContain("by its whole path, like Friends/Hiking");
  });

  it("says what turning sending on lets PM do, and what never leaves PM", () => {
    const body = HELP["settings-contacts-writing"].body;
    expect(body).toMatch(/see, edit, download and permanently delete your contacts/);
    expect(body).toMatch(
      /never relation to you, where you met, where they are now, how often to be in touch, map pins, your timeline or projects/,
    );
    expect(body).toMatch(/only when you tick the box/);
  });

  it("says nothing is decided for the user in Changes to check", () => {
    expect(HELP["people-changes"].body).toMatch(/Nothing is decided for you/);
    for (const answer of ["Keep PM's", "Use Google's", "Keep both", "Keep in PM only"]) {
      expect(HELP["people-changes"].body).toContain(answer);
    }
  });

  it("says the delete tick starts off, so Google keeps its copy", () => {
    expect(HELP["people-trash"].body).toMatch(
      /starts unticked, so Google or iCloud keeps its copy/,
    );
  });
});
