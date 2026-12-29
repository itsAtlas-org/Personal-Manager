// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The vault-recovery path announces its failures.
//
// This is the reason `Callout` owns the live region rather than leaving it to each call site. Every
// screen in this path is a DEAD END by construction: the app is not running yet, the vault is not
// open, and the tinted line under the button is the only evidence that pressing it did anything at
// all. Before this batch that line was a bare `<p>` with a `--st-due` tint and no role — a sighted
// user saw red, and a screen-reader user heard silence and a button that still said "Continue".
//
// So the assertion here is `role="alert"`, not "the text is on screen". `getByText` would pass on
// the old markup and prove nothing; the announcement IS the fix. It is also asserted to appear only
// on failure, because an alert that is already in the DOM at first render is inconsistently
// announced by assistive tech — that asymmetry is what `live` exists to express.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeletedVaultNotice, RepairAccessButton } from "./VaultRecovery";

const acknowledgeDeletedSharedVault = vi.fn();
const repairVaultAccess = vi.fn();

vi.mock("../lib/ipc", () => ({
  acknowledgeDeletedSharedVault: () => acknowledgeDeletedSharedVault(),
  repairVaultAccess: () => repairVaultAccess(),
}));

// The desktop the screen thinks it is on (a constant read from the browser at load, so a getter).
const desktop = vi.hoisted(() => ({ is: "windows" as "windows" | "mac" | "linux" }));
vi.mock("../lib/setupGuide", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get PLATFORM() {
    return desktop.is;
  },
}));

// `<Button>` reaches for `useTheme`, and the real provider pulls in IPC. Same stub the other
// component tests use.
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    modePref: "system",
    modeSource: "system",
    accent: "ink",
    depth: "standard",
    autoLocation: "",
    teachVisible: true,
    setSystem: () => {},
    setModePref: () => {},
    setAccent: () => {},
    setDepth: () => {},
    setAutoLocation: () => {},
    setTeachVisible: () => {},
  }),
}));

const NOTICE = { folder: "D:\\Shared\\PM", deleted_at: "2025-01-02T12:00:00Z" };

beforeEach(() => {
  vi.clearAllMocks();
  desktop.is = "windows";
});

afterEach(cleanup);

describe("DeletedVaultNotice — the switch-back failure announces", () => {
  it("has no live region until something actually fails", () => {
    render(<DeletedVaultNotice notice={NOTICE} onAcknowledged={() => {}} />);

    // The standing explanation above the button is prose, not an alert. If this ever starts
    // matching, a `live={false}` has been dropped and the whole screen shouts on arrival.
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("announces the backend's refusal, rather than only tinting it red", async () => {
    acknowledgeDeletedSharedVault.mockRejectedValue(new Error("the vault folder is read-only"));
    const onAcknowledged = vi.fn();
    render(<DeletedVaultNotice notice={NOTICE} onAcknowledged={onAcknowledged} />);

    fireEvent.click(screen.getByRole("button", { name: /continue/i }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/read-only/i);
    // Exactly one live region: a second would announce the same sentence twice.
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    // The screen did NOT move on — which is precisely why the message has to be heard.
    expect(onAcknowledged).not.toHaveBeenCalled();
  });

  it("keeps the tint on the tone token, so no hex can creep back in", async () => {
    acknowledgeDeletedSharedVault.mockRejectedValue(new Error("nope"));
    render(<DeletedVaultNotice notice={NOTICE} onAcknowledged={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /continue/i }));

    const alert = await screen.findByRole("alert");
    const style = alert.getAttribute("style") ?? "";
    expect(style).toContain("--st-due");
    expect(style).not.toContain("#");
  });

  it("leaves the screen silent when the switch-back succeeds", async () => {
    acknowledgeDeletedSharedVault.mockResolvedValue(undefined);
    const onAcknowledged = vi.fn();
    render(<DeletedVaultNotice notice={NOTICE} onAcknowledged={onAcknowledged} />);

    fireEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => expect(onAcknowledged).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

// When Repair access itself fails, the block under the button is the only way forward the screen
// offers. Its recipe is PowerShell and its "re-add you" path is a button only Windows has, so both
// are Windows-only; a Mac or Linux gets the same advice in words, and no commands that can't run.
describe("RepairAccessButton — what it says when the repair fails", () => {
  async function failTheRepair() {
    repairVaultAccess.mockRejectedValue(new Error("the folder said no"));
    render(<RepairAccessButton path="/srv/shared/pm" onRepaired={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Repair access" }));
    await screen.findByText(/the folder said no/);
  }

  it("gives Windows the administrator recipe and the page Manage sharing is on", async () => {
    await failTheRepair();

    expect(screen.getByText(/open PowerShell as Administrator/)).toBeTruthy();
    expect(screen.getByText(/^icacls /)).toBeTruthy();
    expect(screen.getByText(/^takeown /)).toBeTruthy();
    // The page the vault card is on today. "Settings → Vault" named a page that no longer exists.
    expect(screen.getByText(/Settings → Data & Security → Manage sharing\./)).toBeTruthy();
    expect(screen.queryByText(/Settings → Vault/)).toBeNull();
  });

  it.each(["linux", "mac"] as const)(
    "gives %s the same advice with no Windows commands",
    async (os) => {
      desktop.is = os;
      await failTheRepair();

      expect(
        screen.getByText(/give this account read and write access to the vault's folder again/),
      ).toBeTruthy();
      expect(
        screen.getByText(/ask them to give your account access to the folder again/),
      ).toBeTruthy();
      expect(screen.queryByText(/PowerShell/)).toBeNull();
      expect(screen.queryByText(/icacls|takeown/)).toBeNull();
      expect(screen.queryByText(/Manage sharing/)).toBeNull();
    },
  );
});
