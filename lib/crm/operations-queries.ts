import "server-only";

// Task, meeting, note and document reads, and the links between them and CRM
// records. The shared rules they follow are in lib/crm/queries.ts.

import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { safeHref } from "@/lib/crm/urls";
import { MAX_PAGE_SIZE, type ListParams, type RawSearchParams } from "@/lib/list/params";
import { fetchListPage, type ListPage, type ListQuery } from "@/lib/list/query";
import type { MeetingStatus, NoteVisibility, TaskPriority, TaskStatus } from "@/lib/crm/task-status";
import { TASK_SELECT, mapTaskRow, type TaskRow } from "@/lib/crm/tasks-list";
import { NOTE_SELECT, mapNoteRow, type NoteRow } from "@/lib/crm/notes-list";
import { DOCUMENT_SELECT, mapDocumentRow, RELATED_DOCS_LIST, RELATED_NOTES_LIST, RELATED_TASKS_LIST, relatedDocsParams, relatedNotesParams, relatedTasksParams, type DocumentRow, type RelatedDocsFilterKey, type RelatedDocsSortKey, type RelatedNotesFilterKey, type RelatedNotesSortKey, type RelatedTasksFilterKey, type RelatedTasksSortKey } from "@/lib/crm/related-list";
import { LINK_ENTITY_TYPES, type LinkEntityType } from "@/lib/crm/links";
import { type RecordResult, LINK_PANEL_LIMIT, loadLinkOptions } from "@/lib/crm/queries";

// ===========================================================================
// PHASE 4 TASK 3 -- OPERATIONS: tasks, meetings, notes and their entity links
// ===========================================================================
// The three detail loaders serve a SOFT-DELETED record (deleted_at selected,
// never filtered) so the restore route is reachable -- the same rule
// `loadEvent` and every other detail loader states. The link display and the
// three related-panel reverse reads are below them.

