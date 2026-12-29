// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup: what every new download and every new vault goes through, and what "Run setup again" in Settings
// opens over a vault already in use (`again`).

import { useEffect, useRef, useState } from "react";
import {
  hasOpenRouterKey,
  languageOptions,
  setFilesEncrypted,
  setOnboardingDone,
  setOpenRouterKey,
  setVaultEmbedder,
  vaultStatus,
} from "../../lib/ipc";
import { refreshLocalAiSwitch, setLocalAiEnabled, useLocalAiSwitch } from "../../lib/localAiSwitch";
import { directReady } from "../../lib/directProviders";
import { placeThisComputer } from "../../lib/routeSteps";
import { PLATFORM } from "../../lib/setupGuide";
import { useDirectProviders } from "../../lib/useDirectProviders";
import type { LanguageOptions } from "../../lib/types";
import { OnboardingLocalConnect } from "./OnboardingLocalConnect";
import { OnboardingModels } from "../settings/OnboardingModels";
import {
  Button,
  Callout,
  Collapsible,
  Input,
  SectionLabel,
  SegmentedControl,
  SettingRow,
  Toggle,
  useFieldA11y,
} from "../ui";

export interface SetupFlowProps {
  /** Leave setup: PM opens on Focus (first run), or goes back to what was behind it (`again`). */
  onDone: () => void;
  /** Run from Settings, over a vault in use. It then changes only what the person changes on its way
   *  through: it never touches the vault, its language, its encryption or anything saved. */
  again?: boolean;
}

