// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A mail as its sender made it, over a stubbed backend: made-up people and mail only.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spyOnHtmlSinks } from "../../lib/calendarEdit/htmlSinkSpy";
import type { MailLook, OpenedMail } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  mailPage: vi.fn(),
  mailLookalikes: vi.fn(),
  mailWebPicture: vi.fn(),
  showPicturesFrom: vi.fn(),
  openUrl: vi.fn(async () => {}),
}));
vi.mock("../../lib/ipc", () => ipc);

import { ContextMenuHost } from "../ui/ContextMenuHost";
import { MailReader } from "./MailReader";

const PIXEL = "data:image/png;base64,AAAA";
const opened = (id = 7): OpenedMail => ({
  mail: {
    row: {
      id,
      source_id: "mail:sam@icloud.com",
      folder: "Inbox",
      labels: [],
      tags: [],
      from: { name: "Pier 4", address: "news@pier4.example" },
      to: [],
      subject: "The room is yours",
      snippet: "",
      received_at: "2026-12-29T08:00:00Z",
      unread: false,
      flagged: false,
      answered: false,
      files: 0,
    },
    to: [],
    cc: [],
    files: [],
    text: "Just the words.",
    links: [{ words: "Book", url: "https://pier4.example/book" }],
    cut: false,
  },
  no_text: null,
});
const look = (over: Partial<MailLook> = {}): MailLook => ({
  nodes: [
    {
      tag: "div",
      attrs: [
        ["class", "pm-mail-body"],
        ["bgcolor", "#eeeeee"],
      ],
      inside: [
        {
          tag: "h1",
          style: [
            ["font-size", "24px"],
            ["border-top-width", "2px"],
          ],
          inside: ["Hello <b>Sam</b>"],
        },
        { tag: "img", attrs: [["alt", "Our pier"]], picture: 0 },
        { tag: "img", attrs: [["alt", "A boat"]], picture: 1 },
        { tag: "img", attrs: [["alt", "A gull"]], picture: 2 },
        {
          tag: "a",
          attrs: [["href", "https://evil.example/x"]],
          inside: [{ tag: "b", inside: ["pier4.example"] }],
        },
        { tag: "a", attrs: [["href", "mailto:ann@pier4.example"]], inside: ["Write to us"] },
      ],
    },
  ],
  sheet: ".pm-mail-body{color:red;}",
  pictures: { 0: PIXEL },
  on_the_web: [1, 2],
  web_pictures: "ask",
  ...over,
});

const onWordsOnly = vi.fn();
async function show(mail = opened(), wordsOnly = false) {
  const view = render(
    <>
      <MailReader
        key={mail.mail.row.id}
        opened={mail}
        account={undefined}
        color="red"
        others={false}
        wordsOnly={wordsOnly}
        onWordsOnly={onWordsOnly}
        onUntag={vi.fn()}
        onUnread={() => {}}
        onRetry={() => {}}
      />
      <ContextMenuHost />
    </>,
  );
  await act(async () => {});
  return view;
}
const page = () => screen.getByTestId("mail-page").shadowRoot as ShadowRoot;
const picture = (alt: string) => page().querySelector(`img[alt="${alt}"]`)?.getAttribute("src");
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};

