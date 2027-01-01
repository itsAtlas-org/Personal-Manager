// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings → Connectors → Google → Health: which accounts' Google Health PM reads. PM only reads it, and
// says what it reads and where that stays right above the button that opens Google's page, as Google's
// rules for health data ask of every app.

import { useCallback, useEffect, useState } from "react";
import {
  googleHealthAccounts,
  linkGoogleHealth,
  onHealthChanged,
  unlinkGoogleHealth,
} from "../lib/ipc";
import type { GoogleGrantOutcome } from "../lib/googleGrantNote";
import { healthApiOff, healthParts, healthState, missingParts } from "../lib/health";
import { GOOGLE_PAGES } from "../lib/providerPages";
import { subscribeUntilCleanup } from "../lib/subscribe";
import type { HealthAccount } from "../lib/types";
import { useBusyRun } from "../lib/useBusyRun";
import { newest, useConnectorSummary } from "./connectorSummary";
import { GoogleGrantNote } from "./GoogleGrantNote";
import { GoogleOwnProjectConnect } from "./GoogleOwnProjectConnect";
import { CONNECTOR_ANCHORS } from "./settings/registry";
import { healthSync, healthTile } from "./connectors/tiles";
import { SyncButton } from "./connectors/SyncButton";
import { useOnBoard } from "./connectors/board";
import {
  AddByBrowser,
  PartBar,
  ServiceParts,
  SignInFirst,
  type AccountPart,
} from "./connectors/ServiceParts";
import { Button, Callout, ConfirmDialog } from "./ui";
import { say } from "../kit/lib/words";

const HealthApiLink = () => (
  <a
    href={GOOGLE_PAGES.healthApi}
    target="_blank"
    rel="noreferrer"
    className="text-accent-text underline hover:brightness-110"
  >
    {say("Open the Google Health API")}
  </a>
);

/** What Google asks an app to say before the person is asked: which data, what for, and where it goes. */
function BeforeGoogleAsks() {
  return (
    <div className="mt-2 space-y-1.5 text-xs text-ink3">
      <p>
        {say(
          "PM will read your steps, distance, active minutes, energy, workouts, sleep, weight, body fat, VO2 max, resting heart rate, heart rate variability, and breathing, blood oxygen and skin temperature asleep from Google Health, to show them to you in PM. It reads nothing else: no routes, no heart traces, no cycles, no symptoms. It changes nothing there.",
        )}
      </p>
      <p>
        {say(
          "They are kept encrypted on this computer and in your own backups. PM gives them to nobody. The Health tab can show them beside your trips, if you turn that on there. No AI model sees them, unless you let the assistant in Settings, under Assistant.",
        )}
      </p>
    </div>
  );
}

