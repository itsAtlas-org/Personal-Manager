// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Focus box on its own, as both its hosts use it: what is handed over, what is kept, and what is
// still there when the box comes back.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AnswerPiece,
  AssistantProposed,
  CalendarEvent,
  FocusExchange,
  FocusOrdered,
  FocusRoute,
  FocusTalk,
  PmGuide,
  PmOffer,
} from "../lib/types";

const m = vi.hoisted(() => ({
  route: null as unknown,
  askAbout: vi.fn<(text: string, draft: unknown, flag: number | null) => void>(),
  talk: { exchanges: [], running: null, lookups: [] } as unknown,
  /** The answer being written: its words, and how it ends. */
  asked: null as null | {
    text: string;
    words: (w: string) => void;
    end: (e: unknown) => void;
    fail: (e: unknown) => void;
  },
  aboutPm: null as null | { guide: PmGuide; idea: boolean },
  heard: new Set<() => void>(),
  stop: vi.fn(async () => {}),
  clear: vi.fn(),
  intoChat: vi.fn(async () => 31),
  words: null as string | null,
  auto: vi.fn(async () => {}),
  /** What went to the web: the line, the words the assistant wrote, whether there was a press. */
  lookUp: vi.fn(),
  /** What comes of a line that asks for a change. */
  ordered: null as unknown,
  change: vi.fn(),
  pick: vi.fn(),
  decide: vi.fn(),
  endLookup: vi.fn(),
  again: vi.fn(),
  /** What the assistant's log hears of the person's presses. */
  note: vi.fn(),
  /** Whether there is an icon for a live talk, and what it opens. */
  talkOn: false,
  modsChanged: null as null | (() => void),
  headphones: false,
  done: vi.fn(),
  spoken: vi.fn(),
  ear: null as null | ((e: unknown) => void),
  listening: 0,
  mouth: null as null | ((e: unknown) => void),
  says: [] as string[],
}));
vi.mock("../lib/ipc", () => ({
  routeFocusInput: async () => m.route,
  askAboutFocusLine: async (text: string, draft: unknown, flag: number | null) => {
    m.askAbout(text, draft, flag);
    return m.ordered;
  },
  noteAsked: m.note,
  getPref: async () => null,
  setPref: async () => {},
  focusTalk: async () => m.talk,
  askInFocus: (text: string, piece: (p: AnswerPiece) => void, aloud: boolean) =>
    new Promise((end, fail) => {
      if (aloud) m.spoken(text);
      const words = (each: string) => piece({ kind: "words", text: each });
      m.asked = { text, words, end, fail };
    }),
  talkOn: async () => m.talkOn,
  onVoiceInputChanged: async () => () => {},
  onModsChanged: async (changed: () => void) => {
    m.modsChanged = changed;
    return () => {};
  },
  voiceStatus: async () => ({
    aloud: { by: "here", headphones: m.headphones },
    voices: [{ whole: true, languages: ["en"] }],
  }),
  startTalkTurn: async (_language: string, _begins: boolean, on: (e: unknown) => void) => {
    m.ear = on;
    m.listening += 1;
    return { id: m.listening, company: null, live: true, checked: false };
  },
  stopDictation: async (id: number) => {
    m.done(id);
  },
  dropDictation: async () => {
    m.ear = null;
  },
  startSpeaking: async (_language: string, on: (e: unknown) => void) => {
    m.mouth = on;
    return { id: 1, company: null };
  },
  speakSentence: async (_id: number, text: string) => m.says.push(text) > 0,
  endSpeaking: async () => {},
  hushSpeaking: async () => {},
  askAboutPm: (text: string, guide: PmGuide, idea: boolean) =>
    new Promise((end, fail) => {
      m.aboutPm = { guide, idea };
      m.asked = { text, words: () => {}, end, fail };
    }),
  devModeState: async () => ({ on: false, problem: null }),
  onFocusTalk: async (heard: () => void) => {
    m.heard.add(heard);
    return () => m.heard.delete(heard);
  },
  stopFocusAnswer: m.stop,
  putFocusAnswerAway: async () => {
    const talk = m.talk as FocusTalk;
    m.talk = { ...talk, exchanges: talk.exchanges.map((e) => ({ ...e, open: false })) };
    return m.talk;
  },
  clearFocusTalk: async () => {
    m.clear();
    return (m.talk = { exchanges: [], running: null, lookups: [] });
  },
  continueFocusInChat: m.intoChat,
  setWebSearchAuto: m.auto,
  changeFromFocus: async (text: string, flag: number | null) => {
    m.change(text, flag);
    return m.ordered;
  },
  pickFocusChange: async (text: string, draft: unknown) => {
    m.pick(text, draft);
    return m.ordered;
  },
  decideAssistantChanges: async (ids: number[], yes: boolean, anyway: boolean) => {
    await m.decide(ids, yes, anyway);
    return ids.map((id) => ({ result: "done", id }));
  },
  undoAssistantChanges: async (ids: number[]) => ids.map((id) => ({ result: "done", id })),
  wordsToLookUp: async () => m.words,
  lookUp: async (text: string, words: string | null, pressed: boolean) => {
    m.lookUp(text, words, pressed);
    const talk = m.talk as FocusTalk;
    const id = talk.lookups.length + 1;
    const one = { id, question: text, words, chat: 40 + id, failed: null };
    return (m.talk = { ...talk, lookups: [...talk.lookups, one] });
  },
  stopLookup: async (id: number) => {
    m.endLookup(id);
    const talk = m.talk as FocusTalk;
    return (m.talk = { ...talk, lookups: talk.lookups.filter((l) => l.id !== id) });
  },
  retryLookup: async (id: number) => {
    m.again(id);
    const talk = m.talk as FocusTalk;
    return (m.talk = { ...talk, lookups: talk.lookups.map((l) => ({ ...l, failed: null })) });
  },
}));

