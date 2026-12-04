// What the search page and the Interventions page share: the project's runs (for the run combobox and the
// scenario and condition selects), "Save search", and the saved searches in the left rail.
import { useEffect, useId, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, type RunSummary, type SavedSearch, type SearchQuery } from "../api";
import { DebouncedInput } from "../components/DebouncedInput";
import { Feedback, useAction } from "../components/Forms";
import { Button, Checkbox, Field, focusAfterRemoval, Input, Popover, Select, useConfirm, useToast, type SavedFacet } from "../components/ui";
import { useAsync } from "../hooks";
import { truncate } from "../lib/format";
import { projectPath } from "../lib/projects";
import { queryChips, sameQuery, savedPath, suggestName } from "../lib/searchQuery";

/** How many of the project's newest runs the run combobox and the scenario and condition selects draw on. */
const RUNS = 100;

/** The project's newest runs, for the filters' options. */
export function useProjectRuns(project: string): RunSummary[] {
  const runs = useAsync(() => api.runs({ project, limit: RUNS }), [project]);
  return runs.data?.items ?? [];
}

/** The scenarios (or conditions) of the runs, sorted, with the current value kept when no run lists it. */
export function cellOptions(runs: RunSummary[], key: "scenarios" | "conditions", current?: string | null): string[] {
  const values = [...new Set(runs.flatMap((r) => r[key]))].sort();
  if (current && !values.includes(current)) values.push(current);
  return values;
}

/** A select of scenarios or conditions ("" is any). */
export function CellSelect({ label, any, options, value, onChange }: { label: string; any: string; options: string[]; value?: string | null; onChange: (value: string | undefined) => void }) {
  return (
    <Select aria-label={label} value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{any}</option>
      {options.map((v) => (
        <option key={v} value={v}>
          {v}
        </option>
      ))}
    </Select>
  );
}

/** The run filter: type a slug or a name, or pick one of the newest runs; a name typed in full becomes its slug. */
export function RunCombobox({ runs, value, onCommit }: { runs: RunSummary[]; value?: string | null; onCommit: (slug: string | undefined) => void }) {
  const list = useId();
  return (
    <>
      <DebouncedInput
        type="search"
        className="run-combobox"
        list={list}
        aria-label="Run"
        placeholder="Run: name or slug…"
        value={value ?? ""}
        onCommit={(typed) => {
          const v = typed.trim();
          onCommit(v ? (runs.find((r) => r.name === v)?.slug ?? v) : undefined);
        }}
      />
      <datalist id={list}>
        {runs.map((r) => (
          <option key={r.slug} value={r.slug} label={r.name ? truncate(r.name, 60) : r.slug} />
        ))}
      </datalist>
    </>
  );
}

/** The run's name for an active filter chip, else its slug. */
export function runLabel(runs: RunSummary[], slug: string): string {
  return runs.find((r) => r.slug === slug)?.name ?? slug;
}

/** The id of the page header's "Saved as …" (it takes the focus after a save). */
export const SAVED_AS_ID = "saved-as";

/** "Save search": a name, and whether new runs with hits should notify. `note` says what is not saved. */
export function SaveSearch({ project, query, onSaved, note }: { project: string; query: SearchQuery; onSaved: () => void; note?: string }) {
  const toast = useToast();
  const [name, setName] = useState(suggestName(query));
  const [notify, setNotify] = useState(true);
  const save = useAction();
  const key = JSON.stringify(query);
  useEffect(() => setName(suggestName(JSON.parse(key) as SearchQuery)), [key]);
  return (
    <Popover label="Save search" className="save-search" panelClassName="save-search-panel">
      {(close) => {
        const submit = async (event: FormEvent) => {
          event.preventDefault();
          const named = name.trim();
          if (await save.run(() => api.createSavedSearch({ project, name: named, query, notify }))) {
            close();
            toast(`Saved as “${named}”`);
            onSaved();
            // the page now says "Saved as …" instead of offering Save search: the keyboard goes there
            focusAfterRemoval(SAVED_AS_ID);
          }
        };
        return (
          <form className="save-search-form" onSubmit={submit}>
            <Field label="Name">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required autoFocus />}</Field>
            <Checkbox label="Tell me when a new run has hits" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            {note ? <p className="small muted save-search-note">{note}</p> : null}
            <div className="form-actions">
              <Button type="submit" variant="primary" size="sm" disabled={save.busy || !name.trim()}>
                {save.busy ? "Saving…" : "Save"}
              </Button>
            </div>
            <Feedback error={save.error} />
          </form>
        );
      }}
    </Popover>
  );
}

/** The caller's saved searches of one mode in this project, and the one the page shows (if any). */
export function useSavedSearches(project: string, mode: "messages" | "events", query: SearchQuery) {
  const saved = useAsync(() => api.savedSearches(project), [project]);
  const items = (saved.data?.items ?? []).filter((s) => (s.query.mode ?? "messages") === mode);
  const current = items.find((s) => sameQuery(s, query));
  return { items, current, reload: saved.reload, loading: saved.data === undefined && !saved.error };
}

/** The rail's "Saved" entries: open one, watch it for new runs (the bell), or delete it after a confirmation. */
export function useSavedFacets(project: string, items: SavedSearch[], reload: () => void): { facets: SavedFacet[]; open: (id: string | number) => void } {
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const failed = (what: string) => (e: unknown) => toast(`Could not ${what}: ${e instanceof Error ? e.message : String(e)}`);
  const facets = items.map(
    (s): SavedFacet => ({
      id: s.id,
      label: (
        <span className="saved-name" title={queryChips(s.query).join(" · ")}>
          {s.name}
        </span>
      ),
      notify: s.notify,
      onToggleNotify: () =>
        api.patchSavedSearch(s.id, { notify: !s.notify }).then(() => {
          toast(s.notify ? `“${s.name}” no longer notifies you` : `You hear about new runs with hits of “${s.name}”`);
          reload();
        }, failed("change it")),
      onRemove: async () => {
        // the entry and its remove button go: the rail's first heading keeps the keyboard
        const heading = (document.activeElement as HTMLElement | null)?.closest(".facet-section")?.querySelector<HTMLElement>("h2");
        const ok = await confirm({ title: `Delete the saved search “${s.name}”?`, body: "It stops notifying you about new runs. The runs and their messages stay.", confirmLabel: "Delete" });
        if (!ok) return;
        await api.deleteSavedSearch(s.id).then(() => {
          toast(`Deleted “${s.name}”`);
          reload();
          focusAfterRemoval(heading);
        }, failed("delete it"));
      },
    }),
  );
  const open = (id: string | number) => {
    const s = items.find((x) => x.id === id);
    if (s) navigate(projectPath(project, savedPath(s.query)));
  };
  return { facets, open };
}
