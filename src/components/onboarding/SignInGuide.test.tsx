// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Linking accounts from setup. What matters most: a guide asks only for what is left to do, a sign-in is
// never started by walking past it, and an account already linked is never connected again (that would turn
// off editing or sending): each sign-in says that it adds one. The mock is Tauri's `invoke`, holding a small backend.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { world } = vi.hoisted(() => ({
  world: {
    calls: [] as { cmd: string; args: Record<string, unknown> }[],
    google: false,
    microsoft: false,
    owner: true,
    calendars: [] as { id: string; email: string; state: string }[],
    contacts: [] as Record<string, unknown>[],
    statuses: [] as Record<string, unknown>[],
    apples: [] as Record<string, unknown>[],
    drive: [] as Record<string, unknown>[],
    mail: [] as Record<string, unknown>[],
    /** The Google accounts signed in with, one after the other. */
    people: ["sam@example.com"],
    listeners: {} as Record<string, (event: object) => void>,
    /** What a command fails with, the next time it is called. */
    fail: {} as Record<string, string>,
    /** Commands that fail each time. */
    broken: [] as string[],
    /** What the held Apple password is good for. */
    applePassword: "good" as "good" | "refused",
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: (cmd: string, args: Record<string, unknown> = {}) => {
    world.calls.push({ cmd, args });
    if (world.fail[cmd]) {
      const why = world.fail[cmd];
      delete world.fail[cmd];
      return Promise.reject(why);
    }
    if (world.broken.includes(cmd)) return Promise.reject("The store is busy.");
    const person = (provider: string, email: string, mode: unknown) => ({
      provider,
      email,
      mode,
      signed_in: true,
      needs_reconnect: false,
      sending: "off",
    });
    const mailbox = (provider: string, address: string) => ({
      source_id: `${provider}:${address}`,
      provider,
      owner: address,
      address,
      folders: [],
      last_synced_at: null,
      needs_reconnect: false,
      live: { reading: true, more: true, offline: false, error: null },
    });
    const apple = (part: Record<string, unknown>) => {
      const id = args.appleId as string;
      const row = world.apples.find((a) => a.apple_id === id) ?? {
        apple_id: id,
        contacts: false,
        calendar: false,
        has_password: true,
        needs_reconnect: false,
      };
      const now = { ...row, ...part, has_password: true };
      world.apples = [...world.apples.filter((a) => a.apple_id !== id), now];
      if (part.calendar) world.calendars.push({ id: `icloudcal:${id}`, email: id, state: "ok" });
      if (part.contacts) world.contacts.push(person("icloud", id, args.mode));
      if (part.mail) world.mail.push(mailbox("icloud", id));
      return { apple: now, contacts: null };
    };
    const answers: Record<string, () => unknown> = {
      language_options: () => ({ selected: "bge", current: "bge", options: [] }),
      vault_status: () => ({
        mode: "device",
        markdown_encrypted: false,
        is_owner: world.owner,
      }),
      ai_provider_status: () => ({}),
      list_project_overviews: () => [],
      list_local_folders: () => [],
      list_ics_feeds: () => [],
      calendar_overview: () => ({
        google_client_configured: world.google,
        microsoft_client_configured: world.microsoft,
        accounts: world.calendars,
        calendars: [],
        editing: {},
      }),
      contacts_google_status: () => world.contacts,
      contacts_sync_status: () => world.statuses,
      icloud_accounts_status: () => world.apples,
      drive_status: () => ({ oauth_client_configured: world.google, accounts: world.drive }),
      onedrive_status: () => ({ oauth_client_configured: world.microsoft, accounts: [] }),
      set_google_client: () => void (world.google = true),
      set_microsoft_client: () => void (world.microsoft = true),
      connect_google_calendar_account: () => {
        const email = world.people.shift() ?? "sam@example.com";
        if (args.adding && world.calendars.some((c) => c.email === email))
          return Promise.reject(`${email} is already linked, so nothing changed.`);
        const a = { id: `gcal:${email}`, email, state: "ok" };
        world.calendars.push(a);
        return a;
      },
      link_google_contacts: () => {
        const account = person("google", "sam@example.com", args.mode);
        world.contacts.push(account);
        return { account, sending_turned_off: false };
      },
      link_outlook_contacts: () => {
        const account = person("microsoft", "sam@example.com", args.mode);
        world.contacts.push(account);
        return account;
      },
      connect_drive: () => {
        const a = { id: "d", email: "sam@example.com", state: "ok" };
        world.drive.push(a);
        return a;
      },
      mail_overview: () => world.mail,
      link_google_mail: () => {
        const email = world.people.shift() ?? "sam@example.com";
        world.mail.push(mailbox("gmail", email));
        return email;
      },
      link_outlook_mail: () => {
        world.mail.push(mailbox("outlook", "sam@outlook.example"));
        return "sam@outlook.example";
      },
      link_google_everything: () => {
        const email = "sam@example.com";
        const services = args.services as string[];
        const came = services.map((service) => ({
          service,
          came: service === "mail" ? "not" : "on",
          says:
            service === "mail"
              ? "The Gmail API isn't turned on in your Google Cloud project."
              : null,
        }));
        if (services.includes("calendar"))
          world.calendars.push({ id: `gcal:${email}`, email, state: "ok" });
        if (services.includes("contacts")) world.contacts.push(person("google", email, "live"));
        if (services.includes("files")) world.drive.push({ id: "d", email, state: "ok" });
        return { email, services: came };
      },
      link_icloud_account: () =>
        apple({
          ...(args.mail ? { mail: true } : {}),
          ...(args.calendar ? { calendar: true } : {}),
          ...(args.mode ? { contacts: true } : {}),
        }),
      add_icloud_contacts: () =>
        world.applePassword === "good"
          ? { outcome: "on", ...apple({ contacts: true }) }
          : { outcome: "needs_password", refused: true },
      turn_on_icloud_mail: () => ({ outcome: "on", ...apple({ mail: true }) }),
      turn_on_icloud_calendar: () => ({ outcome: "on", ...apple({ calendar: true }) }),
    };
    return Promise.resolve(answers[cmd]?.() ?? null);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, then: (event: object) => void) => {
    world.listeners[name] = then;
    return Promise.resolve(() => {});
  },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: () => Promise.resolve(null) }));