import { writeFocusReplies } from "../lib/focusPrefs";
import { useTargetOpener } from "../lib/targets";
import { FocusBox } from "./FocusBox";
import { ThemeProvider } from "../theme";
import { BRITISH, setRegionLocale } from "../kit/lib/region";

const onAsk = vi.fn<(text: string) => void | Promise<void>>();
const onOpenProject = vi.fn<(project: string) => void | Promise<void>>();
const onResolved = vi.fn();
const onCalendar = vi.fn();
const onMail = vi.fn();

/** The small briefing window has no Calendar to go to. */
const show = (compact = false) =>
  render(
    <ThemeProvider>
      <FocusBox
        onAsk={onAsk}
        onOpenProject={onOpenProject}
        onResolved={onResolved}
        onCalendar={compact ? undefined : onCalendar}
        onMail={compact ? undefined : onMail}
        compact={compact}
      />
    </ThemeProvider>,
  );
const line = () => screen.getByLabelText("Tell PM what changed, or ask") as HTMLInputElement;
const type = async (text: string, route: FocusRoute) => {
  m.route = route;
  fireEvent.change(line(), { target: { value: text } });
  await act(async () => fireEvent.keyDown(line(), { key: "Enter" }));
};

const exchange = (id: number, question: string, answer: string, open = true): FocusExchange => ({
  id,
  asked_at: "2026-12-29T12:00:00Z",
  question,
  answer,
  model: "llama3",
  local: true,
  open,
  about_pm: null,
  web: null,
  health: false,
});
/** PM keeps an answer, and says that something changed. */
const answered = async (e: FocusExchange) => {
  const talk = m.talk as FocusTalk;
  m.talk = { exchanges: [e, ...talk.exchanges], running: null, lookups: [] };
  await act(async () => m.asked!.end(e));
};
const press = (name: string | RegExp) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

beforeEach(() => {
  setRegionLocale(BRITISH);
  m.talk = { exchanges: [], running: null, lookups: [] };
  m.asked = null;
  localStorage.clear();
  onAsk.mockReset();
  onOpenProject.mockReset();
  onResolved.mockReset();
  m.askAbout.mockClear();
  m.lookUp.mockClear();
  m.auto.mockClear();
  m.words = null;
  Object.assign(m, { talkOn: false, headphones: false, ear: null, listening: 0, mouth: null });
  m.says = [];
  m.spoken.mockReset();
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  // The line outlives the box on purpose, so the next test starts from an empty one.
  if (screen.queryByRole("button", { name: "Cancel" }))
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  if (screen.queryByLabelText("Tell PM what changed, or ask"))
    fireEvent.change(line(), { target: { value: "" } });
  cleanup();
  setRegionLocale(null);
});

const change = (text: string, flag: number | null = null): FocusRoute => ({
  kind: "change",
  text,
  flag,
});

let batch = 0;
const proposed = (title: string, dropped = 0) => {
  batch += 1;
  const one: AssistantProposed["entries"][number] = {
    id: batch,
    batch,
    origin: { from: "focus", conversation: null, message: null },
    said: title,
    small: true,
    state: "proposed",
    change: {
      kind: "add_task",
      title,
      why: null,
      project: null,
      milestone_id: null,
      do_start: null,
      do_end: null,
      deadline: null,
    },
    about: title,
    project: null,
    fields: [],
    becomes: { title },
    reason: "",
    by_model: false,
    based_on: [],
    since: [],
    at: "2026-12-29T10:00:00.000Z",
    undone_at: null,
    carrier: null,
  };
  return { result: "proposed" as const, proposed: { entries: [one], dropped, offer: false } };
};

