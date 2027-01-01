// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The project page's people (#1506), in the real ProjectView: what shows with nobody linked and with
// somebody, the way to their record, adding and taking off, and what keeps the list current.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PersonRow } from "../lib/types";

type Command = import("vitest").Mock<(...args: never[]) => unknown>;

const ipc = vi.hoisted(() => {
  const known: Record<string, Command> = {};
  // Any other command a mounted view asks for answers with an empty list; a subscription (`onX`)
  // answers with an unlisten function.
  const proxy = new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      if (!(prop in target)) {
        target[prop] = /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      }
      return target[prop];
    },
  });
  return { known, proxy };
});
vi.mock("../lib/ipc", () => ipc.proxy);
const depth = vi.hoisted(() => ({ showMeta: true }));
vi.mock("../theme", async (real) => ({
  ...(await real<typeof import("../theme")>()),
  useDepth: () => ({ atLeast: () => depth.showMeta, showMeta: depth.showMeta, showPower: false }),
}));

import { ProjectView } from "./ProjectView";
import { ReaderProvider } from "../lib/reader";
import { BriefingProvider } from "../lib/briefing";
import { CapabilityProvider } from "../lib/capabilities";
import { ThemeProvider } from "../theme";
import type { ProjectChat } from "../lib/useProjectChat";

const person = (id: number, name: string, over: Partial<PersonRow> = {}): PersonRow => ({
  id,
  uid: `p${id}`,
  display_name: name,
  primary: null,
  company: null,
  labels: [],
  starred: false,
  last_met: null,
  link_states: {},
  trashed_at: null,
  birthday: null,
  leap_day: null,
  ...over,
});

/** Who is linked to which project, as the store has it. */
let linked: Record<string, PersonRow[]>;
let changed: (() => void)[];

beforeEach(() => {
  for (const key of Object.keys(ipc.known)) delete ipc.known[key];
  depth.showMeta = true;
  linked = {};
  changed = [];
  ipc.known.listPeople = vi.fn(async (filter: { Project: string }) => linked[filter.Project] ?? []);
  ipc.known.onPeopleChanged = vi.fn(async (heard: () => void) => {
    changed.push(heard);
    return () => {
      changed = changed.filter((h) => h !== heard);
    };
  });
  ipc.known.projectMeetings = vi.fn(async () => ({ upcoming: [], suggested: [] }));
  ipc.known.getPref = vi.fn(async () => null);
  ipc.known.vaultStatus = vi.fn(async () => null);
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

// The scoped chat session App owns, as an empty thread: only what ProjectView reads.
const nothing = () => {};
const chat = {
  convId: null,
  messages: [],
  prompts: [],
  confidences: [],
  providers: [],
  thoughts: [],
  thoughtFold: {},
  streaming: null,
  streamingThought: null,
  error: null,
  fallback: null,
  sending: false,
  dismissedIdleFor: null,
  queue: {
    queued: [],
    stalled: false,
    failedId: null,
    full: false,
    remove: nothing,
    edit: nothing,
    hold: nothing,
    resume: nothing,
    enqueue: nothing,
  },
  setError: nothing,
  noteLiveFold: nothing,
  noteThoughtFold: nothing,
} as unknown as ProjectChat;

beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  Element.prototype.scrollIntoView ??= () => {};
});

const opened = vi.fn();
const view = (project: string) => (
  <ThemeProvider>
    <CapabilityProvider>
      <BriefingProvider>
        <ReaderProvider view={`project:${project}`}>
          <ProjectView
            project={project}
            chat={chat}
            localAi={null}
            onUpgrade={() => {}}
            onBack={() => {}}
            onOpenPerson={opened}
          />
        </ReaderProvider>
      </BriefingProvider>
    </CapabilityProvider>
  </ThemeProvider>
);

async function open(project = "Garden") {
  const page = render(view(project));
  await act(async () => {});
  return page;
}

const panel = () => document.querySelector<HTMLElement>('[data-help="project-people"]');
const names = () =>
  within(screen.getByRole("list", { name: "People in this project" }))
    .getAllByRole("button", { name: /^Ada|^Bea|^Cal|^P\d/ })
    .map((b) => b.textContent);

async function press(element: HTMLElement) {
  element.focus();
  await act(async () => {
    fireEvent.click(element);
  });
}

