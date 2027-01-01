// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's way to a model on this computer, for somebody who has none yet: get Ollama, get a model, try it.
// PM finds Ollama by itself, offers the model it would pick, and hands a model that is there or on its way
// to chat and background work. Who answers first is asked elsewhere (SetupFlow writes that), so nothing
// here touches the order of anybody's list. Run again over a vault in use, connecting needs a press too.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { formatBytes } from "../../lib/format";
import {
  getLocalLlmConfig,
  listLocalLlmModels,
  localModelRecommendations,
  setLocalLlmEndpoint,
  setLocalLlmRoleModel,
} from "../../lib/ipc";
import { openLink } from "../../lib/linkFailure";
import { inOllamaCloud, rememberServed } from "../../lib/ollamaCloud";
import { plainModelName } from "../../lib/plainModelName";
import { PLATFORM } from "../../lib/setupGuide";
import type {
  LocalLlmConfig,
  LocalRecommendation,
  LocalRecommendations,
  LocalServedModel,
} from "../../lib/types";
import { tuningFor } from "../../lib/workbenchGuide";
import { IngestProgress } from "../IngestProgress";
import { CommandLine } from "../localai/CommandLine";
import { nothingSentence } from "../localai/pickWords";
import { installedButIdle, runnerOf, shownPick } from "../localai/readiness";
import { TermsDialog } from "../localai/TermsDialog";
import { usePull } from "../localai/usePull";
import { useRoleTests } from "../localai/useRoleTests";
import { useServerDetect } from "../localai/useServerDetect";
import { Button, Callout, cn, Explain, Select } from "../ui";
import { withCode } from "../withCode";
import { OnboardingLocalConnect } from "./OnboardingLocalConnect";
import { say, sayWith } from "../../kit/lib/words";

/** How often PM looks for a server, or asks the one it has what it holds, while this is open. */
const EVERY_MS = 5_000;

const LINUX_INSTALL = "curl -fsSL https://ollama.com/install.sh | sh";

const HOW: Record<typeof PLATFORM, string> = {
  windows: say(
    "A free program that runs AI models on your computer. Download it, open the file and press Install. PM notices by itself when it is there.",
  ),
  mac: say(
    "A free program that runs AI models on your computer. Download it, move it to Applications and open it. PM notices by itself when it is there.",
  ),
  linux: say(
    "A free program that runs AI models on your computer. Copy this line into a terminal. PM notices by itself when it is there.",
  ),
};

/** What to pull for a model: the build for the graphics card, where there is one. */
const tagOf = (r: LocalRecommendation) => r.gpu_pull?.tag ?? r.ollama_pull;

type State = "done" | "now" | "wait";

