// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Your machine" is what every fit and PM's pick were worked out from, so it shows the figures they
// were worked out with: the free memory read when the list was sized, and a bandwidth said to be the
// card's published one — not a "~" that reads as a measurement.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LocalMeasure, LocalRecommendations, LocalSpeedMeasurement } from "../../lib/types";

const theme = vi.hoisted(() => ({ depth: "standard" }));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    modePref: "system",
    modeSource: "system",
    accent: "ink",
    depth: theme.depth,
    autoLocation: "",
    teachVisible: true,
    setSystem: () => {},
    setModePref: () => {},
    setAccent: () => {},
    setDepth: () => {},
    setAutoLocation: () => {},
    setTeachVisible: () => {},
  }),
}));

import { LocalAiMachine, type MeasureControls } from "./LocalAiMachine";
import { INTRO, MAY_RELOAD, runningLine } from "./measureWords";

afterEach(() => {
  cleanup();
  theme.depth = "standard";
});

const recs = (hw: Partial<LocalRecommendations["hardware"]> = {}): LocalRecommendations => ({
  hardware: {
    platform: "linux",
    total_ram_gb: 32,
    available_ram_gb: 20,
    cpu_brand: "Test CPU",
    cpu_cores: 8,
    cpu_threads: 16,
    disk_free_gb: 200,
    gpu_name: "RTX 5060 Laptop",
    gpu_vendor: "nvidia",
    vram_gb: 8,
    vram_source: "nvidia-smi",
    gpu_bandwidth_gbps: 384,
    unified_memory: false,
    is_wsl: false,
    notes: [],
    ...hw,
  },
  reserve_gb: 2,
  gpu_reserve_gb: 1,
  chat_speed: { floor_tps: 30, reply_tokens: 300, reply_secs: 10 },
  catalog_version: 4,
  catalog_generated_at: "2026-09-30",
  endpoint_configured: false,
  cadence: "monthly",
  rescan_due: false,
  curated: [],
  installed: [],
  on_disk: [],
  disk_sources_present: [],
  disk_blocked: [],
  endpoint_inventory: null,
  co_residency: null,
  disk_found: 0,
  disk_truncated: false,
  scan_dir: null,
  terms_accepted: [],
  live_available_ram_gb: 12,
  speed_measurements: [],
});

const controls = (over: Partial<MeasureControls> = {}): MeasureControls => ({
  job: null,
  starting: false,
  error: null,
  clearError: vi.fn(),
  start: vi.fn(async () => {}),
  cancel: vi.fn(),
  blocked: null,
  cloudModels: [],
  models: ["llama3.2:1b", "gemma3:4b"],
  preferred: "gemma3:4b",
  ...over,
});

const section = (r: LocalRecommendations | null, measure = controls()) => (
  <LocalAiMachine
    recs={r}
    loading={false}
    rescanning={false}
    onRescan={() => {}}
    measure={measure}
  />
);

const show = (r: LocalRecommendations, measure?: MeasureControls) =>
  render(section(r, measure)).container;

describe("Your machine", () => {
  it("shows the free memory the fits were sized against, and the bandwidth as published", () => {
    const text = show(recs()).textContent ?? "";
    expect(text).toContain("12.0 GB free of 32.0 GB");
    expect(text).toContain("384 GB/s published");
    expect(text).not.toMatch(/~\d+ GB\/s/);
    expect(text).not.toContain("PM's model list: version");
  });

  it("says PM puts no speed on shared memory", () => {
    expect(show(recs({ unified_memory: true })).textContent).toContain(
      "PM doesn't estimate speed on chips that share memory with the processor yet",
    );
  });

  it("says where its speeds on shared memory come from once one is measured", () => {
    const mac = recs({ unified_memory: true });
    const measured = result({ shared_memory: true });
    const text = show({ ...mac, speed_measurements: [measured] }).textContent;
    expect(text).toContain("PM corrects speeds here with your measurements where it can.");
    expect(text).not.toContain("PM doesn't estimate speed");
    // Not for one that corrects nothing.
    const varied = result({ shared_memory: true, varied: true, standing: "varied" });
    expect(show({ ...mac, speed_measurements: [varied] }).textContent).toContain(
      "PM doesn't estimate speed",
    );
  });

  it("names the model list's version and date at Power depth", () => {
    theme.depth = "power";
    expect(show(recs()).textContent).toContain("PM's model list: version 4, built 30-09-2026.");
  });
});

const result = (over: Partial<LocalSpeedMeasurement> = {}): LocalSpeedMeasurement => ({
  measured_at: "2025-03-04T12:00:00Z",
  name: "gemma 4 12b it Q3_K_M",
  this_computer: true,
  same_card: true,
  gpu_name: "RTX 5060 Laptop",
  tps: 32.3,
  runs: [32.1, 32.3, 32.6],
  estimate_tps: 32.4,
  shared_memory: false,
  spread_pct: 2,
  varied: false,
  residency: "resident",
  off_card_pct: null,
  quick_enough: true,
  thinking: false,
  power_unknown: false,
  build_known: true,
  standing: "corrects",
  applied_tps: 32.3,
  factor: 0.997,
  repo: "unsloth/gemma-4-12b-it-GGUF",
  moe: false,
  changed_since: null,
  copy_text: "PM speed measurement, the copied text",
  ...over,
});

