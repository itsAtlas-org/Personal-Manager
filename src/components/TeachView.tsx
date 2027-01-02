// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The "Teach" tab (entity-resolution foundation, PR 2): a power surface onto the canonical
// `entities` / `entity_aliases` data. It introduces NO new write path — every action calls the
// same backend commands a review correction does, so an inline correction and a Teach merge end in
// identical rules-file state. Browse project entities + their aliases, rename a canonical
// everywhere at once, merge a variant into its real project so it never recurs, or add a name you
// know means the same thing. Visibility is Depth-keyed (hidden for the minimalist preset) and
// toggleable in Settings; hiding it hides only this editor — deterministic resolution keeps running.

import { useEffect, useMemo, useState } from "react";
import {
  addEntityAlias,
  removeEntityAlias,
  listEntities,
  listProjectOverviews,
  mergeEntities,
  renameEntity,
} from "../lib/ipc";
import type { Entity } from "../lib/types";
import { useDevMode } from "../lib/capabilities";
import { useDepth } from "../theme";
import { TeachPlaces } from "./TeachPlaces";
import { TeachPreferences } from "./TeachPreferences";
import { TeachTags } from "./TeachTags";
import { DevRaw } from "./dev/DevRaw";
import {
  Button,
  Callout,
  Card,
  Dialog,
  Explain,
  Input,
  Select,
  Skeleton,
  cn,
  useFieldA11y,
} from "./ui";
import { CHIP_INPUT } from "./ui/chipInput";
import { say, sayCount, sayWith } from "../kit/lib/words";
import { projectName, UNSORTED } from "../lib/projectName";

/** The always-present fallback bucket; we don't nudge merges for it. */

interface TeachViewProps {
  /** Go to Documents, from a Teach tab with no projects yet. Absent: it offers no button. */
  onOpenDocuments?: () => void;
  /** Open a chat at one of its messages. */
  onOpenChat?: (conversationId: number, messageId: number | null) => void;
}