vi.mock("../settings/OnboardingModels", () => ({ OnboardingModels: () => null }));
vi.mock("../DriveSharedDrives", () => ({ SharedDrivesManager: () => null }));

import { ThemeProvider } from "../../theme";
import { SetupFlow } from "./SetupFlow";

beforeEach(() => {
  localStorage.clear();
  Object.assign(world, {
    calls: [],
    google: false,
    microsoft: false,
    owner: true,
    calendars: [],
    contacts: [],
    statuses: [],
    apples: [],
    drive: [],
    mail: [],
    people: ["sam@example.com"],
    fail: {},
    broken: [],
    applePassword: "good",
  });
});
afterEach(cleanup);

const settle = () => act(async () => {});
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const called = (cmd: string) => world.calls.filter((c) => c.cmd === cmd);
/** The guide's steps, as their titles, with a tick on those done. */
const steps = () =>
  Array.from(document.querySelectorAll("ol:not([aria-label]) > li > button")).map((b) =>
    (b.textContent ?? "").replace(/^\d/, "").replace(" (done)", ""),
  );

async function openList(again = false) {
  render(
    <ThemeProvider>
      <SetupFlow onDone={() => {}} again={again} />
    </ThemeProvider>,
  );
  await settle();
  await press("Continue");
  await press("Continue");
}

