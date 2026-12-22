import { describe, expect, it, vi } from "vitest";

// Every record delete and restore action, run against a recording client.

const seen = vi.hoisted(() => ({ calls: [] as unknown[][], paths: [] as string[], permission: "" }));

vi.mock("next/cache", () => ({ revalidatePath: (p: string) => void seen.paths.push(p) }));
vi.mock("@/lib/crm/actions", async (original) => ({
  ...(await original<object>()),
  authoriseOrg: async (_slug: unknown, _data: unknown, permission: string) => {
    seen.permission = permission;
    return { ok: true, org: { id: "org-1", slug: "acme" } };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const query: object = new Proxy(
      {},
      {
        get: (_t, key) =>
          key === "then"
            ? (resolve: (v: unknown) => void) => resolve({ error: null, count: 1, data: null })
            : (...args: unknown[]) => {
                seen.calls.push([key, ...args]);
                return query;
              },
      },
    );
    return { from: (table: string) => (seen.calls.push(["from", table]), query) };
  },
}));

import { deleteAgencyAction, restoreAgencyAction } from "@/lib/crm/agencies";
import { deleteArtistAction, restoreArtistAction } from "@/lib/crm/artists";
import { deleteCompanyAction, restoreCompanyAction } from "@/lib/crm/companies";
import { deleteContactAction, restoreContactAction } from "@/lib/crm/contacts";
import { deleteEventAction, restoreEventAction } from "@/lib/crm/events";
import { deleteNoteAction, restoreNoteAction } from "@/lib/crm/notes";
import { deleteMeetingAction, deleteTaskAction, restoreMeetingAction, restoreTaskAction } from "@/lib/crm/tasks";
import { deleteVenueAction, restoreVenueAction } from "@/lib/crm/venues";

const ROWS = [
  ["agencies", "agencyId", "manage_contacts", deleteAgencyAction, restoreAgencyAction],
  ["artists", "artistId", "manage_artists", deleteArtistAction, restoreArtistAction],
  ["companies", "companyId", "manage_contacts", deleteCompanyAction, restoreCompanyAction],
  ["contacts", "contactId", "manage_contacts", deleteContactAction, restoreContactAction],
  ["events", "eventId", "manage_events", deleteEventAction, restoreEventAction],
  ["notes", "noteId", "manage_notes", deleteNoteAction, restoreNoteAction],
  ["tasks", "taskId", "manage_tasks", deleteTaskAction, restoreTaskAction],
  ["meetings", "meetingId", "manage_meetings", deleteMeetingAction, restoreMeetingAction],
  ["venues", "venueId", "manage_venues", deleteVenueAction, restoreVenueAction],
] as const;

describe.each(ROWS)("%s delete and restore", (table, idField, permission, remove, restore) => {
  for (const [verb, action] of [["delete", remove], ["restore", restore]] as const) {
    it(`${verb} writes one tenant-scoped, state-checked update`, async () => {
      seen.calls.length = 0;
      seen.paths.length = 0;
      const data = new FormData();
      data.set("orgSlug", "acme");
      data.set(idField, "rec-1");
      const state = await action({}, data);

      expect(state.message).toMatch(verb === "delete" ? /^Deleted\./ : /^Restored\./);
      expect(seen.permission).toBe(permission);
      expect(seen.calls).toEqual([
        ["from", table],
        ["update", { deleted_at: verb === "delete" ? expect.any(String) : null }, { count: "exact" }],
        ["eq", "organisation_id", "org-1"],
        ["eq", "id", "rec-1"],
        verb === "delete" ? ["is", "deleted_at", null] : ["filter", "deleted_at", "not.is", null],
      ]);
      expect(seen.paths).toEqual([`/acme/${table}`, `/acme/${table}/deleted`, `/acme/${table}/rec-1`]);
    });

    it(`${verb} without an id writes nothing`, async () => {
      seen.calls.length = 0;
      const state = await action({}, new FormData());
      expect(state.error).toBeTruthy();
      expect(seen.calls).toEqual([]);
    });
  }
});
