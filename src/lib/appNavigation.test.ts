// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What App does with a link from the pop-out Calendar. The pop-out is another webview and its
// `main://navigate` payload is a string, so the main window must run it through `navigateTarget` and
// open only what that returns (the pure function is tested in nav.test.ts). App has no test of its
// own, so this source scan is what keeps the handler from becoming `setView(to as View)`, which would
// let the pop-out put `dev`, `mods` or a malformed `mod:` id into the main window's view state.

import { describe, expect, it } from "vitest";

import appSource from "../App.tsx?raw";

/** The body of the `main://navigate` handler: from its assignment to the first line that closes it. */
function navigateHandler(): string {
  const start = appSource.indexOf(
    "navigateRef.current = (to, project, person, question, thing) => {",
  );
  expect(
    start,
    "the handler is no longer assigned as `navigateRef.current = (to, project, person, question, thing) => {`",
  ).toBeGreaterThan(-1);
  const end = appSource.indexOf("\n  };", start);
  expect(end).toBeGreaterThan(start);
  return appSource.slice(start, end);
}

describe("App's handling of the pop-out Calendar's links", () => {
  it("opens only what navigateTarget returns", () => {
    const handler = navigateHandler();
    expect(handler).toContain("navigateTarget(to, project, person, question, thing)");
    expect(handler).toContain("setView(target.view)");
    expect(handler).toContain("openProject(target.project)");
    expect(handler).toContain("openPerson(target.uid)");
    expect(handler).toContain("askInChat(target.question)");
    expect(handler).toContain("setAskedTarget({ target: target.target,");
  });

  it("never sets the view, or opens a person, from the pop-out's own strings", () => {
    expect(navigateHandler()).not.toMatch(/setView\(\s*to\b/);
    expect(appSource).not.toMatch(/setView\(\s*to\b/);
    expect(navigateHandler()).not.toMatch(/openPerson\(\s*person\b/);
    expect(navigateHandler()).not.toMatch(/askInChat\(\s*question\b/);
    expect(navigateHandler()).not.toMatch(/setAskedTarget\(\{\s*target:\s*thing\b/);
  });

  it("hands every event from the pop-out to that handler, person, question and target included", () => {
    expect(appSource).toContain(
      "navigateRef.current(to.view, to.project, to.person, to.question, to.target)",
    );
  });

  it("opens a mod's tab from its entry on the Calendar, and has no core `pinboard` view left", () => {
    expect(appSource).toContain("onOpenMod={setView}");
    expect(appSource).not.toMatch(/setView\(\s*["'`]pinboard["'`]/);
  });
});
