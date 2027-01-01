// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings → Voice: what each button asks for, that it follows a job to its end, and what a try is said to
// have come to.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  voiceStatus: vi.fn(),
  installVoice: vi.fn(),
  removeVoice: vi.fn(),
  tryVoice: vi.fn(),
  stopVoice: vi.fn(),
  setVoiceModel: vi.fn(),
  setVoiceLanguage: vi.fn(),
  setVoiceBy: vi.fn(),
  setVoiceCloudModel: vi.fn(),
  setVoiceTidy: vi.fn(),
  voiceTidiedBy: vi.fn(),
  voiceCloudModels: vi.fn(),
  voiceKey: vi.fn(),
  saveVoiceKey: vi.fn(),
  clearVoiceKey: vi.fn(),
  setDailyLimit: vi.fn(),
  // PM's own voice: VoiceAloud.test.tsx.
  talkOn: () => Promise.resolve(false),
  voiceInputOn: () => Promise.resolve(true),
  onModsChanged: () => Promise.resolve(() => {}),
  onVoiceInputChanged: () => Promise.resolve(() => {}),
}));
vi.mock("../../lib/ipc", () => ipc);
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import type {
  VoiceCloudModel,
  VoiceJob,
  VoiceKeyState,
  VoiceModel,
  VoiceStatus,
  VoiceTrial,
} from "../../lib/types";
import { KeptAnswers } from "../../lib/kept";
import { figures } from "./VoiceHere";
import { VoiceSettings } from "./VoiceSettings";

const MB = 1024 * 1024;
const model: VoiceModel = {
  id: "m-1",
  name: "Nemotron 3.5",
  maker: "NVIDIA",
  about: "Words appear quickly.",
  page: "https://example.com/model",
  licence: { name: "OpenMDW 1.1", url: "https://example.com/l", open: true, summary: "Open." },
  memoryMb: 1000,
  detectsLanguage: true,
  languages: [
    { code: "en-GB", name: "English (UK)", rough: false },
    { code: "pl-PL", name: "Polish", rough: true },
  ],
  bytes: 650 * MB,
  here: 0,
  whole: false,
};
const nothing: VoiceStatus = {
  models: [model],
  model: "m-1",
  voices: [],
  aloud: {
    by: "here",
    sounds: {},
    openrouter: null,
    elevenlabs: null,
    speed: 1,
    patience: "normal",
    headphones: false,
  },
  speakers: { ...model, id: "s-1", name: "Nemotron 3 Diarization" },
  ownVoice: { ...model, id: "o-1", name: "CAM++" },
  knowsVoice: false,
  onlyMe: false,
  learns: true,
  learned: 0,
  language: "auto",
  by: "here",
  cloudModel: null,
  tidy: false,
  ready: false,
  job: null,
  trouble: null,
  troubleWith: null,
  trial: null,
};
const here: VoiceStatus = {
  ...nothing,
  ready: true,
  models: [{ ...model, here: model.bytes, whole: true }],
};
const job = (over: Partial<VoiceJob>): VoiceJob => ({
  kind: "install",
  model: "m-1",
  phase: "model",
  here: 0,
  of: 0,
  heard: "",
  stopping: false,
  ...over,
});
const trial: VoiceTrial = {
  model: "m-1",
  day: "2020-03-04",
  verdict: "keeps_up",
  loadMs: 2000,
  firstWordMs: 840,
  delayMs: 100,
  longestDelayMs: 249,
  busyPercent: 40,
  coresTenths: 11,
  memoryBytes: 1024 * MB,
  wordsWrong: 1,
  words: 32,
  rewrites: 0,
};

const noKey: VoiceKeyState = {
  key: "absent",
  limit: {
    limit_usd: null,
    spent_today_usd: 0,
    unpriced_today: 0,
    reached: false,
    unreadable: false,
    resumes_at: "2020-03-05T00:00:00Z",
    free_key: false,
    suggested_usd: 5,
  },
};
const aKey: VoiceKeyState = { ...noKey, key: "present" };

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
/** A choice of who writes down what is said, and not of who reads aloud. */
const who = (name: RegExp) =>
  within(
    screen.getByRole("group", { name: "Who writes down what you say" }),
  ).getByLabelText<HTMLInputElement>(name);
