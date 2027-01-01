// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// Settings → Storage. The tab draws what the backend reports, so each test hands it a report and
// checks what the rows offer: photo text recognition installs from its row (and an update's stale
// copy is repaired there, with Remove still beside it), a removal asks first in that component's
// own words, and a library something still needs keeps a greyed Remove and a pill that jumps to
// what must go first. Every action goes through the backend and the inventory is read again after,
// so the rows show what is really left on disk.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeFold } from "../lib/foldPrefs";
import { HELP } from "../lib/help";
import type { StorageComponent, StorageReport } from "../lib/types";

const listStorageComponents = vi.fn();
const removeStorageComponent = vi.fn();
const installOptionalOcr = vi.fn();
const getLocalAiSwitch = vi.fn();
const listOldVaults = vi.fn();
const deleteOldVault = vi.fn();
const getMapData = vi.fn();
vi.mock("../lib/ipc", () => ({
  listStorageComponents: () => listStorageComponents(),
  getMapData: () => getMapData(),
  listOldVaults: () => listOldVaults(),
  deleteOldVault: (id: string) => deleteOldVault(id),
  showOldVault: () => Promise.resolve(),
  removeStorageComponent: (id: string) => removeStorageComponent(id),
  installOptionalOcr: () => installOptionalOcr(),
  onOcrInstall: () => Promise.resolve(() => {}),
  // The Local AI pointer and the Mods section (StorageMods.test.tsx covers them) read these. The
  // switch is unknown unless a test says otherwise.
  getLocalAiSwitch: () => getLocalAiSwitch(),
  uninstallPreview: () => Promise.reject(new Error("not here")),
  uninstallMod: () => Promise.reject(new Error("not here")),
}));

// The primitives reach for `useTheme`; the real provider pulls in IPC.
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { StorageSettings } from "./StorageSettings";

const row = (over: Partial<StorageComponent>): StorageComponent => ({
  id: "ocr",
  label: "Photo text recognition (rapidocr)",
  detail: "Reads text out of dropped photos and screenshots (OCR), on-device.",
  size_bytes: 100,
  approximate: false,
  child: false,
  status: "removable",
  blockers: [],
  manage: null,
  note: null,
  ...over,
});

const report = (...components: StorageComponent[]): StorageReport => ({
  total_bytes: components.reduce((n, c) => n + c.size_bytes, 0),
  components,
  mods: [],
  map: null,
  copies_bytes: 0,
});

const ocr = row({});

const opencvHeld = row({
  id: "opencv-python",
  label: "OpenCV (opencv-python-headless)",
  detail: "Image processing used by photo text recognition.",
  child: true,
  status: "blocked",
  blockers: [{ label: "Remove photo text recognition first", anchor: "ocr" }],
});

/** A row managed on another tab: the pill beside it switches there. */
const embedder = row({
  id: "embedder",
  label: "Search model (bge-small)",
  detail: "Powers search and indexing. Always needed.",
  status: "in_use",
  manage: { label: "Change under Search → Language", tab: "search" },
});

/** The row's own box, so a button is found on the row it belongs to. */
const rowBox = (container: HTMLElement, id: string) =>
  within(container.querySelector<HTMLElement>(`#storage-${id}`)!);

beforeEach(() => {
  for (const f of [listStorageComponents, removeStorageComponent, installOptionalOcr])
    f.mockReset();
  getLocalAiSwitch.mockReset();
  getLocalAiSwitch.mockRejectedValue(new Error("unknown"));
  listOldVaults.mockReset();
  listOldVaults.mockResolvedValue([]);
  deleteOldVault.mockReset();
});
afterEach(cleanup);