beforeEach(() => {
  vi.clearAllMocks();
  ipc.mailPage.mockResolvedValue(look());
  ipc.mailLookalikes.mockResolvedValue({});
  ipc.mailWebPicture.mockImplementation(async (_, n: number) => (n === 1 ? `${PIXEL}1` : null));
  ipc.showPicturesFrom.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("a mail as its sender made it", () => {
  it("draws the tree element by element, and never as HTML", async () => {
    const spy = spyOnHtmlSinks();
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await show();
      const body = page().querySelector(".pm-mail-body");
      expect(body?.getAttribute("bgcolor")).toBe("#eeeeee");
      const title = page().querySelector("h1");
      expect(title?.style.fontSize).toBe("24px");
      expect(title?.style.borderTopWidth).toBe("2px");
      expect(title?.textContent).toBe("Hello <b>Sam</b>");
      expect(title?.children).toHaveLength(0);
      expect(page().querySelector("style:last-of-type")?.textContent).toBe(
        ".pm-mail-body{color:red;}",
      );
      // The words made way for it, and so did their list of links.
      expect(screen.queryByText("Just the words.")).toBeNull();
      expect(screen.queryByText(/Links in this mail/)).toBeNull();
      expect(spy.sinks).toEqual([]);
      expect(said).not.toHaveBeenCalled();
    } finally {
      spy.restore();
      said.mockRestore();
    }
  });

  it("draws nothing it doesn't know, whatever the tree says", async () => {
    ipc.mailPage.mockResolvedValue(
      look({
        nodes: [
          { tag: "script", inside: ["x"] },
          { tag: "iframe", attrs: [["src", "https://evil.example"]] },
          {
            tag: "p",
            attrs: [
              ["onclick", "x"],
              ["src", "https://evil.example/x.png"],
              ["href", "https://evil.example"],
              ["constructor", "x"],
            ],
            inside: ["a"],
          },
          { tag: "a", attrs: [["href", "javascript:alert(1)"]], inside: ["b"] },
        ],
      }),
    );
    await show();
    const paper = page().querySelector(".pm-mail-paper");
    expect([...(paper?.querySelectorAll("*") ?? [])].map((e) => e.outerHTML)).toEqual([
      "<p>a</p>",
      "<a>b</a>",
    ]);
  });

  it("opens a link in the browser, and says first where it goes", async () => {
    await show();
    const [odd, write] = page().querySelectorAll("a");
    fireEvent.mouseOver(odd.firstElementChild as Element);
    const line = () => screen.getByText(/Not where it says/).parentElement?.textContent;
    expect(line()).toBe("Not where it says: evil.example/x");
    fireEvent.focus(write);
    expect(screen.getByText("mailto:ann@pier4.example")).toBeTruthy();
    expect(screen.queryByText(/Not where it says/)).toBeNull();

    const click = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true });
    odd.firstElementChild?.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(ipc.openUrl).toHaveBeenCalledExactlyOnceWith("https://evil.example/x");
  });

  it("says which sites look like another: over the mail, under it and in the menu", async () => {
    ipc.mailLookalikes.mockResolvedValue({
      "evil.example": "pier4.test",
      "news-pier4.example": "pier4.example",
    });
    const mail = opened();
    mail.mail.row.from.address = "news@news-pier4.example";
    await show(mail);
    // Every site once, the sender's first; the words' own links before the page is there.
    expect(ipc.mailLookalikes.mock.calls.map(([sites]) => sites)).toEqual([
      ["news-pier4.example", "pier4.example"],
      ["news-pier4.example", "evil.example", "pier4.example"],
    ]);
    const box = screen.getByRole("region", { name: "Look twice" });
    expect([...box.querySelectorAll("li")].map((l) => l.textContent)).toEqual([
      "This mail came from news-pier4.example. That looks like pier4.example, but isn’t.",
      "A link goes to evil.example. That looks like pier4.test, but isn’t.",
    ]);

    const says = "Looks like pier4.test, but isn’t: evil.example/x";
    const odd = page().querySelector("a") as Element;
    fireEvent.mouseOver(odd);
    expect(screen.getByText(/Looks like/).parentElement?.textContent).toBe(says);
    fireEvent.contextMenu(odd);
    const row = screen.getByRole("menuitem", { name: "Open link" });
    expect(row.querySelector("[dir=ltr]")?.textContent).toBe(says);
    // A hint, and no more: the link still opens.
    fireEvent.click(odd);
    expect(ipc.openUrl).toHaveBeenCalledExactlyOnceWith("https://evil.example/x");
  });

  it("warns in the words of a mail too, and of nothing where nothing was found", async () => {
    const nothing = await show(opened(), true);
    expect(screen.queryByText("Look twice")).toBeNull();
    nothing.unmount();

    ipc.mailLookalikes.mockResolvedValue({ "pier4.example": "pier4.test" });
    const mail = opened();
    mail.mail.row.from.address = "ann@lantern.example";
    mail.mail.text = "See https://pier4.example/book.";
    await show(mail, true);
    expect(screen.getByText(/A link goes to pier4.example\./)).toBeTruthy();
    fireEvent.contextMenu(screen.getAllByRole("link", { name: "https://pier4.example/book" })[0]);
    expect(screen.getByRole("menu").textContent).toContain("Looks like pier4.test, but isn’t:");
  });

  it("shows a mail without the hint when the hint can't be had", async () => {
    ipc.mailLookalikes.mockRejectedValue("locked");
    await show();
    expect(page().querySelector("h1")).toBeTruthy();
    expect(screen.queryByText("Look twice")).toBeNull();
  });

  it("copies a link's address from a right-click, and from the Menu key", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      await show();
      const [odd, write] = page().querySelectorAll("a");
      const ask = () =>
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, composed: true });
      const rows = () => screen.getAllByRole("menuitem").map((r) => r.ariaLabel ?? r.textContent);
      const goes = () => screen.getAllByRole("menuitem")[0].querySelector("[dir=ltr]")?.textContent;
      const pick = async (name: string) => {
        fireEvent.click(screen.getByRole("menuitem", { name }));
        await act(async () => {});
      };

      const first = ask();
      act(() => void odd.firstElementChild?.dispatchEvent(first));
      expect(first.defaultPrevented).toBe(true);
      expect(rows()).toEqual(["Open link", "Copy link"]);
      // Before it is opened: where it goes, and that its words name another place.
      expect(goes()).toBe("Not where it says: evil.example/x");
      await pick("Copy link");
      // Where it goes, not what it says.
      expect(writeText).toHaveBeenLastCalledWith("https://evil.example/x");

      act(() => void write.dispatchEvent(ask()));
      expect(rows()).toEqual(["Copy email address"]);
      expect(goes()).toBe("ann@pier4.example");
      await pick("Copy email address");
      expect(writeText).toHaveBeenLastCalledWith("ann@pier4.example");

      odd.focus();
      fireEvent.keyDown(document.activeElement as Element, { key: "ContextMenu" });
      expect(rows()).toEqual(["Open link", "Copy link"]);
      expect(ipc.openUrl).not.toHaveBeenCalled();

      // Words that are no link have nothing to offer, and still no menu of the browser's.
      fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
      const words = ask();
      act(() => void page().querySelector("h1")?.dispatchEvent(words));
      expect(words.defaultPrevented).toBe(true);
      expect(screen.queryByRole("menu")).toBeNull();
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("shows what came with it, and fetches from the web only when asked", async () => {
    await show();
    expect(picture("Our pier")).toBe(PIXEL);
    expect(picture("A boat")).toBeNull();
    expect(ipc.mailWebPicture).not.toHaveBeenCalled();
    await press("Show pictures");
    expect(ipc.mailWebPicture.mock.calls).toEqual([
      [7, 1],
      [7, 2],
    ]);
    expect(picture("A boat")).toBe(`${PIXEL}1`);
    // One that can't be had stays an empty frame.
    expect(picture("A gull")).toBeNull();
    expect(ipc.showPicturesFrom).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Show pictures" })).toBeNull();
  });

  it("remembers a sender, and can forget them again", async () => {
    await show();
    await press("Always show pictures from Pier 4");
    expect(ipc.showPicturesFrom).toHaveBeenLastCalledWith(7, true);
    expect(ipc.mailWebPicture).toHaveBeenCalledTimes(2);
    // Settled, it takes no line of its own: the way back is in the menu.
    expect(screen.queryByRole("button", { name: /pictures/i })).toBeNull();
    await press("More for this mail");
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Ask before showing pictures from Pier 4" }),
    );
    await act(async () => {});
    expect(ipc.showPicturesFrom).toHaveBeenLastCalledWith(7, false);
    expect(screen.getByRole("button", { name: /^Always show pictures/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More for this mail" })).toBeNull();
    cleanup();

    ipc.mailWebPicture.mockClear();
    ipc.mailPage.mockResolvedValue(look({ web_pictures: "always" }));
    await show();
    expect(ipc.mailWebPicture).toHaveBeenCalledTimes(2);
  });

  it("fetches nothing for Spam", async () => {
    ipc.mailPage.mockResolvedValue(look({ web_pictures: "never" }));
    await show();
    expect(screen.getByText("Pictures from the web are off in Spam.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /pictures/i })).toBeNull();
    expect(ipc.mailWebPicture).not.toHaveBeenCalled();
  });

  it("keeps the words where there is nothing else, or it doesn't come", async () => {
    ipc.mailPage.mockResolvedValue(null);
    await show();
    expect(screen.getByText("Just the words.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Words only" })).toBeNull();
    cleanup();

    ipc.mailPage.mockRejectedValueOnce("PM couldn't reach Gmail.");
    ipc.mailPage.mockResolvedValue(look());
    await show();
    expect(screen.getByText("Just the words.")).toBeTruthy();
    expect(screen.getByText(/PM couldn't reach Gmail\./)).toBeTruthy();
    await press("Try again");
    expect(screen.queryByText("Just the words.")).toBeNull();
  });

  it("offers a link's address in the list under the words too", async () => {
    const mail = opened();
    mail.mail!.links = [
      { words: "Book", url: "https://pier4.example/book" },
      { words: "Ann", url: "mailto:ann@pier4.example?subject=Berths" },
    ];
    await show(mail, true);
    const rows = () => screen.getAllByRole("menuitem").map((r) => r.ariaLabel ?? r.textContent);
    fireEvent.contextMenu(screen.getByText("https://pier4.example/book"));
    expect(rows()).toEqual(["Open link", "Copy link"]);
    fireEvent.contextMenu(screen.getByText(/^mailto:ann/));
    expect(rows()).toEqual(["Copy email address"]);
  });

  it("asks for nothing while only the words are wanted", async () => {
    await show(opened(), true);
    expect(screen.getByText("Just the words.")).toBeTruthy();
    expect(ipc.mailPage).not.toHaveBeenCalled();
    await press("Show formatting");
    expect(onWordsOnly).toHaveBeenCalledWith(false);
    cleanup();
    await show();
    await press("Words only");
    expect(onWordsOnly).toHaveBeenLastCalledWith(true);
  });

  it("never puts one mail's page under another", async () => {
    let answer: (l: MailLook) => void = () => {};
    ipc.mailPage.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const view = await show(opened(1));
    ipc.mailPage.mockResolvedValue(null);
    view.unmount();
    await show(opened(2));
    await act(async () => answer(look({ web_pictures: "always" })));
    expect(screen.queryByTestId("mail-page")).toBeNull();
    expect(ipc.mailWebPicture).not.toHaveBeenCalled();
  });
});
