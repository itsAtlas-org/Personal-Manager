// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// P1's ticks (spec 9.2): the Add person dialog's "In Google Contacts" (ticked the first time, then as
// last left; an account select only with more than one account sending), and the vCard import's
// "Also add these N people to Google Contacts" that covers only people with no look-alike and lists
// the rest for review. Neither is drawn when no account is sending. Invented people only.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PeopleImportPreview, PeopleImportResult } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  createPerson: vi.fn(),
  addPeopleToGoogle: vi.fn(),
  addPeopleToIcloud: vi.fn(),
  pickVcardAndPreview: vi.fn(),
  commitVcardImport: vi.fn(),
  discardVcardPreview: vi.fn(),
  getPref: vi.fn(),
  setPref: vi.fn(),
  announceStoredPref: vi.fn(),
}));
/** The encrypted store's `settings` rows the account preference lives in. */
const store = vi.hoisted(() => new Map<string, string>());
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = { ...ipc };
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

import { __resetStoredPrefs, hydrateStoredPrefs } from "../../lib/storedPrefs";
import { ThemeProvider } from "../../theme";
import { ImportVcardDialog } from "./ImportVcardDialog";
import { PersonEditor } from "./PersonEditor";

const ME = "me@example.com";
const OTHER = "other@example.com";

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
beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  store.clear();
  ipc.getPref.mockImplementation(async (key: string) => store.get(key) ?? null);
  ipc.setPref.mockImplementation(async (key: string, value: string) => {
    store.set(key, value);
  });
  ipc.announceStoredPref.mockResolvedValue(undefined);
  __resetStoredPrefs();
  await hydrateStoredPrefs();
  ipc.createPerson.mockResolvedValue(42);
  ipc.addPeopleToGoogle.mockResolvedValue(1);
  ipc.addPeopleToIcloud.mockResolvedValue(1);
  ipc.discardVcardPreview.mockResolvedValue(undefined);
});
afterEach(cleanup);

async function add(accounts: string[], onSaved = vi.fn()) {
  render(
    <ThemeProvider>
      <PersonEditor person={null} onClose={vi.fn()} onSaved={onSaved} googleAccounts={accounts} />
    </ThemeProvider>,
  );
  await act(async () => {});
  fireEvent.change(screen.getByLabelText("Given name"), { target: { value: "Cal" } });
  fireEvent.change(screen.getByLabelText("Family name"), { target: { value: "Placeholder" } });
  return onSaved;
}
const save = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await act(async () => {});
};

