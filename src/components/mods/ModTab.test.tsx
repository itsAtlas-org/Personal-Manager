// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A mod's own tab (Mods spec §1.17, D17): the sealed frame for a mod that can run, and a screen PM
// draws for every standing that can't, each with its own sentence and the one action that brings the
// mod back. The frame's session must end with the tab, with the backend's `session.closed`, and when
// the store closes under it.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HELP } from "../../lib/help";
import { resetModActions, runModAction } from "../../lib/modActions";
import { ModRowsContext, type ModRows } from "../../lib/modRows";
import type { ModInfo, ModPermission, ModStanding, ModsChanged } from "../../lib/modsTypes";
import { LRI, MARK_ABOVE, RLO } from "./modFixtures";

const modFrameOpen = vi.fn();
const modFrameClose = vi.fn();
const consentMod = vi.fn();
const resumeMod = vi.fn();
const repairMod = vi.fn();
const retryAutoInstall = vi.fn();
const modsDisclaimerState = vi.fn();
const acceptModsDisclaimer = vi.fn();
let faulted: (() => void) | null = null;
// Every live `mods://changed` listener: the tab has one, and the Mods notice's gate in front of a
// running mod has its own.
const changedListeners = new Set<(e: ModsChanged) => void>();
const changed = (e: ModsChanged) => {
  for (const listener of [...changedListeners]) listener(e);
};

vi.mock("../../lib/ipc", () => ({
  modsHeartbeat: () => Promise.resolve(),
  modFrameOpen: (modId: string, onEvent: (message: unknown) => void) =>
    modFrameOpen(modId, onEvent),
  modFrameClose: (session: string) => modFrameClose(session),
  vaultStatus: () => Promise.resolve({ vault_id: "vault-a" }),
  modCall: () => Promise.resolve({ kind: "value", value: null }),
  modEventsAck: () => Promise.resolve(),
  modThemeChanged: () => Promise.resolve(),
  consentMod: (id: string, answers: Record<string, boolean>) => consentMod(id, answers),
  resumeMod: (id: string) => resumeMod(id),
  repairMod: (id: string) => repairMod(id),
  retryAutoInstall: () => retryAutoInstall(),
  modsDisclaimerState: () => modsDisclaimerState(),
  acceptModsDisclaimer: () => acceptModsDisclaimer(),
  onVaultFault: (handler: () => void) => {
    faulted = handler;
    return Promise.resolve(() => {});
  },
  onModsChanged: (handler: (e: ModsChanged) => void) => {
    changedListeners.add(handler);
    return Promise.resolve(() => {
      changedListeners.delete(handler);
    });
  },
}));

vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    modePref: "system",
    modeSource: "system",
    accent: "ink",
    colorblind: false,
    depth: "standard",
    reduceMotion: false,
    autoLocation: "",
  }),
}));
vi.mock("../../lib/reader", () => ({ useReader: () => ({ openReaderById: () => {} }) }));

import { ModTab } from "./ModTab";

const ENTRY = "pmmod://localhost/acme.tool/app/index.html?entry=" + "a".repeat(64);

const RUNNING: ModStanding = {
  state: "active",
  reason: null,
  kind: "running",
  text: "Running.",
  fix: "none",
  running: true,
};

function standing(kind: ModStanding["kind"], extra: Partial<ModStanding> = {}): ModStanding {
  return { state: "paused", reason: null, kind, text: "", fix: "none", running: false, ...extra };
}

const perm = (id: string, extra: Partial<ModPermission> = {}): ModPermission => ({
  id,
  why: `why ${id}`,
  class: "read",
  when: "install",
  decision: null,
  access: "off",
  offBecause: null,
  ...extra,
});

function mod(extra: Partial<ModInfo> = {}): ModInfo {
  return {
    id: "acme.tool",
    pending: false,
    name: "Acme Tool",
    description: "Does a thing.",
    tier: "second",
    author: "Acme",
    authors: [],
    repo: "acme/tool",
    commit: "abc",
    version: "1.2.0",
    installedFrom: "catalogue",
    signed: true,
    consented: true,
    autoInstalled: false,
    state: RUNNING,
    permissions: [],
    internetHosts: [],
    secrets: [],
    aiCapUsd: null,
    aiSpentUsd: 0,
    aiOwnKeys: [],
    aiMonth: "2026-11",
    navTab: "Acme Tool",
    calendarOverlay: null,
    focusPanel: null,
    assistantThings: null,
    voiceInput: false,
    voiceMeetings: false,
    showsPlaces: false,
    takesEvents: false,
    help: [],
    hasIcon: false,
    update: null,
    resumed: null,
    installedAt: "",
    updatedAt: "",
    ...extra,
  };
}

const pausedForDevMode = () =>
  standing("paused-dev-mode", {
    reason: "dev-mode",
    text: "Paused because developer mode is off. Turn developer mode on to use it again.",
  });

const onOpenMods = vi.fn();
const onOpenSettings = vi.fn();
const refresh = vi.fn(() => Promise.resolve());

function rowsValue(rows: ModInfo[], extra: Partial<ModRows> = {}): ModRows {
  return { rows, loaded: true, problem: null, refresh, ...extra };
}

function Tab({ rows, extra }: { rows: ModInfo[]; extra?: Partial<ModRows> }): ReactNode {
  return (
    <ModRowsContext.Provider value={rowsValue(rows, extra)}>
      <ModTab modId="acme.tool" onOpenMods={onOpenMods} onOpenSettings={onOpenSettings} />
    </ModRowsContext.Provider>
  );
}

const iframe = () => document.querySelector("iframe");
const channel = () =>
  modFrameOpen.mock.calls[modFrameOpen.mock.calls.length - 1][1] as (message: unknown) => void;
