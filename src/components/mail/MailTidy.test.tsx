// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  mailTidyPiles: vi.fn(),
  mailTidyMails: vi.fn(),
  leaveMailPile: vi.fn(async () => {}),
  moveMailPile: vi.fn(async () => {}),
  sayToMailMove: vi.fn(async () => {}),
}));
vi.mock("../../lib/ipc", () => ipc);

import type { MailAccount, MailFolder, MailMove, MailPile } from "../../lib/types";
import { MailTidy } from "./MailTidy";

const folder = (id: number, name: string, role: MailFolder["role"] = "other"): MailFolder => ({
  id,
  name,
  role,
  unread: 0,
  coming: false,
});

const account = (over: Partial<MailAccount> = {}): MailAccount => ({
  source_id: "gmail:sam@example.org",
  provider: "gmail",
  owner: "sam@example.org",
  address: "sam@example.org",
  folders: [folder(1, "Inbox", "inbox"), folder(2, "All mail", "all"), folder(4, "Home/Trips")],
  last_synced_at: "2026-12-30T09:00:00Z",
  needs_reconnect: false,
  can_file: true,
  can_mark: true,
  can_send: false,
  can_rule: false,
  assistant: null,
  live: { reading: false, more: false, offline: false, error: null },
  ...over,
});

const pile = (over: Partial<MailPile> = {}): MailPile => ({
  who: "at:shop.example",
  kind: "company",
  name: "Corner Shop",
  mails: [11, 12, 13],
  unread: 2,
  senders: 2,
  newest: "2026-11-02T09:00:00Z",
  oldest: "2025-03-02T09:00:00Z",
  folder: null,
  new_folder: "Corner Shop",
  left: false,
  ...over,
});

const move = (over: Partial<MailMove> = {}): MailMove => ({
  id: 5,
  source_id: "gmail:sam@example.org",
  who: "at:shop.example",
  name: "Corner Shop",
  folder: 4,
  state: "moving",
  mails: 480,
  moved: 120,
  to_go: 360,
  trouble: null,
  ...over,
});

const seen = { make: vi.fn(async () => 77), changed: vi.fn(async () => {}), rule: vi.fn() };

async function show(piles: MailPile[], moves: MailMove[] = [], accounts = [account()], rest = 0) {
  ipc.mailTidyPiles.mockResolvedValue({ piles, rest });
  await act(async () => {
    render(
      <MailTidy
        accounts={accounts}
        moves={moves}
        onMake={seen.make}
        onChanged={seen.changed}
        onRule={seen.rule}
        onClose={() => {}}
      />,
    );
  });
}

