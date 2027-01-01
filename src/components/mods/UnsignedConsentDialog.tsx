// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The stark screen for a mod nobody has checked (Mods spec §1.1, D3, §1.15): an unsigned `.pmmod`
// (`installUnsignedFile`) or a developer's test folder (`loadTestMod`). The backend marks it with
// `screen.unsigned`; this draws it, and the backend decides everything it says:
//
//   - Nothing about the mod is vouched for. Its name, maker, repository and commit are only what the
//     file says about itself, and are drawn that way.
//   - Every permission is asked one by one and starts at NO. A permission the backend says is `off`
//     (D3's "read your data or reach the internet, never both", judged together with the user's other
//     unchecked mods, or the web engine not being sealed) has no checkbox, only the backend's reason.
//   - When the file asks for both reading and the internet, the person chooses one side first; the
//     other side's permissions can't be allowed. The backend refuses both sides anyway
//     (`grant-refused`), so this is the page being clear, not the page being the rule.
//   - Installing needs the mod's id typed exactly. The page only enables the button when the typed id
//     equals `confirmId`; Rust checks it again (`confirm-mismatch`) before it looks at anything else.
//
// An answer is sent for every permission the screen marked `answerRequired`, `false` for the ones the
// person left unticked, the blocked ones and the ones on the side not chosen.

import { useId, useState } from "react";
import { finishInstall } from "../../lib/modInstall";
import { clearModError, setModScreen, useModActions } from "../../lib/modActions";
import type { ConsentPermission, ConsentScreen } from "../../lib/modsTypes";
import { Button, Callout, Dialog, Input, RadioChoice } from "../ui";
import { ModName } from "./ModName";
import { makerCredit, modText } from "./modText";
import { PermissionNote } from "./PermissionNote";
import { classWords, permissionWords, standingLine } from "./permissionWords";
import { TierBadge } from "./TierBadge";
import { say, sayCommas, sayWith } from "../../kit/lib/words";

type Side = "read" | "internet";
type Choice = Side | "neither";

const SIDE_WORDS: Record<Side, string> = {
  read: say("reading your data"),
  internet: say("the internet"),
};

/** One line of what the file says about itself. Empty claims are left out. */
function Claim({ label, value }: { label: string; value: string }) {
  const shown = modText(value);
  if (!shown) return null;
  return (
    <li className="break-words">
      <span className="text-ink3">{label}: </span>
      {shown}
    </li>
  );
}

