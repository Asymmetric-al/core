# Field-policy classification manifest

`manifest.json` is the classification of record for field policies (AL-2674,
plan section 7.1). It lists every column of each classified record type, with
the column's type, nullability and, where it has one, its generation expression
or pinned default; its category (and its independent semantic category where
that differs); whether it is a payment-processor identifier; and its flags on the
five surfaces. The baseline rows of `public.field_policies` are the manifest's
flags, one row per column and surface.

It replaces the AL-491 census, which asserted a dated capture of the hosted
schema by checksum and so let no classified column be added or dropped (audit
NR-19). The census and its supplements stay in this folder as historical
evidence (see "History: the AL-491 census" below); no gate reads them.

## Format

```json
"donors": {
  "email": {
    "type": "text",
    "nullable": true,
    "category": "contact",
    "mission_control": "ve-",
    "donor": "ve-",
    "missionary": "ve-",
    "public": "---",
    "export": "---"
  }
}
```

- Each surface value is three characters, in the order visible, editable,
  exportable: `v`, `e` or `x` where the surface admits the operation, `-` where
  it does not. `"ve-"` is visible and editable, not exportable.
- `type` is `format_type()` of the column; `nullable` is the opposite of
  `attnotnull`.
- `generated` is the column's generation expression; a column without it must
  not be generated. `default` is checked only where it is present.
- `semantic_category` appears only where it differs from `category`.
- `processor_identifier: true` appears on exactly the six Stripe fields listed in
  `processor_identifiers`.
- `reserved_record_types` lists the receipt record types that receive no rows;
  `receipts` must not exist as a relation at all.
- `internal_unprojected_tables` maps every other base table in `public` to the
  reason it is not classified: no donor, missionary, public or export read
  returns its fields. See "Every public table is accounted for".
- `pinned_sources` binds, by SHA-256, the migrations that define the census
  supplements' columns, as the census did.

## What the gate checks

`scripts/verify/field-policy-census.mjs` runs inside
`scripts/verify/supabase-migrations.mjs`, after the whole migration chain, in CI
and locally. It fails, naming every problem, when:

- the manifest itself is malformed: the five surfaces or six categories differ, a
  flag is not `[v-][e-][x-]`, a key is unknown, one column name carries two
  categories across record types (same-name floor), a processor identifier is
  unflagged, exportable anywhere or admitted off Mission Control, a reserved
  receipt type is classified, or a pinned migration changed;
- `INTERNAL_TABLE`: a table under `internal_unprojected_tables` has no reason
  (an empty or blank one counts as none), or is also a record type or reserved;
- `UNLISTED_TABLE`: a base table in `public` is neither a record type, nor
  reserved, nor listed as internal;
- `STALE_TABLE`: `internal_unprojected_tables` names something that is not a base
  table in `public`: it was dropped, renamed, moved or became a view;
- `UNCLASSIFIED`: a column of a classified table has no manifest entry;
- `STALE`: a manifest entry names a column that no longer exists;
- `SHAPE`: a column's type, nullability, generation or pinned default differs
  from its entry, so it has to be reclassified;
- `MISSING_TABLE`: a classified record type has no relation;
- `RESERVED`: `public.receipts` exists;
- `ROW_MISSING`, `ROW_UNEXPECTED`, `ROW_DRIFT`: `public.field_policies` does not
  equal the manifest's rows exactly. A tenant override row, or a row for a record
  type the manifest does not classify, is unexpected;
