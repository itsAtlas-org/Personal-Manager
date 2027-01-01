// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where a person is stored, on their record and in the editor: each note beside its own line, PM's own
// headings once, the closing line last, and nothing at all with no account linked. Invented people only.

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Person, PersonDetail, PersonRow, StoredAt, StoredWhere } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  getPerson: vi.fn(),
  contactsStoredWhere: vi.fn(),
}));
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = { ...ipc };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      // A subscription (`onX`) answers with the way to stop it, anything else with an empty list.
      if (!(prop in target))
        target[prop] = /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      return target[prop];
    },
  });
});

import { ThemeProvider } from "../../theme";
import { PersonEditor } from "./PersonEditor";
import { PersonRecord } from "./PersonRecord";
import { PersonTimeline } from "./PersonTimeline";
import { NO_CONTACTS, type ContactsState } from "./useContactsState";

const ME = "me@example.org";
const row: PersonRow = {
  id: 1,
  uid: "1".padStart(32, "0"),
  display_name: "Ada Example",
  primary: null,
  company: null,
  labels: [],
  starred: true,
  last_met: null,
  link_states: {},
  trashed_at: null,
  birthday: null,
  leap_day: null,
};

const detail = (id: number, kind: PersonDetail["kind"], value: string): PersonDetail => ({
  id,
  kind,
  label: "",
  value,
  parts: null,
  from_date: null,
  to_date: null,
  is_current: false,
  position: 0,
});

const link = (id: number, provider: "google" | "icloud") => ({
  id,
  provider,
  account: ME,
  state: "linked",
  synced_at: null,
  created_at: "2026-11-12T09:00:00Z",
  dirty: false,
  open_conflicts: 0,
});

const ada: Person = {
  id: 1,
  uid: row.uid,
  display_name: "Ada Example",
  given_name: "Ada",
  middle_name: "",
  family_name: "Example",
  name_prefix: "",
  name_suffix: "",
  birthday: "1990-04-15",
  leap_day: null,
  met_where: "A climbing wall in Leeds",
  met_on: null,
  notes: "Likes tea.",
  starred: true,
  trashed_at: null,
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-20T10:00:00Z",
  details: [
    detail(1, "email", "ada@example.org"),
    detail(2, "school", "Example College"),
    detail(3, "location", "Leeds"),
  ],
  labels: [],
  last_met: null,
  timeline: {
    entries: [
      {
        id: 1,
        kind: "met",
        on_date: "2026-11-12",
        at: null,
        note: "Lunch",
        event_uid: null,
        event_start: null,
        event_title: null,
        others: [],
        created_at: "2026-11-12T10:00:00Z",
      },
    ],
    next: null,
  },
  sources: [link(11, "google"), link(12, "icloud")],
  projects: ["Atlas"],
};

const at = (state: StoredAt["state"]): StoredAt => ({ state, other: false, lacks: [] });
const place = (provider: string) => ({ provider, account: ME, current: true, labels: true });
const both: StoredWhere = {
  accounts: [
    { provider: "google", account: ME, sends: true, no_box: ["location", "met"] },
    { provider: "icloud", account: ME, sends: true, no_box: ["school", "location", "met"] },
  ],
  places: [place("google"), place("icloud")],
  elsewhere: false,
  things: [
    { field: "birthday", id: null, at: [at("waiting"), at("same")] },
    { field: "star", id: null, at: [at("same"), at("not_there")] },
    { field: "detail", id: 2, at: [at("same"), at("not_there")] },
  ],
};

/** The accounts as the tab knows them. What it says of sending is no part of these notes. */
const contacts: ContactsState = {
  ...NO_CONTACTS,
  loaded: true,
  accounts: (["google", "icloud"] as const).map((provider) => ({
    provider,
    email: ME,
    mode: "live",
    signed_in: true,
  })) as unknown as ContactsState["accounts"],
};

