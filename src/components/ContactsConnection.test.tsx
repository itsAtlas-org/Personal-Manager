// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Connectors > Google > Contacts (spec 7.2, 9.4): how each linked account is used, the
// sending switch and the question before it turns on, the status lines that are never folded, and
// the account menu with its two confirms. Every Google call is a stub: no real account, no network.
// Times and dates are built from the instant given, so each test passes at any hour and zone.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContactsAccount, ContactsSyncStatus, ContactsWaitingChanges } from "../lib/types";

const ipc = vi.hoisted(() => ({
  contactsGoogleStatus: vi.fn(),
  contactsSyncStatus: vi.fn(),
  listContactsChangesToCheck: vi.fn(),
  contactsWaitingChanges: vi.fn(),
  linkGoogleContacts: vi.fn(),
  askContactsSendingConsent: vi.fn(),
  pauseContactsSending: vi.fn(),
  switchContactsToCopyOnce: vi.fn(),
  stopContactsSyncing: vi.fn(),
  forgetContactsLinks: vi.fn(),
  syncContactsNow: vi.fn(),
  pauseContactsSyncing: vi.fn(),
  chooseContactsLists: vi.fn(),
}));
vi.mock("../lib/ipc", () => {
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

import { ThemeProvider } from "../theme";
import { ContactsConnection } from "./ContactsConnection";
import { ConnectorSummaryContext, type ConnectorSummary } from "./connectorSummary";
import { formatClockIso, formatDateFull as fullDate } from "../lib/format";

const ME = "me@example.com";
const AT = "2026-11-26T09:14:00Z";

const account = (over: Partial<ContactsAccount> = {}): ContactsAccount => ({
  provider: "google",
  email: ME,
  mode: "live",
  signed_in: true,
  needs_reconnect: false,
  sending: "off",
  links: 3,
  label_links: 0,
  paused_since: null,
  lists: { mode: "keep", copied: null },
  ...over,
});

const status = (over: Partial<ContactsSyncStatus> = {}): ContactsSyncStatus => ({
  provider: "google",
  account: ME,
  mode: "live",
  last_synced_at: AT,
  signed_out: false,
  changes_to_check: 0,
  skipped: 0,
  skipped_lists: 0,
  offline: false,
  backing_off: false,
  syncing: false,
  error: null,
  paused_since: null,
  ...over,
});

const waiting = (over: Partial<ContactsWaitingChanges> = {}): ContactsWaitingChanges => ({
  changes: 0,
  deletes: 0,
  labels_renamed: 0,
  labels_deleted: 0,
  lists_new: 0,
  ...over,
});

async function show(
  accounts: ContactsAccount[],
  statuses: ContactsSyncStatus[] = accounts.map((a) => status({ account: a.email, mode: a.mode })),
  props: Partial<React.ComponentProps<typeof ContactsConnection>> = {},
) {
  ipc.contactsGoogleStatus.mockResolvedValue(accounts);
  ipc.contactsSyncStatus.mockResolvedValue(statuses);
  render(
    <ThemeProvider>
      <ContactsConnection configured {...props} />
    </ThemeProvider>,
  );
  await act(async () => {});
}

beforeEach(() => {
  vi.clearAllMocks();
  ipc.listContactsChangesToCheck.mockResolvedValue([]);
  ipc.contactsWaitingChanges.mockResolvedValue(waiting());
  ipc.linkGoogleContacts.mockResolvedValue({ account: account(), sending_turned_off: false });
  ipc.askContactsSendingConsent.mockResolvedValue(account({ sending: "on" }));
  ipc.pauseContactsSending.mockResolvedValue(account({ sending: "paused" }));
  ipc.switchContactsToCopyOnce.mockResolvedValue({ kept_for: [], calendar_write: false });
  ipc.stopContactsSyncing.mockResolvedValue({ kept_for: [], calendar_write: false });
  ipc.forgetContactsLinks.mockResolvedValue({
    disconnect: { kept_for: [], calendar_write: false },
    forgotten: { people: 3, labels: 0 },
  });
  ipc.syncContactsNow.mockResolvedValue([]);
  ipc.pauseContactsSyncing.mockResolvedValue(account());
  ipc.chooseContactsLists.mockResolvedValue(account());
});
afterEach(cleanup);

/** The first account's block: the "link the next account" choice has radios of the same names. */
const inAccount = () => within(screen.getAllByRole("listitem")[0]);

const menu = async (email = ME) => {
  fireEvent.click(screen.getByRole("button", { name: `Actions for ${email}` }));
  await act(async () => {});
};

describe("an account that keeps in sync", () => {
  it("shows its status line, both modes and the sending switch with its consent note", async () => {
    await show([account()]);
    expect(screen.getByText(`Synced ${formatClockIso(AT)}`)).toBeTruthy();
    const keep = inAccount().getByRole("radio", { name: /Keep in sync/ }) as HTMLInputElement;
    expect(keep.checked).toBe(true);
    expect(
      (inAccount().getByRole("radio", { name: /Copy once/ }) as HTMLInputElement).checked,
    ).toBe(false);
    const sw = screen.getByRole("switch", { name: "Send my PM changes to Google" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("Off")).toBeTruthy();
    // The consent note is not folded away: it is on the page without opening anything.
    expect(
      screen.getByText(/see, edit, download and permanently delete your contacts/),
    ).toBeTruthy();
  });

  it("says offline with the last time, and how many changes wait", async () => {
    await show([account()], [status({ offline: true, changes_to_check: 3 })]);
    expect(screen.getByText(`Offline, last synced ${formatClockIso(AT)}`)).toBeTruthy();
    expect(screen.getByText("3 changes to check")).toBeTruthy();
  });

  it("asks Google for the extra permission when sending is turned on with nothing waiting", async () => {
    await show([account()]);
    fireEvent.click(screen.getByRole("switch", { name: "Send my PM changes to Google" }));
    await act(async () => {});
    expect(ipc.contactsWaitingChanges).toHaveBeenCalledWith("google", ME);
    expect(ipc.askContactsSendingConsent).toHaveBeenCalledWith(ME);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks first when changes wait, naming the account and counting the deletes", async () => {
    ipc.contactsWaitingChanges.mockResolvedValue(waiting({ changes: 12, deletes: 2 }));
    await show([account()]);
    fireEvent.click(screen.getByRole("switch", { name: "Send my PM changes to Google" }));
    await act(async () => {});
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByText(
        `12 people have changes PM hasn't sent to ${ME} yet. You also asked PM to delete 2 contacts from Google. Send them now?`,
      ),
    ).toBeTruthy();
    // Nothing went to Google, and nothing is asked of Google, until the answer is yes.
    expect(ipc.askContactsSendingConsent).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await act(async () => {});
    expect(ipc.askContactsSendingConsent).not.toHaveBeenCalled();
    expect(ipc.pauseContactsSending).not.toHaveBeenCalled();
  });

  it("turns it on after the question is answered yes", async () => {
    ipc.contactsWaitingChanges.mockResolvedValue(waiting({ changes: 1 }));
    await show([account()]);
    fireEvent.click(screen.getByRole("switch", { name: "Send my PM changes to Google" }));
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Send them now" }));
    await act(async () => {});
    expect(ipc.askContactsSendingConsent).toHaveBeenCalledWith(ME);
  });

  it("says it stays read-only when the edit box was left unticked", async () => {
    ipc.askContactsSendingConsent.mockResolvedValue(account({ sending: "off" }));
    await show([account()]);
    fireEvent.click(screen.getByRole("switch", { name: "Send my PM changes to Google" }));
    await act(async () => {});
    expect(screen.getByText(/that box was left unticked/)).toBeTruthy();
  });

  it("pauses and resumes without asking Google again", async () => {
    await show([account({ sending: "on" })]);
    // The Sync switch reads On too.
    expect(screen.getAllByText("On")).toHaveLength(2);
    fireEvent.click(screen.getByRole("switch", { name: "Send my PM changes to Google" }));
    await act(async () => {});
    expect(ipc.pauseContactsSending).toHaveBeenCalledWith(ME, true);
    cleanup();
    vi.clearAllMocks();
    ipc.contactsWaitingChanges.mockResolvedValue(waiting());
    ipc.pauseContactsSending.mockResolvedValue(account({ sending: "on" }));
    ipc.listContactsChangesToCheck.mockResolvedValue([]);
    await show([account({ sending: "paused" })]);
    expect(screen.getByText("Paused")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Send my PM changes to Google" }));
    await act(async () => {});
    expect(ipc.pauseContactsSending).toHaveBeenCalledWith(ME, false);
    expect(ipc.askContactsSendingConsent).not.toHaveBeenCalled();
  });

  it("offers to ask Google again when its permission is gone", async () => {
    await show([account({ sending: "needs_consent" })]);
    expect(screen.getByText("Needs Google's permission again")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Ask Google again/ }));
    await act(async () => {});
    expect(ipc.askContactsSendingConsent).toHaveBeenCalledWith(ME);
  });

  it("switches to Copy once without signing in, and back by linking again", async () => {
    await show([account()]);
    // A syncing account holds its sign-in, so neither radio opens Google.
    expect(inAccount().queryByText("Opens Google to sign in again.")).toBeNull();
    fireEvent.click(inAccount().getByRole("radio", { name: /Copy once/ }));
    await act(async () => {});
    expect(ipc.switchContactsToCopyOnce).toHaveBeenCalledWith(ME);
    cleanup();
    await show([account({ mode: "once" })]);
    fireEvent.click(inAccount().getByRole("radio", { name: /Keep in sync/ }));
    await act(async () => {});
    expect(ipc.linkGoogleContacts).toHaveBeenCalledWith("live", ME);
  });

  // The radio opens Google's sign-in in the browser by itself: it says so before the click, and
  // says it is waiting while the browser is open.
  it("says Keep in sync opens Google on a copied-once account, and waits visibly", async () => {
    await show([account({ mode: "once" })]);
    const keep = inAccount().getByRole("radio", { name: /Keep in sync/ });
    expect(inAccount().getByText("Opens Google to sign in again.")).toBeTruthy();
    let finish: (v: unknown) => void = () => {};
    ipc.linkGoogleContacts.mockReturnValueOnce(new Promise((r) => (finish = r)));
    fireEvent.click(keep);
    await act(async () => {});
    expect(inAccount().getByText("Waiting for Google…")).toBeTruthy();
    expect(inAccount().queryByText("Opens Google to sign in again.")).toBeNull();
    await act(async () => finish({ account: account(), sending_turned_off: false }));
  });

  // Copy again waits on the same sign-in, and it is not a switch to Keep in sync.
  it("does not say it is waiting under Keep in sync when Copy again opened Google", async () => {
    await show([account({ mode: "once" })]);
    let finish: (v: unknown) => void = () => {};
    ipc.linkGoogleContacts.mockReturnValueOnce(new Promise((r) => (finish = r)));
    await menu();
    fireEvent.click(screen.getByRole("button", { name: "Copy again" }));
    await act(async () => {});
    expect(ipc.linkGoogleContacts).toHaveBeenCalledWith("once", ME);
    expect(inAccount().queryByText("Waiting for Google…")).toBeNull();
    expect(inAccount().getByText("Opens Google to sign in again.")).toBeTruthy();
    await act(async () =>
      finish({ account: account({ mode: "once" }), sending_turned_off: false }),
    );
  });

  it("promises no sign-in under a choice that cannot be made yet", async () => {
    await show([account({ mode: "once" })], undefined, { configured: false });
    expect(inAccount().getByRole("radio", { name: /Keep in sync/ })).toHaveProperty(
      "disabled",
      true,
    );
    expect(inAccount().queryByText("Opens Google to sign in again.")).toBeNull();
  });
});

describe("an account copied once", () => {
  it("shows the copy date, offers no sending switch, and Copy again signs in once more", async () => {
    await show([account({ mode: "once" })]);
    expect(screen.getByText(`Copied on ${fullDate(AT)}`)).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Send my PM changes to Google" })).toBeNull();
    await menu();
    fireEvent.click(screen.getByRole("button", { name: "Copy again" }));
    await act(async () => {});
    expect(ipc.linkGoogleContacts).toHaveBeenCalledWith("once", ME);
  });
});

describe("an account Google signed out", () => {
  it("says so in full, never folded, and Reconnect links the same account in its mode", async () => {
    await show([account()], [status({ signed_out: true })]);
    expect(
      screen.getByText(
        `Google signed PM out of Contacts for ${ME}. Reconnect to keep syncing. Your people are safe in PM.`,
      ),
    ).toBeTruthy();
    // Nothing is sent while it is signed out.
    expect(
      (screen.getByRole("switch", { name: "Send my PM changes to Google" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await act(async () => {});
    expect(ipc.linkGoogleContacts).toHaveBeenCalledWith("live", ME);
  });

  it("says when connecting again gave reading only, which turned sending off", async () => {
    ipc.linkGoogleContacts.mockResolvedValue({
      account: account(),
      sending_turned_off: true,
    });
    await show([account({ needs_reconnect: true, signed_in: false })]);
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await act(async () => {});
    expect(
      screen.getByText(
        "Connecting again gave PM reading only, so sending your changes to Google is off. Turn it on again to send them.",
      ),
    ).toBeTruthy();
  });
});

describe("the account menu", () => {
  it("asks one question for Remove…, keeping each person's link unless told otherwise", async () => {
    await show([account()]);
    await menu();
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(`Remove ${ME} from People?`)).toBeTruthy();
    expect(
      within(dialog).getByText(
        `PM stops syncing ${ME} and lets go of its sign-in. Google's permission is revoked if nothing else in PM uses it. Your people stay in PM with everything PM holds on them, and Google keeps its copy, photos included.`,
      ),
    ).toBeTruthy();
    const keep = within(dialog).getByRole("radio", { name: /Keep each person.s link/ });
    expect((keep as HTMLInputElement).checked).toBe(true);
    // Cancel leaves everything alone.
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await act(async () => {});
    expect(ipc.stopContactsSyncing).not.toHaveBeenCalled();

    await menu();
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await act(async () => {});
    expect(ipc.stopContactsSyncing).toHaveBeenCalledWith(ME);
    expect(ipc.forgetContactsLinks).not.toHaveBeenCalled();
  });

  it("forgets the links too only when that answer is chosen", async () => {
    await show([account()]);
    await menu();
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    fireEvent.click(screen.getByRole("radio", { name: /Forget the links too/ }));
    expect(screen.getByRole("dialog").textContent).toContain("A delete still waiting is dropped.");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await act(async () => {});
    expect(ipc.forgetContactsLinks).toHaveBeenCalledWith(ME);
    expect(ipc.stopContactsSyncing).not.toHaveBeenCalled();
  });

  it("offers only forgetting on an account that isn't syncing", async () => {
    await show(
      [account({ mode: null, signed_in: false })],
      [status({ mode: null, last_synced_at: null })],
    );
    await menu();
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByRole("radio", { name: /Keep each person.s link/ })).toBeNull();
    // The one choice there is adds to nothing: not "Forget the links too".
    expect(
      within(dialog).getByRole("radio", { name: /^Forget the linksThe account/ }),
    ).toBeTruthy();
    expect(dialog.textContent).not.toContain("sign-in");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await act(async () => {});
    expect(ipc.forgetContactsLinks).toHaveBeenCalledWith(ME);
  });

  it("offers an account with only kept links a way to link again", async () => {
    await show(
      [account({ mode: null, signed_in: false, sending: "off" })],
      [status({ mode: null, last_synced_at: null })],
    );
    expect(screen.getByText(/3 people stay linked to their Google contacts/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Link again" }));
    await act(async () => {});
    expect(ipc.linkGoogleContacts).toHaveBeenCalledWith("once", ME);
  });
});

describe("linking a new account", () => {
  it("links in the mode chosen beside the button, Copy once to begin with", async () => {
    await show([]);
    expect(screen.getByRole("button", { name: "Link a Google account" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Link a Google account" }));
    await act(async () => {});
    expect(ipc.linkGoogleContacts).toHaveBeenLastCalledWith(
      "once",
      undefined,
      undefined,
      undefined,
      true,
    );
    fireEvent.click(screen.getByRole("radio", { name: /Keep in sync/ }));
    fireEvent.click(screen.getByRole("button", { name: "Link a Google account" }));
    await act(async () => {});
    expect(ipc.linkGoogleContacts).toHaveBeenLastCalledWith(
      "live",
      undefined,
      undefined,
      undefined,
      true,
    );
  });

  // The one contacts read covers every provider; an Apple account (even at the same address) is
  // drawn in Apple's own block, never here, and doesn't make this one say "Link another account".
  it("leaves Apple's accounts to Apple's block", async () => {
    const apple = account({ provider: "icloud", email: "ramit@example.org" });
    await show([apple], [status({ provider: "icloud", account: "ramit@example.org" })]);
    expect(screen.queryByText("ramit@example.org")).toBeNull();
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.getByRole("button", { name: "Link a Google account" })).toBeTruthy();
    cleanup();
    await show([account(), account({ provider: "icloud" })]);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: `Actions for ${ME}` })).toHaveLength(1);
  });

  it("points at the sign-in set-up when there is no Google client yet", async () => {
    await show([], [], { configured: false });
    expect(screen.getByText(/to link your contacts/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Link a Google account" })).toBeNull();
  });
});

describe("when Google's People API is off", () => {
  it("links to the page that turns it on, from an account's last pass", async () => {
    await show(
      [account()],
      [
        status({
          error:
            "Google's People API isn't turned on for your project. Turn it on at https://console.cloud.google.com/apis/library/people.googleapis.com?project=demo",
        }),
      ],
    );
    const link = screen.getByRole("link", { name: "Turn on the Google People API" });
    expect(link.getAttribute("href")).toMatch(/^https:\/\/console\.cloud\.google\.com\//);
    // The account is linked and Sync now exists, so that is what the note points at.
    expect(screen.getByText(/Your Google account is linked, but the/)).toBeTruthy();
    expect(screen.getByText(/then\s+Sync now\./)).toBeTruthy();
  });

  it("does not say an account is linked when the link itself was refused", async () => {
    ipc.linkGoogleContacts.mockRejectedValue(
      "Google's People API isn't turned on for your Google Cloud project, so Contacts can't reach Google yet. Turn it on at https://console.cloud.google.com/apis/library/people.googleapis.com, wait a minute, then try again.",
    );
    await show([]);
    fireEvent.click(screen.getByRole("button", { name: "Link a Google account" }));
    await act(async () => {});
    expect(screen.getByRole("link", { name: "Turn on the Google People API" })).toBeTruthy();
    expect(screen.queryByText(/is linked, but/)).toBeNull();
    expect(screen.getByText(/couldn't link your Google account yet/)).toBeTruthy();
    expect(screen.getByText(/then\s+link again\./)).toBeTruthy();
    expect(screen.queryByText(/Sync now/)).toBeNull();
  });
});

describe("a pass that changes nothing", () => {
  it("reads the status again while an account is syncing, so Syncing… does not stick", async () => {
    vi.useFakeTimers();
    try {
      // The read right after a link catches the first pass mid-run, and the pass ends with no change,
      // so the backend announces nothing: the next read is the only way the line learns of it.
      ipc.contactsGoogleStatus.mockResolvedValue([account()]);
      ipc.contactsSyncStatus
        .mockResolvedValueOnce([status({ syncing: true, last_synced_at: null })])
        .mockResolvedValue([status()]);
      render(
        <ThemeProvider>
          <ContactsConnection configured />
        </ThemeProvider>,
      );
      await act(async () => {});
      expect(screen.getByText("Syncing…", { selector: "p" })).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2500);
      });
      expect(screen.getByText(`Synced ${formatClockIso(AT)}`)).toBeTruthy();
      // Nothing is syncing now, so nothing reads again.
      const reads = ipc.contactsSyncStatus.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(ipc.contactsSyncStatus.mock.calls.length).toBe(reads);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads twice more after a link, so a pass the first read missed still shows, and then stops", async () => {
    vi.useFakeTimers();
    try {
      // The read right after the link lands before the pass has started (not syncing, nothing
      // synced), the pass then ends with no change and announces nothing.
      ipc.contactsGoogleStatus.mockResolvedValueOnce([]).mockResolvedValue([account()]);
      ipc.contactsSyncStatus
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([status({ last_synced_at: null })])
        .mockResolvedValue([status()]);
      render(
        <ThemeProvider>
          <ContactsConnection configured />
        </ThemeProvider>,
      );
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: "Link a Google account" }));
      await act(async () => {});
      expect(screen.queryByText(`Synced ${formatClockIso(AT)}`)).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3500);
      });
      expect(screen.getByText(`Synced ${formatClockIso(AT)}`)).toBeTruthy();
      // The second extra read, and nothing after it.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7000);
      });
      const reads = ipc.contactsSyncStatus.mock.calls.length;
      expect(reads).toBe(4); // mount, the link's own, +3 s, +10 s
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(ipc.contactsSyncStatus.mock.calls.length).toBe(reads);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not read after the screen is gone", async () => {
    vi.useFakeTimers();
    try {
      ipc.contactsGoogleStatus.mockResolvedValue([]);
      ipc.contactsSyncStatus.mockResolvedValue([]);
      render(
        <ThemeProvider>
          <ContactsConnection configured />
        </ThemeProvider>,
      );
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: "Link a Google account" }));
      await act(async () => {});
      const reads = ipc.contactsSyncStatus.mock.calls.length;
      cleanup();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(ipc.contactsSyncStatus.mock.calls.length).toBe(reads);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("forgetting an account's links", () => {
  it("counts links, not people", async () => {
    ipc.forgetContactsLinks.mockResolvedValue({
      disconnect: { kept_for: [], calendar_write: false },
      forgotten: { people: 5, labels: 1 },
    });
    await show([account()]);
    await menu();
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    fireEvent.click(screen.getByRole("radio", { name: /Forget the links too/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await act(async () => {});
    expect(
      screen.getByText(`PM forgot 5 links to Google contacts for ${ME}. Nobody was deleted.`),
    ).toBeTruthy();
  });
});

const PAUSED = "2026-12-18T12:00:00Z";
const syncSwitch = () => screen.getByRole("switch", { name: "Sync" });

describe("the Sync switch", () => {
  it("pauses a Keep in sync account", async () => {
    await show([account()]);
    expect(syncSwitch().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(syncSwitch());
    await act(async () => {});
    expect(ipc.pauseContactsSyncing).toHaveBeenCalledWith("google", ME, true);
  });

  it("says since when, hides Sync now and holds the sending switch", async () => {
    await show([account({ paused_since: PAUSED, sending: "on" })]);
    expect(
      screen.getByText(
        `Paused since ${fullDate(PAUSED)}. Nothing is read or sent. Your people stay in PM.`,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sync now" })).toBeNull();
    const send = screen.getByRole("switch", { name: "Send my PM changes to Google" });
    expect(send.getAttribute("aria-checked")).toBe("true");
    expect(send).toHaveProperty("disabled", true);
    expect(screen.getByText("Nothing is sent while Sync is paused.")).toBeTruthy();
  });

  it("turns back on at once when nothing waits", async () => {
    await show([account({ paused_since: PAUSED, sending: "on" })]);
    fireEvent.click(syncSwitch());
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(ipc.pauseContactsSyncing).toHaveBeenCalledWith("google", ME, false, false);
  });

  it.each([
    ["Send them now", false],
    ["Not now", true],
  ])("asks first when changes wait: %s", async (answer, holdSending) => {
    ipc.contactsWaitingChanges.mockResolvedValue(waiting({ changes: 2 }));
    await show([account({ paused_since: PAUSED, sending: "on" })]);
    fireEvent.click(syncSwitch());
    await act(async () => {});
    expect(screen.getByRole("dialog").textContent).toContain(
      `2 people have changes PM hasn't sent to ${ME} yet. Send them now? “Not now” turns Sync back on and leaves sending Paused.`,
    );
    expect(ipc.contactsWaitingChanges).toHaveBeenCalledWith("google", ME, false);
    expect(ipc.pauseContactsSyncing).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: answer }));
    await act(async () => {});
    expect(ipc.pauseContactsSyncing).toHaveBeenCalledWith("google", ME, false, holdSending);
  });

  it("does not ask when sending is off, and is not offered to a copied account", async () => {
    ipc.contactsWaitingChanges.mockResolvedValue(waiting({ changes: 2 }));
    await show([account({ paused_since: PAUSED })]);
    fireEvent.click(syncSwitch());
    await act(async () => {});
    expect(ipc.contactsWaitingChanges).not.toHaveBeenCalled();
    cleanup();
    await show([account({ mode: "once", signed_in: false })]);
    expect(screen.queryByRole("switch", { name: "Sync" })).toBeNull();
  });

  it("waits for Reconnect", async () => {
    await show([account({ needs_reconnect: true })]);
    expect(syncSwitch()).toHaveProperty("disabled", true);
  });
});

describe("the Lists choice", () => {
  const lists = () => within(screen.getByRole("group", { name: "Lists" }));

  it("starts on keeping them in sync and sends the choice", async () => {
    await show([account()]);
    const keep = lists().getByRole("radio", { name: /Keep lists in sync/ });
    expect((keep as HTMLInputElement).checked).toBe(true);
    fireEvent.click(lists().getByRole("radio", { name: /Leave lists alone/ }));
    await act(async () => {});
    expect(ipc.chooseContactsLists).toHaveBeenCalledWith("google", ME, "off", false);
    expect(ipc.contactsWaitingChanges).not.toHaveBeenCalled();
  });

  // An arrow key chooses the radio it lands on: copying must not be on the way to another choice.
  it("puts the choice that starts a copy last", async () => {
    await show([account()]);
    const radios = lists().getAllByRole("radio");
    expect(radios.map((r) => r.id.split("-").pop())).toEqual(["keep", "off", "once"]);
  });

  it("says when they were copied, and Copy again copies them again, keeping focus", async () => {
    await show([account({ lists: { mode: "once", copied: "2026-12-18" } })]);
    expect(screen.getByText("Lists copied on 18-12-2026")).toBeTruthy();
    ipc.contactsGoogleStatus.mockResolvedValue([
      account({ lists: { mode: "once", copied: null } }),
    ]);
    const again = screen.getByRole("button", { name: "Copy again" });
    again.focus();
    fireEvent.click(again);
    await act(async () => {});
    expect(ipc.chooseContactsLists).toHaveBeenCalledWith("google", ME, "once", false);
    expect(screen.getByText("Not copied yet.")).toBeTruthy();
    // The copy is on its way: the button stays, does nothing more, and still has the focus.
    expect(document.activeElement).toBe(again);
    expect(again).toHaveProperty("disabled", false);
    expect(again.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(again);
    await act(async () => {});
    expect(ipc.chooseContactsLists).toHaveBeenCalledTimes(1);
  });

  const apart = (over: Partial<ContactsAccount> = {}) =>
    account({ sending: "on", lists: { mode: "off", copied: null }, ...over });
  const keepInSync = async () => {
    fireEvent.click(lists().getByRole("radio", { name: /Keep lists in sync/ }));
    await act(async () => {});
  };

  it.each([
    ["Send them now", false],
    ["Not now", true],
  ])("asks before Keep sends label changes: %s", async (answer, holdSending) => {
    ipc.contactsWaitingChanges.mockResolvedValue(waiting({ changes: 3, labels_renamed: 1 }));
    await show([apart()]);
    await keepInSync();
    // Counted for the choice before it is made, which nothing has been told about yet.
    expect(ipc.contactsWaitingChanges).toHaveBeenCalledWith("google", ME, true);
    expect(ipc.chooseContactsLists).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).toContain(
      `3 people have changes PM hasn't sent to ${ME} yet. Labels waiting to change in Google: 1 label renamed. Send them now? “Not now” keeps your lists in sync and leaves sending Paused.`,
    );
    fireEvent.click(screen.getByRole("button", { name: answer }));
    await act(async () => {});
    expect(ipc.chooseContactsLists).toHaveBeenCalledWith("google", ME, "keep", holdSending);
  });

  it("asks nothing when Keep would send nothing now", async () => {
    // Nothing to send; sending is off; Sync is paused, and turning it on asks.
    ipc.contactsWaitingChanges.mockResolvedValue(waiting());
    await show([apart()]);
    await keepInSync();
    expect(ipc.chooseContactsLists).toHaveBeenCalledWith("google", ME, "keep", false);
    ipc.contactsWaitingChanges.mockClear();
    ipc.contactsWaitingChanges.mockResolvedValue(waiting({ changes: 3 }));
    for (const over of [{ sending: "paused" as const }, { paused_since: PAUSED }]) {
      cleanup();
      ipc.chooseContactsLists.mockClear();
      await show([apart(over)]);
      await keepInSync();
      expect(ipc.chooseContactsLists).toHaveBeenCalledWith("google", ME, "keep", false);
    }
    expect(ipc.contactsWaitingChanges).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is two-way on a copied account", async () => {
    await show([account({ mode: "once", signed_in: false })]);
    expect(lists().getAllByRole("radio")).toHaveLength(2);
    fireEvent.click(lists().getByRole("radio", { name: /Leave lists alone/ }));
    await act(async () => {});
    expect(ipc.chooseContactsLists).toHaveBeenCalledWith("google", ME, "off", false);
  });
});

describe("what the shut Google row is told", () => {
  async function told(accounts: ContactsAccount[], statuses: ContactsSyncStatus[]) {
    const report = vi.fn<(key: string, summary: ConnectorSummary) => void>();
    ipc.contactsGoogleStatus.mockResolvedValue(accounts);
    ipc.contactsSyncStatus.mockResolvedValue(statuses);
    render(
      <ThemeProvider>
        <ConnectorSummaryContext.Provider value={report}>
          <ContactsConnection configured />
        </ConnectorSummaryContext.Provider>
      </ThemeProvider>,
    );
    await act(async () => {});
    return report.mock.calls[report.mock.calls.length - 1]![1];
  }

  it("names no account that is kept for its person links alone", async () => {
    expect((await told([account({ mode: null })], [])).names).toEqual([]);
  });

  it("says when sending needs permission again and changes wait to be checked", async () => {
    const summary = await told(
      [account({ sending: "needs_consent" })],
      [status({ changes_to_check: 2 })],
    );
    expect(summary.attention).toContain("Sending contact changes needs your permission again");
    expect(summary.attention).toContain("Contact changes are waiting for you to check");
  });
});