- `ANON_READ`: the catalog read gives no list of the columns `anon` may select,
  or `anon` may select a column in `public` that the manifest does not classify,
  or classifies as anything but `v--` on the public surface: visible, not
  editable, not exportable (AL-2680, WP7 part 4b: after it `anon` selects
  `currency_metadata`'s six columns only, each `v--`).

Run it on a disposable local database after applying the chain:
`DATABASE_URL=<local URL> node scripts/verify/supabase-migrations.mjs`. It
refuses any database that is not on `localhost`, `127.0.0.1` or `[::1]`.

## Every public table is accounted for

A new table in `public` fails the gate as `UNLISTED_TABLE` until the change that
creates it does one of two things (AL-2671, FR-61):

- it classifies the table: a new key under `record_types`, with an entry and five
  rows for every column, as "Adding a column" describes; or
- it lists the table under `internal_unprojected_tables`, with the reason no
  donor, missionary, public or export read returns its fields.

The second is a claim about every read, not only about reads through the
projection resolver. If a function, a route or a row-security policy returns any
of the table's fields to a donor, a missionary, the public or an export, classify
the table. When a later change adds such a read, it moves the table from the list
to `record_types` in the same change. The gate checks that the reason is there; a
reviewer checks that it is true.

What counts: ordinary and partitioned tables. A partition is counted with its
parent, unless the parent is in another schema. Views, materialized views and
foreign tables are not counted: a view shows columns of tables this file already
accounts for. When a change drops a listed table, it removes the entry too.

The 22 tables FR-61 classified are closed on all five surfaces, Mission Control
included (migration `20270321010000`). They had no rows before, and an absent row
already denies on every surface, so nothing became visible, editable or
exportable. Some of their fields already reach people through dedicated reads
that do not use the resolver, such as the ministry updates feed and the donor's
gift page; those reads keep their own checks, and these rows do not govern them.
The package that first projects one of these tables through the resolver opens the
flags it needs, as "Changing a classification" describes.

Two listed tables do have fields that members can read, and their reasons say so.
`tenants` is listed by ruling 5 of D-110
(`docs/audits/core-crm-cms-database-implementation-record.md`) until a surface
reads it through the resolver: named functions give a member or a visitor an
organization's id, name and slug, and nothing else of it. `field_policies` holds
the policy rows themselves, which every member may read (see "RLS"), and no record
value. No other table joins them without its own review.

## Adding a column

In the change that adds a column to a classified table:

1. classify it: add its entry to `manifest.json`, with every surface explicit;
2. seed it: in the same migration that adds the column, insert its five rows
   into `public.field_policies` with `tenant_id` NULL and the same flags and
   category.

A new record type is added the same way, as a new key under `record_types`. An
unclassified record family stays hidden on every surface
(`openspec/contracts/identity-and-access.md`), so a package that wants a new
table's fields projected classifies them here. A new table that is not a record
type goes on the internal list instead: see the section above.

## Dropping a column

In the change that drops a column from a classified table:

1. in the migration, delete its rows from `public.field_policies` and drop the
   column;
2. remove its entry from `manifest.json`.

Dropping a whole classified table removes its record type. Until both steps are
in, the gate reports `STALE` or `ROW_UNEXPECTED`. Dropping a table on the internal
list removes its entry there; until then the gate reports `STALE_TABLE`.

A package that adds or drops a classified column this way touches no test: the
suites derive their totals from this manifest and pick their example columns at
run time. These are the tests a package is expected to touch, and when:

- it drops a whole classified table that the AL-491 census classified: the census
  record-type list in `tests/unit/acceptance/issue-2674/manifest.acceptance.test.ts`
  ("still classifies every record type the AL-491 census classified");
- it drops or reshapes one of the columns the drift probes name (`donors.email`,
  `donors.email_normalized`, `donors.email_verified_at`,
  `donations.stripe_refund_ids`, `member_care_goals.title`, the two `person_id`
  columns, or the `member_care_goals` table): that probe in the same file, and
  the #2254 and #2256 suites that pin those columns;
- it changes a classification: see the next section.

Taking a record type out of the manifest while its table stays is not a way to
declassify it. The gate reports the table as `UNLISTED_TABLE`, and under
`openspec/contracts/identity-and-access.md` an unclassified record family stays
hidden on every surface: the change fails closed. Its `field_policies` rows also
fail the gate as `ROW_UNEXPECTED` until a migration deletes them, and the
manifest suite's census record-type list stops it for the nine record types the
census classified.

## Changing a classification

A change to an existing column's category or flags is a reviewed decision. Make
it in the manifest and in a migration that updates the column's rows, and record
it in the fidelity expectation of
`tests/unit/acceptance/issue-2674/manifest.acceptance.test.ts`, which proves the
manifest kept every census classification when it was created. For a column the
AL-491 census classified, `tests/unit/acceptance/issue-2254/census.acceptance.test.ts`
compares the gate with the census oracle and reports the change too; record it
there as well.

## Complete conservative taxonomy defaults

Each tuple is `(visible, editable, exportable)`. These are static ceilings. No
positive cell proves ownership, consent, actor capability, Legal Entity scope,
or purpose. All registered rows require the consuming subtract-only resolver
before product use. Policy rows can override category defaults; missing rows
never synthesize positive defaults.

| Category  | Mission Control | Donor | Missionary | Public | Export | auditRead | requiresReason | neverNarrow |
| --------- | --------------- | ----- | ---------- | ------ | ------ | --------- | -------------- | ----------- |
| public    | T,T,T           | T,F,T | T,F,T      | T,F,T  | T,F,T  | F         | F              | F           |
| contact   | T,T,T           | T,T,F | T,T,F      | F,F,F  | F,F,F  | F         | F              | F           |
| internal  | T,T,F           | F,F,F | F,F,F      | F,F,F  | F,F,F  | F         | F              | T           |
| financial | T,T,T           | T,F,F | T,F,F      | F,F,F  | F,F,F  | F         | T              | F           |
| care      | T,T,F           | F,F,F | F,F,F      | F,F,F  | F,F,F  | T         | T              | T           |
| security  | T,T,F           | F,F,F | F,F,F      | F,F,F  | F,F,F  | T         | T              | T           |

`neverNarrow` means the category has **no default admission on narrow or export
surfaces**, and the reader enforces that restriction for internal/care/security.
It does not prohibit removing permissions. Audit/reason flags are metadata for
future consuming enforcement; this foundation emits no audit events. Public
content is read-only outside Mission Control. Contact self-service/relationship
edits are ceilings only; financial narrow reads remain non-editable and
non-exportable. Unknown surfaces receive all-false taxonomy defaults.

The reader's registry is extensible text data: an exact, classified baseline row
can admit a new syntactically valid surface without a code change. No rows means
no access. Taxonomy defaults cover the initial five surfaces only and do not
create rows for new surfaces. Internal/care/security and processor locks cover
every non-Mission-Control surface, including future ones. There is no `finance`
surface. Mission Control processor visibility still needs current exact finance
capability in the future resolver; this actor-free reader cannot grant it.

## Classification rationale and conservative floors

`semantic_category` preserves the independent domain classification proposal;
`category` is the final whole-column policy classification. The coordinator
resolved the issue's same-name shorthand literally: every identical column name
has the highest category among its admitted meanings under `CATEGORY_ORDER`.
Thus `notes`, `status`, `title`, and `type` are **care** across this baseline,
including financial status and donor workflow/job-title columns. This deliberate
restriction avoids weakening care meanings; it may reduce future positive
projections until an owner reviews the underlying model. Email/phone remain
contact and avatar URLs public consistently across records. The eight reviewed
exceptions are `site_domains.tenant_id`, `donor_portal_hosts.primary_domain`,
`currency_metadata.code`, `site_releases.id`,
`site_release_heads.release_id`, `missionaries.id`, `funds.id` and the
derived `organization_website_hosts.host`.
The first: the anonymous verified-host resolver
returns this public identifier (plan §5.4, coordinator ruling 2026-11-21).
Other `tenant_id` columns stay internal. The census rejects stale exceptions.

The second is `donor_portal_hosts.primary_domain` (WP3b part 2, AL-2676):
(1) the column is category `public`, visible on the `public` surface only,
never editable or exportable (Mission Control keeps `v--`); (2) its one reader
is `public.resolve_home_host(p_host text)`, which returns it only when the
asked name is active, serves `website` and is not home, and the home name is
active and serves `donor_account`; (3) it is public because it is where a
person is sent: the donor proxy writes it into the `Location` of every
redirect of a Site name's account paths to home; (4) the floor stays
`internal`: `sites.primary_domain` and `site_domains.host` stay internal, and
no other column follows without its own review; (5) the reviewer is the
coordinator's ruling on WP3b part 2 under D-16 (Q1), 2026-11-25; (6) the
census (`HOST_PROJECTION_FLOORS` in `scripts/verify/field-policy-census.mjs`)
refuses the exception once it is stale.

The third is `currency_metadata.code` (WP7 part 4b, AL-2680): the currency
reference table holds no tenant, and `anon` reads it, so its six columns are
category `public`, visible on Mission Control and the public surface, never
editable or exportable, as `site_domains` and `donor_portal_hosts` classify
their public columns. `code` meets the internal floor `giving_source_codes.code`
sets; the coordinator's ruling on WP7 4b (c) 3 reviewed the exception, and the
floor stays `internal` for every other `code`.

The fourth and fifth are `site_releases.id` and `site_release_heads.release_id`
(WP7 piece 4c, AL-2680): (1) both are category `public`, visible on Mission
Control and the public surface, never editable or exportable; (2) their one
anonymous reader is `public.admit_public_request(p_host text, p_path text)`,
which returns the head's release ID only for the live English page head at
that path of the Site an active name serves, when the release's subject is
still servable; (3) the ID is public because the donor proxy forwards it as
`x-asym-release-id` for the page it admits, and it opens nothing to `anon`,
which holds no grant on either table; (4) the floor stays `internal`: every
other `id` and `media_uses.release_id` stay internal, and no other column
follows without its own review; (5) the reviewer is the coordinator's WP7 4c
ruling accepting the release ID to `anon`, 2026-12-05; (6) the census
(`HOST_PROJECTION_FLOORS`) refuses either exception once it is stale.
`site_releases.reach` is category `public` with the same flags, with no
exception: it is the only column of its name, and the same read returns
`listed`, whether the release's reach is `listed`. `site_releases.body`
(WP7 piece 4d) is category `public` with the same flags and no exception, the
only column of its name: `public.read_public_release(p_host text, p_path
text, p_release_id uuid)` returns it for the release admission answers, and it
is the page the public website shows.

The sixth and seventh are `missionaries.id` and `funds.id` (WP7 piece 4e part
1, AL-2680): (1) both are category `public`, visible on the public surface and
Mission Control, with editable and exportable unchanged; (2) their anonymous
readers are `public.read_public_worker_frame` and
`public.read_public_project_frame` (each `(p_host text, p_path text,
p_release_id uuid)`), which return the subject of the release admission answers
and nothing else; `public.list_public_organization_funds` already returned an
organization fund's ID, and only an organization fund's: a worker's fund ID was
not public before; (3) the ID is public because a public page's Give link
carries it to `/checkout`. With either ID a visitor can open checkout for that
worker or fund, and checkout's own read, `public.checkout_giving_config`, which
already accepts the ID from anyone, answers only whether a gift to it is taken
on that name now and, if so, the payment account's connected account ID, the
way back to the site and the recipient's shown name (the worker's published
name for a worker or a worker's fund, the fund's own name for an organization
fund), and `public.checkout_shown_terms` (AL-695), which only the server may
call, gives checkout the name and public note of an organization's fund that
has a public note, and never its restriction class. For a worker or a worker's
fund, the terms contain the organization's statement without a worker name
or ID. They omit the statement while it names a withheld worker. With
`with_config` the same read also returns the three public config fields above
after checking the host and targets, so the name and terms are current together.
A gift then passes checkout's own checks. `anon`
holds no grant on either table; (4) the floor stays `internal`: every other `id` stays internal, and no
other column follows without its own review; (5) the reviewer is the
coordinator's WP7 4e go for its first pull request, 2026-12-06; (6) the census
(`HOST_PROJECTION_FLOORS`) refuses either exception once it is stale.

