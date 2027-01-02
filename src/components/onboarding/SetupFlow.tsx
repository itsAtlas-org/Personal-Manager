// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup: what every new download and every new vault goes through, and what "Run setup again" in Settings
// opens over a vault already in use (`again`). One question a screen. The first asks how much: setup's own
// questions alone (how it looks, what to look after, where its AI runs, how files are kept), or with
// some or all of Settings between them (setupScreens.ts). Then a recap. A vault that already holds projects
// (run again, or restored on a new computer) also shows them.
//
// On a quick first run the answers are kept here and written together by "Open PM", so Back and a change of
// mind cost nothing. (The exceptions write when pressed, as they do in Settings: the look, Local AI and its
// model, an own provider's key and the model lists, an account or a calendar link.) Settings' screens need
// what comes before them to be real, so with those the thinking and the vault are written on leaving their
// steps. Run again, setup's own steps write nothing except by a button that says what it does.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  addLocalFolder,
  aiProviderStatus,
  getSettings,
  hasOpenRouterKey,
  languageOptions,
  listIcsFeeds,
  icloudDrive,
  listLocalFolders,
  listProjectOverviews,
  setFilesEncrypted,
  localLlmStatus,
  setOnboardingDone,
  setOpenRouterKey,
  setSetupLeft,
  setVaultEmbedder,
  syncLocalFolder,
  vaultStatus,
} from "../../lib/ipc";
import {
  localAiShown,
  refreshLocalAiSwitch,
  setLocalAiEnabled,
  useLocalAiSwitch,
} from "../../lib/localAiSwitch";
import { PLATFORM } from "../../lib/setupGuide";
import { directReady, eligibleProviders } from "../../lib/directProviders";
import { placeThisComputer } from "../../lib/routeSteps";
import type {
  AiProviderStatus,
  IcsFeedInfo,
  LanguageOptions,
  ICloudDrive,
  LocalFolder,
  ProjectOverview,
  SetupLeft,
} from "../../lib/types";
import { useMcpOffered } from "../../lib/mcpOffered";
import { SettingsPendingProvider, useSettingsPending } from "../../lib/settingsPending";
import { useMeetingsOn, useVoiceInputOn } from "../../lib/dictation/on";
import { useDirectProviders } from "../../lib/useDirectProviders";
import { LOOK_NAMES, accentName, schemeSwatch, useTheme } from "../../theme";
import { IcsFeedSubscription } from "../IcsFeedSubscription";
import { LookPicker, ModeCards, SchemePicker } from "../look/LookPicker";
import type { SettingsTab } from "../settings/registry";
import { SignInStrip } from "../SignInStrip";
import { Button, Callout } from "../ui";
import { appLanguage } from "../../kit/lib/words";
import { AddStep } from "./AddStep";
import { DoneStep, type Chosen } from "./DoneStep";
import { foundProjects } from "./foundProjects";
import { HowMuchStep } from "./HowMuchStep";
import { LookExample } from "./LookExample";
import { ModelsStep } from "./ModelsStep";
import { ProjectsStep } from "./ProjectsStep";
import { SeesStep } from "./SeesStep";
import { SettingsStep } from "./SettingsStep";
import { SetupProgress } from "./SetupProgress";
import { suggestedSearch } from "./suggestedSearch";
import { useChoices } from "./useChoices";
import {
  chaptersOf,
  goOnAt,
  LEVELS,
  LEVEL_NAMES,
  readPlace,
  screenOf,
  screenWith,
  stepFor,
  WITH_EXAMPLE,
  writePlace,
  type Level,
  type OwnStep,
} from "./setupScreens";
import { SignInGuide } from "./SignInGuide";
import { addedSince, isWhole, linkedName, SERVICES, SINGLES, type Service } from "./signInSteps";
import { NOWHERE, ThinkStep, ticked, type Places } from "./ThinkStep";
import { useSignIns } from "./useSignIns";
import { VaultStep } from "./VaultStep";
import { releaseStage, useAppVersion } from "../../lib/releaseStage";
import { say, sayCommas, sayCount } from "../../kit/lib/words";

