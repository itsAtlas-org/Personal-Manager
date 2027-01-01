// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LinkDifference, LinkedDevice, LinkedDevices } from "../../lib/types";

const PHONE: LinkedDevice = {
  link: "a1",
  stage: "linked",
  code: null,
  picture: [],
  code_ends: null,
  name: "Pixel",
  check_number: "104 812",
  paired_at: "2027-01-01T10:00:00.000Z",
  met_at: "2027-01-01T12:00:00.000Z",
  phase: "open",
  route: "direct",
  why: null,
  up_to_date: true,
  trouble: null,
  elsewhere: false,
};
const rust = vi.hoisted(() => ({
  all: null as LinkedDevices | null,
  both: [] as LinkDifference[],
  changed: () => {},
  invite: vi.fn(async () => {}),
  agree: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
  cancel: vi.fn(async () => {}),
  settings: vi.fn(async () => {}),
  sharesVoice: vi.fn(async () => {}),
  voiceOffered: vi.fn(async () => {}),
  ended: vi.fn(async () => {}),
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  linkedDevices: async () => rust.all,
  linkedDifferences: async () => rust.both,
  linkedInvite: rust.invite,
  linkedAgree: rust.agree,
  linkedRemove: rust.remove,
  linkedCancel: rust.cancel,
  linkedSettings: rust.settings,
  linkedSharesVoice: rust.sharesVoice,
  linkedVoiceOffered: rust.voiceOffered,
  linkedEndedRead: rust.ended,
  onLinkedChanged: async (then: () => void) => {
    rust.changed = then;
    return () => {};
  },
}));

import { DevicesSettings } from "./DevicesSettings";

const made = (links: Partial<LinkedDevice>[], more: Partial<LinkedDevices> = {}) => {
  rust.all = {
    name: "Laptop",
    relay: false,
    takes_health: true,
    shares_voice: false,
    voice_offered: null,
    ended: null,
    joined: [],
    links: links.map((l) => ({ ...PHONE, ...l })),
    ...more,
  };
};
async function open() {
  const shown = render(<DevicesSettings />);
  await act(async () => {});
  return shown;
}
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  rust.both = [];
});

describe("The linked phone on the Dev tab", () => {
  it("connects to nothing by itself, and shows a code once it is asked for", async () => {
    made([]);
    await open();
    expect(rust.invite).not.toHaveBeenCalled();
    made([{ stage: "inviting", name: "", code: "PMLINK1-ABC", picture: ["10", "01"] }]);
    await press("Link a phone");
    expect(rust.invite).toHaveBeenCalledOnce();
    expect(screen.getByRole("img", { name: "The code for your phone’s camera" })).toBeTruthy();
    await press("Cancel");
    expect(rust.cancel).toHaveBeenCalledOnce();
  });

  it("takes a code back that nobody looks at any more", async () => {
    made([{ stage: "inviting", code: "PMLINK1-ABC", picture: ["1"] }]);
    const { unmount } = await open();
    unmount();
    expect(rust.cancel).toHaveBeenCalledOnce();
  });

  it("asks whether the digits are the same, and says what Rust says next", async () => {
    made([{ stage: "check" }]);
    await open();
    expect(screen.getByText("104 812")).toBeTruthy();
    made([{}]);
    await press("They are the same");
    expect(rust.agree).toHaveBeenCalledWith("a1");
    expect(screen.getByText("Connected. Everything is up to date.")).toBeTruthy();
    made([{ phase: "looking", why: "no_direct_path", up_to_date: null }]);
    await act(async () => rust.changed());
    expect(screen.getByText(/Nothing is sent, and PM keeps trying/)).toBeTruthy();
    expect(screen.getByText(/^Last met/)).toBeTruthy();
  });

  it("removes a device only after a second yes", async () => {
    made([{}]);
    await open();
    await press("Remove");
    expect(rust.remove).not.toHaveBeenCalled();
    const ask = screen.getByRole("dialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Remove" }));
    await act(async () => {});
    expect(rust.remove).toHaveBeenCalledWith("a1");
  });

  it("knows one voice with the phone only when asked to, and takes another one only with a yes", async () => {
    made([{}]);
    await open();
    const both = screen.getByRole("switch", { name: "One voice for both" });
    expect(both.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(both);
    await act(async () => {});
    expect(rust.sharesVoice).toHaveBeenCalledWith(true);

    made([{}], { shares_voice: true, voice_offered: "Pixel" });
    await act(async () => rust.changed());
    expect(screen.getByText(/were read again on Pixel/)).toBeTruthy();
    expect(rust.voiceOffered).not.toHaveBeenCalled();
    await press("No, keep this one");
    expect(rust.voiceOffered).toHaveBeenLastCalledWith(false);
    await press("Yes, that was me");
    expect(rust.voiceOffered).toHaveBeenLastCalledWith(true);
  });

  it("lists what both had changed, with what was replaced", async () => {
    made([{}], { ended: "Old phone", joined: [{ name: "Tablet", with: "Pixel" }] });
    rust.both = [
      {
        id: "x",
        kind: "task",
        name: "Pick a colour",
        field: "why",
        kept: "Later",
        lost: "Earlier",
        lost_by: "Pixel",
        at: "2027-01-01T12:00:00.000Z",
      },
    ];
    await open();
    expect(screen.getByText(/Old phone ended the link/)).toBeTruthy();
    expect(screen.getByText(/A new device, Tablet, was linked with Pixel/)).toBeTruthy();
    expect(screen.getByText(/^Replaced: Earlier/)).toBeTruthy();
    expect(screen.getByText("Stayed: Later")).toBeTruthy();
  });
});
