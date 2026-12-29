// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the old per-role provider block pinned, in the shape the list gives it: a Gemini row words its
// own terms, a paused provider's row says so in its status (the way out is the list's own Remove),
// effort lists are each model's own levels, Fable's warning stands under its row, and a Gemini note
// that is a catalogue fact is never a standing warning. Replaces RoleBlock.anthropic/gemini tests.

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/ipc", () => ({
  routeAdd: vi.fn(),
  routeMove: vi.fn(),
  routeRemove: vi.fn(),
  routeSetEffort: vi.fn(),
  routeReset: vi.fn(),
  routeTryAgain: vi.fn(),
  listModels: vi.fn().mockResolvedValue([]),
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import {
  anthropicView,
  directState,
  FABLE,
  FLASH,
  FLASH_LITE,
  geminiView,
  HAIKU,
  OPUS,
  PRO,
  SONNET,
  stateWith,
} from "../../lib/directProvidersFixture";
import { claudeRow, geminiRow, orRow, routeView } from "../../lib/routeFixture";
import type { DirectProvidersState, RoleName, RouteRow } from "../../lib/types";
import { RoleRoute } from "./RoleRoute";

afterEach(cleanup);

function show(
  entries: RouteRow[],
  dp: DirectProvidersState | null,
  role: RoleName = "chat",
  openRouterKey = true,
) {
  return render(
    <RoleRoute
      role={role}
      route={routeView(entries)}
      dp={dp}
      openRouterKey={openRouterKey}
      local={{ on: false, model: null }}
      helpId="settings-chat-models"
      onRoute={() => {}}
      onChanged={() => {}}
      onError={() => {}}
    />,
  );
}

const claude = (model: typeof SONNET, over: Partial<RouteRow> = {}) =>
  claudeRow({
    model: model.id,
    name: model.name,
    warning: model.note ?? undefined,
    effort_options: model.effort_levels,
    ...over,
  });

const optionsOf = (label: string) =>
  [...(screen.getByLabelText(label) as HTMLSelectElement).options].map((o) => o.textContent);

describe("Fable's warning", () => {
  it("stands under the row while Fable is listed, and is absent for every other Anthropic model", () => {
    show([claude(FABLE), claude(SONNET), orRow("a/one")], directState({ view: anthropicView() }));
    expect(screen.getAllByText(FABLE.note as string)).toHaveLength(1);
    const [fable, sonnet] = screen.getAllByRole("listitem");
    expect(within(fable).getByText(FABLE.note as string)).toBeTruthy();
    expect(within(sonnet).queryByText(FABLE.note as string)).toBeNull();
  });

  it("is tied to the row's own effort control, beside its effort line; a row without one reads only that line", () => {
    show([claude(FABLE), claude(SONNET), orRow("a/one")], directState({ view: anthropicView() }));
    const note = screen.getByText(FABLE.note as string);
    const read = (label: string) =>
      (screen.getByLabelText(label).getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent);
    expect(read(`Effort for ${FABLE.name}`)).toEqual([
      note.textContent,
      "Effort is how hard the model thinks. Chat uses the model's own default, High, unless you pick one.",
    ]);
    expect(read(`Effort for ${SONNET.name}`)).toEqual([
      "Effort is how hard the model thinks. Chat uses the model's own default, High, unless you pick one.",
    ]);
  });

  it("is on the same line for the Background role", () => {
    show([claude(FABLE), orRow("a/one")], directState({ view: anthropicView() }), "background");
    expect(screen.getByText(FABLE.note as string)).toBeTruthy();
  });

  it("a Gemini note that is a catalogue fact is no standing line", () => {
    const noted = { ...FLASH, note: "Preview model." };
    const view = geminiView({ models: [noted, FLASH_LITE, PRO] });
    show([geminiRow({ warning: "Preview model." }), orRow("a/one")], stateWith([view]));
    expect(screen.queryByText("Preview model.")).toBeNull();
    // Only the effort line describes the control: no note.
    const ids = (
      screen.getByLabelText(`Effort for ${FLASH.name}`).getAttribute("aria-describedby") ?? ""
    ).split(" ");
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual([
      "Effort is how hard the model thinks. Chat uses the model's own default, Medium, unless you pick one.",
    ]);
  });
});

