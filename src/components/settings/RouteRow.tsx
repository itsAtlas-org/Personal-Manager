// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useId } from "react";

import {
  effortCaption,
  effortOptions,
  effortToWrite,
  modelWarning,
  roleDefaultEffort,
} from "../../lib/directProviders";
import {
  chipLabel,
  directTag,
  effortName,
  GROUP_LINE,
  localFailureLine,
  moveName,
  priceLine,
  providerWarning,
  removeName,
  rowName,
  statusNeedsLook,
  statusText,
  companyOf,
  tryAgainName,
} from "../../lib/roleRoute";
import { inOllamaCloud } from "../../lib/ollamaCloud";
import type { DirectProviderView, ListRole, RouteRow as RowData } from "../../lib/types";
import { Button, Select, VisuallyHidden } from "../ui";
import { say } from "../../kit/lib/words";

/** Why the only row has no working Remove. */
const KEEP_ONE = say("A list keeps at least one model");

/** Who pays for a reply from this row, in words. Prices are the built-in list's, for a model reached
 *  with the person's own key; OpenRouter's are not on the row, so only who charges is said. */
function costLine(row: RowData, view?: DirectProviderView): string {
  if (row.provider === "local") {
    return inOllamaCloud(row.model) ? say("PM doesn't count what this costs") : say("No cost");
  }
  if (row.provider === "openrouter") {
    return row.model.endsWith(":free")
      ? say("Free model on OpenRouter")
      : say("Paid from your OpenRouter credit");
  }
  if (view?.tier === "free") return say("No charge while your key is free");
  const m = view?.models.find((x) => x.id === row.model);
  return m
    ? priceLine(m.price_in, m.price_out)
    : say("Charged to your key by {provider}", { provider: companyOf(row.provider) });
}

/** What the buttons of a row do. The list is the parent's: a row only says what was pressed. */
export interface RowActions {
  onMove: (dir: "up" | "down") => void;
  onRemove: () => void;
  onEffort: (effort: string | null) => void;
  onTryAgain: () => void;
}

/**
 * One row of a role's ordered list: its place, the model, who it goes to, whether it can answer
 * right now (in words, never colour alone), its effort, and the buttons that move or remove it.
 *
 * The buttons carry the model's name and its current place ("Move Claude Sonnet 5.5 up, now 2 of 3"),
 * so a screen reader hears which of six identical "Move up" buttons it is on. Moving is by button,
 * not by dragging: dragging is not keyboard-accessible by default and the settings doctrine prefers
 * plain controls. An end's Move button is `disabled` (not merely inert) because focus is moved off it
 * on purpose by the list. The `data-act` hooks are how the list puts focus back after a move.
 */
