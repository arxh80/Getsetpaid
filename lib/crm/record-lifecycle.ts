import "server-only";

// Soft delete and restore for the CRM's top-level records: one implementation,
// so the tenant clause, the row count and the state predicate cannot drift
// between entities. NOT a "use server" module -- the exported actions in each
// entity's own module are the public surface.

import { revalidatePath } from "next/cache";
import { authoriseOrg, stateFor } from "@/lib/crm/actions";
import { commitWrite, FAILED_MESSAGE } from "@/lib/crm/write";
import { echoedValues, field, type FormState } from "@/lib/forms";
import { createClient } from "@/lib/supabase/server";

export interface RecordKind {
  /** The table, which is also the route segment. A literal, never from a request. */
  readonly table: string;
  /** For the server log. */
  readonly noun: string;
  /** The form field carrying the record's id. */
  readonly idField: string;
  readonly permission: string;
}

async function setDeleted(
  formData: FormData,
  { table, noun, idField, permission }: RecordKind,
  deleting: boolean,
  message: string,
): Promise<FormState> {
  const auth = await authoriseOrg(field(formData, "orgSlug"), formData, permission);
  if (!auth.ok) return auth.state;
  const org = auth.org;

  const id = field(formData, idField);
  if (!id) return { error: FAILED_MESSAGE, values: echoedValues(formData) };

  const supabase = await createClient();
  const result = await commitWrite(`${deleting ? "delete" : "restore"} ${noun} ${id}`, () => {
    const write = supabase
      .from(table)
      .update({ deleted_at: deleting ? new Date().toISOString() : null }, { count: "exact" })
      .eq("organisation_id", org.id)
      .eq("id", id);
    // The predicate mirrors the write: deleting a deleted record, or restoring
    // a live one, matches nothing rather than reporting a success.
    return deleting ? write.is("deleted_at", null) : write.filter("deleted_at", "not.is", null);
  });

  if (result.outcome === "applied") {
    revalidatePath(`/${org.slug}/${table}`);
    revalidatePath(`/${org.slug}/${table}/deleted`);
    revalidatePath(`/${org.slug}/${table}/${id}`);
  }
  return stateFor(result, message, formData);
}

export async function softDeleteRecord(formData: FormData, kind: RecordKind, message: string): Promise<FormState> {
  return setDeleted(formData, kind, true, message);
}

export async function restoreRecord(formData: FormData, kind: RecordKind, message: string): Promise<FormState> {
  return setDeleted(formData, kind, false, message);
}