const press = (name: string) => act(async () => void fireEvent.click(button(name)));
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const words = () => document.body.textContent!.replace(/\s+/g, " ");
const open = async (status: VoiceStatus) => {
  ipc.voiceStatus.mockResolvedValue(status);
  render(<VoiceSettings />);
  await act(async () => {});
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  ipc.voiceKey.mockResolvedValue(noKey);
  ipc.voiceTidiedBy.mockResolvedValue(null);
});

describe("tidying up what was said", () => {
  const name = /Take out/;
  const toggle = () => screen.getByRole("switch", { name }) as HTMLButtonElement;

  const by = { model: "gemma", sentTo: null, insteadOf: null, onBattery: false };

  it("is off, and says which model would do it and who reads the words", async () => {
    ipc.voiceTidiedBy.mockResolvedValue({ ...by, model: "Haiku", sentTo: "Anthropic" });
    ipc.setVoiceTidy.mockResolvedValue({ ...here, tidy: true });
    await open(here);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(words()).toContain("Your Background model “Haiku” tidies up what you said.");
    expect(words()).toContain("Your words go to Anthropic for that.");
    await act(async () => void fireEvent.click(toggle()));
    expect(ipc.setVoiceTidy).toHaveBeenCalledWith(true);
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });

  it("says so when the words stay on this computer", async () => {
    ipc.voiceTidiedBy.mockResolvedValue(by);
    await open(here);
    expect(words()).toContain("“gemma” tidies up what you said. Your words stay on this computer.");
    expect(words()).not.toContain("Your words go to");
  });

  it("names the backup and whose place it takes", async () => {
    const auto = { model: "openrouter/auto", sentTo: "OpenRouter", insteadOf: "gemma" };
    ipc.voiceTidiedBy.mockResolvedValue({ ...auto, onBattery: false });
    await open(here);
    expect(words()).toContain(
      "Your Background model “gemma” can’t be asked right now, so your backup “OpenRouter’s automatic choice” tidies up what you said. Your words go to OpenRouter for that.",
    );
    cleanup();
    ipc.voiceTidiedBy.mockResolvedValue({ ...auto, onBattery: true });
    await open(here);
    expect(words()).toContain("“gemma” rests while this computer runs on battery");
  });

  it("can be turned on while the model for it rests", async () => {
    ipc.voiceTidiedBy.mockResolvedValue({ ...by, model: null });
    await open(here);
    expect(words()).toContain("Your Background model can’t be asked right now.");
    expect(toggle().disabled).toBe(false);
  });

  it("needs a Background model, but can always be turned off", async () => {
    await open(here);
    expect(words()).toContain("Needs a Background model");
    expect(toggle().disabled).toBe(true);
    cleanup();
    await open({ ...here, tidy: true });
    expect(toggle().disabled).toBe(false);
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Settings → Voice", () => {
  it("downloads only on the press, and says how much that is", async () => {
    await open(nothing);
    expect(words()).toContain("By NVIDIA, 650 MB to download");
    expect(button("Try it").disabled).toBe(true);
    expect(words()).toContain("Download the model first.");
    await wait(5000);
    expect(ipc.installVoice).not.toHaveBeenCalled();
    // With nothing running it asks once and leaves it at that.
    expect(ipc.voiceStatus).toHaveBeenCalledTimes(1);

    ipc.installVoice.mockResolvedValue({ ...nothing, job: job({ phase: "engine" }) });
    await press("Download Nemotron 3.5");
    expect(ipc.installVoice).toHaveBeenCalledWith("m-1");
    expect(words()).toContain("Setting up the speech engine");
  });

  it("follows a download to its end", async () => {
    await open({ ...nothing, job: job({ here: 65 * MB, of: 650 * MB }) });
    expect(words()).toContain("Downloading the model · 10%");
    ipc.voiceStatus.mockRejectedValueOnce("busy");
    await wait(500);
    expect(words()).toContain("Downloading the model · 10%");
    ipc.voiceStatus.mockResolvedValue(here);
    await wait(500);
    expect(words()).toContain("On this computer, 650 MB");
    expect(button("Try it").disabled).toBe(false);
    const asked = ipc.voiceStatus.mock.calls.length;
    await wait(5000);
    expect(ipc.voiceStatus).toHaveBeenCalledTimes(asked);
  });

  it("can stop, and goes on from what has come", async () => {
    await open({ ...nothing, job: job({ here: 1, of: 2 }) });
    ipc.stopVoice.mockResolvedValue({ ...nothing, job: job({ stopping: true }) });
    await press("Stop");
    expect(button("Stopping…").disabled).toBe(true);
    ipc.voiceStatus.mockResolvedValue({
      ...nothing,
      models: [{ ...model, here: 130 * MB }],
    });
    await wait(500);
    expect(words()).toContain("130 MB of 650 MB has come");
    ipc.installVoice.mockResolvedValue(nothing);
    await press("Go on downloading Nemotron 3.5");
    expect(ipc.installVoice).toHaveBeenCalledWith("m-1");
  });

  it("offers to finish when the model is here and the engine isn't", async () => {
    await open({ ...here, ready: false });
    expect(button("Download Nemotron 3.5").disabled).toBe(false);
    expect(button("Try it").disabled).toBe(true);
  });

  it("asks before it removes anything", async () => {
    await open(here);
    await press("Remove Nemotron 3.5");
    expect(ipc.removeVoice).not.toHaveBeenCalled();
    const asks = within(screen.getByRole("dialog"));
    expect(asks.getByText(/It frees 650 MB/)).toBeTruthy();
    ipc.removeVoice.mockResolvedValue(nothing);
    await act(async () => void fireEvent.click(asks.getByRole("button", { name: "Remove" })));
    expect(ipc.removeVoice).toHaveBeenCalledWith("m-1");
    expect(words()).toContain("to download");
  });

  it("shows a try's words as they come, then what it came to", async () => {
    await open(here);
    ipc.tryVoice.mockResolvedValue({
      ...here,
      job: job({ kind: "try", phase: "listening", here: 1, of: 4, heard: "The tribal" }),
    });
    await press("Try it");
    expect(screen.getByTestId("voice-heard").textContent).toBe("The tribal");
    expect(words()).toContain("Listening to the recording · 25%");
    // The model's own row isn't what is busy.
    expect(button("Remove Nemotron 3.5").disabled).toBe(true);
    ipc.voiceStatus.mockResolvedValue({ ...here, trial });
    await wait(200);
    expect(screen.queryByTestId("voice-heard")).toBeNull();
    expect(words()).toContain("This computer keeps up.");
    expect(button("Try again")).toBeTruthy();
  });

  it.each([
    ["barely", "only just keeps up"],
    ["too_slow", "too slow for this model"],
    ["wrong_words", "The words came out wrong"],
  ] as const)("says a try that went %s plainly", async (verdict, says) => {
    await open({ ...here, trial: { ...trial, verdict } });
    expect(words()).toContain(says);
  });

  it("names the figures, and leaves out what the system doesn't say", () => {
    expect(figures(trial)).toBe(
      "04-03-2020 · first word after 0.8 s · at most 0.2 s behind · 1.1 processor cores · " +
        "1.0 GB of memory · 1 of 32 words wrong",
    );
    expect(figures({ ...trial, firstWordMs: null, memoryBytes: null })).toBe(
      "04-03-2020 · at most 0.2 s behind · 1.1 processor cores · 1 of 32 words wrong",
    );
  });

  it("offers the languages by how well they work, and keeps the choice", async () => {
    await open(nothing);
    const language = screen.getByRole("combobox", { name: "Language" }) as HTMLSelectElement;
    expect(language.value).toBe("auto");
    expect([...language.querySelectorAll("optgroup")].map((g) => g.label)).toEqual([
      "Accurate",
      "Less accurate",
    ]);
    ipc.setVoiceLanguage.mockResolvedValue({ ...nothing, language: "pl-PL" });
    await act(async () => void fireEvent.change(language, { target: { value: "pl-PL" } }));
    expect(ipc.setVoiceLanguage).toHaveBeenCalledWith("pl-PL");
    expect(language.value).toBe("pl-PL");
  });

  it("offers the models that are here, right under this computer", async () => {
    const second = { ...model, id: "m-2", name: "Small", here: model.bytes, whole: true };
    const missing = { ...model, id: "m-3", name: "Missing" };
    await open({ ...here, models: [...here.models, second, missing] });
    const list = within(screen.getByRole("radiogroup", { name: "Speech model on this computer" }));
    const of = (name: string) => list.getByRole<HTMLInputElement>("radio", { name });
    expect([of("Nemotron 3.5").checked, of("Small").checked]).toEqual([true, false]);
    // One that isn't here needs its download first.
    expect([of("Small").disabled, of("Missing").disabled]).toEqual([false, true]);
    ipc.setVoiceModel.mockResolvedValue(here);
    await act(async () => void fireEvent.click(of("Small")));
    expect(ipc.setVoiceModel).toHaveBeenCalledWith("m-2");
  });

  it("puts the models away while a company does it, but for a download that runs", async () => {
    const list = () => screen.queryByRole("radiogroup", { name: "Speech model on this computer" });
    await open({ ...here, by: "openai" });
    expect(list()).toBeNull();
    expect(words()).toContain("Nemotron 3.5 is still here, 650 MB.");
    cleanup();
    await open({ ...nothing, by: "openai" });
    expect(words()).not.toContain("still here");
    cleanup();
    await open({ ...nothing, by: "openai", job: job({ here: 1, of: 2 }) });
    expect(list()).toBeTruthy();
    expect(button("Stop")).toBeTruthy();
  });

  it("names a model that knows the chosen language better, and says what each is for", async () => {
    const second: VoiceModel = {
      ...model,
      id: "m-2",
      name: "Small",
      about: "Best at Polish.",
      languages: [{ code: "pl-PL", name: "Polish", rough: false }],
    };
    const both = { ...here, models: [...here.models, second], language: "pl-PL" };
    await open(both);
    expect(screen.getByText(/^Small writes this language down more accurately/)).toBeTruthy();
    expect(screen.getByText("Best at Polish.")).toBeTruthy();
    for (const other of [{ language: "auto" }, { language: "en-GB" }, { model: "m-2" }]) {
      cleanup();
      await open({ ...both, ...other });
      expect(screen.queryByText(/more accurately/)).toBeNull();
    }
  });

  it("says what went wrong, from the job and from a press", async () => {
    await open({ ...nothing, trouble: "Hugging Face is busy.", troubleWith: "m-1" });
    expect(screen.getByRole("alert").textContent).toBe("Hugging Face is busy.");
    ipc.installVoice.mockRejectedValue("The speech engine is already busy.");
    await press("Download Nemotron 3.5");
    expect(screen.getByRole("alert").textContent).toBe("The speech engine is already busy.");
  });

  it("leaves to Meetings what went wrong there, and says what it waits for", async () => {
    const { id } = nothing.speakers;
    await open({
      ...nothing,
      job: job({ model: id }),
      trouble: "The disk is full.",
      troubleWith: id,
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(words()).toContain("PM is busy with the model that tells voices apart in Meetings.");
  });

  it("takes no other choice until PM has the last one", async () => {
    await open({ ...nothing, by: "openai" });
    let done: (s: VoiceStatus) => void = () => {};
    ipc.setVoiceBy.mockReturnValue(new Promise((r) => (done = r)));
    const here = () => who(/^This computer/);
    await act(async () => void fireEvent.click(here()));
    expect(ipc.setVoiceBy).toHaveBeenCalledWith("here");
    expect(here().disabled).toBe(true);
    await act(async () => done(nothing));
    expect([here().disabled, here().checked]).toEqual([false, true]);
  });

  it("sends speech to a company only after a yes that says so", async () => {
    await open(nothing);
    expect(who(/^This computer/).checked).toBe(true);
    await act(async () => void fireEvent.click(who(/^OpenAI/)));
    expect(ipc.setVoiceBy).not.toHaveBeenCalled();
    expect(words()).toContain("leave this computer: they go to OpenAI while you speak");
    ipc.setVoiceBy.mockResolvedValue({ ...nothing, by: "openai" });
    await press("Send it there");
    expect(ipc.setVoiceBy).toHaveBeenCalledWith("openai");
    expect(who(/^OpenAI/).checked).toBe(true);
    // Back again needs no question.
    ipc.setVoiceBy.mockResolvedValue(nothing);
    await act(async () => void fireEvent.click(who(/^This computer/)));
    expect(ipc.setVoiceBy).toHaveBeenLastCalledWith("here");
  });

  it("stays on this computer when there is no key", async () => {
    await open(nothing);
    await act(async () => void fireEvent.click(who(/^OpenRouter/)));
    ipc.setVoiceBy.mockRejectedValue("PM has no key for OpenRouter.");
    await press("Send it there");
    expect(screen.getByRole("alert").textContent).toBe("PM has no key for OpenRouter.");
    expect(who(/^This computer/).checked).toBe(true);
  });

  it("asks for ElevenLabs' key first, and then the same question as for the others", async () => {
    await open(nothing);
    const field = () => screen.queryByLabelText<HTMLInputElement>("ElevenLabs API key");
    expect(field()).toBeNull();
    await act(async () => void fireEvent.click(who(/^ElevenLabs/)));
    expect(document.activeElement).toBe(field());
    expect([screen.queryByRole("dialog"), ipc.setVoiceBy.mock.calls.length]).toEqual([null, 0]);
    // It shows as the one that was pressed, and says who it is until there is a key.
    const isOn = (name: RegExp) => who(name).checked;
    expect([isOn(/^ElevenLabs\s*Your/), isOn(/^This computer/)]).toEqual([true, false]);
    expect(words()).toContain("Until then, this computer writes down what you say.");
    await act(async () => void fireEvent.click(who(/^This computer/)));
    expect([field(), isOn(/^This computer/), ipc.setVoiceBy.mock.calls.length]).toEqual([
      null,
      true,
      0,
    ]);
    await act(async () => void fireEvent.click(who(/^ElevenLabs/)));

    // A key that was refused stays in the field.
    ipc.saveVoiceKey.mockRejectedValueOnce("Not saved. ElevenLabs doesn't accept your key.");
    fireEvent.change(field()!, { target: { value: " sk_made-up " } });
    await press("Save key");
    expect(ipc.saveVoiceKey).toHaveBeenCalledWith("sk_made-up");
    expect(screen.getByRole("alert").textContent).toContain("Not saved.");
    expect(field()!.value).toBe(" sk_made-up ");
    expect(screen.queryByRole("dialog")).toBeNull();

    ipc.saveVoiceKey.mockResolvedValue(undefined);
    ipc.voiceKey.mockResolvedValue(aKey);
    await press("Save key");
    expect(field()!.value).toBe("");
    expect(words()).toContain("may train its models on them, unless you turn that off");
    ipc.setVoiceBy.mockResolvedValue({ ...nothing, by: "elevenlabs" });
    await press("Send it there");
    expect(ipc.setVoiceBy).toHaveBeenCalledWith("elevenlabs");
    expect(screen.getByLabelText<HTMLInputElement>(/^ElevenLabs\s*Your/).checked).toBe(true);
  });

  it("asks when the keychain says late that there is a key", async () => {
    let tell!: (key: VoiceKeyState) => void;
    ipc.voiceKey.mockReturnValue(new Promise((done) => (tell = done)));
    await open(here);
    await act(async () => void fireEvent.click(screen.getByLabelText(/^ElevenLabs\s*Your/)));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => tell(aKey));
    expect(screen.getByRole("dialog").textContent).toContain("Send your voice to ElevenLabs?");
    expect(words()).not.toContain("Save a key below");
    await press("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(who(/^This computer/).checked).toBe(true);
  });

  it("doesn't ask about ElevenLabs once the user went back while its key was looked at", async () => {
    let saved!: () => void;
    ipc.saveVoiceKey.mockReturnValue(new Promise<void>((done) => (saved = done)));
    await open(here);
    await act(async () => void fireEvent.click(screen.getByLabelText(/^ElevenLabs\s*Your/)));
    fireEvent.change(screen.getByLabelText(/ElevenLabs API key/), { target: { value: "sk_1" } });
    await press("Save key");
    await act(async () => void fireEvent.click(who(/^This computer/)));
    ipc.voiceKey.mockResolvedValue(aKey);
    await act(async () => saved());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(who(/^This computer/).checked).toBe(true);
  });

  it("is back on this computer when ElevenLabs' key goes", async () => {
    ipc.voiceKey.mockResolvedValue(aKey);
    await open({ ...nothing, by: "elevenlabs" });
    expect(screen.getByTestId("daily-limit-elevenlabs")).toBeTruthy();
    ipc.clearVoiceKey.mockResolvedValue(nothing);
    ipc.voiceKey.mockResolvedValue(noKey);
    await press("Remove ElevenLabs key");
    expect(who(/^This computer/).checked).toBe(true);
    expect(screen.queryByTestId("daily-limit-elevenlabs")).toBeNull();
    // The field stays for this visit: the focus is in it, and beside it is that the key is gone.
    expect(document.activeElement).toBe(screen.getByLabelText("ElevenLabs API key"));
    expect(screen.getByText("Key removed").getAttribute("role")).toBe("status");
    cleanup();
    await open(nothing);
    expect(screen.queryByLabelText("ElevenLabs API key")).toBeNull();
  });

  describe("with OpenRouter", () => {
    const by = { ...nothing, by: "openrouter" as const, cloudModel: "a/one" };
    const of = (id: string, over: Partial<VoiceCloudModel> = {}): VoiceCloudModel => ({
      id,
      name: id.toUpperCase(),
      maker: null,
      usdPerHour: null,
      ends: null,
      ...over,
    });
    const radios = () =>
      within(screen.getByRole("radiogroup", { name: "OpenRouter’s speech models" }))
        .getAllByRole<HTMLInputElement>("radio")
        .map((r) => r.value);
    const radio = (id: string) => document.getElementById(`voice-cloud-model-${id}`)!;

    it("says who made each model, what an hour costs and what it is good at", async () => {
      ipc.voiceCloudModels.mockResolvedValue([
        of("m/mai-transcribe-2.5", { name: "MAI", maker: "Microsoft", usdPerHour: 0.1 }),
        of("a/one", { ends: "2030-02-26" }),
      ]);
      await open(by);
      expect(words()).toContain("MAIPM’s choice");
      expect(words()).toContain("By Microsoft · $0.10 for an hour of speech");
      expect(words()).toContain("Among the most accurate in English.");
      expect(words()).toContain("until 26-02-2030");
      ipc.setVoiceCloudModel.mockResolvedValue({ ...by, cloudModel: "m/mai-transcribe-2.5" });
      await act(async () => void fireEvent.click(radio("m/mai-transcribe-2.5")));
      expect(ipc.setVoiceCloudModel).toHaveBeenCalledWith("m/mai-transcribe-2.5");
      expect((radio("m/mai-transcribe-2.5") as HTMLInputElement).checked).toBe(true);
    });

    it("shows a few, and always the one in use, until all are asked for", async () => {
      const ids = ["b/1", "b/2", "b/3", "b/4", "b/5", "a/one", "b/6"];
      ipc.voiceCloudModels.mockResolvedValue(ids.map((id) => of(id)));
      await open(by);
      expect(radios()).toEqual(["a/one", "b/1", "b/2", "b/3", "b/4"]);
      await press("Show all 7 models");
      expect(radios()).toEqual(ids);
    });

    it("keeps the chosen one when the list fails or no longer has it", async () => {
      ipc.voiceCloudModels.mockRejectedValueOnce("The list didn't come.");
      await open(by);
      expect(screen.getByRole("alert").textContent).toContain("The list didn't come.");
      expect(radios()).toEqual(["a/one"]);
      ipc.voiceCloudModels.mockResolvedValue([of("a/two")]);
      await press("Try again");
      expect(radios()).toEqual(["a/one", "a/two"]);
      expect(words()).toContain("OpenRouter no longer offers it.");
    });
  });
});

// Opening the page used to show nothing at all until PM had answered.
describe("Settings → Voice, while PM hasn't answered", () => {
  it("has its headings at once, not an empty page", () => {
    ipc.voiceStatus.mockReturnValue(new Promise(() => {}));
    const { container } = render(<VoiceSettings />);
    expect(container.querySelectorAll("[data-settings-section]").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("heading").length).toBeGreaterThan(0);
  });

  it("shows what it showed before when it is opened again, and asks again", async () => {
    const kept = new Map<string, unknown>();
    const page = () => (
      <KeptAnswers value={kept}>
        <VoiceSettings />
      </KeptAnswers>
    );
    ipc.voiceStatus.mockResolvedValue(here);
    const first = render(page());
    await act(async () => {});
    const names = screen.getAllByRole("heading").map((h) => h.textContent);
    first.unmount();
    ipc.voiceStatus.mockClear();
    ipc.voiceStatus.mockReturnValue(new Promise(() => {}));
    render(page());
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual(names);
    expect(screen.getByText("Nemotron 3.5")).toBeTruthy();
    expect(ipc.voiceStatus).toHaveBeenCalled();
  });
});
