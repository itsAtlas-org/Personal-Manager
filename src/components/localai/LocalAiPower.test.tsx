// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The On battery section (#432). It decides nothing — Rust does — so what these pin is that it says
// what Rust decided: why it can't act when it can't (and never "no key" about keys PM simply couldn't
// read), no value presented as the user's before PM has read it, a write that failed never left
// standing, and nowhere a promise that switching stops the battery draining.
//
// "On battery, hand the memory back" lives here now, beside every other battery decision, and its
// tests moved with it from LocalAiLifecycle.test.tsx with their assertions intact.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ANY_CHARGE, INERT_POWER_VIEW, REDUCES_POWER } from "../../lib/powerRoute";
import type { LocalGpuResidency, LocalLlmStatus, PowerRoleView, PowerView } from "../../lib/types";

const setLocalPowerPolicy = vi.fn();
const keepLocalOnBattery = vi.fn();
const answerBatteryMove = vi.fn();
const localGpuResidency = vi.fn();
const releaseLocalGpu = vi.fn();
const getLocalReleasePolicy = vi.fn();
const setLocalReleasePolicy = vi.fn();
const getTrayEnabled = vi.fn();
const setTrayEnabled = vi.fn();

// A factory REPLACES the whole module, so every function the section imports must be here. The
// release four are the battery row's (through `useReleaseSettings`); the tray pair is Model
// memory's, which one test renders beside this section on the same release settings.
vi.mock("../../lib/ipc", () => ({
  setLocalPowerPolicy: (...a: unknown[]) => setLocalPowerPolicy(...a),
  keepLocalOnBattery: (...a: unknown[]) => keepLocalOnBattery(...a),
  answerBatteryMove: (...a: unknown[]) => answerBatteryMove(...a),
  localGpuResidency: () => localGpuResidency(),
  releaseLocalGpu: () => releaseLocalGpu(),
  getLocalReleasePolicy: () => getLocalReleasePolicy(),
  setLocalReleasePolicy: (...a: unknown[]) => setLocalReleasePolicy(...a),
  getTrayEnabled: () => getTrayEnabled(),
  setTrayEnabled: (...a: unknown[]) => setTrayEnabled(...a),
}));

vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal()),
  useTheme: () => ({ depth: "standard" }),
}));

import { LocalAiLifecycle } from "./LocalAiLifecycle";
import { LocalAiPower } from "./LocalAiPower";
import { sectionLabel } from "./sections";
import { useReleaseSettings } from "./useReleaseSettings";

const residency = (over: Partial<LocalGpuResidency> = {}): LocalGpuResidency => ({
  resident: [],
  vram_gb: 8,
  dgpu_displays: [],
  policy: "server",
  idle_minutes: 5,
  no_unload_route: false,
  ...over,
});

const movable = (over: Partial<PowerRoleView> = {}): PowerRoleView => ({
  route: "unchanged",
  blocked: null,
  local_model: "gemma3:4b",
  effective: "local_then_cloud",
  cloud_key: "present",
  cloud_provider: "openrouter",
  ...over,
});

/** A laptop on mains with both roles movable: the "ready" baseline every case bends one way. */
const power = (over: Partial<PowerView> = {}): PowerView => ({
  ...INERT_POWER_VIEW,
  source: "ac",
  percent: 90,
  has_battery: true,
  chat: movable(),
  background: movable(),
  assistant: movable(),
  ...over,
});

const status = (p: PowerView, over: Partial<LocalLlmStatus> = {}): LocalLlmStatus => ({
  configured: true,
  reachable: true,
  in_cooldown: false,
  cooldown_remaining_s: 0,
  background_cooldown_remaining_s: 0,
  probed_now: false,
  chat_local_model: "gemma3:4b",
  background_local_model: "gemma3:4b",
  served_window: null,
  served_window_proven: false,
  window_source: null,
  chat_answering: false,
  background_answering: false,
  chat_loaded: null,
  background_loaded: null,
  chat_released: false,
  background_released: false,
  power: p,
  ...over,
});

const onError = vi.fn();

function show(
  s: LocalLlmStatus | null,
  { configured = true, anyLocal = true, elsewhere = false } = {},
) {
  return render(
    <LocalAiPower
      status={s}
      configured={configured}
      anyLocalRoleWithModel={anyLocal}
      onError={onError}
      elsewhere={elsewhere}
    />,
  );
}

const move = () =>
  screen.getByRole("switch", { name: "Move to the cloud when unplugged" }) as HTMLButtonElement;