const goodbye = (reason: string, seq = 1) =>
  act(() => channel()({ seq, name: "session.closed", payload: { reason } }));

beforeEach(() => {
  vi.clearAllMocks();
  // The Mods tab's in-flight work and refusals are module-level (lib/modActions): nothing carries over.
  resetModActions();
  localStorage.clear();
  faulted = null;
  changedListeners.clear();
  // This computer has accepted the Mods notice in this vault, unless a test says otherwise.
  modsDisclaimerState.mockResolvedValue({ accepted: true, problem: null });
  acceptModsDisclaimer.mockResolvedValue(undefined);
  let n = 0;
  modFrameOpen.mockImplementation(() => {
    n += 1;
    return Promise.resolve({ entryUrl: ENTRY, session: `session-${n}` });
  });
  modFrameClose.mockResolvedValue(undefined);
  consentMod.mockResolvedValue({ state: "active", reason: null, serving: true });
  resumeMod.mockResolvedValue({ state: "active", reason: null, serving: true });
  repairMod.mockResolvedValue({ id: "acme.tool", version: "1.2.0", state: "active" });
  retryAutoInstall.mockResolvedValue({ fetched: true, problem: null });
});
afterEach(cleanup);

describe("a mod that can run", () => {
  it("opens the sealed frame under the band, for the mod's id", async () => {
    render(<Tab rows={[mod()]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    expect(modFrameOpen).toHaveBeenCalledWith("acme.tool", expect.any(Function));
    expect(screen.getByLabelText("Mod: Acme Tool")).toBeTruthy();
    expect(screen.getByText("Reviewed by Atlas")).toBeTruthy();
  });

  it("offers the maker's help (the row's description and help entries) as About this mod", async () => {
    render(
      <Tab
        rows={[
          mod({
            author: "Atlas",
            authors: ["Bobby Yu"],
            help: [
              { id: "map-overview", title: "The map", body: "Hover a dot.\nClick it to read." },
            ],
          }),
        ]}
      />,
    );
    await waitFor(() => expect(iframe()).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "About this mod" }));
    const panel = document.querySelector('[data-help="mod-about"]') as HTMLElement;
    expect(panel.textContent).toContain("Does a thing.");
    expect(panel.textContent).toContain("The map");
    expect(panel.textContent).toContain("Hover a dot.");
    expect(panel.textContent).toContain("Made by Atlas · author: Bobby Yu");
  });

  it("offers no About button for a mod with no help and no description", async () => {
    render(<Tab rows={[mod({ description: "" })]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    expect(screen.queryByRole("button", { name: "About this mod" })).toBeNull();
  });

  it("ends the frame's session when the tab goes away (a tab switch unmounts it)", async () => {
    const view = render(<Tab rows={[mod()]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    view.unmount();
    expect(modFrameClose).toHaveBeenCalledWith("session-1");
  });

  it("ends the session and shows PM's panel when the row says the mod is paused", async () => {
    const view = render(<Tab rows={[mod()]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    view.rerender(
      <Tab
        rows={[
          mod({
            state: standing("paused-by-you", {
              reason: "user",
              text: "Paused by you.",
              fix: "resume",
            }),
          }),
        ]}
      />,
    );
    expect(iframe()).toBeNull();
    expect(modFrameClose).toHaveBeenCalledWith("session-1");
    expect(screen.getByText("Paused by you.")).toBeTruthy();
  });

  it("does not start a frame for a row that is active but not turned on", async () => {
    render(<Tab rows={[mod({ state: { ...RUNNING, running: false } })]} />);
    await act(async () => {});
    expect(iframe()).toBeNull();
    expect(modFrameOpen).not.toHaveBeenCalled();
  });
});

describe("the backend ending the session", () => {
  it("replaces the frame with a panel for a pause, closes the session and reads the rows again", async () => {
    render(<Tab rows={[mod()]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    goodbye("paused");
    expect(iframe()).toBeNull();
    expect(screen.getByText("This mod was paused.")).toBeTruthy();
    expect(modFrameClose).toHaveBeenCalledWith("session-1");
    expect(refresh).toHaveBeenCalled();
    // A paused mod isn't offered a reopen the backend would refuse.
    expect(screen.queryByRole("button", { name: "Open it again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open the Mods tab" }));
    expect(onOpenMods).toHaveBeenCalledOnce();
  });

  it("says a removed mod was removed", async () => {
    render(<Tab rows={[mod()]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    goodbye("uninstalled");
    expect(screen.getByText("This mod was removed.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open it again" })).toBeNull();
  });

  it("opens a fresh frame, and so a fresh session, when the mod was replaced by an update", async () => {
    render(<Tab rows={[mod()]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    goodbye("replaced");
    await waitFor(() => expect(modFrameOpen).toHaveBeenCalledTimes(2));
    expect(modFrameClose).toHaveBeenCalledWith("session-1");
    await waitFor(() => expect(iframe()).not.toBeNull());
    expect(screen.queryByText("This mod's session ended.")).toBeNull();
  });

  it("offers to open it again after any other end, and that starts a new session", async () => {
    render(<Tab rows={[mod()]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    goodbye("something-new");
    expect(screen.getByText("This mod's session ended.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open it again" }));
    await waitFor(() => expect(modFrameOpen).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(iframe()).not.toBeNull());
  });

  it("treats a reason it can't read as an ordinary end", async () => {
    render(<Tab rows={[mod()]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    act(() => channel()({ seq: 1, name: "session.closed", payload: { reason: { x: 1 } } }));
    expect(screen.getByText("This mod's session ended.")).toBeTruthy();
  });
});

describe("a store that closes under the frame", () => {
  it("clears the frame on the vault fault, which sends no goodbye, and brings it back when the store is read again", async () => {
    render(<Tab rows={[mod()]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    act(() => faulted?.());
    expect(iframe()).toBeNull();
    expect(modFrameClose).toHaveBeenCalledWith("session-1");
    expect(screen.getByText(/can't reach your vault/)).toBeTruthy();

    // An unrelated change doesn't bring it back; the store opening (`loaded`) does.
    act(() => changed({ cause: "paused" }));
    expect(iframe()).toBeNull();
    act(() => changed({ cause: "loaded" }));
    await waitFor(() => expect(iframe()).not.toBeNull());
    expect(modFrameOpen).toHaveBeenCalledTimes(2);
  });
});

// #1213: a mod's consent travels with the vault, so a restored or joined vault brings its mods on. On a
// computer that hasn't accepted the Mods notice in this vault, the mod's own tab shows that notice and
// starts nothing; "I understand" there opens the mod.
describe("the Mods notice in front of a mod's frame (#1213)", () => {
  const notAccepted = { accepted: false, problem: null };
  const accepted = { accepted: true, problem: null };

  it("holds a running mod behind the notice on a computer that hasn't accepted it, and starts no frame", async () => {
    modsDisclaimerState.mockResolvedValue(notAccepted);
    render(<Tab rows={[mod()]} />);
    expect(await screen.findByRole("heading", { name: "Before you use mods" })).toBeTruthy();
    // In the mod's tab, under its name: the same notice the Mods tab shows, and its one button.
    expect(screen.getByRole("heading", { level: 1, name: "Acme Tool" })).toBeTruthy();
    expect(screen.getByText("What PM can't check.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "I understand" })).toBeTruthy();
    expect(modFrameOpen).not.toHaveBeenCalled();
    expect(iframe()).toBeNull();
    expect(screen.queryByLabelText("Mod: Acme Tool")).toBeNull();
    // A held tab's notice is a showing of the full notice, counted for this vault on this device like
    // the Mods tab's (what a first-open screen's "Don't show this again" is offered from).
    await waitFor(() =>
      expect(
        JSON.parse(localStorage.getItem("pm.mods.disclaimerShown.vault-a") ?? "{}").shown,
      ).toBe(1),
    );
  });

  it("keeps a running frame, and opens no second one, when a re-read can't tell (a problem)", async () => {
    render(<Tab rows={[mod()]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    const frame = iframe();
    // The backend answers this way, without throwing, when this device's record can't be read for a
    // moment: not a withdrawal, so the mod keeps running and keeps what it hasn't saved.
    modsDisclaimerState.mockResolvedValue({
      accepted: false,
      problem: "PM couldn't read this device's record.",
    });
    await act(async () => changed({ cause: "paused" }));
    expect(modsDisclaimerState).toHaveBeenCalledTimes(2);
    expect(iframe()).toBe(frame);
    expect(modFrameOpen).toHaveBeenCalledOnce();
    expect(modFrameClose).not.toHaveBeenCalled();
    expect(screen.queryByText("Before you use mods")).toBeNull();
  });

  it("opens the mod once I understand is pressed in its tab", async () => {
    modsDisclaimerState.mockResolvedValueOnce(notAccepted).mockResolvedValue(accepted);
    render(<Tab rows={[mod()]} />);
    fireEvent.click(await screen.findByRole("button", { name: "I understand" }));
    await waitFor(() => expect(iframe()).not.toBeNull());
    expect(acceptModsDisclaimer).toHaveBeenCalledOnce();
    expect(modFrameOpen).toHaveBeenCalledOnce();
    expect(modFrameOpen).toHaveBeenCalledWith("acme.tool", expect.any(Function));
    expect(screen.queryByText("Before you use mods")).toBeNull();
  });

  it("keeps holding it, and says so, when the acceptance can't be saved", async () => {
    modsDisclaimerState.mockResolvedValue(notAccepted);
    acceptModsDisclaimer.mockRejectedValue(new Error("PM couldn't write to the vault."));
    render(<Tab rows={[mod()]} />);
    fireEvent.click(await screen.findByRole("button", { name: "I understand" }));
    expect(await screen.findByText("PM couldn't write to the vault.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Before you use mods" })).toBeTruthy();
    expect(modFrameOpen).not.toHaveBeenCalled();
  });

  it("draws nothing, and starts no frame, while the answer is on its way", async () => {
    let answer!: (s: typeof accepted) => void;
    modsDisclaimerState.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const view = render(<Tab rows={[mod()]} />);
    await act(async () => {});
    // No "Loading…" line flashes in front of a mod on a computer that has accepted: nothing at all.
    expect(view.container.textContent).toBe("");
    expect(modFrameOpen).not.toHaveBeenCalled();
    await act(async () => answer(accepted));
    await waitFor(() => expect(iframe()).not.toBeNull());
    expect(screen.queryByText("Before you use mods")).toBeNull();
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("starts no frame when the answer can't be read: the reason and Try again, in the mod's panel", async () => {
    modsDisclaimerState
      .mockRejectedValueOnce(new Error("The vault is busy."))
      .mockResolvedValue(accepted);
    render(<Tab rows={[mod()]} />);
    expect(await screen.findByText("The vault is busy.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Acme Tool" })).toBeTruthy();
    expect(modFrameOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(iframe()).not.toBeNull());
  });

  it("opens a mod straight away on a computer that has accepted, with no notice", async () => {
    render(<Tab rows={[mod()]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    expect(modsDisclaimerState).toHaveBeenCalled();
    expect(screen.queryByText("Before you use mods")).toBeNull();
    expect(screen.queryByRole("button", { name: "I understand" })).toBeNull();
  });

  it("meets the notice when a mod starts again (a Resume) on a computer that hasn't accepted it", async () => {
    modsDisclaimerState.mockResolvedValue(notAccepted);
    const paused = mod({
      state: standing("paused-by-you", { reason: "user", text: "Paused by you.", fix: "resume" }),
    });
    const view = render(<Tab rows={[paused]} />);
    // A paused mod's panel is PM's own, and runs nothing of the mod: no notice in front of it.
    expect(screen.getByText("Paused by you.")).toBeTruthy();
    expect(screen.queryByText("Before you use mods")).toBeNull();
    view.rerender(<Tab rows={[mod()]} />);
    expect(await screen.findByRole("heading", { name: "Before you use mods" })).toBeTruthy();
    expect(modFrameOpen).not.toHaveBeenCalled();
  });

  it("leaves a waiting mod's first-open screen as it is: the notice once, and Turn on, not I understand", async () => {
    modsDisclaimerState.mockResolvedValue(notAccepted);
    render(
      <Tab
        rows={[
          mod({
            tier: "first",
            consented: false,
            state: { ...RUNNING, kind: "waiting-for-you", fix: "turn-on", running: false },
          }),
        ]}
      />,
    );
    await act(async () => {});
    expect(screen.getByRole("heading", { name: "Turn on “Acme Tool”?" })).toBeTruthy();
    expect(screen.getAllByText("What PM can't check.")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "I understand" })).toBeNull();
    expect(modsDisclaimerState).not.toHaveBeenCalled();
    expect(modFrameOpen).not.toHaveBeenCalled();
  });

  it("mounts a mod's frame only in ModTab and in a panel on Focus, and there only inside the notice's gate", () => {
    const sources = Object.entries(
      import.meta.glob<string>(["../../**/*.ts", "../../**/*.tsx"], {
        query: "?raw",
        import: "default",
        eager: true,
      }),
    ).filter(([path]) => !/\.test\.tsx?$/.test(path) && !path.endsWith("/ModFrame.tsx"));
    // Nothing but these two imports the frame component or draws it, so nothing else can mount it.
    const using = sources
      .filter(([, text]) => /["'][^"']*\/ModFrame["']|<ModFrame\b/.test(text))
      .map(([path]) => path.replace(/^.*\//, ""));
    expect(using.sort()).toEqual(["FocusModPanel.tsx", "ModTab.tsx"]);
    // In the panel: one <ModFrame>, straight inside the gate, and only while the mod may run.
    const onFocus = sources.find(([path]) => /\/FocusModPanel\.tsx$/.test(path))?.[1] ?? "";
    expect(onFocus.match(/<ModFrame\b/g)).toHaveLength(1);
    expect(onFocus.match(/<ModsDisclaimerGate\b/g)).toHaveLength(1);
    expect(onFocus).toMatch(
      /&& runs \? \(\s*<ModsDisclaimerGate [^>]*>\s*<div [^>]*>\s*<ModFrame\b[^>]*(?:=>[^>]*)*\/>\s*<\/div>\s*<\/ModsDisclaimerGate>/,
    );
    const tab = sources.find(([path]) => /\/ModTab\.tsx$/.test(path))?.[1] ?? "";
    // In ModTab: one <ModFrame>, inside RunningMod, which isn't exported...
    expect(tab.match(/<ModFrame\b/g)).toHaveLength(1);
    const runningAt = tab.indexOf("function RunningMod(");
    // The next top-level function (exported or not), or the end of the file when none follows.
    const after = tab.slice(runningAt + 1).search(/\n(export )?function /);
    const nextFunction = after === -1 ? tab.length : runningAt + 1 + after;
    expect(tab.indexOf("<ModFrame")).toBeGreaterThan(runningAt);
    expect(tab.indexOf("<ModFrame")).toBeLessThan(nextFunction);
    expect(tab).not.toMatch(/export[^\n]*\bRunningMod\b/);
    // ...and RunningMod is drawn once, between the gate's tags.
    expect(tab.match(/<RunningMod\b/g)).toHaveLength(1);
    const gateOpen = tab.indexOf("<ModsDisclaimerGate");
    const gateClose = tab.indexOf("</ModsDisclaimerGate>");
    const running = tab.indexOf("<RunningMod");
    expect(gateOpen).toBeGreaterThan(-1);
    expect(running).toBeGreaterThan(gateOpen);
    expect(gateClose).toBeGreaterThan(running);
  });
});

describe("a mod waiting for its first open (D17)", () => {
  const waiting = (permissions: ModPermission[] = []) =>
    mod({
      tier: "first",
      consented: false,
      state: { ...RUNNING, kind: "waiting-for-you", fix: "turn-on", running: false },
      permissions,
    });

  it("draws one PM screen with the disclaimer and every permission, and starts no frame", async () => {
    render(
      <Tab
        rows={[
          waiting([
            perm("documents.meta", { why: "To draw the map." }),
            perm("tasks.read"),
            perm("storage", { when: "auto", class: "local", access: "allowed" }),
            perm("ai", { when: "first-use", class: "money", access: "asks" }),
          ]),
        ]}
      />,
    );
    await act(async () => {});
    expect(modFrameOpen).not.toHaveBeenCalled();
    expect(iframe()).toBeNull();
    expect(screen.getByRole("heading", { name: "Turn on “Acme Tool”?" })).toBeTruthy();
    expect(screen.getByText("What PM checks.")).toBeTruthy();
    expect(screen.getByText("What PM can't check.")).toBeTruthy();
    // PM's words for each permission, in the backend's order, with the maker's reason beside them.
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(items[0].textContent).toContain("See your documents' titles");
    expect(items[0].textContent).toContain("The maker says: “To draw the map.”");
    expect(items[1].textContent).toContain("Read your tasks");
    expect(items[2].textContent).toContain("Always on.");
    expect(items[3].textContent).toContain("PM asks you the first time");
  });

  it("turns on with an answer for every permission asked at install, and nothing else", async () => {
    render(
      <Tab
        rows={[
          waiting([
            perm("documents.meta"),
            perm("tasks.read"),
            perm("storage", { when: "auto" }),
            perm("ai", { when: "first-use", class: "money" }),
            perm("calendar.read", { when: "install-then-first-use" }),
          ]),
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(consentMod).toHaveBeenCalledTimes(1));
    expect(consentMod).toHaveBeenCalledWith("acme.tool", {
      "documents.meta": true,
      "tasks.read": true,
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("sends a no for a permission the user turned off", async () => {
    render(<Tab rows={[waiting([perm("documents.meta"), perm("tasks.read")])]} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Allow: Read your tasks/ }));
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(consentMod).toHaveBeenCalled());
    expect(consentMod).toHaveBeenCalledWith("acme.tool", {
      "documents.meta": true,
      "tasks.read": false,
    });
  });

  it("starts a permission the user once refused as a no", async () => {
    render(<Tab rows={[waiting([perm("tasks.read", { decision: "denied" })])]} />);
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(consentMod).toHaveBeenCalled());
    expect(consentMod).toHaveBeenCalledWith("acme.tool", { "tasks.read": false });
  });

  it("can't be pressed twice while it works, and the frame starts only once the row says so", async () => {
    let finish: (v: unknown) => void = () => {};
    consentMod.mockReturnValue(new Promise((resolve) => (finish = resolve)));

    function Harness() {
      const [rows, setRows] = useState([waiting([perm("tasks.read")])]);
      const value = rowsValue(rows, {
        refresh: () => {
          setRows([mod({ tier: "first" })]);
          return Promise.resolve();
        },
      });
      return (
        <ModRowsContext.Provider value={value}>
          <ModTab modId="acme.tool" onOpenMods={onOpenMods} onOpenSettings={onOpenSettings} />
        </ModRowsContext.Provider>
      );
    }
    render(<Harness />);
    const button = screen.getByRole("button", { name: "Turn on" });
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "Turning on…" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Turning on…" }));
    expect(consentMod).toHaveBeenCalledTimes(1);
    expect(modFrameOpen).not.toHaveBeenCalled();
    await act(async () => finish({ state: "active", reason: null, serving: true }));
    await waitFor(() => expect(iframe()).not.toBeNull());
    expect(screen.queryByRole("heading", { name: "Turn on “Acme Tool”?" })).toBeNull();
  });

  it("makes going from one waiting mod's tab to another's a new screen: counted, unticked, its own answers", async () => {
    // The first ever showing is already counted, so the next one is the second and offers the box.
    const KEY = "pm.mods.disclaimerShown.vault-a";
    localStorage.setItem(KEY, JSON.stringify({ v: 1, shown: 1, hide: false }));
    const a = mod({ ...waiting([perm("tasks.read")]), id: "a", name: "Mod A" });
    const b = mod({ ...waiting([perm("documents.meta")]), id: "b", name: "Mod B" });
    const stored = () => JSON.parse(localStorage.getItem(KEY) ?? "{}");
    const tabFor = (modId: string) => (
      <ModRowsContext.Provider value={rowsValue([a, b])}>
        <ModTab modId={modId} onOpenMods={onOpenMods} onOpenSettings={onOpenSettings} />
      </ModRowsContext.Provider>
    );
    const view = render(tabFor("a"));
    await waitFor(() => expect(stored().shown).toBe(2));
    const box = await screen.findByRole("checkbox", { name: "Don't show this again" });
    fireEvent.click(box);
    expect((box as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Allow: Read your tasks/ }));

    view.rerender(tabFor("b"));
    expect(screen.getByRole("heading", { name: "Turn on “Mod B”?" })).toBeTruthy();
    // Mod B's screen is its own showing (the third), with the box unticked.
    await waitFor(() => expect(stored().shown).toBe(3));
    const next = await screen.findByRole("checkbox", { name: "Don't show this again" });
    expect((next as HTMLInputElement).checked).toBe(false);
    // Turn on sends B's own answers, and A's tick was not carried over.
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(consentMod).toHaveBeenCalledTimes(1));
    expect(consentMod).toHaveBeenCalledWith("b", { "documents.meta": true });
    expect(stored().hide).toBe(false);
  });

  it("says why when the backend refuses, keeps the screen, and lets the user try again", async () => {
    consentMod.mockRejectedValueOnce({ code: "grant-refused", message: "That isn't allowed." });
    render(<Tab rows={[waiting([perm("tasks.read")])]} />);
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(await screen.findByText("That isn't allowed.")).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
    expect(iframe()).toBeNull();
    const again = screen.getByRole("button", { name: "Turn on" });
    expect(again.hasAttribute("disabled")).toBe(false);
    fireEvent.click(again);
    await waitFor(() => expect(consentMod).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("That isn't allowed.")).toBeNull());
  });

  it("lists the sites a mod may reach as plain text", async () => {
    render(
      <Tab
        rows={[
          {
            ...waiting([perm("internet", { class: "egress" })]),
            internetHosts: ["api.example.com"],
          },
        ]}
      />,
    );
    expect(screen.getByText("Sites it may reach: api.example.com")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("warns about a mod nobody has checked, and not about one somebody has", () => {
    const view = render(<Tab rows={[{ ...waiting(), tier: "third", signed: false }]} />);
    expect(screen.getByText("Third party")).toBeTruthy();
    expect(screen.getByText(/Nobody has checked this mod/)).toBeTruthy();
    view.rerender(<Tab rows={[waiting()]} />);
    expect(screen.queryByText(/Nobody has checked this mod/)).toBeNull();
  });
});

describe("a mod that can't run", () => {
  it("shows an installing placeholder with the backend's sentence, and no frame", async () => {
    render(
      <Tab
        rows={[
          mod({
            state: standing("installing", {
              state: "installing",
              text: "Installing. If it doesn't finish, PM tries again at the next safety list check.",
            }),
          }),
        ]}
      />,
    );
    await act(async () => {});
    expect(screen.getByRole("heading", { name: "Installing “Acme Tool”" })).toBeTruthy();
    expect(screen.getByText(/PM tries again at the next safety list check/)).toBeTruthy();
    expect(modFrameOpen).not.toHaveBeenCalled();
  });

  const pending = () =>
    mod({
      pending: true,
      state: standing("installing", {
        state: "installing",
        text: "Installing. If it doesn't finish, PM tries again at the next safety list check.",
      }),
    });

  it("offers Try now only for a mod that has no row yet, and reads the rows again after it", async () => {
    render(<Tab rows={[pending()]} />);
    await act(async () => {});
    expect(screen.getByText(/PM tries again at the next safety list check/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try now" }));
    await waitFor(() => expect(retryAutoInstall).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    // Nothing was wrong, so nothing is said.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(modFrameOpen).not.toHaveBeenCalled();
    cleanup();
    // A real row that is installing has nothing to try: the backend's own pass owns it.
    render(
      <Tab
        rows={[
          mod({ state: standing("installing", { state: "installing", text: "Installing." }) }),
        ]}
      />,
    );
    expect(screen.queryByRole("button", { name: "Try now" })).toBeNull();
  });

  it("says in the backend's words when Try now couldn't reach the internet, and when it refused", async () => {
    retryAutoInstall.mockResolvedValueOnce({
      fetched: false,
      problem: "PM couldn't reach the internet just now. It tries again on its own.",
    });
    render(<Tab rows={[pending()]} />);
    fireEvent.click(screen.getByRole("button", { name: "Try now" }));
    expect(await screen.findByText(/couldn't reach the internet just now/)).toBeTruthy();
    // The next press clears the old sentence while it works; a typed refusal shows through the store.
    retryAutoInstall.mockRejectedValueOnce({
      code: "no-store",
      message: "PM's data isn't open here.",
    });
    fireEvent.click(screen.getByRole("button", { name: "Try now" }));
    expect(await screen.findByText("PM's data isn't open here.")).toBeTruthy();
    expect(screen.queryByText(/couldn't reach the internet just now/)).toBeNull();
  });

  it("can't send Try now twice while one is running", async () => {
    let finish: (v: { fetched: boolean; problem: null }) => void = () => {};
    retryAutoInstall.mockReturnValueOnce(new Promise((r) => (finish = r)));
    render(<Tab rows={[pending()]} />);
    const button = screen.getByRole("button", { name: "Try now" });
    fireEvent.click(button);
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(button);
    expect(retryAutoInstall).toHaveBeenCalledTimes(1);
    await act(async () => finish({ fetched: true, problem: null }));
  });

  it("keeps the installing placeholder across a tab switch, because the row is what holds it", async () => {
    const rows = [
      mod({ state: standing("installing", { state: "installing", text: "Installing." }) }),
    ];
    const first = render(<Tab rows={rows} />);
    first.unmount();
    render(<Tab rows={rows} />);
    expect(screen.getByRole("heading", { name: "Installing “Acme Tool”" })).toBeTruthy();
  });

  it("resumes a mod the user paused, then reads the rows again", async () => {
    render(
      <Tab
        rows={[
          mod({
            state: standing("paused-by-you", {
              reason: "user",
              text: "Paused by you.",
              fix: "resume",
            }),
          }),
        ]}
      />,
    );
    expect(screen.getByText("Paused by you.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(resumeMod).toHaveBeenCalledWith("acme.tool"));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("offers Resume for a frozen mod, in the backend's sentence", () => {
    render(
      <Tab
        rows={[
          mod({
            state: standing("paused-frozen", {
              reason: "frozen",
              text: "Acme Tool stopped responding, and PM paused it so the rest of PM keeps working.",
              fix: "resume",
            }),
          }),
        ]}
      />,
    );
    expect(screen.getByText(/stopped responding/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
  });

  it("shows a refused resume's own words and reads the rows again", async () => {
    resumeMod.mockRejectedValueOnce({
      code: "safety-list",
      message: "The safety list still names it.",
    });
    render(
      <Tab
        rows={[
          mod({
            state: standing("paused-by-you", {
              reason: "user",
              text: "Paused by you.",
              fix: "resume",
            }),
          }),
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(await screen.findByText("The safety list still names it.")).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Resume" }).hasAttribute("disabled")).toBe(false);
  });

  it("offers no Resume for a pause the safety list owns, only the way to the Mods tab", () => {
    render(
      <Tab
        rows={[
          mod({
            state: standing("paused-by-safety-list", {
              reason: "blacklist",
              text: "Paused while we fix a problem: It loses notes.",
            }),
          }),
        ]}
      />,
    );
    expect(screen.getByText(/It loses notes/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open the Mods tab" }));
    expect(onOpenMods).toHaveBeenCalledOnce();
  });

  it("points a mod paused for developer mode at Settings, where that switch is", () => {
    render(
      <Tab
        rows={[
          mod({
            tier: "third",
            state: standing("paused-dev-mode", {
              reason: "dev-mode",
              text: "Paused because developer mode is off. Turn developer mode on to use it again.",
            }),
          }),
        ]}
      />,
    );
    expect(screen.getByText(/developer mode is off/)).toBeTruthy();
    expect(screen.getByText(/under Developer/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Settings" }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it("opens Settings on its Developer page, not on whatever page it was last on", () => {
    render(<Tab rows={[mod({ tier: "third", state: pausedForDevMode() })]} />);
    fireEvent.click(screen.getByRole("button", { name: "Open Settings" }));
    expect(onOpenSettings).toHaveBeenCalledExactlyOnceWith("developer");
  });

  it("puts a 'Developer mode off' mark at the top, next to the mod's name", () => {
    render(<Tab rows={[mod({ tier: "third", state: pausedForDevMode() })]} />);
    const heading = screen.getByRole("heading", { level: 1, name: "Acme Tool" });
    const mark = screen.getByText("Developer mode off");
    // In the header row with the name, not in the body below it and not inside the name itself.
    expect(mark.parentElement).toBe(heading.parentElement);
    expect(mark.getAttribute("data-help")).toBe("mod-dev-mode-off");
    expect(heading.contains(mark)).toBe(false);
    expect(HELP["mod-dev-mode-off"]?.title).toBeTruthy();
  });

  it.each([
    ["paused-by-you", "resume"],
    ["paused-other", "none"],
    ["paused-frozen", "resume"],
    ["paused-by-safety-list", "none"],
    ["removed-by-safety-list", "uninstall"],
    ["files-missing", "repair"],
    ["parked", "none"],
    ["installing", "none"],
  ] as const)("has no such mark, and no Open Settings, for a mod that is %s", (kind, fix) => {
    render(<Tab rows={[mod({ state: standing(kind, { text: "Some sentence.", fix }) })]} />);
    expect(screen.getByText("Some sentence.")).toBeTruthy();
    expect(screen.queryByText("Developer mode off")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Settings" })).toBeNull();
  });

  it("has no such mark on a mod that is waiting to be turned on, or one that is running", async () => {
    render(<Tab rows={[mod({ consented: false, state: standing("waiting-for-you") })]} />);
    expect(screen.queryByText("Developer mode off")).toBeNull();
    cleanup();
    render(<Tab rows={[mod()]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    expect(screen.queryByText("Developer mode off")).toBeNull();
  });

  it("offers Repair for a mod whose files are missing, and reads the rows after", async () => {
    render(
      <Tab
        rows={[
          mod({
            state: standing("files-missing", {
              state: "parked",
              reason: "files-missing",
              text: "Install Acme Tool to get this back.",
              fix: "repair",
            }),
          }),
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Repair" }));
    await waitFor(() => expect(repairMod).toHaveBeenCalledWith("acme.tool"));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("sends a removed mod to the Mods tab, where it is uninstalled", () => {
    render(
      <Tab
        rows={[
          mod({
            state: standing("removed-by-safety-list", {
              reason: "blacklist-removed",
              text: "PM's safety list removed it: It sends your documents elsewhere.",
              fix: "uninstall",
            }),
          }),
        ]}
      />,
    );
    expect(screen.getByText(/removed it/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open the Mods tab" }));
    expect(onOpenMods).toHaveBeenCalledOnce();
  });

  it("says a mod that isn't in the list isn't installed", () => {
    render(<Tab rows={[]} />);
    expect(screen.getByRole("heading", { name: "This mod isn't installed" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open the Mods tab" }));
    expect(onOpenMods).toHaveBeenCalledOnce();
    expect(modFrameOpen).not.toHaveBeenCalled();
  });

  it("waits for the first read, and offers to try again when it failed", () => {
    const view = render(<Tab rows={[]} extra={{ loaded: false }} />);
    expect(screen.getByText("Loading…")).toBeTruthy();
    view.rerender(<Tab rows={[]} extra={{ loaded: false, problem: "PM is locked." }} />);
    expect(screen.getByText(/PM is locked\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refresh).toHaveBeenCalled();
  });
});

describe("what a mod supplied is plain text", () => {
  const hostile = '<img src=x onerror="alert(1)"><b>bold</b>';

  it("never becomes markup on the first-open screen, in its name, description, author or reasons", () => {
    render(
      <Tab
        rows={[
          mod({
            name: hostile,
            description: hostile,
            author: hostile,
            consented: false,
            state: { ...RUNNING, kind: "waiting-for-you", fix: "turn-on", running: false },
            permissions: [perm("tasks.read", { why: hostile })],
            internetHosts: [hostile],
          }),
        ]}
      />,
    );
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("b")).toBeNull();
    expect(
      screen.getAllByText(new RegExp(hostile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).length,
    ).toBeGreaterThan(0);
  });

  it("loses direction-changing characters and line breaks on the first-open screen", () => {
    render(
      <Tab
        rows={[
          mod({
            name: `Ac${RLO}me`,
            description: "one\nPM says: fine",
            author: `Mal${LRI}lory`,
            authors: ["Ann Lee"],
            consented: false,
            state: { ...RUNNING, kind: "waiting-for-you", fix: "turn-on", running: false },
            permissions: [perm("tasks.read", { why: `to\nmap${RLO}` })],
            internetHosts: [`h${RLO}.example`],
          }),
        ]}
      />,
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("Turn on “Ac me”?");
    expect(text).toContain("one PM says: fine");
    expect(text).toContain("Made by Mal lory · author: Ann Lee");
    expect(text).toContain("The maker says: “to map”");
    expect(text).toContain("Sites it may reach: h .example");
    expect(text).not.toContain(RLO);
    expect(text).not.toContain(LRI);
  });

  it("never becomes markup on a status panel", () => {
    render(
      <Tab
        rows={[
          mod({
            name: hostile,
            state: standing("paused-by-you", { reason: "user", text: hostile, fix: "resume" }),
          }),
        ]}
      />,
    );
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("b")).toBeNull();
  });
});

describe("help", () => {
  it("has an entry for every help id the Mods surfaces name", () => {
    const sources = Object.entries(
      import.meta.glob<string>(["./*.tsx", "../../lib/nav.ts"], {
        query: "?raw",
        import: "default",
        eager: true,
      }),
    ).filter(([path]) => !/\.test\.tsx$/.test(path));
    const named = new Set<string>();
    for (const [, text] of sources) {
      for (const m of text.matchAll(/(?:data-help|helpId|HELP_ID)\W{1,4}"([a-z][a-z0-9-]*)"/g)) {
        named.add(m[1]);
      }
    }
    expect([...named].sort()).toEqual(
      expect.arrayContaining([
        "mod-about",
        "mod-first-open",
        "mod-tab-status",
        "mods-permission-prompt",
        "mods-view",
        "nav-mod-tab",
        "nav-mods",
      ]),
    );
    for (const id of named) expect(HELP[id], id).toBeDefined();
  });
});

// In-flight work lives in lib/modActions (the Mods tab's rows use it too), because the tab router
// unmounts a view on every switch and the backend keeps working: a view that comes back must see the
// work still going, not an idle button that invites a second press.
describe("work in flight outlives the tab", () => {
  const waitingRow = (permissions: ModPermission[]) =>
    mod({
      tier: "first",
      consented: false,
      state: { ...RUNNING, kind: "waiting-for-you", fix: "turn-on", running: false },
      permissions,
    });
  const paused = () =>
    mod({ state: standing("paused-by-you", { reason: "user", text: "Paused.", fix: "resume" }) });

  it("Resume pressed here, then leaving and coming back, still shows Resuming and can't be sent twice", async () => {
    let finish: (v: unknown) => void = () => {};
    resumeMod.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const first = render(<Tab rows={[paused()]} />);
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(await screen.findByText("Resuming…")).toBeTruthy();
    first.unmount();

    render(<Tab rows={[paused()]} />);
    expect(screen.getByText("Resuming…")).toBeTruthy();
    const again = screen.getByRole("button", { name: "Resume" }) as HTMLButtonElement;
    expect(again.disabled).toBe(true);
    fireEvent.click(again);
    expect(resumeMod).toHaveBeenCalledTimes(1);
    await act(async () => finish({ state: "active", reason: null, serving: true }));
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Resume" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
  });

  it("a refusal that arrives while the tab was away is waiting when it comes back", async () => {
    let refuse: (e: unknown) => void = () => {};
    repairMod.mockReturnValue(new Promise((_, reject) => (refuse = reject)));
    const row = () =>
      mod({
        state: standing("files-changed", { reason: "files-changed", text: "x", fix: "repair" }),
      });
    const first = render(<Tab rows={[row()]} />);
    fireEvent.click(screen.getByRole("button", { name: "Repair" }));
    await screen.findByText("Repairing…");
    first.unmount();
    await act(async () => refuse({ code: "offline", message: "PM couldn't reach the catalogue." }));
    render(<Tab rows={[row()]} />);
    expect(screen.getByText("PM couldn't reach the catalogue.")).toBeTruthy();
  });

  it("a Resume pressed in the Mods tab's row shows here as in progress too (one key per mod)", async () => {
    let finish: (v: unknown) => void = () => {};
    resumeMod.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    void runModAction("acme.tool", "Resuming", "x", () => resumeMod("acme.tool"));
    render(<Tab rows={[paused()]} />);
    expect(screen.getByText("Resuming…")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Resume" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await act(async () => finish({}));
  });

  it("Turn on pressed here shows Turning on after a switch away and back, and can't be sent twice", async () => {
    let finish: (v: unknown) => void = () => {};
    consentMod.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const row = () => [waitingRow([perm("tasks.read")])];
    const first = render(<Tab rows={row()} />);
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    first.unmount();
    render(<Tab rows={row()} />);
    const button = screen.getByRole("button", { name: "Turning on…" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(consentMod).toHaveBeenCalledTimes(1);
    await act(async () => finish({ state: "active", reason: null, serving: true }));
  });

  it("when PM turned it on but the rows can't be read again, says so and offers to read them", async () => {
    // The backend accepted the answers; the row still says waiting. Without this the button just sits
    // on "Turning on…" for ever with nothing to say why.
    const stale = [waitingRow([perm("tasks.read")])];
    render(<Tab rows={stale} extra={{ problem: "PM is locked." }} />);
    await act(async () => {});
    // Nothing is said before the answers were accepted: an old problem isn't this one.
    expect(screen.queryByText(/PM turned it on, but/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(
      await screen.findByText(
        /PM turned it on, but couldn't read the list of mods again: PM is locked\./,
      ),
    ).toBeTruthy();
    expect((screen.getByRole("button", { name: "Turn on" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    refresh.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Read the list again" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(consentMod).toHaveBeenCalledTimes(1);
  });

  it("clips a name of stacked marks to its own heading, and draws it cleaned", () => {
    render(
      <Tab
        rows={[
          mod({
            name: `A${MARK_ABOVE.repeat(39)}`,
            state: standing("paused-by-you", { text: "Paused.", fix: "resume" }),
          }),
        ]}
      />,
    );
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe(`A${MARK_ABOVE.repeat(3)}`);
    expect(heading.className).toContain("overflow-hidden");
  });

  it("draws a name with a direction override as one plain line, in the panel and in the frame's band", async () => {
    render(<Tab rows={[mod({ name: `Ac${RLO}me` })]} />);
    await waitFor(() => expect(iframe()).not.toBeNull());
    expect(screen.getByLabelText("Mod: Ac me")).toBeTruthy();
  });
});