The eighth is the derived field `organization_website_hosts.host` (WP7 piece
4e-2 Cut 3, AL-2680): (1) it is what `public.organization_website_host()`
returns, the host name of the organization's live public website, recorded as a
derived field with no table of its own; it is category `public`, visible on
Mission Control and the donor surface, not visible on the missionary, public or
export surface, and never editable or exportable; (2) its one reader is
`public.organization_website_host()`, granted to `authenticated` alone, which
answers only for the caller's selected `donor` or `staff` assignment in the
caller's own organization, and only while that organization's default Site is
active, its `primary_domain` is a website name bound to that Site, and
`public.admit_public_request` admits that name; nothing else reads it; (3) it is
public because it is the address of the organization's public website, already
in DNS and on every page of that website, shown here to a signed-in donor or
staff member of that same organization; (4) the floor stays `internal`:
`sites.primary_domain` and `site_domains.host` stay internal, and no other
column follows without its own review; (5) the reviewer is the coordinator's
ruling of 7 December 2026 on WP7 4e-2c under D-16; (6) the census
(`HOST_PROJECTION_FLOORS`, which checks a derived field's entry as it checks a
physical one) refuses the exception once it is stale.

The ninth reviewed exception (N2 part 3, AL-2671) moves `sites.name` from
`contact` to `public` (`mission_control: ve-`, `public: v--`, all other
surfaces `---`) while keeping the `contact` floor for every other `name`
column, and adds `sites.footer_credit` as `public` (`mission_control: ve-`,
`public: v--`, all other surfaces `---`, default `false`). Their one anonymous
reader is `public.read_public_site(p_host text)`, which returns them for the
Site whose home page admission answers on that name alongside its servable
navigation, Site ID, and binding generation. `sites.primary_domain` stays
`internal` and visible on Mission Control alone: it is the floor of
`donor_portal_hosts.primary_domain`'s exception, and an `internal` column is
never visible off Mission Control. `site_domains.host` stays internal and
invisible off Mission Control, and no other column follows.