const soon = () => screen.getByRole("combobox", { name: "How soon" }) as HTMLSelectElement;
const ticks = () => screen.queryAllByRole("checkbox") as HTMLInputElement[];

/** What the section shows while it can't act: the switch, off limits, and nothing to choose. */
function expectShut() {
  expect(move().disabled).toBe(true);
  expect(screen.queryByRole("combobox", { name: "How soon" })).toBeNull();
  expect(ticks()).toHaveLength(0);
}

beforeEach(() => {
  vi.clearAllMocks();
  setLocalPowerPolicy.mockResolvedValue(undefined);
  keepLocalOnBattery.mockResolvedValue(undefined);
  answerBatteryMove.mockResolvedValue(undefined);
  localGpuResidency.mockResolvedValue(residency());
  releaseLocalGpu.mockResolvedValue(0);
  getLocalReleasePolicy.mockResolvedValue({
    policy: "server",
    idle_minutes: 5,
    battery_idle_minutes: 0,
  });
  setLocalReleasePolicy.mockResolvedValue(undefined);
  getTrayEnabled.mockResolvedValue(false);
  setTrayEnabled.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("a server on another machine (#1202)", () => {
  // The lists call that row "Your Local AI server", so every sentence here that points at the row
  // must too. The section is still about THIS computer's battery.
  it("names the row the way the lists do", () => {
    const only = power({
      chat: movable({ blocked: "local_only" }),
      background: movable({ blocked: "local_only" }),
      assistant: movable({ blocked: "local_only" }),
    });
    const { container } = show(status(only), { elsewhere: true });
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/This computer/);
    for (const sentence of [
      "Chat's list is only Your Local AI server, with no cloud model after it.",
      "put Your Local AI server above a cloud model in a role's list in AI & Models.",
      "Only a role whose list starts with Your Local AI server, with a cloud model after it, ever moves.",
      "A list that is only Your Local AI server never moves to a cloud model, on battery or not.",
    ]) {
      expect(text).toContain(sentence);
    }
    expect(text).toContain("leaves this computer");
  });
});

describe("when the section can't act", () => {
  it("says so plainly for a cloud-only setup, with the controls shown and disabled", () => {
    const { container } = show(null, { configured: false, anyLocal: false });
    expect(screen.getByText("Switch to the cloud on battery — not available yet")).toBeTruthy();
    // The pointer to the start card is a section name (a link inside the tab, plain text here), so
    // the sentence spans an element: read it as the reader does, whole.
    expect(container.textContent).toContain(
      `This moves work from a local model to your cloud model while a laptop's battery is low. Nothing runs on a local model yet, so there's nothing to move. ${sectionLabel("sec-localai-start")} walks you through setting one up.`,
    );
    // Not "you're using OpenRouter for everything": a keyless user uses nothing at all.
    expect(screen.queryByText(/OpenRouter for everything/)).toBeNull();
    expectShut();
  });

  it("tells a keyless user PM works without it, and offers nothing to click", () => {
    const { container } = show(
      status(
        power({
          chat: movable({ blocked: "no_key" }),
          background: movable({ blocked: "no_key" }),
          assistant: movable({ blocked: "no_key" }),
        }),
      ),
    );
    expect(screen.getByText("Switch to cloud on battery — unavailable")).toBeTruthy();
    expect(
      screen.getByText(
        "Running a local model on a dedicated GPU uses significant power. This setting can send requests to a cloud provider while you're on battery instead to save power. There are currently no cloud providers set up, but don't worry, PM works without it!",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Adding a cloud key would make this available.")).toBeTruthy();
    // A nudge, not a sales pitch: no button invites a key.
    expect(within(container).queryAllByRole("button", { name: /key/i })).toHaveLength(0);
    expectShut();
  });

  it("never calls keys it couldn't read 'no key'", () => {
    const { container } = show(
      status(
        power({
          chat: movable({ blocked: "key_unreadable" }),
          background: movable({ blocked: "no_key" }),
          assistant: movable({ blocked: "no_key" }),
        }),
      ),
    );
    expect(screen.getByText("Switch to cloud on battery — unavailable right now")).toBeTruthy();
    expect(screen.getByText(/PM can't read your saved keys at the moment/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/no cloud providers/i);
  });

  it("names each role's reason when the roles themselves rule it out", () => {
    show(
      status(
        power({
          chat: movable({ blocked: "local_only" }),
          background: movable({ blocked: "cloud_routing", local_model: null }),
          assistant: movable({ blocked: "cloud_routing", local_model: null }),
        }),
      ),
    );
    expect(screen.getByText("Switch to cloud on battery — not used with your roles")).toBeTruthy();
    const body = screen.getByText(/To let PM switch while you're on battery/);
    expect(body.textContent).toContain(
      "Chat's list is only This computer, with no cloud model after it.",
    );
    expect(body.textContent).toContain("Background work already uses the cloud.");
    expect(body.textContent).toContain(
      "put This computer above a cloud model in a role's list in AI & Models.",
    );
    expectShut();
  });

  it("treats a machine with no battery as always plugged in", () => {
    show(status(power({ has_battery: false, source: "ac", percent: null })));
    expect(
      screen.getByText(
        "No battery found, so PM treats this machine as always plugged in. Nothing here changes how it works.",
      ),
    ).toBeTruthy();
    expectShut();
  });

  it("presents nothing as the user's choice before PM has read it", () => {
    show(null);
    expectShut();
    // A switch can only look "off"; its title says that isn't an answer.
    expect(move().getAttribute("title")).toBe("PM hasn't read this yet.");
    // And no readout or gate copy claims anything either.
    expect(screen.queryByText(/unavailable/)).toBeNull();
    expect(screen.queryByText(/Plugged in|On battery at/)).toBeNull();
  });
});

/** Moving as soon as it is unplugged, after the five seconds. */
const unplug = { threshold: ANY_CHARGE, wait: 5, return_at: 100 };

describe("the controls", () => {
  it("turns on as 'after 5 seconds', which is the yes for what is ticked", () => {
    show(status(power({ threshold: 0, roles: "both" })));
    expect(move().getAttribute("aria-checked")).toBe("false");
    expect(ticks()).toHaveLength(0);
    fireEvent.click(move());
    expect(setLocalPowerPolicy).toHaveBeenCalledWith({
      threshold: ANY_CHARGE,
      wait: 5,
      consent: "both",
    });
    // Optimistic until the next snapshot says otherwise.
    expect(soon().value).toBe("any:5");
  });

  it("says what moving costs before it is turned on", () => {
    const { container } = show(status(power({ threshold: 0 })));
    expect(container.textContent).toContain("leaves this computer");
    expect(container.textContent).toContain("billed to your OpenRouter key");
  });

  it("turns off as never", () => {
    show(status(power(unplug)));
    fireEvent.click(move());
    expect(setLocalPowerPolicy).toHaveBeenCalledWith({ threshold: 0 });
  });

  it("offers five seconds, at once, and the charges", () => {
    show(status(power(unplug)));
    expect(Array.from(soon().options).map((o) => o.textContent)).toEqual([
      "After 5 seconds",
      "At once",
      "Only at 80% charge or less",
      "Only at 60% charge or less",
      "Only at 40% charge or less",
      "Only at 20% charge or less",
    ]);
    fireEvent.change(soon(), { target: { value: "any:0" } });
    expect(setLocalPowerPolicy).toHaveBeenLastCalledWith({ threshold: ANY_CHARGE, wait: 0 });
    fireEvent.change(soon(), { target: { value: "40" } });
    expect(setLocalPowerPolicy).toHaveBeenLastCalledWith({ threshold: 40, wait: undefined });
  });

  it("shows a stored charge or wait that isn't on the list as itself", () => {
    show(status(power({ threshold: 65, return_at: 80 })));
    expect(soon().value).toBe("65");
    expect(soon().selectedOptions[0].textContent).toBe("Only at 65% charge or less");
    cleanup();
    show(status(power({ ...unplug, wait: 12 })));
    expect(soon().selectedOptions[0].textContent).toBe("After 12 seconds");
  });

  it("has a tick for chat, background work and the assistant, each its own yes", () => {
    show(status(power({ ...unplug, roles: "both" })));
    const [chat, background, assistant] = ticks();
    expect([chat.checked, background.checked, assistant.checked]).toEqual([true, true, false]);
    expect(assistant.closest("label")?.textContent).toContain(
      "It reads all of PM, so that goes to the cloud too.",
    );
    fireEvent.click(assistant);
    // The yes is for what was ticked just now, not for the two that were ticked before.
    expect(setLocalPowerPolicy).toHaveBeenCalledWith({
      roles: "both+assistant",
      consent: "assistant",
    });
    fireEvent.click(chat);
    expect(setLocalPowerPolicy).toHaveBeenLastCalledWith({
      roles: "background+assistant",
      consent: undefined,
    });
  });

  it("is off once nothing is left to move", () => {
    show(status(power({ ...unplug, roles: "chat" })));
    fireEvent.click(ticks()[0]);
    expect(setLocalPowerPolicy).toHaveBeenCalledWith({ threshold: 0 });
  });

  it("says beside a tick why it would move nothing here", () => {
    show(status(power({ ...unplug, any_cloud_key: true, chat: movable({ blocked: "no_key" }) })));
    expect(move().disabled).toBe(false);
    expect(ticks()[0].closest("label")?.textContent).toContain(
      "Chat uses your main OpenRouter key, and only a background key is set up",
    );
  });

  it("puts a rejected write back to the stored value and reports it", async () => {
    setLocalPowerPolicy.mockRejectedValueOnce(new Error("vault locked"));
    show(status(power()));
    fireEvent.change(soon(), { target: { value: "40" } });
    await waitFor(() => expect(onError).toHaveBeenCalledWith("Error: vault locked"));
    expect(soon().value).toBe("60");
  });

  it("takes a fresh snapshot as the truth over what it assumed", () => {
    const view = show(status(power()));
    fireEvent.change(soon(), { target: { value: "40" } });
    expect(soon().value).toBe("40");
    // The backend clamped or refused it quietly: the snapshot wins.
    view.rerender(
      <LocalAiPower
        status={status(power({ threshold: 30, return_at: 45 }))}
        configured
        anyLocalRoleWithModel
        onError={onError}
      />,
    );
    expect(soon().value).toBe("30");
  });
});

describe("what can be done right now", () => {
  const low = { source: "battery", state: "battery_low", percent: 50, consent: "both" } as const;
  const names = () =>
    ["Switch now", "Stay here", "Move back now", "Let it move again"].filter((name) =>
      screen.queryByRole("button", { name }),
    );

  it("offers to go or to stay while the count runs", () => {
    show(status(power({ ...unplug, ...low, state: "mains", moves_in: 4, moving: "both" })));
    expect(names()).toEqual(["Switch now", "Stay here"]);
    fireEvent.click(screen.getByRole("button", { name: "Switch now" }));
    expect(answerBatteryMove).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Stay here" }));
    expect(answerBatteryMove).toHaveBeenLastCalledWith(false);
  });

  it("offers the way back once something has moved", () => {
    show(status(power({ ...unplug, ...low, chat: movable({ route: "cloud" }) })));
    expect(names()).toEqual(["Move back now"]);
    fireEvent.click(screen.getByRole("button", { name: "Move back now" }));
    expect(answerBatteryMove).toHaveBeenCalledWith(false);
  });

  it("offers to let it move again after 'keep using local'", () => {
    show(status(power({ ...unplug, ...low, keep_local: true })));
    expect(names()).toEqual(["Let it move again"]);
    fireEvent.click(screen.getByRole("button", { name: "Let it move again" }));
    expect(keepLocalOnBattery).toHaveBeenCalledWith(false);
  });

  it("offers nothing while plugged in", () => {
    show(status(power({ ...unplug, consent: "both" })));
    expect(names()).toEqual([]);
  });
});

describe("the readout", () => {
  it("names what moved, what the move buys, and when it comes back", () => {
    show(
      status(
        power({
          source: "battery",
          state: "battery_low",
          percent: 50,
          consent: "both",
          chat: movable({ route: "cloud" }),
          background: movable({ route: "cloud" }),
        }),
      ),
    );
    const readout = screen.getByText(/going to the cloud/);
    expect(readout.textContent).toContain(REDUCES_POWER);
    expect(readout.textContent).toContain("climbs back to 75%");
  });

  it("asks inline when the question is waiting, with the three answers", () => {
    show(
      status(
        power({
          source: "battery",
          state: "battery_low",
          consent_needed: true,
          chat: movable({ route: "needs_consent" }),
          background: movable({ route: "needs_consent" }),
        }),
      ),
    );
    expect(screen.getByText(/waiting for your go-ahead/)).toBeTruthy();
    for (const name of [
      "Keep using local",
      "Use the cloud on battery",
      "Never switch on battery",
    ]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
  });

  it("offers to take consent back wherever the switch can't be used", () => {
    // Taking back permission for data to leave the machine is never something to go looking for.
    show(status(power({ consent: "background" })), { anyLocal: false });
    expect(
      screen.getByText("You've allowed PM to use the cloud on battery for background work."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(setLocalPowerPolicy).toHaveBeenCalledWith({ consent: "none" });
  });

  it("never says switching stops the battery draining", () => {
    // The card stays awake while the server holds a model, so the cloud route REDUCES power use;
    // it does not stop anything. Checked across every state the section words.
    const states: Array<[LocalLlmStatus | null, { configured?: boolean; anyLocal?: boolean }]> = [
      [null, { configured: false, anyLocal: false }],
      [null, {}],
      [status(power()), {}],
      [status(power({ threshold: 0 })), {}],
      [status(power({ has_battery: false })), {}],
      [
        status(
          power({
            chat: movable({ blocked: "no_key" }),
            background: movable({ blocked: "no_key" }),
            assistant: movable({ blocked: "no_key" }),
          }),
        ),
        {},
      ],
      [
        status(
          power({
            source: "battery",
            state: "battery_low",
            consent: "both",
            chat: movable({ route: "cloud" }),
          }),
          { chat_loaded: true },
        ),
        {},
      ],
      [
        status(
          power({
            source: "battery",
            state: "battery_low",
            consent_needed: true,
            chat: movable({ route: "needs_consent" }),
          }),
        ),
        {},
      ],
    ];
    for (const [s, opts] of states) {
      const { container } = show(s, opts);
      expect(container.textContent).not.toMatch(/stops? draining/i);
      cleanup();
    }
  });
});

describe("the question", () => {
  it("asks the consent question as the section, not as the app-wide strip", () => {
    show(
      status(
        power({
          source: "battery",
          state: "battery_low",
          consent_needed: true,
          chat: movable({ route: "needs_consent" }),
          background: movable({ route: "needs_consent" }),
        }),
      ),
    );
    expect(screen.getByText(/You can change any of this below\./)).toBeTruthy();
    expect(screen.queryByText(/in Settings → AI & Models → On battery/)).toBeNull();
  });
});

// Moved here from LocalAiLifecycle.test.tsx with the row, assertions intact.
const batteryRow = () =>
  screen.getByRole("combobox", { name: "On battery, hand the memory back" }) as HTMLSelectElement;

describe("On battery, hand the memory back (#432)", () => {
  /** Render the section with the release settings it reads, and wait for them to be asked for. */
  const loaded = async (
    over: Partial<LocalGpuResidency> = {},
    s: LocalLlmStatus | null = status(power()),
  ) => {
    localGpuResidency.mockResolvedValue(residency(over));
    const view = show(s);
    await waitFor(() => expect(localGpuResidency).toHaveBeenCalled());
    return view;
  };

  /** Wait for the stored value to land — the row is disabled until it has. */
  const settled = async () => {
    await waitFor(() => expect(batteryRow().disabled).toBe(false));
  };

  it("shrinks to the row rather than being cut off", async () => {
    await loaded();
    // WebKitGTK at the largest text in a wide face: the longest choice is wider than the row leaves, and
    // the shortened words would then count as sideways overflow without paint containment.
    expect(batteryRow().className).toContain("min-w-0 [contain:paint]");
  });

  it("writes only its own field", async () => {
    await loaded();
    await settled();
    fireEvent.change(batteryRow(), { target: { value: "5" } });
    // Positional, with the policy left alone: a battery change must not restate (and so risk
    // overwriting) the release policy it shares its storage with.
    expect(setLocalReleasePolicy).toHaveBeenCalledWith(null, undefined, 5);
    expect(
      await screen.findByText(/counting from no earlier than when you unplugged/),
    ).toBeTruthy();
  });

  it("shows nothing as stored until PM has read it", async () => {
    // A read that never answers: the row must not present "As set under …" as the user's choice.
    getLocalReleasePolicy.mockReturnValue(new Promise(() => {}));
    await loaded();
    expect(batteryRow().disabled).toBe(true);
    expect(batteryRow().value).toBe("");
  });

  it("names the policy it defers to by its section, not by a direction", async () => {
    await loaded();
    await settled();
    const zero = within(batteryRow()).getByRole("option", {
      name: `As set under ${sectionLabel("sec-localai-lifecycle")}`,
    });
    expect(zero.textContent).not.toMatch(/\b(above|below)\b/);
    expect(
      screen.getByText(/On battery, PM does whatever "Give the memory back" under/),
    ).toBeTruthy();
  });

  it("is off for a desktop, and says why", async () => {
    await loaded({}, status(power({ source: "ac", has_battery: false })));
    expect(
      await screen.findByText("PM didn't find a battery on this machine, so this never applies."),
    ).toBeTruthy();
    expect(batteryRow().disabled).toBe(true);
  });

  it("stays usable while the power readout isn't known, and on a laptop", async () => {
    // null is "not known to be a desktop", never "is a desktop".
    await loaded({}, null);
    await settled();
    cleanup();
    await loaded({}, status(power({ source: "ac", has_battery: true })));
    await settled();
  });

  it("is off when PM has no way to unload from the server", async () => {
    await loaded({ no_unload_route: true });
    // The limit is PM's: LM Studio can eject a model, PM just can't ask it to.
    expect(
      await screen.findByText(
        /PM can only unload a model through Ollama, so this can't do anything with your server/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/can't unload a model on request/)).toBeNull();
    expect(batteryRow().disabled).toBe(true);
  });

  it("is off until a server is connected", async () => {
    show(null, { configured: false, anyLocal: false });
    // Stored and read — the placeholder has gone — and still off: there is no server to hand memory
    // back from.
    await waitFor(() => expect(batteryRow().value).toBe("0"));
    expect(batteryRow().disabled).toBe(true);
  });

  it("shows the stored value", async () => {
    // The battery half of Model memory's "qualifies the chosen policy only when it is set".
    getLocalReleasePolicy.mockResolvedValue({
      policy: "server",
      idle_minutes: 5,
      battery_idle_minutes: 10,
    });
    await loaded();
    await waitFor(() => expect(batteryRow().value).toBe("10"));
  });

  it("shows a stored value that isn't on the list rather than snapping to a neighbour", async () => {
    getLocalReleasePolicy.mockResolvedValue({
      policy: "server",
      idle_minutes: 5,
      battery_idle_minutes: 7,
    });
    await loaded();
    await settled();
    expect(batteryRow().value).toBe("7");
  });

  it("puts a failed write back to what PM has stored, and says so", async () => {
    // This used to be swallowed: the picker kept showing a choice that was never saved, so the
    // setting quietly did not apply.
    await loaded();
    await settled();
    setLocalReleasePolicy.mockRejectedValueOnce(new Error("vault locked"));
    fireEvent.change(batteryRow(), { target: { value: "5" } });

    expect(
      await screen.findByText("Couldn't save that. This shows what PM has stored."),
    ).toBeTruthy();
    await waitFor(() => expect(batteryRow().value).toBe("0"));
    // Re-read, not guessed: once on mount, once after the failure.
    expect(getLocalReleasePolicy).toHaveBeenCalledTimes(2);

    // And it clears on the next change that does save.
    fireEvent.change(batteryRow(), { target: { value: "2" } });
    await waitFor(() =>
      expect(screen.queryByText("Couldn't save that. This shows what PM has stored.")).toBeNull(),
    );
  });

  it("shows nothing as stored when neither the save nor reading it back worked", async () => {
    // Leaving the unsaved choice on screen beside "this shows what PM has stored" would be a lie —
    // in either section. The two pickers live in two sections now, on the tab's one set of release
    // settings, so both are rendered here on one, the way the tab does.
    const ready = status(power());
    function Both() {
      const release = useReleaseSettings({ status: ready });
      return (
        <>
          <LocalAiPower
            status={ready}
            configured
            anyLocalRoleWithModel
            onError={onError}
            release={release}
          />
          <LocalAiLifecycle configured power={ready.power} release={release} />
        </>
      );
    }
    render(<Both />);
    await waitFor(() => expect(localGpuResidency).toHaveBeenCalled());
    await settled();
    setLocalReleasePolicy.mockRejectedValueOnce(new Error("vault locked"));
    getLocalReleasePolicy.mockRejectedValueOnce(new Error("vault locked"));
    fireEvent.change(batteryRow(), { target: { value: "5" } });
    expect(
      await screen.findByText("Couldn't save that, and PM couldn't read back what is stored."),
    ).toBeTruthy();
    expect(batteryRow().value).toBe("");
    expect(batteryRow().disabled).toBe(true);
    const policy = screen.getByRole("combobox", {
      name: "Give the memory back",
    }) as HTMLSelectElement;
    expect(policy.value).toBe("");
    expect(policy.disabled).toBe(true);
  });

  it("counts only a positive AC reading as a desktop", async () => {
    // A wedged read is an Unknown sample; it isn't evidence that the battery has gone.
    await loaded({}, status(power({ source: "unknown", has_battery: false })));
    await settled();
    expect(
      screen.queryByText("PM didn't find a battery on this machine, so this never applies."),
    ).toBeNull();
  });
});
