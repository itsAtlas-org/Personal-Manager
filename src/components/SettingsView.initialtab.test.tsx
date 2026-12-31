// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Opening Settings on a given page. A mod paused because developer mode is off offers "Open
// Settings", and the switch is on the Developer page (Bobby, 2026-11-17), so the Settings modal takes
// the page it opens on. With none given it opens on Look, the first page; a page that isn't on
// the rail falls back like any other vanished tab.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import app from "../App.tsx?raw";

vi.mock("../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  modsSafetyStatus: async () => (await import("./mods/modFixtures")).safety(),
  onModsNotice: () => Promise.resolve(() => {}),
  onModsChanged: () => Promise.resolve(() => {}),
  getLocalAiSwitch: () =>
    Promise.resolve({
      on: false,
      chat_needs_model: false,
      background_needs_model: false,
      server_saved: false,
    }),
  hasOpenRouterKey: () => Promise.resolve(false),
  getSettings: () =>
    Promise.resolve({
      chat_models: [],
      background_models: [],
      chat_auto_switch: false,
      background_auto_switch: false,
      chat_provider: "openrouter",
      background_provider: "openrouter",
      chat_cloud_model: null,
      background_cloud_model: null,
      chat_route_terms: null,
      background_route_terms: null,
      time_zone: "UTC",
      indexing_speed: "fast",
    }),
  languageOptions: () => Promise.reject(new Error("not in this test")),
  vaultStatus: () => Promise.resolve({ mode: "device" }),
  // The Connectors page: Google sign-in set up, nothing linked, Microsoft not set up.
  driveStatus: () => Promise.resolve({ oauth_client_configured: true, accounts: [] }),
  oneDriveStatus: () => Promise.resolve({ oauth_client_configured: false, accounts: [] }),
  contactsGoogleStatus: () => Promise.resolve([]),
  contactsSyncStatus: () => Promise.resolve([]),
  listContactsChangesToCheck: () => Promise.resolve([]),
  icloudAccountsStatus: () => Promise.resolve([]),
  onPeopleChanged: () => Promise.resolve(() => {}),
}));
// The Connectors page's other services stand in as their names: the Contacts block is the real one.
vi.mock("./CalendarConnection", () => ({ CalendarConnection: () => <p>Calendar</p> }));
vi.mock("./CloudDriveConnection", () => ({ CloudDriveConnection: () => <p>Drive</p> }));
vi.mock("./ICloudDriveConnection", () => ({ ICloudDriveConnection: () => <p>iCloud Drive</p> }));
vi.mock("./LocalFolderConnection", () => ({ LocalFolderConnection: () => <p>Folders</p> }));
vi.mock("./GoogleCredentialBlock", () => ({ GoogleCredentialBlock: () => <p>Google sign-in</p> }));
vi.mock("./MicrosoftCredentialBlock", () => ({
  MicrosoftCredentialBlock: () => <p>Microsoft sign-in</p>,
}));
vi.mock("./IcsFeedSubscription", () => ({ IcsFeedSubscription: () => <p>Subscriptions</p> }));
// A role's list section as RoleRoute draws it: a labelled section whose heading takes focus on a deep link.
vi.mock("./settings/AiModelsSettings", () => ({
  AiModelsSettings: () => (
    <section id="sec-ai-route-chat" aria-labelledby="chat-h">
      <h2 id="chat-h" tabIndex={-1}>
        Chat model
      </h2>
      <p>AI tab</p>
    </section>
  ),
}));
vi.mock("./settings/LookSettings", () => ({ LookSettings: () => <p>Look tab</p> }));
vi.mock("./settings/GeneralSettings", () => ({ GeneralSettings: () => <p>General tab</p> }));
vi.mock("./settings/DeveloperSettings", () => ({
  DeveloperSettings: () => <p>Developer tab</p>,
}));
vi.mock("./settings/StorageSettings", () => ({ StorageSettings: () => <p>Storage tab</p> }));
vi.mock("./SignInStrip", () => ({ SignInStrip: () => null }));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { SettingsView } from "./SettingsView";
import { CONNECTOR_ANCHORS } from "./settings/registry";
import { connectorFoldKey, writeFold } from "../lib/foldPrefs";

