// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a mod's own tab (`mod:<id>`) shows (Mods spec §1.17, D17). The frame is for a mod that can
// run; every other standing gets a screen PM draws, with its own plain sentence and the one thing
// that brings the mod back:
//
//   running            the sealed frame (ModFrame), once the Mods notice is accepted on this computer
//                      in this vault; until then the notice itself, and "I understand" opens the mod
//                      (ModsDisclaimerGate, #1213: a restored or joined vault brings its mods on)
//   waiting for you    the first-open screen: the Mods disclaimer and the mod's permissions; the
//                      frame starts only after "Turn on" (ModFirstOpen)
//   installing         a placeholder; the tab is in the sidebar from the row, so it survives tab
//                      switches (a view unmounts on every switch, the row doesn't)
//   paused / parked    the backend's sentence, and Resume or Repair where it offers one; a mod PM
//                      paused because developer mode is off points at Settings, where that switch is
//   removed / missing  the safety list removed it, or there is no such mod: a way to the Mods tab
//
// The words come from the backend (`state.text`) and are drawn as plain text, as is everything else
// the mod supplied. The page never decides a standing: it reads the row, and the row changes when
// `mods://changed` says so (ModRowsProvider reads it again).
//
// THE NOTICE. A mod's frame is mounted here and in a panel on Focus that opens its mod in place (FocusModPanel, behind
// the same gate), and the gate stands in front of it alone:
// the first-open screen carries the notice already (its "Turn on" accepts it), and the other panels run
// nothing of the mod (a Resume there that starts it lands on the gate). While the gate's first answer is
// on its way the tab draws nothing, so a computer that has accepted sees no line before its mod.
//
// THE FRAME'S LIFE. It is mounted only while the row says the mod runs, so a pause, an uninstall or the
// safety list's stop swaps it for a panel and the unmount ends its session. A tab switch unmounts it
// too, but not at once: ModTabHost keeps the tab mounted, hidden, while PM tells the frame to save
// (`lifecycle.suspend`) and waits for its answer or the deadline (K5), the wait only for a mod whose
// manifest says `"answersSuspend": true`. The backend's `session.closed` ends the session on its side; a
// `replaced` (an update or repair) reopens the frame, any other reason drops it for a panel that says so,
// with a button to open it again. A store that closes under a mounted frame sends no goodbye (A's rule:
// a close says nothing), so the page clears the frame itself: the lock, a curtain and a vault switch
// replace this whole tree, and the vault-fault notice (the one close that leaves the page standing)
// unmounts it here until the store is read again.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { onModsChanged, onVaultFault, repairMod, resumeMod, retryAutoInstall } from "../../lib/ipc";
import { runModAction, useModActions } from "../../lib/modActions";
import { useModRows } from "../../lib/modRows";
import { pausedForDevMode, type ModInfo } from "../../lib/modsTypes";
import type { HeldPress } from "../../lib/heldPress";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import type { SettingsTab } from "../settings/registry";
import { Button, Callout } from "../ui";
import { DevModeOffMark } from "./DevModeOffMark";
import { ModFirstOpen } from "./ModFirstOpen";
import { ModFrame } from "./ModFrame";
import { ModName } from "./ModName";
import { ModsDisclaimerGate } from "./ModsDisclaimerGate";
import { makerCredit, modText } from "./modText";
import { say } from "../../kit/lib/words";

interface ModTabProps {
  /** The mod's id (the part of the view after `mod:`). */
  modId: string;
  /** Go to the Mods tab (the panels point there for what they can't do themselves). */
  onOpenMods: () => void;
  /** Open Settings on this page (developer mode's switch is on the Developer page). */
  onOpenSettings: (tab: SettingsTab) => void;
  /** A press that waits for this mod's frame: "Show on map", "Add to" (heldPress.ts). */
  held?: HeldPress | null;
  onHeldTaken?: (press: HeldPress) => void;
}