export function UnsignedConsentDialog({
  screen,
  refresh,
}: {
  screen: ConsentScreen;
  refresh: () => Promise<void>;
}) {
  const stark = screen.unsigned;
  const typedId = useId();
  const asked = screen.permissions.filter((p) => p.answerRequired);
  // Every answer starts at no, whatever the screen carries as its default.
  const [answers, setAnswers] = useState<Record<string, boolean>>({});
  const [choice, setChoice] = useState<Choice>("neither");
  const [typed, setTyped] = useState("");
  const { busy, errors } = useModActions();
  const working = busy.has(screen.id);
  const error = errors.get(screen.id) ?? null;
  const name = modText(screen.name);

  // The page is only built for the stark screen; a caller that hands it another draws nothing.
  if (!stark) return null;
  const choiceOf = stark.readOrInternet;

  function sideOf(id: string): Side | null {
    if (!choiceOf) return null;
    if (choiceOf.read.includes(id)) return "read";
    if (choiceOf.internet.includes(id)) return "internet";
    return null;
  }
  /** The backend says this one is off (D3, an unsealed engine): there is nothing to allow. */
  const blocked = (p: ConsentPermission) => p.access === "off";
  /** On the side of the choice that is not the one chosen. */
  const offSide = (p: ConsentPermission) => {
    const side = sideOf(p.id);
    return side !== null && side !== choice;
  };
  const locked = (p: ConsentPermission) => blocked(p) || offSide(p);
  const sideBlocked = (side: Side) =>
    (choiceOf?.[side] ?? []).every((id) => {
      const p = screen.permissions.find((x) => x.id === id);
      return !p || blocked(p);
    });

  function pick(next: Choice) {
    setChoice(next);
    // The side no longer chosen forgets its yeses, so switching back doesn't revive them.
    setAnswers((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([id, yes]) => {
          const side = sideOf(id);
          return [id, yes && (side === null || side === next)];
        }),
      ),
    );
  }

  const confirmed = typed.trim() === stark.confirmId;
  const folder = stark.testFolder !== null;

  function go() {
    if (!confirmed) return;
    const decisions = Object.fromEntries(asked.map((p) => [p.id, !locked(p) && !!answers[p.id]]));
    void finishInstall(screen, name, decisions, typed.trim()).then(() => refresh());
  }

  function close() {
    clearModError(screen.id);
    setModScreen(screen.id, null);
  }

  return (
    <Dialog
      open
      chrome="bar"
      tone="danger"
      title={
        folder ? (
          <>{sayWith("Load <modname/> as a test mod?", { modname: <ModName name={name} /> })}</>
        ) : (
          <>
            {sayWith("Install <modname/>, which nobody has checked?", {
              modname: <ModName name={name} />,
            })}
          </>
        )
      }
      onClose={working ? () => {} : close}
      closeDisabled={working}
      widthClassName="max-w-2xl"
      helpId="mods-consent-unsigned"
      footer={
        <>
          <Button variant="tertiary" onClick={close} disabled={working}>
            {say("Cancel")}
          </Button>
          <Button variant="primary" onClick={go} disabled={working || !confirmed}>
            {working
              ? folder
                ? say("Loading…")
                : say("Installing…")
              : folder
                ? say("Load test mod")
                : say("Install")}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm text-ink2">
        <Callout tone="danger" size="md" live={false}>
          <p className="font-medium">{say("Nobody has checked this mod.")}</p>
          <p>
            {say(
              "Atlas hasn't reviewed it or signed it, and PM can't tell what it really does. It runs in a sealed box and can only do what you allow below. Go on only if you made it or you trust the person who did.",
            )}
          </p>
          {/* Always said, whatever this file asks for (D3): a file that only reads can still find
              that reading is off because another unchecked mod already holds the internet. */}
          <p>
            {say(
              "PM judges all your unchecked mods together: between them they may read your data or use the internet, never both.",
            )}
          </p>
          {stark.judgedFirstParty && (
            <p>
              {say(
                "This folder is the exception: its id is one of Atlas's, so this development build of PM judges it as one of Atlas's own mods.",
              )}
            </p>
          )}
        </Callout>

        <div className="space-y-1">
          <p className="flex flex-wrap items-center gap-2 text-xs text-ink3">
            <TierBadge tier="third" />
            <span>
              {folder
                ? say("From a folder on this computer. Version {version}", {
                    version: modText(screen.version),
                  })
                : say("From a file you chose. Version {version}", {
                    version: modText(screen.version),
                  })}
            </span>
          </p>
          <p className="text-xs text-ink3">
            {folder
              ? say("What the folder says about itself. PM has not checked any of it:")
              : say("What the file says about itself. PM has not checked any of it:")}
          </p>
          <ul className="space-y-0.5 text-ink2">
            <Claim label={say("Name")} value={screen.name} />
            <Claim label={say("Made by")} value={makerCredit(screen.authors, screen.author)} />
            <Claim label={say("Repository")} value={screen.repo} />
            <Claim label={say("Commit")} value={screen.commit} />
          </ul>
          {screen.description && <p className="break-words pt-1">{modText(screen.description)}</p>}
        </div>

        {folder && (
          <p className="break-words text-xs text-ink3">
            {say(
              "PM reads the folder {modText} where it is and never copies or changes it. The mod, and whatever it stores, last until PM restarts.",
              { modText: modText(stark.testFolder ?? "") },
            )}
          </p>
        )}
        {stark.reinstall && (
          <Callout size="md" live={false}>
            {say(
              "You already installed an unchecked mod with this id. This replaces it as a fresh install: what you allowed and any keys it saved are reset unless you allow them again. What it stored itself is kept.",
            )}
          </Callout>
        )}

        {choiceOf && (
          <fieldset className="space-y-1" disabled={working}>
            <legend className="font-medium text-ink">
              {say("Reading your data or the internet")}
            </legend>
            <p className="text-xs text-ink3">
              {say(
                "This mod asks for both. PM judges unchecked mods together: all of them may read your data or use the internet, never both, so one can't pass your data to another that sends it out. Choose one.",
              )}
            </p>
            {choiceOf.heldByOthers && (
              <p className="text-xs text-ink3">
                {say(
                  "One of your other unchecked mods already has {heldByOthers}, so PM won't give this one the other.",
                  { heldByOthers: SIDE_WORDS[choiceOf.heldByOthers] },
                )}
              </p>
            )}
            <RadioChoice<Choice>
              name={`${typedId}-side`}
              value="neither"
              current={choice}
              onSelect={pick}
              label={say("Neither")}
              detail={say("It gets no way to read your data and none to reach the internet.")}
              disabled={working}
            />
            <RadioChoice<Choice>
              name={`${typedId}-side`}
              value="read"
              current={choice}
              onSelect={pick}
              label={say("Let it read my data")}
              detail={say(
                "You can then allow the permissions below that read your data. It can't use the internet.",
              )}
              disabled={working || sideBlocked("read")}
            />
            <RadioChoice<Choice>
              name={`${typedId}-side`}
              value="internet"
              current={choice}
              onSelect={pick}
              label={say("Let it use the internet")}
              detail={say(
                "You can then allow the permissions below that reach outside PM. It can't read your data.",
              )}
              disabled={working || sideBlocked("internet")}
            />
          </fieldset>
        )}

        <div className="space-y-2">
          <p className="font-medium text-ink">{say("What it asks to do")}</p>
          {screen.permissions.length === 0 ? (
            <p className="text-ink3">{say("It doesn't ask for anything.")}</p>
          ) : (
            <ul className="space-y-2">
              {screen.permissions.map((p) => {
                const words = permissionWords(p.id);
                const cls = classWords(p.class);
                const side = sideOf(p.id);
                return (
                  <li key={p.id} className="rounded-[var(--radius-sm)] border border-border p-2">
                    <div className="flex items-start justify-between gap-3">
                      <span className="min-w-0 font-medium text-ink">{words}</span>
                      {cls && <span className="flex-none text-xs text-ink3">{cls}</span>}
                    </div>
                    <PermissionNote id={p.id} />
                    {p.why && (
                      <p className="break-words text-xs text-ink3">
                        {say("The file says: “{why}”", { why: modText(p.why) })}
                      </p>
                    )}
                    {blocked(p) ? (
                      <p className="pt-1 text-xs text-ink3">
                        {say("Off. {x}", { x: p.offBecause ?? say("PM won't allow this one.") })}
                      </p>
                    ) : p.answerRequired ? (
                      <>
                        <label className="flex items-center gap-2 pt-1 text-ink2">
                          <input
                            type="checkbox"
                            className="accent-[var(--accent)]"
                            checked={!locked(p) && !!answers[p.id]}
                            disabled={working || locked(p)}
                            aria-label={say("Allow: {words}", { words })}
                            onChange={(e) =>
                              setAnswers((prev) => ({ ...prev, [p.id]: e.target.checked }))
                            }
                          />
                          {say("Allow")}
                        </label>
                        {side && offSide(p) && (
                          <p className="text-xs text-ink3">
                            {say("Choose “{side}” above to be able to allow this.", {
                              side: SIDE_WORDS[side],
                            })}
                          </p>
                        )}
                      </>
                    ) : (
                      <p className="pt-1 text-xs text-ink3">{standingLine(p)}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {screen.focusPanel !== null && (
          <p className="break-words text-xs text-ink3">
            {say("Its panel on Focus: “{focusPanel}”", { focusPanel: modText(screen.focusPanel) })}
          </p>
        )}
        {screen.assistantThings !== null && (
          <p className="break-words text-xs text-ink3">
            {say(
              "PM's assistant can read its list “{assistantThings}” and suggest another day or a pause for what is in it. Nothing changes without your yes.",
              { assistantThings: modText(screen.assistantThings) },
            )}
          </p>
        )}
        {screen.voiceInput && (
          <p className="text-xs text-ink3">
            {say(
              "It puts a microphone on PM’s text boxes. PM listens only when you press it, and the mod gets neither the sound nor the words.",
            )}
          </p>
        )}
        {screen.voiceMeetings && (
          <p className="text-xs text-ink3">
            {say(
              "It adds a Meetings tab, where PM records a meeting when you press Record. The mod gets neither the sound nor the words.",
            )}
          </p>
        )}
        {screen.internetHosts.length > 0 && (
          <p className="break-words text-xs text-ink3">
            {say("Sites the file says it may reach: {join}", {
              join: sayCommas(screen.internetHosts.map(modText)),
            })}
          </p>
        )}
        {screen.secrets.length > 0 && (
          <p className="break-words text-xs text-ink3">
            {say("Saved keys the file says it keeps: {join}", {
              join: sayCommas(
                screen.secrets.map((s) =>
                  say("{name} (for {host})", { name: modText(s.name), host: modText(s.host) }),
                ),
              ),
            })}
          </p>
        )}

        <div className="space-y-1">
          <label htmlFor={typedId} className="block font-medium text-ink">
            {sayWith("To go on, type the mod's id: <code>{confirmId}</code>", {
              code: (c) => <code className="font-mono">{c}</code>,
              confirmId: stark.confirmId,
            })}
          </label>
          <Input
            data-dictation="off"
            id={typedId}
            value={typed}
            onChange={(e) => setTyped(e.currentTarget.value)}
            autoComplete="off"
            spellCheck={false}
            disabled={working}
          />
          {typed.trim() !== "" && !confirmed && (
            <p className="text-xs text-ink3">{say("That isn't the id yet. Type it exactly.")}</p>
          )}
        </div>

        {error && <Callout size="md">{error}</Callout>}
      </div>
    </Dialog>
  );
}
