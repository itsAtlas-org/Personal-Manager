// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's own voice in Settings → Voice: a company reads the answers only after a yes that says what they can
// hold, the voice for the user's language is the one to download, and what is chosen can be heard.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  voiceStatus: vi.fn(),
  installVoice: vi.fn(),
  removeVoice: vi.fn(),
  stopVoice: vi.fn(),
  voiceTidiedBy: vi.fn(),
  voiceCloudModels: vi.fn(),
  voiceKey: vi.fn(),
  saveVoiceKey: vi.fn(),
  clearVoiceKey: vi.fn(),
  setDailyLimit: vi.fn(),
  setVoiceBy: vi.fn(),
  setVoiceAloud: vi.fn(),
  voiceOnlineVoices: vi.fn(),
  voiceLibrary: vi.fn(),
  addLibraryVoice: vi.fn(),
  hearVoice: vi.fn(),
  hushSpeaking: vi.fn(),
  talkOn: vi.fn(),
  voiceInputOn: vi.fn(),
  onModsChanged: () => Promise.resolve(() => {}),
  onVoiceInputChanged: () => Promise.resolve(() => {}),
}));
vi.mock("../../lib/ipc", () => ipc);
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import type {
  SpeakingEvent,
  VoiceAloud,
  VoiceModel,
  VoiceOnline,
  VoiceOnlineModel,
  VoicePack,
  VoiceStatus,
} from "../../lib/types";
import { VoiceSettings } from "./VoiceSettings";

