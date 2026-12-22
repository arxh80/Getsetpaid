import "server-only";

// Event reads: detail, pickers, the lineup and the cross-entity event surfaces.
// Record reads and the shared rules they follow are in lib/crm/queries.ts.

import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { safeHref } from "@/lib/crm/urls";
import type { EventStatus, EventType } from "@/lib/crm/event-status";
import { assemblePicker, type PickerVenue } from "@/lib/crm/event-picker";
import { LINEUP_LIST, LINEUP_SELECT, lineupParams, mapLineupRow, type LineupFilterKey, type LineupParams, type LineupRow, type LineupSortKey } from "@/lib/crm/lineup-list";
import { ARTIST_EVENTS_LIST, artistEventsParams, EVENT_SELECT, mapEventRow, VENUE_EVENTS_LIST, venueEventsParams, type ArtistEventsFilterKey, type ArtistEventsSortKey, type EventRow, type VenueEventsFilterKey, type VenueEventsSortKey } from "@/lib/crm/events-list";
import { MAX_PAGE_SIZE, type ListParams, type RawSearchParams } from "@/lib/list/params";
import { fetchListPage, type ListPage, type ListQuery } from "@/lib/list/query";
import {
  type RecordResult,
  LINK_PANEL_LIMIT,
  loadLinkOptions,
  loadVenueNames,
} from "@/lib/crm/queries";

// ===========================================================================
// PHASE 3 TASK 4: events
// ===========================================================================
// The same three-way `RecordResult`, the same "deleted_at is selected and not
// filtered" rule, and the same `safeHref` discipline as every loader above.
// What is new is the picker, which has to offer rooms grouped by venue with no
// JavaScript to cascade with -- see `loadVenuesForPicker`.

