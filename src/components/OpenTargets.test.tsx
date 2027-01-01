// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "../lib/markdown";
import { dismissLinkFailure, useLinkFailure } from "../lib/linkFailure";
import { onTargetClick, readTarget } from "../lib/targets";
import { OpenTargets } from "./OpenTargets";

const ipc = vi.hoisted(() => ({ calendarEvent: vi.fn(), listTasks: vi.fn() }));
vi.mock("../lib/ipc", async (original) => ({ ...(await original<object>()), ...ipc }));
const openReaderById = vi.hoisted(() => vi.fn());
vi.mock("../lib/reader", () => ({ useReader: () => ({ openReaderById }) }));
vi.mock("./tasks/TaskEditor", () => ({
  TaskEditor: ({ open, task }: { open: boolean; task: { title: string } | null }) =>
    open ? <p>Editing {task?.title}</p> : null,
}));

const to = {
  onOpenProject: vi.fn(),
  onOpenEvent: vi.fn(),
  onOpenChat: vi.fn(),
  onOpenPerson: vi.fn(),
  onOpenMail: vi.fn(),
  onOpenPlace: vi.fn(),
  onOpenMod: vi.fn(),
  onLeaveSettings: vi.fn(),
};
const Failure = () => <p data-testid="failure">{useLinkFailure()}</p>;

/** A briefing as the backend stores it, with one link, and what opens it. */
function show(address: string) {
  render(
    <>
      <div onClick={onTargetClick}>
        <Markdown>{`Do it [The thing](${address} "Open The thing") today.`}</Markdown>
      </div>
      <OpenTargets asked={null} {...to} />
      <Failure />
    </>,
  );
  fireEvent.click(screen.getByRole("link", { name: "The thing" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  dismissLinkFailure();
  ipc.calendarEvent.mockResolvedValue({ id: "e1" });
  ipc.listTasks.mockResolvedValue([{ id: 7, title: "Renew the insurance" }]);
});
afterEach(cleanup);

describe("OpenTargets", () => {
  it("opens a project, a milestone's project, a document, a chat, a person and a mail", () => {
    const uid = "0123456789abcdef0123456789abcdef";
    for (const [address, opened, by] of [
      ["#pm-open/project/My%20thesis", to.onOpenProject, "My thesis"],
      ["#pm-open/milestone/3/Garden", to.onOpenProject, "Garden"],
      ["#pm-open/document/9", openReaderById, 9],
      ["#pm-open/chat/2", to.onOpenChat, 2],
      [`#pm-open/person/${uid}`, to.onOpenPerson, uid],
      ["#pm-open/mail/12", to.onOpenMail, 12],
      ["#pm-open/mails/you", to.onOpenMail, "you"],
      ["#pm-open/thing/3/acme%2Ecards", to.onOpenMod, "mod:acme.cards"],
      ["#pm-open/place/tab%2Fcalendar", to.onOpenPlace, { kind: "tab", view: "calendar" }],
      [
        "#pm-open/place/settings%2Fsearch%2Fsec%2Dsearch%2Dweb",
        to.onOpenPlace,
        { kind: "settings", tab: "search", section: "sec-search-web" },
      ],
    ] as const) {
      show(address);
      expect(opened).toHaveBeenLastCalledWith(by);
      cleanup();
    }
  });

  it("opens a task in the task editor and an event on the Calendar", async () => {
    show("#pm-open/task/7");
    expect(await screen.findByText("Editing Renew the insurance")).toBeTruthy();
    cleanup();
    show("#pm-open/event/e1");
    await waitFor(() => expect(to.onOpenEvent).toHaveBeenCalledWith({ id: "e1" }));
  });

  it("leaves Settings first, but not for a page of Settings or a web page", () => {
    show("#pm-open/place/settings%2Fassistant");
    expect(to.onLeaveSettings).not.toHaveBeenCalled();
    cleanup();
    show("#pm-open/project/Garden");
    expect(to.onLeaveSettings).toHaveBeenCalledTimes(1);
  });

  it("says so when the task or the event is gone", async () => {
    ipc.calendarEvent.mockResolvedValue(null);
    for (const address of ["#pm-open/task/8", "#pm-open/event/e2"]) {
      show(address);
      await waitFor(() =>
        expect(screen.getByTestId("failure").textContent).toContain("can't find that"),
      );
      cleanup();
      act(dismissLinkFailure);
    }
  });

  it("opens what the briefing window asked for, once for each time", () => {
    const target = readTarget("#pm-open/project/Garden")!;
    const view = render(<OpenTargets asked={{ target, nonce: 1 }} {...to} />);
    view.rerender(<OpenTargets asked={{ target, nonce: 1 }} {...to} />);
    expect(to.onOpenProject).toHaveBeenCalledTimes(1);
    view.rerender(<OpenTargets asked={{ target, nonce: 2 }} {...to} />);
    expect(to.onOpenProject).toHaveBeenCalledTimes(2);
  });

  it("does nothing for an address that isn't PM's", () => {
    show("#pm-open/nothing/1");
    for (const opened of Object.values(to)) expect(opened).not.toHaveBeenCalled();
    expect(openReaderById).not.toHaveBeenCalled();
  });
});