export function TeachView({ onOpenDocuments, onOpenChat }: TeachViewProps = {}) {
  const { showPower } = useDepth();
  // null = first load (skeleton); [] = loaded-but-empty.
  const [entities, setEntities] = useState<Entity[] | null>(null);
  // Document counts per canonical name, joined from the focus-view overviews (existing command),
  // so a merge can say how much moves without a new backend query.
  const [docCounts, setDocCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Inline editors (one open at a time per entity).
  const [renaming, setRenaming] = useState<{ id: number; value: string } | null>(null);
  const [aliasing, setAliasing] = useState<{ id: number; value: string } | null>(null);
  // The merge modal: the entity being folded away, and the chosen survivor.
  const [mergeSource, setMergeSource] = useState<Entity | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState<number | null>(null);
  // The merge dialog's survivor picker. Minted here rather than in the dialog's JSX because that
  // JSX is a conditional branch, and it is the last unnamed combobox in the Teach surface.
  const mergeTargetField = useFieldA11y();

  async function load() {
    setError(null);
    try {
      const [ents, overviews] = await Promise.all([listEntities(), listProjectOverviews()]);
      const counts: Record<string, number> = {};
      for (const o of overviews) counts[o.name] = o.doc_count;
      setDocCounts(counts);
      setEntities(ents);
    } catch (e) {
      setError(String(e));
      setEntities((prev) => prev ?? []); // don't hang on the skeleton if the first load fails
    }
  }

  useEffect(() => {
    void load();
  }, []);

  // Run a mutation, then reload from the backend so the UI reflects the true rules state.
  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function commitRename() {
    if (!renaming) return;
    const { id, value } = renaming;
    const name = value.trim();
    setRenaming(null);
    const current = entities?.find((e) => e.id === id)?.canonical_name;
    if (!name || name === current) return;
    await run(() => renameEntity(id, name));
  }

  async function commitAlias() {
    if (!aliasing) return;
    const { id, value } = aliasing;
    const alias = value.trim();
    setAliasing(null);
    if (!alias) return;
    await run(() => addEntityAlias(id, alias));
  }

  function openMerge(source: Entity, targetId?: number) {
    setMergeSource(source);
    setMergeTargetId(targetId ?? null);
  }

  async function confirmMerge() {
    if (!mergeSource || mergeTargetId == null) return;
    const from = mergeSource.id;
    const into = mergeTargetId;
    setMergeSource(null);
    setMergeTargetId(null);
    await run(() => mergeEntities(from, into));
  }

  // A conservative "these look identical" nudge: canonical names that normalise to the same string
  // (e.g. "Atlas - PM" vs "atlas pm"). High-precision and user-confirmed — NOT the deferred
  // embedding-based auto-detection (that's the parked "Richer entity resolution" tier).
  const suggestions = useMemo(() => findIdenticalPairs(entities ?? []), [entities]);

  const mergeTarget = entities?.find((e) => e.id === mergeTargetId) ?? null;

  return (
    <div className="flex h-full flex-col">
      <header className="pm-screen-head pm-screen-head--column">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h1 className="pm-h1">{say("Teach")}</h1>
            <Explain title={say("What is Teach?")}>
              <p>{say("This is where you tell PM how your projects are named.")}</p>
              <p>
                {say(
                  "Merge a second spelling into the real project so it stops coming back. Rename a project everywhere at once. Add another name that means the same project.",
                )}
              </p>
              <p>{say("Correcting a project under To review in Documents does this too.")}</p>
            </Explain>
          </div>
          <p className="mt-1 text-sm text-ink3">
            {entities == null
              ? say("Loading…")
              : entities.length === 0
                ? say("No projects yet")
                : sayCount(entities.length, "{n} project", "{n} projects")}
          </p>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-6 py-6">
          <p className="mb-5 text-sm text-ink2" data-help="teach-intro">
            {say("Teach PM how your projects are named.")}
          </p>

          {error && (
            <Callout size="md" className="mb-4">
              {error}
            </Callout>
          )}

          {entities == null ? (
            <ul className="flex flex-col gap-3">
              {Array.from({ length: 4 }).map((_, i) => (
                <li key={i}>
                  <Card className="p-4">
                    <Skeleton className="h-5 w-40" />
                    <Skeleton className="mt-3 h-4 w-24" />
                  </Card>
                </li>
              ))}
            </ul>
          ) : entities.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-6 text-center">
              <h2 className="pm-h2">{say("No projects yet.")}</h2>
              <p className="max-w-sm text-sm text-ink3">
                {say("Add documents and sort them. The projects you file them under appear here.")}
              </p>
              {onOpenDocuments && (
                <Button variant="secondary" onClick={onOpenDocuments}>
                  {say("Add documents")}
                </Button>
              )}
            </div>
          ) : (
            <>
              {suggestions.length > 0 && (
                <div className="mb-5" data-help="teach-suggestions">
                  <h2 className="pm-h2 pb-2">{say("These look like the same project")}</h2>
                  <ul className="flex flex-col gap-2">
                    {suggestions.map(([a, b]) => (
                      <li key={`${a.id}-${b.id}`}>
                        <Card className="flex items-center justify-between gap-3 px-4 py-2.5">
                          <span className="min-w-0 truncate text-sm text-ink2">
                            <span className="text-ink">{a.canonical_name}</span>
                            <span className="text-ink3"> ↔ </span>
                            <span className="text-ink">{b.canonical_name}</span>
                          </span>
                          <Button
                            variant="secondary"
                            disabled={busy}
                            onClick={() => {
                              // Default to keeping the more-used name; the modal lets you flip it.
                              const aDocs = docCounts[a.canonical_name] ?? 0;
                              const bDocs = docCounts[b.canonical_name] ?? 0;
                              const [from, into] = aDocs <= bDocs ? [a, b] : [b, a];
                              openMerge(from, into.id);
                            }}
                          >
                            {say("Merge…")}
                          </Button>
                        </Card>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <ul className="flex flex-col gap-3">
                {entities.map((entity) => (
                  <EntityCard
                    key={entity.id}
                    entity={entity}
                    docCount={docCounts[entity.canonical_name] ?? 0}
                    showPower={showPower}
                    busy={busy}
                    renaming={renaming?.id === entity.id ? renaming.value : null}
                    aliasing={aliasing?.id === entity.id ? aliasing.value : null}
                    onRenameStart={() =>
                      setRenaming({ id: entity.id, value: entity.canonical_name })
                    }
                    onRenameChange={(value) => setRenaming({ id: entity.id, value })}
                    onRenameCommit={commitRename}
                    onRenameCancel={() => setRenaming(null)}
                    onAliasStart={() => setAliasing({ id: entity.id, value: "" })}
                    onAliasChange={(value) => setAliasing({ id: entity.id, value })}
                    onAliasCommit={commitAlias}
                    onAliasCancel={() => setAliasing(null)}
                    onAliasRemove={(alias) => void run(() => removeEntityAlias(entity.id, alias))}
                    onMerge={() => openMerge(entity)}
                  />
                ))}
              </ul>
            </>
          )}

          {/* Re-tag the library from one store-wide vocabulary (#580). Shown regardless of whether
              any projects exist — tags are a separate axis, and a library with everything in
              Unsorted is exactly the one whose tags need the most help.

              NOT power-gated. It was, and that was a mistake: the default depth is `standard`, and
              this section is the ONLY way to repair tag data that every vault built before v3.100
              already has wrong — the release notes tell every user to come here by name. A repair
              instruction pointing at a screen most installs don't render reaches nobody. Nothing
              else on this tab is depth-gated either. */}
          <TeachTags />

          {/* Structured preferences (§4.5) live here too — shown even with no projects yet, since a
              global/context preference (or one migrated from the old profile) needs no project. */}
          {entities != null && <TeachPreferences projects={entities} onOpenChat={onOpenChat} />}

          <TeachPlaces />
        </div>
      </div>

      {/* The body stays inside the `mergeSource &&` guard rather than being hoisted into the shell:
          every line of it names the project being folded away. */}
      <Dialog
        open={mergeSource != null}
        onClose={() => (busy ? undefined : setMergeSource(null))}
        widthClassName="max-w-md"
        title={say("Merge projects")}
      >
        {mergeSource && (
          <>
            <p className="mt-2 text-sm leading-relaxed text-ink3">
              {sayWith(
                "Fold <b>{project}</b> into another project. Its {documents} and all its other names move to the project you keep, and <b>{project}</b> disappears.",
                {
                  b: (c) => <span className="font-medium text-ink2">{c}</span>,
                  project: projectName(mergeSource.canonical_name),
                  documents: docCount(docCounts[mergeSource.canonical_name] ?? 0),
                },
              )}
            </p>

            {/* `live={false}`: standing prose about what Unsorted is, not a failure report. */}
            {mergeSource.canonical_name === UNSORTED && (
              <Callout as="p" size="md" live={false} className="mt-3">
                {say(
                  "Unsorted is PM’s inbox — it can’t be merged into another project. Everything new lands here first, so folding it away would empty your inbox into that project.",
                )}
              </Callout>
            )}

            <label {...mergeTargetField.labelProps} className="mt-4 block text-xs text-ink3">
              {say("Keep this project")}
            </label>
            <Select
              {...mergeTargetField.controlProps}
              value={mergeTargetId ?? ""}
              onChange={(e) => setMergeTargetId(e.target.value ? Number(e.target.value) : null)}
              className="mt-1 w-full"
            >
              <option value="">{say("Choose a project…")}</option>
              {entities
                ?.filter((e) => e.id !== mergeSource.id)
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {projectName(e.canonical_name)}
                  </option>
                ))}
            </Select>

            <div className="mt-5 flex justify-end gap-2">
              <Button variant="tertiary" onClick={() => setMergeSource(null)} disabled={busy}>
                {say("Cancel")}
              </Button>
              <Button
                variant="primary"
                onClick={() => void confirmMerge()}
                disabled={busy || mergeTargetId == null || mergeSource.canonical_name === UNSORTED}
              >
                {busy
                  ? say("Merging…")
                  : mergeTarget
                    ? say("Merge into {canonicalName}", {
                        canonicalName: mergeTarget.canonical_name,
                      })
                    : say("Merge")}
              </Button>
            </div>
          </>
        )}
      </Dialog>
    </div>
  );
}

function EntityCard({
  entity,
  docCount,
  showPower,
  busy,
  renaming,
  aliasing,
  onRenameStart,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
  onAliasStart,
  onAliasChange,
  onAliasCommit,
  onAliasCancel,
  onAliasRemove,
  onMerge,
}: {
  entity: Entity;
  docCount: number;
  showPower: boolean;
  busy: boolean;
  renaming: string | null;
  aliasing: string | null;
  onRenameStart: () => void;
  onRenameChange: (v: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  onAliasStart: () => void;
  onAliasChange: (v: string) => void;
  onAliasCommit: () => void;
  onAliasCancel: () => void;
  onAliasRemove: (alias: string) => void;
  onMerge: () => void;
}) {
  // The aliases are every known name; drop the canonical self-alias to show only the *variants*
  // that resolve to it.
  const variants = entity.aliases.filter((a) => a !== entity.canonical_name);
  // The seeded Unsorted inbox can't be renamed or merged away (the backend refuses both). Disable
  // those affordances here so the guard reads as a guided control, not a raw error after the click —
  // parity with the merge modal's block. Adding / removing its alternate names stays allowed.
  const isUnsorted = entity.canonical_name === UNSORTED;
  const { devMode } = useDevMode();

  return (
    <li>
      <Card className="p-4" data-help="teach-entity">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-48">
            {renaming != null ? (
              <div className="flex items-center gap-2">
                <Input
                  autoFocus
                  value={renaming}
                  onChange={(e) => onRenameChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") onRenameCommit();
                    if (e.key === "Escape") onRenameCancel();
                  }}
                  className="w-56"
                  aria-label={say("Project name")}
                />
                <Button variant="primary" onClick={onRenameCommit} disabled={busy}>
                  {say("Save")}
                </Button>
                <Button variant="tertiary" onClick={onRenameCancel} disabled={busy}>
                  {say("Cancel")}
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <span className="pm-h2 min-w-0 truncate" title={projectName(entity.canonical_name)}>
                  {projectName(entity.canonical_name)}
                </span>
                {entity.user_confirmed && (
                  <span
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-[var(--radius-sm)] bg-accent-soft px-1.5 py-0.5 text-xs text-accent-text"
                    title={say("You've confirmed this project")}
                  >
                    {say("✓ Confirmed")}
                  </span>
                )}
              </div>
            )}
            <p className="mt-1 font-num text-xs text-ink3">
              {showPower
                ? sayCount(docCount, "{n} document · id {id}", "{n} documents · id {id}", {
                    id: entity.id,
                  })
                : sayCount(docCount, "{n} document", "{n} documents")}
            </p>
          </div>

          {renaming == null && (
            <div className="flex shrink-0 items-center gap-1">
              <Button
                variant="tertiary"
                onClick={onRenameStart}
                disabled={busy || isUnsorted}
                title={isUnsorted ? say("Unsorted is PM's inbox and can't be renamed") : undefined}
              >
                {say("Rename")}
              </Button>
              <Button
                variant="tertiary"
                onClick={onMerge}
                disabled={busy || isUnsorted}
                title={
                  isUnsorted
                    ? say("Unsorted is PM's inbox and can't be merged into another project")
                    : undefined
                }
              >
                {say("Merge…")}
              </Button>
              <Button variant="tertiary" onClick={onAliasStart} disabled={busy}>
                {say("+ Name")}
              </Button>
            </div>
          )}
        </div>

        {isUnsorted && (
          <p className="mt-1 text-xs text-ink3">
            {say("PM’s inbox, so it can’t be renamed or merged.")}
          </p>
        )}

        <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <p className="text-xs font-semibold text-ink3">{say("Also known as")}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            {variants.length === 0 && aliasing == null && (
              <span className="text-xs text-ink3">{say("No other names yet.")}</span>
            )}
            {variants.map((alias) => (
              <span
                key={alias}
                className="group inline-flex items-center gap-1 rounded-[var(--radius-sm)] bg-accent-soft px-2 py-0.5 text-xs text-accent-text"
                title={say("Resolves to {canonicalName}", {
                  canonicalName: projectName(entity.canonical_name),
                })}
              >
                {alias}
                <button
                  type="button"
                  onClick={() => onAliasRemove(alias)}
                  disabled={busy}
                  aria-label={say("Remove the name {alias}", { alias })}
                  title={say("Remove “{alias}” — it stops resolving to {canonicalName}", {
                    alias,
                    canonicalName: projectName(entity.canonical_name),
                  })}
                  // Persistently visible, not hover-revealed. The removal itself works, but a fully
                  // transparent ~10px glyph with no hit padding meant people clicked the chip body
                  // (which has no handler) and reported that removing a name did nothing.
                  className="-mr-0.5 px-1 text-accent-text/60 transition hover:text-ink"
                >
                  ×
                </button>
              </span>
            ))}
            {aliasing != null && (
              <input
                autoFocus
                value={aliasing}
                onChange={(e) => onAliasChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") onAliasCommit();
                  if (e.key === "Escape") onAliasCancel();
                }}
                onBlur={onAliasCommit}
                placeholder={say("another name…")}
                aria-label={say("Add a name for {canonicalName}", {
                  canonicalName: projectName(entity.canonical_name),
                })}
                className={cn("w-32", CHIP_INPUT)}
              />
            )}
          </div>
        </div>

        {devMode && (
          <DevRaw
            label={say("entity")}
            fields={[
              ["entity_id", entity.id],
              ["confidence", `${Math.round(entity.confidence * 100)}%`],
              ["user_confirmed", entity.user_confirmed ? "yes" : "no"],
              ["aliases", entity.aliases.length],
            ]}
          />
        )}
      </Card>
    </li>
  );
}

/** "N documents" with singular/plural — small helper for the merge copy. */
function docCount(n: number): string {
  return sayCount(n, "{n} document", "{n} documents");
}

/** Normalise a name for the identical-pair nudge: lowercase, strip everything but a-z0-9. */
function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** Pairs of project entities whose canonical names normalise to the same string — a conservative,
 *  high-precision "these look identical" nudge (not the deferred embedding-based detection). Capped
 *  so the prompt never floods the page. */
function findIdenticalPairs(entities: Entity[]): Array<[Entity, Entity]> {
  const pairs: Array<[Entity, Entity]> = [];
  for (let i = 0; i < entities.length; i++) {
    for (let j = i + 1; j < entities.length; j++) {
      const a = entities[i];
      const b = entities[j];
      if (a.canonical_name === UNSORTED || b.canonical_name === UNSORTED) continue;
      const na = normalizeName(a.canonical_name);
      const nb = normalizeName(b.canonical_name);
      if (na && nb && na === nb) pairs.push([a, b]);
      if (pairs.length >= 5) return pairs;
    }
  }
  return pairs;
}
