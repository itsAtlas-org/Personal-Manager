// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// PM's own task editor for `ui.openTaskEditor` (K5): core's TaskEditor, mounted once, one at a time.

import { act, cleanup, render, screen } from "@testing-library/react";
import { useContext } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ModPageHooksContext,
  type AreaRequest,
  type ModPageHooks,
  type ModSource,
} from "./modPageHooks";
import { ModPageHooksHost, REOPEN_AFTER_MS } from "./ModPageHooksHost";
import type { Task, TaskInput } from "../../lib/types";
import { Modal } from "../ui";

const listTasks = vi.fn();
const getMapData = vi.fn();
const sizeMapArea = vi.fn();
const onOpenPerson = vi.fn();
vi.mock("../../lib/ipc", () => ({
  peopleCountries: async () => [],
  listTasks: () => listTasks(),
  getMapData: () => getMapData(),
  sizeMapArea: (bounds: unknown) => sizeMapArea(bounds),
}));
// The primitives reach for `useTheme`; the real provider pulls in IPC.
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "slate", mode: "dark", accent: "mono", depth: "standard" }),
}));

interface EditorProps {
  open: boolean;
  task?: Task | null;
  defaults?: Partial<TaskInput>;
  onClose: () => void;
}
const editors: EditorProps[] = [];
vi.mock("../tasks/TaskEditor", () => ({
  TaskEditor: (props: EditorProps) => {
    editors.push(props);
    return props.open ? <div role="dialog" aria-label="task editor" /> : null;
  },
}));

const SOURCE: ModSource = { modId: "acme.tool", name: "Acme Tool", tier: "second" };
let hooks: ModPageHooks = {};
function Probe() {
  hooks = useContext(ModPageHooksContext);
  return null;
}
const last = () => editors[editors.length - 1];

beforeEach(() => {
  editors.length = 0;
  listTasks.mockReset();
  render(
    <ModPageHooksContext.Provider value={{ showNotice: vi.fn() }}>
      <ModPageHooksHost onOpenEngineSetup={vi.fn()} onOpenPerson={onOpenPerson}>
        <Probe />
      </ModPageHooksHost>
    </ModPageHooksContext.Provider>,
  );
});
afterEach(cleanup);

const task = (id: number) => ({ id, title: `task ${id}` }) as Task;

