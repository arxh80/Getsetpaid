"use client";

import { useState, useTransition } from "react";
import { searchInvoicePickerAction } from "@/lib/invoices/picker-search";
import type { PickerGroup, PickerKind, PickerOption } from "@/lib/invoices/picker";
import { formatRetryAfter } from "@/lib/format/duration";
import { MAX_SEARCH_LENGTH } from "@/lib/list/params";
import { Field, SelectField } from "@/components/ui/field";
import { Button } from "@/components/ui/button";

// A native <select> with a name search beside it: the select first offers the
// head of the list, and a search replaces its options with the matches.

export function SearchablePicker({
  orgSlug,
  kind,
  label,
  name,
  emptyLabel,
  missingLabel,
  value,
  error,
  initialGroups,
  current,
}: {
  orgSlug: string;
  kind: PickerKind;
  label: string;
  name: string;
  emptyLabel: string;
  missingLabel: string;
  value: string;
  error?: string;
  initialGroups: readonly PickerGroup[];
  /** The saved choice, which may sit outside the first page of its list. */
  current: PickerOption | null;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ groups: readonly PickerGroup[]; version: number }>({ groups: initialGroups, version: 0 });
  const [status, setStatus] = useState("");
  const [searching, startSearch] = useTransition();
  const [picked, setPicked] = useState<PickerOption | null>(current);
  // The form echoes what was submitted; follow it when it changes.
  const [echoed, setEchoed] = useState(value);
  const [selected, setSelected] = useState(value);
  if (echoed !== value) {
    setEchoed(value);
    setSelected(value);
  }

  const shown = found.groups.flatMap((g) => g.options);
  const hidden = selected && !shown.some((o) => o.value === selected);
  const more = found.groups.some((g) => g.more);

  const search = () =>
    startSearch(async () => {
      const q = query.trim();
      if (!q) {
        setFound((f) => ({ groups: initialGroups, version: f.version + 1 }));
        setStatus("");
        return;
      }
      const result = await searchInvoicePickerAction(orgSlug, kind, q);
      if (result.outcome === "rate_limited") {
        setStatus(`You’ve reached the search limit for now. Try again in ${formatRetryAfter(result.retryAfterSeconds)}.`);
      } else if (result.outcome !== "results") {
        setStatus("We couldn’t search just now. Try again in a moment.");
      } else {
        const count = result.groups.reduce((n, g) => n + g.options.length, 0);
        setFound((f) => ({ groups: result.groups, version: f.version + 1 }));
        setStatus(count === 0 ? "No matches. Try a shorter piece of the name." : `${count} ${count === 1 ? "match" : "matches"} in the list.`);
      }
    });

  return (
    <div className="flex flex-col gap-2">
      <SelectField
        label={label}
        name={name}
        key={`${value}|${found.version}`}
        defaultValue={selected}
        error={error}
        onChange={(e) => {
          const option = shown.find((o) => o.value === e.target.value);
          if (option) setPicked(option);
          setSelected(e.target.value);
        }}
      >
        <option value="">{emptyLabel}</option>
        {hidden ? <option value={selected}>{picked?.value === selected ? picked.name : missingLabel}</option> : null}
        {found.groups.map((group) => {
          const options = group.options.map((o) => <option key={o.value} value={o.value}>{o.name}</option>);
          return group.label ? <optgroup key={group.label} label={group.label}>{options}</optgroup> : options;
        })}
      </SelectField>
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field
            label={`Find ${kind === "event" ? "an event" : "a recipient"} by name`}
            type="search"
            value={query}
            maxLength={MAX_SEARCH_LENGTH}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // Enter here must search, not save the draft around it.
              if (e.key !== "Enter") return;
              e.preventDefault();
              search();
            }}
          />
        </div>
        <Button type="button" variant="secondary" onClick={search} pending={searching} pendingLabel="Searching…">
          Find
        </Button>
      </div>
      <p role="status" className="text-sm text-ink-muted">
        {status || (more ? "The list shows the first names only. Search to find others." : "")}
      </p>
    </div>
  );
}