describe("the Add person dialog's Google tick", () => {
  it("is ticked the first time, and adds the new person to the account", async () => {
    const onSaved = await add([ME]);
    const tick = screen.getByRole("checkbox", { name: "In Google Contacts" }) as HTMLInputElement;
    expect(tick.checked).toBe(true);
    await save();
    expect(ipc.addPeopleToGoogle).toHaveBeenCalledWith([42], ME);
    expect(onSaved).toHaveBeenCalledWith(42, true);
  });

  it("follows the last choice: unticking it once leaves it unticked next time", async () => {
    await add([ME]);
    fireEvent.click(screen.getByRole("checkbox", { name: "In Google Contacts" }));
    await save();
    expect(ipc.addPeopleToGoogle).not.toHaveBeenCalled();
    cleanup();
    await add([ME]);
    expect(
      (screen.getByRole("checkbox", { name: "In Google Contacts" }) as HTMLInputElement).checked,
    ).toBe(false);
  });

  it("is not drawn when no account is sending, and the person stays standalone", async () => {
    await add([]);
    expect(screen.queryByRole("checkbox", { name: "In Google Contacts" })).toBeNull();
    await save();
    expect(ipc.addPeopleToGoogle).not.toHaveBeenCalled();
  });

  it("is not drawn when editing someone", async () => {
    render(
      <ThemeProvider>
        <PersonEditor
          person={{
            id: 7,
            uid: "7".padStart(32, "0"),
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
          }}
          onClose={vi.fn()}
          onSaved={vi.fn()}
          googleAccounts={[ME]}
        />
      </ThemeProvider>,
    );
    await act(async () => {});
    expect(screen.queryByRole("checkbox", { name: "In Google Contacts" })).toBeNull();
  });

  it("offers an account choice only with more than one, defaulting to the last one used", async () => {
    store.set("contacts_ui", JSON.stringify({ lastAccount: OTHER }));
    __resetStoredPrefs();
    await hydrateStoredPrefs();
    await add([ME, OTHER]);
    const pick = screen.getByRole("combobox", {
      name: "Google account for this person",
    }) as HTMLSelectElement;
    expect(pick.value).toBe(OTHER);
    fireEvent.change(pick, { target: { value: ME } });
    await save();
    expect(ipc.addPeopleToGoogle).toHaveBeenCalledWith([42], ME);
    // The address lives in the encrypted store, never in the webview's plaintext localStorage.
    expect(JSON.parse(store.get("contacts_ui") ?? "{}")).toEqual({ lastAccount: ME });
    expect(localStorage.getItem("pm.contacts.lastAccount")).toBeNull();
    expect(JSON.stringify({ ...localStorage })).not.toContain(ME);
  });

  // An account can stop sending while the dialog is open: its tick must not promise what won't go.
  it("lets go of an account picked in it once that one stops sending", async () => {
    const dialog = (google: string[], apple: string[]) => (
      <ThemeProvider>
        <PersonEditor
          person={null}
          onClose={vi.fn()}
          onSaved={vi.fn()}
          googleAccounts={google}
          icloudAccounts={apple}
        />
      </ThemeProvider>
    );
    const { rerender } = render(dialog([ME, OTHER], [ME, OTHER]));
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("Given name"), { target: { value: "Cal" } });
    for (const name of ["Google account for this person", "iCloud account for this person"]) {
      fireEvent.change(screen.getByRole("combobox", { name }), { target: { value: OTHER } });
    }
    rerender(dialog([ME], []));
    expect(screen.getByRole("checkbox", { name: "In Google Contacts" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "In iCloud Contacts" })).toBeNull();
    await save();
    expect(ipc.addPeopleToGoogle).toHaveBeenCalledWith([42], ME);
    expect(ipc.addPeopleToIcloud).not.toHaveBeenCalled();
  });

  it("adopts the account a pre-release build left in localStorage, and removes that copy", async () => {
    localStorage.setItem("pm.contacts.lastAccount", OTHER);
    __resetStoredPrefs();
    await hydrateStoredPrefs();
    expect(JSON.parse(store.get("contacts_ui") ?? "{}")).toEqual({ lastAccount: OTHER });
    expect(localStorage.getItem("pm.contacts.lastAccount")).toBeNull();
    await add([ME, OTHER]);
    const pick = screen.getByRole("combobox", {
      name: "Google account for this person",
    }) as HTMLSelectElement;
    expect(pick.value).toBe(OTHER);
  });

  it("keeps the person and says so when Google could not be asked", async () => {
    ipc.addPeopleToGoogle.mockRejectedValue("nope");
    const onSaved = await add([ME]);
    await save();
    expect(onSaved).toHaveBeenCalledWith(
      42,
      true,
      "The person was added, but PM couldn't add them to Google Contacts. Switch it on from their record.",
    );
  });
});

function preview(over: Partial<PeopleImportPreview> = {}): PeopleImportPreview {
  return {
    preview_id: "prev-1",
    file_name: "friends.vcf",
    people: 8,
    already: 2,
    from_trash: 0,
    look_alike: 3,
    no_name: 0,
    repeated: 0,
    photos: 0,
    photos_left: 0,
    complete: true,
    warnings: [],
    ignored: [],
    ...over,
  };
}
const result = (over: Partial<PeopleImportResult> = {}): PeopleImportResult => ({
  added: 6,
  updated: 0,
  unchanged: 2,
  restored: [],
  kept: [],
  review: 3,
  google_ids: [11, 12, 13],
  google_review: 3,
  ...over,
});

async function importing(
  accounts: string[],
  over: Partial<PeopleImportPreview> = {},
  apple: string[] = [],
) {
  ipc.pickVcardAndPreview.mockResolvedValue(preview(over));
  ipc.commitVcardImport.mockResolvedValue(result());
  render(
    <ThemeProvider>
      <ImportVcardDialog
        labels={[]}
        onClose={vi.fn()}
        onReview={vi.fn()}
        googleAccounts={accounts}
        icloudAccounts={apple}
        labelProviders={[
          ...(accounts.length > 0 ? ["google"] : []),
          ...(apple.length > 0 ? ["icloud"] : []),
        ]}
      />
    </ThemeProvider>,
  );
  await act(async () => {});
}