describe("the map", () => {
  it("has no row for someone who has nothing to do with it", async () => {
    listStorageComponents.mockResolvedValue(report(ocr));
    const { container } = render(<StorageSettings onNavigate={() => {}} />);
    await screen.findByText(ocr.label);
    expect(container.querySelector("#storage-map")).toBeNull();
  });

  it("has one with its size, whether it streams, and the way to its own window", async () => {
    const MB = 1024 * 1024;
    const kept = {
      size_bytes: 12 * MB,
      areas: 0,
      area_bytes: 0,
      list_bytes: 0,
      streaming: true,
      drawn: true,
    };
    listStorageComponents.mockResolvedValue({ ...report(ocr), map: kept });
    getMapData.mockResolvedValue({
      streaming: true,
      keptBytes: kept.size_bytes,
      keptCapBytes: 200 * 1024 * 1024,
      keptDays: 30,
      credit: "An invented town",
      areas: [],
      listUnread: false,
      townLevel: true,
      lists: [],
      listsComing: [],
      listsMissed: [],
      listsToGet: ["towns", "world", "GB", "NL", "CA"],
      folder: "/home/pm/map/areas",
      folderIsOwn: true,
    });
    const { container } = render(<StorageSettings onNavigate={() => {}} />);
    await screen.findByText(ocr.label);
    const box = rowBox(container, "map");
    expect(box.getByText("12 MB")).toBeTruthy();
    expect(
      box.getByText("The parts of the map PM fetched and still keeps. Streaming is on."),
    ).toBeTruthy();
    fireEvent.click(box.getByRole("button", { name: "Map data…" }));
    const dialog = await screen.findByRole("dialog", { name: "Map data" });
    // What was changed there is in the row once it closes.
    listStorageComponents.mockResolvedValue({
      ...report(ocr),
      map: { ...kept, areas: 2, list_bytes: 3 * MB, size_bytes: 3 * MB, streaming: false },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(
      await rowBox(container, "map").findByText(
        "The parts of the map PM fetched and still keeps, 2 areas you downloaded, and the lists that place people on it. Streaming is off.",
      ),
    ).toBeTruthy();
    expect(rowBox(container, "map").getByText("3 MB")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("the map's row, once its window has turned everything off", () => {
  it("stays while the page does, so focus has the button to come back to", async () => {
    const kept = { size_bytes: 0, streaming: true, drawn: false };
    listStorageComponents.mockResolvedValue({ ...report(ocr), map: kept });
    getMapData.mockResolvedValue({
      streaming: true,
      keptBytes: 0,
      keptCapBytes: 200 * 1024 * 1024,
      keptDays: 30,
      credit: "An invented town",
      areas: [],
      listUnread: false,
      townLevel: true,
      lists: [],
      listsComing: [],
      listsMissed: [],
      listsToGet: ["towns", "world", "GB", "NL", "CA"],
      folder: "/home/pm/map/areas",
      folderIsOwn: true,
    });
    const { container } = render(<StorageSettings onNavigate={() => {}} />);
    await screen.findByText(ocr.label);
    const opener = rowBox(container, "map").getByRole("button", { name: "Map data…" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Map data" });
    // Nothing streams and nothing is kept now, so there is nothing to report.
    listStorageComponents.mockResolvedValue(report(ocr));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(await rowBox(container, "map").findByText(/Streaming is off\./)).toBeTruthy();
    expect(document.activeElement).toBe(opener);
  });
});

describe("old vaults and copies", () => {
  const old = (n: number) => ({
    id: `vault-put-aside-2020-03-04-${n}`,
    folder: `/data/pm/vault-put-aside-2020-03-04-${n}`,
    is_copy: false,
    put_there: "2020-03-04",
    size_bytes: n * 1024 * 1024,
  });
  const section = () => screen.queryByRole("button", { name: /Old vaults and copies/ });

  it("is a section only when there is one, with their own total", async () => {
    listStorageComponents.mockResolvedValue(report(ocr));
    const { unmount } = render(<StorageSettings onNavigate={() => {}} />);
    await screen.findByText(ocr.label);
    expect(section()).toBeNull();
    unmount();

    listOldVaults.mockResolvedValue([old(2), old(1)]);
    render(<StorageSettings onNavigate={() => {}} />);
    await waitFor(() => expect(section()?.textContent).toContain("3 MB"));
    expect(HELP["settings-storage-old-vaults"]).toBeDefined();
    expect(document.querySelector('[data-help="settings-storage-old-vaults"]')).toBeTruthy();
    // The built-in total isn't silently short of them: it counts what it lists.
    expect(screen.getByRole("button", { name: /Built in/ }).textContent).toContain("100 B");
  });

  it("goes once the last one is deleted", async () => {
    listStorageComponents.mockResolvedValue(report(ocr));
    listOldVaults.mockResolvedValueOnce([old(1)]);
    deleteOldVault.mockResolvedValue(undefined);
    render(<StorageSettings onNavigate={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Delete…/ }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(section()).toBeNull());
    expect(deleteOldVault).toHaveBeenCalledWith(old(1).id);
  });
});

describe("installing photo text recognition", () => {
  it("installs from its row, shows the download, then reads the inventory again", async () => {
    listStorageComponents.mockResolvedValue(
      report(row({ status: "installable", approximate: true })),
    );
    let finish = () => {};
    installOptionalOcr.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    render(<StorageSettings onNavigate={() => {}} />);

    fireEvent.click(await screen.findByRole("button", { name: "Install" }));
    expect(installOptionalOcr).toHaveBeenCalledTimes(1);
    const busy = screen.getByRole("button", { name: "Installing…" }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(
      screen.getByRole("progressbar", { name: "Downloading photo text recognition" }),
    ).toBeTruthy();

    finish();
    await waitFor(() => expect(listStorageComponents).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull());
  });

  it("shows a failed install and leaves the row as it was", async () => {
    listStorageComponents.mockResolvedValue(
      report(row({ status: "installable", approximate: true })),
    );
    installOptionalOcr.mockRejectedValue("could not download photo text recognition");
    render(<StorageSettings onNavigate={() => {}} />);

    fireEvent.click(await screen.findByRole("button", { name: "Install" }));
    expect(await screen.findByText(/could not download photo text recognition/)).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Install" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    expect(listStorageComponents).toHaveBeenCalledTimes(1);
  });

  // An update can leave the old packages on disk but not working. Installing over them repairs it,
  // and Remove stays beside it so someone offline can still get the space back.
  it("repairs a stale copy from its row, with Remove still on offer", async () => {
    listStorageComponents.mockResolvedValue(report(row({ status: "stale" })));
    installOptionalOcr.mockResolvedValue(undefined);
    render(<StorageSettings onNavigate={() => {}} />);

    fireEvent.click(await screen.findByRole("button", { name: "Install again" }));
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
    expect(installOptionalOcr).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(listStorageComponents).toHaveBeenCalledTimes(2));
  });
});

describe("removing a component", () => {
  it("asks first in the component's own words, and removes only once confirmed", async () => {
    listStorageComponents.mockResolvedValue(report(ocr));
    removeStorageComponent.mockResolvedValue(undefined);
    render(<StorageSettings onNavigate={() => {}} />);

    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Remove photo text recognition?")).toBeTruthy();
    expect(within(dialog).getByText(/indexed by their date and location only/)).toBeTruthy();
    expect(removeStorageComponent).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(removeStorageComponent).toHaveBeenCalledWith("ocr"));
    await waitFor(() => expect(listStorageComponents).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("leaves the component alone when the confirm is cancelled", async () => {
    listStorageComponents.mockResolvedValue(report(ocr));
    render(<StorageSettings onNavigate={() => {}} />);

    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(removeStorageComponent).not.toHaveBeenCalled();
  });

  it("shows the backend's reason when it refuses a removal", async () => {
    listStorageComponents.mockResolvedValue(report(ocr));
    removeStorageComponent.mockRejectedValue("Remove photo text recognition first");
    render(<StorageSettings onNavigate={() => {}} />);

    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Remove photo text recognition first")).toBeTruthy();
  });
});

describe("the removal cascade", () => {
  it("greys Remove on a library something still needs, and its pill jumps to that row", async () => {
    listStorageComponents.mockResolvedValue(report(ocr, opencvHeld));
    const { container } = render(<StorageSettings onNavigate={() => {}} />);
    await screen.findByText("OpenCV (opencv-python-headless)");

    const held = rowBox(container, "opencv-python");
    // Installed and held, not missing: the chip says so, or it reads as a download still to come.
    expect(held.getByText("Installed — in use")).toBeTruthy();
    expect((held.getByRole("button", { name: "Remove" }) as HTMLButtonElement).disabled).toBe(true);

    const dependent = container.querySelector<HTMLElement>("#storage-ocr")!;
    dependent.scrollIntoView = vi.fn();
    fireEvent.click(held.getByRole("button", { name: "Remove photo text recognition first →" }));
    expect(dependent.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("links a row managed elsewhere to the tab that owns it", async () => {
    listStorageComponents.mockResolvedValue(report(embedder));
    const onNavigate = vi.fn();
    render(<StorageSettings onNavigate={onNavigate} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Change under Search → Language →" }),
    );
    expect(onNavigate).toHaveBeenCalledWith("search");
  });

  it("draws every pill's edge in --ink4, the one that reaches 3:1; --border2 is about 1.6:1", async () => {
    // A pointer is a control, and its outline is how it reads as one at default Contrast.
    listStorageComponents.mockResolvedValue(report(ocr, opencvHeld, embedder));
    getLocalAiSwitch.mockResolvedValue({
      on: false,
      chat_needs_model: false,
      background_needs_model: false,
      server_saved: false,
    });
    render(<StorageSettings onNavigate={() => {}} />);
    await screen.findByText("OpenCV (opencv-python-headless)");
    await screen.findByRole("button", { name: "AI & Models →" });
    const pills = [
      screen.getByRole("button", { name: "Remove photo text recognition first →" }),
      screen.getByRole("button", { name: "Change under Search → Language →" }),
      screen.getByRole("button", { name: "AI & Models →" }),
    ];
    for (const pill of pills) {
      expect(pill.className, pill.textContent ?? "").toContain("border-ink4");
      expect(pill.className).not.toContain("border-border2");
    }
  });
});

describe("the anchors the rail and the search land on", () => {
  const anchor = (id: string) => document.getElementById(id)!;

  it("keeps the old vaults one, with a plain line, when there are none", async () => {
    listStorageComponents.mockResolvedValue(report(ocr));
    render(<StorageSettings onNavigate={() => {}} />);
    expect(await screen.findByText("PM keeps no old vaults or copies.")).toBeTruthy();
    expect(anchor("sec-storage-old").textContent).toBe("PM keeps no old vaults or copies.");
  });

  it.each([
    ["sec-storage-builtin", "settings.storage.builtIn", /Built in/],
    ["sec-storage-mods", "settings.storage.mods", /^Mods/],
  ])("wraps %s around its fold, and opens it when landed on", async (id, key, name) => {
    listStorageComponents.mockResolvedValue(report(ocr));
    writeFold(key, false);
    render(<StorageSettings onNavigate={() => {}} />);
    await screen.findByText("PM keeps no old vaults or copies.");
    const fold = within(anchor(id)).getByRole("button", { name });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    anchor(id).classList.add("pm-locate");
    await waitFor(() => expect(fold.getAttribute("aria-expanded")).toBe("true"));
  });
});
