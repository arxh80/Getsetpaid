import "server-only";

import { LINK_PANEL_LIMIT, loadLinkOptions } from "@/lib/crm/queries";
import type { PickerGroup, PickerOption } from "@/lib/invoices/picker";
import { createClient } from "@/lib/supabase/server";

/** What the editor's pickers offer before anyone searches: the head of each list. */
export async function loadPickerGroups(
  organisationId: string,
): Promise<{ recipients: PickerGroup[]; events: PickerGroup[] } | null> {
  const group = async (
    table: "companies" | "contacts" | "events",
    label: string | null,
    prefix: string,
  ): Promise<PickerGroup | null> => {
    const rows = await loadLinkOptions(table, organisationId, []);
    if (rows === null) return null;
    return {
      label,
      options: rows.map((r) => ({ value: prefix + r.id, name: r.name })),
      more: rows.length >= LINK_PANEL_LIMIT,
    };
  };
  const [companies, contacts, events] = await Promise.all([
    group("companies", "Companies", "company:"),
    group("contacts", "Contacts", "contact:"),
    group("events", null, ""),
  ]);
  if (!companies || !contacts || !events) return null;
  return { recipients: [companies, contacts], events: [events] };
}

/** The draft's saved recipient (`company:<id>`, `contact:<id>`) or event id, with its name. */
export async function loadPickerOption(
  organisationId: string,
  value: string,
): Promise<PickerOption | null> {
  if (!value) return null;
  const [kind, id] = value.includes(":") ? value.split(":") : ["event", value];
  const table = kind === "company" ? "companies" : kind === "contact" ? "contacts" : "events";
  const supabase = await createClient();
  const { data, error } = await supabase
    .from(table)
    .select("name")
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) console.error(`[invoices] picker ${table} name lookup failed:`, error.message);
  return data ? { value, name: String(data.name) } : null;
}