describe("a row's effort is its model's own levels", () => {
  it("offers Low to Max for Opus with the model default named, for Chat", () => {
    show([claude(OPUS), orRow("a/one")], directState({ view: anthropicView() }));
    expect(optionsOf(`Effort for ${OPUS.name}`)).toEqual([
      "Model default (Medium)",
      "Low",
      "Medium",
      "High",
      "Extra high",
      "Max",
    ]);
  });

  it("offers Background no model default, and marks PM's own", () => {
    show([claude(SONNET), orRow("a/one")], directState({ view: anthropicView() }), "background");
    const options = optionsOf(`Effort for ${SONNET.name}`);
    expect(options).not.toContain("Model default");
    expect(options).toContain("Low (PM's default)");
  });

  it("Gemini 3.8 Flash has no Minimal; Flash-Lite has, with Low as PM's default for Background", () => {
    const dp = stateWith([geminiView()]);
    show([geminiRow(), orRow("a/one")], dp);
    expect(optionsOf(`Effort for ${FLASH.name}`)).not.toContain("Minimal");
    cleanup();
    show(
      [
        geminiRow({
          model: FLASH_LITE.id,
          name: FLASH_LITE.name,
          effort_options: FLASH_LITE.effort_levels,
        }),
        orRow("a/one"),
      ],
      dp,
      "background",
    );
    const options = optionsOf(`Effort for ${FLASH_LITE.name}`);
    expect(options).toContain("Minimal");
    expect(options).toContain("Low (PM's default)");
  });

  it("says Low also switches Haiku's thinking off, for Background on Haiku only", () => {
    const dp = directState({ view: anthropicView() });
    show([claude(HAIKU), orRow("a/one")], dp, "background");
    expect(screen.getByText(/Low also switches Haiku's thinking off\.$/)).toBeTruthy();
    cleanup();
    show([claude(HAIKU), orRow("a/one")], dp, "chat");
    expect(screen.queryByText(/thinking off/)).toBeNull();
    cleanup();
    show([claude(SONNET), orRow("a/one")], dp, "background");
    expect(screen.queryByText(/thinking off/)).toBeNull();
  });
});

// Bobby (3.221): "can this just be explained?" The line under each effort control says what the
// choice means, from the level the row runs on, and the control reads it when focused.
describe("the effort line under a row", () => {
  const dp = directState({ view: anthropicView() });
  const lineFor = (label: string) => {
    const ids = (screen.getByLabelText(label).getAttribute("aria-describedby") ?? "").split(" ");
    return document.getElementById(ids[ids.length - 1])?.textContent;
  };

  it("says what Chat's and Background's defaults are, and names Sonnet's own", () => {
    show([claude(SONNET), orRow("a/one")], dp, "chat");
    expect(lineFor(`Effort for ${SONNET.name}`)).toBe(
      "Effort is how hard the model thinks. Chat uses the model's own default, High, unless you pick one.",
    );
    cleanup();
    // The backend stores Background's default by name.
    show([claude(SONNET, { effort: "low" }), orRow("a/one")], dp, "background");
    expect(lineFor(`Effort for ${SONNET.name}`)).toBe(
      "Effort is how hard the model thinks. Background work runs on Low to stay quick and cheap. Pick High for the model's own default.",
    );
    expect(screen.getAllByText(/^Effort is how hard/)).toHaveLength(1);
  });

  it("names a level the person chose", () => {
    show([claude(SONNET, { effort: "max" }), orRow("a/one")], dp, "chat");
    expect(lineFor(`Effort for ${SONNET.name}`)).toBe(
      "Effort is how hard the model thinks. Chat uses Max, your choice.",
    );
    cleanup();
    show([claude(SONNET, { effort: "medium" }), orRow("a/one")], dp, "background");
    expect(lineFor(`Effort for ${SONNET.name}`)).toBe(
      "Effort is how hard the model thinks. Background work uses Medium, your choice.",
    );
  });

  it("is on a Gemini row in the same words, and on no OpenRouter row", () => {
    show([geminiRow(), orRow("a/one")], stateWith([geminiView()]));
    expect(lineFor(`Effort for ${FLASH.name}`)).toBe(
      "Effort is how hard the model thinks. Chat uses the model's own default, Medium, unless you pick one.",
    );
    const [, openRouter] = screen.getAllByRole("listitem");
    expect(within(openRouter).queryByText(/^Effort is how hard/)).toBeNull();
  });
});

describe("a Gemini row words its own terms", () => {
  const free = geminiView({ tier: "free" });

  it("a paid key carries the paid headline, a free one says Google may train on what is sent", () => {
    show([geminiRow(), orRow("a/one")], stateWith([geminiView()]));
    expect(screen.getByText(/Sent straight to Google, not through OpenRouter/).textContent).toMatch(
      /This isn't zero data retention/,
    );
    cleanup();
    show([geminiRow(), orRow("a/one")], stateWith([free]));
    expect(screen.getByText(/Sent straight to Google/).textContent).toMatch(
      /Google may train on what you send/,
    );
  });

  it("a paused provider's row says so in words, and the row's own Remove is the way out", () => {
    show(
      [geminiRow({ status: { kind: "paused_region" } }), orRow("a/one")],
      stateWith([
        geminiView({
          tier: "free",
          blocked: {
            kind: "uk",
            label: "the United Kingdom",
            zone: "Europe/London",
            basis: "free",
          },
        }),
      ]),
    );
    const item = screen.getAllByRole("listitem")[0];
    expect(within(item).getByText("Paused where you are")).toBeTruthy();
    expect(within(item).getByRole("button", { name: `Remove ${FLASH.name}` })).toBeTruthy();
  });
});

describe("the picker's direct rows", () => {
  it("flags a paid-only model against a key that reads free, and keeps it selectable", () => {
    show([orRow("a/one")], stateWith([geminiView({ tier: "free" })]));
    fireEvent.click(screen.getByRole("button", { name: "Add a model to Chat" }));
    const dialog = screen.getByRole("dialog");
    const pro = within(dialog).getByRole("button", {
      name: /Gemini 3\.1 Pro/,
    }) as HTMLButtonElement;
    expect(pro.textContent).toContain("Needs a paid key");
    expect(pro.disabled).toBe(false);
    const flash = within(dialog).getByRole("button", { name: /Gemini 3\.8 Flash/ });
    expect(flash.textContent).not.toContain("Needs a paid key");
  });

  it("never lists Mythos, even when a row for it reaches the view", () => {
    const view = anthropicView({
      models: [
        ...anthropicView().models,
        { ...SONNET, id: "anthropic/claude-mythos-1", name: "Claude Mythos 1" },
      ],
    });
    show([orRow("a/one")], directState({ view }));
    fireEvent.click(screen.getByRole("button", { name: "Add a model to Chat" }));
    expect(within(screen.getByRole("dialog")).queryByText(/Mythos/)).toBeNull();
  });

  it("says which models the key's own list leaves out, and keeps them selectable", () => {
    const view = anthropicView({
      key_check: {
        at: "2026-11-26T10:00:00Z",
        outcome: "ok",
        listed: [SONNET.id, HAIKU.id],
        listed_total: 2,
      },
    });
    show([orRow("a/one")], directState({ view }));
    fireEvent.click(screen.getByRole("button", { name: "Add a model to Chat" }));
    const dialog = within(screen.getByRole("dialog"));
    const opus = dialog.getByRole("button", { name: new RegExp(OPUS.name) }) as HTMLButtonElement;
    expect(opus.textContent).toContain("Not in your key's list");
    expect(opus.disabled).toBe(false);
    expect(opus.getAttribute("aria-disabled")).toBeNull();
    const sonnet = dialog.getByRole("button", { name: new RegExp(SONNET.name) });
    expect(sonnet.textContent).not.toContain("Not in your key's list");
  });

  it("says nothing about the key's list when the last check couldn't read one", () => {
    // A restricted key is saved and usable, but PM has no list of what it can see.
    const view = anthropicView({
      key_check: { at: "2026-11-26T10:00:00Z", outcome: "restricted", listed: [], listed_total: 0 },
    });
    show([orRow("a/one")], directState({ view }));
    fireEvent.click(screen.getByRole("button", { name: "Add a model to Chat" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("button", { name: new RegExp(OPUS.name) })).toBeTruthy();
    expect(dialog.queryByText("Not in your key's list")).toBeNull();
  });

  it("gives a model's retirement date in its row, day first", () => {
    const view = anthropicView({
      models: [FABLE, OPUS, { ...SONNET, retires_on: "2027-03-01" }, HAIKU],
    });
    show([orRow("a/one")], directState({ view }));
    fireEvent.click(screen.getByRole("button", { name: "Add a model to Chat" }));
    const dialog = within(screen.getByRole("dialog"));
    const sonnet = dialog.getByRole("button", { name: new RegExp(SONNET.name) });
    expect(sonnet.textContent).toContain("Retires 01-03-2027");
    expect(dialog.getByRole("button", { name: new RegExp(OPUS.name) }).textContent).not.toContain(
      "Retires",
    );
  });

  it("shows Fable's warning in its picker row", () => {
    show([orRow("a/one")], directState({ view: anthropicView() }));
    fireEvent.click(screen.getByRole("button", { name: "Add a model to Chat" }));
    const fable = within(screen.getByRole("dialog")).getByRole("button", {
      name: /Claude Fable 5\.2/,
    });
    expect(fable.textContent).toContain(FABLE.note as string);
  });
});
