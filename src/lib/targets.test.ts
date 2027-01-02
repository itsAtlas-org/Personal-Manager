// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { mailHref, onlineHref, readTarget } from "./targets";
import { navigateTarget } from "./nav";

const UID = "0123456789abcdef0123456789abcdef";

describe("readTarget", () => {
  // The addresses are the ones `assistant/cite.rs` writes (`Target::href`).
  it("reads each kind of address PM writes", () => {
    expect(readTarget("#pm-open/task/7")).toEqual({ kind: "task", id: 7 });
    expect(readTarget("#pm-open/project/R%26D%20%28new%29")).toEqual({
      kind: "project",
      name: "R&D (new)",
    });
    expect(readTarget("#pm-open/event/c%3Aabc%2F1")).toEqual({ kind: "event", id: "c:abc/1" });
    expect(readTarget("#pm-open/milestone/3/Thesis")).toEqual({
      kind: "milestone",
      id: 3,
      project: "Thesis",
    });
    expect(readTarget("#pm-open/document/9")).toEqual({ kind: "document", id: 9 });
    expect(readTarget("#pm-open/work/9/0123456789")).toEqual({ kind: "document", id: 9 });
    expect(readTarget("#pm-open/chat/2")).toEqual({ kind: "chat", id: 2 });
    expect(readTarget(mailHref(12))).toEqual({ kind: "mail", id: 12 });
    for (const url of [
      "https://mail.google.com/mail/#all/18c",
      "https://www.google.com/calendar/event?eid=abc",
    ]) {
      expect(readTarget(onlineHref(url))).toEqual({ kind: "online", url });
    }
    for (const url of [
      "https://example.org/mail",
      "https://www.google.com/url?q=https://example.org",
      "http://mail.google.com/mail",
      "https://someone@mail.google.com/mail",
      "javascript:alert(1)",
    ]) {
      expect(readTarget(onlineHref(url))).toBeNull();
    }
    expect(readTarget(`#pm-open/person/${UID}`)).toEqual({ kind: "person", uid: UID });
  });

  it("reads nothing else", () => {
    for (const bad of [
      null,
      undefined,
      "",
      "https://example.com",
      "#pm-cite-1",
      "#pm-open/",
      "#pm-open/task/",
      "#pm-open/task/0",
      "#pm-open/task/-1",
      "#pm-open/task/1.5",
      "#pm-open/task/1/2",
      "#pm-open/milestone/3",
      "#pm-open/work/9",
      "#pm-open/work/9/a%2Fb",
      "#pm-open/project/%",
      "#pm-open/person/me",
      "#pm-open/settings/1",
      "#pm-open/mail/a%40b",
      "#pm-open/mails/all",
    ]) {
      expect(readTarget(bad), String(bad)).toBeNull();
    }
  });

  it("is how the main window reads what another window asks to open", () => {
    const ask = (target?: string) =>
      navigateTarget("open", undefined, undefined, undefined, target);
    expect(ask("#pm-open/task/7")).toEqual({ kind: "open", target: { kind: "task", id: 7 } });
    expect(ask("#pm-open/nothing/7")).toBeNull();
    expect(ask()).toBeNull();
  });
});