export interface SetupFlowProps {
  /** Leave setup: PM opens on Focus (first run), or goes back to what was behind it (`again`). */
  onDone: () => void;
  /** Run from Settings, over a vault in use. It then changes only what the person changes on its way
   *  through: it never touches the vault, its language, its encryption or anything saved. */
  again?: boolean;
  /** On a first run, what PM holds already, and where setup was left if it was. */
  from?: AiProviderStatus | null;
}

const MODE_NAMES = {
  light: say("Light"),
  dark: say("Dark"),
  system: say("Computer"),
  auto: say("Sunrise"),
} as const;

export function SetupFlow(props: SetupFlowProps) {
  return (
    <SettingsPendingProvider>
      <Flow {...props} />
    </SettingsPendingProvider>
  );
}

function Flow({ onDone, again = false, from = null }: SetupFlowProps) {
  // A first run that was left goes on where it was, with the answers that were kept.
  const [kept] = useState(() => (again ? null : (from?.setup_left ?? null)));
  const [localKept] = useState(
    () => !!kept && !!from && (from.local_configured || from.background_local_configured),
  );
  const [start] = useState(() => {
    if (!kept || !from) return "much";
    const { cloud, local, later } = kept.places;
    const key = from.has_cloud_key || from.background_has_cloud_key;
    return goOnAt(kept, later || (cloud && key) || (local && localKept));
  });
  const [projects, setProjects] = useState<ProjectOverview[]>([]);
  const found = foundProjects(projects).length;
  const pendingEdits = useSettingsPending();
  // The Local AI switch (D7): "On this computer" switches it on for a brand-new user.
  const localAi = useLocalAiSwitch();
  const localShown = localAiShown(localAi);
  const apps = useMcpOffered();
  const voice = [useVoiceInputOn(), useMeetingsOn()].includes(true);
  const features = useMemo(() => ({ localAi: localShown, apps, voice }), [localShown, apps, voice]);

  const [level, setLevel] = useState<Level>(() => LEVELS.find((l) => l === kept?.level) ?? "quick");
  // Screens this level leaves out that a link led to.
  const [also, setAlso] = useState<readonly string[]>(kept ? [start] : []);
  const [places, setPlaces] = useState<Places>(kept?.places ?? NOWHERE);
  // Whether the person has pressed a card: until then `again` ticks what matches today.
  const chose = useRef(false);
  const [status, setStatus] = useState<AiProviderStatus | null>(null);
  const today: Places = {
    cloud: !!status && (status.has_cloud_key || status.background_has_cloud_key),
    local: !!status && (status.local_configured || status.background_local_configured),
    later: false,
  };
  // A computer without a battery isn't asked what to do on it.
  const [hasBattery, setHasBattery] = useState(true);
  useEffect(() => {
    localLlmStatus()
      .then((s) => setHasBattery(s.power.has_battery))
      .catch(() => {});
  }, []);
  const planFor = (l: Level) =>
    chaptersOf({
      level: l,
      features,
      projects: found > 0,
      vault: !again,
      lock: PLATFORM !== "linux",
      // Run again, a tick changes nothing by itself, so what is set up counts too.
      ai: !places.later || (again && (today.cloud || today.local)),
      battery:
        hasBattery && ((places.cloud && places.local) || (again && today.cloud && today.local)),
      also,
    });
  const chapters = planFor(level);
  const steps = chapters.flatMap((c) => c.steps);
  const [step, setStep] = useState(start);
  const at = steps.indexOf(step);
  const screen = screenOf(step);
  const [reached, setReached] = useState<ReadonlySet<string>>(new Set());
  // Where the last run from Settings was left.
  const [left] = useState(() => (again ? readPlace() : null));
  // Written on the way, on a first run with Settings' screens in it.
  const [vaultWritten, setVaultWritten] = useState(kept?.vault_written ?? false);
  const { system, accent, mode, modePref } = useTheme();
  const choices = useChoices(step === "done");

  const [key, setKey] = useState("");
  const [keyAlreadySet, setKeyAlreadySet] = useState(false);
  const [localReady, setLocalReady] = useState(localKept);
  // The model each job would use on OpenRouter, for the backup that the keys offer.
  const [models, setModels] = useState<{ chat?: string; background?: string }>({});
  // Run again: the button that puts the ticked places to work has just done it.
  const [used, setUsed] = useState(false);
  // Setup switched it on itself, so finishing with another choice switches it back off. A switch that
  // was already on (an existing local user back in setup) is theirs, and left.
  const switchedOnHere = useRef(kept?.local_ai_here ?? false);
  // What `place` was last given on this run. Later pages change the lists, so it isn't done twice.
  const placed = useRef(kept?.placed ?? "");
  const dp = useDirectProviders(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A JOINED shared vault (issue #337) already exists and its search language travels with it, so
  // neither it nor encryption is asked, and `set_vault_embedder` is never called.
  const [joinedVault, setJoinedVault] = useState(false);
  // Whether the vault's files are encrypted (null until known), and what the switch says.
  const [filesEncrypted, setFilesEncryptedNow] = useState<boolean | null>(null);
  const [encryptFiles, setEncryptFiles] = useState(false);
  const [langOpts, setLangOpts] = useState<LanguageOptions | null>(null);
  const [embedderId, setEmbedderId] = useState("");
  // Folders chosen but not yet added, and what PM holds already.
  const [pending, setPending] = useState<string[]>(kept?.folders ?? []);
  const [folders, setFolders] = useState<LocalFolder[]>([]);
  const [icloud, setICloud] = useState<ICloudDrive | null>(null);
  const [feeds, setFeeds] = useState<IcsFeedInfo[]>([]);
  // The page over "What should PM look after?" that links one thing: an account, or a calendar link.
  const [linking, setLinking] = useState<Service | "link" | null>(null);
  // The accounts it was linked to already, when the page is for another one.
  const [had, setHad] = useState<string[]>([]);
  const signIns = useSignIns();
  const [owner, setOwner] = useState(true);

  useEffect(() => {
    void (async () => {
      try {
        setKeyAlreadySet(await hasOpenRouterKey());
      } catch (e) {
        setError(String(e));
      }
      // Search-language options are best-effort: a failure just hides the question.
      try {
        const lo = await languageOptions();
        setLangOpts(lo);
        // Once the vault is written PM may have read files with its language, so that one stays.
        setEmbedderId(kept?.vault_written ? lo.selected : suggestedSearch(lo, appLanguage()));
      } catch {
        /* the question simply isn't shown */
      }
      try {
        const d = await getSettings();
        setModels({ chat: d.chat_models[0], background: d.background_models[0] });
      } catch {
        /* the backup then isn't offered */
      }
      // Best-effort too: a status failure just shows the standard setup.
      try {
        const vs = await vaultStatus();
        setJoinedVault(vs.mode === "passphrase");
        setFilesEncryptedNow(vs.markdown_encrypted);
        setEncryptFiles(vs.markdown_encrypted);
        setOwner(vs.is_owner !== false);
      } catch {
        /* standard setup */
      }
      try {
        setICloud(await icloudDrive());
      } catch {
        /* it just isn't offered */
      }
      try {
        const all = await listProjectOverviews();
        if (Array.isArray(all)) setProjects(all);
      } catch {
        /* setup goes without them */
      }
    })();
  }, [kept]);

  // What is connected and what answers, read again on the steps that show them (and once a page that
  // links something closes).
  const { refresh: readAccounts } = signIns;
  useEffect(() => {
    if (!["much", "add", "projects", "think", "done"].includes(step) || linking !== null) return;
    if (step === "add" || step === "done") void readAccounts();
    void (async () => {
      try {
        const [f, c] = await Promise.all([listLocalFolders(), listIcsFeeds()]);
        setFolders(Array.isArray(f) ? f : []);
        setFeeds(Array.isArray(c) ? c : []);
      } catch {
        /* the lists are a help, not a gate */
      }
      if (!again) return;
      try {
        const s = await aiProviderStatus();
        setStatus(s);
        if (!chose.current) {
          setPlaces({
            cloud: s.has_cloud_key || s.background_has_cloud_key,
            local: s.local_configured || s.background_local_configured,
            later: false,
          });
        }
      } catch {
        /* the step says nothing about today then */
      }
    })();
  }, [step, again, linking, readAccounts]);

  // A new question takes the keyboard, so it is read and Tab starts from it.
  const heading = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    if (scroller.current) scroller.current.scrollTop = 0;
    heading.current?.focus();
  }, [step, linking]);
  function go(next: string) {
    moved.current = true;
    setError(null);
    setLinking(null);
    setReached((r) => new Set([...r, next]));
    setStep(next);
  }
  // Kept from the first answer on, so that closing the window half-way through costs nothing.
  const written = again || vaultWritten;
  useEffect(() => {
    if (again && step !== "much") writePlace({ level, step });
  }, [again, level, step]);
  // One after the other, and none after the last page has forgotten it.
  const keeping = useRef<Promise<void>>(Promise.resolve());
  const finished = useRef(false);
  useEffect(() => {
    if (again || finished.current || step === "much") return;
    const left: SetupLeft = {
      level,
      step,
      places,
      placed: placed.current,
      local_ai_here: switchedOnHere.current,
      folders: pending,
      vault_written: vaultWritten,
    };
    // A failure costs the place, not the setup.
    keeping.current = keeping.current.then(() => setSetupLeft(left)).catch(() => {});
  }, [again, level, step, places, pending, vaultWritten]);

  /** Leave this step, writing first what has to be: what is still being typed on a screen of Settings, and
   *  on a first run with such screens the thinking and the vault. A write that fails stays, and says so. */
  async function leave(then: () => void) {
    const tabs = screen?.parts.map((p) => p.tab) ?? [];
    const typed = tabs.some((t) => (pendingEdits?.labelsForTab(t) ?? []).length > 0);
    const early = !again && level !== "quick" && (step === "vault" || (step === "think" && ready));
    if (!typed && !early) {
      then();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      for (const tab of tabs) await pendingEdits?.saveTab(tab);
      if (early && step === "think") await writeThinking();
      if (early && step === "vault") {
        await writeVault();
        setVaultWritten(true);
      }
      then();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }
  const move = (next: string) => void leave(() => go(next));

  /** A link in a section to another page of Settings: the screen here that has it. */
  function toTab(tab: SettingsTab) {
    // Local AI's own "on" row links to it the moment it is switched on.
    const to = stepFor(tab, { ...features, localAi: true });
    if (to) follow(to);
  }
  function toSection(id: string) {
    const to = screenWith(id)?.id;
    if (to === step) document.getElementById(id)?.scrollIntoView({ block: "start" });
    else if (to) follow(to);
  }
  function follow(to: string) {
    if (!steps.includes(to)) setAlso((a) => [...a, to]);
    move(to);
  }

  function openLinking(next: Service | "link" | null, another = false) {
    moved.current = true;
    setError(null);
    signIns.begin();
    setHad(
      another && next !== null && next !== "link"
        ? signIns.state.linked[next].map((a) => a.name)
        : [],
    );
    setLinking(next);
  }
  const nowLinked =
    linking !== null &&
    linking !== "link" &&
    addedSince(had, signIns.state.linked[linking]).length > 0;
  async function addFolderNow(path: string) {
    const folder = await addLocalFolder(path);
    void syncLocalFolder(folder).catch(() => {});
    setFolders(await listLocalFolders());
  }

  /** "On this computer" switches Local AI on (D7), before the local pane mounts: everything that pane
   *  does (find a server, connect, choose a model) is refused by the backend while it is off. */
  async function turnOnLocal() {
    setError(null);
    try {
      // Asked, not assumed, when the first read hasn't answered yet: a switch that was already on
      // belongs to the user, and marking it as setup's own would switch it off at the end.
      const now = localAi ?? (await refreshLocalAiSwitch());
      if (now.on) return;
      await setLocalAiEnabled(true);
      if (!again) switchedOnHere.current = true;
    } catch (e) {
      setError(String(e));
    }
  }

  function tick(card: keyof Places) {
    chose.current = true;
    setUsed(false);
    const next = ticked(places, card);
    setPlaces(next);
    if (card === "local" && next.local && !again) void turnOnLocal();
  }

  /** One write that a button on the run-again path asked for. */
  async function pressed(write: () => Promise<void>) {
    setSaving(true);
    setError(null);
    try {
      await write();
      window.dispatchEvent(new Event("pm:settings-changed"));
      setStatus(await aiProviderStatus());
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }
  const saveKey = () =>
    pressed(async () => {
      await setOpenRouterKey(key.trim());
      setKey("");
      setKeyAlreadySet(true);
    });
  // A cloud place is ready with a key (typed or saved), or with a provider the person reaches with
  // their own: key checked, and BOTH roles on a provider that has one.
  const hasKey = keyAlreadySet || key.trim().length > 0;
  const cloudReady = hasKey || directReady(dp.state, hasKey);
  const someKey = !!dp.state && eligibleProviders(dp.state).length > 0;
  // One place that works is enough to go on: the other may still be on its way.
  const ready =
    again || places.later || (places.cloud && cloudReady) || (places.local && localReady);
  const waitingFor =
    !places.cloud && !places.local
      ? say("Pick one to continue.")
      : places.cloud && places.local
        ? say("To continue, add a key or a model on this computer.")
        : places.cloud
          ? say("To continue, add a key that works, or pick later.")
          : say("To continue, get a model on this computer, or pick later.");

  /** Who each job asks, and in which order. With both, a chat goes to the strong models in the cloud, and
   *  what runs all day stays here; each is there when the other can't answer. */
  async function place({ cloud, local }: Places) {
    await placeThisComputer("chat", !local ? "cloud" : cloud ? "cloud-then-local" : "local");
    await placeThisComputer("background", !local ? "cloud" : cloud ? "local-then-cloud" : "local");
  }
  const putToUse = () =>
    pressed(async () => {
      if (places.cloud && key.trim()) {
        await setOpenRouterKey(key.trim());
        setKey("");
        setKeyAlreadySet(true);
      }
      await place(places);
      setUsed(true);
    });

  /** The key, and who answers. Asked again it writes only what changed. */
  async function writeThinking() {
    if (places.cloud && key.trim()) {
      await setOpenRouterKey(key.trim());
      setKey("");
      setKeyAlreadySet(true);
    }
    // A place that was ticked and never set up isn't asked for anything.
    const use = {
      // With a model here for background work, a key that answers chat alone is of use too.
      cloud: places.cloud && (cloudReady || (localReady && places.local && someKey)),
      local: places.local && localReady,
      later: false,
    };
    const now = JSON.stringify(use);
    if (use.local && now !== placed.current) await place(use);
    // Tried "On this computer", then finished without it: hand both roles back to the cloud and switch
    // Local AI off again. Routing first, while the switch is still on; off then empties the local models
    // that the guide chose.
    if (!use.local && switchedOnHere.current) {
      await place(use);
      if (!places.local) {
        await setLocalAiEnabled(false);
        switchedOnHere.current = false;
      }
    }
    placed.current = now;
    window.dispatchEvent(new Event("pm:settings-changed"));
  }

  /** How files are kept, and then the files. Asked again it writes only what changed. */
  async function writeVault() {
    // Language and encryption first, while PM still holds no files. A joined vault has both already
    // and neither call may run against it (issue #337).
    if (!joinedVault && langOpts && embedderId && embedderId !== langOpts.selected) {
      await setVaultEmbedder(embedderId);
      // So a change back after a later step fails is still seen as a change.
      setLangOpts({ ...langOpts, selected: embedderId });
    }
    if (!joinedVault && filesEncrypted !== null && encryptFiles !== filesEncrypted) {
      await setFilesEncrypted(encryptFiles);
      setFilesEncryptedNow(encryptFiles);
    }
    const added: string[] = [];
    for (const path of pending) {
      added.push(await addLocalFolder(path));
      setPending((p) => p.filter((x) => x !== path));
    }
    // Indexing runs on its own from here: nobody waits for it in setup.
    for (const folder of added) void syncLocalFolder(folder).catch(() => {});
    // Always a device vault: sharing is set up afterwards, by the guided flow that moves the vault to
    // a folder other accounts can reach (issue #337).
    // So that a finish with no key (a local model, or nobody yet) isn't asked again at the next
    // launch (#295).
    await setOnboardingDone();
  }

  async function finish() {
    if (again) {
      writePlace(null);
      window.dispatchEvent(new Event("pm:settings-changed"));
      onDone();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await writeThinking();
      await writeVault();
      finished.current = true;
      await keeping.current;
      await setSetupLeft(null);
      onDone();
    } catch (e) {
      finished.current = false;
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  const title: Record<OwnStep, string> = {
    much: again ? say("How much should PM go through?") : say("How much should PM ask you?"),
    look: say("How should PM look?"),
    add:
      linking === null
        ? say("What should PM look after?")
        : linking === "link"
          ? say("Add a calendar link")
          : nowLinked
            ? say("{service} is linked", { service: linkedName(linking) })
            : isWhole(linking)
              ? say("Link everything from {company}", { company: linkedName(linking) })
              : had.length > 0
                ? say("Link another account's {name}", { name: linkedName(linking) })
                : say("Link {service}", { service: linkedName(linking) }),
    projects: say("What has PM found?"),
    think: say("Where should PM's AI run?"),
    models: say("Which model does what?"),
    vault: joinedVault ? say("What is yours alone here?") : say("How should PM keep your files?"),
    sees: say("What can your assistant see?"),
    done: say("This is your PM"),
  };

  const linkedNames = SINGLES.filter((s) => signIns.state.linked[s].length > 0).map(
    (s) => SERVICES[s].name,
  );
  const nothingAdded = pending.length + folders.length + feeds.length + linkedNames.length === 0;

  // A quick run has nothing worth going on from: it is over in a minute.
  const resume =
    left && planFor(left.level).some((c) => c.steps.includes(left.step)) && screenOf(left.step)
      ? {
          name: screenOf(left.step)!.title,
          go: () => {
            setLevel(left.level);
            go(left.step);
          },
        }
      : null;

  const vaultWords = joinedVault
    ? say("The shared vault")
    : sayCommas(
        [
          filesEncrypted === null
            ? null
            : encryptFiles
              ? say("Files encrypted")
              : say("Files not encrypted by PM"),
          langOpts &&
            say("{x} search", {
              x: langOpts.options.find((o) => o.id === embedderId)?.label ?? "",
            }),
        ].filter(Boolean),
      ) || say("Database encrypted");
  const saying =
    step === "much"
      ? again
        ? say("Your vault and your saved settings stay as they are until you change one.")
        : say(
            "PM is a private assistant: your documents, notes and chats are kept on this device. Everything can be changed later in Settings.",
          )
      : step === "look"
        ? say("A choice here applies at once.")
        : step === "think"
          ? say("Pick the cloud, this computer or both, or leave it for later.")
          : step === "models"
            ? again
              ? say("A change counts at once.")
              : say("PM has filled this in for you. Change it, or press Continue.")
            : step === "add" && linking === null
              ? again || vaultWritten
                ? say("Link as many as you like, or none. What is linked already stays as it is.")
                : say("Link as many as you like, or none. You can add more later in Settings.")
              : step === "sees"
                ? say("Nothing to choose here. This is all of it.")
                : step === "done"
                  ? again
                    ? say("Everything you chose, in one place. Press a part to change it.")
                    : say(
                        "Everything you chose, in one place. Press a part to change it, now or later in Settings.",
                      )
                  : screen?.say;

  const things = sayCommas(
    [
      ...linkedNames,
      pending.length + folders.length > 0 &&
        sayCount(pending.length + folders.length, "{n} folder", "{n} folders"),
      feeds.length > 0 && sayCount(feeds.length, "{n} calendar link", "{n} calendar links"),
    ].filter(Boolean),
  );
  const thinking = again
    ? sayCommas(
        [
          // `has_cloud_key` is the chat model's provider, which need not be OpenRouter.
          keyAlreadySet
            ? say("OpenRouter key saved")
            : status?.has_cloud_key && say("a cloud model"),
          status?.local_configured && say("a model on this computer"),
        ].filter(Boolean),
      ) || say("Unchanged")
    : places.later || !ready
      ? say("Later")
      : places.cloud && cloudReady
        ? places.local && localReady
          ? say("In the cloud and on this computer")
          : say("In the cloud")
        : say("On this computer");
  const chosen: Chosen[] = [
    {
      step: "look",
      icon: "screen",
      name: say("Look"),
      value: LOOK_NAMES[system].name,
      more: sayCommas([accentName(accent), MODE_NAMES[modePref]]),
      swatch: schemeSwatch(system, mode, accent),
    },
    ...choices.reading.map((c) => ({ ...c, step: "reading" })),
    ...choices.feel.map((c) => ({ ...c, step: "feel" })),
    {
      step: "add",
      icon: "folder",
      name: say("Your things"),
      value: things || say("Nothing yet"),
      more:
        signIns.loaded && !SINGLES.every(signIns.known)
          ? say("PM couldn’t check every account")
          : things
            ? undefined
            : say("Settings → Connectors, any time."),
    },
    {
      step: "projects",
      icon: "layers",
      name: say("Projects"),
      value: found > 0 ? say("{found} found", { found }) : say("None yet"),
      look: true,
    },
    {
      step: "think",
      icon: "computer",
      name: say("AI"),
      value: thinking,
      more:
        !again && (places.later || !ready) ? say("Settings → AI & Models, any time.") : undefined,
    },
    { step: "vault", icon: "key", name: say("Your vault"), value: vaultWords },
    ...choices.assistant.map((c) => ({ ...c, step: "assistant" })),
    ...choices.day.map((c) => ({ ...c, step: "day" })),
    ...choices.lock.map((c) => ({ ...c, step: "lock" })),
    {
      step: "much",
      icon: "sliders",
      name: say("Setup"),
      value: LEVEL_NAMES[level],
      more: sayCount(steps.length, "{n} step", "{n} steps"),
    },
  ].filter((c) => c.step === "much" || steps.includes(c.step)) as Chosen[];

  // Every page has the same frame, and its options end at the frame's right edge, over Continue. What there
  // is to choose stands beside its title in a column; cards and lists of their own fill the width under it;
  // and a picture of PM stands beside whatever changes how PM looks.
  const layout =
    WITH_EXAMPLE.includes(step) || step === "done"
      ? "example"
      : ["much", "think", "models"].includes(step) ||
          (step === "add" && linking === null) ||
          screen?.wide
        ? "full"
        : "beside";
  const next = steps[at + 1];
  // A page that links one thing goes back to the list, and on from there once there is something linked.
  const back =
    linking !== null
      ? () => openLinking(null)
      : at >= 0
        ? () => move(steps[at - 1] ?? "much")
        : null;
  const forward =
    linking !== null
      ? {
          words: say("Continue"),
          go: () => openLinking(null),
          off: !nowLinked && !(linking === "link" && feeds.length > 0),
        }
      : step === "done"
        ? {
            words: again ? say("Done") : say("Open PM"),
            go: () => void finish(),
            off: saving || !ready,
          }
        : {
            words: say("Continue"),
            go: () => move(next),
            off: saving || (step === "think" && !ready),
          };

  return (
    <div className="pm-page flex h-full flex-col">
      {/* App draws its own under setup, or not yet: a sign-in started here is followed here. */}
      <SignInStrip />
      <header className="shrink-0">
        <div className="setup-frame pt-4">
          <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="font-head text-sm font-semibold text-ink">
                {again ? say("Run setup again") : say("Welcome to PM")}
              </span>
              <StageBadge />
            </div>
            <div className="flex items-center gap-3">
              {at >= 0 && (
                <span className="font-num text-xs text-ink3">
                  {say("Step {x} of {n}", { x: at + 1, n: steps.length })}
                </span>
              )}
              {again && (
                <Button variant="tertiary" size="sm" onClick={() => void leave(onDone)}>
                  {say("Close setup")}
                </Button>
              )}
            </div>
          </div>
          <SetupProgress
            chapters={chapters}
            step={at >= 0 ? step : null}
            reached={(s) =>
              (written || reached.has(s) || (kept !== null && steps.indexOf(s) < at)) &&
              !saving &&
              (ready || steps.indexOf(s) < at)
            }
            onGo={move}
          />
        </div>
      </header>
      <main ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className="setup-frame setup-page" data-layout={layout}>
          <div className="setup-head">
            {/* A div of its own, because one that PM moves focus to has no ring (index.css). */}
            <div ref={heading} tabIndex={-1}>
              <h1 className="pm-h1">{screen ? screen.title : title[step as OwnStep]}</h1>
            </div>
            {saying && <p className="mt-2 text-sm text-ink3">{saying}</p>}
          </div>
          {layout === "example" && <LookExample />}

          <div className="setup-body min-w-0">
            {step === "much" && (
              <HowMuchStep
                again={again}
                level={level}
                onLevel={setLevel}
                stepsOf={(l) => planFor(l).flatMap((c) => c.steps).length}
                resume={resume}
              />
            )}
            {screen && (
              <SettingsStep
                key={step}
                screen={screen}
                level={level}
                features={features}
                onTab={toTab}
                onSection={toSection}
                onError={setError}
              />
            )}
            {step === "look" && (
              <div className="space-y-5">
                <LookPicker />
                <SchemePicker />
                <ModeCards />
              </div>
            )}
            {step === "add" && linking === null && (
              <AddStep
                again={again || vaultWritten}
                pending={pending}
                setPending={setPending}
                folders={folders}
                icloud={icloud}
                feeds={feeds}
                signIns={signIns}
                owner={owner}
                onOpen={openLinking}
                onAddAnother={(service) => openLinking(service, true)}
                onAddLink={() => openLinking("link")}
                onAddFolder={addFolderNow}
                onError={setError}
              />
            )}
            {step === "add" && linking === "link" && <IcsFeedSubscription />}
            {step === "add" && linking !== null && linking !== "link" && (
              // Its own per service: "Also from Google" goes from one straight to the next.
              <SignInGuide
                key={linking}
                service={linking}
                had={had}
                signIns={signIns}
                onOpen={openLinking}
              />
            )}
            {step === "projects" && <ProjectsStep projects={projects} />}
            {step === "think" && (
              <ThinkStep
                again={again}
                places={places}
                onTick={tick}
                apiKey={key}
                setApiKey={(next) => {
                  setUsed(false);
                  setKey(next);
                }}
                keySaved={keyAlreadySet}
                models={models}
                localAi={localAi}
                localReady={localReady}
                onLocalReady={setLocalReady}
                dp={dp}
                hasKey={hasKey}
                cloudReady={cloudReady}
                onError={setError}
                onSaveKey={() => void saveKey()}
                onUse={() => void putToUse()}
                onTurnOnLocal={() => void turnOnLocal()}
                used={used}
                busy={saving}
              />
            )}
            {step === "models" && (
              <ModelsStep
                dp={dp}
                openRouterKey={keyAlreadySet}
                onKeys={() => move("think")}
                onError={setError}
              />
            )}
            {step === "vault" && vaultWritten && !joinedVault && (
              <p className="text-sm text-ink2">
                {say(
                  "{vaultWords}. It is set, and PM has begun to read. To change it, open Settings → Data & Security, or Settings → Search for the language, after setup.",
                  { vaultWords },
                )}
              </p>
            )}
            {step === "vault" && (!vaultWritten || joinedVault) && (
              <VaultStep
                joined={joinedVault}
                filesEncrypted={filesEncrypted}
                encrypt={encryptFiles}
                setEncrypt={setEncryptFiles}
                languages={langOpts}
                language={embedderId}
                setLanguage={setEmbedderId}
              />
            )}
            {step === "sees" && <SeesStep />}
            {step === "done" && <DoneStep chosen={chosen} disabled={saving} onGo={move} />}
          </div>
        </div>
      </main>

      <footer className="shrink-0 border-t border-rule">
        <div className="setup-frame py-3">
          {error && (
            <Callout as="p" size="md" className="mb-3 break-words">
              {error}
            </Callout>
          )}
          <div className="setup-foot">
            {step === "add" && linking === null && !again && nothingAdded && (
              <Button variant="tertiary" onClick={() => go(next)}>
                {say("Skip for now")}
              </Button>
            )}
            {screen && written && (
              <Button variant="tertiary" onClick={() => move("done")} disabled={saving}>
                {say("Skip the rest")}
              </Button>
            )}
            {(step === "think" || step === "done") && !ready && (
              <p className="min-w-0 text-sm text-ink3">{waitingFor}</p>
            )}
            <div className="setup-foot-go">
              {back && (
                <Button
                  variant="secondary"
                  size="lg"
                  onClick={back}
                  disabled={saving && linking === null}
                >
                  {say("Back")}
                </Button>
              )}
              <Button variant="primary" size="lg" onClick={forward.go} disabled={forward.off}>
                {saving && linking === null ? say("Saving…") : forward.words}
              </Button>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}

/** "Alpha" or "Beta" behind PM's name, and what that means. */
function StageBadge() {
  const stage = releaseStage(useAppVersion());
  if (!stage) return null;
  const alpha = stage === "alpha";
  return (
    <span
      title={
        alpha
          ? say(
              "PM is in alpha — under active development; expect rough edges and changes between updates.",
            )
          : say("PM is in beta: made for every day, but some things still change or go wrong.")
      }
      className="pm-badge rounded-[var(--radius-sm)] border border-ink4 px-1.5 text-xs text-ink3"
    >
      {alpha ? say("Alpha") : say("Beta")}
    </span>
  );
}
