import { ActivityTimeline } from "@/components/crm/activity-timeline";
import { CappedNotice, PanelUnavailable } from "@/components/ui/panel-notices";
import { RelatedPanel } from "@/components/crm/related-panel";
import type { RawSearchParams } from "@/lib/list/params";
import {
  activityIsScoped,
  activityParams,
  fetchActivityPage,
} from "@/lib/crm/activity";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getCurrentOrg } from "@/lib/auth";
import { isRecordScopedRole } from "@/lib/crm/record-scope";
import {
  DELETED_RECORD_EXPLANATION,
  getCrmWriteAccess,
} from "@/lib/crm/write-access";
import {
  loadAgency,
  loadLinkOptions,
  loadRepresentationsForAgency,
  LINK_PANEL_LIMIT,
} from "@/lib/crm/queries";
import { deleteAgencyAction, restoreAgencyAction } from "@/lib/crm/agencies";
import {
  loadCustomFieldPanel,
  TOO_MANY_CUSTOM_FIELDS_MESSAGE,
} from "@/lib/crm/custom-field-queries";
import { CustomFieldsPanel } from "@/components/crm/custom-fields-panel";
import { Alert } from "@/components/ui/alert";
import { MergedIntoNotice } from "@/components/crm/merged-notice";
import {
  DeleteRecordForm,
  RestoreRecordForm,
} from "@/components/crm/delete-restore";
import { RepresentationPanel } from "@/components/crm/representation-panel";
import {
  SecondaryRecordAction,
  WriteBlockedNote,
} from "@/components/crm/write-gate";
import { formatDateTime } from "@/lib/format/date";
import { NetworkIdentityRow } from "@/components/network/network-identity-row";
import { LinkedIdentitySection } from "@/components/network/linked-identity-section";
import { getNetworkConnectionAccess, getNetworkReadAccess } from "@/lib/network/access";
import { loadNetworkProfileForEntity } from "@/lib/network/entities";
import { loadNetworkLinkForEntity } from "@/lib/network/links-list";
import { loadNetworkProfileForViewer } from "@/lib/network/discovery";
import { profileHasDrifted } from "@/lib/network/drift";

// One agency. The other side of artist_representations.
//
// ===========================================================================
// TWO PERMISSION KEYS ON ONE PAGE, AND THAT IS NOT A MISTAKE
// ===========================================================================
// The agency RECORD is `manage_contacts` (20260828121000 groups agencies with
// contacts and companies as "the relationship layer"). The REPRESENTATIONS
// listed on it are `manage_artists`, because
// `artist_representations_*_via_artist` reach EXISTS against `artists` and are
// gated on that key.
//
// WHICH ROLES DIVERGE, READ OUT OF role_permissions RATHER THAN GUESSED. An
// earlier version of this comment said a Booker was the divergent case, on the
// reasoning that a Booker is an artist role. That is wrong, and the RLS suite
// (T22c) is where it was caught:
//
//   owner, admin, manager, standard_user   both keys      no difference
//   booker         manage_artists, manage_contacts        no difference
//   venue_manager  manage_contacts, manage_venues         agency YES, panel NO
//   marketing      manage_contacts                        agency YES, panel NO
//   finance, read_only                     view_crm only  neither
//
// `manage_contacts` is the WIDEST key in the matrix -- every role but finance
// and read_only holds it -- because it covers contacts, companies and agencies
// together, the relationship layer everybody in a booking business works in.
// So the case this page has to get right is a VENUE MANAGER or a MARKETING
// user: they can rename and delete the agency and must not be offered controls
// on the representations listed under it. Asking for one key and using it for
// both panels would offer them a panel that refuses. T22h-T22k measure both
// halves on the same session.
//
// The Task 7 activity timeline sits below the representation panel -- the same
// shared component the other four detail pages mount, over
// public.activity_events. See lib/crm/activity.ts for the contract.

export async function generateMetadata({
  params,
}: PageProps<"/[orgSlug]/agencies/[agencyId]">): Promise<Metadata> {
  const { orgSlug, agencyId } = await params;
  const org = await getCurrentOrg(orgSlug);
  if (!org) return { title: "Not found · GetSetPaid" };
  const result = await loadAgency(org.id, agencyId);
  return {
    title:
      result.outcome === "found"
        ? `${result.record.name} · Agencies · ${org.name} · GetSetPaid`
        : "Not found · GetSetPaid",
  };
}

/** The id of the single explanation the Manage section's controls point at. */
const MANAGE_NOTE = "agency-manage-blocked";

