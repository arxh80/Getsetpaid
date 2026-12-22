"use server";

// Search behind the invoice editor's pickers. Each read is `fetchListPage`
// over the entity's own list spec, so the tenant and soft-delete clauses, the
// page-size ceiling, the search budget and RLS come with it.

import { getCurrentOrg } from "@/lib/auth";
import { COMPANY_LIST, COMPANY_SELECT } from "@/lib/crm/companies-list";
import { CONTACT_LIST, CONTACT_SELECT } from "@/lib/crm/contacts-list";
import { EVENT_LIST, EVENT_SELECT } from "@/lib/crm/events-list";
import { getFinanceReadAccess } from "@/lib/crm/finance-access";
import type { PickerKind, PickerSearchResult } from "@/lib/invoices/picker";
import { MAX_PAGE_SIZE, MAX_SEARCH_LENGTH, parseListParams, toolbarParamNames } from "@/lib/list/params";
import { fetchListPage } from "@/lib/list/query";
import type { ListSpec } from "@/lib/list/spec";
import { asOneRateLimitUnit } from "@/lib/security/rate-limit";

interface Source {
  table: string;
  spec: ListSpec<string, string>;
  select: string;
  label: string | null;
  prefix: string;
}

const SOURCES: Record<PickerKind, readonly Source[]> = {
  recipient: [
    { table: "companies", spec: COMPANY_LIST, select: COMPANY_SELECT, label: "Companies", prefix: "company:" },
    { table: "contacts", spec: CONTACT_LIST, select: CONTACT_SELECT, label: "Contacts", prefix: "contact:" },
  ],
  event: [{ table: "events", spec: EVENT_LIST, select: EVENT_SELECT, label: null, prefix: "" }],
};

export async function searchInvoicePickerAction(
  orgSlug: unknown,
  kind: unknown,
  rawQuery: unknown,
): Promise<PickerSearchResult> {
  // Server actions are a public endpoint; every argument is untrusted.
  if (typeof orgSlug !== "string" || typeof rawQuery !== "string" || (kind !== "recipient" && kind !== "event")) {
    return { outcome: "unavailable" };
  }
  const q = rawQuery.trim().slice(0, MAX_SEARCH_LENGTH);
  if (q === "") return { outcome: "results", groups: [] };
  const org = await getCurrentOrg(orgSlug);
  if (!org || !(await getFinanceReadAccess(org))) return { outcome: "unavailable" };

  const sources = SOURCES[kind];
  const pages = await asOneRateLimitUnit(() =>
    Promise.all(
      sources.map((source) => {
        const names = toolbarParamNames(source.spec);
        return fetchListPage<{ id: string; name: string }, string, string>({
          spec: source.spec,
          params: parseListParams(source.spec, { [names.q]: q, [names.size]: String(MAX_PAGE_SIZE) }),
          organisationId: org.id,
          table: source.table,
          select: source.select,
          mapRow: (raw) => ({ id: String(raw.id), name: String(raw.name) }),
        });
      }),
    ),
  );

  const groups = [];
  for (const [i, page] of pages.entries()) {
    if (page.outcome === "rate_limited") return page;
    if (page.outcome !== "loaded") return { outcome: "unavailable" };
    const source = sources[i]!;
    groups.push({
      label: source.label,
      options: page.rows.map((r) => ({ value: source.prefix + r.id, name: r.name })),
      more: page.hasNext,
    });
  }
  return { outcome: "results", groups };
}