describe("the list", () => {
  it("is grouped by kind of thing, with what each offers", async () => {
    await openList();
    const groups = screen.getAllByRole("heading", { level: 2 }).map((h) => ({
      title: h.textContent,
      offers: Array.from(h.closest("section")!.querySelectorAll("li button")).map(
        (b) => b.getAttribute("aria-label") ?? b.textContent,
      ),
    }));
    expect(groups).toEqual([
      {
        title: "Everything at once",
        offers: ["Link everything from Google", "Link everything from Microsoft"],
      },
      {
        title: "Calendar",
        offers: [
          "Link Google Calendar",
          "Link iCloud Calendar",
          "Link Outlook Calendar",
          "Add a calendar link",
        ],
      },
      {
        title: "Contacts",
        offers: [
          "Link Google Contacts",
          "Link iCloud Contacts",
          "Link Outlook Contacts",
          "Import a contacts file",
        ],
      },
      { title: "Mail", offers: ["Link Gmail", "Link iCloud Mail", "Link Outlook Mail"] },
      { title: "Files", offers: ["Link Google Drive", "Link OneDrive", "Choose a folder"] },
    ]);
  });

  it("links Outlook contacts in the mode chosen, and says whose they are", async () => {
    world.microsoft = true;
    await openList();
    await press("Link Outlook Contacts");
    expect(screen.getByText(/PM copies your Outlook contacts now/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Keep in sync/ }));
    fireEvent.click(
      screen
        .getAllByRole("button", { name: /Sign in with Microsoft/ })
        .find((b) => !b.hasAttribute("aria-expanded"))!,
    );
    await settle();
    expect(called("link_outlook_contacts").map((c) => c.args)).toEqual([
      { email: undefined, mode: "live", adding: true },
    ]);
    expect(screen.getByText(/sam@example.com is linked/)).toBeTruthy();
    expect(screen.getByText(/PM is reading your contacts now/)).toBeTruthy();
  });

  it("does not offer an account that is linked already, or one signed out", async () => {
    world.google = true;
    world.calendars = [{ id: "gcal:sam@example.com", email: "sam@example.com", state: "ok" }];
    world.drive = [{ id: "d", email: "sam@example.com", state: "unreachable" }];
    await openList(true);
    expect(screen.queryByRole("button", { name: "Link Google Calendar" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Link Google Drive" })).toBeNull();
    expect(screen.getByText(/Sign in again in Settings/)).toBeTruthy();
  });

  it("shows what is linked above what can be added", async () => {
    world.calendars = [{ id: "outlook:sam@example.com", email: "sam@example.com", state: "ok" }];
    await openList(true);
    const rows = Array.from(
      screen.getByRole("heading", { name: "Calendar" }).closest("section")!.querySelectorAll("li"),
    ).map((li) => li.querySelector(".font-medium")!.textContent);
    expect(rows).toEqual([
      "Outlook Calendar",
      "Google Calendar",
      "iCloud Calendar",
      "A calendar link",
    ]);
  });

  it("offers nothing it couldn't check, and checks again when asked", async () => {
    world.google = true;
    world.calendars = [{ id: "gcal:sam@example.com", email: "sam@example.com", state: "ok" }];
    world.broken = ["calendar_overview"];
    await openList(true);
    expect(screen.queryByRole("button", { name: "Link Google Calendar" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Link everything from Google" })).toBeNull();
    // What could be read is offered as always.
    expect(screen.getByRole("button", { name: "Link Google Contacts" })).toBeTruthy();
    expect(screen.getByText("PM couldn’t check what is linked.")).toBeTruthy();
    const again = /^Check Google Calendar, .* again$/;
    await press(again);
    expect(screen.getByRole("button", { name: again })).toBeTruthy();
    world.broken = [];
    await press(again);
    expect(screen.queryByText("PM couldn’t check what is linked.")).toBeNull();
    expect(screen.getByText("sam@example.com")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Link Outlook Calendar" })).toBeTruthy();
  });

  it("says so for contacts too, which are read elsewhere", async () => {
    world.broken = ["contacts_google_status"];
    await openList();
    expect(screen.queryByRole("button", { name: "Link Google Contacts" })).toBeNull();
    world.broken = [];
    await press(/^Check Google Contacts, .* again$/);
    expect(screen.getByRole("button", { name: "Link Google Contacts" })).toBeTruthy();
  });

  it("does not take a calendar link for a signed-in account", async () => {
    world.calendars = [{ id: "ics:1", email: "", state: "ok" }];
    await openList();
    expect(screen.getByRole("button", { name: "Link iCloud Calendar" })).toBeTruthy();
  });

  it("offers nothing to link on a vault someone else owns, and says who can", async () => {
    world.owner = false;
    await openList();
    expect(screen.queryByRole("button", { name: /^Link / })).toBeNull();
    expect(screen.queryByRole("button", { name: "Choose a folder" })).toBeNull();
    expect(screen.getByText(/its owner links accounts/)).toBeTruthy();
  });
});

describe("Google", () => {
  it("reads nothing of a drive it has just linked until that is chosen", async () => {
    world.google = true;
    await openList();
    await press("Link Google Drive");
    await press("Done, next");
    fireEvent.click(
      screen
        .getAllByRole("button", { name: /Sign in with Google/ })
        .find((b) => !b.hasAttribute("aria-expanded"))!,
    );
    await settle();
    expect(screen.getByRole("heading", { name: "What should PM read of it?" })).toBeTruthy();
    expect(called("set_drive_scope").map((c) => c.args)).toEqual([
      { email: "sam@example.com", scope: { my_drive: false } },
    ]);
    expect(called("sync_drive")).toEqual([]);
    // Continue goes on from here, now that it is linked.
    expect(screen.getByRole("button", { name: "Continue" }).hasAttribute("disabled")).toBe(false);
  });

  it("goes through the whole setup once, and is short for the next service", async () => {
    await openList();
    await press("Link Google Calendar");
    expect(steps()).toEqual([
      "How many Google accounts will you link?",
      "Make a Google project",
      "Turn on the Calendar API",
      "Say who can use it",
      "Make the sign-in and paste it here",
      "Sign in with Google",
    ]);
    await press("More than one");
    await press("Done, next");
    await press("Done, next");
    await press("Done, next");
    type("Client ID", " made-up.apps.googleusercontent.com ");
    type("Client secret", "made-up-secret");
    await press("Save");
    expect(called("set_google_client")[0].args).toEqual({
      clientId: "made-up.apps.googleusercontent.com",
      clientSecret: "made-up-secret",
    });
    // The list stays put as it is ticked: only the sign-in is left.
    expect(steps().filter((s) => !s.startsWith("✓"))).toEqual(["Sign in with Google"]);
    const signIn = () =>
      screen
        .getAllByRole("button", { name: /Sign in with Google/ })
        .find((b) => !b.hasAttribute("aria-expanded"))!;
    expect(called("connect_google_calendar_account")).toEqual([]);
    fireEvent.click(signIn());
    await settle();
    expect(heading()).toBe("Google Calendar is linked");
    expect(called("sync_calendar")).toHaveLength(1);

    // Contacts next, straight from here: the project, the test users and the client are behind them.
    await press("Link Google Contacts");
    expect(heading()).toBe("Link Google Contacts");
    expect(steps()).toEqual(["Turn on the People API", "Sign in with Google"]);
    expect(screen.getByText(/already set up/)).toBeTruthy();
    await press("Done, next");
    fireEvent.click(screen.getByRole("radio", { name: /Keep in sync/ }));
    fireEvent.click(signIn());
    await settle();
    expect(called("link_google_contacts")[0].args.mode).toBe("live");
    await press("Back");
    expect(screen.queryByRole("button", { name: "Link Google Contacts" })).toBeNull();
    expect(screen.getByRole("button", { name: "Link Google Drive" })).toBeTruthy();
  });

  it("keeps the steps ticked and the ID typed for another Google service", async () => {
    await openList();
    await press("Link Google Calendar");
    await press("More than one");
    await press("Done, next");
    await press("Back");
    await press("Link Google Drive");
    expect(steps().slice(0, 3)).toEqual([
      "✓How many Google accounts will you link?",
      "✓Make a Google project",
      "Turn on the Drive, Sheets and Docs APIs",
    ]);
  });

  const signIn = async () => {
    fireEvent.click(
      screen
        .getAllByRole("button", { name: /Sign in with Google/ })
        .find((b) => !b.hasAttribute("aria-expanded"))!,
    );
    await settle();
  };

  it("is shorter for one account, which is then the only one", async () => {
    await openList();
    const row = () => screen.getByRole("button", { name: "Link Gmail" });
    const said = () => document.getElementById(row().getAttribute("aria-describedby")!)!;
    expect(said().textContent).toBe("4 to 6 steps");
    await press("Link Gmail");
    await press("One");
    expect(steps()).toEqual([
      "✓How many Google accounts will you link?",
      "Make your own Google sign-in and paste it here",
      "Turn on the Gmail API",
      "Sign in with Google",
    ]);
    expect(screen.getByRole("link", { name: "Open Google Cloud" }).getAttribute("href")).toContain(
      "/auth/overview/personal",
    );
    type("Client ID", "made-up.apps.googleusercontent.com");
    type("Client secret", "made-up-secret");
    await press("Save");
    expect(called("set_google_client")).toHaveLength(1);
    await press("Done, next");
    expect(screen.getByText(/no other can sign in/)).toBeTruthy();
    await signIn();
    expect(heading()).toBe("Gmail is linked");
    expect(screen.queryByRole("button", { name: /another account/ })).toBeNull();
  });

  it("links everything in one sign-in, says what didn't come, and offers that alone", async () => {
    await openList();
    await press("Link everything from Google");
    await press("One");
    expect(steps()).toEqual([
      "✓How many Google accounts will you link?",
      "Make your own Google sign-in and paste it here",
      "Turn on what PM uses at Google",
      "Sign in with Google",
    ]);
    type("Client ID", "made-up.apps.googleusercontent.com");
    type("Client secret", "made-up-secret");
    await press("Save");
    const all = screen.getByRole("link", { name: "Open all six APIs" }).getAttribute("href")!;
    for (const api of ["calendar-json", "people", "gmail", "drive", "docs", "sheets"])
      expect(all).toContain(`${api}.googleapis.com`);
    await press("Done, next");
    await signIn();
    expect(called("link_google_everything").map((c) => c.args.services)).toEqual([
      ["calendar", "contacts", "files", "mail"],
    ]);
    expect(called("sync_calendar")).toHaveLength(1);
    expect(heading()).toBe("Google is linked");
    expect(screen.getByText("Everything is on for Calendar, Contacts and Drive.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Turn it on" }).getAttribute("href")).toContain(
      "gmail.googleapis.com",
    );
    await press("Link Gmail");
    // The APIs are on already.
    expect(steps()[0]).toBe("✓Turn on the Gmail API");
    await press("Back");
    expect(screen.queryByRole("button", { name: "Link everything from Google" })).toBeNull();
    expect(screen.getByRole("button", { name: "Link everything from Microsoft" })).toBeTruthy();
  });

  it("links mail with everything on when that is ticked", async () => {
    world.google = true;
    await openList();
    await press("Link Gmail");
    await press("Done, next");
    fireEvent.click(screen.getByRole("checkbox", { name: "Turn on everything" }));
    await signIn();
    expect(called("link_google_mail")[0].args).toEqual({
      filing: true,
      sending: true,
      rules: true,
      adding: true,
    });
  });

  it("links several accounts one after the other", async () => {
    world.google = true;
    world.people = ["sam@example.com", "work@example.com", "sam@example.com"];
    await openList();
    await press("Link Gmail");
    await press("Done, next");
    await signIn();
    expect(screen.getByText("✓ sam@example.com is linked.")).toBeTruthy();
    await press("Link another account's Gmail");
    expect(screen.getByText("✓ sam@example.com, work@example.com are linked.")).toBeTruthy();
    world.fail.link_google_mail = "Google didn't give PM permission to read your mail";
    await press("Link another account's Gmail");
    expect(screen.getByText(/didn't give PM permission/)).toBeTruthy();
  });

  it("adds an account to a service that is linked, and leaves the first alone", async () => {
    world.google = true;
    world.calendars = [{ id: "gcal:sam@example.com", email: "sam@example.com", state: "ok" }];
    world.people = ["sam@example.com", "work@example.com", "club@example.com"];
    await openList(true);
    await press("Link another account's Google Calendar");
    expect(heading()).toBe("Link another account's Google Calendar");
    expect(steps()).toEqual(["Sign in with Google"]);
    expect(screen.getByText(/^Already linked: sam@example.com\./)).toBeTruthy();
    expect(called("connect_google_calendar_account")).toHaveLength(0);
    // The one PM has, picked by mistake.
    await signIn();
    expect(screen.getByText(/sam@example.com is already linked, so nothing changed/)).toBeTruthy();
    expect(steps()).toEqual(["Sign in with Google"]);
    await signIn();
    expect(heading()).toBe("Google Calendar is linked");
    expect(screen.getByText("✓ work@example.com is linked.")).toBeTruthy();
    await press("Link another account's Google Calendar");
    expect(screen.getByText("✓ work@example.com, club@example.com are linked.")).toBeTruthy();
    expect(called("connect_google_calendar_account").every((c) => c.args.adding)).toBe(true);
    await press("Back");
    expect(screen.getByText("sam@example.com, work@example.com, club@example.com")).toBeTruthy();
  });

  it("says when the first read finds the Gmail API off", async () => {
    world.google = true;
    await openList();
    await press("Link Gmail");
    await press("Done, next");
    await signIn();
    expect(screen.queryByRole("link", { name: "Turn it on" })).toBeNull();
    world.mail = world.mail.map((m) => ({
      ...m,
      live: {
        reading: false,
        more: true,
        offline: false,
        error: "The Gmail API isn't turned on in your Google Cloud project.",
      },
    }));
    await act(async () => world.listeners["mail://changed"]?.({ payload: null }));
    expect(screen.getByRole("link", { name: "Turn it on" }).getAttribute("href")).toContain(
      "gmail.googleapis.com",
    );
  });

  it("links to the API when it was off, and nothing is linked", async () => {
    world.google = true;
    world.fail.connect_google_calendar_account =
      "The Google API this needs isn't turned on in your Google Cloud project";
    await openList();
    await press("Link Google Calendar");
    await press("Done, next");
    fireEvent.click(
      screen
        .getAllByRole("button", { name: /Sign in with Google/ })
        .find((b) => !b.hasAttribute("aria-expanded"))!,
    );
    await settle();
    expect(screen.getByRole("link", { name: "Turn it on" }).getAttribute("href")).toContain(
      "calendar-json.googleapis.com",
    );
    expect(heading()).toBe("Link Google Calendar");
  });
});

describe("Microsoft", () => {
  it("asks for the app once", async () => {
    await openList();
    await press("Link OneDrive");
    expect(steps()).toEqual([
      "Register an app with Microsoft",
      "Paste its ID",
      "Sign in with Microsoft",
    ]);
    expect(screen.getByRole("link", { name: "Open Azure free account" })).toBeTruthy();
    expect(screen.getByText(/pick A folder/)).toBeTruthy();
    await press("Done, next");
    type("Application (client) ID", "made-up-id");
    await press("Save");
    await press("Back");
    await press("Link Outlook Calendar");
    expect(steps()).toEqual(["Sign in with Microsoft"]);
  });

  it("links Outlook mail, and says who can help when an organisation refuses", async () => {
    world.microsoft = true;
    await openList();
    await press("Link Outlook Mail");
    expect(steps()).toEqual(["Sign in with Microsoft"]);
    world.fail = { link_outlook_mail: "Microsoft didn't allow it." };
    const signIn = () => screen.getAllByRole("button", { name: /Sign in with Microsoft/ }).pop()!;
    fireEvent.click(signIn());
    await settle();
    expect(screen.getByText(/asked for admin approval/)).toBeTruthy();
    fireEvent.click(signIn());
    await settle();
    expect(called("link_outlook_mail")[1].args).toEqual({
      reconnect: null,
      sending: false,
      rules: false,
      adding: true,
    });
    expect(screen.getByText(/sam@outlook.example is linked/)).toBeTruthy();
    expect(screen.getByText(/copying your mail now/)).toBeTruthy();
  });
});

describe("Apple", () => {
  const linkCalendar = async () => {
    await press("Link iCloud Calendar");
    expect(steps()).toEqual(["Make a password for PM", "Link your Apple account"]);
    await press("Done, next");
    type("Apple Account email", "sam@example.com");
    type("App-specific password", "made-up");
    await press("Link");
  };

  it("needs no second password for contacts", async () => {
    await openList();
    await linkCalendar();
    expect(called("link_icloud_account")[0].args).toEqual({
      appleId: "sam@example.com",
      appSecret: "made-up",
      mode: null,
      calendar: true,
      mail: null,
    });
    await press("Link iCloud Contacts");
    expect(steps()).toEqual(["Add your contacts"]);
    expect(screen.queryByLabelText("App-specific password")).toBeNull();
    await press("Add contacts");
    expect(called("add_icloud_contacts")[0].args).toEqual({
      appleId: "sam@example.com",
      mode: "once",
    });
    expect(heading()).toBe("iCloud Contacts is linked");
  });

  it("asks for the mailbox's own address where the Apple Account isn't one", async () => {
    await openList();
    await linkCalendar();
    await press("Link iCloud Mail");
    expect(steps()).toEqual(["Turn on your mail"]);
    const turnOn = screen.getByRole("button", { name: "Turn on mail" }) as HTMLButtonElement;
    expect(turnOn.disabled).toBe(true);
    type("Your iCloud Mail address", " sam@icloud.com ");
    await press("Turn on mail");
    expect(called("turn_on_icloud_mail")[0].args).toEqual({
      appleId: "sam@example.com",
      address: "sam@icloud.com",
    });
    expect(heading()).toBe("iCloud Mail is linked");
  });

  it("links mail alone, with nothing more to type for an iCloud address", async () => {
    await openList();
    await press("Link iCloud Mail");
    await press("Done, next");
    type("Apple Account email", "sam@icloud.com");
    type("App-specific password", "made-up");
    expect(screen.queryByLabelText("Your iCloud Mail address")).toBeNull();
    await press("Link");
    expect(called("link_icloud_account")[0].args).toMatchObject({
      mode: null,
      calendar: false,
      mail: { address: null },
    });
  });

  it("adds another Apple account, and not the same one again", async () => {
    await openList();
    await linkCalendar();
    await press("Back");
    await press("Link another account's iCloud Calendar");
    expect(steps()).toEqual(["Make a password for PM", "Link your Apple account"]);
    await press("Done, next");
    const email = () => screen.getByLabelText("Apple Account email") as HTMLInputElement;
    expect(email().value).toBe("");
    type("Apple Account email", "Sam@example.com");
    type("App-specific password", "made-up");
    await press("Link");
    expect(screen.getByText(/^sam@example.com is already linked, so nothing changed/)).toBeTruthy();
    expect(called("link_icloud_account")).toHaveLength(1);
    type("Apple Account email", "mia@example.com");
    type("App-specific password", "made-up");
    await press("Link");
    expect(screen.getByText("✓ mia@example.com is linked.")).toBeTruthy();
  });

  it("offers the account PM has a password for, or another one", async () => {
    world.contacts = [
      { provider: "icloud", email: "mia@example.com", mode: "live", signed_in: true },
    ];
    await openList();
    await linkCalendar();
    await press("Back");
    await press("Link another account's iCloud Contacts");
    expect(steps()).toEqual(["Add your contacts"]);
    await press("Use another Apple account");
    expect(steps()).toEqual(["Make a password for PM", "Link your Apple account"]);
    // Only for this once.
    await press("Back");
    await press("Link another account's iCloud Contacts");
    expect(steps()).toEqual(["Add your contacts"]);
  });

  it("asks for a new password when Apple refuses the one PM has", async () => {
    await openList();
    await linkCalendar();
    world.applePassword = "refused";
    await press("Link iCloud Contacts");
    await press("Add contacts");
    expect(screen.getByText(/Apple refused the password PM has/)).toBeTruthy();
    expect(steps()).toEqual(["Make a password for PM", "Link your Apple account"]);
    await press("Done, next");
    expect((screen.getByLabelText("Apple Account email") as HTMLInputElement).value).toBe(
      "sam@example.com",
    );
    // The password went as it was sent, so nothing of it is left on the page.
    expect((screen.getByLabelText("App-specific password") as HTMLInputElement).value).toBe("");
  });
});