describe("ModPageHooksHost", () => {
  it("keeps what the app above it provides, and adds the editor and the engine's way", () => {
    expect(hooks.showNotice).toBeTypeOf("function");
    expect(hooks.openTaskEditor).toBeTypeOf("function");
    expect(hooks.openEngineSetup).toBeTypeOf("function");
  });

  it("shows a person in the app's own People tab", () => {
    hooks.openPerson!("0123456789abcdef0123456789abcdef");
    expect(onOpenPerson).toHaveBeenLastCalledWith("0123456789abcdef0123456789abcdef");
  });

  describe("the Map data window", () => {
    const OTHER: ModSource = { ...SOURCE, modId: "acme.other" };
    const windows = () => screen.queryAllByRole("dialog", { name: "Map data" });
    async function ask(from = SOURCE, area?: AreaRequest, country?: string) {
      let opened: boolean | undefined;
      await act(async () => void (opened = hooks.openMapData!(from, area, country)));
      return opened;
    }
    const close = () => act(async () => screen.getByRole("button", { name: "Close" }).click());
    beforeEach(() => {
      vi.useFakeTimers();
      getMapData.mockResolvedValue({
        streaming: false,
        keptBytes: 0,
        keptCapBytes: 1,
        keptDays: 30,
        credit: "An invented town",
        areas: [],
        townLevel: true,
        lists: [],
        listsComing: [],
        listsMissed: [],
        listCountries: ["FR", "GB", "NL"],
      });
      sizeMapArea.mockResolvedValue([
        { maxZoom: 14, squares: 666, bytes: 40_000_000, parts: 1, tooLarge: false },
      ]);
    });
    afterEach(() => void vi.useRealTimers());

    it("opens on the area it was asked for, and stays on that one while it is open", async () => {
      const bounds: AreaRequest["bounds"] = [4.5, 52.2, 5.1, 52.4];
      expect(await ask(SOURCE, { bounds, name: "Amsterdam" })).toBe(true);
      expect(sizeMapArea.mock.calls).toEqual([[bounds]]);
      const name = () => (screen.getByLabelText("Name") as HTMLInputElement).value;
      expect(name()).toBe("Amsterdam");
      // Another area asked for now would change the form under the person's hand.
      expect(await ask(SOURCE, { bounds: [0, 0, 1, 1], name: "Elsewhere" })).toBe(true);
      expect(name()).toBe("Amsterdam");
      expect(sizeMapArea).toHaveBeenCalledTimes(1);
    });

    it("opens on the country whose list was asked for", async () => {
      expect(await ask(SOURCE, undefined, "NL")).toBe(true);
      const [first] = screen.getAllByRole<HTMLInputElement>("checkbox");
      expect(first.getAttribute("aria-label")).toBe("Postcode list: Netherlands");
      expect(first.checked).toBe(true);
    });

    it("is one, however often it is asked for", async () => {
      expect(windows()).toHaveLength(0);
      expect(await ask()).toBe(true);
      expect(await ask()).toBe(true);
      expect(await ask(OTHER)).toBe(true);
      expect(windows()).toHaveLength(1);
    });

    it("isn't opened again by the mod whose window the person just closed, for ten seconds", async () => {
      expect(REOPEN_AFTER_MS).toBe(10_000);
      await ask();
      await close();
      expect(windows()).toHaveLength(0);
      expect(await ask()).toBe(false);
      act(() => void vi.advanceTimersByTime(REOPEN_AFTER_MS - 1));
      expect(await ask()).toBe(false);
      expect(windows()).toHaveLength(0);
      act(() => void vi.advanceTimersByTime(1));
      expect(await ask()).toBe(true);
      await close();
      // Another mod's window wasn't the one that was closed.
      expect(await ask(OTHER)).toBe(true);
      expect(windows()).toHaveLength(1);
    });

    it("doesn't open while another of PM's dialogs is", async () => {
      const settings = render(
        <Modal open onClose={vi.fn()} label="Settings">
          <p>Settings</p>
        </Modal>,
      );
      expect(await ask()).toBe(false);
      expect(windows()).toHaveLength(0);
      settings.unmount();
      expect(await ask()).toBe(true);
      expect(windows()).toHaveLength(1);
    });
  });

  it("opens a new task on the text the mod prefilled, and only on what it gave", () => {
    act(() => {
      expect(
        hooks.openTaskEditor!(SOURCE, {
          new: { title: "Send the deck", project: "Atlas", deadline: "2026-12-01" },
        }),
      ).toBe(true);
    });
    expect(screen.getByRole("dialog", { name: "task editor" })).toBeTruthy();
    expect(last().open).toBe(true);
    expect(last().task).toBeNull();
    expect(last().defaults).toEqual({
      title: "Send the deck",
      project: "Atlas",
      deadline: "2026-12-01",
    });
    act(() => {
      last().onClose();
    });
    act(() => {
      hooks.openTaskEditor!(SOURCE, { new: { title: null, project: null, deadline: null } });
    });
    expect(last().defaults).toEqual({});
  });

  it("opens an existing task by id once it is read", async () => {
    listTasks.mockResolvedValue([task(3), task(7)]);
    await act(async () => {
      expect(hooks.openTaskEditor!(SOURCE, { id: 7 })).toBe(true);
    });
    expect(last().open).toBe(true);
    expect(last().task?.id).toBe(7);
  });

  it("is one at a time: a second request while one is open or loading is refused", async () => {
    let finish: (t: Task[]) => void = () => {};
    listTasks.mockReturnValue(new Promise<Task[]>((resolve) => (finish = resolve)));
    let second = true;
    let third = true;
    act(() => {
      hooks.openTaskEditor!(SOURCE, { id: 7 });
      // Still loading: the state says closed, the guard says busy.
      second = hooks.openTaskEditor!(SOURCE, { id: 8 });
    });
    expect(second).toBe(false);
    await act(async () => finish([task(7)]));
    act(() => {
      third = hooks.openTaskEditor!(SOURCE, { new: { title: "x", project: null, deadline: null } });
    });
    expect(third).toBe(false);
    // Closed, a request is taken again.
    act(() => {
      last().onClose();
    });
    let again = false;
    act(() => {
      again = hooks.openTaskEditor!(SOURCE, { new: { title: "y", project: null, deadline: null } });
    });
    expect(again).toBe(true);
  });

  it.each([
    ["an id that is no longer a task", () => listTasks.mockResolvedValue([task(1)])],
    ["a list that can't be read", () => listTasks.mockRejectedValue(new Error("locked"))],
  ])("opens nothing for %s, and lets the next request through", async (_name, arrange) => {
    arrange();
    await act(async () => {
      hooks.openTaskEditor!(SOURCE, { id: 99 });
    });
    expect(editors.every((e) => !e.open)).toBe(true);
    listTasks.mockResolvedValue([task(5)]);
    let again = false;
    await act(async () => {
      again = hooks.openTaskEditor!(SOURCE, { id: 5 });
    });
    expect(again).toBe(true);
    expect(last().task?.id).toBe(5);
  });
});
