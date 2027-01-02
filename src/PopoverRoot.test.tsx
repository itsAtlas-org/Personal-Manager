// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The briefing window's root. `main.tsx` forks on `?window=briefing` and renders THIS instead of the
// tree containing `<App/>`, so anything App mounts inline is simply absent here — which is how the
// external-link interceptor came to cover one of PM's two webview roots. The symptom was invisible:
// a `target="_blank"` the webview has no handler for is swallowed, so every link in the always-on-top
// briefing (including the bare-URL autolinks remark-gfm makes out of model prose) was dead with no
// error and no feedback.
//
// This is the case that fails if the hook is ever unmounted from this root again. The briefing body
// is stubbed with the one thing that matters about it — an anchor of the shape `<Markdown>` produces
// — so the assertion is about PopoverRoot's own wiring rather than about the briefing's contents.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PopoverRoot } from "./PopoverRoot";
import {
  askAboutFocusLine,
  decideAssistantChanges,
  openUrl,
  routeFocusInput,
  showInMainWindow,
} from "./lib/ipc";
import type { AssistantEntry } from "./lib/types";
import { setVaultChange } from "./lib/vaultChange";

// What the tasks and the calendar draw is their own tests' business.
vi.mock("./components/panel/TasksPart", () => ({ TasksPart: () => <p>the tasks</p> }));
vi.mock("./components/panel/UpcomingPart", () => ({ UpcomingPart: () => <p>what is next</p> }));
vi.mock("./lib/ipc", () => ({
  openUrl: vi.fn(async () => undefined),
  closeBriefingWindow: vi.fn(async () => undefined),
  showMainWindow: vi.fn(async () => undefined),
  showInMainWindow: vi.fn(async () => undefined),
  routeFocusInput: vi.fn(),
  noteAsked: vi.fn(),
  askAboutFocusLine: vi.fn(),
  decideAssistantChanges: vi.fn(async (ids: number[]) =>
    ids.map((id) => ({ result: "done" as const, id })),
  ),
  getBriefingPanel: vi.fn(async () => asked.panel),
  onBriefingPanel: vi.fn(async (again: () => void) => {
    asked.again = again;
    return () => {};
  }),
  focusTalk: vi.fn(async () => ({ exchanges: [], running: null, lookups: [] })),
  onFocusTalk: vi.fn(async () => () => {}),
  talkOn: vi.fn(async () => false),
  onVoiceInputChanged: vi.fn(async () => () => {}),
  onModsChanged: vi.fn(async () => () => {}),
}));
const asked = vi.hoisted(() => ({ panel: "briefing+assistant", again: () => {} }));
const refresh = vi.hoisted(() => vi.fn(async () => {}));

// The providers each reach for IPC of their own (theme prefs, user settings, the briefing itself);
// none of that is what this test is about, so they are reduced to pass-throughs. Each factory
// declares its own, because `vi.mock` is hoisted above every module-level binding.
type Wrap = { children?: ReactNode };
vi.mock("./theme", () => ({
  useTheme: () => ({ depth: "min" }),
  ThemeProvider: ({ children }: Wrap) => <>{children}</>,
  UserTimeProvider: ({ children }: Wrap) => <>{children}</>,
}));
vi.mock("./lib/briefing", () => ({
  BriefingProvider: ({ children }: Wrap) => <>{children}</>,
  useBriefing: () => ({ refresh }),
}));
vi.mock("./components/ui", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ErrorBoundary: ({ children }: Wrap) => <>{children}</>,
}));
vi.mock("./components/ui/useEdgeResizeCursor", () => ({ useEdgeResizeCursor: () => {} }));
vi.mock("./components/Briefing", () => ({
  Briefing: () => (
    <a href="https://example.com/x" target="_blank" rel="noreferrer">
      a link in the briefing
    </a>
  ),
}));

const opened = vi.mocked(openUrl);

beforeEach(() => {
  opened.mockClear();
  asked.panel = "briefing+assistant";
});

afterEach(cleanup);