export function SetupFlow({ onDone, again = false }: SetupFlowProps) {
  const keyField = useFieldA11y();
  const [key, setKey] = useState("");
  // First-run AI-provider choice (#295): a cloud key, or a local model on this device. The local
  // pane reports readiness (an endpoint + a chat model configured) up through `localReady`.
  const [aiMode, setAiMode] = useState<"cloud" | "local">("cloud");
  const [localReady, setLocalReady] = useState(false);
  // The Local AI switch (D7): "On this device" switches it on for a brand-new user.
  const localAi = useLocalAiSwitch();
  // Onboarding switched it on itself, so finishing with the cloud choice switches it back off.
  // A switch that was already on (an existing local user back in the wizard) is theirs, and left.
  const switchedOnHere = useRef(false);
  const [keyAlreadySet, setKeyAlreadySet] = useState(false);
  // The providers a person reaches with their own key, for the wizard's optional card.
  const dp = useDirectProviders(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Onboarding on a JOINED shared vault (issue #337): the vault already exists and its search
  // language travels with it, so the language chooser is replaced by a short "what's yours alone"
  // checklist and `set_vault_embedder` is suppressed. (First-run always creates a device vault;
  // sharing happens later through the guided wizard.)
  const [joinedVault, setJoinedVault] = useState(false);
  // Whether the vault's files are encrypted (null until known), and what the wizard's switch says. Off on
  // a new vault. It is applied at the end, while there is next to nothing to go through.
  const [filesEncrypted, setFilesEncryptedNow] = useState<boolean | null>(null);
  const [encryptFiles, setEncryptFiles] = useState(false);
  // Search-language choices: the selectable embedders + the chosen id (onboarding picks one;
  // non-onboarding switches it, re-indexing the vault). Loaded best-effort.
  const [langOpts, setLangOpts] = useState<LanguageOptions | null>(null);
  const [embedderId, setEmbedderId] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        setKeyAlreadySet(await hasOpenRouterKey());
      } catch (e) {
        setError(String(e));
      }
      // Search-language options are best-effort: a failure just hides the picker.
      try {
        const lo = await languageOptions();
        setLangOpts(lo);
        setEmbedderId(lo.selected);
      } catch {
        /* ignore — the picker / language line simply won't show */
      }
      // Setup after joining a shared vault: the vault is already passphrase-mode,
      // so the vault/language choosers don't apply (best-effort — a status failure just
      // shows the standard setup).
      try {
        const vs = await vaultStatus();
        setJoinedVault(vs.mode === "passphrase");
        setFilesEncryptedNow(vs.markdown_encrypted);
        setEncryptFiles(vs.markdown_encrypted);
      } catch {
        /* ignore — standard setup */
      }
    })();
  }, []);

  /** Onboarding's provider choice. "On this device" switches Local AI on (D7), before the local
   *  pane mounts: everything that pane does (find a server, connect, choose a model) is refused by
   *  the backend while it is off. */
  async function chooseAiMode(next: "cloud" | "local") {
    setAiMode(next);
    if (next !== "local") return;
    setError(null);
    try {
      // Asked, not assumed, when the first read hasn't answered yet: a switch that was already on
      // belongs to the user, and marking it as onboarding's own would switch it off at the end.
      const now = localAi ?? (await refreshLocalAiSwitch());
      if (now.on) return;
      await setLocalAiEnabled(true);
      switchedOnHere.current = true;
    } catch (e) {
      setError(String(e));
    }
  }

  // A provider is ready when the active pane is satisfied: a cloud key (entered or already saved),
  // or a configured local model. "Get started" gates on this; "Set up AI later" bypasses it.
  // A cloud pane is also satisfied by a provider the person reaches with their own key: opted in,
  // key checked, and BOTH roles on a provider that has a key (else "Get started" ends onboarding
  // with an app that has nothing to answer a role).
  const openRouterKeyHere = keyAlreadySet || key.trim().length > 0;
  const providerReady =
    aiMode === "cloud" ? openRouterKeyHere || directReady(dp.state, openRouterKeyHere) : localReady;
  const canSave = !saving && providerReady;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      // Cloud pane persists a freshly-entered key; the local pane already persisted its endpoint as
      // the user connected; "Set up AI later" persists no provider at all.
      if (aiMode === "cloud" && key.trim()) {
        await setOpenRouterKey(key.trim());
        setKey("");
        setKeyAlreadySet(true);
      }
      // Tried "On this device", then finished with the cloud: hand both roles to the cloud model
      // (connecting pointed them local) and switch Local AI back off, which a brand-new user's
      // cloud choice means. Routing first, while the switch is still on; off then empties the
      // local models that connecting chose.
      if (aiMode === "cloud" && switchedOnHere.current) {
        await placeThisComputer("chat", "cloud");
        await placeThisComputer("background", "cloud");
        await setLocalAiEnabled(false);
        switchedOnHere.current = false;
      }
      // The models are not saved here: the wizard's lists are the AI & Models lists, and each edit
      // was written the moment it was made.
      // Tell every surface in this window to read its settings again. The time zone isn't saved here: General
      // saves it on change, and the main window keeps it following this computer (#1172).
      window.dispatchEvent(new Event("pm:settings-changed"));
      // First-run: record the chosen search language on the still-empty vault (only if the user
      // changed it from the default). Must happen before any documents exist. A JOINED vault
      // already has both a language and a passphrase — its choosers aren't shown, and neither
      // call may run against it (issue #337).
      if (!again && !joinedVault && langOpts && embedderId && embedderId !== langOpts.selected) {
        await setVaultEmbedder(embedderId);
      }
      if (!again && !joinedVault && filesEncrypted !== null && encryptFiles !== filesEncrypted) {
        await setFilesEncrypted(encryptFiles);
        setFilesEncryptedNow(encryptFiles);
      }
      // First-run always creates a device vault (the recommended default). Sharing with other
      // Windows accounts is set up afterwards via the guided wizard, which moves the vault to a
      // reachable folder — so onboarding can never strand a "shareable" vault inside this
      // profile's private folder, unreachable by every other account (the issue #337 trap).
      // Record that onboarding is complete so a keyless finish (a local model, or "set up later")
      // isn't re-prompted on the next launch — the keyless-onboarding gate (#295) reads this.
      if (!again) await setOnboardingDone();
      onDone();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex h-full items-center justify-center p-6">
      {/* As high as there is room, not as the window: a strip can be above it. */}
      <div className="max-h-full w-full max-w-2xl overflow-y-auto rounded-[var(--radius)] border border-border bg-panel p-6 shadow-xl">
        <div className="flex items-center gap-2">
          <h1 className="font-head text-lg font-semibold text-ink">Welcome to PM</h1>
          <span
            title="PM is in alpha — under active development; expect rough edges and changes between updates."
            className="rounded-[var(--radius-sm)] bg-accent-soft px-1.5 py-0.5 font-mono text-[0.625rem] font-medium uppercase tracking-wide text-accent-text"
          >
            Alpha
          </span>
        </div>
        <p className="mt-1 text-sm text-ink3">
          PM is a private, local-first assistant: your documents, notes and chats are kept on this
          device. Two quick things to set up below: an AI provider key, and how your vault is
          protected.
        </p>

        <div className="mt-5 border-t border-border pt-4">
          <SectionLabel>AI provider</SectionLabel>
          <p className="mt-1 text-xs leading-relaxed text-ink4">
            PM needs an AI model to power chat and the behind-the-scenes work. Use a cloud provider,
            or run a model on this device. You can also set this up later.
          </p>
          <div className="mt-3">
            <SegmentedControl
              ariaLabel="AI provider"
              value={aiMode}
              onChange={(m) => void chooseAiMode(m)}
              options={[
                { value: "cloud", label: "Cloud" },
                { value: "local", label: "On this device" },
              ]}
            />
          </div>
        </div>

        {aiMode === "cloud" ? (
          <>
            <p className="mt-3 text-xs leading-relaxed text-ink4">
              By default PM reaches AI models through{" "}
              <a
                href="https://openrouter.ai"
                target="_blank"
                rel="noreferrer"
                className="text-accent-text underline hover:brightness-110"
              >
                OpenRouter
              </a>
              : one account for OpenAI, Anthropic, Google and free models. It's free to start, and
              PM asks for zero data retention on every request.
            </p>

            <label {...keyField.labelProps} className="mt-3 block text-sm font-medium text-ink2">
              OpenRouter API key
            </label>
            <Input
              {...keyField.controlProps}
              type="password"
              autoComplete="off"
              data-help="settings-api-key"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={keyAlreadySet ? "•••••••• (saved — type to replace)" : "sk-or-..."}
              className="mt-1"
            />
            <a
              href="https://openrouter.ai/keys"
              target="_blank"
              rel="noreferrer"
              className="mt-1 inline-block text-xs text-ink4 hover:text-ink2"
            >
              Get a key at openrouter.ai/keys →
            </a>

            <OnboardingModels dp={dp} openRouterKey={openRouterKeyHere} onError={setError} />
          </>
        ) : localAi?.on ? (
          <OnboardingLocalConnect onConfigured={setLocalReady} />
        ) : (
          // Mounted only once Local AI is on, so its first act (finding a running server) isn't
          // refused. A switch that failed says so below, and this line stays.
          <p className="mt-3 text-xs text-ink4">Turning on Local AI…</p>
        )}

        {joinedVault ? (
          <div className="mt-5 border-t border-border pt-4">
            <SectionLabel>Your vault</SectionLabel>
            <p className="mt-1 text-xs text-ink4">
              You're connected to the shared vault — its documents, chats, and projects are already
              here, and its search language travels with it.
            </p>
            <p className="mt-2 text-xs text-ink4">Two things are yours alone on this account:</p>
            <ul className="ml-4 mt-1 list-disc space-y-1 text-xs text-ink4">
              <li>
                Your own <strong>AI key</strong> (above): OpenRouter, or your own. AI features wake
                up once it's saved. Keys never travel between{" "}
                {PLATFORM === "windows" ? "Windows accounts" : "accounts"}.
              </li>
              <li>
                Your own <strong>sign-ins</strong> — reconnect Drive, OneDrive, and calendars under
                Settings → Connectors when you're ready.
              </li>
            </ul>
          </div>
        ) : (
          <div className="mt-5 border-t border-border pt-4">
            <SectionLabel>Your vault</SectionLabel>
            <p className="mt-1 text-xs text-ink4">
              PM&rsquo;s database (projects, notes, chats, the search index) is encrypted. Its key
              stays in this device&rsquo;s keychain, so there&rsquo;s nothing to remember.
            </p>
            <p className="mt-2 text-xs text-ink4">
              Your documents and chats, and notes you save as documents, are also kept as Markdown
              files that any tool can open. Those are <strong>not encrypted</strong> by PM unless
              you ask for it here. Your computer&rsquo;s own disk encryption (BitLocker on Windows,
              FileVault on macOS, LUKS on Linux) protects them too when it is off.
            </p>
            {filesEncrypted !== null && (
              <SettingRow
                label="Encrypt your files too"
                description="PM works at the same speed, but other tools can no longer open them. The key is kept in this computer's keychain; if that is ever lost, only a PM backup brings them back. You can change this later in Settings → Data & Security."
              >
                {(a11y) => (
                  <Toggle
                    {...a11y}
                    checked={encryptFiles}
                    onChange={setEncryptFiles}
                    disabled={saving}
                  />
                )}
              </SettingRow>
            )}
            {/* Windows only: the guided share flow it points at is offered nowhere else (VaultCard),
                so on a Mac or Linux the line named a button that isn't there. */}
            {PLATFORM === "windows" && (
              <p className="mt-2 text-xs text-ink4">
                Want to open the same vault from another Windows account on this PC? Set that up
                anytime after setup under Settings → Data &amp; Security → Share with other
                accounts.
              </p>
            )}
          </div>
        )}

        {!joinedVault && langOpts && langOpts.options.length > 1 && (
          <div className="mt-5 border-t border-border pt-4">
            <SectionLabel>Search language</SectionLabel>
            <p className="mt-1 text-xs text-ink4">
              How your library is searched. Pick the one that matches your content — not basic vs
              advanced, just which fits.
            </p>
            <div className="mt-3">
              <SegmentedControl
                ariaLabel="Search language"
                value={embedderId}
                onChange={setEmbedderId}
                options={langOpts.options.map((o) => ({ value: o.id, label: o.label }))}
              />
            </div>
            <p className="mt-2 text-xs text-ink4">
              {langOpts.options.find((o) => o.id === embedderId)?.multilingual
                ? "Best for libraries with real non-English content. Understands 100+ languages and finds meaning across them — not just matching words. Downloads a larger model the first time (about 1 GB, once), and uses a little more disk and time per search."
                : "Best for libraries that are mostly English. Works straight away, stays small and fast. Files in other languages can still be found by keyword."}
            </p>
            <div className="mt-3">
              <Collapsible title="Compare" defaultOpen={false}>
                <LanguageCompareTable />
              </Collapsible>
            </div>
            <p className="mt-3 text-xs text-ink4">
              You can switch a vault&apos;s language later in Settings — it re-indexes your library
              to do so (quick on a small vault, longer on a large one). Your original files are
              never touched or lost.
            </p>
          </div>
        )}

        {error && (
          <Callout as="p" size="md" className="mt-3">
            {error}
          </Callout>
        )}

        <div className="mt-6 flex items-center justify-between gap-2">
          {/* Keyless start (#295): finish onboarding with no provider. PM works — chat and the
              behind-the-scenes AI stay off (with an honest prompt) until a key or local model is
              added in Settings. */}
          <Button variant="tertiary" onClick={save} disabled={saving}>
            Set up AI later
          </Button>
          <Button variant="primary" onClick={save} disabled={!canSave}>
            {saving ? "Saving…" : "Get started"}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** The English-vs-Multilingual comparison shown under the onboarding picker's "Compare" expander.
 *  Framed as "which fits your content", never better/worse. */
function LanguageCompareTable() {
  const rows: Array<[string, string, string]> = [
    ["Best for", "Mostly-English libraries", "Real non-English content"],
    ["Languages", "English", "100+ languages"],
    ["Finds meaning in other languages?", "No — keyword matches only", "Yes — understands meaning"],
    ["First-time download", "None — built in", "~1 GB, once (then cached)"],
    ["Disk per vault", "Smallest", "Larger (~2.7× the search data)"],
    ["Speed", "Fastest", "A little slower per search"],
    ["Model", "bge-small-en", "multilingual-e5-large"],
  ];
  return (
    <table className="mt-1 w-full text-left text-xs">
      <thead className="font-mono uppercase tracking-wide text-ink4">
        <tr className="border-b border-rule">
          <th className="py-1 font-medium" />
          <th className="py-1 font-medium">English</th>
          <th className="py-1 font-medium">Multilingual</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, en, ml]) => (
          <tr key={label} className="border-b border-rule align-top">
            <td className="py-1 pr-2 text-ink4">{label}</td>
            <td className="py-1 pr-2 text-ink2">{en}</td>
            <td className="py-1 text-ink2">{ml}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