export interface TaskDetail {
  id: string;
  title: string;
  detail: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  dueAt: string | null;
  reminderAt: string | null;
  completedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const loadTask = cache(async (
  organisationId: string,
  taskId: string,
): Promise<RecordResult<TaskDetail>> => {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("tasks")
    .select(
      "id, title, detail, status, priority, due_at, reminder_at, completed_at, deleted_at, created_at, updated_at",
    )
    .eq("organisation_id", organisationId)
    .eq("id", taskId)
    .maybeSingle();

  if (error) {
    if (error.code === "22P02") return { outcome: "missing" };
    console.error(`[crm] task lookup failed in organisation ${organisationId}:`, error.message);
    return { outcome: "unavailable" };
  }
  if (!data) return { outcome: "missing" };
  return {
    outcome: "found",
    record: {
      id: String(data.id),
      title: String(data.title),
      detail: (data.detail as string | null) ?? null,
      status: data.status as TaskStatus,
      priority: data.priority as TaskPriority,
      dueAt: (data.due_at as string | null) ?? null,
      reminderAt: (data.reminder_at as string | null) ?? null,
      completedAt: (data.completed_at as string | null) ?? null,
      deletedAt: (data.deleted_at as string | null) ?? null,
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    },
  };
});

export interface MeetingDetail {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string | null;
  location: string | null;
  meetingUrl: string | null;
  /** safeHref()'s answer for `meetingUrl`, or null to render it as inert text. */
  meetingUrlHref: string | null;
  attendees: string | null;
  notes: string | null;
  status: MeetingStatus;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const loadMeeting = cache(async (
  organisationId: string,
  meetingId: string,
): Promise<RecordResult<MeetingDetail>> => {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("meetings")
    .select(
      "id, title, starts_at, ends_at, location, meeting_url, attendees, notes, status, deleted_at, created_at, updated_at",
    )
    .eq("organisation_id", organisationId)
    .eq("id", meetingId)
    .maybeSingle();

  if (error) {
    if (error.code === "22P02") return { outcome: "missing" };
    console.error(`[crm] meeting lookup failed in organisation ${organisationId}:`, error.message);
    return { outcome: "unavailable" };
  }
  if (!data) return { outcome: "missing" };
  return {
    outcome: "found",
    record: {
      id: String(data.id),
      title: String(data.title),
      startsAt: String(data.starts_at),
      endsAt: (data.ends_at as string | null) ?? null,
      location: (data.location as string | null) ?? null,
      meetingUrl: (data.meeting_url as string | null) ?? null,
      // NOT the raw column: the CHECK is defence in depth and does not run on
      // render. A `javascript:` written by an import or a direct PATCH renders
      // as inert text, never an anchor.
      meetingUrlHref: safeHref(data.meeting_url as string | null),
      attendees: (data.attendees as string | null) ?? null,
      notes: (data.notes as string | null) ?? null,
      status: data.status as MeetingStatus,
      deletedAt: (data.deleted_at as string | null) ?? null,
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    },
  };
});

export interface NoteDetail {
  id: string;
  body: string;
  visibility: NoteVisibility;
  ownerUserId: string;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const loadNote = cache(async (
  organisationId: string,
  noteId: string,
): Promise<RecordResult<NoteDetail>> => {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("notes")
    .select("id, body, visibility, owner_user_id, deleted_at, created_at, updated_at")
    .eq("organisation_id", organisationId)
    .eq("id", noteId)
    .maybeSingle();

  if (error) {
    if (error.code === "22P02") return { outcome: "missing" };
    console.error(`[crm] note lookup failed in organisation ${organisationId}:`, error.message);
    return { outcome: "unavailable" };
  }
  if (!data) return { outcome: "missing" };
  return {
    outcome: "found",
    record: {
      id: String(data.id),
      body: String(data.body),
      visibility: data.visibility as NoteVisibility,
      ownerUserId: String(data.owner_user_id),
      deletedAt: (data.deleted_at as string | null) ?? null,
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    },
  };
});

// ---------------------------------------------------------------------------
// The entity-link display -- the CRM records a task/meeting/note is linked to
// ---------------------------------------------------------------------------

/** The link parent's table -> its link table. */
const LINK_TABLE_FOR_PARENT = {
  tasks: "task_links",
  meetings: "meeting_links",
  notes: "note_links",
  documents: "document_links",
} as const;

export type LinkParentTable = keyof typeof LINK_TABLE_FOR_PARENT;

/** A link target's entity type -> the table its name lives in. */
const TABLE_FOR_ENTITY: Record<LinkEntityType, string> = {
  company: "companies",
  contact: "contacts",
  agency: "agencies",
  artist: "artists",
  venue: "venues",
  event: "events",
};

/** One CRM record a task/meeting/note is linked to. */
export interface LinkedEntity {
  /** The link ROW's id, for removeLinkAction. */
  linkId: string;
  entityType: LinkEntityType;
  entityId: string;
  /** Null when the caller cannot read the target -- see `loadVenueNames`. */
  name: string | null;
  /** The target is soft-deleted (still shown, not hidden). */
  isDeleted: boolean;
}

/**
 * The live links hanging off one task/meeting/note, with their targets' names.
 *
 * TWO STEPS AND A NAME RESOLVE. Step one reads the live link rows (capped at
 * LINK_PANEL_LIMIT, for the reason that constant gives -- a detail panel is not
 * a paginated surface). Step two resolves the targets' names, one query per
 * entity_type present, through the CALLER'S OWN client -- so a target the
 * caller cannot read comes back nameless (`name === null`) and the component
 * renders it as "a record outside your access", disclosing no attribute, the
 * same collision every other name lookup in this file makes.
 *
 * A DELETED TARGET IS KEPT AND FLAGGED, not filtered: the link still exists and
 * hiding the target would make the record look unlinked while the row says
 * otherwise. `entity_is_visible` (the link's own SELECT policy) has no
 * `deleted_at` term (Task 2 § OF3), so a link to a soft-deleted-but-visible
 * target is returned by the database and shown here.
 */
export async function loadLinksFor(
  parentTable: LinkParentTable,
  organisationId: string,
  parentId: string,
): Promise<LinkedEntity[] | null> {
  const supabase = await createClient();
  const table = LINK_TABLE_FOR_PARENT[parentTable];
  const { data, error } = await supabase
    .from(table)
    .select("id, entity_type, entity_id")
    .eq("organisation_id", organisationId)
    .eq("parent_id", parentId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(LINK_PANEL_LIMIT + 1);

  if (error || !data) {
    if (error && error.code !== "22P02") {
      console.error(`[crm] ${table} lookup failed:`, error.message);
    }
    // A malformed id names nothing; that is an empty list, not a failure.
    return error?.code === "22P02" ? [] : null;
  }

  // Group the ids by type, so each target table is read once.
  const idsByType = new Map<LinkEntityType, Set<string>>();
  for (const row of data) {
    const type = String(row.entity_type) as LinkEntityType;
    if (!LINK_ENTITY_TYPES.includes(type)) continue;
    if (!idsByType.has(type)) idsByType.set(type, new Set());
    idsByType.get(type)!.add(String(row.entity_id));
  }

  // `${type}:${id}` -> { name, deleted }.
  const names = new Map<string, { name: string; deleted: boolean }>();
  await Promise.all(
    [...idsByType.entries()].map(async ([type, ids]) => {
      const { data: rows, error: err } = await supabase
        .from(TABLE_FOR_ENTITY[type])
        .select("id, name, deleted_at")
        .eq("organisation_id", organisationId)
        .in("id", [...ids]);
      if (err) {
        console.error(`[crm] link target ${type} name lookup failed:`, err.message);
        return;
      }
      for (const r of rows ?? []) {
        names.set(`${type}:${String(r.id)}`, {
          name: String(r.name),
          deleted: r.deleted_at !== null,
        });
      }
    }),
  );

  return data.flatMap((row) => {
    const type = String(row.entity_type) as LinkEntityType;
    if (!LINK_ENTITY_TYPES.includes(type)) return [];
    const entityId = String(row.entity_id);
    const resolved = names.get(`${type}:${entityId}`);
    return [
      {
        linkId: String(row.id),
        entityType: type,
        entityId,
        name: resolved?.name ?? null,
        isDeleted: resolved?.deleted === true,
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// The related panel -- the tasks/notes/documents linked TO one CRM record
// ---------------------------------------------------------------------------
//
// The REVERSE of loadLinksFor: read from a contact/company/event page, "what
// operational objects point at me". Each is the two-step read `loadEventsForArtist`
// established -- read a page's worth of parent ids off the reverse-lookup index
// (`<x>_links_target_idx`, 20260902002000, confirmed to cover this in
// 20260902020000's header), then page the parent table with `.in("id", ids)`.
// One cursor, one relation, a bounded query string.

/** How many linked-parent ids the reverse read considers. A page's worth. */
export const RELATED_ID_CAP = MAX_PAGE_SIZE;

/** Read a page's worth of parent ids for a reverse link lookup, ordered/capped. */
async function reverseLinkIds(
  supabase: Awaited<ReturnType<typeof createClient>>,
  linkTable: string,
  organisationId: string,
  entityType: LinkEntityType,
  entityId: string,
): Promise<{ ids: string[]; truncated: boolean } | null> {
  const { data, error } = await supabase
    .from(linkTable)
    .select("parent_id")
    .eq("organisation_id", organisationId)
    .eq("entity_type", entityType)
    .eq("entity_id", entityId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(RELATED_ID_CAP + 1);
  if (error) {
    console.error(`[crm] ${linkTable} reverse lookup failed:`, error.message);
    return null;
  }
  const rows = data ?? [];
  return {
    ids: [...new Set(rows.slice(0, RELATED_ID_CAP).map((row) => String(row.parent_id)))],
    truncated: rows.length > RELATED_ID_CAP,
  };
}

/** The empty page a reverse read returns when nothing links to the record. */
function emptyRelatedPage<T>(): ListPage<T> {
  return {
    outcome: "loaded",
    rows: [],
    hasNext: false,
    hasPrevious: false,
    total: 0,
    firstCursor: null,
    lastCursor: null,
    recovered: null,
  };
}

export async function loadTasksForEntity(
  organisationId: string,
  entityType: LinkEntityType,
  entityId: string,
  raw: RawSearchParams,
): Promise<{
  params: ListParams<RelatedTasksSortKey, RelatedTasksFilterKey>;
  page: ListPage<TaskRow>;
  /** More are linked than RELATED_ID_CAP; only the newest are listed. */
  truncated?: boolean;
}> {
  const params = relatedTasksParams(raw);
  const supabase = await createClient();
  const linked = await reverseLinkIds(supabase, "task_links", organisationId, entityType, entityId);
  if (linked === null) return { params, page: { outcome: "unavailable" } };
  const { ids, truncated } = linked;
  if (ids.length === 0) return { params, page: emptyRelatedPage<TaskRow>() };
  const page = await fetchListPage<TaskRow, RelatedTasksSortKey, RelatedTasksFilterKey>({
    spec: RELATED_TASKS_LIST,
    params,
    organisationId,
    table: "tasks",
    select: TASK_SELECT,
    mapRow: mapTaskRow,
    applyFilters: (query: ListQuery) => query.in("id", ids),
  });
  return { params, page, truncated };
}

export async function loadNotesForEntity(
  organisationId: string,
  entityType: LinkEntityType,
  entityId: string,
  raw: RawSearchParams,
): Promise<{
  params: ListParams<RelatedNotesSortKey, RelatedNotesFilterKey>;
  page: ListPage<NoteRow>;
  /** More are linked than RELATED_ID_CAP; only the newest are listed. */
  truncated?: boolean;
}> {
  const params = relatedNotesParams(raw);
  const supabase = await createClient();
  const linked = await reverseLinkIds(supabase, "note_links", organisationId, entityType, entityId);
  if (linked === null) return { params, page: { outcome: "unavailable" } };
  const { ids, truncated } = linked;
  if (ids.length === 0) return { params, page: emptyRelatedPage<NoteRow>() };
  const page = await fetchListPage<NoteRow, RelatedNotesSortKey, RelatedNotesFilterKey>({
    spec: RELATED_NOTES_LIST,
    params,
    organisationId,
    table: "notes",
    select: NOTE_SELECT,
    mapRow: mapNoteRow,
    applyFilters: (query: ListQuery) => query.in("id", ids),
  });
  return { params, page, truncated };
}

export async function loadDocumentsForEntity(
  organisationId: string,
  entityType: LinkEntityType,
  entityId: string,
  raw: RawSearchParams,
): Promise<{
  params: ListParams<RelatedDocsSortKey, RelatedDocsFilterKey>;
  page: ListPage<DocumentRow>;
  /**
   * document id -> the id of the LIVE document_links row attaching it to THIS
   * record, so the panel can render a per-row detach control (Task 6, review
   * fix round 1). The `document_links (parent_id, entity_type, entity_id)`
   * live-unique index guarantees one live link per (document, target), so this
   * is a function, not a multimap. `removeLinkAction` soft-deletes exactly this
   * link — a per-entity detach that leaves the document and its OTHER
   * attachments untouched, unlike deleting the document.
   */
  linkIds: ReadonlyMap<string, string>;
  /** More are linked than RELATED_ID_CAP; only the newest are listed. */
  truncated?: boolean;
}> {
  const params = relatedDocsParams(raw);
  const supabase = await createClient();

  // Read the link rows directly (not via reverseLinkIds) so we keep the link
  // id alongside its document id — the detach control needs the link id.
  const { data, error } = await supabase
    .from("document_links")
    .select("id, parent_id")
    .eq("organisation_id", organisationId)
    .eq("entity_type", entityType)
    .eq("entity_id", entityId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(RELATED_ID_CAP + 1);
  if (error) {
    console.error("[crm] document_links reverse lookup failed:", error.message);
    return { params, page: { outcome: "unavailable" }, linkIds: new Map() };
  }

  const linkIds = new Map<string, string>();
  for (const row of (data ?? []).slice(0, RELATED_ID_CAP)) {
    const documentId = String(row.parent_id);
    // First (newest) live link wins; the live-unique index means there is only
    // one anyway, so this is belt over an already-unique set.
    if (!linkIds.has(documentId)) linkIds.set(documentId, String(row.id));
  }
  const ids = [...linkIds.keys()];
  if (ids.length === 0) {
    return { params, page: emptyRelatedPage<DocumentRow>(), linkIds };
  }

  const page = await fetchListPage<DocumentRow, RelatedDocsSortKey, RelatedDocsFilterKey>({
    spec: RELATED_DOCS_LIST,
    params,
    organisationId,
    table: "documents",
    select: DOCUMENT_SELECT,
    mapRow: mapDocumentRow,
    applyFilters: (query: ListQuery) => query.in("id", ids),
  });
  return { params, page, linkIds, truncated: (data ?? []).length > RELATED_ID_CAP };
}

// ---------------------------------------------------------------------------
// The org-wide documents list's two decorating reads: WHO uploaded each row,
// and WHAT each row is linked to. Both are bounded to one page's worth of
// document ids (at most MAX_PAGE_SIZE = 50) and both degrade to an empty map on
// failure — a decorative lookup must not take down the list (loadVenueNames'
// rule).
// ---------------------------------------------------------------------------

/**
 * Uploader display names for a page's document rows.
 *
 * The members page's two-query pattern (there is no FK from owner_user_id to
 * profiles — owner_user_id references auth.users and profiles.id references it
 * separately, so a PostgREST embed is a PGRST200). Runs on the CALLER'S client,
 * so profiles_select_own + profiles_select_shared_organisation decide which
 * names come back: a name appears for the caller and for people active
 * alongside them; anyone else resolves to absent, which the column renders as
 * a neutral dash rather than an oracle.
 */
export async function loadUploaderNames(
  userIds: readonly (string | null)[],
): Promise<ReadonlyMap<string, string>> {
  const unique = [...new Set(userIds.filter((id): id is string => id !== null))];
  if (unique.length === 0) return new Map();

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profiles")
    .select("id, full_name")
    .in("id", unique);
  if (error || !data) {
    if (error) console.error("[crm] uploader name lookup failed:", error.message);
    return new Map();
  }
  const out = new Map<string, string>();
  for (const row of data) {
    const name = row.full_name as string | null;
    if (name) out.set(String(row.id), name);
  }
  return out;
}

/** One record a document is linked to, for the "Linked to" column. */
export interface DocumentLinkTarget {
  entityType: LinkEntityType;
  entityId: string;
  /** Null when the caller cannot read the target — shown as "a record outside your access". */
  name: string | null;
  isDeleted: boolean;
}

/** How many links per document the list column considers. A handful is all it shows. */
const DOCUMENT_LINKS_CAP = 200;

/**
 * The CRM records each document on the page is linked to.
 *
 * The forward direction of loadDocumentsForEntity: read document_links for this
 * page's parent ids, then resolve each target to a name (grouped by type so
 * each target table is read once — loadLinksFor's shape, widened from one
 * parent to a page's worth). Bounded: at most MAX_PAGE_SIZE document ids in,
 * DOCUMENT_LINKS_CAP link rows considered. Returns a map keyed by document id;
 * a document with no links is simply absent from it.
 */
export async function loadDocumentLinks(
  organisationId: string,
  documentIds: readonly string[],
): Promise<ReadonlyMap<string, DocumentLinkTarget[]>> {
  const unique = [...new Set(documentIds)];
  if (unique.length === 0) return new Map();

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("document_links")
    .select("parent_id, entity_type, entity_id")
    .eq("organisation_id", organisationId)
    .in("parent_id", unique)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(DOCUMENT_LINKS_CAP);
  if (error || !data) {
    if (error) console.error("[crm] document links lookup failed:", error.message);
    return new Map();
  }

  // Group the target ids by type, so each target table is read once.
  const idsByType = new Map<LinkEntityType, Set<string>>();
  for (const row of data) {
    const type = String(row.entity_type) as LinkEntityType;
    if (!LINK_ENTITY_TYPES.includes(type)) continue;
    if (!idsByType.has(type)) idsByType.set(type, new Set());
    idsByType.get(type)!.add(String(row.entity_id));
  }

  // `${type}:${id}` -> { name, deleted }.
  const names = new Map<string, { name: string; deleted: boolean }>();
  await Promise.all(
    [...idsByType.entries()].map(async ([type, ids]) => {
      const { data: rows, error: err } = await supabase
        .from(TABLE_FOR_ENTITY[type])
        .select("id, name, deleted_at")
        .eq("organisation_id", organisationId)
        .in("id", [...ids]);
      if (err) {
        console.error(`[crm] document link target ${type} lookup failed:`, err.message);
        return;
      }
      for (const r of rows ?? []) {
        names.set(`${type}:${String(r.id)}`, {
          name: String(r.name),
          deleted: r.deleted_at !== null,
        });
      }
    }),
  );

  const byDocument = new Map<string, DocumentLinkTarget[]>();
  for (const row of data) {
    const type = String(row.entity_type) as LinkEntityType;
    if (!LINK_ENTITY_TYPES.includes(type)) continue;
    const entityId = String(row.entity_id);
    const resolved = names.get(`${type}:${entityId}`);
    const parentId = String(row.parent_id);
    const list = byDocument.get(parentId) ?? [];
    list.push({
      entityType: type,
      entityId,
      name: resolved?.name ?? null,
      isDeleted: resolved?.deleted === true,
    });
    byDocument.set(parentId, list);
  }
  return byDocument;
}

// ---------------------------------------------------------------------------
// The workspace home's "My open tasks" strip
// ---------------------------------------------------------------------------

/** How many open tasks the workspace home shows. A capped read, not a list. */
export const OPEN_TASKS_COUNT = 5;

export interface OpenTaskRow {
  id: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueAt: string | null;
}

export type OpenTasksResult =
  | { readonly outcome: "loaded"; readonly rows: OpenTaskRow[] }
  | { readonly outcome: "unavailable" };

/**
 * The current user's own not-yet-finished tasks, soonest due first.
 *
 * A CAPPED READ, NOT A LIST SURFACE -- `.limit(OPEN_TASKS_COUNT)` with an
 * explicit order and no cursor, exactly as `loadUpcomingEvents`. The "See all
 * tasks" link is the page-2; tests/unit/list/one-cursor-only.test.ts permits
 * this bounded shape.
 *
 * `owner_user_id = userId` PINS IT TO THE VIEWER even for a full-scope role:
 * "My open tasks" is the viewer's own list, not the workspace's, so it filters
 * on the user rather than leaning on RLS record scope (which an Admin does not
 * have). `deleted_at is null` is written out -- nothing writes it for this
 * query. NULLS LAST on due_at so a dated task sorts ahead of an undated one
 * rather than the reverse (Postgres orders NULLs first on `asc` by default).
 */
export async function loadOpenTasksForUser(
  organisationId: string,
  userId: string,
): Promise<OpenTasksResult> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("tasks")
    .select("id, title, status, priority, due_at")
    .eq("organisation_id", organisationId)
    .eq("owner_user_id", userId)
    .is("deleted_at", null)
    .in("status", ["open", "in_progress", "blocked"])
    .order("due_at", { ascending: true, nullsFirst: false })
    .order("id", { ascending: true })
    .limit(OPEN_TASKS_COUNT);

  if (error) {
    console.error("[crm] open tasks lookup failed:", error.message);
    return { outcome: "unavailable" };
  }
  return {
    outcome: "loaded",
    rows: (data ?? []).map((row) => ({
      id: String(row.id),
      title: String(row.title),
      status: row.status as TaskStatus,
      priority: row.priority as TaskPriority,
      dueAt: (row.due_at as string | null) ?? null,
    })),
  };
}

/**
 * The six entity-link picker groups: each CRM type's visible records, bounded.
 *
 * One `loadLinkOptions` per type, run in parallel. Each is capped at
 * LINK_PANEL_LIMIT and read through the caller's own client, so what comes back
 * is exactly what their SELECT policy allows -- a courtesy over the picker, not
 * a control (a forged post naming a record they cannot see is still refused by
 * the link's own INSERT policy). The type -> table map is the inverse of
 * TABLE_FOR_ENTITY above.
 */
export async function loadLinkOptionGroups(
  organisationId: string,
): Promise<{ entityType: LinkEntityType; records: { id: string; name: string }[] }[] | null> {
  const tableFor: Record<LinkEntityType, "companies" | "contacts" | "agencies" | "artists" | "venues" | "events"> = {
    company: "companies",
    contact: "contacts",
    agency: "agencies",
    artist: "artists",
    venue: "venues",
    event: "events",
  };
  const groups = await Promise.all(
    LINK_ENTITY_TYPES.map(async (entityType) => ({
      entityType,
      records: await loadLinkOptions(tableFor[entityType], organisationId, []),
    })),
  );
  // One type missing would read as "there are none of those": fail the whole picker.
  return groups.every((g): g is typeof g & { records: { id: string; name: string }[] } => g.records !== null) ? groups : null;
}