const press = (name: string | RegExp, within_: HTMLElement = document.body) =>
  act(async () => {
    fireEvent.click(within(within_).getByRole("button", { name }));
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(cleanup);

describe("Tidy up", () => {
  it("shows each group with its folder, and moves nothing by itself", async () => {
    await show(
      [pile(), pile({ who: "at:pier4.example", name: "Tom Reed", folder: 4 })],
      [],
      undefined,
      7,
    );
    expect(ipc.mailTidyPiles).toHaveBeenCalledWith("gmail:sam@example.org", 14);
    expect(screen.getAllByText("2 senders · 2 unread · Mar 2025 to Nov 2026")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Folder for Corner Shop: new, Corner Shop" }));
    expect(
      screen.getByRole("button", { name: "Folder for Tom Reed: Home/Trips" }).textContent,
    ).toBe("Trips");
    expect(screen.getByText(/7 mails in no group/)).toBeTruthy();
    expect(ipc.moveMailPile).not.toHaveBeenCalled();
    expect(seen.make).not.toHaveBeenCalled();
  });

  it("makes the new folder and moves only what is ticked, once the person presses Move", async () => {
    ipc.mailTidyMails.mockResolvedValue(
      [11, 12, 13].map((id) => ({
        id,
        from: { name: "Corner Shop", address: "orders@shop.example" },
        subject: `Order ${id}`,
        received_at: "2026-11-02T09:00:00Z",
      })),
    );
    await show([pile()]);
    await press(/^Corner Shop 3 mails/);
    expect(ipc.mailTidyMails).toHaveBeenCalledWith([11, 12, 13]);
    fireEvent.click(screen.getByRole("checkbox", { name: /Order 12/ }));
    await press("Move 2");
    expect(seen.make).toHaveBeenCalledWith("gmail:sam@example.org", "Corner Shop");
    expect(ipc.moveMailPile).toHaveBeenCalledWith({
      source_id: "gmail:sam@example.org",
      who: "at:shop.example",
      name: "Corner Shop",
      folder: 77,
      mails: [11, 13],
    });
    expect(seen.changed).toHaveBeenCalled();
    expect(ipc.mailTidyPiles).toHaveBeenCalledTimes(2);
  });

  it("takes another folder, and archives old mail", async () => {
    await show([pile(), pile({ who: "old", kind: "old", name: "", folder: 2, new_folder: "" })]);
    await press("Folder for Corner Shop: new, Corner Shop");
    await act(async () => {
      fireEvent.click(screen.getByRole("option", { name: "Home/Trips" }));
    });
    const [first, second] = screen.getAllByRole("button", { name: "Move 3" });
    await act(async () => void fireEvent.click(first));
    expect(ipc.moveMailPile).toHaveBeenLastCalledWith(expect.objectContaining({ folder: 4 }));
    await act(async () => void fireEvent.click(second));
    expect(ipc.moveMailPile).toHaveBeenLastCalledWith(
      expect.objectContaining({ folder: 2, name: "More than a year old" }),
    );
    expect(seen.make).not.toHaveBeenCalled();
  });

  it("leaves a group alone and shows it again", async () => {
    await show([pile(), pile({ who: "from:mia-hale@gmail.com", name: "Mia Hale", left: true })]);
    expect(screen.queryByText(/Mia Hale/)).toBeNull();
    await press("Leave");
    expect(ipc.leaveMailPile).toHaveBeenCalledWith(
      "gmail:sam@example.org",
      "at:shop.example",
      true,
    );
    await press("Show the 1 you left");
    await press("Show again");
    expect(ipc.leaveMailPile).toHaveBeenLastCalledWith(
      "gmail:sam@example.org",
      "from:mia-hale@gmail.com",
      false,
    );
  });

  it("looks again for another account or age", async () => {
    const other = account({
      source_id: "icloudmail:sam@icloud.example",
      address: "sam@icloud.example",
    });
    await show([], [], [account(), other]);
    expect(screen.getByText("Nothing here to tidy.")).toBeTruthy();
    await act(async () => {
      fireEvent.change(screen.getByRole("combobox", { name: "Inbox" }), {
        target: { value: other.source_id },
      });
    });
    await act(async () => {
      fireEvent.change(screen.getByRole("combobox", { name: "Which mail" }), {
        target: { value: "365" },
      });
    });
    expect(ipc.mailTidyPiles).toHaveBeenLastCalledWith(other.source_id, 365);
  });

  it("says how far a move is, and stops it, goes on and takes it back", async () => {
    await show(
      [],
      [
        move(),
        move({ id: 6, name: "Tom Reed", state: "stopped", trouble: "The mail server is busy." }),
        move({ id: 7, name: "Mia Hale", state: "done", moved: 480, to_go: 0 }),
        move({ id: 8, name: "Sail club", state: "back", moved: 48, to_go: 0 }),
      ],
    );
    const row = (name: string) => screen.getByText(name).closest("li")!;
    const bar = (name: string) =>
      within(row(name)).getByRole("progressbar").getAttribute("aria-valuenow");
    expect(row("Corner Shop").textContent).toContain("120 of 480 moved to Trips");
    expect([bar("Corner Shop"), bar("Sail club")]).toEqual(["25", "90"]);
    await press("Stop", row("Corner Shop"));
    expect(ipc.sayToMailMove).toHaveBeenLastCalledWith(5, "stop");
    expect(row("Tom Reed").textContent).toContain("The mail server is busy.");
    await press("Go on", row("Tom Reed"));
    expect(ipc.sayToMailMove).toHaveBeenLastCalledWith(6, "go_on");
    await press("Undo", row("Mia Hale"));
    expect(ipc.sayToMailMove).toHaveBeenLastCalledWith(7, "take_back");
    expect(within(row("Sail club")).queryByRole("button")).toBeNull();
  });

  it("offers the same for new mail as a rule to look over", async () => {
    await show([], [move({ state: "done", moved: 480, to_go: 0 })]);
    await press("Do this with new mail too");
    expect(seen.rule).toHaveBeenCalledWith(
      expect.objectContaining({
        id: null,
        from: "shop.example",
        place: "folder",
        folder: { id: 4, name: "Home/Trips" },
      }),
    );
  });

  it("keeps the finished ones few until one asks", async () => {
    await show(
      [],
      [1, 2, 3, 4, 5].map((id) => move({ id, name: `N${id}`, state: "done" })),
    );
    expect(screen.queryByText("N4")).toBeNull();
    await press("Show all 5 that were moved");
    expect(screen.getByText("N5")).toBeTruthy();
  });

  it("says what went wrong", async () => {
    ipc.moveMailPile.mockRejectedValueOnce("These mails aren't in the inbox any more.");
    await show([pile({ folder: 4 })]);
    await press("Move 3");
    expect(screen.getByText("These mails aren't in the inbox any more.")).toBeTruthy();
  });
});