async function showRecord(known: ContactsState = contacts) {
  render(
    <ThemeProvider>
      <PersonRecord
        row={row}
        version={0}
        labels={[]}
        run={async () => true}
        onEdit={() => {}}
        onStar={() => {}}
        onToggleLabel={() => {}}
        onNewLabel={() => {}}
        contacts={known}
        timeline={(person, today) => (
          <PersonTimeline
            person={person}
            trashed={false}
            today={today}
            rev={0}
            onLog={() => {}}
            onEdit={() => {}}
            onDelete={() => {}}
            onKeepInTouch={() => {}}
          />
        )}
      />
    </ThemeProvider>,
  );
  await screen.findByText("ada@example.org");
}

const line = (text: string) => screen.getByText(text).closest("li") as HTMLElement;
const section = (name: string) => screen.getByRole("region", { name });

beforeAll(() => {
  window.matchMedia ??= vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
beforeEach(() => {
  ipc.getPerson.mockResolvedValue(ada);
  ipc.contactsStoredWhere.mockResolvedValue(both);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the record", () => {
  it("notes each thing that isn't everywhere, beside it, and says the rest once", async () => {
    await showRecord();
    expect(
      await screen.findByText("Everything else here is in PM, Google and iCloud."),
    ).toBeTruthy();
    expect(ipc.contactsStoredWhere).toHaveBeenCalledWith(1);
    expect(line("Example College").textContent).toContain("In PM and Google, not iCloud");
    expect(line("Birthday").textContent).toContain("In PM and iCloud. Waiting to go to Google");
    expect(line("ada@example.org").textContent).not.toMatch(/PM/);
    expect(section("Notes").textContent).not.toMatch(/PM/);
    const header = screen.getByRole("list", {
      name: "Where their name, star and labels are stored",
    });
    expect(header.textContent).toBe("Star: in PM and Google, not iCloud");
  });

  it("says once under each heading that is PM's own", async () => {
    await showRecord();
    await screen.findByText(/^Everything else/);
    for (const name of ["Where you met", "Where they are now", "Projects", "Timeline"]) {
      expect(within(section(name)).getAllByText("Only in PM")).toHaveLength(1);
    }
    expect(screen.getAllByText("Only in PM")).toHaveLength(4);
  });

  it("is quiet: small, in the ink tokens, never faint", async () => {
    await showRecord();
    const note = await screen.findByText("In PM and Google, not iCloud");
    expect(note.className).toContain("text-xs");
    expect(note.className).toContain("text-ink3");
    expect(note.className).not.toContain("text-faint");
  });

  it("asks and says nothing with no account linked", async () => {
    await showRecord({ ...contacts, accounts: [] });
    expect(ipc.contactsStoredWhere).not.toHaveBeenCalled();
    expect(screen.queryByText(/in PM/i)).toBeNull();
  });

  it("says nothing when it can't be read", async () => {
    ipc.contactsStoredWhere.mockRejectedValue("The vault is locked.");
    await showRecord();
    await vi.waitFor(() => expect(ipc.contactsStoredWhere).toHaveBeenCalled());
    expect(screen.queryByText(/in PM/i)).toBeNull();
    expect(screen.queryByText(/locked/)).toBeNull();
  });
});

describe("the editor", () => {
  const edit = (person: Person | null) =>
    render(
      <ThemeProvider>
        <PersonEditor person={person} onClose={() => {}} onSaved={() => {}} />
      </ThemeProvider>,
    );

  it("says before saving what an account has no place for", async () => {
    edit(ada);
    expect(
      await screen.findByText("iCloud has no place for schools; this stays in PM and Google."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Google and iCloud have no place for where and when you met; this stays in PM.",
      ),
    ).toBeTruthy();
  });

  it("says it as soon as such a row is added, and not of an account they aren't in", async () => {
    edit({ ...ada, details: [], met_where: "", sources: [link(12, "icloud")] });
    await vi.waitFor(() => expect(ipc.contactsStoredWhere).toHaveBeenCalledWith(null));
    expect(screen.queryByText(/no place for/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add school" }));
    expect(screen.getByText("iCloud has no place for schools; this stays in PM.")).toBeTruthy();
    cleanup();
    edit({ ...ada, sources: [] });
    await vi.waitFor(() => expect(ipc.contactsStoredWhere).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/no place for/)).toBeNull();
  });
});