export interface EventDetail {
  id: string;
  name: string;
  eventType: EventType;
  status: EventStatus;
  /** An INSTANT. `timestamptz`, rendered through lib/format/date.ts. */
  startsAt: string;
  endsAt: string | null;
  venueId: string | null;
  /**
   * Null when there is no venue AND when the caller cannot read the one this
   * event names -- the same collision the events list makes deliberately (see
   * `loadVenueNames`). Distinguishing them would confirm that a record exists
   * and is out of reach.
   */
  venueName: string | null;
  /** True when the venue is soft-deleted. The name is still shown; the link is not. */
  venueDeleted: boolean;
  venueRoomId: string | null;
  roomName: string | null;
  /** True when the room has been closed. A closed room stays on a past event. */
  roomClosed: boolean;
  location: string | null;
  /**
   * The raw column, rendered as TEXT when `ticketLinkHref` is null.
   *
   * `events_ticket_link_is_http` is a CHECK on the column and 20260901000000
   * calls it "DEFENCE IN DEPTH, NOT THE CONTROL" in as many words, because it
   * does not run on render: a row that predates it, an import, or a merge can
   * carry anything. `safeHref()` below is the control.
   */
  ticketLink: string | null;
  ticketLinkHref: string | null;
  notes: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * One event, live or soft-deleted.
 *
 * DOES NOT FILTER `deleted_at`, like every other detail loader in this file:
 * the route has to serve a deleted event with a notice and a Restore control
 * rather than a 404, or the soft delete is a hard delete with extra steps and
 * the restore list links into nothing.
 *
 * THE VENUE AND ROOM NAMES ARE TWO MORE ROUND TRIPS, NOT AN EMBED, for the
 * reason `loadVenueNames` gives above: an embed of a row the caller cannot
 * read comes back null anyway, so it buys one round trip and costs the same
 * branch. Both are `maybeSingle()` lookups by primary key, and both are
 * skipped when the column is null -- which it is for most events, since an
 * event is routinely created before the venue is booked.
 *
 * NEITHER LOOKUP FILTERS `deleted_at` EITHER, and that is a departure from the
 * LIST, which does. On a list a deleted venue's name would be the one place in
 * the product showing a deleted record; on the DETAIL page of the event that
 * names it, hiding the name would leave a dash where the user recorded
 * something, and they cannot fix what they cannot see. So the name renders,
 * marked, and only the link is withheld.
 */
export const loadEvent = cache(async (
  organisationId: string,
  eventId: string,
): Promise<RecordResult<EventDetail>> => {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("events")
    .select(
      "id, name, event_type, status, starts_at, ends_at, venue_id, venue_room_id, location, ticket_link, notes, deleted_at, created_at, updated_at",
    )
    .eq("organisation_id", organisationId)
    .eq("id", eventId)
    .maybeSingle();

  if (error) {
    // 22P02 is an unparseable uuid in the URL: no such record, and there never
    // could be. Anything else is a fault, and a fault is not a missing record.
    if (error.code === "22P02") return { outcome: "missing" };
    console.error(
      `[crm] event lookup failed in organisation ${organisationId}:`,
      error.message,
    );
    return { outcome: "unavailable" };
  }
  if (!data) return { outcome: "missing" };

  const venueId = (data.venue_id as string | null) ?? null;
  const venueRoomId = (data.venue_room_id as string | null) ?? null;
  const [venue, room] = await Promise.all([
    venueId === null
      ? Promise.resolve(null)
      : lookupPlace(supabase, "venues", organisationId, venueId),
    venueRoomId === null
      ? Promise.resolve(null)
      : lookupPlace(supabase, "venue_rooms", organisationId, venueRoomId),
  ]);

  return {
    outcome: "found",
    record: {
      id: String(data.id),
      name: String(data.name),
      eventType: data.event_type as EventType,
      status: data.status as EventStatus,
      startsAt: String(data.starts_at),
      endsAt: (data.ends_at as string | null) ?? null,
      venueId,
      venueName: venue?.name ?? null,
      venueDeleted: venue?.deleted === true,
      venueRoomId,
      roomName: room?.name ?? null,
      roomClosed: room?.deleted === true,
      location: (data.location as string | null) ?? null,
      ticketLink: (data.ticket_link as string | null) ?? null,
      // NOT the raw column. See the field's own comment: the CHECK constraint
      // is defence in depth and does not run on render.
      ticketLinkHref: safeHref(data.ticket_link as string | null),
      notes: (data.notes as string | null) ?? null,
      deletedAt: (data.deleted_at as string | null) ?? null,
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    },
  };
});

/**
 * The name and liveness of one venue or room, or null.
 *
 * Through the CALLER'S OWN client and pinned to the organisation, so this is
 * not a privileged existence check: a record another workspace owns, or one
 * outside a record-scoped caller's scope, returns null here and renders as
 * "not recorded" -- the same collision the events list makes on purpose.
 */
async function lookupPlace(
  supabase: Awaited<ReturnType<typeof createClient>>,
  table: "venues" | "venue_rooms",
  organisationId: string,
  id: string,
): Promise<{ name: string; deleted: boolean } | null> {
  const { data, error } = await supabase
    .from(table)
    .select("name, deleted_at")
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .maybeSingle();
  if (error || !data) {
    if (error && error.code !== "22P02") {
      console.error(`[crm] ${table} name lookup failed:`, error.message);
    }
    return null;
  }
  return { name: String(data.name), deleted: data.deleted_at !== null };
}

/**
 * Rooms are capped separately from venues, and the number is derived.
 *
 * `LINK_PANEL_LIMIT` bounds the VENUES for the reason that constant gives. The
 * rooms are a second list under them and one cap of 100 across the whole
 * workspace would mean the alphabetically-last venues silently had no rooms
 * offered -- 100 venues with eight rooms each is 800, which is a large but
 * entirely ordinary workspace. Ten rooms a venue is past any real one, and
 * deriving it from `LINK_PANEL_LIMIT` keeps one number to change.
 *
 * THE HONEST LIMIT, recorded rather than papered over, exactly as
 * `LINK_PANEL_LIMIT` records its own: past this the picker offers the
 * alphabetically first rooms and the server still accepts any room of the
 * chosen venue, so a workspace that outgrows it needs a search-backed picker
 * -- named in the task report and in FOLLOW-UPS.md, not guessed at here.
 */
const PICKER_ROOM_LIMIT = LINK_PANEL_LIMIT * 10;

/**
 * The venues and rooms the event form offers.
 *
 * THE QUERIES ARE HERE; THE ASSEMBLY IS IN lib/crm/event-picker.ts, which is
 * pure and unit-tested. That split was made in fix round 1 because the defect
 * it found (I-1) lived in the assembly and nothing in this repository could
 * reach it: `tests/unit` is pure functions only, by vitest.config.ts's own
 * rule, and this module cannot be imported into a node test.
 *
 * ===========================================================================
 * ONLY WHAT THE CALLER CAN READ, WHICH IS WHERE THE WRITE HALF IS CLOSED
 * ===========================================================================
 * The same rule as `loadLinkOptions` and for the same reason (20260828140500's
 * write-half item): a picker that offers records the caller cannot see is how
 * a record-scoped user creates a link to a record they cannot read. The query
 * runs through the CALLER'S OWN client, so what comes back is exactly what
 * their SELECT policy allows. It is a courtesy and not a control -- a forged
 * form post naming a venue they cannot see is still decided by the database.
 *
 * ===========================================================================
 * NO JAVASCRIPT CASCADE, SO EVERY ROOM IS RENDERED AT ONCE
 * ===========================================================================
 * The form works with JavaScript disabled, which means there is nothing to
 * repopulate the room `<select>` when the venue `<select>` changes. So every
 * live room in the workspace is returned, grouped by its venue, and the FORM
 * renders each group as an `<optgroup label={venue.name}>` -- a native control
 * a keyboard and a screen reader both already understand. The server refuses a
 * room that is not in the chosen venue; that check is the correctness, and
 * this is the affordance.
 *
 * ===========================================================================
 * `includeVenueId` / `includeRoomId`: THE EDIT FORM'S STALE ENDS
 * ===========================================================================
 * An event may already name a venue the picker offers nobody, and a `<select>`
 * that does not contain the stored value SILENTLY SUBMITS A DIFFERENT ONE --
 * so editing the event's NAME would clear its venue with nothing said. The
 * edit page therefore passes the stored ids, and `assemblePicker` guarantees
 * each one is an option in the result whatever else is true.
 *
 * THREE WAYS A STORED VENUE IS ABSENT FROM THE LIVE LIST, AND ALL THREE ARE
 * HANDLED (fix round 1, I-1 -- the third was not):
 *
 *   soft-deleted   found by `lookupPlace`, which deliberately does not filter
 *                  `deleted_at`; keeps its name, marked "(deleted)".
 *   past the cap   found the same way; renders as an ordinary live venue.
 *   UNREADABLE     `lookupPlace` returns null, and the option is appended
 *                  anyway with NO NAME. See lib/crm/event-picker.ts's header
 *                  for why that discloses nothing the caller's own SELECT
 *                  policy does not already hand them, and why the alternative
 *                  -- omitting it -- is a silent `venue_id = null` on the next
 *                  save.
 *
 * A CLOSED ROOM IS DIFFERENT FROM A DELETED VENUE, and the asymmetry is
 * deliberate: `venue_rooms.deleted_at` exists precisely so a past event can go
 * on naming a room that has closed (20260827232510), so the action ACCEPTS a
 * closed room of the chosen venue. It is marked in the list so the user knows
 * what they are looking at; it is not refused.
 */
export async function loadVenuesForPicker(
  organisationId: string,
  includeVenueId: string | null = null,
  includeRoomId: string | null = null,
): Promise<PickerVenue[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("venues")
    .select("id, name")
    .eq("organisation_id", organisationId)
    .is("deleted_at", null)
    // ORDER BY BEFORE LIMIT (final review I-6 / L771). Without it the hundred
    // that survive the cap are a different hundred on every render.
    .order("name", { ascending: true })
    .order("id", { ascending: true })
    .limit(LINK_PANEL_LIMIT);

  if (error) {
    console.error("[crm] venue picker lookup failed:", error.message);
    return [];
  }

  const live = (data ?? []).map((row) => ({
    id: String(row.id),
    name: String(row.name),
  }));

  // Only when the record HAS a venue and the live list does not carry it.
  const needsStoredVenue =
    includeVenueId !== null && !live.some((row) => row.id === includeVenueId);
  const storedVenue = needsStoredVenue
    ? await lookupPlace(supabase, "venues", organisationId, includeVenueId)
    : null;

  // THE ID SET FOR THE ROOM QUERY INCLUDES THE STORED VENUE even when it is
  // unreadable -- `.in()` over an id the caller cannot read simply returns no
  // rows, which is the right answer and costs nothing.
  const venueIds = [...new Set([...live.map((row) => row.id), ...(includeVenueId ? [includeVenueId] : [])])];

  let rooms: { id: string; name: string; venueId: string }[] = [];
  if (venueIds.length > 0) {
    // THE QUERY-STRING BUDGET, recorded as `loadVenueNames` records its own:
    // at most LINK_PANEL_LIMIT + 1 = 101 uuids, roughly 4KB of GET query
    // string. Within ordinary proxy and PostgREST limits (and double the 50
    // that earned a sentence there), and bounded by construction rather than
    // by hope -- the venue list above is already capped.
    const result = await supabase
      .from("venue_rooms")
      .select("id, name, venue_id")
      .eq("organisation_id", organisationId)
      .is("deleted_at", null)
      .in("venue_id", venueIds)
      // ORDER BY BEFORE LIMIT, same rule.
      .order("name", { ascending: true })
      .order("id", { ascending: true })
      .limit(PICKER_ROOM_LIMIT);
    if (result.error) {
      console.error("[crm] room picker lookup failed:", result.error.message);
    } else {
      rooms = (result.data ?? []).map((row) => ({
        id: String(row.id),
        name: String(row.name),
        venueId: String(row.venue_id),
      }));
    }
  }

  // The stored room, when the live rooms do not carry it -- a closed room the
  // event still names, or one this caller cannot read.
  const needsStoredRoom =
    includeRoomId !== null && !rooms.some((row) => row.id === includeRoomId);
  let storedRoom: { name: string; venueId: string; deleted: boolean } | null = null;
  if (needsStoredRoom) {
    const result = await supabase
      .from("venue_rooms")
      .select("name, venue_id, deleted_at")
      .eq("organisation_id", organisationId)
      .eq("id", includeRoomId)
      .maybeSingle();
    if (result.error && result.error.code !== "22P02") {
      console.error("[crm] stored room lookup failed:", result.error.message);
    }
    if (result.data) {
      storedRoom = {
        name: String(result.data.name),
        venueId: String(result.data.venue_id),
        deleted: result.data.deleted_at !== null,
      };
    }
  }

  return assemblePicker({
    live,
    rooms,
    includeVenueId,
    includeRoomId,
    storedVenue,
    storedRoom,
  });
}

// ===========================================================================
// PHASE 3 TASK 5: the lineup
// ===========================================================================
// Two readers, and one of them is deliberately a delegation rather than a
// query. What is new here is that a CHILD PANEL is a real lib/list/ surface --
// see lib/crm/lineup-list.ts's header for why a lineup pages where a room or a
// representation is capped.

/** An artist as the lineup panel needs to render them. */
export interface LineupArtist {
  name: string;
  /**
   * Soft-deleted. NAMED AND NOT LINKED, exactly as `loadEvent` treats a
   * deleted venue: the name is what the user recorded and hiding it would
   * leave a dash they cannot act on.
   */
  deleted: boolean;
}

/** One removed slot, for the disclosure that makes restore reachable. */
export interface RemovedLineupRow {
  id: string;
  artistId: string;
  position: number;
  deletedAt: string;
}

/**
 * One event's lineup: a page of it, the removed rows under it, and the names.
 *
 * ===========================================================================
 * THREE QUERIES, AND EACH ONE ANSWERS A DIFFERENT QUESTION
 * ===========================================================================
 *   1. `fetchListPage` over `event_lineup`, keyset-paginated, live rows only
 *      (`applyScope` writes `deleted_at is null`), ordered by `position` then
 *      `id` and filtered to this event. That is the BILL.
 *   2. A capped read of the REMOVED rows. Not paginated, deliberately: a
 *      second lib/list/ surface on this page would need a third query-string
 *      namespace and a third pager for a tail nobody scrolls. It is bounded by
 *      `LINK_PANEL_LIMIT` for the reason that constant gives, ordered before
 *      it caps (final review I-6), and the honest limit is that an event with
 *      more than 100 removed slots shows the 100 most recently removed.
 *   3. The artist NAMES, for the union of both sets' artist ids.
 *
 * ===========================================================================
 * NAMES ARE A SECOND QUERY, NOT A PostgREST EMBED -- `loadVenueNames`' REASONS
 * ===========================================================================
 * `select=...,artists(name)` would do it in one round trip and is rejected for
 * the two mechanical reasons that function records: `fetchListPage` runs a
 * `count=exact` head request and up to two boundary probes beside the page
 * query, and nothing about an artist should be able to move the count line;
 * and under RLS an embed of a row the caller cannot read comes back `null`
 * anyway, so the branch is owed either way.
 *
 * WHERE THIS DIVERGES FROM `loadVenueNames`: **`deleted_at` IS SELECTED, NOT
 * FILTERED.** That function filters it so the events LIST is not the one
 * surface in the product showing deleted records. This is a DETAIL page, and
 * `loadEvent`'s own place lookups already make the opposite choice there for
 * the same reason -- on the page of the event that books them, hiding a
 * deleted artist's name leaves a row the user cannot act on. So the name
 * renders, marked, and only the LINK is withheld.
 *
 * AN ARTIST THE CALLER CANNOT READ IS SIMPLY NOT IN THE MAP, and the panel
 * then renders "An artist outside your access" rather than a name. That is the
 * same accepted IDENTIFIER disclosure lib/crm/event-picker.ts records: the
 * caller already holds `artist_id` -- `event_lineup_select_via_event` returns
 * the whole slot row and PostgREST is reachable from a browser with the anon
 * key -- and no ATTRIBUTE crosses the boundary, because no name is fetched.
 *
 * BOUNDED BY CONSTRUCTION. At most `MAX_PAGE_SIZE` (50) live ids plus
 * `LINK_PANEL_LIMIT` (100) removed ones, so 150 uuids at the very worst --
 * roughly 6KB of GET query string, the same budget `loadVenuesForPicker`
 * records for its 101.
 */
export async function loadLineupForEvent(
  organisationId: string,
  eventId: string,
  raw: RawSearchParams,
): Promise<{
  params: LineupParams;
  page: ListPage<LineupRow>;
  removed: readonly RemovedLineupRow[];
  artists: ReadonlyMap<string, LineupArtist>;
}> {
  // THE RAW QUERY STRING IN, THE PARSED PARAMS BACK OUT, rather than the
  // parsed params in. Two reasons, and the first is the one that made this
  // signature change rather than a preference:
  //
  //   * tests/unit/list/one-cursor-only.test.ts requires every
  //     `fetchListPage` caller to parse its params through lib/list, so that
  //     a list cannot arrive here with a cursor somebody read off the query
  //     string by hand. Taking a pre-parsed `LineupParams` would have left
  //     that pairing to a caller nobody checks.
  //   * `lineupParams` applies LINEUP_LIST's namespace AND drops `lineup_q`
  //     (see its doc-block). A caller that built params some other way would
  //     silently lose the drop -- and the symptom is "No lineup yet" on an
  //     event with a full bill, which is exactly the lie the drop exists to
  //     prevent.
  //
  // The parsed params come back because the PAGER needs them, and they must
  // be the same object this read used or the links describe a different page
  // from the one on screen.
  const params = lineupParams(raw);
  const supabase = await createClient();

  const [page, removedResult] = await Promise.all([
    fetchListPage<LineupRow, LineupSortKey, LineupFilterKey>({
      spec: LINEUP_LIST,
      params,
      organisationId,
      table: "event_lineup",
      select: LINEUP_SELECT,
      mapRow: mapLineupRow,
      // THE SECOND EQUALITY COLUMN. `fetchListPage` pins organisation_id
      // itself; this pins the event, and 20260901021000's index is built as
      // (organisation_id, event_id, position, id) to match. The id comes from
      // the resolved route, never from the query string.
      applyFilters: (query: ListQuery) => query.eq("event_id", eventId),
    }),
    supabase
      .from("event_lineup")
      .select("id, artist_id, position, deleted_at")
      .eq("organisation_id", organisationId)
      .eq("event_id", eventId)
      // ORDER BY BEFORE LIMIT (final review I-6 / L771). Without it the
      // hundred that survive the cap are a different hundred on every render.
      // Most recently removed first, because that is the one a user is looking
      // for when they open the disclosure; `id` closes the tie.
      .filter("deleted_at", "not.is", null)
      .order("deleted_at", { ascending: false })
      .order("id", { ascending: true })
      .limit(LINK_PANEL_LIMIT),
  ]);

  if (removedResult.error) {
    console.error(
      "[crm] removed lineup lookup failed:",
      removedResult.error.message,
    );
  }
  const removed: RemovedLineupRow[] = (removedResult.data ?? []).map((row) => ({
    id: String(row.id),
    artistId: String(row.artist_id),
    position: Number(row.position),
    deletedAt: String(row.deleted_at),
  }));

  const ids = new Set<string>(removed.map((row) => row.artistId));
  if (page.outcome === "loaded") {
    for (const row of page.rows) ids.add(row.artistId);
  }

  const artists = new Map<string, LineupArtist>();
  if (ids.size > 0) {
    const { data, error } = await supabase
      .from("artists")
      .select("id, name, deleted_at")
      .eq("organisation_id", organisationId)
      .in("id", [...ids]);
    if (error) {
      // An empty map, not a throw. The panel degrades to "An artist outside
      // your access" and the rest of the page renders -- the failure of a name
      // lookup must not take down the bill it decorates. Same disposition as
      // `loadVenueNames`.
      console.error("[crm] artist name lookup failed:", error.message);
    } else {
      for (const row of data ?? []) {
        artists.set(String(row.id), {
          name: String(row.name),
          deleted: row.deleted_at !== null,
        });
      }
    }
  }

  return { params, page, removed, artists };
}

/**
 * Candidates for the lineup panel's artist picker.
 *
 * ===========================================================================
 * A DELEGATION, NOT A SECOND COPY OF THE SAME QUERY
 * ===========================================================================
 * The brief names this function, and what it asks for -- live artists of this
 * workspace, ordered by name, bounded at `LINK_PANEL_LIMIT` -- is EXACTLY what
 * `loadLinkOptions("artists", ...)` already is. Writing the four clauses out
 * again would put `.is("deleted_at", null)` in two places with only one of
 * them guarded: `tests/unit/crm/source-shape.test.ts` asserts that filter
 * against `loadLinkOptions` by name (review mutation 8 -- dropping it is
 * invisible to the whole suite and starts offering records the product says
 * are deleted), and the copy would sit outside that assertion.
 *
 * `exclude` IS EMPTY, and that is a decision rather than a default. The
 * obvious move is to leave out the artists already on this bill, and it cannot
 * be done honestly here, because the panel is PAGINATED: the caller holds one
 * page of the lineup, not all of it, so an exclusion list built from it would
 * hide artists that are on the bill and offer others that are, arbitrarily by
 * page. The duplicate is refused instead -- by
 * `event_lineup_event_artist_live_unique`, and by a sentence
 * (`LINEUP_DUPLICATE_ARTIST` in lib/crm/events.ts) rather than by a silently
 * shorter list.
 *
 * THE CAP IS THE SAME NAMED STOPGAP `LINK_PANEL_LIMIT` records: past 100
 * artists the picker offers the alphabetically first 100, and the real answer
 * is a search-backed picker with its own keyset page, which needs a measured
 * design and is in FOLLOW-UPS.md rather than guessed at here.
 */
export const loadArtistsForPicker = cache(async (
  organisationId: string,
): Promise<{ id: string; name: string }[] | null> => {
  return loadLinkOptions("artists", organisationId, []);
});

// ===========================================================================
// PHASE 3 TASK 7: THE THREE CROSS-ENTITY EVENT SURFACES
// ===========================================================================
// PRD § 6.4 wants a venue's event history on the venue's page, § 6.3 wants an
// artist's on the artist's page, and the workspace home wants the next five
// nights. All three read `public.events`; none of them is the events LIST.
//
// The first two are `fetchListPage` over derived specs (VENUE_EVENTS_LIST and
// ARTIST_EVENTS_LIST, lib/crm/events-list.ts) and are paginated like every
// other list in the product. The third is a fixed five with `.limit(5)` and no
// cursor at all -- see `loadUpcomingEvents` for why that is a capped read
// rather than a fourth pager.
//
// THE ROW SHAPE IS `EventRow` AND THE SELECT IS `EVENT_SELECT`, unchanged and
// deliberately: a second projection of the same table would be a second thing
// to keep in step with the column list. `mapEventRow` (lib/crm/events-list.ts)
// is the one mapper all of them share, extracted from the events list page by
// this task for exactly that reason.

/**
 * The events at one venue -- PRD § 6.4's "event history".
 *
 * AN ORDINARY SECOND EQUALITY COLUMN, exactly like `ARTIST_FEE_LIST`'s
 * `artist_id` on the artist page: `fetchListPage` pins `organisation_id` and
 * writes `deleted_at is null` itself, and `applyFilters` pins the venue. The
 * id comes from the resolved route, never from the query string.
 *
 * THE RAW QUERY STRING IN, THE PARSED PARAMS BACK OUT, for
 * `loadLineupForEvent`'s two reasons: `tests/unit/list/one-cursor-only.test.ts`
 * requires every `fetchListPage` caller to parse through lib/list, and
 * `venueEventsParams` owns both this spec's namespace AND the `venueevents_q`
 * drop -- a caller that parsed its own params would silently lose the drop.
 *
 * IT DOES NOT LOAD VENUE NAMES. Every row is at THIS venue, whose name is the
 * page's own heading; a Venue column would be the same string on every line.
 * That is the one column this surface drops relative to the events list.
 */
export async function loadEventsForVenue(
  organisationId: string,
  venueId: string,
  raw: RawSearchParams,
): Promise<{
  params: ListParams<VenueEventsSortKey, VenueEventsFilterKey>;
  page: ListPage<EventRow>;
}> {
  const params = venueEventsParams(raw);
  const page = await fetchListPage<
    EventRow,
    VenueEventsSortKey,
    VenueEventsFilterKey
  >({
    spec: VENUE_EVENTS_LIST,
    params,
    organisationId,
    table: "events",
    select: EVENT_SELECT,
    mapRow: mapEventRow,
    applyFilters: (query: ListQuery) => query.eq("venue_id", venueId),
  });
  return { params, page };
}

/**
 * How many of an artist's slots the two-step read below will consider.
 *
 * `MAX_PAGE_SIZE` (50), and it is that number rather than a new one because it
 * is the ceiling on a page: taking more ids than a page can hold would buy rows
 * the pager could never reach through THIS candidate set anyway, since step two
 * rebuilds the set on every request.
 */
const ARTIST_EVENTS_ID_CAP = MAX_PAGE_SIZE;

/**
 * The events an artist is on -- PRD § 6.3's "booking/event history".
 *
 * ===========================================================================
 * TWO STEPS, BECAUSE `fetchListPage` READS ONE RELATION
 * ===========================================================================
 * The relation that knows which events an artist is on is `event_lineup`, and
 * the rows this surface must RENDER are `events`. Three shapes were available:
 *
 *   1. A PostgREST embed filter -- `events?event_lineup.artist_id=eq....`.
 *      Not reachable: `fetchListPage` takes one `table` and one `select`
 *      literal and runs a `count=exact` head request and up to two boundary
 *      probes beside the page query, and an embed changes the shape of all
 *      four. `loadVenueNames` records the same refusal for the same reason.
 *   2. Page `event_lineup` and read the events for each slot. That is a SECOND
 *      CURSOR over a second relation, ordered by something that is not the date
 *      the panel sorts by -- and lib/crm/activity.ts's header states the rule
 *      outright: "a second cursor in one codebase is a defect".
 *   3. THIS. Read the artist's slots, bounded and ordered, collect at most
 *      `ARTIST_EVENTS_ID_CAP` event ids, and page `events` with
 *      `.in("id", ids)`. One cursor, one relation, a bounded query string.
 *
 * ===========================================================================
 * THE CAP IS REAL, AND THIS IS WHAT IT COSTS
 * ===========================================================================
 * AN ARTIST ON MORE THAN 50 EVENTS DOES NOT SHOW THEM ALL. Step one takes the
 * 50 most recently ADDED slots (`created_at desc, id asc` -- ordered before it
 * caps, which is the defect `loadLineupForEvent` was corrected for at review
 * I-6), and step two then pages those 50 by DATE, 25 at a time. So the panel is
 * honest about what it shows -- a window over the artist's slots, stable
 * between reloads -- and it is NOT "the 50 most recent events", because the
 * date lives on `events` and step one cannot order by it.
 *
 * THE SAME CLASS OF NAMED STOPGAP AS `LINK_PANEL_LIMIT`, and it is in
 * FOLLOW-UPS.md § "Opened by Task 7" with the shape of the real fix: either a
 * `security definer` list function that joins the two tables and exposes one
 * keyset-pageable relation, or a denormalised artist-id array on `events` with
 * a GIN index. Both are migrations, both want measuring against a real booking
 * history, and the choice belongs with the feature that needs it.
 *
 * FEWER THAN 50 ROWS IS ORDINARY AND NOT A BUG: a slot on a SOFT-DELETED event
 * is still live (the event's deletion does not cascade to its bill -- that is
 * what makes restore restore the whole night), so its id reaches step two and
 * `fetchListPage`'s own `deleted_at is null` drops it.
 */
export async function loadEventsForArtist(
  organisationId: string,
  artistId: string,
  raw: RawSearchParams,
): Promise<{
  params: ListParams<ArtistEventsSortKey, ArtistEventsFilterKey>;
  page: ListPage<EventRow>;
  venueNames: ReadonlyMap<string, string>;
}> {
  const params = artistEventsParams(raw);
  const supabase = await createClient();

  // STEP ONE. The caller's own client, so RLS decides which slots come back;
  // `organisation_id` is pinned anyway, because multi-org membership means RLS
  // alone would allow the other workspace's rows (lib/list/query.ts clause 1).
  const { data, error } = await supabase
    .from("event_lineup")
    .select("event_id")
    .eq("organisation_id", organisationId)
    .eq("artist_id", artistId)
    // A REMOVED SLOT IS NOT A BOOKING. `fetchListPage` writes this clause for
    // the lists it runs; this query is not one of those, so it is written out.
    .is("deleted_at", null)
    // ORDER BEFORE THE CAP, or the 50 that survive it are a different 50 on
    // every render. `id` closes the tie, so the window is total and stable.
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(ARTIST_EVENTS_ID_CAP);

  if (error) {
    console.error("[crm] artist event history lookup failed:", error.message);
    // A FAILED QUERY IS NOT AN EMPTY HISTORY. `EntityList` renders "we couldn't
    // load events" for this outcome, which is the true statement.
    return { params, page: { outcome: "unavailable" }, venueNames: new Map() };
  }

  const ids = [...new Set((data ?? []).map((row) => String(row.event_id)))];
  if (ids.length === 0) {
    // NO IDS MEANS NO QUERY, for `loadVenueNames`' reason and one more:
    // `.in("id", [])` is `id=in.()` on the wire, which is a request whose
    // acceptance is PostgREST's business rather than this module's. An artist
    // with no bookings is the ordinary state of a new record, so this is the
    // common path, not the edge.
    return {
      params,
      page: {
        outcome: "loaded",
        rows: [],
        hasNext: false,
        hasPrevious: false,
        total: 0,
        firstCursor: null,
        lastCursor: null,
        recovered: null,
      },
      venueNames: new Map(),
    };
  }

  // STEP TWO. One relation, one cursor, the shared implementation.
  const page = await fetchListPage<
    EventRow,
    ArtistEventsSortKey,
    ArtistEventsFilterKey
  >({
    spec: ARTIST_EVENTS_LIST,
    params,
    organisationId,
    table: "events",
    select: EVENT_SELECT,
    mapRow: mapEventRow,
    applyFilters: (query: ListQuery) => query.in("id", ids),
  });

  // The venue names for THIS page's rows only -- at most one page's worth of
  // ids, and usually far fewer. See `loadVenueNames` for why this is a second
  // query and for what a missing entry means.
  const venueNames =
    page.outcome === "loaded"
      ? await loadVenueNames(
          organisationId,
          page.rows.flatMap((row) => (row.venueId ? [row.venueId] : [])),
        )
      : new Map<string, string>();

  return { params, page, venueNames };
}

/** How many events the workspace home's "Upcoming events" block shows. */
export const UPCOMING_EVENT_COUNT = 5;

/** One row of the workspace home's upcoming-events block. */
export interface UpcomingEventRow {
  id: string;
  name: string;
  startsAt: string;
  venueId: string | null;
}

/**
 * The next few events in this workspace, soonest first.
 *
 * ===========================================================================
 * A CAPPED READ, NOT A LIST SURFACE, AND THAT IS THE DECISION
 * ===========================================================================
 * `.limit(UPCOMING_EVENT_COUNT)` with an explicit `order` and no cursor. It is
 * NOT a `fetchListPage` call and must not become one: a pager on the workspace
 * home would be a fourth query-string namespace on a page that has no list
 * vocabulary at all, for a block whose whole job is to be five lines and a link
 * to the real list. `tests/unit/list/one-cursor-only.test.ts` allows exactly
 * this shape -- "a bounded `.limit()` with no cursor, which is a capped read
 * rather than a paginated one ... What it is not is a page-2, which is why
 * nothing offers one." The "See all events" link is the page-2.
 *
 * ORDER BEFORE THE CAP, and `id` closes the tie so two events starting at the
 * same instant do not swap places between reloads.
 *
 * THE BOUND IS THE SERVER'S CLOCK, taken once, here -- never off the query
 * string. The events list makes the same choice for its `when` filter and
 * states the same honest limit: the next request recomputes it, so an event
 * crossing the wall clock between two loads legitimately leaves the block.
 *
 * `deleted_at is null` IS WRITTEN OUT. Nothing writes it for this query --
 * `applyScope` is `fetchListPage`'s and this is not one of its calls -- and a
 * missing soft-delete predicate here would make the workspace home the one
 * surface in the product showing deleted records, on the FIRST screen a user
 * sees.
 *
 * RECORD SCOPE IS THE POLICY'S, NOT THIS QUERY'S: a Standard User's block is
 * short because `events_select_*` returns their own rows, which is why the
 * caller renders a scope note beside it rather than letting the shortness speak
 * for itself.
 */
export async function loadUpcomingEvents(organisationId: string): Promise<
  | {
      readonly outcome: "loaded";
      readonly rows: readonly UpcomingEventRow[];
      readonly venueNames: ReadonlyMap<string, string>;
    }
  | { readonly outcome: "unavailable" }
> {
  const supabase = await createClient();
  const now = new Date().toISOString();

  const { data, error } = await supabase
    .from("events")
    .select("id, name, starts_at, venue_id")
    .eq("organisation_id", organisationId)
    .is("deleted_at", null)
    .filter("starts_at", "gte", now)
    .order("starts_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(UPCOMING_EVENT_COUNT);

  if (error || !data) {
    if (error) {
      console.error("[crm] upcoming events lookup failed:", error.message);
    }
    // A FAILED QUERY IS NOT AN EMPTY DIARY. "Nothing coming up" is a claim
    // about the customer's data, and making it because the database was
    // unreachable reads as deletion -- the rule this whole file opens with.
    return { outcome: "unavailable" };
  }

  const rows: UpcomingEventRow[] = data.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    startsAt: String(row.starts_at),
    venueId: (row.venue_id as string | null) ?? null,
  }));

  return {
    outcome: "loaded",
    rows,
    venueNames: await loadVenueNames(
      organisationId,
      rows.flatMap((row) => (row.venueId ? [row.venueId] : [])),
    ),
  };
}
