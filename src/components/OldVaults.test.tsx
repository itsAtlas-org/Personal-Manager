// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The old vaults PM keeps: the list in Settings → Storage, and the notice after "Start fresh". Both name a
// vault to the backend by the id PM gave it and by nothing else, ask once before deleting, and keep the
// question open with the reason when it was refused.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deleteOldVault, showOldVault } from "../lib/ipc";
import type { SizedVault } from "../lib/types";
import { FreshStartStrip, OldVaults } from "./OldVaults";

vi.mock("../lib/ipc", () => ({
  deleteOldVault: vi.fn(async () => {}),
  showOldVault: vi.fn(async () => {}),
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

const old: SizedVault = {
  id: "vault-put-aside-2020-03-04-1",
  folder: "/data/pm/vault-put-aside-2020-03-04-1",
  is_copy: false,
  put_there: "2020-03-04",
  size_bytes: 5 * 1024 * 1024,
};
const copy: SizedVault = {
  ...old,
  id: "vault-copy-kept-2020-03-02-1",
  folder: "/data/pm/vault-copy-kept-2020-03-02-1",
  is_copy: true,
  put_there: "2020-03-02",
};

beforeEach(() => sessionStorage.clear());
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const dialog = () => within(screen.getByRole("dialog"));

describe("the list in Settings", () => {
  const reload = vi.fn();
  const show = () => render(<OldVaults vaults={[old, copy]} reload={reload} />);

  it("says what each is, when it was put there, its size and where it is", () => {
    show();
    const [first, second] = screen.getAllByRole("listitem");
    expect(first.textContent).toContain("Old vault, 04-03-2020");
    expect(first.textContent).toContain("5 MB");
    expect(first.textContent).toContain("couldn't open this vault or put it right");
    expect(first.textContent).toContain(old.folder);
    expect(second.textContent).toContain("Copy of a vault, 02-03-2020");
    expect(second.textContent).toContain("before a change to a vault");
  });

  it("shows one in the file manager by its id, and says why when it can't", async () => {
    show();
    vi.mocked(showOldVault).mockRejectedValueOnce("PM has no old vault of that name any more.");
    fireEvent.click(button("Show in folder: Copy of a vault, 02-03-2020"));
    expect(showOldVault).toHaveBeenCalledWith(copy.id);
    expect(await screen.findByText(/no old vault of that name/)).toBeTruthy();
  });

  it("asks once, saying that it can't be undone, and deletes that one", async () => {
    show();
    fireEvent.click(button("Delete… Old vault, 04-03-2020"));
    expect(deleteOldVault).not.toHaveBeenCalled();
    const asked = screen.getByRole("dialog").textContent;
    expect(asked).toContain("Delete this old vault?");
    expect(asked).toContain("(5 MB), with every note in it. This can't be undone.");
    expect(asked).toContain(old.folder);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(deleteOldVault).not.toHaveBeenCalled();

    fireEvent.click(button("Delete… Old vault, 04-03-2020"));
    reload.mockClear();
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    // It can take a while, and is asked for once.
    fireEvent.click(dialog().getByRole("button", { name: "Working…" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(vi.mocked(deleteOldVault).mock.calls).toEqual([[old.id]]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the question open with the reason when it was refused", async () => {
    show();
    const why = "PM is using the vault in this folder right now. Nothing was deleted.";
    vi.mocked(deleteOldVault).mockRejectedValueOnce(why);
    fireEvent.click(button("Delete… Copy of a vault, 02-03-2020"));
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    expect(await dialog().findByText(why)).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    // What was left by one that was only half deleted is off the list.
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("the notice after a fresh start", () => {
  const notice = () => screen.queryByText(/PM has started a new vault/);

  it("is there only after one", () => {
    const { container } = render(<FreshStartStrip vault={null} />);
    expect(container.textContent).toBe("");
  });

  it("says where the old vault is, once", () => {
    render(<FreshStartStrip vault={old} />);
    expect(notice()!.textContent).toContain(`Your old one is in ${old.folder}.`);
    expect(notice()!.textContent).toContain("Settings → Storage");
    fireEvent.click(button("Show in folder"));
    expect(showOldVault).toHaveBeenCalledWith(old.id);
    fireEvent.click(button("Dismiss"));
    expect(notice()).toBeNull();
    // The page loaded again in the same window. The next fresh start is another one.
    cleanup();
    const { rerender } = render(<FreshStartStrip vault={old} />);
    expect(notice()).toBeNull();
    rerender(<FreshStartStrip vault={{ ...old, id: "vault-put-aside-2020-03-04-2" }} />);
    expect(notice()).toBeTruthy();
  });

  it("deletes it right there, after asking, and has nothing more to say then", async () => {
    render(<FreshStartStrip vault={old} />);
    fireEvent.click(button("Delete it…"));
    expect(screen.getByRole("dialog").textContent).toContain("This can't be undone.");
    vi.mocked(deleteOldVault).mockRejectedValueOnce("Something has it open.");
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    expect(await dialog().findByText("Something has it open.")).toBeTruthy();
    expect(notice()).toBeTruthy();
    fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(notice()).toBeNull());
    expect(deleteOldVault).toHaveBeenLastCalledWith(old.id);
  });

  it("goes when it is deleted from the list", async () => {
    render(
      <>
        <FreshStartStrip vault={old} />
        <OldVaults vaults={[old, copy]} reload={() => {}} />
      </>,
    );
    for (const [name, said] of [
      ["Delete… Copy of a vault, 02-03-2020", true],
      ["Delete… Old vault, 04-03-2020", false],
    ] as const) {
      fireEvent.click(button(name));
      fireEvent.click(dialog().getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(notice() !== null).toBe(said);
    }
  });
});