export function ModTab({
  modId,
  onOpenMods,
  onOpenSettings,
  held = null,
  onHeldTaken,
}: ModTabProps) {
  const { rows, loaded, problem, refresh } = useModRows();
  const mod = rows.find((r) => r.id === modId);

  // The vault fault closes the store with this page still standing. It clears when the store is read
  // again (`loaded` after a re-open, `recovered` after a restore).
  const [storeLost, setStoreLost] = useState(false);
  useEffect(() => {
    const stopFault = subscribeUntilCleanup(() => onVaultFault(() => setStoreLost(true)));
    const stopChanged = subscribeUntilCleanup(() =>
      onModsChanged((e) => {
        if (e.cause === "loaded" || e.cause === "recovered") setStoreLost(false);
      }),
    );
    return () => {
      stopFault();
      stopChanged();
    };
  }, []);

  if (storeLost) {
    return (
      <Panel title={mod ? modText(mod.name) || say("Mod") : say("Mod")}>
        <p className="text-sm text-ink2">
          {say(
            "PM can't reach your vault right now, so this mod was stopped. It comes back when PM can reach the vault again.",
          )}
        </p>
      </Panel>
    );
  }

  if (!loaded) {
    return (
      <Panel title={say("Mod")}>
        {problem ? (
          <>
            <Callout size="md">
              {say("PM couldn't read the list of mods: {problem}", { problem })}
            </Callout>
            <Actions>
              <Button variant="secondary" onClick={() => void refresh()}>
                {say("Try again")}
              </Button>
            </Actions>
          </>
        ) : (
          <p className="text-sm text-ink3">{say("Loading…")}</p>
        )}
      </Panel>
    );
  }

  if (!mod) {
    return (
      <Panel title={say("This mod isn't installed")}>
        <p className="text-sm text-ink2">
          {say("It was removed, or PM can't find it. Its tab goes away by itself.")}
        </p>
        <Actions>
          <Button variant="secondary" onClick={onOpenMods}>
            {say("Open the Mods tab")}
          </Button>
        </Actions>
      </Panel>
    );
  }

  if (mod.state.kind === "waiting-for-you") {
    // Keyed by the mod: going from one waiting mod's tab to another's reuses this ModTab, and the
    // screen's own state (its counted showing, the "Don't show this again" tick, the permission
    // answers) belongs to one mod's screen, so each mod's screen is a new one.
    return <ModFirstOpen key={mod.id} mod={mod} onTurnedOn={refresh} />;
  }

  if (mod.state.kind === "running" && mod.state.running) {
    const name = modText(mod.name) || mod.id;
    return (
      <ModsDisclaimerGate reading={null} shell={(screen) => <Panel title={name}>{screen}</Panel>}>
        <RunningMod
          mod={mod}
          refresh={refresh}
          onOpenMods={onOpenMods}
          held={held}
          onHeldTaken={onHeldTaken}
        />
      </ModsDisclaimerGate>
    );
  }

  return (
    <StatusPanel
      mod={mod}
      refresh={refresh}
      onOpenMods={onOpenMods}
      onOpenSettings={onOpenSettings}
    />
  );
}

// --- the frame, and what replaces it --------------------------------------------------------------

function RunningMod({
  mod,
  refresh,
  onOpenMods,
  held,
  onHeldTaken,
}: {
  mod: ModInfo;
  refresh: () => Promise<void>;
  onOpenMods: () => void;
  held: HeldPress | null;
  onHeldTaken?: (press: HeldPress) => void;
}) {
  // Bumped to open a fresh frame (and so a fresh session): after a `replaced`, or "Open it again".
  const [opening, setOpening] = useState(0);
  const [ended, setEnded] = useState<string | null>(null);

  const onClosed = useCallback(
    (reason: string | null) => {
      if (reason === "replaced") setOpening((n) => n + 1);
      else setEnded(reason ?? "other");
      // The row says why (a pause, a removal); the panel below only covers the moment before it
      // is read, and a session that ended for no reason the row shows.
      void refresh();
    },
    [refresh],
  );

  if (ended !== null) {
    return (
      <Panel title={modText(mod.name) || mod.id}>
        <p className="text-sm text-ink2">{ENDED[ended] ?? ENDED.other}</p>
        <Actions>
          {ended !== "paused" && ended !== "uninstalled" && (
            <Button
              variant="primary"
              onClick={() => {
                setEnded(null);
                setOpening((n) => n + 1);
              }}
            >
              {say("Open it again")}
            </Button>
          )}
          <Button variant="secondary" onClick={onOpenMods}>
            {say("Open the Mods tab")}
          </Button>
        </Actions>
      </Panel>
    );
  }

  return (
    <ModFrame
      key={opening}
      modId={mod.id}
      name={modText(mod.name) || mod.id}
      tier={mod.tier}
      onClosed={onClosed}
      held={held}
      onHeldTaken={onHeldTaken}
      about={{
        description: mod.description,
        help: mod.help,
        credit: makerCredit(mod.authors, mod.author),
      }}
    />
  );
}

