// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Writing a mail over a stubbed backend: that nothing goes without the last look, and that nothing that
// was written gets lost. Made-up people only.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startsFrom } from "../../lib/mailDraft";
import type {
  MailAccount,
  MailDraft,
  MailDraftEdit,
  MailLookOver,
  MailWritten,
} from "../../lib/types";

const ipc = vi.hoisted(() => ({
  saveMailDraft: vi.fn(),
  discardMailDraft: vi.fn(async () => {}),
  lookAtMailDraft: vi.fn(),
  sendMailDraft: vi.fn(),
  decideMailDraft: vi.fn(async () => {}),
  attachToMailDraft: vi.fn(),
  bringMailFiles: vi.fn(),
  dropMailDraftFile: vi.fn(),
  mailDrafts: vi.fn(async (): Promise<unknown[]> => []),
  mailPeople: vi.fn(async (): Promise<unknown[]> => []),
  peopleGuestMatches: vi.fn(async (): Promise<unknown[]> => []),
  letMailSend: vi.fn(async () => {}),
  findSendingServer: vi.fn(async (): Promise<string | null> => "smtp.pier4.example:465"),
  letServerSend: vi.fn(async () => {}),
  linkGoogleMail: vi.fn(async () => ""),
  linkOutlookMail: vi.fn(async () => ""),
  helpWriteMail: vi.fn(),
  stopMailWriting: vi.fn(async () => {}),
  letAssistantReadMail: vi.fn(async () => {}),
}));
vi.mock("../../lib/ipc", () => ipc);

import { Composer } from "./Composer";

const account = (over: Partial<MailAccount> = {}): MailAccount => ({
  source_id: "gmail:mia@example.org",
  provider: "gmail",
  owner: "mia@example.org",
  address: "mia@example.org",
  folders: [],
  last_synced_at: null,
  needs_reconnect: false,
  can_file: true,
  can_mark: true,
  can_send: true,
  can_rule: false,
  assistant: null,
  live: { reading: false, more: false, offline: false, error: null },
  ...over,
});
const TOM = { name: "Tom Reed", address: "tom@pier4.example" };
const draft = (over: Partial<MailDraft> = {}): MailDraft => ({
  id: 5,
  source_id: "gmail:mia@example.org",
  kind: "new",
  about: null,
  from_name: "Mia",
  to: [],
  cc: [],
  bcc: [],
  subject: "",
  text: "",
  quote: null,
  state: "draft",
  said: null,
  came_from: null,
  files: [],
  files_left: 0,
  changed_at: "2026-12-30T10:00:00Z",
  ...over,
});
const look = (over: Partial<MailLookOver> = {}): MailLookOver => ({
  from: { name: "Mia", address: "mia@example.org" },
  to: [TOM],
  cc: [],
  bcc: [],
  added: [],
  subject: "The room",
  words: "Yes, from two.",
  files: [],
  seal: "s1",
  ...over,
});