export default async function AgencyDetailPage({
  params,
  searchParams,
}: PageProps<"/[orgSlug]/agencies/[agencyId]">) {
  const { orgSlug, agencyId } = await params;
  // `?merged=1` -- see components/crm/merged-notice.tsx. A FLAG, never the
  // merged-away record's name: that name is personal data and a query string is
  // logged, bookmarked and pasted into support tickets.
  const raw = (await searchParams) as RawSearchParams;
  const justMerged = raw.merged === "1";
  const org = await getCurrentOrg(orgSlug);
  if (!org) notFound();

  const [result, access, artistAccess, canReadNetwork] = await Promise.all([
    loadAgency(org.id, agencyId),
    getCrmWriteAccess(org, "manage_contacts"),
    getCrmWriteAccess(org, "manage_artists"),
    // FIX ROUND 1, I2 -- see the companies page's identical comment.
    getNetworkReadAccess(org),
  ]);

  // A FAILED QUERY IS NOT A MISSING RECORD -- same rule as the list surface.
  if (result.outcome === "unavailable") {
    return (
      <Alert tone="error">
        We couldn’t load this agency just now. Refresh the page to try again —
        nothing has been deleted.
      </Alert>
    );
  }
  if (result.outcome === "missing") notFound();

  const agency = result.record;

  // WHY THE PANEL NEEDS THE ROLE AND NOT ONLY THE ACCESS. An empty picker
  // means "this workspace has none" for a full-scope viewer and "none are
  // assigned to you" for a record-scoped one. Task 4b's browser pass rendered
  // the first sentence to `pstd1` on a page listing six representations; see
  // RepresentationPanel's `recordScoped` prop.
  const recordScoped = isRecordScopedRole(org.role);
  // THE PANEL HAS A SECOND REASON TO BE READ-ONLY, and this route is where it
  // applies. The detail route deliberately serves DELETED records -- that is
  // how restore is reached -- so without this the whole panel would render
  // next to the record's own "Deleted" notice. lib/crm/artists.ts enforces the
  // same rule, so this is the explanation and not the control.
  const panelBlocked =
    agency.deletedAt !== null
      ? DELETED_RECORD_EXPLANATION
      : artistAccess.canWrite
        ? null
        : artistAccess.explanation;
  // A CUSTOM FIELD VALUE IS AN ORDINARY CRM WRITE ON THIS RECORD, so the
  // key that gates it is manage_contacts, NOT the manage_artists this page also holds for its representation panel --
  // private.entity_is_manageable() maps this entity type to it in the
  // database, and lib/crm/custom-fields.ts's PERMISSION_FOR_ENTITY mirrors
  // that mapping for the sentence. `manage_custom_fields` governs the
  // DEFINITION and nothing here.
  //
  // A DELETED RECORD'S VALUES ARE READ-ONLY, and as of 20260829011000 that
  // is a policy term (private.entity_is_live() in the three
  // custom_field_values write policies), not only an application check --
  // so this is the explanation rather than the control.
  const customFieldsBlocked =
    agency.deletedAt !== null
      ? DELETED_RECORD_EXPLANATION
      : access.canWrite
        ? null
        : access.explanation;
  const basePath = `/${org.slug}/agencies`;

  // THE TIMELINE'S OWN PAGE OF ITS OWN LIST. `activityParams` reads only keys
  // beginning `activity_`, and not even `activity_q` -- there is no search
  // control on this surface (lib/crm/activity.ts). So it cannot be confused by
  // `?merged=1`, or narrowed by a hand-edited URL, or disturbed by anything a
  // later phase adds to this route.
  const activityListParams = activityParams(raw);

  // ONE WAVE, NOT A WATERFALL -- the same argument the network trio below
  // already made, applied to everything that shares its precondition.
  //
  // All five of these need `org.id` and `agency.id`, plus `artistAccess` and
  // `canReadNetwork` from the opening Promise.all, and NOTHING produced by
  // each other. Awaited one at a time they were five sequential round trips
  // on the critical render path, for no ordering anyone had asked for. The
  // events detail page has fetched its eight loaders in a single wave since
  // Phase 3; this route simply drifted from it.
  //
  // The one fetch that is genuinely serial stays serial: `linkedProfile`
  // below needs `networkLink.networkProfileId`, which does not exist until
  // this wave resolves.
  const [
    rows,
    [artistOptions, contactOptions],
    customFields,
    activity,
    [networkProfile, networkLink, connectAccess],
  ] = await Promise.all([
    loadRepresentationsForAgency(org.id, agency.id),
    // NO EXCLUSION LIST, unlike the contact/company picker. The schema is
    // explicit that the same agency representing the same artist twice is
    // legitimate -- 20260827232510: "the same agency representing the same
    // artist in two territories, or over two separate periods, is exactly the
    // case the PRD asks for" -- so there is no uniqueness to protect and
    // filtering the artist out would refuse a real relationship.
    artistAccess.canWrite
      ? Promise.all([
          loadLinkOptions("artists", org.id, []),
          loadLinkOptions("contacts", org.id, []),
        ])
      : Promise.resolve([[], []] as [
          { id: string; name: string }[],
          { id: string; name: string }[],
        ]),
    // CUSTOM FIELD VALUES. Loaded here rather than inside the panel because
    // the panel is a Client Component and this is the only place with an
    // RLS-scoped server client. `includeRemoved` is implied: the loader
    // returns the values of REMOVED fields too, which is what makes
    // "removing a field keeps what was filled in" visible rather than merely
    // true (20260829010000, decision 1).
    loadCustomFieldPanel(org.id, "agency", agency.id),
    fetchActivityPage(org.id, "agency", agency.id, activityListParams),
    // THE NETWORK IDENTITY ROW (Phase 6 Task 2, Q75). Agencies are name-only
    // (20260827232510: "Name-only at MVP"), so `name` is the only comparable
    // field.
    // GATED ON `canReadNetwork` (FIX ROUND 1, I2) -- see the companies page's
    // identical comment.
    // TASK 4 / GAP B (Q73/Q82). See the companies page's identical comment.
    canReadNetwork
      ? Promise.all([
          loadNetworkProfileForEntity(org.id, "agency", agency.id),
          loadNetworkLinkForEntity(org.id, "agency", agency.id),
          getNetworkConnectionAccess(org),
        ])
      : Promise.resolve([null, null, null] as const),
  ]);
  const networkDrifted =
    networkProfile !== null &&
    profileHasDrifted(
      { name: agency.name },
      {
        displayName: networkProfile.displayName,
        country: networkProfile.country,
        city: networkProfile.city,
        websiteUrl: networkProfile.websiteUrl,
      },
    );
  const linkedProfile =
    networkLink !== null
      ? await loadNetworkProfileForViewer(networkLink.networkProfileId)
      : null;

  return (
    <div className="flex flex-col gap-8">
      {justMerged ? (
        <MergedIntoNotice noun="agency" historyHref={`/${org.slug}/merges`} />
      ) : null}
      <div className="flex flex-col gap-3">
        <p className="text-sm text-ink-muted">
          <Link
            href={basePath}
            className="text-primary underline underline-offset-4 hover:text-ink"
          >
            Agencies
          </Link>
        </p>
        <h1 className="tracking-display text-3xl font-extrabold break-words text-ink">
          {agency.name}
        </h1>
      </div>

      {agency.deletedAt !== null ? (
        <div role="status" className="border border-rule-strong bg-surface px-3 py-3">
          <p className="text-base text-ink">
            <span className="font-semibold text-warning">Deleted.</span> This
            agency was deleted on{" "}
            <time dateTime={agency.deletedAt} className="tabular-nums">
              {formatDateTime(agency.deletedAt)}
            </time>
            . The representations it holds are still recorded and come back with
            it.
          </p>
        </div>
      ) : null}

      <dl className="grid grid-cols-1 gap-x-8 gap-y-4 border-t border-rule pt-6 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <dt className="text-xs font-semibold tracking-[0.04em] text-ink-muted uppercase">
            Added
          </dt>
          <dd className="text-base text-ink">
            <time dateTime={agency.createdAt} className="tabular-nums">
              {formatDateTime(agency.createdAt)}
            </time>
          </dd>
        </div>
        <div className="flex flex-col gap-1">
          <dt className="text-xs font-semibold tracking-[0.04em] text-ink-muted uppercase">
            Last updated
          </dt>
          <dd className="text-base text-ink">
            <time dateTime={agency.updatedAt} className="tabular-nums">
              {formatDateTime(agency.updatedAt)}
            </time>
          </dd>
        </div>
      </dl>

      {rows === null || artistOptions === null || contactOptions === null ? (
        <PanelUnavailable title="Representation" what="this agency’s representations" />
      ) : (
        <>
          {rows.length > LINK_PANEL_LIMIT ? <CappedNotice>{`Showing the first ${LINK_PANEL_LIMIT} representations.`}</CappedNotice> : null}
        <RepresentationPanel
          orgSlug={org.slug}
          side="agency"
          anchorId={agency.id}
          rows={rows.slice(0, LINK_PANEL_LIMIT).map((row) => ({
            id: row.id,
            artistId: row.artist.id,
            agencyId: row.agency.id,
            otherId: row.artist.id,
            otherName: row.artist.name,
            otherHref: `/${org.slug}/artists/${row.artist.id}`,
            otherDeleted: row.artist.deleted,
            contactId: row.contact?.id ?? null,
            contactName: row.contact?.name ?? null,
            contactHref: row.contact ? `/${org.slug}/contacts/${row.contact.id}` : null,
            contactDeleted: row.contact?.deleted ?? false,
            role: row.role,
            territory: row.territory,
            isExclusive: row.isExclusive,
            primaryState: row.primaryState,
            startedAt: row.startedAt,
            endedAt: row.endedAt,
            isRemoved: row.deletedAt !== null,
          }))}
          otherOptions={artistOptions ?? []}
          contactOptions={contactOptions ?? []}
          recordScoped={recordScoped}
          disabledReason={panelBlocked}
        />
        </>
      )}

      {/* A FAILED QUERY IS NOT AN EMPTY PANEL. Rendering nothing here
          would tell a user with forty custom fields that they have none,
          which is the one thing the empty state must never do. */}
      {customFields.outcome === "unavailable" ? (
        <Alert tone="error">
          {customFields.reason === "too_many"
            ? TOO_MANY_CUSTOM_FIELDS_MESSAGE
            : "We couldn’t load this record’s custom fields just now. Refresh the page to try again — nothing has been changed."}
        </Alert>
      ) : (
        <CustomFieldsPanel
          orgSlug={org.slug}
          entityType="agency"
          entityId={agency.id}
          live={customFields.panel.live}
          removed={customFields.panel.removed}
          disabledReason={customFieldsBlocked}
        />
      )}

      {/* THE RELATED PANEL (Phase 4 Task 3). Four lib/list/ surfaces on this
          route now (three related + the timeline), each passed preserve (rule 10). */}
      <RelatedPanel
        orgSlug={org.slug}
        organisationId={org.id}
        entityType="agency"
        entityId={agency.id}
        basePath={`${basePath}/${agency.id}`}
        raw={raw}
      />

      {/* THE SHARED ACTIVITY TIMELINE (Task 7). One component, five pages,
          and every later phase's sources arrive as branches of
          public.activity_events rather than as a second component --
          lib/crm/activity.ts's header is the contract. */}
      <ActivityTimeline
        orgSlug={org.slug}
        subjectType="agency"
        page={activity}
        params={activityListParams}
        basePath={`${basePath}/${agency.id}`}
        recordScoped={activityIsScoped(org.role)}
        preserve={raw}
      />

      <NetworkIdentityRow
        orgSlug={org.slug}
        canRead={canReadNetwork}
        profile={networkProfile}
        drifted={networkDrifted}
      />

      <LinkedIdentitySection
        orgSlug={org.slug}
        canRead={canReadNetwork}
        entityType="agency"
        entityId={agency.id}
        link={networkLink}
        linkedProfile={linkedProfile}
        pickerDisabledReason={
          connectAccess === null ? null : connectAccess.canWrite ? null : connectAccess.explanation
        }
      />

      <section className="flex flex-col gap-4 border-t border-rule pt-6">
        <h2 className="text-xl font-bold text-ink">Manage</h2>
        {/* ONE EXPLANATION FOR THE WHOLE GROUP, above the controls it explains
            and referenced by each of them through aria-describedby. Repeating
            it per control puts the same sentence between a screen-reader user
            and every button. */}
        <WriteBlockedNote access={access} id={MANAGE_NOTE} />
        {agency.deletedAt === null ? (
          <>
            <div className="flex flex-wrap items-start gap-4">
              <SecondaryRecordAction
                access={access}
                href={`${basePath}/${agency.id}/edit`}
                label="Edit agency"
                describedBy={MANAGE_NOTE}
              />
            </div>
            <DeleteRecordForm
              action={deleteAgencyAction}
              hiddenFields={{ orgSlug: org.slug, agencyId: agency.id }}
              label="Delete agency"
              question={`Delete ${agency.name}? It comes out of the agencies list. Every representation it holds stays recorded, and you can restore it from Agencies › Deleted.`}
              blocked={!access.canWrite}
              describedBy={MANAGE_NOTE}
            />
          </>
        ) : (
          <RestoreRecordForm
            action={restoreAgencyAction}
            hiddenFields={{ orgSlug: org.slug, agencyId: agency.id }}
            label="Restore agency"
            blocked={!access.canWrite}
            describedBy={MANAGE_NOTE}
          />
        )}
      </section>
    </div>
  );
}
