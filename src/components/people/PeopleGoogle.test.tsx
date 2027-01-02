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
  switchPersonInIcloud: vi.fn(),
  answerContactsChangedListDelete: vi.fn(),
  answerContactsUnwritableList: vi.fn(),
  retryGoogleCreate: vi.fn(),
  answerContactsConflict: vi.fn(),
  answerContactsDeleted: vi.fn(),
  answerContactsChangedDelete: vi.fn(),
  answerContactsLabelDeleted: vi.fn(),
  answerContactsLabelCollision: vi.fn(),
  googleAccountsOfLabel: vi.fn(),
  previewLabelChange: vi.fn(),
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

/** What a screen reader says of a control after its name. */
const describedBy = (el: HTMLElement) =>
  document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent;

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
  ipc.previewLabelChange.mockResolvedValue({
    name: null,
    labels: 0,
    sublabels: 0,
    staying: 0,
    accounts: [],
    clash: null,
  });
  ipc.switchPersonInGoogle.mockResolvedValue(undefined);
  ipc.answerContactsConflict.mockResolvedValue(undefined);
  ipc.answerContactsDeleted.mockResolvedValue(undefined);
  ipc.answerContactsChangedDelete.mockResolvedValue(undefined);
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
    expect(ipc.switchPersonInGoogle).toHaveBeenCalledWith(1, ME, 7, false, false);
  });

  // Two people merged into one can have two contacts on one account: each switch is one contact's.
  it("switches the contact whose row was used, and says what it leaves", async () => {
    for (const provider of ["google", "icloud"] as const) {
      const place = provider === "icloud" ? "iCloud" : "Google";
      const write = provider === "icloud" ? ipc.switchPersonInIcloud : ipc.switchPersonInGoogle;
      const two = [source({ id: 7, provider }), source({ id: 8, provider })];
      await record(
        person({ sources: two }),
        contactsOf({ accounts: [account({ provider }), account({ provider, email: OTHER })] }),
      );
      fireEvent.click(
        sources().getByRole("switch", { name: `In ${place} Contacts (${ME}), 2 of 2` }),
      );
      const dialog = screen.getByRole("dialog");
      expect(dialog.textContent).toContain(
        `PM stops sending and receiving changes for this contact on ${ME}. They have another contact there, and its switch stays on.`,
      );
      fireEvent.click(
        within(dialog).getByRole("checkbox", {
          name: new RegExp(`Also delete this contact from ${place} Contacts`),
        }),
      );
      fireEvent.click(within(dialog).getByRole("button", { name: "Switch off" }));
      await act(async () => {});
      expect(write).toHaveBeenCalledWith(1, ME, 8, false, true);
      cleanup();
      // Back on, it is the one that was switched off.
      await record(
        person({ sources: [two[0], { ...two[1], state: "local_only" }] }),
        contactsOf({ accounts: [account({ provider })] }),
      );
      fireEvent.click(
        sources().getByRole("switch", { name: `In ${place} Contacts (${ME}), 2 of 2` }),
      );
      await act(async () => {});
      expect(write).toHaveBeenLastCalledWith(1, ME, 8, true, false);
      cleanup();
    }
  });

  it("can also delete the contact at Google when the box is ticked", async () => {
    await record(person({ sources: [source()] }), contactsOf());
    fireEvent.click(sources().getByRole("switch", { name: `In Google Contacts (${ME})` }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Also delete them/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Switch off" }));
    await act(async () => {});
    expect(ipc.switchPersonInGoogle).toHaveBeenCalledWith(1, ME, 7, false, true);
  });

  it("offers no delete box for an account that is not sending", async () => {
    await record(
      person({ sources: [source()] }),
      contactsOf({ accounts: [account({ sending: "paused" })] }),
    );
    fireEvent.click(sources().getByRole("switch", { name: `In Google Contacts (${ME})` }));
    expect(screen.queryByRole("checkbox", { name: /Also delete them/ })).toBeNull();
  });

  it("says why a change still waits, under that contact alone, while PM is sending", async () => {
    const why = "PM couldn't send all your changes to Google (Google error 400).";
    const status = (over: Partial<ContactsSyncStatus> = {}) =>
      [{ provider: "google", account: ME, error: why, ...over }] as ContactsSyncStatus[];
    const waiting = person({ sources: [source({ dirty: true })] });
    await record(waiting, contactsOf({ statuses: status() }));
    expect(sources().getByText(why)).toBeTruthy();
    cleanup();
    await record(waiting, contactsOf({ statuses: status({ error: null, backing_off: true }) }));
    expect(sources().getByText("Google asked PM to slow down. PM tries again soon.")).toBeTruthy();
    cleanup();
    // Nothing waits for this contact, or nothing is being sent: the account's trouble isn't this one's.
    const sent = person({ sources: [source()] });
    for (const [p, contacts] of [
      [sent, contactsOf({ statuses: status() })],
      [waiting, contactsOf({ accounts: [account({ sending: "paused" })], statuses: status() })],
      [waiting, contactsOf({ statuses: status({ error: null }) })],
    ] as const) {
      await record(p, contacts);
      expect(sources().queryByText(why)).toBeNull();
      expect(sources().queryByText(/slow down/)).toBeNull();
      cleanup();
    }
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
    // One that was sent may be there, and PM can't say.
    await record(
      person({ sources: [source({ state: "pending_create", dirty: false, retry: true })] }),
      contactsOf(),
    );
    fireEvent.click(sources().getByRole("switch", { name: `In Google Contacts (${ME})` }));
    expect(screen.getByRole("dialog").textContent).toContain(
      "PM hasn't heard whether Google has them. If it does, it keeps its copy.",
    );
  });

  // iCloud's create never offers Retry, and nothing looks for the card while PM isn't sending: without
  // a switch of its own that row could never be let go.
  it("can give up an iCloud create nobody has answered, sending or not", async () => {
    for (const sending of ["on", "off"] as const) {
      const unheard = source({ provider: "icloud", state: "pending_create", dirty: false });
      await record(
        person({ sources: [unheard] }),
        contactsOf({ accounts: [account({ provider: "icloud", sending })] }),
      );
      expect(sources().getByText("Checking whether iCloud has it.")).toBeTruthy();
      const sw = sources().getByRole<HTMLButtonElement>("switch", {
        name: `In iCloud Contacts (${ME})`,
      });
      expect(sw.disabled).toBe(false);
      fireEvent.click(sw);
      const dialog = screen.getByRole("dialog");
      expect(dialog.textContent).toContain("PM hasn't heard whether iCloud has them.");
      expect(within(dialog).queryByRole("checkbox")).toBeNull();
      fireEvent.click(within(dialog).getByRole("button", { name: "Switch off" }));
      await act(async () => {});
      expect(ipc.switchPersonInIcloud).toHaveBeenCalledWith(1, ME, 7, false, false);
      cleanup();
      vi.clearAllMocks();
    }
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
    expect(ipc.switchPersonInGoogle).not.toHaveBeenCalledWith(1, ME, 7, false, false);
    expect(screen.queryByRole("dialog")).not.toBeNull();
    await act(async () => finish());
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Switch off" }));
    await act(async () => {});
    expect(ipc.switchPersonInGoogle).toHaveBeenCalledWith(1, ME, 7, false, false);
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

  it("says why nothing is sent under a synced row, and what to do", async () => {
    const linked = person({ sources: [source()] });
    const said = () => sources().queryByText(/PM isn't sending your changes/)?.textContent ?? null;
    const cases = [
      [
        contactsOf({ accounts: [account({ sending: "paused" })] }),
        `PM isn't sending your changes to Google. To send them, turn on “Send my PM changes to Google” for ${ME} in Settings, under Connectors.`,
      ],
      [
        contactsOf({ accounts: [account({ sending: "needs_consent" })] }),
        "PM isn't sending your changes to Google: it needs Google's permission again. Choose “Ask Google again…” in Settings, under Connectors.",
      ],
      [
        contactsOf({
          statuses: [{ provider: "google", account: ME, signed_out: true } as ContactsSyncStatus],
        }),
        `PM isn't sending your changes to Google. Reconnect ${ME} in Settings, under Connectors.`,
      ],
      [contactsOf(), null],
    ] as const;
    for (const [contacts, words] of cases) {
      await record(linked, contacts);
      expect(said()).toBe(words);
      cleanup();
    }
  });

  it("says why a contact waiting to be sent goes nowhere, and what to do", async () => {
    const waiting = person({ sources: [source({ state: "pending_create", dirty: true })] });
    const not = "PM isn't sending your changes to Google";
    const where = "in Settings, under Connectors.";
    const send = "“Send my PM changes to Google”";
    const paused = { paused_since: PAUSED };
    const cases = [
      [{ sending: "off" }, `${not}. To send them, turn on ${send} for ${ME} ${where}`],
      [{ needs_reconnect: true, sending: "off", ...paused }, `${not}. Reconnect ${ME} ${where}`],
      [paused, `${not}. To send them, turn Sync on for ${ME} ${where}`],
      [
        { sending: "off", ...paused },
        `${not}. To send them, turn Sync on for ${ME}, then turn on ${send} ${where}`,
      ],
      [
        { sending: "needs_consent", ...paused },
        `${not}: it needs Google's permission again. To send them, turn Sync on for ${ME}, then choose “Ask Google again…” ${where}`,
      ],
      [
        { mode: null, signed_in: false, sending: "off" },
        `${not}, because it isn't keeping ${ME} in sync. To send them, keep it in sync again, then turn on ${send}, ${where}`,
      ],
      [{}, null],
    ] as const;
    for (const [over, words] of cases) {
      await record(waiting, contactsOf({ accounts: [account(over)] }));
      expect(sources().getByText("Waiting to send to Google.")).toBeTruthy();
      expect(sources().queryByText(/PM isn't sending your changes/)?.textContent ?? null).toBe(
        words,
      );
      cleanup();
    }
  });

  it("says nothing about sending for a copy, a file or a person in Trash", async () => {
    const off = [account({ sending: "off" })];
    for (const [p, accounts] of [
      [person({ sources: [source()] }), [account({ mode: "once", sending: "off" })]],
      [person({ sources: [source({ provider: "vcard", account: "" })] }), off],
      [person({ sources: [source()], trashed_at: "2026-11-20T10:00:00Z" }), off],
      [
        person({
          sources: [source({ state: "pending_create", dirty: true })],
          trashed_at: "2026-11-20T10:00:00Z",
        }),
        off,
      ],
    ] as const) {
      await record(p, contactsOf({ accounts: [...accounts] }));
      expect(sources().queryByText(/PM isn't sending your changes/)).toBeNull();
      cleanup();
    }
  });

  it("switches a not-syncing row on only for an account that is sending", async () => {
    const p = person({ sources: [source({ state: "local_only" })] });
    await record(p, contactsOf());
    expect(sources().getByText(`Not syncing (${ME})`)).toBeTruthy();
    fireEvent.click(sources().getByRole("switch", { name: `In Google Contacts (${ME})` }));
    await act(async () => {});
    expect(ipc.switchPersonInGoogle).toHaveBeenCalledWith(1, ME, 7, true, false);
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
    expect(ipc.switchPersonInGoogle).toHaveBeenCalledWith(1, OTHER, null, true, false);
  });

  it("says they aren't in an account PM doesn't send to, and what its switch waits for", async () => {
    const waits = [
      [account({ provider: "icloud", sending: "off" }), `Turn on sending for ${ME}`],
      [account({ paused_since: PAUSED }), `Turn Sync on for ${ME}`],
      [account({ email: OTHER, needs_reconnect: true }), `Reconnect ${OTHER}`],
    ] as const;
    await record(
      person(),
      contactsOf({
        accounts: [
          ...waits.map(([a]) => a),
          // Copied once, or not syncing any more: PM can't say who is in it.
          account({ email: "copied@example.org", mode: "once", sending: "off" }),
          account({ email: "stopped@example.org", mode: null, sending: "off" }),
        ],
      }),
    );
    expect(sources().getAllByRole("switch")).toHaveLength(3);
    for (const [a, why] of waits) {
      const book = a.provider === "icloud" ? "iCloud Contacts" : "Google Contacts";
      expect(sources().getByText(`Not in ${book} (${a.email})`)).toBeTruthy();
      const sw = sources().getByRole<HTMLButtonElement>("switch", {
        name: `In ${book} (${a.email})`,
      });
      expect(sw.disabled).toBe(true);
      const said = document.getElementById(sw.getAttribute("aria-describedby") ?? "");
      expect(said?.textContent).toBe(`${why} to switch this on.`);
    }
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
    expect(ipc.switchPersonInGoogle).toHaveBeenCalledWith(1, ME, 9, false, false);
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

describe("a person from Outlook, which PM only reads", () => {
  const outlook = account({ provider: "microsoft", sending: "off" });

  it("has a row that says so, with no switch, and is never offered an account to go to", async () => {
    await record(
      person({ sources: [source({ provider: "microsoft" })] }),
      contactsOf({ accounts: [outlook, account({ ...outlook, email: OTHER })] }),
    );
    expect(sources().getByText(/^In Outlook Contacts \(me@example\.com\), synced/)).toBeTruthy();
    expect(
      sources().getByText("PM only reads Outlook, so what you change here stays in PM."),
    ).toBeTruthy();
    expect(sources().queryByRole("switch")).toBeNull();
    expect(sources().queryByText(/Not in Outlook/)).toBeNull();
  });

  it("has no Sources section when they are in no account and only Outlook is linked", async () => {
    await record(person(), contactsOf({ accounts: [outlook] }));
    expect(screen.queryByRole("region", { name: "Sources" })).toBeNull();
  });

  it("offers Keep in PM only and Move to Trash once deleted there, and no way to add them back", async () => {
    await record(
      person({ sources: [source({ provider: "microsoft", state: "gone" })] }),
      contactsOf({ accounts: [outlook] }),
    );
    expect(sources().getByText(/This contact was deleted in Outlook Contacts/)).toBeTruthy();
    expect(
      sources()
        .getAllByRole("button")
        .map((b) => b.textContent)
        // Less the section's own fold.
        .filter((words) => !words?.includes("Sources")),
    ).toEqual(["Keep in PM only", "Move to Trash"]);
    expect(sources().queryByText(/to add back/)).toBeNull();
    fireEvent.click(sources().getByRole("button", { name: "Keep in PM only" }));
    await act(async () => {});
    expect(ipc.answerContactsDeleted).toHaveBeenCalledWith(7, "keep_in_pm_only");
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
  it("words a question about an imported file as one, and never offers to send", async () => {
    const file = conflictChange({ provider: "vcard", account: "" });
    await record(person(), contactsOf({ changes: [file] }));
    const section = within(screen.getByRole("region", { name: "Changes to check (2)" }));
    expect(section.getByText("Notes: in PM “Likes tea”, in the file “Likes coffee”")).toBeTruthy();
    expect(section.queryByText(/Google/)).toBeNull();
    expect(section.queryByText(/sending|sends/i)).toBeNull();
    fireEvent.click(section.getAllByRole("button", { name: "Use the file's" })[0]);
    await act(async () => {});
    expect(ipc.answerContactsConflict).toHaveBeenCalledWith(
      7,
      { field: "notes", item_key: undefined, attribute: undefined },
      "use_google",
    );
  });

  it("lists the person's conflicts and answers each by its own field", async () => {
    await record(person({ sources: [source()] }), contactsOf({ changes: [conflictChange()] }));
    const section = within(screen.getByRole("region", { name: "Changes to check (2)" }));
    expect(section.getByText("Notes: in PM “Likes tea”, in Google “Likes coffee”")).toBeTruthy();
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

  it("words an Apple account's row and question as iCloud's, with its own switch", async () => {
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
    expect(screen.getByText("Notes: in PM “Likes tea”, in iCloud “Likes coffee”")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Use iCloud's" }).length).toBe(2);
    expect(screen.getByRole("switch", { name: `In iCloud Contacts (${ME})` })).toBeTruthy();
    expect(screen.queryByRole("switch", { name: /In Google Contacts/ })).toBeNull();
  });

  it("switches an iCloud link off and on, and can delete the contact there", async () => {
    const sending = contactsOf({ accounts: [account({ provider: "icloud" })] });
    await record(person({ sources: [source({ provider: "icloud" })] }), sending);
    fireEvent.click(sources().getByRole("switch", { name: `In iCloud Contacts (${ME})` }));
    const dialog = screen.getByRole("dialog", {
      name: "Switch off iCloud Contacts for Ada Example?",
    });
    expect(dialog.textContent).toContain("iCloud keeps its copy unless you tick the box below.");
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: /Also delete them from iCloud Contacts/ }),
    );
    expect(dialog.textContent).toContain("iCloud has no Trash for contacts.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Switch off" }));
    await act(async () => {});
    expect(ipc.switchPersonInIcloud).toHaveBeenCalledWith(1, ME, 7, false, true);
    expect(ipc.switchPersonInGoogle).not.toHaveBeenCalled();
  });

  it("offers a row for each provider PM sends for, the same address apart", async () => {
    const both = contactsOf({ accounts: [account(), account({ provider: "icloud" })] });
    await record(person({ sources: [source()] }), both);
    expect(sources().getByText(`Not in iCloud Contacts (${ME})`)).toBeTruthy();
    expect(sources().queryByText(`Not in Google Contacts (${ME})`)).toBeNull();
    fireEvent.click(sources().getByRole("switch", { name: `In iCloud Contacts (${ME})` }));
    await act(async () => {});
    expect(ipc.switchPersonInIcloud).toHaveBeenCalledWith(1, ME, null, true, false);
  });

  it("asks about a changed delete on the person's own record too", async () => {
    await record(
      person({
        sources: [source({ provider: "icloud", state: "pending_delete", open_conflicts: 1 })],
      }),
      contactsOf({
        accounts: [account({ provider: "icloud" })],
        changes: [
          {
            kind: "delete_changed",
            provider: "icloud",
            account: ME,
            source_id: 7,
            person_id: 1,
            person_name: "Ada Example",
            in_trash: false,
            found_at: AT,
            unreadable: false,
          },
        ],
      }),
    );
    // Sources says the same as the question: it isn't on its way.
    expect(
      screen.getByText("Not deleted in iCloud: waiting for your answer in Changes to check."),
    ).toBeTruthy();
    const keep = screen.getByRole("button", { name: "Keep it in iCloud" });
    expect(describedBy(keep)).toBe(
      "If you keep it, PM stops syncing them with iCloud. You can switch them on again from their record.",
    );
    fireEvent.click(keep);
    await act(async () => {});
    expect(ipc.answerContactsChangedDelete).toHaveBeenCalledWith(7, "keep_there");
    cleanup();
    // One nobody asks about is on its way.
    await record(
      person({ sources: [source({ provider: "icloud", state: "pending_delete" })] }),
      contactsOf({ accounts: [account({ provider: "icloud" })] }),
    );
    expect(screen.getByText("Waiting to delete in iCloud.")).toBeTruthy();
  });

  it("offers the way back to iCloud only while PM is sending there", async () => {
    const gone = person({ sources: [source({ provider: "icloud", state: "gone" })] });
    await record(gone, contactsOf({ accounts: [account({ provider: "icloud", sending: "off" })] }));
    expect(screen.getByText(/This contact was deleted in iCloud Contacts/)).toBeTruthy();
    const back = screen.getByRole("button", { name: "Add back to iCloud" });
    expect((back as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    await record(gone, contactsOf({ accounts: [account({ provider: "icloud" })] }));
    fireEvent.click(screen.getByRole("button", { name: "Add back to iCloud" }));
    await act(async () => {});
    expect(ipc.answerContactsDeleted).toHaveBeenCalledWith(7, "add_back");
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
        also_deletes: [],
      },
    ];
    await tab();
    const section = within(screen.getByRole("region", { name: "Changes to check (5)" }));
    expect(section.getByText("The label Climbing was deleted in Google Contacts")).toBeTruthy();
    expect(
      section.getByText(
        "Work is now called Colleagues in Google Contacts, and PM already has a label Colleagues.",
      ),
    ).toBeTruthy();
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

  // The person is in Trash, or gone from PM for good: the question is about their contact, which
  // changed at its provider after PM was asked to delete it there.
  it("asks before deleting a contact that changed since, at either provider", async () => {
    store.accounts = [account(), account({ provider: "icloud", sending: "on" })];
    const asked = (provider: string, source_id: number, person_name: string | null) => ({
      kind: "delete_changed",
      provider,
      account: ME,
      source_id,
      person_id: person_name ? 9 : null,
      person_name,
      in_trash: person_name !== null,
      found_at: AT,
    });
    store.changes = [asked("google", 6, "Cy Sample"), asked("icloud", 7, null)];
    await tab();
    const section = within(screen.getByRole("region", { name: "Changes to check (2)" }));
    const changed = /to go, but it has changed there since\. PM hasn't deleted it\./;
    expect(section.getAllByText(changed)).toHaveLength(2);
    expect(section.getByText(/their contact in Google Contacts/)).toBeTruthy();
    expect(section.getByText(/their contact in iCloud Contacts/)).toBeTruthy();
    const google = within(section.getByRole("group", { name: "Changed in Google: Cy Sample" }));
    // In Trash nobody has a switch, so the way back starts with a restore; someone gone has none.
    expect(describedBy(google.getByRole("button", { name: "Keep it in Google" }))).toBe(
      "If you keep it, PM stops syncing them with Google. You can switch them on again from their record once you restore them.",
    );
    fireEvent.click(google.getByRole("button", { name: "Delete it from Google anyway" }));
    await act(async () => {});
    expect(ipc.answerContactsChangedDelete).toHaveBeenCalledWith(6, "delete_anyway");
    const apple = within(
      section.getByRole("group", { name: "Changed in iCloud: Someone you deleted from PM" }),
    );
    const keep = apple.getByRole("button", { name: "Keep it in iCloud" });
    expect(keep.getAttribute("aria-describedby")).toBeNull();
    fireEvent.click(keep);
    await act(async () => {});
    expect(ipc.answerContactsChangedDelete).toHaveBeenLastCalledWith(7, "keep_there");
  });

  it("says PM won't delete a contact it can't read, and offers only to keep it", async () => {
    store.accounts = [account({ provider: "icloud", sending: "on" })];
    store.changes = [
      {
        kind: "delete_changed",
        provider: "icloud",
        account: ME,
        source_id: 6,
        person_id: 9,
        person_name: "Cy Sample",
        found_at: AT,
        unreadable: true,
      },
    ];
    await tab();
    expect(screen.getByText(/PM can't read it any more\. PM won't delete it/)).toBeTruthy();
    const answers = within(screen.getByRole("group", { name: "Changed in iCloud: Cy Sample" }));
    expect(answers.getAllByRole("button").map((b) => b.textContent)).toEqual(["Keep it in iCloud"]);
  });

  it("can keep a changed contact while the account isn't sending, but not delete it", async () => {
    store.accounts = [account({ sending: "paused" })];
    store.changes = [
      {
        kind: "delete_changed",
        provider: "google",
        account: ME,
        source_id: 6,
        person_id: 9,
        person_name: "Cy Sample",
        found_at: AT,
      },
    ];
    await tab();
    const anyway = screen.getByRole("button", { name: "Delete it from Google anyway" });
    expect((anyway as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Turn on sending to delete it")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep it in Google" }));
    await act(async () => {});
    expect(ipc.answerContactsChangedDelete).toHaveBeenCalledWith(6, "keep_there");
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
        also_deletes: [],
      },
    ];
    await tab();
    const section = within(screen.getByRole("region", { name: "Changes to check (1)" }));
    expect(section.getByRole("button", { name: "Keep PM's name" })).toBeTruthy();
    expect(section.queryByRole("button", { name: "Merge them" })).toBeNull();
  });

  it("asks about an iCloud list that changed after its label was deleted", async () => {
    store.accounts = [account({ provider: "icloud" })];
    store.changes = [
      {
        kind: "list_delete_changed",
        provider: "icloud",
        account: ME,
        list: "/book/list-1.vcf",
        label_name: "Climbing",
        found_at: AT,
      },
    ];
    await tab();
    const section = within(screen.getByRole("region", { name: "Changes to check (1)" }));
    expect(
      section.getByText(/You deleted the label Climbing in PM, but its list in iCloud Contacts/),
    ).toBeTruthy();
    expect(describedBy(section.getByRole("button", { name: "Keep it in iCloud" }))).toBe(
      "If you keep it, it comes back in PM as a label, as it is in iCloud.",
    );
    // The path names the list to the backend, never to the reader.
    expect(document.body.textContent).not.toContain("list-1.vcf");
    const answers = within(section.getByRole("group", { name: "Changed in iCloud: Climbing" }));
    fireEvent.click(answers.getByRole("button", { name: "Delete it from iCloud anyway" }));
    await act(async () => {});
    expect(ipc.answerContactsChangedListDelete).toHaveBeenCalledWith(
      "icloud",
      ME,
      "/book/list-1.vcf",
      "delete_anyway",
    );
    fireEvent.click(answers.getByRole("button", { name: "Keep it in iCloud" }));
    await act(async () => {});
    expect(ipc.answerContactsChangedListDelete).toHaveBeenLastCalledWith(
      "icloud",
      ME,
      "/book/list-1.vcf",
      "keep_there",
    );
  });

  it("says once that PM can't change a list, and takes OK for an answer", async () => {
    store.accounts = [account({ provider: "icloud" })];
    store.changes = [
      {
        kind: "list_unwritable",
        provider: "icloud",
        account: ME,
        label_id: 4,
        label_name: "Climbing",
      },
    ];
    await tab();
    const section = within(screen.getByRole("region", { name: "Changes to check (1)" }));
    expect(section.getByText(/PM can't change the list Climbing in iCloud Contacts/)).toBeTruthy();
    fireEvent.click(section.getByRole("button", { name: "OK" }));
    await act(async () => {});
    expect(ipc.answerContactsUnwritableList).toHaveBeenCalledWith("icloud", ME, 4);
  });

  it("says once that PM can't read a contact, and takes OK for an answer", async () => {
    store.accounts = [account({ provider: "icloud" })];
    store.changes = [
      {
        kind: "conflicts",
        provider: "icloud",
        account: ME,
        source_id: 9,
        person_id: 1,
        person_name: "Ramit Example",
        conflicts: [{ field: "contact", pm: null, google: null, seen_at: "", unwritable: true }],
      },
    ];
    await tab();
    const section = within(screen.getByRole("region", { name: "Changes to check (1)" }));
    expect(section.getByText(/PM can't read it any more/)).toBeTruthy();
    expect(section.getAllByRole("button").map((b) => b.textContent)).toEqual(["OK"]);
    fireEvent.click(section.getByRole("button", { name: "OK" }));
    await act(async () => {});
    expect(ipc.answerContactsConflict).toHaveBeenCalledWith(
      9,
      { field: "contact", item_key: undefined, attribute: undefined },
      "keep_pm",
    );
  });

  it("says where merging two labels also deletes a list", async () => {
    store.accounts = [account(), account({ provider: "icloud", sending: "off" })];
    store.changes = [
      {
        kind: "label_collides",
        provider: "google",
        account: ME,
        label_id: 5,
        label_name: "Work",
        google_name: "Colleagues",
        can_merge: true,
        also_deletes: [{ provider: "icloud", account: ME }],
      },
    ];
    await tab();
    expect(describedBy(screen.getByRole("button", { name: "Merge them" }))).toBe(
      `“Merge them” also deletes the spare list in iCloud Contacts (${ME}) once PM is sending there; until then it can come back as a label.`,
    );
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
        also_deletes: [],
      },
    ];
    await tab();
    const section = within(screen.getByRole("region", { name: "Changes to check (2)" }));
    expect(section.getByText("The label Climbing was deleted in iCloud Contacts")).toBeTruthy();
    expect(section.getByText(/^Work is now called Colleagues in iCloud Contacts/)).toBeTruthy();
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
    store.rows = [
      row({ link_states: Object.fromEntries(linked.map((s) => [s.provider, s.state])) }),
    ];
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

  it("gives each account its own tick, and deletes only where it is ticked", async () => {
    const apple = account({ provider: "icloud" });
    await tab([account(), apple], [source({ id: 7 }), source({ id: 8, provider: "icloud" })]);
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain(
      "Unless you tick a box below, their Google and iCloud contacts are left alone.",
    );
    const ticks = within(dialog).getAllByRole("checkbox") as HTMLInputElement[];
    expect(ticks.map((t) => t.checked)).toEqual([false, false]);
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: /Also delete them from iCloud Contacts/ }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Move to Trash" }));
    await act(async () => {});
    expect(ipc.trashPeople).toHaveBeenCalledWith([1], [8]);
  });

  it("asks for a person who is only in iCloud", async () => {
    await tab([account({ provider: "icloud" })], [source({ id: 8, provider: "icloud" })]);
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain(
      "Unless you tick the box below, their iCloud contacts are left alone.",
    );
    expect(within(dialog).queryByRole("checkbox", { name: /Google/ })).toBeNull();
  });
});

describe("deleting a label that is a Google group", () => {
  const FRIENDS: PersonLabel = {
    id: 3,
    uid: "l3".padEnd(32, "0"),
    name: "Friends",
    short: "Friends",
    parent_id: null,
    inherit: true,
    people: 1,
    own: 1,
  };

  /** The question about deleting Friends, over a page with these accounts linked. */
  async function dropFriends() {
    store.rows = [row({ labels: [{ id: 3, name: "Friends" }] })];
    ipc.listLabels.mockResolvedValue([FRIENDS]);
    render(
      <ThemeProvider>
        <PeopleView />
        <ContextMenuHost />
      </ThemeProvider>,
    );
    await act(async () => {});
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Label options for Friends" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    return within(screen.getByRole("dialog", { name: "Delete the label Friends?" }));
  }

  // The backend names only accounts that keep lists in sync, so one that doesn't is never mentioned.
  it("names what goes from each account that is sending, and how far Undo reaches", async () => {
    store.accounts = [
      account(),
      account({ provider: "icloud" }),
      account({ email: OTHER, paused_since: AT }),
    ];
    ipc.googleAccountsOfLabel.mockResolvedValue([
      { provider: "google", account: ME, sending: true },
      { provider: "google", account: OTHER, sending: true },
      { provider: "icloud", account: ME, sending: true },
    ]);
    const dialog = await dropFriends();
    const confirm = () => dialog.getByRole<HTMLButtonElement>("button", { name: "Delete label" });
    expect(confirm().disabled).toBe(true); // Nobody says yes before the accounts are named.
    await act(async () => {});
    expect(confirm().disabled).toBe(false);
    for (const words of [
      `PM also deletes the label Friends in Google Contacts (${ME}).`,
      `PM also deletes the label Friends in Google Contacts (${OTHER}) once Sync is on again.`,
      `PM also deletes the list Friends in iCloud Contacts (${ME}).`,
      "Where PM hasn't deleted it yet when you undo, it stays as it was. Where it has, PM makes a new one, with only the people it syncs there.",
    ]) {
      expect(dialog.getByText(words)).toBeTruthy();
    }
  });

  it("claims nothing for a label no account keeps in sync, and says when PM couldn't look", async () => {
    store.accounts = [account()];
    ipc.googleAccountsOfLabel.mockResolvedValue([]);
    const dialog = await dropFriends();
    await act(async () => {});
    expect(dialog.queryByText(/PM also deletes|makes a new one|couldn't check/)).toBeNull();
    cleanup();

    ipc.googleAccountsOfLabel.mockRejectedValue("The keychain is locked.");
    const failed = await dropFriends();
    await act(async () => {});
    expect(failed.getByText(/^PM couldn't check which accounts have this label\./)).toBeTruthy();
    expect(failed.getByRole<HTMLButtonElement>("button", { name: "Delete label" }).disabled).toBe(
      false,
    );
  });

  it("says the label stays at an account that is not sending, and only that account", async () => {
    store.accounts = [account()];
    store.rows = [row({ labels: [{ id: 3, name: "Friends" }] })];
    ipc.listLabels.mockResolvedValue([FRIENDS]);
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
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    const dialog = screen.getByRole("dialog", { name: "Delete the label Friends?" });
    await waitFor(() =>
      expect(within(dialog).queryByText(/stays in Google Contacts/)).not.toBeNull(),
    );
    expect(
      within(dialog).getByText(
        `Its label stays in Google Contacts for ${OTHER}, and will come back as a label on the next sync unless you turn sending on.`,
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText(new RegExp(`for ${ME}`))).toBeNull();
  });

  // An unchanged iCloud list comes back only when PM next reads every contact there.
  it("says an iPhone list stays in iCloud until sending is on", async () => {
    store.accounts = [account({ provider: "icloud", sending: "off" })];
    store.rows = [row({ labels: [{ id: 3, name: "Friends" }] })];
    ipc.listLabels.mockResolvedValue([FRIENDS]);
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
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    const dialog = screen.getByRole("dialog", { name: "Delete the label Friends?" });
    await waitFor(() =>
      expect(within(dialog).queryByText(/stays in iCloud Contacts/)).not.toBeNull(),
    );
    expect(
      within(dialog).getByText(
        `Its list stays in iCloud Contacts for ${ME}, and can come back as a label the next time PM reads all of its contacts unless you turn sending on.`,
      ),
    ).toBeTruthy();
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
