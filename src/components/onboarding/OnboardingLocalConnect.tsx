// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";
import {
  checkLocalLlmEndpoint,
  probeLocalLlmPorts,
  listLocalLlmModels,
  setLocalLlmEndpoint,
  setLocalLlmRoleModel,
} from "../../lib/ipc";
import { inOllamaCloud, needsCloudAsk, rememberServed } from "../../lib/ollamaCloud";
import { placeThisComputer } from "../../lib/routeSteps";
import { CloudModelDialog, type CloudAsk } from "../localai/CloudModelDialog";
import { inCloudName } from "../localai/measureWords";
import { Button, Input, Select } from "../ui";
import { say, sayWith } from "../../kit/lib/words";

/**
 * The "On this device" onboarding pane: connect a local OpenAI-compatible server (Ollama / LM
 * Studio / llama-server) and pick a model, so a user can start PM with no cloud key (#295). It
 * composes the existing local-AI IPC — nothing new backend-side — and reports readiness up via
 * `onConfigured` (true once an endpoint + a chat model are set and routing is pointed local). The
 * full controls live in Settings → AI & Models afterwards; this is just enough to get started.
 */
export function OnboardingLocalConnect({
  onConfigured,
  askFirst = false,
}: {
  onConfigured: (ready: boolean) => void;
  /** Setup run again: connecting picks no model by itself, so the one in use is never replaced. */
  askFirst?: boolean;
}) {
  const [url, setUrl] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [models, setModels] = useState<string[] | null>(null);
  // The endpoint serves models, but every one of them is an embedder — a distinct state from
  // "no models at all", and the user needs a different instruction.
  const [embeddersOnly, setEmbeddersOnly] = useState(false);
  const [model, setModel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [cloudAsk, setCloudAsk] = useState<CloudAsk | null>(null);
  // The server answers on the network as well as on this computer. Connect's check asks for that
  // (#1214), so what it finds is said here, as the Local AI tab's Check says it.
  const [exposure, setExposure] = useState<string | null>(null);

  // Auto-detect a running server on mount so the common case is one click.
  useEffect(() => {
    void (async () => {
      try {
        const found = await probeLocalLlmPorts();
        if (found.length > 0) setUrl(found[0].url);
      } catch {
        /* ignore — the user can type the address */
      }
    })();
  }, []);

  function resetConnection() {
    setModels(null);
    setModel("");
    setEmbeddersOnly(false);
    setExposure(null);
    onConfigured(false);
  }

  async function pick(m: string) {
    setModel(m);
    setError(null);
    try {
      await setLocalLlmRoleModel("chat", m);
      await setLocalLlmRoleModel("background", m);
      await placeThisComputer("chat", "local");
      await placeThisComputer("background", "local");
      onConfigured(true);
    } catch (e) {
      setError(String(e));
      onConfigured(false);
    }
  }

  /** A pick from the Select. Both jobs become Local only, so a model in Ollama's cloud is asked
   *  about first. */
  function choose(m: string) {
    if (!m) return;
    if (needsCloudAsk(m))
      setCloudAsk({ model: m, roles: ["chat", "background"], go: () => void pick(m) });
    else void pick(m);
  }

  async function connect() {
    setConnecting(true);
    setError(null);
    resetConnection();
    try {
      const check = await checkLocalLlmEndpoint(url);
      if (check.scheme_verdict === "refused_public_cleartext") {
        setError(
          say(
            "That's a public http address — PM won't send your data to it in the clear. Use a server on this machine or your private network.",
          ),
        );
        return;
      }
      if (!check.reachable) {
        setError(say("Couldn't reach that address — is your local model server running?"));
        return;
      }
      const saved = await setLocalLlmEndpoint(url);
      setUrl(saved);
      // The server's own list knows a copy that runs in Ollama's cloud under a name that doesn't say
      // so. Best-effort: without it the name's own tag still says.
      await listLocalLlmModels()
        .then(rememberServed)
        .catch(() => {});
      if (check.exposed_on_network) setExposure(check.message);
      // Offer — and auto-pick from — only what can actually answer a chat. `models` is everything
      // the server serves, and Ollama/LM Studio serve embedding models on the same endpoint; binding
      // one to both roles here would leave a first-run user with no cloud key silently unable to
      // chat. `assignable` is that list minus the embedders.
      setModels(check.assignable);
      setEmbeddersOnly(check.assignable.length === 0 && check.models.length > 0);
      // PM never picks a model in Ollama's cloud by itself. With only those, the person chooses.
      const own = check.assignable.find((m) => !inOllamaCloud(m));
      if (own && !askFirst) await pick(own);
    } catch (e) {
      setError(String(e));
    } finally {
      setConnecting(false);
    }
  }

  const onlyCloud = !!models?.length && models.every((m) => inOllamaCloud(m));

  return (
    <div className="mt-3 space-y-3">
      <p className="text-sm text-ink3">
        {inOllamaCloud(model)
          ? sayWith(
              "Run a model on your own machine with <link>Ollama</link>, LM Studio, or any OpenAI-compatible server, then point PM at it. The model picked below runs in Ollama's cloud, so what it reads leaves this computer. You can fine-tune this later in Settings → AI & Models.",
              {
                link: (c) => (
                  <a
                    href="https://ollama.com"
                    target="_blank"
                    rel="noreferrer"
                    className="text-accent-text underline hover:brightness-110"
                  >
                    {c}
                  </a>
                ),
              },
            )
          : !model && onlyCloud
            ? sayWith(
                "Run a model on your own machine with <link>Ollama</link>, LM Studio, or any OpenAI-compatible server, then point PM at it. The models on that server run in Ollama's cloud, so what they read leaves this computer. You can fine-tune this later in Settings → AI & Models.",
                {
                  link: (c) => (
                    <a
                      href="https://ollama.com"
                      target="_blank"
                      rel="noreferrer"
                      className="text-accent-text underline hover:brightness-110"
                    >
                      {c}
                    </a>
                  ),
                },
              )
            : sayWith(
                "Run a model on your own machine with <link>Ollama</link>, LM Studio, or any OpenAI-compatible server, then point PM at it. With a server on this computer, nothing leaves it. You can fine-tune this later in Settings → AI & Models.",
                {
                  link: (c) => (
                    <a
                      href="https://ollama.com"
                      target="_blank"
                      rel="noreferrer"
                      className="text-accent-text underline hover:brightness-110"
                    >
                      {c}
                    </a>
                  ),
                },
              )}
      </p>
      <div className="flex items-center gap-2">
        <Input
          data-dictation="off"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            resetConnection();
          }}
          placeholder={say("http://localhost:11434")}
          aria-label={say("Server address")}
          className="flex-1"
        />
        <Button
          variant="secondary"
          onClick={() => void connect()}
          disabled={connecting || !url.trim()}
        >
          {connecting ? say("Connecting…") : say("Connect")}
        </Button>
      </div>

      {models !== null &&
        (models.length > 0 ? (
          <label className="block text-xs text-ink3">
            {say("Model")}
            <Select value={model} onChange={(e) => choose(e.target.value)} className="mt-1 w-full">
              {!model && <option value="">{say("Choose a model")}</option>}
              {models.map((m) => (
                <option key={m} value={m}>
                  {inOllamaCloud(m) ? inCloudName(m) : m}
                </option>
              ))}
            </Select>
          </label>
        ) : embeddersOnly ? (
          <p className="text-xs text-st-look">
            {sayWith(
              "Connected, but the only models that server has are embedding models — they turn text into numbers for search and can't hold a conversation. Pull a chat model (e.g. <code>ollama pull llama3</code>) and press Connect again.",
              { code: (c) => <code>{c}</code> },
            )}
          </p>
        ) : (
          <p className="text-xs text-st-look">
            {sayWith(
              "Connected, but that server has no models yet — pull one (e.g. <code>ollama pull llama3</code>) and press Connect again.",
              { code: (c) => <code>{c}</code> },
            )}
          </p>
        ))}

      <CloudModelDialog ask={cloudAsk} onClose={() => setCloudAsk(null)} />
      {exposure && <p className="text-xs text-st-look">{exposure}</p>}
      {error && <p className="text-xs text-st-due">{error}</p>}
    </div>
  );
}