export function GoogleHealthConnection({
  configured,
  refreshSignal,
  grantOutcome,
  onGrantOutcome,
}: {
  /** The shared Google sign-in is set up. */
  configured: boolean;
  /** Bumped when it is saved or cleared: clearing it takes every account away. */
  refreshSignal: number;
  grantOutcome: GoogleGrantOutcome | null;
  onGrantOutcome: (outcome: GoogleGrantOutcome | null) => void;
}) {
  const [accounts, setAccounts] = useState<HealthAccount[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const { busy, error, run: runBusy } = useBusyRun();
  const onBoard = useOnBoard();

  const refresh = useCallback(async () => {
    try {
      setAccounts((await googleHealthAccounts()) ?? []);
      setReadError(null);
    } catch (e) {
      setReadError(String(e));
    }
  }, []);
  useEffect(() => {
    void refresh();
    return subscribeUntilCleanup(() => onHealthChanged(() => void refresh()));
  }, [refresh, refreshSignal]);

  const run = (label: string, fn: () => Promise<void>) => {
    onGrantOutcome(null);
    return runBusy(label, async () => {
      await fn();
      await refresh();
    });
  };
  const link = (reconnect?: string) =>
    run(reconnect ?? "link", async () => {
      await linkGoogleHealth(reconnect ? { reconnect } : { adding: true });
    });
  const remove = (email: string) =>
    run(`remove:${email}`, async () => {
      const out = await unlinkGoogleHealth(email);
      onGrantOutcome({
        service: "health",
        email,
        keptFor: out.kept_for,
        contactsWrite: out.contacts_write,
      });
    });

  const list = accounts ?? [];
  useConnectorSummary(
    "google-health",
    accounts === null && readError === null
      ? null
      : {
          names: list.map((a) => a.email),
          attention: list.some((a) => a.needs_reconnect)
            ? say("Reconnect Google Health")
            : list.some((a) => a.error)
              ? say("Google Health has an error")
              : null,
          lastSync: newest(list.map((a) => a.last_synced_at)),
          syncing: list.some((a) => a.reading),
          syncs: list.flatMap((a) => healthSync(a) ?? []),
        },
  );

  const body = (a: HealthAccount) => {
    const sync = healthSync(a);
    const missing = missingParts(a);
    const again = (label: string, name: string) => (
      <Button
        size="sm"
        disabled={busy !== null}
        aria-label={name}
        onClick={() => void link(a.email)}
      >
        {busy === a.email ? say("Waiting for Google…") : label}
      </Button>
    );
    return (
      <>
        <PartBar
          status={
            <span className={a.needs_reconnect ? "text-st-due" : undefined}>
              {healthState(a)}
              {!a.needs_reconnect && healthApiOff(a.error) && (
                <>
                  {" "}
                  <HealthApiLink />
                </>
              )}
            </span>
          }
        >
          {a.needs_reconnect &&
            again(say("Reconnect"), say("Reconnect {address}", { address: a.email }))}
          {sync && <SyncButton item={sync} syncing={a.reading} disabled={busy !== null} />}
          <Button
            variant="tertiary"
            size="sm"
            disabled={busy !== null}
            aria-label={say("Remove the health data of {address}", { address: a.email })}
            onClick={() => setRemoving(a.email)}
          >
            {say("Remove")}
          </Button>
        </PartBar>
        {a.held && <p className="mt-2 text-xs text-ink3">{healthParts(a.held)}</p>}
        {!a.needs_reconnect && missing !== null && (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="text-xs text-ink3">
              {say("You didn’t let PM read {missing}. The rest works without it.", { missing })}
            </p>
            {again(
              say("Ask Google again"),
              say("Ask Google again for {address}", { address: a.email }),
            )}
          </div>
        )}
      </>
    );
  };
  const parts: AccountPart[] | null =
    accounts === null
      ? readError === null
        ? null
        : []
      : accounts.map((a) => ({
          account: a.email,
          ...healthTile(a),
          sync: healthSync(a),
          body: body(a),
        }));

  return (
    <div
      id={onBoard ? undefined : CONNECTOR_ANCHORS.googleHealth}
      data-settings-section={onBoard ? undefined : true}
      data-help="settings-google-health"
    >
      <ServiceParts
        service="health"
        title="Google Health"
        about={{
          title: say("How Google Health works"),
          body: (
            <>
              <p>
                {say(
                  "Google Health has what a Fitbit or a Pixel Watch measures, and takes over from Google Fit. Other watches and apps get there through your phone: let them write to Health Connect, then connect Health Connect in the Google Health app.",
                )}
              </p>
              <p>
                {say(
                  "Google shows a box for each kind of data. PM works with the ones you tick. Use a personal account: Google has no Google Health for work or school accounts.",
                )}
              </p>
            </>
          ),
        }}
        parts={parts}
        add={(account) => (
          <>
            {configured ? (
              <>
                <BeforeGoogleAsks />
                <AddByBrowser
                  account={account}
                  company="Google"
                  label={
                    list.length > 0 && account === null
                      ? say("Link another Google Health")
                      : say("Link Google Health")
                  }
                  waiting={busy === (account ?? "link")}
                  disabled={busy !== null}
                  onAdd={() => void link(account ?? undefined)}
                />
                <p className="mt-2 text-xs text-ink3">
                  {say("Your Google Cloud project needs one more API for this.")} <HealthApiLink />
                </p>
              </>
            ) : (
              <SignInFirst company="Google" to={say("link Google Health")} />
            )}
            <GoogleOwnProjectConnect
              service="health"
              working={list.flatMap((a) => (a.needs_reconnect ? [] : a.email))}
              disabled={busy !== null}
              onConnected={() => {
                onGrantOutcome(null);
                return refresh();
              }}
            />
          </>
        )}
        notes={
          <>
            {(error ?? readError) && (
              <Callout as="p" className="mt-2">
                {error ?? readError} {healthApiOff(error) && <HealthApiLink />}
              </Callout>
            )}
            <GoogleGrantNote outcome={grantOutcome?.service === "health" ? grantOutcome : null} />
          </>
        }
      />

      <ConfirmDialog
        open={removing !== null}
        title={say("Remove this health data from PM?")}
        danger
        confirmLabel={say("Remove")}
        onConfirm={() => {
          const email = removing;
          setRemoving(null);
          if (email !== null) void remove(email);
        }}
        onClose={() => setRemoving(null)}
      >
        {say(
          "PM deletes everything it read from Google Health for {removing}, and its sign-in. Nothing changes at Google, and you can link it again.",
          { removing },
        )}
      </ConfirmDialog>
    </div>
  );
}