describe("the project page's people", () => {
  it("is one small button with nobody linked, with no heading and no split of the panel", async () => {
    await open();
    expect(ipc.known.listPeople).toHaveBeenCalledWith({ Project: "Garden" }, null, "First");
    expect(panel()!.textContent).toBe("Add a person");
    expect(screen.queryByText("People")).toBeNull();
    expect(document.querySelector('[data-help="project-split"]')).toBeNull();
  });

  it("lists who is linked, and a row opens their record", async () => {
    linked.Garden = [
      person(1, "Ada Example", { company: "Example Works" }),
      person(2, "Bea Example", { is_me: true }),
    ];
    await open();
    expect(names()).toEqual(["Ada ExampleExample Works", "Bea ExampleYou"]);
    await press(screen.getByRole("button", { name: /^Bea/ }));
    expect(opened).toHaveBeenLastCalledWith("p2");
  });

  it("only shows them at Glance, and shows nothing there with nobody linked", async () => {
    depth.showMeta = false;
    linked.Garden = [person(1, "Ada Example")];
    await open();
    expect(names()).toEqual(["Ada Example"]);
    expect(screen.queryByRole("button", { name: "Add a person" })).toBeNull();
    expect(screen.queryByRole("button", { name: /off this project/ })).toBeNull();
    linked = {};
    await act(async () => changed.forEach((heard) => heard()));
    expect(panel()).toBeNull();
  });

  it("shows six, then all of them", async () => {
    linked.Garden = Array.from({ length: 9 }, (_, i) => person(i + 1, `P${i + 1}`));
    await open();
    expect(names()).toHaveLength(6);
    await press(screen.getByRole("button", { name: "Show all 9" }));
    expect(names()).toHaveLength(9);
  });

  it("links the person picked, leaving out who is there and you", async () => {
    const [ada, bea, cal] = [person(1, "Ada"), person(2, "Bea"), person(3, "Cal")];
    linked.Garden = [ada];
    ipc.known.searchPeople = vi.fn(async () => [ada, { ...cal, is_me: true }, bea]);
    ipc.known.linkPersonProject = vi.fn(async () => {
      linked.Garden = [ada, bea];
      return "Garden";
    });
    await open();
    await press(screen.getByRole("button", { name: "Add a person" }));
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText("Add a person to this project"), {
      target: { value: "a" },
    });
    await act(async () => vi.advanceTimersByTimeAsync(300));
    vi.useRealTimers();
    const found = within(screen.getByRole("list", { name: "People found" }));
    expect(found.getAllByRole("button").map((b) => b.textContent)).toEqual(["Bea"]);
    await press(found.getByRole("button"));
    expect(ipc.known.linkPersonProject).toHaveBeenCalledWith(2, "Garden");
    expect(names()).toEqual(["Ada", "Bea"]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add a person" }));
  });

  it("takes one off, and says why it couldn't", async () => {
    const [ada, bea] = [person(1, "Ada"), person(2, "Bea")];
    linked.Garden = [ada, bea];
    ipc.known.unlinkPersonProject = vi.fn(() => {
      // As the backend refuses: a text, not an Error.
      return Promise.reject("That person is no longer here.");
    });
    await open();
    await press(screen.getByRole("button", { name: "Take Ada off this project" }));
    expect(names()).toEqual(["Ada", "Bea"]);
    expect(within(panel()!).getByRole("status").textContent).toContain("no longer here");

    ipc.known.unlinkPersonProject = vi.fn(async () => {
      linked.Garden = [bea];
    });
    await press(screen.getByRole("button", { name: "Take Ada off this project" }));
    expect(ipc.known.unlinkPersonProject).toHaveBeenCalledWith(1, "Garden");
    expect(names()).toEqual(["Bea"]);
    expect(within(panel()!).getByRole("status").textContent).toBe("");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add a person" }));
  });

  it("closes the search on Escape or Cancel, back to its button", async () => {
    await open();
    for (const leave of [
      () => fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" }),
      () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })),
    ]) {
      await press(screen.getByRole("button", { name: "Add a person" }));
      await act(async () => void leave());
      expect(screen.queryByRole("searchbox")).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add a person" }));
    }
  });

  it("reads them again on a change in People, and for another project", async () => {
    linked.Garden = [person(1, "Ada")];
    linked.Kitchen = [person(3, "Cal")];
    const page = await open();
    linked.Garden = [person(1, "Ada"), person(2, "Bea")];
    await act(async () => changed.forEach((heard) => heard()));
    expect(names()).toEqual(["Ada", "Bea"]);
    page.rerender(view("Kitchen"));
    await act(async () => {});
    expect(names()).toEqual(["Cal"]);
  });
});