Structural identifiers, timestamps and workflow metadata are explicitly internal,
not implicit fallbacks. Gift/pledge money and processor identifiers are financial;
provider errors and profile auth identity/role are security. Member-care content,
activity author snapshots, goals and health signals are care. `health_signals`
is classified as a whole care container, including its financial-health score.
No child key overrides the whole column's category.

The existing `Record<string, unknown>` declarations for donor preferences and
addresses, unrestricted donor tag strings, and open missionary social-link read
contracts do not establish an enforced maximum content sensitivity. Accordingly
`giving_preferences`, `address`, `work_address`, `tags`, and `social_links` are
conservatively **security** pending owner-qualified containment schemas. This
strengthens the independent provisional contact/internal classifications and
prevents accidental egress of admitted sensitive nested/free-form values.
Metadata alone does not prove live values. No raw-value inventory is needed or
claimed, and no dotted-key exposure exception exists.

All six known processor fields (`stripe_charge_id`, `stripe_customer_id`,
`stripe_subscription_id`, `stripe_payment_intent_id`, `stripe_payment_method_id`,
and the whole `stripe_refund_ids` array)
have an explicit per-field seed lock: Mission Control `(T,T,F)` and every other
surface `(F,F,F)`. The refund array is read-only even in Mission Control, with
`(T,F,F)` there. The reader repeats that lock even if their stored category or
flags are poisoned. They are never bulk-exportable, including via Mission
Control. Unknown or absent fields return `undefined`, denying operations even
in Mission Control rather than manufacturing an inspection permission.