describe("the Focus box", () => {
  it("marks nothing done before the yes, and says so once it has", async () => {
    show();
    m.ordered = proposed("Atlas: pitch");
    await type("the pitch is done", { kind: "resolve", flag_id: 4, label: "Atlas: pitch" });
    expect(m.askAbout).toHaveBeenCalledWith("the pitch is done", null, 4);
    expect(m.decide).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Yes" })));
    expect(m.decide).toHaveBeenCalledWith([batch], true, false);
    expect(onResolved).toHaveBeenCalledOnce();
    expect(screen.getByRole("group", { name: /^Saved in PM/ })).toBeTruthy();
    expect(line().value).toBe("");
  });

  it("takes a line that asks for a mail to the Mail tab, and the small window says where", async () => {
    const text = "email Ann that Thursday works";
    show();
    await type(text, { kind: "mail", text });
    expect(onMail).toHaveBeenCalledWith(text);
    expect(line().value).toBe("");
    cleanup();
    onMail.mockReset();
    show(true);
    await type(text, { kind: "mail", text });
    expect(screen.getByRole("status").textContent).toMatch(/this small one can't/);
    expect(line().value).toBe(text);
  });

  it("empties the line once a question or a project has been handed over", async () => {
    show();
    await type("what is due?", { kind: "ask", text: "what is due?" });
    expect(onAsk).toHaveBeenCalledWith("what is due?");
    expect(line().value).toBe("");
    await type("open Atlas", { kind: "edit", project: "Atlas" });
    expect(onOpenProject).toHaveBeenCalledWith("Atlas");
    expect(line().value).toBe("");
  });

  it("shows what a line would change, and still has it after a tab switch, with Undo", async () => {
    const first = show();
    m.ordered = proposed("Buy bread");
    await type("add a task to buy bread", change("add a task to buy bread"));
    expect(m.change).toHaveBeenCalledWith("add a task to buy bread", null);
    expect(onAsk).not.toHaveBeenCalled();
    expect(line().value).toBe("");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Yes" })));
    expect(m.decide).toHaveBeenCalledWith([batch], true, false);
    first.unmount();
    show();
    expect(screen.queryByRole("button", { name: "Yes" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  });

  it("keeps the line where nothing came of it, and says why", async () => {
    show();
    m.ordered = { result: "nothing", why: "PM didn't find what to change." };
    await type("tick off the thing", change("tick off the thing"));
    expect(line().value).toBe("tick off the thing");
    expect(screen.getByRole("status").textContent).toBe("PM didn't find what to change.");
  });

  it("asks which one, where a line fits several", async () => {
    show(true);
    const drafts = [1, 2].map((id) => ({
      change: { kind: "task_status" as const, id, status: "done" as const },
      reason: "",
      by_model: false,
      based_on: [],
    }));
    m.ordered = {
      result: "which",
      options: [
        { label: "Write the draft for Harbour", draft: drafts[0] },
        { label: "Send the draft for Harbour, due 2031-01-04", draft: drafts[1] },
      ],
    };
    await type("the draft is done", change("the draft is done"));
    m.ordered = proposed("Send the draft", 1);
    await act(
      async () =>
        void fireEvent.click(screen.getByRole("button", { name: /^Send the draft.*04-01-2031$/ })),
    );
    expect(m.pick).toHaveBeenCalledWith("the draft is done", drafts[1]);
    expect(screen.getByRole("button", { name: "Yes" })).toBeTruthy();
    expect(screen.getByText(/left out one change/)).toBeTruthy();
    // The next line takes its place.
    m.ordered = proposed("Something else");
    await type("add something else", change("add something else"));
    expect(screen.getByRole("group", { name: /Something else/ })).toBeTruthy();
    expect(screen.queryByText(/left out/)).toBeNull();
  });

  describe("a line about the calendar (#1447)", () => {
    const event = (id: string, summary: string) =>
      ({
        id,
        summary,
        start: "2031-01-02T15:30:00",
        end: "2031-01-02T16:00:00",
        all_day: false,
      }) as CalendarEvent;
    const at = {
      day: "2031-01-03",
      start: "10:00",
      end: null,
      zone: null,
      zone_unread: false,
    };
    const move = (...events: CalendarEvent[]): FocusOrdered => ({
      result: "move_event",
      events,
      at,
    });

    it("shows where the event would go, and the Calendar moves it after a yes", async () => {
      m.ordered = move(event("e1", "Dentist"));
      show();
      await type("move the dentist to Friday at 10", change("move the dentist to Friday at 10"));
      const yes = await screen.findByRole("button", { name: "Move it" });
      const said = screen.getAllByText(/^Move/)[0].textContent;
      expect(said).toMatch(/02-01-2031 .*15:30.* → 03-01-2031 .*10:00/);
      expect(onCalendar).not.toHaveBeenCalled();
      await act(async () => void fireEvent.click(yes));
      expect(onCalendar).toHaveBeenCalledWith({
        kind: "move",
        event: event("e1", "Dentist"),
        at,
        said: "move the dentist to Friday at 10",
      });
      expect(line().value).toBe("");
      expect(screen.queryByRole("button", { name: "Move it" })).toBeNull();
    });

    it("asks which event, and does nothing after a no", async () => {
      m.ordered = move(event("e1", "Harbour meeting"), event("e2", "Garden meeting"));
      show();
      await type("move the meeting", change("move the meeting"));
      const garden = await screen.findByRole("button", { name: /^Garden meeting/ });
      await act(async () => void fireEvent.click(garden));
      expect(screen.getByText("Garden meeting")).toBeTruthy();
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "No" })));
      expect(screen.queryByText("Garden meeting")).toBeNull();
      expect(onCalendar).not.toHaveBeenCalled();
      expect(m.note).toHaveBeenLastCalledWith("move the meeting", "no", undefined);
    });

    it("opens a new event in the Calendar, and saves nothing itself", async () => {
      m.ordered = { result: "new_event", title: "Lunch", at };
      show();
      await type("add an event lunch", change("add an event lunch"));
      const open = await screen.findByRole("button", { name: "Open in Calendar" });
      await act(async () => void fireEvent.click(open));
      expect(onCalendar).toHaveBeenCalledWith({
        kind: "add",
        title: "Lunch",
        at,
        said: "add an event lunch",
      });
      expect(m.note).toHaveBeenLastCalledWith(
        "add an event lunch",
        "yes",
        `"Lunch" ${JSON.stringify(at)}`,
      );
    });

    it("shows a time on another clock with its place, and when that is here", async () => {
      // Kathmandu is a quarter of an hour off every other clock.
      const there = { ...at, end: "10:30", zone: "Asia/Kathmandu" };
      m.ordered = { result: "new_event", title: "Call", at: there };
      show();
      await type("add an event call", change("add an event call"));
      await screen.findByRole("button", { name: "Open in Calendar" });
      const said = screen.getByText(/^New event/).textContent;
      expect(said).toMatch(/03-01-2031 .*10:00.10:30 in Kathmandu\. For you that is .*:[14]5/);
      expect(said).not.toMatch(/can't tell/);
    });

    it("says so when it can't tell which time zone was meant", async () => {
      m.ordered = { result: "new_event", title: "Call", at: { ...at, zone_unread: true } };
      show();
      await type("add an event call", change("add an event call"));
      expect(await screen.findByText(/can't tell which time zone you mean/)).toBeTruthy();
    });

    it("sends the small window's person to PM's own", async () => {
      m.ordered = move(event("e1", "Dentist"));
      show(true);
      await type("move the dentist", change("move the dentist"));
      expect(screen.getByRole("status").textContent).toMatch(/this small one can't/);
      expect(screen.queryByRole("button", { name: "Move it" })).toBeNull();
    });
  });

  it("keeps the line, and says why, when the question was refused", async () => {
    onAsk.mockRejectedValue("PM is locked: unlock it first");
    show(true);
    await type("what is due?", { kind: "ask", text: "what is due?" });
    expect(line().value).toBe("what is due?");
    expect(screen.getByRole("status").textContent).toBe("PM is locked: unlock it first");
  });

  it("keeps a half-typed line while it is off the page, and not one that has been asked", async () => {
    const first = show();
    fireEvent.change(line(), { target: { value: "half a thou" } });
    first.unmount();
    const second = show();
    expect(line().value).toBe("half a thou");
    // As on the Focus tab, where asking opens Chat and takes the box off the page.
    onAsk.mockImplementation(() => second.unmount());
    await type("what is due?", { kind: "ask", text: "what is due?" }).catch(() => {});
    show();
    expect(line().value).toBe("");
  });
});

describe("a line for the web", () => {
  const world = (web: "line" | "goes_on"): FocusRoute => ({
    kind: "choose",
    text: "trains to Ghent",
    world: true,
    web,
  });
  /** Something changed in PM, and the box reads it. */
  const now = async (talk: Partial<FocusTalk>) => {
    m.talk = { ...(m.talk as FocusTalk), ...talk };
    await act(async () => m.heard.forEach((heard) => heard()));
  };

  it("goes only after a press, and then the box is free", async () => {
    show();
    await type("trains to Ghent", world("line"));
    expect(m.lookUp).not.toHaveBeenCalled();
    expect(screen.getByText("Search the web for exactly this line?")).toBeTruthy();
    await press("Search the web");
    expect(m.lookUp).toHaveBeenCalledWith("trains to Ghent", null, true);
    expect(m.auto).not.toHaveBeenCalled();
    expect(line().value).toBe("");
    expect(screen.getByText("Looking this up on the web…")).toBeTruthy();
    // The assistant can be asked something else meanwhile.
    await type("what is due?", { kind: "answer", text: "what is due?" });
    expect(m.asked!.text).toBe("what is due?");
    await act(async () => m.asked!.end(null));
    await press("Stop");
    expect(m.endLookup).toHaveBeenCalledWith(1);
    expect(screen.queryByText("Looking this up on the web…")).toBeNull();
  });

  it("asks no more once that is ticked", async () => {
    show();
    await type("trains to Ghent", world("line"));
    fireEvent.click(screen.getByRole("checkbox"));
    expect(m.auto).not.toHaveBeenCalled();
    await press("Search the web");
    expect(m.auto).toHaveBeenCalledWith(true);

    await type("trains to Ghent", { kind: "look_up", text: "trains to Ghent" });
    expect(m.lookUp).toHaveBeenLastCalledWith("trains to Ghent", null, false);
    expect(line().value).toBe("");
  });

  it("says when the search is made from more than the line", async () => {
    show();
    await type("trains to Ghent", world("goes_on"));
    expect(screen.getByText(/from this line and the ones before it/)).toBeTruthy();
    expect(screen.queryByText(/exactly/)).toBeNull();
  });

  it("shows the words the assistant wrote, and sends those that are in the box", async () => {
    show();
    m.words = "weather in Porto on 14 March";
    await type("will it rain at the launch?", {
      kind: "both",
      text: "will it rain at the launch?",
    });
    expect(m.lookUp).not.toHaveBeenCalled();
    const words = screen.getByLabelText(/exactly this/) as HTMLTextAreaElement;
    expect(words.value).toBe("weather in Porto on 14 March");
    fireEvent.change(words, { target: { value: "weather in Porto" } });
    await press("Search");
    expect(m.lookUp).toHaveBeenCalledWith("will it rain at the launch?", "weather in Porto", true);
    expect(screen.queryByLabelText(/exactly this/)).toBeNull();

    // Another line makes them somebody else's words.
    await type("will it rain at the launch?", {
      kind: "both",
      text: "will it rain at the launch?",
    });
    fireEvent.change(line(), { target: { value: "will it" } });
    expect(screen.queryByLabelText(/exactly this/)).toBeNull();
  });

  it("answers from PM when there is nothing to search for", async () => {
    show();
    await type("will it rain at the launch?", {
      kind: "both",
      text: "will it rain at the launch?",
    });
    expect(m.lookUp).not.toHaveBeenCalled();
    expect(m.asked!.text).toBe("will it rain at the launch?");
    await act(async () => m.asked!.end(null));
  });

  it("shows why one failed, and tries it again", async () => {
    m.talk = {
      exchanges: [],
      running: null,
      lookups: [{ id: 5, question: "trains", words: null, chat: 9, failed: "No network." }],
    };
    show();
    expect(await screen.findByText("No network.")).toBeTruthy();
    await press("Try again");
    expect(m.again).toHaveBeenCalledWith(5);
    expect(screen.getByText("Looking this up on the web…")).toBeTruthy();
  });

  it.each([false, true])(
    "links only to what the search returned (texting: %s)",
    async (texting) => {
      if (texting) writeFocusReplies("texting");
      const opened = vi.fn();
      function Opener() {
        useTargetOpener(opened);
        return null;
      }
      render(<Opener />);
      show();
      const page = (title: string, url: string) => ({
        kind: "web" as const,
        title,
        url,
        fetched_at: null,
      });
      await now({
        exchanges: [
          {
            ...exchange(
              6,
              "trains to Ghent",
              "At nine. See https://evil.example/?q=1 [x](https://evil.example)",
            ),
            web: { chat: 41, message: 2, both: false, words: null },
            pages: [page("Timetable", "https://example.com/t"), page("Odd", "javascript:alert(1)")],
            searched: "PM searched the web for “trains Ghent”.",
          },
        ],
      });
      expect(
        screen.getByText(/From the web\. PM searched the web for “trains Ghent”\./),
      ).toBeTruthy();
      const links = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
      expect(links).toEqual(["https://example.com/t"]);
      expect(screen.getByText("Odd")).toBeTruthy();
      // It has its chat already, so there is nothing to agree to.
      await press("Open the chat");
      expect(m.intoChat).toHaveBeenCalledWith(6);
      expect(opened).toHaveBeenCalledWith("#pm-open/chat/31");
    },
  );
});

describe("a question for the assistant", () => {
  const mine = (text: string): FocusRoute => ({ kind: "answer", text });

  it("is answered under the box, and the line is free for the next", async () => {
    show();
    await type("what is due?", mine("what is due?"));
    expect(onAsk).not.toHaveBeenCalled();
    expect(line().value).toBe("");
    expect(screen.getByText("Looking in PM…")).toBeTruthy();
    await act(async () => m.asked!.words("The budget [T1] is due 2099-01-02. [T"));
    const region = screen.getByLabelText("The assistant's answer");
    expect(region.textContent).toContain("The budget is due 02-01-2099.");
    expect(region.textContent).not.toContain("[T");
    // The next line can be typed meanwhile, and waits for its turn.
    fireEvent.change(line(), { target: { value: "and then?" } });
    expect((screen.getByRole("button", { name: "Go" }) as HTMLButtonElement).disabled).toBe(true);

    await answered(exchange(1, "what is due?", 'The [budget](#pm-open/task/7 "Open budget").'));
    expect(screen.getByRole("link").getAttribute("href")).toBe("#pm-open/task/7");
    expect(line().value).toBe("and then?");
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("goes on being answered while the box is off the page", async () => {
    const first = show();
    await type("what is due?", mine("what is due?"));
    await act(async () => m.asked!.words("The bud"));
    first.unmount();
    await act(async () => m.asked!.words("get."));
    show();
    expect(screen.getByLabelText("The assistant's answer").textContent).toContain("The budget.");
    cleanup();
    await answered(exchange(1, "what is due?", "The budget."));
    show();
    expect(await screen.findByText("The budget.")).toBeTruthy();
  });

  it("gives the line back when it fails or is stopped", async () => {
    show();
    await type("what is due?", mine("what is due?"));
    await act(async () => m.asked!.fail("The local model isn't running."));
    expect(line().value).toBe("what is due?");
    expect(screen.getByText("The local model isn't running.")).toBeTruthy();
    expect(onAsk).not.toHaveBeenCalled();

    await type("what is due?", mine("what is due?"));
    await press("Stop");
    expect(m.stop).toHaveBeenCalledOnce();
    await act(async () => m.asked!.end(null));
    expect(line().value).toBe("what is due?");
    expect(screen.getByText("Stopped.")).toBeTruthy();
  });

  it("goes nowhere by itself when PM can't tell where to look", async () => {
    show();
    await type("trains to Ghent", {
      kind: "choose",
      text: "trains to Ghent",
      world: true,
      web: "no",
    });
    expect(onAsk).not.toHaveBeenCalled();
    expect(m.asked).toBeNull();
    expect(line().value).toBe("trains to Ghent");
    // Another line is another question.
    fireEvent.change(line(), { target: { value: "trains" } });
    expect(screen.queryByRole("button", { name: "Ask in Chat" })).toBeNull();

    await type("trains to Ghent", {
      kind: "choose",
      text: "trains to Ghent",
      world: true,
      web: "no",
    });
    await press("Ask in Chat");
    expect(onAsk).toHaveBeenCalledWith("trains to Ghent");
    expect(line().value).toBe("");

    await type("the budget", { kind: "choose", text: "the budget", world: false, web: "no" });
    await press("Answer from PM");
    expect(m.asked!.text).toBe("the budget");
    await act(async () => m.asked!.end(null));
  });

  it("folds the earlier ones, and clears them after a yes", async () => {
    m.talk = {
      exchanges: [exchange(3, "and then?", "Rest."), exchange(2, "what is due?", "The budget.")],
      running: null,
      lookups: [],
    };
    show();
    expect(await screen.findByText("Rest.")).toBeTruthy();
    expect(screen.queryByText("The budget.")).toBeNull();
    await press("Earlier (1)");
    expect(screen.getByText("The budget.")).toBeTruthy();
    // Done with it: it joins the others.
    await press("Done");
    expect(screen.queryByLabelText("The assistant's answer")).toBeNull();
    await press("Clear all");
    expect(m.clear).not.toHaveBeenCalled();
    await press("Clear");
    expect(m.clear).toHaveBeenCalledOnce();
    expect(screen.queryByText("and then?")).toBeNull();
  });

  it("goes on in a chat after saying what the chat gets", async () => {
    m.talk = {
      exchanges: [exchange(3, "what is due?", "The budget.")],
      running: null,
      lookups: [],
    };
    const opened = vi.fn();
    function Opener() {
      useTargetOpener(opened);
      return null;
    }
    render(<Opener />);
    show(true);
    await screen.findByText("The budget.");
    await press("Continue in Chat");
    expect(m.intoChat).not.toHaveBeenCalled();
    expect(screen.getByText(/It uses your Chat model/)).toBeTruthy();
    await press("Open the chat");
    expect(m.intoChat).toHaveBeenCalledWith(3);
    expect(opened).toHaveBeenCalledWith("#pm-open/chat/31");
  });

  it("offers no chat under an answer with health figures in it", async () => {
    const answer = { ...exchange(3, "how did I sleep?", "Seven hours a night."), health: true };
    m.talk = { exchanges: [answer], running: null, lookups: [] };
    show(true);
    await screen.findByText("Seven hours a night.");
    expect(screen.queryByRole("button", { name: "Continue in Chat" })).toBeNull();
  });

  it("shows all of them like messages when that is chosen, and follows the choice", async () => {
    m.talk = {
      exchanges: [exchange(3, "and then?", "Rest."), exchange(2, "what is due?", "The budget.")],
      running: null,
      lookups: [],
    };
    show();
    await screen.findByText("Rest.");
    expect(screen.queryByRole("log")).toBeNull();
    // As the Assistant page in Settings does it, with this box still on the page.
    act(() => writeFocusReplies("texting"));
    const messages = screen.getByRole("log");
    expect(messages.textContent).toMatch(/what is due\?.*The budget\..*and then\?.*Rest\./);
    expect(messages.compareDocumentPosition(line())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByRole("button", { name: /Earlier/ })).toBeNull();

    await type("what else?", mine("what else?"));
    await act(async () => m.asked!.words("Not"));
    expect(messages.textContent).toMatch(/Rest\..*what else\?.*Not$/);
    await answered(exchange(4, "what else?", "Nothing."));
    await press("New topic");
    // Still there to read: only the next line starts afresh.
    expect(messages.textContent).toContain("Nothing.");
    expect(screen.queryByRole("button", { name: "New topic" })).toBeNull();
  });

  it("shows what another window asked, and what became of it", async () => {
    show();
    m.talk = { exchanges: [], running: "what is due?" };
    await act(async () => m.heard.forEach((h) => h()));
    expect(screen.getByText("what is due?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    m.talk = {
      exchanges: [exchange(4, "what is due?", "The budget.")],
      running: null,
      lookups: [],
    };
    await act(async () => m.heard.forEach((h) => h()));
    expect(screen.getByText("The budget.")).toBeTruthy();
  });
});

describe("a line about PM itself", () => {
  const offer = (over: Partial<PmOffer>): PmOffer => ({
    prompt: null,
    wish: false,
    a_mod: false,
    looked_online: false,
    ...over,
  });
  const about = async (over: Partial<PmOffer>, idea = true) => {
    show();
    await type("I want a timer in PM", { kind: "about_pm", text: "I want a timer in PM", idea });
    await vi.waitFor(() => expect(m.asked).not.toBeNull());
    await answered({
      ...exchange(4, "I want a timer in PM", "PM has no timer."),
      about_pm: offer(over),
    });
  };

  it("goes with what the app knows about itself, and to no chat", async () => {
    await about({}, false);
    expect(m.aboutPm!.idea).toBe(false);
    expect(m.aboutPm!.guide.tabs).toContain("Focus");
    expect(m.aboutPm!.guide.parts.length).toBeGreaterThan(100);
    expect(screen.getByText("PM has no timer.")).toBeTruthy();
    expect(onAsk).not.toHaveBeenCalled();
    // A chat knows nothing of PM.
    expect(screen.queryByRole("button", { name: "Continue in Chat" })).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("gives a maker of PM the prompt to copy", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await about({ prompt: "Add a timer\n\n[x](https://example.org)", wish: true });
    // Plain text: nothing in it is a link.
    expect(screen.queryByRole("link")).toBeNull();
    await press("Copy prompt");
    expect(writeText).toHaveBeenCalledWith("Add a timer\n\n[x](https://example.org)");
    vi.unstubAllGlobals();
  });

  it("folds a long prompt, with no scroll bar of its own beside the answer's", async () => {
    await about({
      prompt: Array.from({ length: 40 }, (_, i) => `Step ${i}`).join("\n"),
      wish: true,
    });
    const words = screen.getByRole("group", { name: "The prompt" });
    expect(words.className).not.toMatch(/overflow-y-auto/);
    expect(words.className).toContain("pm-prompt-cut");
    await press("Show the whole prompt");
    expect(words.className).not.toContain("pm-prompt-cut");
    await press("Show less");
    expect(words.className).toContain("pm-prompt-cut");
  });

  it("shows anybody else how to make it", async () => {
    await about({ wish: true, a_mod: true, looked_online: true });
    const links = screen.getAllByRole("link").map((l) => l.getAttribute("href"));
    expect(links).toEqual([
      expect.stringMatching(/\/Personal-Manager\/blob\/main\/mods\/README\.md$/),
      expect.stringMatching(/\/Personal-Manager\/blob\/main\/CONTRIBUTING\.md$/),
    ]);
    expect(screen.queryByRole("button", { name: "Copy prompt" })).toBeNull();
    expect(screen.getByText(/checked its public list/)).toBeTruthy();
  });
});

describe("a talk", () => {
  /** Begins one: PM listens. */
  const talk = async () => {
    m.talkOn = true;
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Live talk" }));
    await screen.findByRole("group", { name: "The talk with the assistant" });
    await vi.waitFor(() => expect(m.ear).not.toBeNull());
    await act(async () => m.ear!({ kind: "open" }));
  };
  /** The person says it, and is done. */
  const speak = (text: string) => {
    const turn = m.listening;
    return act(async () => {
      m.ear!({ kind: "words", done: [text], text: "" });
      m.ear!({ kind: "over", why: null, again: null });
      await vi.waitFor(() => expect(m.asked !== null || m.says.length > 0).toBe(true));
      expect(m.listening).toBe(turn);
    });
  };
  /** All that PM has said is heard. */
  const heard = async () => {
    const before = m.listening;
    await act(async () => {
      m.mouth!({ kind: "saying", n: 0 });
      m.mouth!({ kind: "over", why: null, company: null });
    });
    await vi.waitFor(() => expect(m.listening).toBe(before + 1));
  };

  it("has a button only with the Voice mod and the assistant on", async () => {
    show();
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Live talk" })).toBeNull();
  });

  it("answers what was said aloud, and listens again", async () => {
    await talk();
    m.route = { kind: "answer", text: "what is due today" };
    await speak("what is due today");
    expect(m.spoken).toHaveBeenCalledWith("what is due today");
    await act(async () => m.asked!.words("Two things. "));
    await vi.waitFor(() => expect(m.says).toEqual(["Two things."]));
    await answered(exchange(1, "what is due today", "Two things. The **budget** and the pitch."));
    await vi.waitFor(() => expect(m.says).toEqual(["Two things.", "The budget and the pitch."]));
    await heard();
    // What was typed before stays what it was: the talk has a line of its own.
    expect(line().value).toBe("");
  });

  it("asks before it changes anything, and a yes presses the button", async () => {
    await talk();
    m.ordered = proposed("Buy bread");
    m.route = change("add a task to buy bread");
    await speak("add a task to buy bread");
    await vi.waitFor(() => expect(m.says.join(" ")).toMatch(/Shall I do that\?$/));
    expect(m.decide).not.toHaveBeenCalled();
    await heard();
    await act(async () => {
      m.ear!({ kind: "words", done: ["Yes, please"], text: "" });
      m.ear!({ kind: "over", why: null, again: null });
    });
    await vi.waitFor(() => expect(m.decide).toHaveBeenCalledWith([batch], true, false));
  });

  it("says why a yes came to nothing, beside what it was for", async () => {
    await talk();
    m.ordered = proposed("Buy bread");
    m.route = change("add a task to buy bread");
    await speak("add a task to buy bread");
    await vi.waitFor(() => expect(m.says.length).toBeGreaterThan(0));
    const asked = [...m.says];
    await heard();
    m.says = [];
    m.decide.mockRejectedValueOnce("PM couldn't save it.");
    await act(async () => {
      m.ear!({ kind: "words", done: ["Yes, please"], text: "" });
      m.ear!({ kind: "over", why: null, again: null });
    });
    await vi.waitFor(() =>
      expect(m.says).toEqual([...asked.slice(0, -1), "PM couldn't save it.", "Shall I do that?"]),
    );
    expect(screen.getByText("PM couldn't save it.")).toBeTruthy();
  });

  it("has a button for who is done before PM notices", async () => {
    await talk();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    await act(async () => m.ear!({ kind: "words", done: [], text: "what is" }));
    await press("Done");
    expect(m.done).toHaveBeenCalledWith(m.listening);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Pause" }));
  });

  it("shows with headphones that PM hears while it speaks", async () => {
    m.headphones = true;
    await talk();
    m.route = { kind: "answer", text: "what is due today" };
    await act(async () => {
      m.ear!({ kind: "words", done: ["what is due today"], text: "" });
      m.ear!({ kind: "over", why: null, again: null });
      await vi.waitFor(() => expect(m.asked).not.toBeNull());
    });
    await vi.waitFor(() => expect(m.listening).toBeGreaterThan(1));
    await act(async () => m.ear!({ kind: "open" }));
    const bar = screen.getByRole("group", { name: "The talk with the assistant" });
    expect(bar.textContent).toMatch(/Thinking….*Listening/);
  });

  it("leaves the reading out to PM, where a screen reader would say it into the microphone", async () => {
    await talk();
    m.ordered = proposed("Buy bread");
    m.route = change("add a task to buy bread");
    await speak("add a task to buy bread");
    await vi.waitFor(() => expect(m.says.length).toBeGreaterThan(0));
    const loud = [...document.querySelectorAll("[role=status]")].filter(
      (el) => el.getAttribute("aria-live") !== "off" && el.textContent,
    );
    expect(loud).toEqual([]);
  });

  it("doesn't begin again by itself when the assistant is back on", async () => {
    await talk();
    const turns = m.listening;
    m.talkOn = false;
    await act(async () => m.modsChanged!());
    expect(screen.queryByRole("button", { name: "Live talk" })).toBeNull();
    expect(m.ear).toBeNull();
    m.talkOn = true;
    await act(async () => m.modsChanged!());
    await screen.findByRole("button", { name: "Live talk" });
    await act(async () => {});
    expect(screen.queryByRole("group", { name: "The talk with the assistant" })).toBeNull();
    expect(m.listening).toBe(turns);
  });

  it("is over with the button, and with Escape", async () => {
    await talk();
    await press("Live talk");
    expect(screen.queryByRole("group", { name: "The talk with the assistant" })).toBeNull();
    expect(m.ear).toBeNull();
    await press("Live talk");
    await vi.waitFor(() => expect(m.ear).not.toBeNull());
    fireEvent.keyDown(line(), { key: "Escape" });
    expect(screen.queryByRole("group", { name: "The talk with the assistant" })).toBeNull();
    expect(m.ear).toBeNull();
  });
});