beforeEach(() => {
  vi.clearAllMocks();
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

const railTab = (name: string) => screen.getByRole("button", { name });

describe("the page Settings opens on", () => {
  it("is Look when none is asked for", async () => {
    render(<SettingsView onClose={() => {}} onRunSetup={() => {}} />);
    expect(await screen.findByText("Look tab")).toBeTruthy();
    expect(screen.queryByText("Developer tab")).toBeNull();
  });

  it("is the Developer page when that is asked for, with its rail entry the current one", async () => {
    render(<SettingsView onClose={() => {}} onRunSetup={() => {}} initialTab="developer" />);
    expect(await screen.findByText("Developer tab")).toBeTruthy();
    expect(screen.queryByText("General tab")).toBeNull();
    expect(railTab("Developer").getAttribute("aria-current")).toBe("page");
    expect(railTab("General").getAttribute("aria-current")).toBeNull();
    // The next Enter stays on the page.
    expect(document.activeElement).toBe(railTab("Developer"));
  });

  it("can still be moved to another page from there", async () => {
    render(<SettingsView onClose={() => {}} onRunSetup={() => {}} initialTab="developer" />);
    await screen.findByText("Developer tab");
    railTab("General").click();
    expect(await screen.findByText("General tab")).toBeTruthy();
    expect(screen.queryByText("Developer tab")).toBeNull();
  });

  it("falls back to the first page left in its group when the page asked for isn't on the rail", async () => {
    // Local AI is off here, so its page isn't on the rail: AI & Models stands in.
    render(<SettingsView onClose={() => {}} onRunSetup={() => {}} initialTab="localai" />);
    expect(await screen.findByText("AI tab")).toBeTruthy();
  });
});

describe("a deep link to a section", () => {
  it("moves focus to the section's heading, so a keyboard or screen-reader person lands there", async () => {
    render(
      <SettingsView
        onClose={() => {}}
        onRunSetup={() => {}}
        initialTab="ai"
        initialSection="sec-ai-route-chat"
      />,
    );
    const heading = await screen.findByRole("heading", { name: "Chat model" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it("leaves focus alone when no section is asked for", async () => {
    render(<SettingsView onClose={() => {}} onRunSetup={() => {}} initialTab="ai" />);
    const heading = await screen.findByRole("heading", { name: "Chat model" });
    expect(document.activeElement).not.toBe(heading);
  });
});

describe("finding a setting", () => {
  const box = () => screen.getByRole("combobox", { name: "Find a setting" });
  const type = (value: string) => fireEvent.change(box(), { target: { value } });
  const open = (onClose = () => {}) =>
    render(<SettingsView onClose={onClose} onRunSetup={() => {}} />);

  it("goes to the section picked with the arrows and Enter, and takes the keyboard there", async () => {
    open();
    await screen.findByText("Look tab");
    type("chat model");
    expect(screen.queryByRole("navigation", { name: "Settings pages" })).toBeNull();
    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThan(0);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    type("developer");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(await screen.findByText("Developer tab")).toBeTruthy();
    expect((box() as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("navigation", { name: "Settings pages" })).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Developer" })),
    );
  });

  it("says so when nothing matches", async () => {
    open();
    await screen.findByText("Look tab");
    type("aardvark");
    expect(screen.queryByRole("option")).toBeNull();
    expect(screen.getByText("No setting matches “aardvark”.")).toBeTruthy();
  });

  it("empties the box on the first Escape, and closes Settings on the next", async () => {
    const onClose = vi.fn();
    open(onClose);
    await screen.findByText("Look tab");
    type("font");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect((box() as HTMLInputElement).value).toBe("");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(box(), { key: "Escape" });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("has a Back button that closes Settings", async () => {
    const onClose = vi.fn();
    open(onClose);
    await screen.findByText("Look tab");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

// People's Import… and its signed-out notice open Settings on Google Contacts. App unfolds the
// Google group before Settings mounts (its opener is pinned below), because a folded group keeps its
// body mounted at height 0: the link would find the block and land on nothing visible.
describe("a deep link into Connectors", () => {
  beforeEach(() => localStorage.clear());

  const connectors = (section?: string) =>
    render(
      <SettingsView
        onClose={() => {}}
        onRunSetup={() => {}}
        initialTab="connectors"
        initialSection={section ?? null}
      />,
    );
  async function anchor(id: string): Promise<HTMLElement> {
    let el: HTMLElement | null = null;
    await waitFor(() => {
      el = document.getElementById(id);
      expect(el).toBeTruthy();
    });
    return el!;
  }

  it("lands on Google's Contacts block, the group unfolded even after the person folded it", async () => {
    writeFold(connectorFoldKey("Google"), false);
    // What App's opener does first.
    writeFold(connectorFoldKey("Google"), true);
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    connectors(CONNECTOR_ANCHORS.googleContacts);
    const block = await anchor(CONNECTOR_ANCHORS.googleContacts);
    await waitFor(() => expect(block.classList.contains("pm-locate")).toBe(true));
    expect(scroll.mock.contexts).toContain(block);
    expect(block.closest("[inert]")).toBeNull();
    expect(document.getElementById(CONNECTOR_ANCHORS.google)!.contains(block)).toBe(true);
    expect(within(block).getByText("Contacts")).toBeTruthy();
    scroll.mockRestore();
  });

  it("opens a folded row to land on something inside it, even without that unfold", async () => {
    writeFold(connectorFoldKey("Google"), false);
    connectors(CONNECTOR_ANCHORS.googleContacts);
    const block = await anchor(CONNECTOR_ANCHORS.googleContacts);
    await waitFor(() => expect(block.closest("[inert]")).toBeNull());
  });

  it("lands on the Google group itself, where a sign-in not set up yet is set up", async () => {
    connectors(CONNECTOR_ANCHORS.google);
    const group = await anchor(CONNECTOR_ANCHORS.google);
    await waitFor(() => expect(group.classList.contains("pm-locate")).toBe(true));
    expect(within(group).getByText("Google sign-in").closest("[inert]")).toBeNull();
    expect(within(group).getByText("Google sign-in")).toBeTruthy();
  });

  it("lands on Apple's Contacts block, its group unfolded under the name it has always had", async () => {
    writeFold(connectorFoldKey("Apple"), true);
    connectors(CONNECTOR_ANCHORS.appleContacts);
    const block = await anchor(CONNECTOR_ANCHORS.appleContacts);
    await waitFor(() => expect(block.classList.contains("pm-locate")).toBe(true));
    expect(block.closest("[inert]")).toBeNull();
    expect(document.getElementById(CONNECTOR_ANCHORS.apple)!.contains(block)).toBe(true);
    expect(within(block).getByRole("button", { name: "Link an Apple account" })).toBeTruthy();
  });

  it("has an anchor on the Microsoft and Apple groups", async () => {
    connectors();
    for (const id of [CONNECTOR_ANCHORS.microsoft, CONNECTOR_ANCHORS.apple]) {
      expect((await anchor(id)).textContent).toContain(
        id.endsWith("apple") ? "Apple" : "Microsoft",
      );
    }
  });
});

describe("App's way in", () => {
  it("opens Settings through one function that names the page, and gives the modal that page", () => {
    // App can't be rendered in a test, so its wiring is read from the source: the one opener sets
    // the page with the open, a mod tab's link passes its page through, and the modal gets it.
    // The opener also takes an element on the page to scroll to (the not-working card's "Edit my
    // list" lands on the role's own list), and every plain open clears it, as it clears the tab and "Go through all settings".
    expect(app).toMatch(
      /const openSettings = \(\s*tab: SettingsTab = "look",\s*section: string \| null = null,?\s*\) => \{\s*setSettingsTab\(tab\);\s*setSettingsSection\(section\);\s*setSettingsWalk\(false\);\s*setShowSettings\(true\);\s*\}/,
    );
    expect(app).toMatch(/onOpenSettings=\{\(tab\) => openSettings\(tab\)\}/);
    expect(app).toMatch(
      /<SettingsView\s+onRunSetup=\{[\s\S]*?\}\}\s+initialTab=\{settingsTab\}\s+initialSection=\{settingsSection\}/,
    );
    expect(app).toMatch(/onEditList=\{\(\) => openSettings\("ai", "sec-ai-route-chat"\)\}/);
    // People's way into Contacts unfolds the provider's group, then opens on the anchor given.
    expect(app).toMatch(
      /onOpenContactsSettings=\{\(anchor\) => \{[\s\S]*?anchor === CONNECTOR_ANCHORS\.appleContacts\s*\? "Apple"\s*: anchor === CONNECTOR_ANCHORS\.outlookContacts \|\|\s*anchor === CONNECTOR_ANCHORS\.microsoft\s*\? "Microsoft"\s*: "Google";\s*writeFold\(connectorFoldKey\(group\), true\);\s*openSettings\("connectors", anchor\);\s*\}\}/,
    );
  });

  it("never opens Settings any other way, so a deep link can't stick for the next plain open", () => {
    // The only `setShowSettings(true)` is inside the opener; every other way in goes through it.
    expect(app.match(/setShowSettings\(true\)/g)).toHaveLength(1);
    expect(app.match(/openSettings\(\)/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