describe("the briefing window's root", () => {
  it("intercepts a link in the briefing and hands it to the OS browser", () => {
    render(<PopoverRoot />);
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    screen.getByText("a link in the briefing").dispatchEvent(ev);
    expect(opened).toHaveBeenCalledWith("https://example.com/x");
    // And the window itself must not be left to act on the navigation.
    expect(ev.defaultPrevented).toBe(true);
  });

  // Its commands are held during a change of the vault, as every window's are.
  it("is covered while PM changes the vault, its drag strip left out, and says when that failed", () => {
    render(<PopoverRoot />);
    act(() => setVaultChange("changing"));
    expect(screen.getByRole("alertdialog", { name: "Changing your vault…" })).toBeTruthy();
    expect(screen.getByText("a link in the briefing").closest("[inert]")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open PM" }).closest("[inert]")).toBeNull();
    act(() => setVaultChange("failed"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("from its main window");
    act(() => setVaultChange("still"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // This window can't send an event or open a page of PM's, so both go through one of PM's own commands.
  it("has the Focus box, whose questions and projects open in the main window", async () => {
    render(<PopoverRoot />);
    const type = async (text: string) => {
      const line = screen.getByLabelText("Tell PM what changed, or ask");
      fireEvent.change(line, { target: { value: text } });
      await act(async () => fireEvent.keyDown(line, { key: "Enter" }));
    };
    vi.mocked(routeFocusInput).mockResolvedValue({ kind: "ask", text: "what is due?" });
    await type("what is due?");
    expect(showInMainWindow).toHaveBeenLastCalledWith({ view: "chat", question: "what is due?" });
    vi.mocked(routeFocusInput).mockResolvedValue({ kind: "edit", project: "Atlas" });
    await type("change the pitch");
    expect(showInMainWindow).toHaveBeenLastCalledWith({ view: "project", project: "Atlas" });

    vi.mocked(routeFocusInput).mockResolvedValue({ kind: "resolve", flag_id: 4, label: "pitch" });
    const entry: AssistantEntry = {
      id: 9,
      batch: 9,
      origin: { from: "focus", conversation: null, message: null },
      said: "the pitch is done",
      small: false,
      state: "proposed",
      change: { kind: "resolve_flag", id: 4 },
      about: "pitch",
      project: null,
      fields: [],
      becomes: {},
      reason: "",
      by_model: false,
      based_on: [],
      since: [],
      at: "2027-01-01T10:00:00.000Z",
      undone_at: null,
      carrier: null,
    };
    vi.mocked(askAboutFocusLine).mockResolvedValue({
      result: "proposed",
      proposed: { entries: [entry], dropped: 0, offer: false },
    });
    await type("the pitch is done");
    expect(askAboutFocusLine).toHaveBeenCalledWith("the pitch is done", null, 4, false);
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Yes" })));
    expect(decideAssistantChanges).toHaveBeenCalledWith([9], true, false);
    // Written again without it, for this window and, through the backend's event, for the others.
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("covers the Focus box with the briefing while PM changes the vault", () => {
    render(<PopoverRoot />);
    act(() => setVaultChange("changing"));
    expect(screen.getByLabelText("Tell PM what changed, or ask").closest("[inert]")).toBeTruthy();
    act(() => setVaultChange("still"));
  });

  it("shows the pieces it is asked for, and others when it is asked again", async () => {
    const box = () => screen.queryByLabelText("Tell PM what changed, or ask");
    const briefing = () => screen.queryByText("a link in the briefing");
    asked.panel = "tasks+upcoming";
    render(<PopoverRoot />);
    expect(await screen.findByText("the tasks")).toBeTruthy();
    expect(await screen.findByText("what is next")).toBeTruthy();
    expect(screen.getByText("Today")).toBeTruthy();
    expect(box() ?? briefing()).toBeNull();

    asked.panel = "assistant-texting";
    await act(async () => asked.again());
    expect(box()).toBeTruthy();
    expect(screen.getByText("Assistant")).toBeTruthy();
    expect(screen.queryByText("the tasks") ?? briefing()).toBeNull();

    // A word this page doesn't know shows the usual window, never an empty one.
    asked.panel = "something new";
    await act(async () => asked.again());
    expect(box() && briefing()).toBeTruthy();
    expect(screen.getByText("Today's briefing")).toBeTruthy();
  });

  it("still renders its own chrome", () => {
    render(<PopoverRoot />);
    // The drag strip is this frameless window's only way to be moved or closed, so a regression that
    // takes it out has to be loud.
    // Named by what it says (WCAG 2.5.3): a speech user says "click Open PM".
    expect(screen.getByRole("button", { name: "Open PM" })).toBeTruthy();
    expect(screen.getByLabelText("Close this window")).toBeTruthy();
  });
});