## Receipt qualification remains reserved

Blake's 2026-10-05 04:44:28 UTC clarification approves only an evidence-bound
absent/reserved disposition. The targeted nine-table inventory and full public
relation inventory contain no canonical or prototype receipt source. `receipts`
has zero columns and zero positive seed rows. The reader denies `receipts`,
`gift_receipt_records`, and `contribution_receipt_snapshots` on every surface,
including Mission Control, even when privileged data writes poison policy rows.
Repository replay independently contains the two unchanged base prototype
relations; their physical existence is permitted, but neither receives census
rows or authority. The immutable live relation inventory remains unchanged and
still records both as absent there. No alias or donation fallback is provided.
Canonical facts/eligibility belong to
Phase 7, artifacts/rendering to Phase 18, and delivery to Phase 17. Later families
and acknowledgment/notification document classes must ship their own owner
census and scope qualification; none is fabricated here. The manifest carries
this disposition in `reserved_record_types`.

## Derived public frames

`public_worker_frames` and `public_project_frames` classify what the two frame
reads return beyond a physical column (WP7 piece 4e part 1, AL-2680), each
visible on the public surface alone, never editable or exportable.
`public_worker_frames.name` is `contact`: the worker's alias, else the approved
profile's display name, never the Party's display name or the legal name.
`public_worker_frames.updates` is `public`: at most three approved, published,
public posts that are not withheld, each its title, text and date created, and
the organization's time zone name (`tenants.default_timezone`), which the page
uses to draw that date; the page renders the text as plain paragraphs, never a
link, image or embed.
`public_project_frames.name` is `contact`: an organization fund's own name;
for every fund that belongs to a worker, of any kind, the worker, as checkout
names a worker's fund and as `public_worker_frames.name` names the worker (the
alias, else the approved profile's display name, which only a standard or
sensitive worker has), else `Project`. The fund's staff-written name is never
returned, so a person's name a staff member wrote into it never reaches a
page. The other fields are physical columns already classified:
`missionaries.id`, `funds.id`, `ministry_profile_revisions.tagline`,
`.story` and `.photo_asset_id` (the worker frame's last column since WP7 piece
4f part 1; the image itself is served only when `public.admit_public_media`
admits it), and `funds.public_note`, which the project frame returns for an
organization fund only.

