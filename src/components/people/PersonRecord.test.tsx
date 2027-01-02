// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The right pane's record (Contacts, slice 4b): each section is drawn and an empty one is not, dates
// and ages (with the clock pinned), links that open only when they are http, https or mailto, Copy,
// the label chips, "Add details", the sources and the project links. Invented people only.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Person, PersonDetail, PersonLabel, PersonRow } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  getPerson: vi.fn(),
  updatePerson: vi.fn(),
  listProjects: vi.fn(),
  linkPersonProject: vi.fn(),
  unlinkPersonProject: vi.fn(),
}));
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = { ...ipc };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      // A subscription (`onX`) answers with the way to stop it, anything else with an empty list.
      if (!(prop in target))
        target[prop] = /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      return target[prop];
    },
  });
});
const copied = vi.hoisted(() => vi.fn());
vi.mock("../../lib/contextMenu", async (orig) => ({
  ...(await orig<typeof import("../../lib/contextMenu")>()),
  copyViaHost: copied,
}));
const opened = vi.hoisted(() => vi.fn());
vi.mock("../../lib/linkFailure", async (orig) => ({
  ...(await orig<typeof import("../../lib/linkFailure")>()),
  openLink: opened,
}));

import { ThemeProvider } from "../../theme";
import { PersonRecord } from "./PersonRecord";
import { ContextMenuHost } from "../ui/ContextMenuHost";

const row: PersonRow = {
  id: 1,
  uid: "1".padStart(32, "0"),
  display_name: "Ada Example",
  primary: null,
  company: null,
  labels: [],
  starred: false,
  last_met: null,
  link_states: {},
  trashed_at: null,
  birthday: null,
  leap_day: null,
};

const ATOP = (short: string) => ({ short, parent_id: null, inherit: true });
const LABELS: PersonLabel[] = [
  { id: 1, uid: "l1".padEnd(32, "0"), name: "Friends", people: 1, own: 1, ...ATOP("Friends") },
  { id: 2, uid: "l2".padEnd(32, "0"), name: "Climbing", people: 0, own: 0, ...ATOP("Climbing") },
];

let nextId = 1;
function detail(kind: PersonDetail["kind"], value: string, over: Partial<PersonDetail> = {}) {
  return {
    id: nextId++,
    kind,
    label: "",
    value,
    parts: null,
    from_date: null,
    to_date: null,
    is_current: false,
    position: 0,
    ...over,
  } satisfies PersonDetail;
}

function bare(over: Partial<Person> = {}): Person {
  return {
    id: 1,
    uid: row.uid,
    display_name: "Ada Example",
    given_name: "Ada",
    middle_name: "",
    family_name: "Example",
    name_prefix: "",
    name_suffix: "",
    birthday: null,
    leap_day: null,
    met_where: "",
    met_on: null,
    notes: "",
    starred: false,
    trashed_at: null,
    created_at: "2026-11-01T10:00:00Z",
    updated_at: "2026-11-20T10:00:00Z",
    details: [],
    labels: [],
    last_met: null,
    timeline: { entries: [], next: null },
    sources: [],
    projects: [],
    ...over,
  };
}

function full(): Person {
  return bare({
    birthday: "1990-04-15",
    met_where: "A climbing wall in Leeds",
    met_on: "2019-05",
    notes: "Likes tea.\nAllergic to cats.",
    labels: [{ id: 1, name: "Friends" }],
    last_met: "2026-11-12",
    timeline: { entries: [], next: null },
    sources: [
      {
        id: 1,
        provider: "vcard",
        account: "",
        state: "linked",
        synced_at: null,
        created_at: "2026-11-12T09:00:00Z",
        dirty: false,
        open_conflicts: 0,
      },
    ],
    projects: ["Atlas"],
    details: [
      detail("nickname", "Ads"),
      detail("former_name", "Ada Sample"),
      detail("email", "ada@example.com", { label: "work" }),
      detail("phone", "555-0101", { label: "Mobile" }),
      detail("address", "1 Example Road\nLeeds", { label: "home" }),
      detail("web", "https://example.com/ada", { label: "Website" }),
      detail("web", "@ada_example", { label: "Instagram", position: 1 }),
      detail("web", "javascript:alert(1)", { label: "Odd", position: 2 }),
      detail("work", "Example Ltd", {
        parts: { title: "Engineer" },
        from_date: "2019-03",
        is_current: true,
      }),
      detail("date", "2020-06-05", { label: "Anniversary" }),
      detail("location", "Leeds", { from_date: "2026-03" }),
      detail("relation", "Bea Example", { label: "Sister" }),
      detail("custom", "Biscuit", { label: "Pet" }),
    ],
  });
}

