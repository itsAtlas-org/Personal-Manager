// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Google Contacts on the People screens (Contacts PR B, spec 7.2 to 7.5 and 9.1): the record's
// Sources rows with their switches and answers, "Changes to check" on a record and on the tab, the
// signed-out notice, the Trash question with its tick (P2) and the label-delete note for an account
// that is not sending. Every Google call is a stub. Dates and clocks are built from the instant given
// so each test passes at any hour and zone. Invented people only.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ContactChange,
  ContactsAccount,
  ContactsSyncStatus,
  Person,
  PersonLabel,
  PersonRow,
  PersonSource,
} from "../../lib/types";

const store = vi.hoisted(() => ({
  rows: [] as unknown[],
  accounts: [] as unknown[],
  statuses: [] as unknown[],
  changes: [] as unknown[],
  person: null as unknown,
}));
const ipc = vi.hoisted(() => ({
  listPeople: vi.fn(),
  listLabels: vi.fn(),
  trashPeople: vi.fn(),
  restorePeople: vi.fn(),
  deleteLabel: vi.fn(),
  getPerson: vi.fn(),
  contactsGoogleStatus: vi.fn(),
  contactsSyncStatus: vi.fn(),
  listContactsChangesToCheck: vi.fn(),
  switchPersonInGoogle: vi.fn(),
  retryGoogleCreate: vi.fn(),
  answerContactsConflict: vi.fn(),
  answerContactsDeleted: vi.fn(),
  answerContactsLabelDeleted: vi.fn(),
  answerContactsLabelCollision: vi.fn(),
  googleAccountsOfLabel: vi.fn(),
}));
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    onPeopleChanged: vi.fn(async () => () => {}),
    getPref: vi.fn(async () => null),
    setPref: vi.fn(async () => {}),
  };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      if (!(prop in target)) {
        target[prop] = /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      }
      return target[prop];
    },
  });
});

import { ThemeProvider } from "../../theme";
import { ContextMenuHost } from "../ui/ContextMenuHost";
import { formatClockIso, formatDateFull as fullDate } from "../../lib/format";
import { ChangesToCheck } from "./ChangesToCheck";
import { PeopleView } from "./PeopleView";
import { PersonRecord } from "./PersonRecord";
import type { ContactsState } from "./useContactsState";

const ME = "me@example.com";
const OTHER = "other@example.com";
const AT = "2026-11-26T09:14:00Z";

const account = (over: Partial<ContactsAccount> = {}): ContactsAccount => ({
  provider: "google",
  email: ME,
  mode: "live",
  signed_in: true,
  needs_reconnect: false,
  sending: "on",
  links: 2,
  label_links: 0,
  paused_since: null,
  lists: { mode: "keep", copied: null },
  ...over,
});

const PAUSED = "2026-12-18T12:00:00Z";

const source = (over: Partial<PersonSource> = {}): PersonSource => ({
  id: 7,
  provider: "google",
  account: ME,
  state: "linked",
  synced_at: AT,
  created_at: "2026-11-01T10:00:00Z",
  dirty: false,
  open_conflicts: 0,
  ...over,
});

const row = (over: Partial<PersonRow> = {}): PersonRow => ({
  id: 1,
  uid: "1".padStart(32, "0"),
  display_name: "Ada Example",
  primary: null,
  company: null,
  labels: [],
  starred: false,
  last_met: null,
  link_states: {},
  trashed_at: null,
  birthday: null,
  leap_day: null,
  ...over,
});

const person = (over: Partial<Person> = {}): Person => ({
  id: 1,
  uid: row().uid,
  display_name: "Ada Example",
  given_name: "Ada",
  middle_name: "",
  family_name: "Example",
  name_prefix: "",
  name_suffix: "",
  birthday: null,
  leap_day: null,
  met_where: "",
  met_on: null,
  notes: "",
  starred: false,
  trashed_at: null,
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-20T10:00:00Z",
  details: [],
  labels: [],
  last_met: null,
  timeline: { entries: [], next: null },
  sources: [],
  projects: [],
  ...over,
});

/** What the tab hands the record: accounts, which of them send, and what waits. */
function contactsOf(over: Partial<ContactsState> = {}): ContactsState {
  const accounts = over.accounts ?? [account()];
  const sending = accounts
    .filter((a) => a.sending === "on" && a.mode === "live")
    .map((a) => ({ provider: a.provider, email: a.email }));
  return {
    accounts,
    statuses: [],
    changes: [],
    loaded: true,
    sending,
    isSendingFor: (provider, a) => sending.some((s) => s.provider === provider && s.email === a),
    reload: vi.fn(),
    reloadSettling: vi.fn(),
    ...over,
  };
}

