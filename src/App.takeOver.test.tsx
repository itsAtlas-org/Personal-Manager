// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM takes a shared vault back from another account. The backend says so once it has the vault, but the
// store may still be closed (that account changed the passphrase), and a Rebuild that the hand-off cut off
// is still owed.

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { settingsFor } from "./lib/directProvidersFixture";
import { orRow, routeView } from "./lib/routeFixture";

const m = vi.hoisted(() => ({
  calls: [] as string[],
  acquired: [] as Array<() => void>,
  curtain: [] as Array<(e: unknown) => void>,
  lock: { active: true } as Record<string, unknown>,
  needsUnlock: false,
  fault: null as unknown,
  notice: null as string | null,
  deleted: null as unknown,
  unfinished: false,
  fresh: null as unknown,
  onboarded: true,
  settings: null as unknown,
}));

vi.mock("./lib/ipc", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const stub = Object.fromEntries(
    Object.keys(real).map((k) => [
      k,
      k.startsWith("on") ? () => Promise.resolve(() => {}) : () => Promise.resolve(null),
    ]),
  );
  const heard =
    <T,>(all: T[]) =>
    (h: T) => {
      all.push(h);
      return Promise.resolve(() => {});
    };
  return {
    ...stub,
    // As the backend does: it reads the store, so it fails while that is closed.
    aiProviderStatus: () =>
      m.needsUnlock || !m.lock.active
        ? Promise.reject(new Error("the vault is locked"))
        : Promise.resolve({
            onboarding_done: m.onboarded,
            has_cloud_key: m.onboarded,
            local_configured: false,
          }),
    vaultLockStatus: () => Promise.resolve(m.lock),
    vaultStatus: () =>
      Promise.resolve({
        mode: "passphrase",
        needs_unlock: m.needsUnlock,
        fault: m.fault,
        notice: m.notice,
        deleted_notice: m.deleted,
        change_unfinished: m.unfinished,
        fresh_start: m.fresh,
      }),
    resumeRebuild: () => {
      m.calls.push("resumeRebuild");
      return Promise.resolve(false);
    },
    listSharedVaults: () => Promise.resolve([]),
    listConversations: () => Promise.resolve([]),
    listProjects: () => Promise.resolve([]),
    listArchivedProjects: () => Promise.resolve([]),
    getSettings: () => Promise.resolve(m.settings),
    onVaultAcquired: heard(m.acquired),
    onVaultCurtain: heard(m.curtain),
  };
});

import App from "./App";
import { CapabilityProvider } from "./lib/capabilities";
import { ThemeProvider, UserTimeProvider } from "./theme";

const theirs = {
  active: false,
  contended: true,
  stale: false,
  half_changed: false,
  checking: false,
  requesting: false,
  unseen: false,
  problem: null,
  other_profile: "Ramit",
};

beforeEach(async () => {
  // Emptied rather than replaced: the stubs above hold on to these very lists.
  for (const list of [m.calls, m.acquired, m.curtain]) list.length = 0;
  m.needsUnlock = false;
  m.fault = m.notice = m.deleted = m.fresh = null;
  m.unfinished = false;
  m.onboarded = true;
  m.lock = { ...theirs, active: true, contended: false };
  m.settings = settingsFor({ chat_route: routeView([orRow("a/b")], false) });
  render(
    <ThemeProvider>
      <UserTimeProvider surface="main">
        <CapabilityProvider>
          <App />
        </CapabilityProvider>
      </UserTimeProvider>
    </ThemeProvider>,
  );
  await waitFor(() => expect(m.calls).toEqual(["resumeRebuild"]));
  // Handed over to the other account.
  m.lock = theirs;
  await act(async () => m.curtain.forEach((h) => h({ reason: "handed-off" })));
  await screen.findByText("Now active in another profile");
});
afterEach(cleanup);

async function takeItBack() {
  m.lock = { ...theirs, active: true, contended: false };
  await act(async () => m.acquired.forEach((h) => h()));
}

it("goes on with the Rebuild that the hand-off cut off", async () => {
  await takeItBack();
  await waitFor(() => expect(screen.queryByText("Now active in another profile")).toBeNull());
  expect(m.calls).toEqual(["resumeRebuild", "resumeRebuild"]);
  expect(screen.queryByText("Unlock your vault")).toBeNull();
});

it("asks for the passphrase after a vault was put right that this account has no key for", async () => {
  m.fault = { code: "half-changed", op: "", path: null, message: "It stopped." };
  m.needsUnlock = true;
  await takeItBack();
  const again = await screen.findByRole("button", { name: "Try again" });
  // The vault is put back, and is locked now: no store is open for the rest of the app to read.
  m.fault = null;
  m.notice = "PM has kept the vault as it was.";
  await act(async () => again.click());
  expect(await screen.findByText("Unlock your vault")).toBeTruthy();
  expect(screen.getAllByText(m.notice).length).toBeGreaterThan(0);
});

it("has a way on from a deleted vault, with a change to it unfinished too", async () => {
  m.deleted = { folder: "/shared/vault", deleted_at: null };
  m.fault = { code: "half-changed", op: "", path: null, message: "It isn't there." };
  m.needsUnlock = true;
  await takeItBack();
  await screen.findByRole("heading", { name: "The shared vault was deleted" });
  cleanup();
  // The ordinary switch is refused then.
  m.unfinished = true;
  render(
    <ThemeProvider>
      <UserTimeProvider surface="main">
        <CapabilityProvider>
          <App />
        </CapabilityProvider>
      </UserTimeProvider>
    </ThemeProvider>,
  );
  expect(await screen.findByRole("button", { name: /^Leave this vault/ })).toBeTruthy();
  expect(screen.queryByText("The shared vault was deleted")).toBeNull();
});

it("says where the old vault is after a fresh start, on the first page and in the app", async () => {
  m.fresh = { id: "vault-put-aside-2020-03-04-1", folder: "/data/pm/the-old-one" };
  m.lock = { ...theirs, active: true, contended: false };
  for (const [onboarded, page] of [
    [false, "Welcome to PM"],
    [true, "Focus"],
  ] as const) {
    cleanup();
    m.onboarded = onboarded;
    render(
      <ThemeProvider>
        <UserTimeProvider surface="main">
          <CapabilityProvider>
            <App />
          </CapabilityProvider>
        </UserTimeProvider>
      </ThemeProvider>,
    );
    expect((await screen.findAllByText(page)).length).toBeGreaterThan(0);
    expect(screen.getByText("/data/pm/the-old-one")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete it…" })).toBeTruthy();
  }
});

it("asks for the passphrase when it was changed meanwhile", async () => {
  m.needsUnlock = true;
  await takeItBack();
  expect(await screen.findByText("Unlock your vault")).toBeTruthy();
  expect(m.calls).toEqual(["resumeRebuild"]);
});
