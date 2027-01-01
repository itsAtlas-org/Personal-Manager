// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState, type ReactNode } from "react";

import { Button, ConfirmDialog } from "../ui";
import { RESET_SECTION } from "./registry";
import { say } from "../../kit/lib/words";

/** A small inline "Reset" affordance shown next to a control that differs from its default (#445).
 *  The caller decides when to render it (i.e. when `value !== default`); this is just the button,
 *  styled to sit quietly beside a label or control. */
export function ResetLink({
  onReset,
  label = say("Reset"),
  title = say("Reset to default"),
}: {
  onReset: () => void;
  label?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onReset}
      title={title}
      className="shrink-0 text-xs text-ink4 underline-offset-2 transition hover:text-ink hover:underline"
    >
      {label}
    </button>
  );
}

/** The guarded per-tab "Reset this tab to defaults" footer (#445): a secondary button that opens a
 *  ConfirmDialog restating exactly what will (and won't) reset. Disabled — with a plain "already at
 *  default" note — when the tab has nothing to restore, so the control still tells the user it exists.
 *  `onReset` may be async (it awaits the backend writes); an error surfaces inline. */
export function TabResetSection({
  tabName,
  isDefault,
  onReset,
  confirmBody,
}: {
  tabName: string;
  isDefault: boolean;
  onReset: () => void | Promise<void>;
  confirmBody: ReactNode;
}) {
  return (
    <div id={RESET_SECTION.id} data-settings-section className="mt-6 border-t border-border pt-4">
      <ResetRow
        name={tabName}
        isDefault={isDefault}
        onReset={onReset}
        confirmBody={confirmBody}
        ofTab
      />
    </div>
  );
}

/** The same for one part of a page, standing in that part's section. */
export function ResetRow({
  name,
  isDefault,
  onReset,
  confirmBody,
  ofTab = false,
}: {
  name: string;
  isDefault: boolean;
  onReset: () => void | Promise<void>;
  confirmBody: ReactNode;
  /** The whole page's, which its words then say. */
  ofTab?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setOpen(false);
    setError(null);
    setBusy(true);
    try {
      await onReset();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={ofTab ? undefined : "mt-5 border-t border-border pt-4"}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-ink2">
            {say("Reset {tabName}", { tabName: name })}
          </p>
          <p className="text-xs text-ink4">
            {ofTab
              ? isDefault
                ? say("Everything on this tab is at its default.")
                : say("Restore this tab's settings to their defaults.")
              : isDefault
                ? say("All of it is at its default.")
                : say("Put its settings back to their defaults.")}
          </p>
        </div>
        <Button
          variant="secondary"
          onClick={() => setOpen(true)}
          disabled={isDefault || busy}
          className="shrink-0"
        >
          {say("Reset to defaults")}
        </Button>
      </div>
      {error && <p className="mt-2 text-xs text-st-due">{error}</p>}
      <ConfirmDialog
        open={open}
        title={say("Reset {tabName} to defaults?", { tabName: name })}
        confirmLabel={say("Reset")}
        onConfirm={() => void run()}
        onClose={() => setOpen(false)}
      >
        {confirmBody}
      </ConfirmDialog>
    </div>
  );
}