const onClose = vi.fn();
const onChanged = vi.fn();
const show = (d: MailDraft, accounts = [account()]) =>
  render(<Composer draft={d} accounts={accounts} onClose={onClose} onChanged={onChanged} />);
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};
const write = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const saved = () => ipc.saveMailDraft.mock.calls.slice(-1)[0]?.[1] as MailDraftEdit;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  ipc.saveMailDraft.mockImplementation(async (id: number, e: MailDraftEdit) => draft({ id, ...e }));
  ipc.lookAtMailDraft.mockResolvedValue(look());
  ipc.sendMailDraft.mockResolvedValue("sent");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("sending", () => {
  const ready = draft({ to: [TOM], subject: "The room", text: "Yes, from two." });

  it("shows everybody and every word first, and sends exactly that", async () => {
    ipc.lookAtMailDraft.mockResolvedValue(
      look({
        cc: [{ name: "", address: "lee@pier4.example" }],
        bcc: [{ name: "", address: "ann@example.org" }],
        added: ["ann@example.org"],
      }),
    );
    show(ready);
    await press("Check and send");
    expect(ipc.sendMailDraft).not.toHaveBeenCalled();
    const last = within(screen.getByRole("region", { name: "Before it goes" }));
    expect(last.getByRole("heading", { name: "Send this to 3 people?" })).toBeTruthy();
    expect(last.getByText("Mia <mia@example.org>")).toBeTruthy();
    expect(last.getByText("Tom Reed <tom@pier4.example>")).toBeTruthy();
    expect(last.getByText("lee@pier4.example")).toBeTruthy();
    expect(last.getByText(/ann@example.org/).textContent).toContain("wasn’t on the mail");
    expect(last.getByText("Yes, from two.")).toBeTruthy();
    // An Enter that is still held down must not send it.
    expect(document.activeElement?.tagName).toBe("H2");
    await press("Send");
    expect(ipc.sendMailDraft).toHaveBeenCalledWith(5, "s1");
    expect(onClose).toHaveBeenCalledWith("Sent.");
  });

  it("goes no further than the last look with the keyboard", async () => {
    show(ready);
    fireEvent.keyDown(screen.getByLabelText("Your text"), { key: "Enter", ctrlKey: true });
    await act(async () => {});
    expect(ipc.lookAtMailDraft).toHaveBeenCalledTimes(1);
    expect(ipc.sendMailDraft).not.toHaveBeenCalled();
    await press("Back");
    expect((screen.getByLabelText("Your text") as HTMLTextAreaElement).value).toBe(
      "Yes, from two.",
    );
  });

  it("looks at what is on the screen, not at what was kept a moment ago", async () => {
    show(ready);
    write("Your text", "No.");
    await press("Check and send");
    expect(saved().text).toBe("No.");
    expect(ipc.saveMailDraft.mock.invocationCallOrder[0]).toBeLessThan(
      ipc.lookAtMailDraft.mock.invocationCallOrder[0],
    );
  });

  it("stays on the page with the reason when it can't go", async () => {
    ipc.sendMailDraft.mockResolvedValue("not_sent");
    ipc.mailDrafts.mockResolvedValue([{ ...ready, said: "You're offline." }]);
    show(ready);
    await press("Check and send");
    await press("Send");
    expect(screen.getByText("You're offline.")).toBeTruthy();
    expect(screen.getByLabelText("Your text")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    // A look that is out of date is refused by the backend: back to writing, nothing sent.
    ipc.sendMailDraft.mockRejectedValue("This mail changed since you looked at it.");
    await press("Check and send");
    await press("Send");
    expect(screen.getByText("This mail changed since you looked at it.")).toBeTruthy();
  });

  it("asks the person when nobody knows whether it went", async () => {
    ipc.sendMailDraft.mockResolvedValue("unsure");
    show(ready);
    await press("Check and send");
    await press("Send");
    expect(screen.getByText(/may have been sent/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check and send" })).toBeNull();
    await press(/It wasn’t/);
    expect(ipc.decideMailDraft).toHaveBeenCalledWith(5, false);
    expect(screen.getByRole("button", { name: "Check and send" })).toBeTruthy();
  });

  it("is turned on for each account first", async () => {
    const outlook = account({
      source_id: "outlookmail:ann@example.org",
      provider: "outlook",
      owner: "ann@example.org",
      address: "ann@example.org",
      can_send: false,
      can_rule: false,
    });
    show(ready, [account({ can_send: false }), outlook]);
    expect(screen.queryByRole("button", { name: "Check and send" })).toBeNull();
    fireEvent.keyDown(screen.getByLabelText("Your text"), { key: "Enter", ctrlKey: true });
    expect(ipc.lookAtMailDraft).not.toHaveBeenCalled();
    await press("Turn on sending");
    expect(ipc.linkGoogleMail).toHaveBeenCalledWith({
      reconnect: "mia@example.org",
      sending: true,
    });
    write("Send from", outlook.source_id);
    await press("Turn on sending");
    expect(ipc.linkOutlookMail).toHaveBeenCalledWith({
      reconnect: "ann@example.org",
      sending: true,
    });
  });

  it("shows the server for sending before it gets the password", async () => {
    const tom = account({
      source_id: "servermail:tom@pier4.example",
      provider: "server",
      owner: "tom@pier4.example",
      address: "tom@pier4.example",
      can_send: false,
      can_rule: false,
    });
    const mia = account({ can_send: false });
    show(ready, [mia, tom]);
    write("Send from", tom.source_id);
    await press("Turn on sending");
    expect(ipc.findSendingServer).toHaveBeenCalledExactlyOnceWith(tom.source_id);
    expect(ipc.letServerSend).not.toHaveBeenCalled();
    const field = screen.getByLabelText<HTMLInputElement>("Server for sending (SMTP)");
    expect(field.value).toBe("smtp.pier4.example:465");
    expect(document.activeElement).toBe(field);
    ipc.letServerSend.mockRejectedValueOnce("smtp.pier4.example didn't answer on port 465.");
    await press("Turn on sending");
    expect(ipc.letServerSend).toHaveBeenCalledWith(tom.source_id, "smtp.pier4.example:465");
    expect(screen.getByText(/didn't answer on port 465/)).toBeTruthy();
    write("Server for sending (SMTP)", " post.pier4.example ");
    await press("Turn on sending");
    expect(ipc.letServerSend).toHaveBeenLastCalledWith(tom.source_id, "post.pier4.example");
    expect(ipc.letMailSend).not.toHaveBeenCalled();
  });

  it("asks for the server's name where PM found none for sending", async () => {
    const tom = account({
      source_id: "servermail:tom@pier4.example",
      provider: "server",
      can_send: false,
    });
    ipc.findSendingServer.mockResolvedValue(null);
    show(ready, [tom]);
    write("Send from", tom.source_id);
    await press("Turn on sending");
    expect(screen.getByText(/PM found no server for sending/)).toBeTruthy();
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Turn on sending" });
    expect(button.disabled).toBe(true);
    await press("Cancel");
    expect(screen.queryByLabelText("Server for sending (SMTP)")).toBeNull();
  });

  it("starts a new mail from the inbox that is open, else from one that may send", () => {
    const tom = account({ source_id: "servermail:tom@pier4.example", provider: "server" });
    const mia = account({ can_send: false });
    expect(startsFrom([mia, tom], mia.source_id)).toBe(mia);
    expect(startsFrom([mia, tom], null)).toBe(tom);
    expect(startsFrom([mia], null)).toBe(mia);
  });
});

describe("a draft", () => {
  it("is kept while it is typed, once for a run of keys", async () => {
    show(draft());
    write("Subject", "The");
    write("Subject", "The boat");
    expect(ipc.saveMailDraft).not.toHaveBeenCalled();
    await later(900);
    expect(ipc.saveMailDraft).toHaveBeenCalledTimes(1);
    expect(saved().subject).toBe("The boat");
  });

  it("is kept when it is closed in the middle of a word, and gone when nothing was written", async () => {
    const one = show(draft());
    write("Your text", "Is it ba");
    one.unmount();
    await later(10);
    expect(saved().text).toBe("Is it ba");
    expect(ipc.discardMailDraft).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
    ipc.saveMailDraft.mockClear();
    // An answer nobody wrote into has a subject and people already.
    const two = show(draft({ id: 6, kind: "reply", to: [TOM], subject: "Re: The room" }));
    two.unmount();
    await later(10);
    expect(ipc.saveMailDraft).not.toHaveBeenCalled();
    expect(ipc.discardMailDraft).toHaveBeenCalledWith(6);
  });

  it("says where an answer goes when that isn't where the mail came from", () => {
    const quote = { head: "On 28 December, Tom wrote:", text: "Is it free?", forwarded: false };
    show(draft({ kind: "reply", came_from: "tom@pier4.example", quote }));
    expect(screen.getByText(/The mail came from tom@pier4.example/)).toBeTruthy();
  });

  it("goes without the quoted mail when that is left out", async () => {
    const quote = { head: "On 28 December, Tom wrote:", text: "Is it free?", forwarded: false };
    show(draft({ kind: "reply", to: [TOM], quote, text: "Yes." }));
    await press("Leave it out");
    await later(900);
    expect(saved().quoted).toBe(false);
    expect(screen.queryByText(/Is it free/)).toBeNull();
  });
});

describe("files", () => {
  const PLAN = { id: 1, name: "plan.pdf", size: 2048, own: true };
  const MAP = { id: 2, name: "map.png", size: 1024, own: false };
  const handed = draft({ kind: "forward", about: 9, to: [TOM], files_left: 2 });

  it("are picked, left out again, and named before the mail goes", async () => {
    ipc.attachToMailDraft.mockResolvedValue(draft({ files: [PLAN, { ...PLAN, id: 3 }] }));
    ipc.dropMailDraftFile.mockResolvedValue(draft({ files: [PLAN] }));
    ipc.lookAtMailDraft.mockResolvedValue(look({ files: [PLAN] }));
    show(draft({ to: [TOM] }));
    await press("Attach files");
    expect(ipc.attachToMailDraft).toHaveBeenCalledWith(5);
    const list = within(screen.getByRole("list", { name: "Files" }));
    fireEvent.click(list.getAllByRole("button", { name: "Leave out plan.pdf" })[1]);
    await act(async () => {});
    expect(ipc.dropMailDraftFile).toHaveBeenCalledWith(5, 3);
    expect(list.getAllByRole("listitem")).toHaveLength(1);
    await press("Check and send");
    const last = within(screen.getByRole("region", { name: "Before it goes" }));
    expect(last.getByText("plan.pdf")).toBeTruthy();
  });

  it("stay as they are when picking is broken off, and say why one doesn't fit", async () => {
    ipc.attachToMailDraft.mockResolvedValueOnce(null).mockRejectedValueOnce("Too large.");
    show(draft({ files: [PLAN] }));
    await press("Attach files");
    expect(screen.getByText("plan.pdf")).toBeTruthy();
    await press("Attach files");
    expect(screen.getByText("Too large.")).toBeTruthy();
  });

  it("keep a mail with no word in it", async () => {
    ipc.attachToMailDraft.mockResolvedValue(draft({ files: [PLAN] }));
    const one = show(draft());
    await press("Attach files");
    one.unmount();
    await later(10);
    expect(ipc.discardMailDraft).not.toHaveBeenCalled();
    // Those of a mail that is handed on came by themselves: nobody wrote anything yet.
    const two = show(draft({ id: 6, kind: "forward", files: [MAP] }));
    two.unmount();
    await later(10);
    expect(ipc.discardMailDraft).toHaveBeenCalledWith(6);
  });

  it("of a mail that is handed on come by themselves, and the last look waits for them", async () => {
    let come: (d: MailDraft) => void = () => {};
    ipc.bringMailFiles.mockReturnValue(new Promise<MailDraft>((r) => (come = r)));
    show(handed);
    expect(ipc.bringMailFiles).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Getting its 2 files/)).toBeTruthy();
    await press("Check and send");
    expect(ipc.lookAtMailDraft).not.toHaveBeenCalled();
    ipc.lookAtMailDraft.mockResolvedValue(look({ files: [MAP] }));
    await act(async () => come({ ...handed, files: [MAP], files_left: 0 }));
    expect(ipc.lookAtMailDraft).toHaveBeenCalledTimes(1);
    expect(screen.getByText("map.png")).toBeTruthy();
    expect(screen.queryByText(/go along/)).toBeNull();
  });

  it("that don't come are said, tried again, and marked in the last look", async () => {
    let fail: (why: string) => void = () => {};
    ipc.bringMailFiles.mockReturnValueOnce(new Promise((_, no) => (fail = no)));
    ipc.bringMailFiles.mockRejectedValueOnce("You're offline.");
    show(handed);
    // Pressed while they were on their way: it stops at what happened.
    await press("Check and send");
    await act(async () => fail("You're offline."));
    expect(ipc.lookAtMailDraft).not.toHaveBeenCalled();
    expect(screen.getByText(/couldn’t get its 2 files/).textContent).toContain("You're offline.");
    await press("Try again");
    expect(ipc.bringMailFiles).toHaveBeenCalledTimes(2);
    await press("Check and send");
    expect(screen.getByText(/2 files don’t go along/)).toBeTruthy();
  });
});

describe("the people", () => {
  const to = () => screen.getByRole("combobox", { name: "To" }) as HTMLInputElement;

  it("are found by a few letters, and nobody is added who wasn't picked", async () => {
    ipc.peopleGuestMatches.mockResolvedValue([{ name: "Tom Reed", email: "tom@pier4.example" }]);
    ipc.mailPeople.mockResolvedValue([
      { name: "Tom", address: "Tom@Pier4.example" },
      { name: "Tomas", address: "tomas@pier5.example" },
    ]);
    show(draft());
    fireEvent.change(to(), { target: { value: "tom" } });
    await later(200);
    const found = within(screen.getByRole("listbox", { name: "People for To" }));
    expect(found.getAllByRole("option")).toHaveLength(2);
    // Enter with nobody marked adds nobody: "tom" is no address.
    fireEvent.keyDown(to(), { key: "Enter" });
    await press("Check and send");
    expect(screen.getByText(/“tom” isn’t an address/)).toBeTruthy();
    expect(ipc.lookAtMailDraft).not.toHaveBeenCalled();
    fireEvent.change(to(), { target: { value: "tom r" } });
    await later(200);
    fireEvent.keyDown(to(), { key: "ArrowDown" });
    fireEvent.keyDown(to(), { key: "Enter" });
    await later(900);
    expect(saved().to).toEqual([TOM]);
  });

  it("can be typed or pasted, each once over all the lines", async () => {
    show(draft({ cc: [TOM] }));
    fireEvent.paste(to(), {
      clipboardData: {
        getData: () => "Lee <lee@pier4.example>, TOM@pier4.example; sue@pier4.example",
      },
    });
    await later(900);
    expect(saved().to.map((p) => p.address)).toEqual(["lee@pier4.example", "sue@pier4.example"]);
    fireEvent.change(to(), { target: { value: "x@pier4.example" } });
    fireEvent.keyDown(to(), { key: "Enter", ctrlKey: true });
    await act(async () => {});
    expect(saved().to).toHaveLength(3);
    expect(ipc.lookAtMailDraft).toHaveBeenCalled();
  });
});

describe("help from the assistant", () => {
  const written = (over: Partial<MailWritten> = {}): MailWritten => ({
    text: "Hi Tom,\n\nThursday at 15:00 works.\n\nMia",
    subject: "Thursday",
    told: [
      { what: "mails", count: 2, used: true },
      {
        what: "day",
        day: "2026-12-31",
        events: [{ id: "e1", title: "Dentist", when: "15:30–16:00" }],
        given: false,
        used: false,
      },
      {
        what: "person",
        uid: "u1",
        name: "Tom Reed",
        details: ["the mail goes to them", "the user's landlord"],
        used: false,
      },
    ],
    unsaid: [],
    missing: null,
    ...over,
  });
  const reads = account({ assistant: true });
  const reply = draft({ kind: "reply", about: 1, to: [TOM], subject: "Re: The room" });
  const help = (d = reply, over: { ask?: string; accounts?: MailAccount[]; in?: string } = {}) => (
    <Composer
      draft={d}
      accounts={over.accounts ?? [reads]}
      helps
      ask={over.ask}
      answersIn={over.in}
      onClose={onClose}
      onChanged={onChanged}
    />
  );
  const box = () => screen.getByLabelText("Tell the assistant what to write") as HTMLInputElement;
  const text = () => screen.getByLabelText("Your text") as HTMLTextAreaElement;
  const tell = async (words: string) => {
    write("Tell the assistant what to write", words);
    await act(async () => void fireEvent.keyDown(box(), { key: "Enter" }));
  };

  beforeEach(() => {
    ipc.helpWriteMail.mockResolvedValue(written());
  });

  it("puts its words in the text, says what it looked at, and takes them back", async () => {
    render(help());
    write("Your text", "Dear Tom");
    await tell("tell him Thursday works");
    // The assistant reads the draft as PM has it, so it is kept first.
    expect(saved().text).toBe("Dear Tom");
    expect(ipc.helpWriteMail).toHaveBeenCalledWith(5, "tell him Thursday works");
    expect(text().value).toContain("Thursday at 15:00 works.");
    const looked = within(screen.getByRole("list", { name: "What PM looked at" }));
    expect(looked.getAllByRole("listitem").map((l) => l.textContent)).toEqual([
      "The 2 mails before it (used)",
      // The year stands there in another year only.
      expect.stringMatching(/^Thursday 31-12(-2026)?: 15:30–16:00 Dentist \(only you see this\)$/),
      "Tom Reed: your landlord (the assistant saw this)",
    ]);
    // Never sent, and never to anybody else.
    expect(ipc.sendMailDraft).not.toHaveBeenCalled();
    await later(1_000);
    expect(saved()).toMatchObject({ to: [TOM], text: written().text });
    await press("Undo");
    expect(text().value).toBe("Dear Tom");
    expect(screen.queryByRole("list", { name: "What PM looked at" })).toBeNull();
  });

  it("changes what is there when asked again", async () => {
    render(help());
    await tell("Thursday works");
    ipc.helpWriteMail.mockResolvedValue(written({ text: "Jeudi me va.", told: [] }));
    await tell("in French, shorter");
    expect(saved().text).toBe(written().text);
    expect(text().value).toBe("Jeudi me va.");
  });

  it("points at what nobody gave until it is gone from the text", async () => {
    ipc.helpWriteMail.mockResolvedValue(
      written({ unsaid: ["at 15:00 works."], missing: "Say which room you mean." }),
    );
    render(help());
    await tell("Thursday works");
    expect(screen.getByText(/Nobody told the assistant this/)).toBeTruthy();
    expect(screen.getByText("at 15:00 works.")).toBeTruthy();
    expect(screen.getByText(/Say which room you mean/)).toBeTruthy();
    write("Your text", "Thursday works.");
    expect(screen.queryByText(/Nobody told the assistant this/)).toBeNull();
    // What the person wrote since would be lost by it.
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("holds the text and the way out while it writes, and can be stopped", async () => {
    let answer: (written: MailWritten | null) => void = () => {};
    ipc.helpWriteMail.mockReturnValue(new Promise((done) => (answer = done)));
    render(help());
    await tell("Thursday works");
    expect(text().readOnly).toBe(true);
    const out = screen.getByRole("button", { name: "Check and send" }) as HTMLButtonElement;
    expect(out.disabled).toBe(true);
    fireEvent.keyDown(text(), { key: "Enter", ctrlKey: true });
    await press("Stop");
    expect(ipc.stopMailWriting).toHaveBeenCalled();
    await act(async () => answer(null));
    expect(text().readOnly).toBe(false);
    expect(text().value).toBe("");
    expect(box().value).toBe("Thursday works");
    expect(screen.getByText("Stopped.")).toBeTruthy();
    expect(ipc.lookAtMailDraft).not.toHaveBeenCalled();
  });

  it("stops when the mail is closed, and says why it couldn't", async () => {
    ipc.helpWriteMail.mockRejectedValueOnce("No model is set up.");
    const view = render(help());
    await tell("Thursday works");
    expect(screen.getByText("No model is set up.")).toBeTruthy();
    ipc.helpWriteMail.mockReturnValue(new Promise(() => {}));
    await tell("Thursday works");
    view.unmount();
    expect(ipc.stopMailWriting).toHaveBeenCalledTimes(1);
  });

  it("fills in a subject only where there is none", async () => {
    render(help(draft({ to: [TOM] })));
    await tell("Thursday works");
    expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe("Thursday");
  });

  it("asks for each account it would read, and then writes what the Focus box was asked", async () => {
    const other = account({ source_id: "gmail:b", address: "b@example.org", assistant: null });
    const view = render(
      help(reply, { ask: "tell Tom yes", accounts: [account(), other], in: "gmail:b" }),
    );
    await later(10);
    expect(screen.getByText(/read the mail of mia@example.org/)).toBeTruthy();
    expect(screen.queryByLabelText("Tell the assistant what to write")).toBeNull();
    await press("Allow");
    expect(ipc.letAssistantReadMail).toHaveBeenCalledWith("gmail:mia@example.org", true);
    view.rerender(help(reply, { ask: "tell Tom yes", accounts: [reads, other], in: "gmail:b" }));
    await later(10);
    expect(screen.getByText(/read the mail of b@example.org/)).toBeTruthy();
    expect(ipc.helpWriteMail).not.toHaveBeenCalled();
    view.rerender(
      help(reply, {
        ask: "tell Tom yes",
        accounts: [reads, { ...other, assistant: true }],
        in: "gmail:b",
      }),
    );
    await later(10);
    expect(ipc.helpWriteMail).toHaveBeenCalledTimes(1);
    expect(ipc.helpWriteMail).toHaveBeenCalledWith(5, "tell Tom yes");
  });

  it("isn't there after a no, nor with the assistant off", () => {
    const view = render(help(reply, { accounts: [account({ assistant: false })] }));
    expect(screen.queryByText(/May the assistant/)).toBeNull();
    expect(screen.queryByLabelText("Tell the assistant what to write")).toBeNull();
    view.unmount();
    show(reply, [reads]);
    expect(screen.queryByLabelText("Tell the assistant what to write")).toBeNull();
  });
});