## Derived CRM report groups

`derived_record_types` classifies output rather than a Postgres relation. The gate
requires the same five policy rows per field and refuses a physical relation of
the same name. Mission Control's CRM export intersects the caller's selected
staff assignment and report permissions with the `bulk_export` policies for
`crm_report_groups`. Every figure comes from one database answer
(`public.staff_giving_report_snapshot`), and a group with gifts in several
currencies has one line for each, named in the `currency` column. Each group
carries its tenant, its slice and group ID, and a revision: a digest of its tenant, slice, group ID
and values, recomputed when the CSV is built. A group that fails that binding
fails the whole export (a logged 500, no file, no audit row) instead of being
left out. The CSV uses only resolved scalar cells. It exports no raw IDs,
statuses or nested metadata. The audit records the session actor, the emitted
group IDs and filter names, never search text. Every staff member of the tenant
can read that row, so a donor who explicitly chose anonymity is recorded only as
a count (`anonymousGroups`), never by reference, whoever exported, finance
included.

Donor groups are one per donor. Finance and tenant administrators see every
donor's name. For any other staff assignment the database answer already leaves
out the givers it must not name: every anonymous gift, and every gift of a donor
who chose a default-anonymous preference or has an anonymous legacy gift in the
report, is in one group, "Anonymous donor", with no reference to a donor. A
donor with no stated choice is named on this surface. The projection resolver
then decides each name once more with the audience `finance` for an assignment
that holds the finance sub-role or `contributions.manage_settings`, and
`identity_restricted` for every other one. Search runs after the projection, so
it never matches a name the audience may not see. This governs report egress,
not interactive CRM detail or a contact list; the missionary and public surfaces
keep their own anonymity rules.