export function RouteRow({
  role,
  row,
  index,
  count,
  grouped,
  view,
  actions,
}: {
  role: ListRole;
  row: RowData;
  index: number;
  count: number;
  /** The row above is OpenRouter's too: the two go out as one request. */
  grouped: boolean;
  /** The provider's own view, for the effort levels and the terms its warning is worded from. */
  view?: DirectProviderView;
  actions: RowActions;
}) {
  const noteId = useId();
  const effortId = useId();
  const keepId = useId();
  const lastOne = count === 1;
  const name = rowName(row);
  const direct = row.kind === "cloud" && row.provider !== "openrouter";
  const model = view?.models.find((m) => m.id === row.model);
  // The model's own warning (Fable's retention) is a standing line, and is read when the control is
  // focused: the picker that showed it is closed by now.
  const note = direct ? modelWarning(row.provider, { note: row.warning ?? null }) : null;
  const efforts = direct ? effortOptions(role, model) : [];
  const effortValue = row.effort ?? (role === "chat" ? "" : (roleDefaultEffort(role, model) ?? ""));
  const warning = direct ? providerWarning(row.provider, view) : null;
  const look = statusNeedsLook(row.status.kind);
  const describedBy = note ? noteId : undefined;
  const effortShown = efforts.length > 0;
  // What the effort choice means, under the row and read when the Select is focused.
  const effortLine = effortShown ? effortCaption(role, model, effortValue || null) : null;
  const effortDescribedBy =
    [describedBy, effortLine ? effortId : undefined].filter(Boolean).join(" ") || undefined;

  return (
    <li data-row-key={row.key} className="border-t border-rule py-2.5">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <span aria-hidden="true" className="w-4 shrink-0 pt-0.5 font-num text-xs text-ink3">
          {index + 1}
        </span>
        <div className="min-w-0 flex-1 basis-48 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {/* Greyed when the model can no longer answer; the status line under it says so. */}
            <span
              className={`break-words text-sm font-semibold ${row.status.kind === "retired" ? "text-ink4" : "text-ink"}`}
            >
              {name}
            </span>
            <span
              data-help="settings-role-provider"
              className="shrink-0 rounded-[var(--radius-sm)] bg-accent-soft px-1.5 py-0.5 text-[0.625rem] font-medium text-accent-text"
            >
              {chipLabel(row)}
            </span>
          </div>
          <div className="flex flex-wrap items-baseline gap-x-3">
            <p className={`text-sm ${look ? "text-st-due" : "text-ink3"}`}>
              <span aria-hidden="true" className="mr-1.5">
                {look ? "!" : "✓"}
              </span>
              {statusText(row.status, row.provider)}
              {row.status.kind === "not_working" && row.kind === "cloud" && (
                <>
                  {" "}
                  <Button
                    type="button"
                    variant="tertiary"
                    size="xs"
                    data-act="again"
                    aria-label={tryAgainName(name)}
                    onClick={actions.onTryAgain}
                  >
                    {say("Try again now")}
                  </Button>
                </>
              )}
            </p>
            <p className="text-xs text-ink3">{costLine(row, view)}</p>
          </div>
          {direct && (
            <p className="text-xs text-ink3">
              {directTag(row.provider)}
              {warning ? `. ${warning}` : ""}
            </p>
          )}
          {effortLine && (
            <p id={effortId} className="text-xs text-ink3">
              {effortLine}
            </p>
          )}
          {row.kind === "local" && (
            <p className="text-xs text-ink3">
              {localFailureLine(index === count - 1, row.local_elsewhere === true, row.model)}
            </p>
          )}
          {grouped && <p className="text-xs text-ink3">{GROUP_LINE}</p>}
          {note && (
            <p id={noteId} className="text-xs text-ink3">
              {note}
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {effortShown && (
            <Select
              compact
              data-help="settings-role-effort"
              aria-label={effortName(name)}
              aria-describedby={effortDescribedBy}
              value={effortValue}
              onChange={(e) => actions.onEffort(effortToWrite(role, model, e.target.value))}
            >
              {efforts.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
          <Button
            type="button"
            variant="tertiary"
            size="xs"
            data-act="up"
            disabled={index === 0}
            title={say("Move up")}
            aria-label={moveName(name, "up", index, count)}
            onClick={() => actions.onMove("up")}
          >
            <span aria-hidden="true">↑</span>
          </Button>
          <Button
            type="button"
            variant="tertiary"
            size="xs"
            data-act="down"
            disabled={index === count - 1}
            title={say("Move down")}
            aria-label={moveName(name, "down", index, count)}
            onClick={() => actions.onMove("down")}
          >
            <span aria-hidden="true">↓</span>
          </Button>
          <Button
            type="button"
            variant="tertiary"
            size="xs"
            data-act="remove"
            // The only row cannot go. `aria-disabled`, not `disabled`: a disabled button leaves the
            // tab order, so a keyboard or screen-reader user would never hear WHY it does nothing.
            aria-disabled={lastOne || undefined}
            title={lastOne ? KEEP_ONE : say("Remove")}
            aria-label={removeName(name)}
            aria-describedby={
              [lastOne ? keepId : undefined, effortShown ? undefined : describedBy]
                .filter(Boolean)
                .join(" ") || undefined
            }
            className={lastOne ? "cursor-not-allowed opacity-60" : "hover:text-st-blocked"}
            onClick={lastOne ? undefined : actions.onRemove}
          >
            <span aria-hidden="true">×</span>
          </Button>
          {lastOne && <VisuallyHidden id={keepId}>{KEEP_ONE}.</VisuallyHidden>}
        </div>
      </div>
    </li>
  );
}