export function LocalGuide({
  again,
  onReady,
}: {
  again: boolean;
  /** There is a model for PM to use here, or it is on its way. */
  onReady: (ready: boolean) => void;
}) {
  const [config, setConfig] = useState<LocalLlmConfig | null>(null);
  // null until the server has said what it holds, and again once it stops answering.
  const [served, setServed] = useState<LocalServedModel[] | null>(null);
  const [recs, setRecs] = useState<LocalRecommendations | null>(null);
  const [scanned, setScanned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [other, setOther] = useState(false);
  const [choosing, setChoosing] = useState(false);
  // A model chosen in "Choose another" that has still to be downloaded: its pull tag.
  const [wanted, setWanted] = useState<string | null>(null);
  const [epoch, setEpoch] = useState(0);

  const url = config?.base_url ?? null;
  const detect = useServerDetect(config === null ? null : !!url);
  const look = detect.detect;

  const readServed = useCallback(async () => {
    try {
      const now = await listLocalLlmModels();
      rememberServed(now);
      setServed(now);
    } catch {
      setServed(null);
    }
  }, []);
  const reload = useCallback(async () => {
    const now = await getLocalLlmConfig();
    setConfig(now);
    if (now?.base_url) await readServed();
    else setServed(null);
  }, [readServed]);
  const readRecs = useCallback(async () => {
    try {
      setRecs(await localModelRecommendations());
    } catch {
      /* the model is then chosen by hand */
    } finally {
      setScanned(true);
    }
  }, []);
  useEffect(() => {
    reload().catch((e) => setError(String(e)));
    void readRecs();
  }, [reload, readRecs]);

  const known = config !== null;
  useEffect(() => {
    if (!known) return;
    const id = setInterval(() => void (url ? readServed() : look()), EVERY_MS);
    return () => clearInterval(id);
  }, [known, url, readServed, look]);

  const pull = usePull({
    recs,
    onRecs: setRecs,
    onReload: reload,
    onRefreshRecs: readRecs,
    onError: setError,
  });
  const tests = useRoleTests(epoch);

  const own = (served ?? []).filter((m) => !m.embedding && !inOllamaCloud(m.id, served ?? []));
  const has = (id: string) => own.some((m) => m.id.toLowerCase() === id.toLowerCase());
  const pick = shownPick(recs);
  const bound = config?.chat_model?.trim() || config?.background_model?.trim() || null;
  const coming = pull.pulling;
  const isThere = !!bound && (served ?? []).some((m) => m.id.toLowerCase() === bound.toLowerCase());
  const ready = isThere || (!!bound && coming === bound);
  useEffect(() => onReady(ready), [ready, onReady]);

  // Run again, nothing is written by looking: only once a button here has been pressed.
  const [touched, setTouched] = useState(!again);
  const connect = useCallback(
    async (to: string) => {
      setTouched(true);
      setBusy(true);
      setError(null);
      try {
        await setLocalLlmEndpoint(to);
        setEpoch((n) => n + 1);
        await reload();
        void readRecs();
      } catch (e) {
        setError(String(e));
      } finally {
        setBusy(false);
      }
    },
    [reload, readRecs],
  );

  /** Chat and background work get `model`, or none (""). */
  const give = useCallback(async (model: string) => {
    setError(null);
    try {
      await setLocalLlmRoleModel("chat", model);
      await setLocalLlmRoleModel("background", model);
      setConfig((c) => c && { ...c, chat_model: model, background_model: model });
    } catch (e) {
      setError(String(e));
    }
  }, []);

  // Ollama before the others: the one PM can download into.
  const found =
    detect.detected?.find((d) => runnerOf(d.url) === "Ollama") ?? detect.detected?.[0] ?? null;
  const foundUrl = found?.url ?? null;
  // Each address, model and download is acted on once, so a write that fails isn't tried for ever.
  const tried = useRef(new Set<string>());
  const once = (what: string) => {
    if (tried.current.has(what)) return false;
    tried.current.add(what);
    return true;
  };
  useEffect(() => {
    if (again || other || url || !foundUrl) return;
    if (once(`connect ${foundUrl}`)) void connect(foundUrl);
  }, [again, other, url, foundUrl, connect]);

  // A model that is already here is used at once, PM's pick before the rest; and so is one on its way.
  const here =
    pick?.kind === "owned" && has(pick.id) ? pick.id : scanned ? (own[0]?.id ?? null) : null;
  const next = coming ?? here;
  useEffect(() => {
    if (!touched || !url || !next || (bound && (isThere || bound === next))) return;
    if (once(["use", url, next].join("\n"))) void give(next);
  }, [touched, url, next, bound, isThere, give]);

  function use(value: string) {
    setChoosing(false);
    if (!value) return;
    if (has(value)) {
      setWanted(null);
      tests.clearTest("chat");
      void give(value);
    } else setWanted(value);
  }

  async function stop() {
    const was = coming;
    pull.cancel();
    if (was && bound === was) await give("");
    if (was) tried.current.delete(`use ${url} ${was}`);
  }

  const runner = runnerOf(url);
  const offers = (recs?.curated ?? []).filter(
    (r) => tagOf(r) && (r.fit.verdict === "comfortable" || r.fit.verdict === "tight"),
  );
  const nameOf = (id: string) =>
    (pick && (pick.kind === "owned" ? pick.id : pick.tag) === id ? pick.display_name : null) ??
    recs?.curated.find((r) => r.ollama_pull === id || r.gpu_pull?.tag === id)?.display_name ??
    plainModelName(id);
  const get =
    wanted !== null
      ? { tag: wanted, rec: offers.find((r) => tagOf(r) === wanted), gb: null }
      : pick?.kind === "catalogue"
        ? {
            tag: pick.tag,
            rec: recs?.curated.find((r) => r.repo === pick.repo),
            gb: pick.download_gb,
          }
        : null;

  // ---- The three steps --------------------------------------------------------------------------

  const answers = !!url && served !== null;
  const one: State = answers ? "done" : "now";
  const two: State = !answers ? "wait" : isThere && !coming && !wanted ? "done" : "now";
  const three: State = two !== "done" ? "wait" : "now";
  const test = tests.tests.chat;
  const passed = test?.result?.ok === true;

  const idle = installedButIdle(recs);
  const server = runner ?? say("Your model server");
  const looking = <span className="text-sm text-ink3">{say("Looking for it…")}</span>;

  let first: ReactNode = null;
  if (!answers) {
    first = url ? (
      <>
        <p>{say("{server} isn't answering. Open it, and PM goes on by itself.", { server })}</p>
        {looking}
      </>
    ) : found ? (
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" disabled={busy} onClick={() => void connect(found.url)}>
          {busy
            ? say("Connecting…")
            : say("Use {name}", { name: runnerOf(found.url) ?? found.label })}
        </Button>
        <span className="text-sm text-ink3">{say("It is running on this computer.")}</span>
      </div>
    ) : idle === "Ollama" ? (
      <>
        <p>{say("It is on this computer already. Open it, and PM goes on by itself.")}</p>
        {looking}
      </>
    ) : (
      <>
        <p>{HOW[PLATFORM]}</p>
        {PLATFORM === "linux" && <CommandLine command={LINUX_INSTALL} />}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {PLATFORM !== "linux" && (
            <Button variant="primary" onClick={() => openLink("https://ollama.com/download")}>
              {say("Download Ollama")}
            </Button>
          )}
          {looking}
        </div>
      </>
    );
  }

  const another = (own.length > 1 || offers.length > 1 || (own.length > 0 && offers.length > 0)) &&
    !coming && (
      <Button variant="tertiary" className="-ml-3" onClick={() => setChoosing(true)}>
        {say("Choose another")}
      </Button>
    );
  const chooser = (
    <Select
      aria-label={say("Model")}
      value={wanted ?? (isThere ? (bound ?? "") : "")}
      onChange={(e) => use(e.target.value)}
      className="w-full max-w-md"
    >
      <option value="">{say("Choose a model")}</option>
      {own.length > 0 && (
        <optgroup label={say("On this computer")}>
          {own.map((m) => (
            <option key={m.id} value={m.id}>
              {nameOf(m.id)}
            </option>
          ))}
        </optgroup>
      )}
      {runner === "Ollama" && (
        <optgroup label={say("To download")}>
          {offers
            .filter((r) => !has(tagOf(r)!))
            .map((r) => (
              <option key={r.repo} value={tagOf(r)!}>
                {r.display_name}
              </option>
            ))}
        </optgroup>
      )}
    </Select>
  );

  let second: ReactNode;
  const prog = pull.pullProg;
  if (two === "wait") {
    second = <p>{say("PM looks at your computer and picks one that runs well on it.")}</p>;
  } else if (coming) {
    const pct = prog?.total_bytes
      ? Math.min(100, Math.round((100 * (prog.completed_bytes ?? 0)) / prog.total_bytes))
      : null;
    second = (
      <>
        <IngestProgress
          processed={pct ?? 0}
          total={pct === null ? null : 100}
          mode="percent"
          startedAt={pull.startedAt ?? undefined}
          label={say("Downloading {name}", { name: nameOf(coming) })}
        />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="text-sm text-ink3">
            {prog?.total_bytes
              ? say("{done} of {all}. You can go on, it downloads meanwhile.", {
                  done: formatBytes(prog.completed_bytes),
                  all: formatBytes(prog.total_bytes),
                })
              : say("You can go on, it downloads meanwhile.")}
          </span>
          <Button variant="tertiary" onClick={() => void stop()}>
            {say("Cancel")}
          </Button>
        </div>
      </>
    );
  } else if (two === "done") {
    second = choosing ? chooser : another;
  } else if (here && !wanted && !choosing) {
    second = (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button variant="primary" onClick={() => void give(here)}>
          {say("Use {name}", { name: nameOf(here) })}
        </Button>
        {another}
      </div>
    );
  } else if (!scanned) {
    second = <p>{say("Looking at your computer…")}</p>;
  } else if (runner !== "Ollama") {
    second = (
      <p>
        {say("{server} has no model PM can use yet. Load one there, and PM sees it.", { server })}
      </p>
    );
  } else {
    second = (
      <>
        {get ? (
          <p>
            {wanted === null
              ? sayWith("PM’s pick for this computer is <b>{name}</b>.", {
                  b: (c) => <strong className="font-semibold text-ink">{c}</strong>,
                  name: nameOf(get.tag),
                })
              : sayWith("You chose <b>{name}</b>.", {
                  b: (c) => <strong className="font-semibold text-ink">{c}</strong>,
                  name: nameOf(get.tag),
                })}
          </p>
        ) : (
          <p>
            {recs?.pick?.kind === "nothing"
              ? nothingSentence(recs.pick, recs, false)
              : say("PM couldn’t read this computer, so choose one yourself.")}
          </p>
        )}
        {choosing || (!get && offers.length > 0) ? (
          chooser
        ) : (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {get?.rec && (
              <Button
                variant="primary"
                onClick={() => {
                  setTouched(true);
                  if (get.rec) pull.requestPull(get.rec, get.tag, "start");
                }}
              >
                {get.gb !== null
                  ? say("Download, {n} GB", { n: get.gb.toFixed(1) })
                  : say("Download")}
              </Button>
            )}
            {another}
          </div>
        )}
      </>
    );
  }

  const context = pick?.fit.context ?? null;
  const tuning =
    runner && context !== null && context > 4096 ? tuningFor(runner, PLATFORM, context) : null;
  const third =
    three === "wait" ? (
      <p>{say("PM asks it a question and shows you the answer.")}</p>
    ) : (
      <>
        {test?.result?.reply && passed && (
          <blockquote className="border-l-2 border-rule pl-3 text-sm text-ink">
            {test.result.reply}
          </blockquote>
        )}
        {(test?.error || (test?.result && !passed)) && (
          <Callout>{test.error ?? test.result?.message ?? say("It gave no answer.")}</Callout>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button
            variant={passed || again ? "secondary" : "primary"}
            disabled={tests.testing !== null}
            onClick={() => void tests.runTest("chat")}
          >
            {tests.testing !== null
              ? say("Asking it…")
              : test
                ? say("Ask it again")
                : say("Ask it a question")}
          </Button>
          {tests.testing !== null && (
            <span className="text-sm text-ink3">
              {say("The first answer can take a minute, while the model loads.")}
            </span>
          )}
          {tuning && (
            <span className="inline-flex items-center gap-1 text-sm text-ink3">
              {say("One setting helps it read longer texts.")}
              <Explain title={say("How do I change it?")}>
                <p>{withCode(tuning.context)}</p>
              </Explain>
            </span>
          )}
        </div>
      </>
    );

  if (other) {
    return (
      <Panel
        sub={say("LM Studio, llama-server or any other program with an OpenAI-compatible address.")}
      >
        <OnboardingLocalConnect
          askFirst={again}
          onConfigured={(ok) => {
            if (ok) void reload().catch((e) => setError(String(e)));
          }}
        />
        {ready && (
          <p role="status" className="text-sm text-ink2">
            {say("✓ A model on this computer is set up.")}
          </p>
        )}
        <div className="-ml-2">
          <Button variant="tertiary" onClick={() => setOther(false)}>
            {say("Back to the three steps")}
          </Button>
        </div>
      </Panel>
    );
  }

  return (
    <Panel sub={say("Three steps, once.")}>
      <ol className="divide-y divide-rule border-t border-rule">
        <Step
          n={1}
          state={one}
          title={one === "done" ? say("{server} is running", { server }) : say("Get Ollama")}
        >
          {first}
        </Step>
        <Step
          n={2}
          state={two}
          title={
            coming
              ? say("Downloading {name}", { name: nameOf(coming) })
              : two === "done" && bound
                ? say("{name} is here", { name: nameOf(bound) })
                : say("Get a model")
          }
        >
          {second}
        </Step>
        <Step
          n={3}
          state={passed && three === "now" ? "done" : three}
          title={passed && three === "now" ? say("It answers") : say("Try it")}
        >
          {third}
        </Step>
      </ol>
      {error && <Callout className="break-words">{error}</Callout>}
      <div className="-ml-2">
        <Button variant="tertiary" onClick={() => setOther(true)}>
          {say("I already use LM Studio or another program")}
        </Button>
      </div>
      <TermsDialog pull={pull} />
    </Panel>
  );
}

function Panel({ sub, children }: { sub: string; children: ReactNode }) {
  return (
    <section aria-labelledby="setup-local" className="setup-panel">
      <div>
        <h2 id="setup-local" className="font-head text-lg font-semibold text-ink">
          {say("Set up this computer")}
        </h2>
        <p className="text-sm text-ink2">{sub}</p>
      </div>
      {children}
    </section>
  );
}

function Step({
  n,
  state,
  title,
  children,
}: {
  n: number;
  state: State;
  title: string;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-4 py-4" aria-current={state === "now" ? "step" : undefined}>
      <span aria-hidden className={cn("setup-step-n", `setup-step-${state}`)}>
        {state === "done" ? "✓" : n}
      </span>
      <div className="min-w-0 flex-1 space-y-2 text-sm text-ink2">
        {/* Spoken when it changes: Ollama found, a model here. */}
        <h3 aria-live="polite" className="pt-1 font-semibold text-ink">
          {title}
        </h3>
        {children}
      </div>
    </li>
  );
}
