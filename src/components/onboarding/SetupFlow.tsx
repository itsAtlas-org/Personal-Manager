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
} from "../../lib/types";
import { useMcpOffered } from "../../lib/mcpOffered";
import { SettingsPendingProvider, useSettingsPending } from "../../lib/settingsPending";
import { useMeetingsOn, useVoiceInputOn } from "../../lib/dictation/on";
import { useDirectProviders } from "../../lib/useDirectProviders";
import { LOOK_NAMES, MODE_WORDS, accentName, useTheme } from "../../theme";
import { IcsFeedSubscription } from "../IcsFeedSubscription";
import { ExampleFocus } from "../look/ExampleFocus";
import { LookAbout, LookPicker, ModeCards, SchemePicker } from "../look/LookPicker";
import type { SettingsTab } from "../settings/registry";
import { SignInStrip } from "../SignInStrip";
import { Button, Callout } from "../ui";
import { appLanguage } from "../../kit/lib/words";
import { AddStep } from "./AddStep";
import { foundProjects } from "./foundProjects";
import { HowMuchStep } from "./HowMuchStep";
import { ModelsStep } from "./ModelsStep";
import { ProjectsStep } from "./ProjectsStep";
import { SettingsStep } from "./SettingsStep";
import { SetupProgress } from "./SetupProgress";
import { suggestedSearch } from "./suggestedSearch";
import {
  chaptersOf,
  LEVEL_NAMES,
  readPlace,
  screenOf,
  screenWith,
  stepFor,
  writePlace,
  type Level,
  type OwnStep,
} from "./setupScreens";
import { SignInGuide } from "./SignInGuide";
import { addedSince, isWhole, linkedName, SERVICES, SINGLES, type Service } from "./signInSteps";
import { NOWHERE, ThinkStep, ticked, type Places } from "./ThinkStep";
import { useSignIns } from "./useSignIns";
import { VaultStep } from "./VaultStep";
import { say, sayCommas, sayCount } from "../../kit/lib/words";