const MB = 1024 * 1024;
const weights = {
  maker: "Somebody",
  page: "https://example.com/voice",
  licence: { name: "MIT", url: "https://example.com/l", open: true, summary: "Open." },
  about: "Clear voices.",
  here: 0,
  whole: false,
};
const model: VoiceModel = {
  ...weights,
  id: "m-1",
  name: "Nemotron 3.5",
  memoryMb: 1000,
  detectsLanguage: true,
  languages: [{ code: "en-GB", name: "English (UK)", rough: false }],
  bytes: 650 * MB,
};
const many: VoicePack = {
  ...weights,
  id: "v-many",
  name: "Many tongues",
  bytes: 145 * MB,
  memoryMb: 200,
  languages: ["en", "de", "hi"],
  sounds: [
    { id: 0, woman: true },
    { id: 1, woman: true },
    { id: 5, woman: false },
  ],
};
const chinese: VoicePack = { ...many, id: "v-zh", name: "Chinese", languages: ["zh"] };
const aloud: VoiceAloud = {
  by: "here",
  sounds: { "v-many": 0, "v-zh": 0 },
  openrouter: null,
  elevenlabs: null,
  speed: 1,
  patience: "normal",
  headphones: false,
};
const nothing: VoiceStatus = {
  models: [model],
  model: "m-1",
  voices: [chinese, many],
  aloud,
  speakers: { ...model, id: "s-1" },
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
const whole = (v: VoicePack) => ({ ...v, here: v.bytes, whole: true });
const here: VoiceStatus = { ...nothing, voices: [chinese, whole(many)] };
const voice = (id: string, name: string, over: Partial<VoiceOnline> = {}): VoiceOnline => ({
  id,
  name,
  languages: ["en"],
  gender: null,
  age: null,
  accent: null,
  style: null,
  goodFor: null,
  about: null,
  recording: null,
  owner: null,
  ...over,
});
const hans = voice("hans", "Hans", { languages: ["de"] });
const online = (over: Partial<VoiceOnlineModel>): VoiceOnlineModel => ({
  id: "flash",
  name: "Flash",
  maker: "Google",
  voices: [hans, voice("ann", "Ann")],
  languages: ["de", "en"],
  speeds: [0.7, 1.2],
  usdPerThousand: 0.01,
  ends: null,
  ...over,
});
const ann = {
  model: "flash",
  voice: "ann",
  name: "Ann",
  usdPerThousand: 0.01,
  speeds: [0.7, 1.2] as [number, number],
};
const byOpenRouter: VoiceStatus = {
  ...here,
  aloud: { ...aloud, by: "openrouter", openrouter: ann },
};
const limit = {
  limit_usd: null,
  spent_today_usd: 0,
  unpriced_today: 0,
  reached: false,
  unreadable: false,
  resumes_at: "2020-03-05T00:00:00Z",
  free_key: false,
  suggested_usd: 5,
};

const section = () => document.getElementById("sec-voice-aloud")!;
const part = () => within(section());
const words = () => section().textContent!.replace(/\s+/g, " ");
const click = (e: HTMLElement) => act(async () => void fireEvent.click(e));
const press = (name: string) => click(part().getByRole("button", { name }));
const who = (name: RegExp) => part().getByRole<HTMLInputElement>("radio", { name });
const choose = (name: string, value: string) =>
  act(
    async () =>
      void fireEvent.change(part().getByRole("combobox", { name }), { target: { value } }),
  );
const answer = (name: string) =>
  click(within(screen.getByRole("dialog")).getByRole("button", { name }));
/** The names of the voices in ElevenLabs' library. */
const shared = () =>
  within(part().getByRole("group", { name: "Voices" }))
    .queryAllByRole("button", { name: /^(Use |In use)/ })
    .map((b) => b.getAttribute("aria-label") ?? "In use");
/** The names of the voices to choose from. */
const voices = () =>
  within(part().getByRole("radiogroup", { name: "Voices" }))
    .queryAllByRole<HTMLInputElement>("radio")
    .map((radio) => radio.labels![0]!.textContent);
const open = async (status: VoiceStatus) => {
  ipc.voiceStatus.mockResolvedValue(status);
  render(<VoiceSettings />);
  await act(async () => {});
};

beforeEach(() => {
  vi.resetAllMocks();
  ipc.voiceKey.mockResolvedValue({ key: "absent", limit });
  ipc.voiceTidiedBy.mockResolvedValue(null);
  ipc.talkOn.mockResolvedValue(true);
  ipc.voiceInputOn.mockResolvedValue(true);
  ipc.hushSpeaking.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("PM's voice on this computer", () => {
  it("names the one for the user's language, and can't be heard before it is here", async () => {
    await open(nothing);
    expect(who(/^This computer/).checked).toBe(true);
    const rows = words();
    expect(rows.match(/For your language/g)).toHaveLength(1);
    expect(rows.indexOf("Many tongues")).toBeLessThan(rows.indexOf("For your language"));
    expect(part().getByRole<HTMLButtonElement>("button", { name: "Hear it" }).disabled).toBe(true);
    ipc.installVoice.mockResolvedValue(nothing);
    await press("Download Many tongues");
    expect(ipc.installVoice).toHaveBeenCalledWith("v-many");
  });

  it("has the sounds of a voice that is here, and keeps the one that is chosen", async () => {
    await open(here);
    const sound = part().getByRole<HTMLSelectElement>("combobox", { name: "Sounds like" });
    expect([...sound.options].map((o) => o.text)).toEqual(["Woman 1", "Woman 2", "Man 1"]);
    ipc.setVoiceAloud.mockResolvedValue(here);
    await choose("Sounds like", "5");
    expect(ipc.setVoiceAloud).toHaveBeenCalledWith({ sound: ["v-many", 5] });
  });

  it("asks before it removes a voice", async () => {
    await open(here);
    await press("Remove Many tongues");
    expect(ipc.removeVoice).not.toHaveBeenCalled();
    ipc.removeVoice.mockResolvedValue(nothing);
    await answer("Remove");
    expect(ipc.removeVoice).toHaveBeenCalledWith("v-many");
  });

  it("says where a talk begins, or what is missing for one", async () => {
    await open(here);
    expect(words()).toContain("Press the live talk icon beside the box on Focus");
    cleanup();
    ipc.talkOn.mockResolvedValue(false);
    await open(here);
    expect(words()).toContain("which is off");
    cleanup();
    // Meetings has this page too.
    ipc.voiceInputOn.mockResolvedValue(false);
    await open(here);
    expect(words()).toContain("needs the Voice mod");
  });
});

describe("a company reads the answers", () => {
  it("only after a yes that says what they can hold, with a voice of the user's language", async () => {
    await open(here);
    await click(who(/^OpenRouter/));
    expect(screen.getByRole("dialog").textContent).toContain("such as your mail and your calendar");
    expect(ipc.voiceOnlineVoices).not.toHaveBeenCalled();
    await answer("Cancel");
    expect(ipc.setVoiceAloud).not.toHaveBeenCalled();
    expect(who(/^This computer/).checked).toBe(true);

    ipc.voiceOnlineVoices.mockResolvedValue([online({ id: "mute", voices: [] }), online({})]);
    ipc.setVoiceAloud.mockResolvedValue(byOpenRouter);
    await click(who(/^OpenRouter/));
    await answer("Send them there");
    expect(ipc.setVoiceAloud).toHaveBeenCalledWith({ by: "openrouter", openrouter: ann });
    expect(who(/^OpenRouter/).checked).toBe(true);
  });

  it("takes the voice that was chosen there before", async () => {
    await open({ ...here, aloud: { ...aloud, openrouter: ann } });
    ipc.voiceOnlineVoices.mockResolvedValue([online({})]);
    ipc.setVoiceAloud.mockResolvedValue(byOpenRouter);
    await click(who(/^OpenRouter/));
    await answer("Send them there");
    expect(ipc.setVoiceAloud).toHaveBeenCalledWith({ by: "openrouter" });
  });

  it("stays here when the company's list doesn't come, and says why", async () => {
    await open(here);
    ipc.voiceOnlineVoices.mockRejectedValue("OpenRouter can't be reached.");
    await click(who(/^OpenRouter/));
    await answer("Send them there");
    expect(ipc.setVoiceAloud).not.toHaveBeenCalled();
    // Beside the choice, and not at the top of the page.
    expect(part().getByText("OpenRouter can't be reached.")).toBeTruthy();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(who(/^This computer/).checked).toBe(true);
  });

  it("is where it says that a voice couldn't be downloaded", async () => {
    await open({ ...nothing, trouble: "The disk is full.", troubleWith: "v-many" });
    expect(part().getByText("The disk is full.")).toBeTruthy();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("keeps up with what OpenRouter asks for the voice, and asks only once", async () => {
    ipc.voiceOnlineVoices.mockResolvedValue([online({ usdPerThousand: 0.04 })]);
    // It couldn't be kept.
    ipc.setVoiceAloud.mockResolvedValue(byOpenRouter);
    await open(byOpenRouter);
    expect(ipc.setVoiceAloud).toHaveBeenCalledExactlyOnceWith({
      openrouter: { ...ann, usdPerThousand: 0.04 },
    });
  });

  it("keeps the price it has where OpenRouter names none, and a voice that is gone", async () => {
    ipc.voiceOnlineVoices.mockResolvedValue([online({ usdPerThousand: null })]);
    await open(byOpenRouter);
    cleanup();
    ipc.voiceOnlineVoices.mockResolvedValue([online({ usdPerThousand: 0.04, voices: [hans] })]);
    await open(byOpenRouter);
    expect(ipc.setVoiceAloud).not.toHaveBeenCalled();
  });

  it("needs no yes to go back to this computer", async () => {
    ipc.voiceOnlineVoices.mockResolvedValue([online({})]);
    await open(byOpenRouter);
    ipc.setVoiceAloud.mockResolvedValue(here);
    await click(who(/^This computer/));
    expect(ipc.setVoiceAloud).toHaveBeenCalledWith({ by: "here" });
  });

  it("lists the models with their price, and the voices of the user's language first", async () => {
    const dear = online({ id: "dear", name: "Dear", usdPerThousand: 0.1, languages: ["zh"] });
    ipc.voiceOnlineVoices.mockResolvedValue([online({}), dear]);
    await open(byOpenRouter);
    expect(words()).toContain("about $0.54 for an hour of speech");
    expect(words().match(/Not made for your language/g)).toHaveLength(1);
    expect(voices()).toEqual(["Ann", "Hans"]);
    expect(who(/^Ann$/).checked).toBe(true);

    ipc.setVoiceAloud.mockResolvedValue(byOpenRouter);
    await click(who(/^Hans$/));
    expect(ipc.setVoiceAloud).toHaveBeenLastCalledWith({
      openrouter: { ...ann, voice: "hans", name: "Hans" },
    });
    await click(part().getByRole("radio", { name: "Dear" }));
    expect(ipc.setVoiceAloud).toHaveBeenLastCalledWith({
      openrouter: { ...ann, model: "dear", usdPerThousand: 0.1 },
    });
  });

  it("asks for ElevenLabs' key first, and then whether the answers may go there", async () => {
    await open(here);
    await click(who(/^ElevenLabs/));
    expect(screen.queryByRole("dialog")).toBeNull();
    // The one form is here, and not under listening too.
    const fields = screen.getAllByLabelText(/API key/);
    expect(fields).toHaveLength(1);
    expect(section().contains(fields[0]!)).toBe(true);
    ipc.saveVoiceKey.mockResolvedValue(undefined);
    ipc.voiceKey.mockResolvedValue({ key: "present", limit });
    await act(async () => void fireEvent.change(fields[0]!, { target: { value: "made-up" } }));
    await click(part().getByRole("button", { name: /^Save/ }));
    expect(screen.getByRole("dialog").textContent).toContain("it goes to ElevenLabs");
    expect(ipc.setVoiceBy).not.toHaveBeenCalled();
  });

  it("asks one thing at a time where the key's form is further up", async () => {
    ipc.voiceKey.mockResolvedValue({ key: "present", limit });
    await open(here);
    ipc.clearVoiceKey.mockResolvedValue(here);
    ipc.voiceKey.mockResolvedValue({ key: "absent", limit });
    await click(screen.getByRole("button", { name: "Remove ElevenLabs key" }));
    await click(who(/^ElevenLabs/));
    expect(words()).toContain("Save a key for ElevenLabs above");
    ipc.saveVoiceKey.mockResolvedValue(undefined);
    ipc.voiceKey.mockResolvedValue({ key: "present", limit });
    const field = screen.getByLabelText(/API key/);
    await act(async () => void fireEvent.change(field, { target: { value: "made-up" } }));
    await click(screen.getByRole("button", { name: /^Save/ }));
    // Nobody asked for ElevenLabs to listen.
    expect(screen.getByRole("dialog").textContent).toContain("read the answers aloud?");
  });

  describe("ElevenLabs", () => {
    const recording = "https://storage.googleapis.com/eleven-public-prod/a.mp3";
    const own = [
      voice("ann", "Ann", {
        gender: "female",
        age: "middle_aged",
        accent: "british",
        style: "calm",
        goodFor: "narrative_story",
        recording,
      }),
      voice("bo", "Bo", { gender: "male", age: "young", accent: "us southern", style: "warm" }),
      voice("cy", "Cy", { gender: "male", age: "old", accent: "british", style: "warm" }),
      voice("di", "Di", { gender: "female", age: "young", about: "Reads the news." }),
      voice("ed", "Ed", { gender: "male" }),
      voice("fe", "Fe", { gender: "female", languages: ["de"] }),
    ];
    const byElevenLabs = { ...here, aloud: { ...aloud, by: "elevenlabs", elevenlabs: ann } };
    const begin = async () => {
      ipc.voiceKey.mockResolvedValue({ key: "present", limit });
      ipc.voiceOnlineVoices.mockResolvedValue([online({ usdPerThousand: 0.05, voices: own })]);
      await open(byElevenLabs as VoiceStatus);
    };
    const search = (value: string) =>
      act(
        async () =>
          void fireEvent.change(part().getByRole("searchbox", { name: "Search the voices" }), {
            target: { value },
          }),
      );

    it("offers the account's voices, by what kind of voice they are", async () => {
      await begin();
      expect(ipc.voiceOnlineVoices).toHaveBeenCalledWith("elevenlabs");
      expect(words()).toContain("In a talk it costs about $2.70 for an hour of speech.");
      expect(words()).toContain("Woman · Middle-aged · British · Calm · Telling stories");
      expect(who(/^Ann$/).checked).toBe(true);
      expect(voices()).toEqual(["Ann", "Bo", "Cy", "Di", "Ed", "Fe"]);

      await choose("Kind of voice", "male");
      await choose("How it sounds", "warm");
      expect(voices()).toEqual(["Bo", "Cy"]);
      // A word PM doesn't know stays as ElevenLabs has it.
      await choose("Accent", "us southern");
      expect(voices()).toEqual(["Bo"]);
      await choose("Age", "old");
      expect(voices()).toEqual([]);
      expect(words()).toContain("No voice is like that.");
      await press("Clear");
      await search("the NEWS");
      expect(voices()).toEqual(["Di"]);
      await search("british warm");
      expect(voices()).toEqual(["Cy"]);

      ipc.setVoiceAloud.mockResolvedValue(byElevenLabs);
      await click(who(/^Cy$/));
      expect(ipc.setVoiceAloud).toHaveBeenLastCalledWith({
        elevenlabs: { ...ann, voice: "cy", name: "Cy", usdPerThousand: 0.05 },
      });
    });

    it("lets each be heard: its recording, or else the voice itself", async () => {
      let tell: (event: SpeakingEvent) => void = () => {};
      ipc.hearVoice.mockImplementation(
        async (_l: string, _t: object, _s: object, on: typeof tell) => {
          tell = on;
          return { id: 4, company: null };
        },
      );
      await begin();
      await press("Hear Ann");
      expect(ipc.hearVoice.mock.lastCall!.slice(0, 2)).toEqual(["en", { recording }]);
      await press("Hear Bo");
      // One at a time.
      expect(ipc.hushSpeaking).toHaveBeenCalledWith(4);
      expect(ipc.hearVoice.mock.lastCall![1]).toMatchObject({
        voice: { elevenlabs: { voice: "bo" } },
      });
      await act(async () => tell({ kind: "over", why: "The daily limit is reached." }));
      expect(words()).toContain("The daily limit is reached.");
      expect(ipc.setVoiceAloud).not.toHaveBeenCalled();
    });

    it("stops a preview whose voice is no longer to be seen", async () => {
      ipc.hearVoice.mockResolvedValue({ id: 5, company: null });
      await begin();
      await press("Hear Ann");
      await choose("Kind of voice", "female");
      expect(ipc.hushSpeaking).not.toHaveBeenCalled();
      await choose("Kind of voice", "male");
      expect(ipc.hushSpeaking).toHaveBeenCalledWith(5);
    });

    describe("the library", () => {
      const zoe = voice("zoe", "Zoe", { owner: "o1", recording, gender: "female" });
      const yan = voice("yan", "Yan", { owner: "o2", accent: "us southern" });
      const browse = async (...pages: VoiceOnline[][]) => {
        ipc.voiceLibrary.mockImplementation(async ({ page }: { page: number }) => ({
          voices: pages[page] ?? [],
          more: page + 1 < pages.length,
        }));
        await press("ElevenLabs’ library");
        await wait(0);
      };
      const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      beforeEach(() => void vi.useFakeTimers());
      afterEach(() => void vi.useRealTimers());

      it("is asked for the kind that is wanted, once nobody types any more", async () => {
        await begin();
        await browse([zoe]);
        expect(ipc.voiceLibrary).toHaveBeenLastCalledWith({ language: "en", page: 0 });
        expect(shared()).toEqual(["Use Zoe"]);
        ipc.voiceLibrary.mockClear();
        await choose("Kind of voice", "female");
        await search("zo");
        await search("zoe");
        await wait(400);
        expect(ipc.voiceLibrary).toHaveBeenCalledExactlyOnceWith({
          language: "en",
          gender: "female",
          search: "zoe",
          page: 0,
        });
      });

      it("comes a page after the other, and leaves none out", async () => {
        await begin();
        await browse([zoe], [zoe, yan], [voice("xi", "Xi", { owner: "o3" })]);
        await press("Show more voices");
        // Pressed again before it is here.
        await press("Loading…");
        await wait(0);
        expect(ipc.voiceLibrary).toHaveBeenLastCalledWith({ language: "en", page: 1 });
        expect(shared()).toEqual(["Use Zoe", "Use Yan"]);
        // It can't say anything before it is the account's.
        expect(part().queryByRole("button", { name: "Hear Yan" })).toBeNull();

        ipc.voiceLibrary.mockRejectedValueOnce("ElevenLabs can't be reached.");
        await press("Show more voices");
        await wait(0);
        expect(words()).toContain("ElevenLabs can't be reached.");
        expect(part().queryByRole("button", { name: "Show more voices" })).toBeNull();
        await press("Try again");
        await wait(0);
        expect(words()).not.toContain("ElevenLabs can't be reached.");
        expect(shared()).toEqual(["Use Zoe", "Use Yan", "Use Xi"]);
        expect(part().queryByRole("button", { name: "Show more voices" })).toBeNull();
      });

      it("shows a filter that is on, also when nothing is like that", async () => {
        await begin();
        await browse([yan]);
        await choose("Accent", "us southern");
        ipc.voiceLibrary.mockResolvedValue({ voices: [], more: false });
        await wait(400);
        const accent = part().getByRole<HTMLSelectElement>("combobox", { name: "Accent" });
        expect(accent.selectedOptions[0]!.text).toBe("Us southern");
      });

      it("adds a voice only when its button is pressed, and then knows it", async () => {
        await begin();
        await browse([zoe, yan]);
        // Nothing that the arrow keys would choose.
        expect(part().queryByRole("radio", { name: "Zoe" })).toBeNull();
        ipc.addLibraryVoice.mockRejectedValueOnce(
          "ElevenLabs only gives this voice to accounts that pay.",
        );
        await press("Use Zoe");
        expect(words()).toContain("accounts that pay");
        expect(ipc.setVoiceAloud).not.toHaveBeenCalled();

        const mine = { ...ann, voice: "mine9", name: "Zoe", usdPerThousand: 0.05 };
        ipc.addLibraryVoice.mockResolvedValue("mine9");
        ipc.setVoiceAloud.mockResolvedValue({
          ...here,
          aloud: { ...byElevenLabs.aloud, elevenlabs: mine },
        });
        await press("Use Zoe");
        expect(words()).not.toContain("accounts that pay");
        expect(ipc.addLibraryVoice).toHaveBeenLastCalledWith("o1", "zoe", "Zoe");
        expect(ipc.setVoiceAloud).toHaveBeenCalledWith({ elevenlabs: mine });
        expect(shared()).toEqual(["In use", "Use Yan"]);
        ipc.addLibraryVoice.mockClear();
        await press("In use");
        expect(ipc.addLibraryVoice).not.toHaveBeenCalled();
      });

      it("doesn't take the place of a voice that was chosen while it was being added", async () => {
        await begin();
        await browse([zoe, yan]);
        let come: (id: string) => void = () => {};
        ipc.addLibraryVoice.mockReturnValue(new Promise((resolve) => (come = resolve)));
        await press("Use Zoe");
        expect(words()).toContain("Adding Zoe…");
        expect(part().getByRole<HTMLButtonElement>("button", { name: "Use Yan" }).disabled).toBe(
          true,
        );
        await press("Your voices");
        ipc.setVoiceAloud.mockResolvedValue(byElevenLabs);
        await click(who(/^Cy$/));
        await act(async () => come("mine9"));
        expect(ipc.setVoiceAloud).toHaveBeenCalledOnce();
        expect(ipc.setVoiceAloud.mock.lastCall![0]).toMatchObject({ elevenlabs: { voice: "cy" } });
      });

      it("is where an account begins that has no voice", async () => {
        ipc.voiceKey.mockResolvedValue({ key: "present", limit });
        ipc.voiceOnlineVoices.mockResolvedValue([online({ voices: [] })]);
        ipc.voiceLibrary.mockResolvedValue({ voices: [zoe], more: false });
        await open(here);
        await click(who(/^ElevenLabs/));
        await answer("Send them there");
        await wait(0);
        expect(ipc.setVoiceAloud).not.toHaveBeenCalled();
        expect(who(/^ElevenLabs/).checked).toBe(true);
        ipc.addLibraryVoice.mockResolvedValue("mine9");
        ipc.setVoiceAloud.mockResolvedValue(byElevenLabs);
        await press("Use Zoe");
        expect(ipc.setVoiceAloud).toHaveBeenCalledExactlyOnceWith({
          by: "elevenlabs",
          elevenlabs: { ...ann, voice: "mine9", name: "Zoe" },
        });
      });

      it("sends no answers there once the user has gone back", async () => {
        ipc.voiceKey.mockResolvedValue({ key: "present", limit });
        ipc.voiceOnlineVoices.mockResolvedValue([online({ voices: [] })]);
        ipc.voiceLibrary.mockResolvedValue({ voices: [zoe], more: false });
        ipc.setVoiceAloud.mockResolvedValue(here);
        await open(here);
        await click(who(/^ElevenLabs/));
        await answer("Send them there");
        await wait(0);
        let come: (id: string) => void = () => {};
        ipc.addLibraryVoice.mockReturnValue(new Promise((resolve) => (come = resolve)));
        await press("Use Zoe");
        await click(who(/^This computer/));
        await act(async () => come("mine9"));
        expect(ipc.setVoiceAloud.mock.calls.every(([change]) => change.by !== "elevenlabs")).toBe(
          true,
        );
        expect(who(/^This computer/).checked).toBe(true);
      });
    });
  });
});

describe("how it speaks", () => {
  it("offers only the speeds the voice knows", async () => {
    await open(here);
    const speed = () => part().getByRole<HTMLSelectElement>("combobox", { name: /How fast/ });
    expect([...speed().options].map((o) => o.value)).toContain("1.5");
    cleanup();
    ipc.voiceOnlineVoices.mockResolvedValue([online({})]);
    await open({ ...byOpenRouter, aloud: { ...byOpenRouter.aloud, speed: 1.5 } });
    expect([...speed().options].map((o) => o.value)).not.toContain("1.5");
    expect(speed().value).toBe("1.2");
    cleanup();
    ipc.voiceOnlineVoices.mockResolvedValue([online({ speeds: null })]);
    const fixed = { ...ann, speeds: null };
    await open({ ...byOpenRouter, aloud: { ...byOpenRouter.aloud, openrouter: fixed } });
    expect(speed().disabled).toBe(true);
  });

  it("keeps how long it waits, and the headphones", async () => {
    await open(here);
    ipc.setVoiceAloud.mockResolvedValue(here);
    await choose("How long PM waits when you pause", "patient");
    expect(ipc.setVoiceAloud).toHaveBeenLastCalledWith({ patience: "patient" });
    await click(part().getByRole("switch", { name: "I wear headphones in a talk" }));
    expect(ipc.setVoiceAloud).toHaveBeenLastCalledWith({ headphones: true });
  });

  it("can be heard, and stopped", async () => {
    let tell: (event: SpeakingEvent) => void = () => {};
    ipc.hearVoice.mockImplementation(
      async (_l: string, _t: object, _s: object, on: typeof tell) => {
        tell = on;
        return { id: 7, company: null };
      },
    );
    await open(here);
    await press("Hear it");
    // The voice that is chosen, as it is. Only one that can is told the tone.
    expect(ipc.hearVoice).toHaveBeenCalledWith(
      "en",
      { voice: {} },
      expect.arrayContaining([["warm", "Hello, this is how I sound."]]),
      expect.any(Function),
    );
    await act(async () => tell({ kind: "over", why: null }));
    expect(part().getByRole("button", { name: "Hear it" })).toBeTruthy();

    await press("Hear it");
    await press("Coming…");
    expect(ipc.hushSpeaking).toHaveBeenCalledWith(7);
  });

  it("says why it couldn't be heard", async () => {
    ipc.hearVoice.mockRejectedValue("PM is recording a meeting. Stop that first to speak with PM.");
    await open(here);
    await press("Hear it");
    expect(words()).toContain("PM is recording a meeting.");
    expect(part().getByRole("button", { name: "Hear it" })).toBeTruthy();
    // It was about the voice before this one.
    ipc.setVoiceAloud.mockResolvedValue({ ...here, aloud: { ...aloud, speed: 1.2 } });
    await choose("How fast it speaks", "1.2");
    expect(words()).not.toContain("PM is recording a meeting.");
  });
});
