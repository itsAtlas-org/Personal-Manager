// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// What a refused join says.
//
// "The folder won't open for this account" is the one join failure the joiner cannot fix alone, so
// the sentence has to send them to the right person with instructions that person can follow. The
// account picker behind "Manage sharing" exists on Windows only, while joining by hand is offered on
// a Mac and on Linux too: there the old sentence named a Windows account and a button nobody has.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { VaultError } from "../lib/ipc";
import type { VaultFault } from "../lib/types";

// The desktop the screen thinks it is on (a constant read from the browser at load, so a getter).
const desktop = vi.hoisted(() => ({ is: "windows" as "windows" | "mac" | "linux" }));
vi.mock("../lib/setupGuide", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get PLATFORM() {
    return desktop.is;
  },
}));

import { joinErrorMessage } from "./VaultJoin";

const denied = (): VaultError =>
  new VaultError({
    code: "denied",
    op: "join the shared vault",
    path: "/srv/shared/pm",
    message: "the backend's own sentence",
  } as VaultFault);

beforeEach(() => {
  desktop.is = "windows";
});

describe("joinErrorMessage — the folder refuses this account", () => {
  it("sends a Windows joiner to the owner's Manage sharing, on the page it lives on", () => {
    const said = joinErrorMessage(denied());

    expect(said).toContain("add this Windows account");
    expect(said).toContain("Settings → Data & Security → Manage sharing");
    // The page was once called Vault; nothing by that name is in Settings now.
    expect(said).not.toContain("Settings → Vault");
    expect(said).toContain("Repair access");
  });

  it.each(["linux", "mac"] as const)(
    "names no Windows account or Windows-only button on %s",
    (os) => {
      desktop.is = os;
      const said = joinErrorMessage(denied());

      expect(said).not.toMatch(/Windows|Manage sharing/);
      expect(said).toContain("needs to give this account access to the folder");
      // The owner's own way out is the same button everywhere.
      expect(said).toContain("Repair access");
    },
  );

  it("never passes a refusal off as a wrong passphrase, on any desktop", () => {
    for (const os of ["windows", "linux", "mac"] as const) {
      desktop.is = os;
      expect(joinErrorMessage(denied())).not.toMatch(/passphrase/i);
    }
  });

  it("still shows any other failure as the backend worded it", () => {
    expect(joinErrorMessage("something else went wrong")).toBe("something else went wrong");
  });
});