export interface SetupFlowProps {
  /** Leave setup: PM opens on Focus (first run), or goes back to what was behind it (`again`). */
  onDone: () => void;
  /** Run from Settings, over a vault in use. It then changes only what the person changes on its way
   *  through: it never touches the vault, its language, its encryption or anything saved. */
  again?: boolean;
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

function Flow({ onDone, again = false }: SetupFlowProps) {
  const [projects, setProjects] = useState<ProjectOverview[]>([]);
  const found = foundProjects(projects).length;
  const pendingEdits = useSettingsPending();
  // The Local AI switch (D7): "On this computer" switches it on for a brand-new user.
  const localAi = useLocalAiSwitch();
  const localShown = localAiShown(localAi);
  const apps = useMcpOffered();
  const voice = [useVoiceInputOn(), useMeetingsOn()].includes(true);
  const features = useMemo(() => ({ localAi: localShown, apps, voice }), [localShown, apps, voice]);

  const [level, setLevel] = useState<Level>("quick");
  // Screens this level leaves out that a link led to.
  const [also, setAlso] = useState<readonly string[]>([]);
  const [places, setPlaces] = useState<Places>(NOWHERE);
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
      projects: again || found > 0,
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
  const [step, setStep] = useState("much");
  const at = steps.indexOf(step);
  const screen = screenOf(step);
  const [reached, setReached] = useState<ReadonlySet<string>>(new Set());
  // Where the last run was left. A first run has none: what it was leaves nothing to go on from.
  const [left] = useState(() => (again ? readPlace() : null));
  // Written on the way, on a first run with Settings' screens in it.
  const [vaultWritten, setVaultWritten] = useState(false);
  const { system, accent, mode, modePref } = useTheme();

  const [key, setKey] = useState("");
  const [keyAlreadySet, setKeyAlreadySet] = useState(false);
  const [localReady, setLocalReady] = useState(false);
  // The model each job would use on OpenRouter, for the backup that the keys offer.
  const [models, setModels] = useState<{ chat?: string; background?: string }>({});
  // Run again: the button that puts the ticked places to work has just done it.
  const [used, setUsed] = useState(false);
  // Setup switched it on itself, so finishing with another choice switches it back off. A switch that
  // was already on (an existing local user back in setup) is theirs, and left.
  const switchedOnHere = useRef(false);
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
  const [pending, setPending] = useState<string[]>([]);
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
        setEmbedderId(suggestedSearch(lo, appLanguage()));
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
  }, []);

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
  // Kept from here on, so that closing the window half-way through all of it costs nothing.
  const written = again || vaultWritten;
  useEffect(() => {
    if (written && step !== "much") writePlace({ level, step });
  }, [written, level, step]);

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
  // What `place` was last given on this run. Later pages change the lists, so it isn't done twice.
  const placed = useRef("");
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
      writePlace(null);
      onDone();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  const title: Record<OwnStep, string> = {
    much: again
      ? say("How much do you want to go through?")
      : say("How much do you want to set up?"),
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
    projects: found > 0 ? say("What PM has found") : say("Your projects"),
    think: say("Where should PM's AI run?"),
    models: say("Which model does what?"),
    vault: joinedVault ? say("What is yours alone here?") : say("How should PM keep your files?"),
    done: again ? say("That's everything") : say("You're set"),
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
            : screen?.say;

  const recap: { step: OwnStep; name: string; value: string }[] = [
    {
      step: "much",
      name: say("Setup"),
      value: say("{level}, {n} steps", { level: LEVEL_NAMES[level], n: steps.length }),
    },
    {
      step: "look",
      name: say("Look"),
      value: sayCommas([LOOK_NAMES[system].name, accentName(accent), MODE_NAMES[modePref]]),
    },
    {
      step: "add",
      name: say("Your things"),
      value:
        sayCommas(
          [
            ...linkedNames,
            pending.length + folders.length > 0 &&
              sayCount(pending.length + folders.length, "{n} folder", "{n} folders"),
            feeds.length > 0 && sayCount(feeds.length, "{n} calendar link", "{n} calendar links"),
            signIns.loaded &&
              !SINGLES.every(signIns.known) &&
              say("PM couldn’t check every account"),
          ].filter(Boolean),
        ) || say("Nothing yet. Settings → Connectors, any time."),
    },
    ...(steps.includes("projects")
      ? [
          {
            step: "projects" as const,
            name: say("Projects"),
            value: found > 0 ? say("{found} found", { found }) : say("None yet"),
          },
        ]
      : []),
    {
      step: "think",
      name: say("AI"),
      value: again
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
          ? say("Later. Settings → AI & Models, any time.")
          : sayCommas(
              [
                places.cloud && cloudReady && say("in the cloud"),
                places.local && localReady && say("on this computer"),
              ].filter(Boolean),
            ),
    },
    ...(again
      ? []
      : [
          {
            step: "vault" as const,
            name: say("Your vault"),
            value: vaultWords,
          },
        ]),
  ];

  // Every step begins at the same edge; the look has a page to show and takes more room. Words keep to a
  // readable line.
  const wide = step === "look" ? "max-w-[88rem]" : "max-w-5xl min-[90rem]:max-w-6xl";
  const words = linking !== null || step === "projects" || step === "vault" || step === "done";

  return (
    <div className="pm-page flex h-full flex-col">
      {/* App draws its own under setup, or not yet: a sign-in started here is followed here. */}
      <SignInStrip />
      <header className="shrink-0">
        <div className="mx-auto w-full max-w-[88rem] px-6 pt-4">
          <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="font-head text-sm font-semibold text-ink">
                {again ? say("Run setup again") : say("Welcome to PM")}
              </span>
              <span
                title={say(
                  "PM is in alpha — under active development; expect rough edges and changes between updates.",
                )}
                className="pm-badge rounded-[var(--radius-sm)] border border-ink4 px-1.5 text-xs text-ink3"
              >
                {say("Alpha")}
              </span>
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
              (written || reached.has(s)) && !saving && (ready || steps.indexOf(s) < at)
            }
            onGo={move}
          />
        </div>
      </header>
      <main ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className={`setup-page mx-auto w-full px-6 pb-6 ${wide}`}>
          {/* A div of its own, because one that PM moves focus to has no ring (index.css). */}
          <div ref={heading} tabIndex={-1}>
            <h1 className="pm-h1">{screen ? screen.title : title[step as OwnStep]}</h1>
          </div>
          {saying && <p className="mt-2 text-sm text-ink3">{saying}</p>}

          <div className={words ? "mt-5 max-w-3xl" : "mt-5"}>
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
              <div className="setup-look">
                <div className="min-w-0 space-y-5">
                  <LookPicker />
                  <SchemePicker />
                  <ModeCards />
                </div>
                <figure className="min-w-0">
                  <ExampleFocus
                    label={say("An example Focus page in {name}, {accent}, {mode}", {
                      name: LOOK_NAMES[system].name,
                      accent: accentName(accent),
                      mode: MODE_WORDS[mode],
                    })}
                  />
                  <figcaption className="mt-3 flex flex-wrap items-baseline gap-x-2 px-1">
                    <span className="font-head font-semibold text-ink">
                      {LOOK_NAMES[system].name}
                    </span>
                    <LookAbout />
                  </figcaption>
                </figure>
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
                again={again}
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
            {step === "done" && (
              <dl className="divide-y divide-rule border-y border-rule">
                {recap.map((r) => (
                  <div key={r.step} className="flex items-center gap-3 py-3">
                    <dt className="w-28 shrink-0 text-sm text-ink3">{r.name}</dt>
                    <dd className="min-w-0 flex-1 text-sm text-ink">{r.value}</dd>
                    <dd>
                      <Button
                        variant="tertiary"
                        size="sm"
                        aria-label={
                          r.step === "projects"
                            ? say("See {name}", { name: r.name.toLowerCase() })
                            : say("Change {name}", { name: r.name.toLowerCase() })
                        }
                        onClick={() => move(r.step)}
                        disabled={saving}
                      >
                        {r.step === "projects" ? say("See") : say("Change")}
                      </Button>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </div>
      </main>

      <footer className="shrink-0 border-t border-rule">
        <div className={`mx-auto w-full px-6 py-3 ${wide}`}>
          {error && (
            <Callout as="p" size="md" className="mb-3 break-words">
              {error}
            </Callout>
          )}
          {linking !== null ? (
            // One way out, whether it was linked or left for later: a sign-in still waiting goes on.
            <Button variant={nowLinked ? "primary" : "secondary"} onClick={() => openLinking(null)}>
              {say("Back to the list")}
            </Button>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              {at >= 0 && (
                <Button
                  variant="tertiary"
                  onClick={() => move(steps[at - 1] ?? "much")}
                  disabled={saving}
                >
                  {say("Back")}
                </Button>
              )}
              {step === "done" ? (
                <Button
                  variant="primary"
                  size="lg"
                  onClick={() => void finish()}
                  disabled={saving || !ready}
                >
                  {saving ? say("Saving…") : again ? say("Done") : say("Open PM")}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="lg"
                  onClick={() => move(steps[at + 1])}
                  disabled={saving || (step === "think" && !ready)}
                >
                  {saving ? say("Saving…") : say("Continue")}
                </Button>
              )}
              {step === "add" && !again && nothingAdded && (
                <Button variant="tertiary" onClick={() => go(steps[at + 1])}>
                  {say("Skip for now")}
                </Button>
              )}
              {screen && written && (
                <Button variant="tertiary" onClick={() => move("done")} disabled={saving}>
                  {say("Skip the rest")}
                </Button>
              )}
              {(step === "think" || step === "done") && !ready && (
                <p className="text-sm text-ink3">{waitingFor}</p>
              )}
            </div>
          )}
        </div>
      </footer>
    </div>
  );
}