const ENDED: Record<string, string> = {
  paused: say("This mod was paused."),
  uninstalled: say("This mod was removed."),
  other: say("This mod's session ended."),
};

// --- a mod that can't run ------------------------------------------------------------------------

function StatusPanel({
  mod,
  refresh,
  onOpenMods,
  onOpenSettings,
}: {
  mod: ModInfo;
  refresh: () => Promise<void>;
  onOpenMods: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
}) {
  const { kind, fix, text } = mod.state;
  // In flight in the shared store, keyed by the mod like its row in the Mods tab: a Resume pressed
  // there shows here too, and one pressed here survives a tab switch, so none can be sent twice.
  const { busy: inFlight, errors } = useModActions();
  const working = inFlight.get(mod.id) ?? null;
  const busy = working !== null;
  const error = errors.get(mod.id) ?? null;
  const name = modText(mod.name) || mod.id;

  function run(doing: string, action: () => Promise<unknown>, fallback: string) {
    // Read the rows whether or not it worked: a refusal ("the safety list still names it") is also
    // a change in what the row says.
    void runModAction(mod.id, doing, fallback, action).then(() => refresh());
  }

  const installing = kind === "installing";
  // "Try now" is the one thing a pending mod (no row yet) can do: fetch the safety list and let PM
  // install what it owes this vault. Offline it says so here, in the backend's words.
  const [tried, setTried] = useState<string | null>(null);
  function tryNow() {
    setTried(null);
    void runModAction(mod.id, say("Trying"), say("PM couldn't try just now."), () =>
      retryAutoInstall(),
    ).then((res) => {
      if (res.ok) setTried(res.value.problem);
      return refresh();
    });
  }
  return (
    <Panel
      title={
        installing ? (
          <>
            {say("Installing")} <ModName name={name} />
          </>
        ) : (
          name
        )
      }
      mark={pausedForDevMode(mod) ? <DevModeOffMark /> : undefined}
    >
      <p className="break-words text-sm text-ink2">
        {text ||
          (installing
            ? say("Installing. This tab stays here until it is ready.")
            : say("It isn't running."))}
      </p>
      {working && (
        <p className="text-xs text-ink3" role="status">
          {working}…
        </p>
      )}
      {kind === "paused-dev-mode" && (
        <p className="text-sm text-ink3">
          {say("You can switch developer mode on in Settings, under Developer.")}
        </p>
      )}
      {error && <Callout size="md">{error}</Callout>}
      {tried && <Callout size="md">{tried}</Callout>}
      <Actions>
        {mod.pending && (
          <Button variant="primary" disabled={busy} onClick={tryNow}>
            {say("Try now")}
          </Button>
        )}
        {fix === "resume" && (
          <Button
            variant="primary"
            disabled={busy}
            onClick={() =>
              run(say("Resuming"), () => resumeMod(mod.id), say("PM couldn't resume this mod."))
            }
          >
            {say("Resume")}
          </Button>
        )}
        {fix === "repair" && (
          <Button
            variant="primary"
            disabled={busy}
            onClick={() =>
              run(say("Repairing"), () => repairMod(mod.id), say("PM couldn't repair this mod."))
            }
          >
            {say("Repair")}
          </Button>
        )}
        {kind === "paused-dev-mode" && (
          <Button variant="primary" onClick={() => onOpenSettings("developer")}>
            {say("Open Settings")}
          </Button>
        )}
        {!installing && (
          <Button
            variant={
              fix === "resume" || fix === "repair" || kind === "paused-dev-mode"
                ? "secondary"
                : "primary"
            }
            onClick={onOpenMods}
          >
            {say("Open the Mods tab")}
          </Button>
        )}
      </Actions>
    </Panel>
  );
}

// --- the shell ----------------------------------------------------------------------------------

/** One panel PM draws where a mod's frame would be. `title` may be a mod's own name: plain text.
 *  `mark` is a small mark of PM's beside the name (why the mod isn't running). */
function Panel({
  title,
  mark,
  children,
}: {
  title: ReactNode;
  mark?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="h-full overflow-y-auto" data-help="mod-tab-status">
      <div className="mx-auto max-w-xl space-y-4 px-6 py-8">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {/* Clipped to its own box: whatever a name is made of can't paint over what is below. */}
          <h1 className="pm-h2 min-w-0 overflow-hidden break-words font-head text-lg font-semibold text-ink">
            {title}
          </h1>
          {mark}
        </div>
        {children}
      </div>
    </div>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}