const APPLE = "ramit@example.org";

describe("the iCloud ticks", () => {
  async function addBoth() {
    const onSaved = vi.fn();
    render(
      <ThemeProvider>
        <PersonEditor
          person={null}
          onClose={vi.fn()}
          onSaved={onSaved}
          googleAccounts={[ME]}
          icloudAccounts={[APPLE]}
        />
      </ThemeProvider>,
    );
    await act(async () => {});
    fireEvent.change(screen.getByLabelText("Given name"), { target: { value: "Cal" } });
    return onSaved;
  }
  const tick = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;

  it("adds a new person to each account that is ticked", async () => {
    await addBoth();
    expect(tick("In iCloud Contacts").checked).toBe(true);
    await save();
    expect(ipc.addPeopleToGoogle).toHaveBeenCalledWith([42], ME);
    expect(ipc.addPeopleToIcloud).toHaveBeenCalledWith([42], APPLE);
    expect(JSON.parse(store.get("contacts_ui") ?? "{}")).toEqual({
      lastAccount: ME,
      lastIcloudAccount: APPLE,
    });
    expect(JSON.stringify({ ...localStorage })).not.toContain(APPLE);
  });

  it("remembers each tick apart, and says only what stays unsent", async () => {
    await addBoth();
    fireEvent.click(tick("In iCloud Contacts"));
    expect(screen.getByText("Nothing about them is sent to iCloud.")).toBeTruthy();
    fireEvent.click(tick("In Google Contacts"));
    expect(
      screen.getByText("They stay in PM only: nothing about them is sent to iCloud."),
    ).toBeTruthy();
    fireEvent.click(tick("In Google Contacts"));
    await save();
    expect(ipc.addPeopleToIcloud).not.toHaveBeenCalled();
    cleanup();
    await addBoth();
    expect(tick("In Google Contacts").checked).toBe(true);
    expect(tick("In iCloud Contacts").checked).toBe(false);
  });

  it("names the address book that could not be asked", async () => {
    ipc.addPeopleToIcloud.mockRejectedValue("nope");
    const onSaved = await addBoth();
    await save();
    expect(onSaved).toHaveBeenCalledWith(
      42,
      true,
      "The person was added, but PM couldn't add them to iCloud Contacts. Switch it on from their record.",
    );
  });

  it("offers an import's new people to iCloud beside Google, each unticked", async () => {
    await importing([ME], {}, [APPLE]);
    const apple = tick(`Also add these 3 people to iCloud Contacts (${APPLE})`);
    expect(apple.checked).toBe(false);
    expect(tick(`Also add these 3 people to Google Contacts (${ME})`).checked).toBe(false);
    expect(screen.getByText(/Review before adding to Google and iCloud: 3 people/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Label everyone imported:" }));
    expect(
      screen.getByText(
        "A label on synced people also appears in Google Contacts and iCloud Contacts.",
      ),
    ).toBeTruthy();
    fireEvent.click(apple);
    fireEvent.click(screen.getByRole("checkbox", { name: "Label everyone imported:" }));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await act(async () => {});
    expect(ipc.addPeopleToIcloud).toHaveBeenCalledWith([11, 12, 13], APPLE);
    expect(ipc.addPeopleToGoogle).not.toHaveBeenCalled();
    expect(
      screen.getByText(new RegExp(`Added 1 person to iCloud Contacts \\(${APPLE}\\)`)),
    ).toBeTruthy();
    expect(screen.getByText("Review before adding to iCloud: 3 people")).toBeTruthy();
  });
});

describe("the import's Google tick", () => {
  it("offers to add only people with no look-alike, and lists the others for review", async () => {
    await importing([ME]);
    const tick = screen.getByRole("checkbox", {
      name: `Also add these 3 people to Google Contacts (${ME})`,
    }) as HTMLInputElement;
    // Imported people start with no Google row: the user ticks it.
    expect(tick.checked).toBe(false);
    expect(screen.getByText(/Review before adding to Google: 3 people/)).toBeTruthy();
  });

  it("says the number is the most it adds, and draws no tick when there is nobody to add", async () => {
    await importing([ME]);
    expect(screen.getByText(/That is the most PM adds/)).toBeTruthy();
    cleanup();
    // Everyone is already in PM or looks like someone who is: nothing to offer.
    await importing([ME], { people: 5, already: 2, look_alike: 3 });
    expect(screen.queryByRole("checkbox", { name: /Also add/ })).toBeNull();
    expect(screen.queryByText(/That is the most PM adds/)).toBeNull();
  });

  it("adds exactly the ids the import named, once it has imported", async () => {
    await importing([ME]);
    fireEvent.click(screen.getByRole("checkbox", { name: /Also add these 3 people/ }));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await act(async () => {});
    expect(ipc.addPeopleToGoogle).toHaveBeenCalledWith([11, 12, 13], ME);
    expect(
      screen.getByText(new RegExp(`Added 1 person to Google Contacts \\(${ME}\\)`)),
    ).toBeTruthy();
    expect(screen.getByText("Review before adding to Google: 3 people")).toBeTruthy();
  });

  it("adds nobody to Google when the box is left unticked", async () => {
    await importing([ME]);
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await act(async () => {});
    expect(ipc.addPeopleToGoogle).not.toHaveBeenCalled();
    expect(screen.queryByText(/Review before adding to Google/)).toBeNull();
  });

  it("is not drawn when no account is sending", async () => {
    await importing([]);
    expect(screen.queryByRole("checkbox", { name: /Also add these/ })).toBeNull();
  });

  it("says a label reaches Google beside the label option, even with nobody to add", async () => {
    // Everyone in the file is already in PM: no tick is offered, yet a label still goes onto people
    // who are already synced, so the sentence belongs to the label option.
    await importing([ME], { people: 5, already: 5, look_alike: 0 });
    expect(screen.queryByRole("checkbox", { name: /Also add/ })).toBeNull();
    expect(screen.queryByText(/appears in Google Contacts/)).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Label everyone imported:" }));
    expect(
      screen.getByText("A label on synced people also appears in Google Contacts."),
    ).toBeTruthy();
    cleanup();
    // With no account sending nothing reaches Google, so nothing is said.
    await importing([], { people: 5, already: 5, look_alike: 0 });
    fireEvent.click(screen.getByRole("checkbox", { name: "Label everyone imported:" }));
    expect(screen.queryByText(/appears in Google Contacts/)).toBeNull();
  });

  it("keeps the import and says so when Google could not be asked", async () => {
    ipc.addPeopleToGoogle.mockRejectedValue("nope");
    await importing([ME]);
    fireEvent.click(screen.getByRole("checkbox", { name: /Also add these 3 people/ }));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await act(async () => {});
    const done = screen.getByRole("dialog", { name: "Import finished" });
    expect(within(done).getByText(/PM couldn't add them to Google Contacts/)).toBeTruthy();
  });

  // A tick is a yes for the account it named, not for whichever takes its place.
  it("lets go of a ticked account that stops sending, and ticks no other for it", async () => {
    ipc.pickVcardAndPreview.mockResolvedValue(preview());
    ipc.commitVcardImport.mockResolvedValue(result());
    const dialog = (accounts: string[]) => (
      <ThemeProvider>
        <ImportVcardDialog
          labels={[]}
          onClose={vi.fn()}
          onReview={vi.fn()}
          googleAccounts={accounts}
        />
      </ThemeProvider>
    );
    const { rerender } = render(dialog([ME, OTHER]));
    await act(async () => {});
    const tick = () =>
      screen.getByRole<HTMLInputElement>("checkbox", { name: /Also add these 3 people/ });
    fireEvent.click(tick());
    fireEvent.change(screen.getByRole("combobox", { name: "Google account for these people" }), {
      target: { value: OTHER },
    });
    expect(tick().checked).toBe(true);
    rerender(dialog([ME]));
    expect(tick().closest("label")?.textContent).toContain(ME);
    expect(tick().checked).toBe(false);
    rerender(dialog([]));
    expect(screen.queryByRole("checkbox", { name: /Also add/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await act(async () => {});
    expect(ipc.addPeopleToGoogle).not.toHaveBeenCalled();
  });

  it("names the account choice when there are two", async () => {
    await importing([ME, OTHER]);
    const pick = screen.getByRole("combobox", {
      name: "Google account for these people",
    }) as HTMLSelectElement;
    fireEvent.click(screen.getByRole("checkbox", { name: /Also add these 3 people/ }));
    fireEvent.change(pick, { target: { value: OTHER } });
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await act(async () => {});
    expect(ipc.addPeopleToGoogle).toHaveBeenCalledWith([11, 12, 13], OTHER);
  });
});