const handlers = {
  run: vi.fn(async (write: () => Promise<unknown>) => {
    await write();
    return true;
  }),
  onEdit: vi.fn(),
  onStar: vi.fn(),
  onToggleLabel: vi.fn(),
  onNewLabel: vi.fn(),
  onOpenProject: vi.fn(),
};

async function show(
  person: Person,
  props: Partial<React.ComponentProps<typeof PersonRecord>> = {},
) {
  ipc.getPerson.mockResolvedValue(person);
  render(
    <ThemeProvider>
      <PersonRecord
        row={{ ...row, display_name: person.display_name }}
        version={0}
        labels={LABELS}
        {...handlers}
        {...props}
      />
    </ThemeProvider>,
  );
  await act(async () => {});
}

const region = (name: string) => screen.queryByRole("region", { name });

beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  nextId = 1;
  ipc.listProjects.mockResolvedValue(["Atlas", "Garden"]);
  ipc.linkPersonProject.mockResolvedValue("Garden");
  ipc.unlinkPersonProject.mockResolvedValue(undefined);
  // Only the date: timers stay real so the awaits in these tests behave.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 26, 12, 0, 0));
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("the sections", () => {
  it("draws each section a full record has", async () => {
    await show(full());
    for (const name of [
      "Contact",
      "Work and school",
      "Dates",
      "Where you met",
      "Where they are now",
      "Their relations",
      "Custom fields",
      "Notes",
      "Projects",
      "Sources",
    ]) {
      expect(region(name), name).toBeTruthy();
    }
    expect(within(region("Contact")!).getByText("ada@example.com")).toBeTruthy();
    expect(within(region("Contact")!).getByText("555-0101")).toBeTruthy();
    // A label is stored lowercase when it is a suggestion and drawn capitalised, as an older
    // capitalised save still is.
    const contact = within(region("Contact")!);
    expect(contact.getByText("Work")).toBeTruthy();
    expect(contact.getByText("Mobile")).toBeTruthy();
    expect(contact.getByText("Home")).toBeTruthy();
    expect(within(region("Work and school")!).getByText("Example Ltd")).toBeTruthy();
    expect(within(region("Work and school")!).getByText("Engineer")).toBeTruthy();
    expect(within(region("Where they are now")!).getByText(/Leeds/)).toBeTruthy();
    expect(within(region("Their relations")!).getByText("Bea Example")).toBeTruthy();
    expect(within(region("Custom fields")!).getByText("Biscuit")).toBeTruthy();
    expect(within(region("Where you met")!).getByText("A climbing wall in Leeds")).toBeTruthy();
    expect(within(region("Notes")!).getByText(/Likes tea/)).toBeTruthy();
  });

  it("hides every section a person has nothing in, and offers them under Add details", async () => {
    await show(bare());
    for (const name of [
      "Contact",
      "Work and school",
      "Dates",
      "Where you met",
      "Where they are now",
      "Their relations",
      "Custom fields",
      "Notes",
      "Sources",
    ]) {
      expect(region(name), name).toBeNull();
    }
    // Projects is where a person gets linked, so it always shows.
    expect(region("Projects")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add details" }));
    const offered = screen.getAllByRole("button").map((b) => b.textContent);
    for (const word of ["Relation to you", "Contact", "Work and school", "Dates", "Notes"]) {
      expect(offered).toContain(word);
    }
    expect(offered).toContain("Other names");
  });

  it("says what they are to you under the name, and says nothing of yours", async () => {
    const details = [detail("to_you", "friend"), detail("to_you", "Godmother", { position: 1 })];
    await show(bare({ details }));
    expect(screen.getByText("Friend · Godmother")).toBeTruthy();
    cleanup();
    await show(bare({ details, is_me: true }));
    expect(screen.queryByText("Friend · Godmother")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add details" }));
    expect(screen.queryByRole("button", { name: "Relation to you" })).toBeNull();
  });

  it("opens the editor at the section Add details names", async () => {
    const person = bare({ notes: "Something." });
    await show(person);
    fireEvent.click(screen.getByRole("button", { name: "Add details" }));
    fireEvent.click(screen.getByRole("button", { name: "Contact" }));
    expect(handlers.onEdit).toHaveBeenCalledWith(person, "contact");
  });

  it("opens the editor with Edit", async () => {
    const person = full();
    await show(person);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(handlers.onEdit).toHaveBeenCalledWith(person);
  });

  it("draws the timeline only when the tab hands one in, and then leaves 'Last met' to it", async () => {
    await show(full());
    expect(region("Timeline")).toBeNull();
    expect(screen.getByText(/^Last met 12-11/)).toBeTruthy();
    cleanup();
    await show(full(), {
      timeline: () => <section aria-label="Timeline">Meetings</section>,
    });
    expect(region("Timeline")).toBeTruthy();
    // Said once, in the section, not again in the header.
    expect(screen.queryByText(/^Last met 12-11/)).toBeNull();
  });

  it("offers Log a meeting beside Edit only when the tab can open the entry dialog", async () => {
    await show(full());
    expect(screen.queryByRole("button", { name: "Log a meeting" })).toBeNull();
    cleanup();
    const onLogMeeting = vi.fn();
    await show(full(), { onLogMeeting });
    fireEvent.click(screen.getByRole("button", { name: "Log a meeting" }));
    expect(onLogMeeting).toHaveBeenCalledOnce();
  });

  it("folds a section and remembers it on this device", async () => {
    await show(bare({ notes: "Something." }));
    const notes = region("Notes")!;
    const fold = () => within(region("Notes")!).getByRole("button", { name: /Notes/ });
    expect(fold().getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(within(notes).getByRole("button", { name: /Notes/ }));
    expect(fold().getAttribute("aria-expanded")).toBe("false");
    cleanup();
    await show(bare({ notes: "Something." }));
    expect(fold().getAttribute("aria-expanded")).toBe("false");
  });

  it("draws a person in Trash without any control that changes them", async () => {
    await show(bare({ trashed_at: "2026-11-20T10:00:00Z", projects: ["Atlas"] }));
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add details" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Star this person/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Unlink Atlas" })).toBeNull();
    expect(screen.getByText(/In Trash since/)).toBeTruthy();
  });

  it("says plainly when the person can't be read, and tries again", async () => {
    ipc.getPerson.mockRejectedValueOnce("boom");
    render(
      <ThemeProvider>
        <PersonRecord row={row} version={0} labels={LABELS} {...handlers} />
      </ThemeProvider>,
    );
    await act(async () => {});
    expect(screen.getByText("PM couldn't read this person just now.")).toBeTruthy();
    ipc.getPerson.mockResolvedValue(bare({ notes: "Back." }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => {});
    expect(screen.getByText("Back.")).toBeTruthy();
  });
});

describe("the person's own order", () => {
  const titles = () =>
    [...document.querySelectorAll('[data-help="people-record"] section[aria-label]')].map((el) =>
      el.getAttribute("aria-label"),
    );
  const before = (a: string, b: string) => titles().indexOf(a) < titles().indexOf(b);
  const textBefore = (a: string, b: string) => {
    const all = document.body.textContent ?? "";
    expect(all).toContain(a);
    expect(all).toContain(b);
    return all.indexOf(a) < all.indexOf(b);
  };

  it("draws the sections and Contact's groups in it", async () => {
    await show({
      ...full(),
      order: {
        // An id PM doesn't know is left out; the ones missing follow in the usual order.
        sections: ["notes", "shoes", "contact"],
        contact: ["phone", "email"],
        name: [],
        work: [],
      },
    });
    expect(before("Notes", "Contact")).toBe(true);
    expect(before("Contact", "Work and school")).toBe(true);
    expect(before("Work and school", "Projects")).toBe(true);
    expect(before("Projects", "Sources")).toBe(true);
    expect(textBefore("555-0101", "ada@example.com")).toBe(true);
    expect(textBefore("ada@example.com", "1 Example Road")).toBe(true);
  });

  it("draws work and school, and the other names, in it", async () => {
    await show({
      ...full(),
      details: [
        detail("work", "Example Ltd"),
        detail("school", "Example College"),
        detail("nickname", "Addie"),
        detail("former_name", "Ada Sample"),
      ],
      order: { sections: [], contact: [], work: ["school"], name: ["former_name"] },
    });
    expect(textBefore("Example College", "Example Ltd")).toBe(true);
    expect(textBefore("Formerly Ada Sample", "Also known as Addie")).toBe(true);
  });

  it("is the usual order with none", async () => {
    await show(full());
    expect(before("Contact", "Notes")).toBe(true);
    expect(textBefore("ada@example.com", "555-0101")).toBe(true);
  });
});

describe("dates", () => {
  it("shows a birthday with its year as DD-MM-YYYY and the age, as of today", async () => {
    await show(full());
    expect(within(region("Dates")!).getByText("15-04-1990 (36)")).toBeTruthy();
  });

  it("shows a birthday with no year as the day and month, with no age", async () => {
    await show(bare({ birthday: "--04-15" }));
    expect(within(region("Dates")!).getByText("15 April")).toBeTruthy();
  });

  it("counts the age down by one before the birthday has come this year", async () => {
    await show(bare({ birthday: "1990-12-25" }));
    expect(within(region("Dates")!).getByText("25-12-1990 (35)")).toBeTruthy();
  });

  it("asks a 29 February birthday with no answer which day to mark, and saves the click", async () => {
    ipc.updatePerson.mockResolvedValue({ id: 1, display_name: "Ada Example", updated_at: "x" });
    await show(bare({ birthday: "--02-29" }));
    const dates = region("Dates")!;
    expect(
      within(dates).getByText("Born on 29 February. Which day should PM mark in other years?"),
    ).toBeTruthy();
    fireEvent.click(within(dates).getByRole("button", { name: "1 March" }));
    await act(async () => {});
    expect(ipc.updatePerson).toHaveBeenCalledTimes(1);
    const [id, draft, base] = ipc.updatePerson.mock.calls[0];
    expect(id).toBe(1);
    expect(base).toBe("2026-11-20T10:00:00Z");
    expect(draft.birthday).toBe("--02-29");
    expect(draft.leap_day).toBe("mar1");
    // The whole record goes, not just the answer.
    expect(draft.display_name).toBe("Ada Example");
  });

  it("moves focus to the answer line once the question is answered", async () => {
    ipc.updatePerson.mockResolvedValue({ id: 1, display_name: "Ada Example", updated_at: "x" });
    const asked = bare({ birthday: "--02-29" });
    ipc.getPerson.mockResolvedValue(asked);
    const ui = (version: number) => (
      <ThemeProvider>
        <PersonRecord
          row={{ ...row, display_name: asked.display_name }}
          version={version}
          labels={LABELS}
          {...handlers}
        />
      </ThemeProvider>
    );
    const { rerender } = render(ui(0));
    await act(async () => {});
    const button = screen.getByRole("button", { name: "1 March" });
    button.focus();
    fireEvent.click(button);
    await act(async () => {});
    ipc.getPerson.mockResolvedValue({ ...asked, leap_day: "mar1" });
    rerender(ui(1));
    await act(async () => {});
    const line = screen.getByText("In years without 29 February, marked on 1 March.");
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(line.closest("li"));
  });

  it("does not pull focus to someone else's answer when the record moved on after a click", async () => {
    ipc.updatePerson.mockResolvedValue({ id: 1, display_name: "Ada Example", updated_at: "x" });
    const asked = bare({ birthday: "--02-29" });
    const other = {
      ...bare({ birthday: "--02-29", leap_day: "feb28" }),
      id: 2,
      display_name: "Ben",
    };
    ipc.getPerson.mockResolvedValue(asked);
    const ui = (who: typeof asked, id: number) => (
      <ThemeProvider>
        <PersonRecord
          row={{ ...row, id, display_name: who.display_name }}
          version={0}
          labels={LABELS}
          {...handlers}
        />
      </ThemeProvider>
    );
    const { rerender } = render(ui(asked, 1));
    await act(async () => {});
    const button = screen.getByRole("button", { name: "1 March" });
    button.focus();
    fireEvent.click(button);
    // The click is answered, but before the re-read lands the list moves to someone else.
    ipc.getPerson.mockResolvedValue(other);
    rerender(ui(other, 2));
    await act(async () => {});
    const line = screen.getByText("In years without 29 February, marked on 28 February.");
    expect(document.activeElement).not.toBe(line.closest("li"));
  });

  it("says the answer instead once there is one, and does not ask again", async () => {
    await show(bare({ birthday: "--02-29", leap_day: "feb28" }));
    const dates = region("Dates")!;
    expect(within(dates).queryByText(/Which day should PM mark/)).toBeNull();
    expect(
      within(dates).getByText("In years without 29 February, marked on 28 February."),
    ).toBeTruthy();
  });

  it("does not ask about any other birthday, or about someone in Trash", async () => {
    await show(bare({ birthday: "--04-15" }));
    expect(screen.queryByText(/Which day should PM mark/)).toBeNull();
    cleanup();
    await show(bare({ birthday: "--02-29", trashed_at: "2026-11-25T10:00:00Z" }));
    expect(screen.queryByText(/Which day should PM mark/)).toBeNull();
  });

  it("says so when the record changed since it was read, and keeps asking", async () => {
    ipc.updatePerson.mockRejectedValue(
      "This person was changed somewhere else since you opened them. Close and reopen them to see the latest.",
    );
    await show(bare({ birthday: "--02-29" }));
    fireEvent.click(screen.getByRole("button", { name: "28 February" }));
    await act(async () => {});
    expect(screen.getByText(/They were changed somewhere else/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 March" })).toBeTruthy();
  });

  it("shows another date and when you met, in the house format", async () => {
    await show(full());
    expect(within(region("Dates")!).getByText("Anniversary")).toBeTruthy();
    expect(within(region("Dates")!).getByText("05-06-2020")).toBeTruthy();
    expect(within(region("Where you met")!).getByText("05-2019")).toBeTruthy();
  });

  it("says when you last met and how long ago, or that you haven't", async () => {
    await show(full());
    expect(screen.getByText(/^Last met 12-11/)).toBeTruthy();
    expect(screen.getByText(/\(2 weeks ago\)/)).toBeTruthy();
    cleanup();
    await show(bare());
    expect(screen.getByText("Not met yet")).toBeTruthy();
  });
});

describe("your own record", () => {
  it("leaves out where you met and when, and speaks to you", async () => {
    await show({ ...full(), is_me: true });
    expect(region("Where you met")).toBeNull();
    expect(screen.queryByText("A climbing wall in Leeds")).toBeNull();
    expect(screen.queryByText(/^Last met |^Not met yet/)).toBeNull();
    expect(region("Where they are now")).toBeNull();
    expect(region("Their relations")).toBeNull();
    expect(within(region("Where you are now")!).getByText("Leeds")).toBeTruthy();
    expect(within(region("Your relations")!).getByText("Bea Example")).toBeTruthy();
  });

  it("offers Add details in your own words, and never Where you met", async () => {
    await show(bare({ is_me: true }));
    fireEvent.click(screen.getByRole("button", { name: "Add details" }));
    expect(screen.getByRole("button", { name: "Where you are now" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Your relations" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Where you met" })).toBeNull();
  });
});

describe("where you met, and where they are now", () => {
  /** The small column's word beside a value. */
  const beside = (section: string, value: string) =>
    within(region(section)!).getByText(value).closest("li")!.firstElementChild!.textContent;

  it("names the place and the time of a meeting, and since when somewhere", async () => {
    const person = full();
    person.details.push(detail("location", "York", { position: 1 }));
    await show(person);
    expect(beside("Where you met", "A climbing wall in Leeds")).toBe("Place");
    expect(beside("Where you met", "05-2019")).toBe("When");
    expect(beside("Where they are now", "Leeds")).toBe("Since 03-2026");
    // With no date: not "Now", since an earlier place can be listed too.
    expect(beside("Where they are now", "York")).toBe("Place");
  });
});

describe("socials", () => {
  const social = () =>
    bare({
      details: [
        detail("web", "https://example.com/ada", { label: "Website" }),
        detail("web", "@ada.example", { label: "Instagram", position: 1 }),
        detail("web", "https://www.linkedin.com/in/ada-example/", { position: 2 }),
        detail("web", "https://wa.me/442079460000", { label: "WhatsApp", position: 3 }),
        detail("web", "https://evil.example/ada", { label: "Facebook", position: 4 }),
      ],
    });

  it("lists them apart, by label or host, as usernames that open the profile", async () => {
    await show(social());
    const list = within(region("Social")!);
    expect(within(region("Contact")!).queryByText("ada.example")).toBeNull();
    fireEvent.click(list.getByRole("button", { name: "ada.example" }));
    expect(opened).toHaveBeenLastCalledWith("https://www.instagram.com/ada.example/");
    // Named by its host, with no label of its own.
    expect(list.getByText("LinkedIn")).toBeTruthy();
    fireEvent.click(list.getByRole("button", { name: "ada-example" }));
    expect(opened).toHaveBeenLastCalledWith("https://www.linkedin.com/in/ada-example/");
    const number = await list.findByRole("button", { name: "+44 20 7946 0000" });
    fireEvent.click(number);
    expect(opened).toHaveBeenLastCalledWith("https://wa.me/442079460000");
    fireEvent.click(list.getByRole("button", { name: "Copy +44 20 7946 0000" }));
    expect(copied).toHaveBeenLastCalledWith("+44 20 7946 0000", "Phone number copied");
  });

  it("opens a site PM knows, written without https", async () => {
    await show(bare({ details: [detail("web", "github.com/ada-example", { label: "GitHub" })] }));
    fireEvent.click(
      within(region("Social")!).getByRole("button", { name: "github.com/ada-example" }),
    );
    expect(opened).toHaveBeenLastCalledWith("https://github.com/ada-example");
  });

  it("never links another site under a network's name", async () => {
    await show(social());
    const list = within(region("Social")!);
    expect(list.getByText("https://evil.example/ada")).toBeTruthy();
    expect(list.queryByRole("button", { name: "https://evil.example/ada" })).toBeNull();
  });

  it("shows no Social heading for a person with none", async () => {
    await show(bare({ details: [detail("web", "https://example.com/ada")] }));
    expect(region("Social")).toBeFalsy();
  });
});

describe("links and Copy", () => {
  it("opens an https address and a mailto one through the one link choke point", async () => {
    await show(full());
    fireEvent.click(screen.getByRole("button", { name: "https://example.com/ada" }));
    expect(opened).toHaveBeenLastCalledWith("https://example.com/ada");
    fireEvent.click(screen.getByRole("button", { name: "ada@example.com" }));
    expect(opened).toHaveBeenLastCalledWith("mailto:ada@example.com");
  });

  it("shows a javascript: value as inert text, never a link", async () => {
    await show(full());
    const contact = within(region("Contact")!);
    expect(contact.getByText("javascript:alert(1)")).toBeTruthy();
    expect(contact.queryByRole("button", { name: "javascript:alert(1)" })).toBeNull();
    expect(contact.queryByRole("link")).toBeNull();
    // Nothing in the record is ever a tel: or javascript: target.
    expect(document.querySelector('[href^="tel:"], [href^="javascript:"]')).toBeNull();
    expect(opened).not.toHaveBeenCalled();
  });

  it("does not link a phone number, and Copy hands it to the host with what it was", async () => {
    await show(full());
    expect(screen.queryByRole("button", { name: "555-0101" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy 555-0101" }));
    expect(copied).toHaveBeenCalledWith("555-0101", "Phone number copied");
    fireEvent.click(screen.getByRole("button", { name: "Copy ada_example" }));
    expect(copied).toHaveBeenLastCalledWith("ada_example", "Username copied");
    fireEvent.click(screen.getByRole("button", { name: "Copy ada@example.com" }));
    expect(copied).toHaveBeenLastCalledWith("ada@example.com", "Email address copied");
  });

  it("keeps a WeChat ID as text to copy, and doesn't call it a link", async () => {
    await show(bare({ details: [detail("web", "ada_wx", { label: "WeChat" })] }));
    const social = within(region("Social")!);
    expect(social.queryByRole("button", { name: "ada_wx" })).toBeNull();
    fireEvent.click(social.getByRole("button", { name: "Copy ada_wx" }));
    expect(copied).toHaveBeenLastCalledWith("ada_wx", "Copied");
  });

  it("renders markup in a value as text", async () => {
    await show(
      bare({
        notes: "<img src=x onerror=alert(1)>",
        details: [detail("custom", "<b>x</b>", { label: "Odd" })],
      }),
    );
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("b")).toBeNull();
    expect(screen.getByText("<b>x</b>")).toBeTruthy();
  });
});

describe("names, star and labels", () => {
  it("shows the other names under the name", async () => {
    await show(full());
    expect(screen.getByText("Also known as Ads")).toBeTruthy();
    expect(screen.getByText("Formerly Ada Sample")).toBeTruthy();
  });

  it("stars and unstars", async () => {
    await show(bare());
    fireEvent.click(screen.getByRole("button", { name: "Star this person" }));
    expect(handlers.onStar).toHaveBeenCalledWith(true);
  });

  it("shows the labels as chips and takes one off", async () => {
    await show(full());
    const chips = screen.getByRole("list", { name: "Labels" });
    expect(within(chips).getByText("Friends")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove the label Friends" }));
    expect(handlers.onToggleLabel).toHaveBeenCalledWith(1, false);
  });

  it("keeps focus in the record when a label chip goes: on the next chip, or on the picker", async () => {
    const two = bare({
      projects: [],
      labels: [
        { id: 1, name: "Friends" },
        { id: 2, name: "Climbing" },
      ],
    });
    ipc.getPerson.mockResolvedValue(two);
    const ui = (version: number) => (
      <ThemeProvider>
        <PersonRecord
          row={{ ...row, display_name: two.display_name }}
          version={version}
          labels={LABELS}
          {...handlers}
        />
      </ThemeProvider>
    );
    const { rerender } = render(ui(0));
    await act(async () => {});
    const first = screen.getByRole("button", { name: "Remove the label Friends" });
    first.focus();
    fireEvent.click(first);
    ipc.getPerson.mockResolvedValue({ ...two, labels: [{ id: 2, name: "Climbing" }] });
    rerender(ui(1));
    await act(async () => {});
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Remove the label Climbing" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove the label Climbing" }));
    ipc.getPerson.mockResolvedValue({ ...two, labels: [] });
    rerender(ui(2));
    await act(async () => {});
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add label" }));
  });

  it("adds a label from the picker, which can also make a new one", async () => {
    await show(full());
    fireEvent.click(screen.getByRole("button", { name: "Add label" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Climbing" }));
    expect(handlers.onToggleLabel).toHaveBeenCalledWith(2, true);
    fireEvent.click(screen.getByRole("button", { name: /New label/ }));
    expect(handlers.onNewLabel).toHaveBeenCalled();
  });
});

describe("sources", () => {
  it("words a file import with its date and invents nothing for another provider", async () => {
    const person = full();
    person.sources.push({
      id: 2,
      provider: "google",
      account: "someone@example.com",
      state: "linked",
      synced_at: null,
      created_at: "2026-11-13T09:00:00Z",
      dirty: false,
      open_conflicts: 0,
    });
    await show(person);
    const sources = within(region("Sources")!);
    // The day is the one the machine's zone sees (09:00 UTC is the day before west of UTC-9), as
    // the record shows it: DD-MM of the stored instant, read locally.
    const day = (iso: string) => {
      const at = new Date(iso);
      return `${String(at.getDate()).padStart(2, "0")}-${String(at.getMonth() + 1).padStart(2, "0")}`;
    };
    expect(
      sources.getByText(new RegExp(`^Imported from a file on ${day("2026-11-12T09:00:00Z")}`)),
    ).toBeTruthy();
    expect(
      sources.getByText(
        new RegExp(`^Linked from another address book on ${day("2026-11-13T09:00:00Z")}`),
      ),
    ).toBeTruthy();
    expect(sources.queryByText(/Google/)).toBeNull();
    expect(sources.queryByText(/someone@example.com/)).toBeNull();
  });
});

describe("projects", () => {
  it("shows each linked project as a chip that opens it", async () => {
    await show(full());
    fireEvent.click(screen.getByRole("button", { name: "Open project Atlas" }));
    expect(handlers.onOpenProject).toHaveBeenCalledWith("Atlas");
  });

  it("links a project by the name typed, which may be new", async () => {
    await show(full());
    fireEvent.change(screen.getByRole("combobox", { name: "Link a project" }), {
      target: { value: "  Garden " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    await act(async () => {});
    expect(ipc.linkPersonProject).toHaveBeenCalledWith(1, "Garden");
    expect(handlers.run).toHaveBeenCalled();
  });

  it("keeps the typed name when the link is refused", async () => {
    await show(full());
    handlers.run.mockImplementationOnce(async (write: () => Promise<unknown>) => {
      await write().catch(() => {});
      return false;
    });
    ipc.linkPersonProject.mockRejectedValueOnce("That name is too long.");
    const box = screen.getByRole("combobox", { name: "Link a project" }) as HTMLInputElement;
    fireEvent.change(box, { target: { value: "Garden" } });
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    await act(async () => {});
    expect(box.value).toBe("Garden");
  });

  it("does not link one it already has, however it is cased", async () => {
    await show(full());
    fireEvent.change(screen.getByRole("combobox", { name: "Link a project" }), {
      target: { value: "atlas" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    await act(async () => {});
    expect(ipc.linkPersonProject).not.toHaveBeenCalled();
  });

  it("unlinks a project", async () => {
    await show(full());
    fireEvent.click(screen.getByRole("button", { name: "Unlink Atlas" }));
    await act(async () => {});
    expect(ipc.unlinkPersonProject).toHaveBeenCalledWith(1, "Atlas");
  });

  it("keeps focus in the record when a project is unlinked: on the next chip, or on the box", async () => {
    const two = bare({ projects: ["Atlas", "Garden"] });
    ipc.getPerson.mockResolvedValue(two);
    const ui = (version: number) => (
      <ThemeProvider>
        <PersonRecord
          row={{ ...row, display_name: two.display_name }}
          version={version}
          labels={LABELS}
          {...handlers}
        />
      </ThemeProvider>
    );
    const { rerender } = render(ui(0));
    await act(async () => {});
    const first = screen.getByRole("button", { name: "Unlink Atlas" });
    first.focus();
    fireEvent.click(first);
    await act(async () => {});
    ipc.getPerson.mockResolvedValue({ ...two, projects: ["Garden"] });
    rerender(ui(1));
    await act(async () => {});
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Unlink Garden" }));
    fireEvent.click(screen.getByRole("button", { name: "Unlink Garden" }));
    await act(async () => {});
    ipc.getPerson.mockResolvedValue({ ...two, projects: [] });
    rerender(ui(2));
    await act(async () => {});
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Link a project" }));
  });

  it("makes the chips plain text when nothing can open a project", async () => {
    await show(full(), { onOpenProject: undefined });
    expect(screen.queryByRole("button", { name: "Open project Atlas" })).toBeNull();
    expect(within(region("Projects")!).getByText("Atlas")).toBeTruthy();
  });
});

describe("This is me (#1307)", () => {
  it("marks your own record You, offers the way back under ⋯ and no meeting with yourself", async () => {
    const onSetMe = vi.fn();
    render(<ContextMenuHost />);
    await show({ ...full(), is_me: true }, { onSetMe, onLogMeeting: vi.fn() });
    expect(screen.getByText("You")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Log a meeting" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: `More for ${full().display_name}` }));
    fireEvent.click(screen.getByRole("menuitem", { name: "This isn't me" }));
    expect(onSetMe).toHaveBeenCalledWith(false);
  });
});

describe("relations that are people", () => {
  const linked = (in_trash: boolean) =>
    bare({
      details: [
        detail("relation", "Bea Example", { label: "Sister", linked: { id: 3, in_trash } }),
        detail("relation", "Cy Sample", { label: "Uncle", position: 1 }),
      ],
    });

  it("opens who is linked, and leaves a typed name as words", async () => {
    const onOpenPerson = vi.fn();
    await show(linked(false), { onOpenPerson });
    const at = within(region("Their relations")!);
    fireEvent.click(at.getByRole("button", { name: "Bea Example" }));
    expect(onOpenPerson).toHaveBeenCalledWith(3);
    expect(at.getByText("Cy Sample")).toBeTruthy();
    expect(at.queryByRole("button", { name: "Cy Sample" })).toBeNull();
  });

  it("shows who is in Trash as a name", async () => {
    await show(linked(true), { onOpenPerson: vi.fn() });
    const at = within(region("Their relations")!);
    expect(at.getByText("Bea Example")).toBeTruthy();
    expect(at.queryByRole("button", { name: "Bea Example" })).toBeNull();
  });

  it("says whose relation they are, and still offers to add their own", async () => {
    const onOpenPerson = vi.fn();
    const related_to = [
      { id: 4, name: "Ben Example", label: "sister", is_me: false },
      { id: 5, name: "Cy Sample", label: "", is_me: false },
      { id: 6, name: "Myself", label: "Friend", is_me: true },
    ];
    await show(bare({ related_to }), { onOpenPerson });
    const rows = within(region("Their relations")!).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      "Sister ofBen Example",
      "Related toCy Sample",
      "Friend ofYou",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Ben Example" }));
    expect(onOpenPerson).toHaveBeenCalledWith(4);
    fireEvent.click(screen.getByRole("button", { name: "Add details" }));
    expect(screen.getAllByRole("button", { name: "Their relations" }).length).toBeGreaterThan(1);
  });
});