const job = (over: Partial<LocalMeasure> = {}): LocalMeasure => ({
  name: "gemma 4 12b it Q3_K_M",
  running: true,
  phase: "waiting",
  run: 0,
  runs: 3,
  chat_may_reload: false,
  started_at_ms: Date.now(),
  ending: null,
  detail: null,
  ...over,
});

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const withResults = (...speed_measurements: LocalSpeedMeasurement[]): LocalRecommendations => ({
  ...recs(),
  speed_measurements,
});

describe("Measure speed", () => {
  it("opens a menu on the preferred model, says what it costs, and starts the one chosen", () => {
    const measure = controls();
    show(recs(), measure);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(button("Measure speed").getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(button("Measure speed"));
    const menu = screen.getByRole("combobox", { name: "Model to measure" }) as HTMLSelectElement;
    expect(menu.value).toBe("gemma3:4b");
    expect(document.activeElement).toBe(menu);
    expect(button("Measure speed").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(INTRO)).toBeTruthy();

    fireEvent.change(menu, { target: { value: "llama3.2:1b" } });
    fireEvent.click(button("Start"));
    expect(measure.start).toHaveBeenCalledWith("llama3.2:1b");
  });

  it("keeps each header button on one line, and lets the pair drop below the heading", () => {
    show(recs(), controls());
    for (const name of ["Measure speed", "Re-scan"])
      expect(button(name).className).toContain("whitespace-nowrap");
    const row = button("Re-scan").parentElement?.parentElement as HTMLElement;
    expect(row.className).toContain("flex-wrap");
    expect(row.querySelector("h2")).toBeTruthy();
    fireEvent.click(button("Measure speed"));
    // WebKitGTK counts a native select's long selected text as overflow, so the settings pane
    // scrolls sideways; paint containment on the select stops it (overflow and clip do not there).
    expect(screen.getByRole("combobox").className).toContain("[contain:paint]");
  });

  it("shows a cloud model in the menu without letting it be chosen", () => {
    show(recs(), controls({ cloudModels: ["gpt-oss:120b-cloud"] }));
    fireEvent.click(button("Measure speed"));
    const cloud = screen.getByRole("option", {
      name: "gpt-oss:120b-cloud (runs in Ollama's cloud)",
    }) as HTMLOptionElement;
    expect(cloud.disabled).toBe(true);
  });

  it("forgets a refusal the button is now greyed out with, and one the menu moves on from", () => {
    const why = "This computer is on battery, which can slow it down. Plug in to measure.";
    const measure = controls({ error: why, blocked: why });
    show(recs(), measure);
    expect(measure.clearError).toHaveBeenCalled();

    cleanup();
    const refused = controls({ error: "Your server didn't list this model." });
    show(recs(), refused);
    expect(refused.clearError).not.toHaveBeenCalled();
    fireEvent.click(button("Measure speed"));
    expect(refused.clearError).toHaveBeenCalled();
  });

  it("is greyed out with the reason it is given, and keeps Re-scan", () => {
    show(recs(), controls({ blocked: "Connect a model server first." }));
    const measure = button("Measure speed");
    expect(measure.disabled).toBe(true);
    const why = screen.getByText("Connect a model server first.");
    expect(measure.getAttribute("aria-describedby")).toBe(why.id);
    expect(button("Re-scan").disabled).toBe(false);
  });

  it("follows a run: the model, the phase read out, the bar, and Cancel", () => {
    const measure = controls({ job: job() });
    const view = render(section(recs(), measure));
    const status = () => screen.getByRole("status");
    expect(screen.getByText(runningLine("gemma 4 12b it Q3_K_M"))).toBeTruthy();
    expect(screen.queryByText(MAY_RELOAD)).toBeNull();
    expect(status().textContent).toBe("Waiting for PM to finish other work…");
    // The same live region from here to the end: one that arrives with its words isn't announced.
    const region = status();
    const bar = screen.getByRole("progressbar", { name: "Measuring gemma 4 12b it Q3_K_M" });
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    expect(button("Measure speed").disabled).toBe(true);

    for (const [phase, run, said, done] of [
      ["loading", 0, "Loading the model…", null],
      ["resting", 2, "Letting the computer rest before run 2 of 3…", "1 of 3"],
      ["running", 2, "Run 2 of 3…", "1 of 3"],
    ] as const) {
      view.rerender(section(recs(), controls({ job: job({ phase, run, chat_may_reload: true }) })));
      expect(status()).toBe(region);
      expect(region.textContent).toBe(said);
      // Nothing that changes by the second is inside it.
      expect(region.querySelector('[role="progressbar"]')).toBeNull();
      expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe(done);
    }
    expect(screen.getByText(MAY_RELOAD)).toBeTruthy();

    view.rerender(section(recs(), measure));
    fireEvent.click(button("Cancel"));
    expect(measure.cancel).toHaveBeenCalledTimes(1);
  });

  it("shows how a stopped run ended, and no number", () => {
    show(recs(), controls({ job: job({ running: false, ending: "chat" }) }));
    expect(screen.getByRole("status").textContent).toBe("Stopped: you started a chat.");
    expect(document.body.textContent).not.toMatch(/tok\/s/);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("keeps the keyboard's place when Start and Cancel take themselves off the screen", () => {
    const view = render(section(recs()));
    fireEvent.click(button("Measure speed"));
    button("Start").focus();
    fireEvent.click(button("Start"));
    view.rerender(section(recs(), controls({ starting: true })));
    view.rerender(section(recs(), controls({ job: job() })));
    const running = screen.getByRole("group");
    expect(document.activeElement).toBe(running);
    expect(running.getAttribute("aria-labelledby")).toBe(
      screen.getByText(runningLine("gemma 4 12b it Q3_K_M")).id,
    );
    expect(screen.queryByRole("combobox")).toBeNull();

    button("Cancel").focus();
    view.rerender(section(recs(), controls({ job: job({ running: false, ending: "cancelled" }) })));
    expect(document.activeElement).toBe(button("Measure speed"));
  });

  it("keeps the menu, and says why, when the start is refused", () => {
    const view = render(section(recs()));
    fireEvent.click(button("Measure speed"));
    fireEvent.click(button("Start"));
    view.rerender(section(recs(), controls({ starting: true })));
    expect(button("Start").disabled).toBe(true);
    view.rerender(section(recs(), controls({ error: "Your server didn't list this model." })));
    expect(screen.getByRole("alert").textContent).toBe("Your server didn't list this model.");
    expect(screen.getByRole("combobox")).toBeTruthy();
    expect(document.activeElement).toBe(button("Start"));
  });
});

describe("a measured speed", () => {
  const text = () => document.body.textContent ?? "";

  it("is said on its own line, with the estimate, the verdict and what PM does with it", () => {
    show(withResults(result()));
    expect(text()).toContain(
      "Measured on this computer on 04-03-2025: 32 tok/s for gemma 4 12b it Q3_K_M.",
    );
    expect(text()).toContain("PM's estimate was 32. Quick enough for chat.");
    expect(text()).toContain(
      "PM uses this: its figure for this build on this graphics card is now 32",
    );
    expect(text()).not.toContain("PM's figures don't use this");
    expect(text()).not.toContain("Copy results");
    expect(text()).not.toContain("Earlier measurements");
    // Announced as it lands, so the region is there before there is anything in it.
    expect(screen.getByText(/Measured on this computer/).closest("[aria-live]")).toBeTruthy();
  });

  it("has a live region waiting for the first one", () => {
    const view = render(section(recs()));
    const before = view.container.querySelector('[aria-live="polite"]');
    expect(before?.textContent).toBe("");
    view.rerender(section(withResults(result())));
    expect(view.container.querySelector('[aria-live="polite"]')).toBe(before);
    expect(before?.textContent).toContain("32 tok/s");
  });

  it("gives an older one from another computer, or another card, a line under a fold", () => {
    show(
      withResults(
        result({
          this_computer: true,
          same_card: false,
          gpu_name: "RTX 4060",
          quick_enough: null,
          standing: "other_card",
          applied_tps: null,
          factor: null,
        }),
        result({
          measured_at: "2025-02-01T12:00:00Z",
          this_computer: false,
          tps: 5.3,
          quick_enough: null,
          standing: "other_computer",
          applied_tps: null,
          factor: null,
        }),
      ),
    );
    expect(text()).toContain(
      "it was measured on a graphics card PM doesn't see in this computer now (RTX 4060).",
    );
    expect(text()).not.toContain("Quick enough");
    const fold = button("Earlier measurements (1)");
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(fold);
    expect(text()).toContain(
      "Measured on another computer on 01-02-2025: 5 tok/s for gemma 4 12b it Q3_K_M. PM's figures for this computer don't use it.",
    );
  });

  it("shows the figures behind it, and copies them, at Power depth", async () => {
    theme.depth = "power";
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    show(withResults(result({ thinking: true })));
    const figures = Object.fromEntries(
      Array.from(document.querySelectorAll("dt")).map((dt) => [
        dt.textContent,
        dt.nextElementSibling?.textContent,
      ]),
    );
    expect(figures["Runs"]).toBe("32.1, 32.3, 32.6 tok/s");
    expect(figures["Spread"]).toBe("2%");
    expect(figures["PM's estimate"]).toBe("32.4 tok/s");
    expect(figures["Correction"]).toBe("1.00 × PM's estimate");
    expect(figures["Thinking"]).toBe("on");
    fireEvent.click(button("Copy results"));
    expect(writeText).toHaveBeenCalledWith("PM speed measurement, the copied text");
    expect(await screen.findByRole("button", { name: "Copied ✓" })).toBeTruthy();
  });
});