const LABELS: PersonLabel[] = [];

async function record(p: Person, contacts: ContactsState) {
  ipc.getPerson.mockResolvedValue(p);
  const run = vi.fn(async (write: () => Promise<unknown>) => {
    await write();
    return true;
  });
  render(
    <ThemeProvider>
      <PersonRecord
        row={row({ trashed_at: p.trashed_at })}
        version={0}
        labels={LABELS}
        run={run}
        onEdit={vi.fn()}
        onStar={vi.fn()}
        onToggleLabel={vi.fn()}
        onNewLabel={vi.fn()}
        contacts={contacts}
      />
    </ThemeProvider>,
  );
  await act(async () => {});
  return { run };
}

const sources = () => within(screen.getByRole("region", { name: "Sources" }));

beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => {
  vi.clearAllMocks();
  store.rows = [];
  store.accounts = [];
  store.statuses = [];
  store.changes = [];
  ipc.listPeople.mockImplementation(async () => store.rows);
  ipc.listLabels.mockResolvedValue([]);
  ipc.contactsGoogleStatus.mockImplementation(async () => store.accounts);
  ipc.contactsSyncStatus.mockImplementation(async () => store.statuses);
  ipc.listContactsChangesToCheck.mockImplementation(async () => store.changes);
  ipc.trashPeople.mockResolvedValue(1);
  ipc.googleAccountsOfLabel.mockResolvedValue([]);
  ipc.switchPersonInGoogle.mockResolvedValue(undefined);
  ipc.answerContactsConflict.mockResolvedValue(undefined);
  ipc.answerContactsDeleted.mockResolvedValue(undefined);
  ipc.retryGoogleCreate.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("the record's Sources rows", () => {
  it("shows a synced link with its switch, and asks before switching off", async () => {
    await record(person({ sources: [source()] }), contactsOf());
    expect(
      sources().getByText(`In Google Contacts (${ME}), synced ${formatClockIso(AT)}`),
    ).toBeTruthy();
    const sw = sources().getByRole("switch", { name: `In Google Contacts (${ME})` });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    const dialog = screen.getByRole("dialog");
    // The tick is the user's own say-so: off to begin with.
    const tick = within(dialog).getByRole("checkbox", {
      name: /Also delete them from Google Contacts/,
    }) as HTMLInputElement;
    expect(tick.checked).toBe(false);
    expect(ipc.switchPersonInGoogle).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Switch off" }));
    await act(async () => {});
    expect(ipc.switchPersonInGoogle).toHaveBeenCalledWith(1, ME, false, false);
  });

  it("can also delete the contact at Google when the box is ticked", async () => {
    await record(person({ sources: [source()] }), contactsOf());
    fireEvent.click(sources().getByRole("switch", { name: `In Google Contacts (${ME})` }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Also delete them/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Switch off" }));
    await act(async () => {});
    expect(ipc.switchPersonInGoogle).toHaveBeenCalledWith(1, ME, false, true);
  });

  it("offers no delete box for an account that is not sending", async () => {
    await record(
      person({ sources: [source()] }),
      contactsOf({ accounts: [account({ sending: "paused" })] }),
    );
    fireEvent.click(sources().getByRole("switch", { name: `In Google Contacts (${ME})` }));
    expect(screen.queryByRole("checkbox", { name: /Also delete them/ })).toBeNull();
  });

  it("does not say Google keeps a copy of a create that was never sent", async () => {
    await record(
      person({ sources: [source({ state: "pending_create", dirty: true })] }),
      contactsOf(),
    );
    fireEvent.click(sources().getByRole("switch", { name: `In Google Contacts (${ME})` }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/Nothing has been sent to Google for them yet\./)).toBeTruthy();
    expect(within(dialog).queryByText(/Google keeps its copy/)).toBeNull();
    cleanup();
    // One that was sent (Google may have it) keeps the old sentence.
    await record(
      person({ sources: [source({ state: "pending_create", dirty: false, retry: true })] }),
      contactsOf(),
    );
    fireEvent.click(sources().getByRole("switch", { name: `In Google Contacts (${ME})` }));
    expect(within(screen.getByRole("dialog")).getByText(/Google keeps its copy/)).toBeTruthy();
  });

  it("keeps the switch-off question open when another answer is still on its way", async () => {
    const { run } = await record(
      person({ sources: [source()] }),
      contactsOf({ accounts: [account(), account({ email: OTHER })] }),
    );
    // The question is open for ME, and a write for OTHER is still in flight.
    fireEvent.click(sources().getByRole("switch", { name: `In Google Contacts (${ME})` }));
    let finish: () => void = () => {};
    run.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = () => resolve(true);
        }),
    );
    fireEvent.click(sources().getByRole("switch", { name: `In Google Contacts (${OTHER})` }));
    await act(async () => {});
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Switch off" }));
    await act(async () => {});
    // Nothing was switched off, and the question is still there to answer again.
    expect(ipc.switchPersonInGoogle).not.toHaveBeenCalledWith(1, ME, false, false);
    expect(screen.queryByRole("dialog")).not.toBeNull();
    await act(async () => finish());
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Switch off" }));
    await act(async () => {});
    expect(ipc.switchPersonInGoogle).toHaveBeenCalledWith(1, ME, false, false);
  });

  it("words a copy once with its date and gives it no switch", async () => {
    await record(
      person({ sources: [source()] }),
      // As the backend reports a Copy once account: its sign-in is forgotten after the copy.
      contactsOf({ accounts: [account({ mode: "once", sending: "off", signed_in: false })] }),
    );
    expect(
      sources().getByText(`Copied from Google Contacts (${ME}) on ${fullDate(AT)}`),
    ).toBeTruthy();
    expect(sources().queryByRole("switch")).toBeNull();
  });

  it("switches a not-syncing row on only for an account that is sending", async () => {
    const p = person({ sources: [source({ state: "local_only" })] });
    await record(p, contactsOf());
    expect(sources().getByText(`Not syncing (${ME})`)).toBeTruthy();
    fireEvent.click(sources().getByRole("switch", { name: `In Google Contacts (${ME})` }));
    await act(async () => {});
    expect(ipc.switchPersonInGoogle).toHaveBeenCalledWith(1, ME, true, false);
    cleanup();
    vi.clearAllMocks();
    await record(p, contactsOf({ accounts: [account({ sending: "off" })] }));
    expect(
      (sources().getByRole("switch", { name: `In Google Contacts (${ME})` }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("offers a standalone person a row for each account PM sends for", async () => {
    await record(person(), contactsOf({ accounts: [account(), account({ email: OTHER })] }));
    expect(sources().getByText(`Not in Google Contacts (${ME})`)).toBeTruthy();
    expect(sources().getByText(`Not in Google Contacts (${OTHER})`)).toBeTruthy();
    fireEvent.click(sources().getByRole("switch", { name: `In Google Contacts (${OTHER})` }));
    await act(async () => {});
    expect(ipc.switchPersonInGoogle).toHaveBeenCalledWith(1, OTHER, true, false);
  });

  it("draws no Google rows at all when no account is linked", async () => {
    await record(person(), contactsOf({ accounts: [] }));
    expect(screen.queryByRole("region", { name: "Sources" })).toBeNull();
  });

  it("says a create is waiting to be sent, and checking once it has been", async () => {
    await record(
      person({ sources: [source({ state: "pending_create", dirty: true })] }),
      contactsOf(),
    );
    expect(sources().getByText("Waiting to send to Google.")).toBeTruthy();
    cleanup();
    await record(
      person({ sources: [source({ state: "pending_create", dirty: false })] }),
      contactsOf(),
    );
    expect(sources().getByText("Checking whether Google has it.")).toBeTruthy();
    // Its switch waits, disabled, and there is no Retry until a complete listing missed it.
    expect(
      (sources().getByRole("switch", { name: `In Google Contacts (${ME})` }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(sources().queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("offers Retry once the listing missed it, and sends it again once", async () => {
    await record(
      person({ sources: [source({ id: 9, state: "pending_create", dirty: false, retry: true })] }),
      contactsOf(),
    );
    fireEvent.click(sources().getByRole("button", { name: "Retry" }));
    await act(async () => {});
    expect(ipc.retryGoogleCreate).toHaveBeenCalledWith(9);
  });

  it("lets the user give a lost create up once Retry is offered", async () => {
    await record(
      person({ sources: [source({ id: 9, state: "pending_create", dirty: false, retry: true })] }),
      contactsOf(),
    );
    const sw = sources().getByRole("switch", { name: `In Google Contacts (${ME})` });
    expect((sw as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(sw);
    const dialog = screen.getByRole("dialog");
    // Nothing is linked in Google, so there is no contact to delete there and no box to tick.
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    expect(within(dialog).queryByText(/tick the box/)).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Switch off" }));
    await act(async () => {});
    expect(ipc.switchPersonInGoogle).toHaveBeenCalledWith(1, ME, false, false);
  });

  it("sends one answer for a double click on a Sources row", async () => {
    let finish: () => void = () => {};
    ipc.answerContactsDeleted.mockImplementation(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    await record(person({ sources: [source({ id: 5, state: "gone" })] }), contactsOf());
    const move = sources().getByRole("button", { name: "Move to Trash" });
    fireEvent.click(move);
    fireEvent.click(move);
    await act(async () => {
      finish();
    });
    expect(ipc.answerContactsDeleted).toHaveBeenCalledTimes(1);
  });

  it("says a delete is waiting", async () => {
    await record(person({ sources: [source({ state: "pending_delete" })] }), contactsOf());
    expect(sources().getByText("Waiting to delete in Google.")).toBeTruthy();
  });

  it("names what Google didn't keep, by field and never by value", async () => {
    await record(
      person({ sources: [source({ didnt_keep: ["birthday", "former_name", "notes"] })] }),
      contactsOf(),
    );
    expect(sources().getByText("Google didn't keep: birthday, former name, notes")).toBeTruthy();
  });

  it("draws no empty Sources section for a standalone person in Trash", async () => {
    await record(person({ trashed_at: "2026-11-27T10:00:00Z" }), contactsOf());
    expect(screen.queryByRole("region", { name: "Sources" })).toBeNull();
  });

  it("gives a person in Trash no switches", async () => {
    await record(person({ trashed_at: "2026-11-27T10:00:00Z", sources: [source()] }), contactsOf());
    expect(
      (sources().getByRole("switch", { name: `In Google Contacts (${ME})` }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });
});

describe("a contact deleted in Google", () => {
  const gone = () => person({ sources: [source({ id: 5, state: "gone" })] });

  it("says so with its three answers", async () => {
    await record(gone(), contactsOf());
    expect(
      sources().getByText(
        new RegExp(
          `^This contact was deleted in Google Contacts on ${fullDate(AT)}\\. PM keeps them until you decide\\.`,
        ),
      ),
    ).toBeTruthy();
    fireEvent.click(sources().getByRole("button", { name: "Keep in PM only" }));
    await act(async () => {});
    expect(ipc.answerContactsDeleted).toHaveBeenLastCalledWith(5, "keep_in_pm_only");
    fireEvent.click(sources().getByRole("button", { name: "Move to Trash" }));
    await act(async () => {});
    expect(ipc.answerContactsDeleted).toHaveBeenLastCalledWith(5, "move_to_trash");
    fireEvent.click(sources().getByRole("button", { name: "Add back to Google" }));
    await act(async () => {});
    expect(ipc.answerContactsDeleted).toHaveBeenLastCalledWith(5, "add_back");
  });

  it("disables Add back, and says why, while sending is off", async () => {
    await record(gone(), contactsOf({ accounts: [account({ sending: "off" })] }));
    expect(
      (sources().getByRole("button", { name: "Add back to Google" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(sources().getByText("Turn on sending to add back")).toBeTruthy();
  });

  it.each([
    ["on", "Turn Sync on"],
    ["off", "Turn Sync and sending on"],
    ["paused", "Turn Sync and sending on"],
  ] as const)("names all that a paused account with sending %s waits for", async (sending, on) => {
    const accounts = [account({ sending, paused_since: PAUSED })];
    await record(gone(), contactsOf({ accounts, sending: [], isSendingFor: () => false }));
    expect(sources().getByText(`${on} to add back`)).toBeTruthy();
    cleanup();
    await record(
      person({ sources: [source({ state: "local_only" })] }),
      contactsOf({ accounts, sending: [], isSendingFor: () => false }),
    );
    expect(sources().getByRole("switch").getAttribute("title")).toBe(
      `${on} for ${ME} to switch this on.`,
    );
  });
});

const conflictChange = (over: Partial<Extract<ContactChange, { kind: "conflicts" }>> = {}) =>
  ({
    kind: "conflicts",
    provider: "google",
    account: ME,
    source_id: 7,
    person_id: 1,
    person_name: "Ada Example",
    conflicts: [
      { field: "notes", pm: "Likes tea", google: "Likes coffee", seen_at: AT },
      {
        field: "email",
        item_key: "ada@example.com",
        pm: { kind: "email", value: "ada@example.com" },
        google: { kind: "email", value: "ada@example.org" },
        seen_at: AT,
      },
    ],
    ...over,
  }) satisfies ContactChange;

describe("Changes to check on a record", () => {
  it("lists the person's conflicts and answers each by its own field", async () => {
    await record(person({ sources: [source()] }), contactsOf({ changes: [conflictChange()] }));
    const section = within(screen.getByRole("region", { name: "Changes to check (2)" }));
    expect(section.getByText("Notes: in PM Likes tea, in Google Likes coffee")).toBeTruthy();
    expect(
      section.getByText("Email: in PM ada@example.com, in Google ada@example.org"),
    ).toBeTruthy();
    // Keep both is for a whole item only: the note has two buttons, the email three.
    expect(section.getAllByRole("button", { name: "Keep both" })).toHaveLength(1);
    fireEvent.click(section.getAllByRole("button", { name: "Use Google's" })[0]);
    await act(async () => {});
    expect(ipc.answerContactsConflict).toHaveBeenCalledWith(
      7,
      { field: "notes", item_key: undefined, attribute: undefined },
      "use_google",
    );
    fireEvent.click(section.getByRole("button", { name: "Keep both" }));
    await act(async () => {});
    expect(ipc.answerContactsConflict).toHaveBeenLastCalledWith(
      7,
      { field: "email", item_key: "ada@example.com", attribute: undefined },
      "keep_both",
    );
  });

  it("words an Apple account's row and question as iCloud's, with nothing to send", async () => {
    const icloud = account({ provider: "icloud", sending: "off" });
    await record(
      person({ sources: [source({ provider: "icloud" })] }),
      contactsOf({
        accounts: [icloud],
        changes: [conflictChange({ provider: "icloud" })],
      }),
    );
    expect(
      screen.getByText(`In iCloud Contacts (${ME}), synced ${formatClockIso(AT)}`),
    ).toBeTruthy();
    expect(screen.getByText(`iCloud Contacts (${ME})`)).toBeTruthy();
    expect(screen.getByText("Notes: in PM Likes tea, in iCloud Likes coffee")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Use iCloud's" }).length).toBe(2);
    expect(screen.queryByRole("switch", { name: /In (Google|iCloud) Contacts/ })).toBeNull();
  });

  it("offers no way back to iCloud for a contact deleted there", async () => {
    await record(
      person({ sources: [source({ provider: "icloud", state: "gone" })] }),
      contactsOf({ accounts: [account({ provider: "icloud", sending: "off" })] }),
    );
    expect(screen.getByText(/This contact was deleted in iCloud Contacts/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep in PM only" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Add back/ })).toBeNull();
  });

  it("says Keep PM's is in PM only while the account is not sending", async () => {
    await record(
      person({ sources: [source()] }),
      contactsOf({ accounts: [account({ sending: "off" })], changes: [conflictChange()] }),
    );
    expect(screen.getAllByRole("button", { name: "Keep PM's (in PM only)" }).length).toBe(2);
    expect(screen.queryByRole("button", { name: "Keep PM's" })).toBeNull();
  });

  // It is marked for sending all the same, so it goes once Sync is on again.
  it("says Keep PM's is sent later while only Sync is paused", async () => {
    const accounts = [account({ sending: "on", paused_since: PAUSED })];
    await record(
      person({ sources: [source()] }),
      contactsOf({ accounts, changes: [conflictChange()] }),
    );
    expect(
      screen.getAllByRole("button", { name: "Keep PM's (sends when Sync is on)" }).length,
    ).toBe(2);
  });

  it("leaves other people's conflicts, and a deleted contact, to their own places", async () => {
    await record(
      person({ sources: [source()] }),
      contactsOf({
        changes: [
          conflictChange({ person_id: 2, person_name: "Ben Sample" }),
          {
            kind: "deleted",
            provider: "google",
            account: ME,
            source_id: 3,
            person_id: 1,
            person_name: "Ada Example",
            deleted_at: AT,
          },
        ],
      }),
    );
    expect(screen.queryByRole("region", { name: /Changes to check/ })).toBeNull();
  });
});

describe("Changes to check on the People tab", () => {
  const ben = row({ id: 2, uid: "2".padStart(32, "0"), display_name: "Ben Sample" });

  async function tab() {
    store.rows = [row(), ben];
    ipc.getPerson.mockImplementation(async (id: number) =>
      person({ id, display_name: id === 1 ? "Ada Example" : "Ben Sample" }),
    );
    render(
      <ThemeProvider>
        <PeopleView onOpenContactsSettings={vi.fn()} />
        <ContextMenuHost />
      </ThemeProvider>,
    );
    await act(async () => {});
    await act(async () => {});
  }

  it("lists every kind of change under one heading with its count", async () => {
    store.accounts = [account()];
    store.changes = [
      conflictChange(),
      {
        kind: "deleted",
        provider: "google",
        account: ME,
        source_id: 3,
        person_id: 2,
        person_name: "Ben Sample",
        deleted_at: AT,
      },
      {
        kind: "label_deleted",
        provider: "google",
        account: ME,
        label_id: 4,
        label_name: "Climbing",
      },
      {
        kind: "label_collides",
        provider: "google",
        account: ME,
        label_id: 5,
        label_name: "Work",
        google_name: "Colleagues",
        can_merge: true,
      },
    ];
    await tab();
    const section = within(screen.getByRole("region", { name: "Changes to check (5)" }));
    expect(section.getByText("The label Climbing was deleted in Google Contacts")).toBeTruthy();
    expect(section.getByText("Colleagues is already a label in PM")).toBeTruthy();
    fireEvent.click(section.getByRole("button", { name: "Keep it in PM only" }));
    await act(async () => {});
    expect(ipc.answerContactsLabelDeleted).toHaveBeenCalledWith("google", ME, 4, "keep_in_pm_only");
    fireEvent.click(section.getByRole("button", { name: "Delete the label in PM" }));
    await act(async () => {});
    expect(ipc.answerContactsLabelDeleted).toHaveBeenLastCalledWith(
      "google",
      ME,
      4,
      "delete_in_pm",
    );
    fireEvent.click(section.getByRole("button", { name: "Merge them" }));
    await act(async () => {});
    expect(ipc.answerContactsLabelCollision).toHaveBeenCalledWith("google", ME, 5, "merge_them");
    fireEvent.click(section.getByRole("button", { name: "Keep PM's name" }));
    await act(async () => {});
    expect(ipc.answerContactsLabelCollision).toHaveBeenLastCalledWith(
      "google",
      ME,
      5,
      "keep_pm_name",
    );
    // A contact deleted in Google is answered here too, by the person's name.
    expect(section.getByText("Ben Sample")).toBeTruthy();
    fireEvent.click(section.getByRole("button", { name: "Move to Trash" }));
    await act(async () => {});
    expect(ipc.answerContactsDeleted).toHaveBeenCalledWith(3, "move_to_trash");
  });

  it("offers Merge them only when the label with that name has no link on the account", async () => {
    store.accounts = [account()];
    store.changes = [
      {
        kind: "label_collides",
        provider: "google",
        account: ME,
        label_id: 5,
        label_name: "Work",
        google_name: "Colleagues",
        can_merge: false,
      },
    ];
    await tab();
    const section = within(screen.getByRole("region", { name: "Changes to check (1)" }));
    expect(section.getByRole("button", { name: "Keep PM's name" })).toBeTruthy();
    expect(section.queryByRole("button", { name: "Merge them" })).toBeNull();
  });

  // An iPhone list's notes are answered for the Apple account, never Google's at the same address, and
  // each row says which address book it is from.
  it("answers an iCloud label's notes for the Apple account", async () => {
    store.accounts = [account(), account({ provider: "icloud" })];
    store.changes = [
      {
        kind: "label_deleted",
        provider: "icloud",
        account: ME,
        label_id: 4,
        label_name: "Climbing",
      },
      {
        kind: "label_collides",
        provider: "icloud",
        account: ME,
        label_id: 5,
        label_name: "Work",
        google_name: "Colleagues",
        can_merge: true,
      },
    ];
    await tab();
    const section = within(screen.getByRole("region", { name: "Changes to check (2)" }));
    expect(section.getByText("The label Climbing was deleted in iCloud Contacts")).toBeTruthy();
    expect(section.getByText(`(iCloud Contacts, ${ME})`)).toBeTruthy();
    fireEvent.click(section.getByRole("button", { name: "Delete the label in PM" }));
    await act(async () => {});
    expect(ipc.answerContactsLabelDeleted).toHaveBeenLastCalledWith(
      "icloud",
      ME,
      4,
      "delete_in_pm",
    );
    fireEvent.click(section.getByRole("button", { name: "Keep PM's name" }));
    await act(async () => {});
    expect(ipc.answerContactsLabelCollision).toHaveBeenLastCalledWith(
      "icloud",
      ME,
      5,
      "keep_pm_name",
    );
  });

  it("names each row's buttons by the thing they answer", async () => {
    store.accounts = [account()];
    store.changes = [conflictChange()];
    await tab();
    const section = within(screen.getByRole("region", { name: "Changes to check (2)" }));
    expect(section.getByRole("group", { name: "Notes" })).toBeTruthy();
    expect(section.getByRole("group", { name: "Email" })).toBeTruthy();
  });

  it("moves focus to a quiet line when the last change is answered", async () => {
    store.accounts = [account()];
    store.changes = [
      {
        kind: "deleted",
        provider: "google",
        account: ME,
        source_id: 3,
        person_id: 2,
        person_name: "Ben Sample",
        deleted_at: AT,
      },
    ];
    await tab();
    const move = screen.getByRole("button", { name: "Move to Trash" });
    move.focus();
    store.changes = [];
    fireEvent.click(move);
    await act(async () => {});
    await act(async () => {});
    expect(screen.queryByRole("region", { name: /Changes to check/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByText("Nothing left to check"));
  });

  it("draws nothing when nothing waits", async () => {
    store.accounts = [account()];
    await tab();
    expect(screen.queryByRole("region", { name: /Changes to check/ })).toBeNull();
  });

  it("tells you Google signed PM out and points to Settings", async () => {
    const onOpen = vi.fn();
    store.accounts = [account({ signed_in: false, needs_reconnect: true })];
    store.statuses = [
      {
        provider: "google",
        account: ME,
        mode: "live",
        last_synced_at: AT,
        signed_out: true,
        changes_to_check: 0,
        skipped: 0,
        skipped_lists: 0,
        offline: false,
        backing_off: false,
        syncing: false,
        error: null,
        paused_since: null,
      } satisfies ContactsSyncStatus,
    ];
    store.rows = [row()];
    render(
      <ThemeProvider>
        <PeopleView onOpenContactsSettings={onOpen} />
      </ThemeProvider>,
    );
    await act(async () => {});
    await act(async () => {});
    expect(screen.getByText(`Google signed PM out of Contacts for ${ME}. Reconnect.`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Contacts in Settings" }));
    // Straight to the Contacts block, where the account's Reconnect is, as Import… lands there.
    expect(onOpen).toHaveBeenCalledWith("sec-connectors-contacts");
  });

  // Apple's notice says Apple, and lands on Apple's block, never Google's.
  it("tells you Apple signed PM out and points to the Apple accounts", async () => {
    const onOpen = vi.fn();
    store.accounts = [account({ provider: "icloud", signed_in: false, needs_reconnect: true })];
    store.statuses = [
      {
        provider: "icloud",
        account: ME,
        mode: "live",
        last_synced_at: AT,
        signed_out: true,
        changes_to_check: 0,
        skipped: 0,
        skipped_lists: 0,
        offline: false,
        backing_off: false,
        syncing: false,
        error: null,
        paused_since: null,
      } satisfies ContactsSyncStatus,
    ];
    store.rows = [row()];
    render(
      <ThemeProvider>
        <PeopleView onOpenContactsSettings={onOpen} />
      </ThemeProvider>,
    );
    await act(async () => {});
    await act(async () => {});
    expect(screen.getByText(`Apple signed PM out of Contacts for ${ME}. Reconnect.`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Contacts in Settings" }));
    expect(onOpen).toHaveBeenCalledWith("sec-connectors-apple-contacts");
  });
});

describe("Move to Trash and Google (P2)", () => {
  async function tab(accounts: ContactsAccount[], linked: PersonSource[]) {
    store.accounts = accounts;
    store.rows = [row({ link_states: linked.length > 0 ? { google: "linked" } : {} })];
    ipc.getPerson.mockResolvedValue(person({ sources: linked }));
    render(
      <ThemeProvider>
        <PeopleView />
        <ContextMenuHost />
      </ThemeProvider>,
    );
    await act(async () => {});
    await act(async () => {});
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Ada Example" }));
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await act(async () => {});
    await act(async () => {});
  }

  it("asks with the tick off, and a person is moved with Google left alone", async () => {
    await tab([account()], [source({ id: 7 })]);
    const dialog = screen.getByRole("dialog");
    const tick = within(dialog).getByRole("checkbox", {
      name: /Also delete them from Google Contacts/,
    }) as HTMLInputElement;
    expect(tick.checked).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Move to Trash" }));
    await act(async () => {});
    expect(ipc.trashPeople).toHaveBeenCalledWith([1]);
  });

  it("names the Google link to delete when the tick is ticked", async () => {
    await tab([account()], [source({ id: 7 })]);
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Also delete them/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move to Trash" }));
    await act(async () => {});
    expect(ipc.trashPeople).toHaveBeenCalledWith([1], [7]);
  });

  it("goes straight to Trash, as before, when no account is sending", async () => {
    await tab([account({ sending: "paused" })], [source({ id: 7 })]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(ipc.trashPeople).toHaveBeenCalledWith([1]);
  });

  it("goes straight to Trash for a person with no Google link", async () => {
    await tab([account()], []);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(ipc.trashPeople).toHaveBeenCalledWith([1]);
  });

  it("never offers the tick for a link that isn't live on a sending account", async () => {
    await tab([account()], [source({ id: 7, state: "local_only" })]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(ipc.trashPeople).toHaveBeenCalledWith([1]);
  });
});

describe("deleting a label that is a Google group", () => {
  it("says the label stays at an account that is not sending, and only that account", async () => {
    store.accounts = [account()];
    store.rows = [row({ labels: [{ id: 3, name: "Friends" }] })];
    ipc.listLabels.mockResolvedValue([
      { id: 3, uid: "l3".padEnd(32, "0"), name: "Friends", people: 1 },
    ]);
    ipc.googleAccountsOfLabel.mockResolvedValue([
      { provider: "google", account: ME, sending: true },
      { provider: "google", account: OTHER, sending: false },
    ]);
    render(
      <ThemeProvider>
        <PeopleView />
        <ContextMenuHost />
      </ThemeProvider>,
    );
    await act(async () => {});
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Label options for Friends" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete…" }));
    const dialog = screen.getByRole("dialog", { name: "Delete the label Friends?" });
    await waitFor(() =>
      expect(within(dialog).queryByText(/stays in Google Contacts/)).not.toBeNull(),
    );
    expect(
      within(dialog).getByText(
        `Friends stays in Google Contacts for ${OTHER}, and will come back as a label on the next sync unless you turn sending on.`,
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText(new RegExp(`for ${ME}`))).toBeNull();
  });

  // PM never sends to iCloud, so there is no sending to turn on, and an unchanged list comes back
  // only when PM next reads every contact there.
  it("says an iPhone list stays in iCloud with no word of sending", async () => {
    store.accounts = [account({ provider: "icloud", sending: "off" })];
    store.rows = [row({ labels: [{ id: 3, name: "Friends" }] })];
    ipc.listLabels.mockResolvedValue([
      { id: 3, uid: "l3".padEnd(32, "0"), name: "Friends", people: 1 },
    ]);
    ipc.googleAccountsOfLabel.mockResolvedValue([
      { provider: "icloud", account: ME, sending: false },
    ]);
    render(
      <ThemeProvider>
        <PeopleView />
        <ContextMenuHost />
      </ThemeProvider>,
    );
    await act(async () => {});
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Label options for Friends" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete…" }));
    const dialog = screen.getByRole("dialog", { name: "Delete the label Friends?" });
    await waitFor(() =>
      expect(within(dialog).queryByText(/stays in iCloud Contacts/)).not.toBeNull(),
    );
    expect(
      within(dialog).getByText(
        `Friends stays in iCloud Contacts for ${ME}, because PM doesn't change it there, and it can come back as a label the next time PM reads all of its contacts.`,
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/sending/)).toBeNull();
  });
});

describe("Changes to check keeps its focus and status lines to the answer that earned them", () => {
  const deleted = (id: number): ContactChange => ({
    kind: "deleted",
    provider: "google",
    account: ME,
    source_id: id,
    person_id: id,
    person_name: `Ben ${id}`,
    deleted_at: AT,
  });
  const list = (changes: ContactChange[]) => (
    <ThemeProvider>
      <ChangesToCheck changes={changes} gateFor={() => "open"} showPerson onAnswered={vi.fn()} />
    </ThemeProvider>
  );

  it("does not pull focus on a later change when an answer left the list as it was", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { rerender } = render(list([deleted(3)]));
      fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
      await act(async () => {});
      // The re-read landed the same rows, so nothing used the focus return; minutes later a new
      // change arrives while focus sits on the page.
      vi.setSystemTime(Date.now() + 60_000);
      (document.activeElement as HTMLElement | null)?.blur();
      rerender(list([deleted(3), deleted(4)]));
      expect(document.activeElement).toBe(document.body);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says nothing is left only after an answer emptied the list, once per emptying", async () => {
    const { rerender } = render(list([deleted(3)]));
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await act(async () => {});
    rerender(list([]));
    expect(screen.getByText("Nothing left to check")).toBeTruthy();
    // New questions arrive, then the list empties some other way: no answer, so no such line.
    rerender(list([deleted(5)]));
    rerender(list([]));
    expect(screen.queryByText("Nothing left to check")).toBeNull();
  });
});