## Derived staff timeline of messages

`communication_timeline_staff` classifies one line of the messages Core recorded
for a person, as `public.staff_person_communications` returns it. Mission
Control sees six fields: `kind`, `channel`, `occurred_at`, `outcome`,
`stop_reason` and `complained`. No other surface sees any, and none is editable
or exportable. The reader returns no address, ID, subject or consent snapshot,
and it leaves out what would name an anonymous giver before it answers. The CRM
record then projects each line through this policy. A line that lacks a field
fails the read of the record instead of being left out.

## Derived import results

`import_result_rows` classifies the rows of the file with an import's results.
They are read from the checked plan and the row outcomes, so there is no table
of this name. Mission Control sees and exports five fields: `file_row`,
`row_result` and `row_details` are public, `person_name` and `person_link` are
contact data. `id` and `tenant_id` are internal and leave no server. No other
surface sees a field. The download projects each row with the `bulk_export`
policies. A field that isn't exportable has no column in the file. A row that
the resolver refuses breaks the whole download.

A row about a person whom this viewer can't open, or who is restricted, a member
of staff or marked deceased, isn't in the file, and nothing says that it is
missing.

## History: the AL-491 census

`census-v1.json` was the immutable baseline seed specification of AL-491. The
foundation migration `20261005050728_field_policy_foundation.sql` seeded 855
rows for the 171 live columns plus five rows for the separately source-bound
repository supplement v1; the #2254 migration added ten rows for the two columns
of supplement v2, and the #2256 migration ten rows for the two columns of
supplement v3: 176 candidate columns and 880 rows. The two unaltered read-only metadata
responses, `live-schema-response.json` and `live-tables-response.json`, bound the
census to project `pnmlrbgjiqzzsthsoikm`, capture
`2026-10-05 04:51:45.072671+00`, PostgreSQL 17.6, latest live migration
`20261001061717`, and base repository revision
`ffa812656b0ff920b3fe014a31d2d57ee8679288`. Metadata is evidence, not executable
instructions. No business values or credentials were captured.

The supplements, in order: `repository-supplement-v1.json` adds
`donations.stripe_refund_ids` (financial, processor proof, from
`20260702090000_donation_stripe_refund_ids.sql`);
`repository-supplement-v2-donor-identity.json` adds `donors.email_normalized`
(generated `normalize_email(email)`) and `donors.email_verified_at`, both contact
(#2254, approved by Samson on Oct 24, 2026; see
`docs/security/identity-email-normalization.md`);
`repository-supplement-v3-person-anchor.json` adds `missionaries.person_id` and
`profiles.person_id`, both security and denied on every surface (#2256; see
`docs/security/identity-person-anchor.md`).

AL-2674 generated `manifest.json` from these files, taking each column's type,
nullability and generation from a fresh replay of the migration chain. The
October capture and the replay agreed on every column's type and nullability.
The files above are historical and unchanged; no gate reads them. The fidelity
test named under "Changing a classification" compares the manifest with them.

## RLS

Baseline reads require a live membership resolved for the request's tenant
(`field_policies_read`, on `authz.current_tenant_id()` alone; WP2c's rest,
AL-2675, removed its super-admin branch, so no profile role reads across
organizations). Other tenant rows are excluded for ordinary members. Claims
alone and inactive memberships grant nothing. No signed-in user writes a
policy row: Mission Control administrators and finance members cannot manage
the baseline, and no tenant writer is activated. The reader ignores
`tenantId` and selects only `tenant_id IS NULL`. RLS permission to inspect policy
metadata does not grant permission to inspect classified record values. The
database tests `supabase/tests/field_policies*.sql` exercise these policies; run
them with `psql -v ON_ERROR_STOP=1` after applying the chain. WP2 rewrites the
policies on `public.field_policies` (plan 5.4).
