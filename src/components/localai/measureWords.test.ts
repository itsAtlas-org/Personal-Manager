// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Measure speed says: why it is greyed out, how a run that left no result ended, and what a
// result may claim.

import { describe, expect, it } from "vitest";

import type {
  LocalMeasure,
  LocalMeasureEnding,
  LocalSpeedMeasurement,
  LocalSpeedResidency,
} from "../../lib/types";
import {
  caveats,
  defaultModel,
  endingLine,
  estimateLine,
  exactEstimate,
  inTheCloud,
  INTRO,
  measurable,
  runningLine,
  verdictLine,
  whyNot,
  type MeasureGate,
} from "./measureWords";

const open: MeasureGate = {
  configRead: true,
  configured: true,
  elsewhere: false,
  servedLoaded: true,
  models: ["gemma3:4b"],
  cloudModels: [],
  battery: false,
  testing: false,
  downloading: false,
};

describe("why the button is greyed out", () => {
  it("is nothing when there is something to measure", () => {
    expect(whyNot(open)).toBeNull();
  });

  it("gives each reason its own sentence", () => {
    const cases: Array<[Partial<MeasureGate>, string]> = [
      [{ configured: false }, "Connect a model server first."],
      [
        { elsewhere: true },
        "Your model server is on another computer, so its speed says nothing about this one.",
      ],
      [
        { servedLoaded: false, models: [] },
        "Waiting for your server's list of models. If this stays, check that the server is running.",
      ],
      [{ models: [] }, "Your server has no chat model to measure yet."],
      [
        { models: [], cloudModels: ["gpt-oss:120b-cloud"] },
        "Your server's chat models all run in Ollama's cloud, so there is none on this computer to measure.",
      ],
      [
        { battery: true },
        "This computer is on battery, which can slow it down. Plug in to measure.",
      ],
      [{ testing: true }, "A model test is running. Measure when it has finished."],
      [{ downloading: true }, "A model is downloading. Measure when it has finished."],
    ];
    for (const [over, sentence] of cases) expect(whyNot({ ...open, ...over })).toBe(sentence);
  });

  it("gives the first that applies", () => {
    const all: MeasureGate = {
      ...open,
      configured: false,
      elsewhere: true,
      models: [],
      battery: true,
      testing: true,
      downloading: true,
    };
    expect(whyNot(all)).toBe("Connect a model server first.");
    expect(whyNot({ ...all, configured: true })).toContain("on another computer");
    expect(whyNot({ ...all, configured: true, elsewhere: false })).toContain("no chat model");
    expect(whyNot({ ...open, battery: true, testing: true })).toContain("on battery");
    expect(whyNot({ ...open, testing: true, downloading: true })).toContain("model test");
  });

  it("claims nothing PM hasn't been told", () => {
    expect(whyNot({ ...open, configRead: false, configured: false })).toBeNull();
    // A list that hasn't answered is empty, and that says nothing about what the server has.
    expect(whyNot({ ...open, servedLoaded: false, models: [] })).toMatch(/^Waiting for/);
  });
});

describe("the menu", () => {
  it("leaves embedders out", () => {
    expect(
      measurable([
        { id: "nomic-embed-text", embedding: true, cloud: false },
        { id: "gemma3:4b", embedding: false, cloud: false },
      ]),
    ).toEqual(["gemma3:4b"]);
  });

  it("keeps a cloud model apart, so it is never picked", () => {
    const served = [
      { id: "gpt-oss:120b-cloud", embedding: false, cloud: true },
      { id: "gemma3:4b", embedding: false, cloud: false },
    ];
    expect(measurable(served)).toEqual(["gemma3:4b"]);
    expect(inTheCloud(served)).toEqual(["gpt-oss:120b-cloud"]);
    expect(defaultModel(measurable(served), "gpt-oss:120b-cloud", null)).toBe("gemma3:4b");
  });

  it("starts on chat's model, then background's, then the first", () => {
    const models = ["a", "b", "c"];
    expect(defaultModel(models, "c", "b")).toBe("c");
    expect(defaultModel(models, "gone", "b")).toBe("b");
    expect(defaultModel(models, "", null)).toBe("a");
    expect(defaultModel([], "a", "b")).toBeNull();
  });
});

describe("how a run with no result ended", () => {
  const job = (ending: LocalMeasureEnding, detail: string | null = null): LocalMeasure => ({
    name: "gemma",
    running: false,
    phase: "running",
    run: 1,
    runs: 3,
    chat_may_reload: false,
    started_at_ms: 0,
    ending,
    detail,
  });

  it("has a sentence for every ending but done", () => {
    // A Record, so a new ending doesn't compile until it is here.
    const said: Record<LocalMeasureEnding, string | null> = {
      done: null,
      chat: "Stopped: you started a chat.",
      unplugged: "Stopped: this computer was unplugged.",
      cancelled: "Cancelled.",
      server_changed: "Stopped: the model server changed.",
      switched_off: "Stopped: Local AI was switched off.",
      released: "Stopped: you asked for the graphics card back.",
      wait_timeout: "PM's other work didn't finish within 5 minutes. Try again later.",
      server_failed: "PM couldn't get what it needed from your server, so there's no result.",
      too_short:
        "PM couldn't time the answers: they were too short, or came too fast or too slowly. There's no result.",
      not_saved: "PM couldn't save a result here, so nothing was kept.",
    };
    for (const [ending, sentence] of Object.entries(said)) {
      expect(endingLine(job(ending as LocalMeasureEnding))).toBe(sentence);
    }
  });

  it("gives the server's reason when the model never loaded", () => {
    expect(endingLine(job("server_failed", "out of memory"))).toBe(
      "Your server couldn't run this model: out of memory",
    );
  });
});

const row = (over: Partial<LocalSpeedMeasurement> = {}): LocalSpeedMeasurement => ({
  measured_at: "2025-03-04T12:00:00Z",
  name: "gemma",
  this_computer: true,
  same_card: true,
  gpu_name: "RTX 5060 Laptop",
  tps: 32.3,
  runs: [32.3],
  estimate_tps: 7.2,
  shared_memory: false,
  spread_pct: 14,
  varied: false,
  residency: "resident",
  off_card_pct: null,
  quick_enough: null,
  thinking: false,
  power_unknown: false,
  build_known: true,
  copy_text: "",
  ...over,
});

describe("what a result may claim", () => {
  it("words the estimate and the caveat for where the model ran", () => {
    const processor =
      "Your server isn't using your graphics card, so this ran on the processor. Check that it can see the card.";
    const said: Record<LocalSpeedResidency, [string | null, string[]]> = {
      resident: ["PM's estimate was 7.", []],
      spilled: [
        "PM's estimate, all on the graphics card, was 7.",
        ["About 12% of it ran from system memory, which slows it down."],
      ],
      card_unused: ["PM's estimate for system memory was 7.", [processor]],
      system: ["PM's estimate for system memory was 7.", []],
      graphics_unused: [
        null,
        ["Your model server isn't using this computer's graphics, so this ran on the processor."],
      ],
      unknown: [null, ["PM can't see how your server loaded this model."]],
    };
    for (const [residency, [estimate, lines]] of Object.entries(said)) {
      const r = row({
        residency: residency as LocalSpeedResidency,
        off_card_pct: residency === "spilled" ? 12 : null,
      });
      expect(estimateLine(r)).toBe(estimate);
      expect(caveats(r)).toEqual(lines);
      expect(exactEstimate(r)).toBe(estimate === null ? null : "7.2");
    }
  });

  it("doesn't send anyone to their server over another computer's result", () => {
    for (const residency of ["card_unused", "graphics_unused"] as const) {
      expect(caveats(row({ residency, this_computer: false }))).toEqual([]);
    }
  });

  it("sets nothing beside a figure on shared memory, and says when it can't tell the build", () => {
    expect(estimateLine(row({ shared_memory: true, build_known: false }))).toBeNull();
    expect(estimateLine(row({ build_known: false, estimate_tps: null }))).toBe(
      "PM has no estimate for this build, so there is nothing to compare against.",
    );
    expect(exactEstimate(row({ build_known: false }))).toBeNull();
    expect(estimateLine(row({ estimate_tps: null }))).toBeNull();
  });

  it("gives a verdict only when Rust did", () => {
    expect(verdictLine(row({ quick_enough: true }), 30)).toBe("Quick enough for chat.");
    expect(verdictLine(row({ quick_enough: false }), 30)).toBe(
      "Slower than the 30 tok/s chat needs.",
    );
    expect(verdictLine(row(), 30)).toBeNull();
  });

  it("says each thing to know only when it is true", () => {
    expect(caveats(row())).toEqual([]);
    expect(
      caveats(
        row({
          varied: true,
          thinking: true,
          power_unknown: true,
          same_card: false,
          gpu_name: null,
        }),
      ),
    ).toEqual([
      "The runs varied by 14%, so try again when the computer is idle.",
      "The model was thinking while PM timed it, so these are the speeds of its thoughts too.",
      "PM couldn't tell whether the computer was plugged in.",
      "It was measured on a different graphics card.",
    ]);
    expect(caveats(row({ same_card: false, this_computer: false }))).toEqual([]);
  });
});

describe("what it costs", () => {
  it("says about three minutes, before the start and while it runs", () => {
    for (const line of [INTRO, runningLine("gemma")])
      expect(line).toContain("It takes about 3 minutes, longer on a slow computer.");
  });
});
