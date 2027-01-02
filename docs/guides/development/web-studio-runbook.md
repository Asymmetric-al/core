# Web Studio — operations runbook

**Audience:** engineers running or debugging Web Studio locally or in CI.  
**Canonical architecture:** [`docs/guides/architecture/cms-runtime.md`](../architecture/cms-runtime.md)
**Deterministic local CMS path:** [`site-studio-local.md`](./site-studio-local.md)

---

## 1. Prerequisites

- Bun (see root `packageManager` in `package.json`)
- Docker (for local Supabase) — see root `AGENTS.md` Supabase section
- Approved Node 24 release enforced by the root setup checks (currently `24.22.3`);
  the pinned Payload release declares `^24.22.3 || >=26.13.1`, which the CMS
  CLI runner enforces
- Node-compatible environment for Playwright when running E2E

---

## 2. Environment variables

Minimum for Payload + admin (from `.env.local` symlinked per app if needed):

| Variable                         | Purpose                                                                                            |
| -------------------------------- | -------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`       | Supabase project URL                                                                               |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`  | Anon key                                                                                           |
| `PAYLOAD_SECRET`                 | Payload signing (**required** in prod; dev/test may use defaults — see `payload.config.ts`)        |
| `PAYLOAD_DATABASE_URI`           | Payload's run-time Postgres; hosted: the `cms_runtime` pooler login. No `SUPABASE_DB_URL` fallback |
| `PAYLOAD_MIGRATION_DATABASE_URI` | Release job only: the `cms_owner` login that runs Payload migrations. Never in an app environment  |
| `PAYLOAD_DATABASE_POOL_MAX`      | Optional hosted Payload Postgres pool cap; defaults to `2` on Vercel/protected deployments         |
| `PAYLOAD_DISABLE_SCHEMA_PUSH`    | Set to `1` for deterministic local CMS migrations                                                  |
| `NEXT_PUBLIC_DONOR_URL`          | Origin for published public links from admin (optional; defaults in preview helper)                |
| `RESEND_API_KEY`                 | Payload auth email adapter in production                                                           |

---

## 3. Database: SQL vs Payload

1. **Supabase SQL migrations** — schema in repo under `supabase/migrations/` (includes `cms` schema creation). Local reset: `bun run db:migrate:local` (**destructive** — resets local DB).
2. **Payload migrations** — `bun run cms:migrate`, status: `bun run cms:migrate:status`.

Order for a clean local machine: SQL migrations (or `supabase db reset`) → Payload migrate → seed if needed.

Payload has two database roles (plan 7.2 of
`docs/audits/core-crm-cms-database-target-architecture.md`), created by the
Supabase migration `*_cms_database_roles.sql` without passwords:

- `cms_owner` owns schema `cms` and every object in it and runs Payload
  migrations. It holds no right outside `cms`.
- `cms_runtime` is Payload's run-time login: rows in `cms` only, no schema
  change, at most ten connections. Protected deployments refuse to start Web
  Studio on any other role, or when `PAYLOAD_MIGRATION_DATABASE_URI` is present.
  It reads Payload's migration ledger (`cms.payload_migrations`) but cannot
  write it; the Payload migration `20261117_082928_cms_runtime_ledger_read_only`
  takes that access away once Payload has created the table.

The same Supabase migration closes `cms` to `anon`, `authenticated` and
`service_role`: no schema usage, no grant on any object and no default
privilege. Core never reads `cms` through the Data API. Payload is configured
with `disableCreateDatabase`, so a missing database is a start-up error, never
a `CREATE DATABASE`.

On a loopback database, `cms:migrate` reuses `PAYLOAD_DATABASE_URI` with the
session role set to `cms_owner`, so local and CI migrations create objects
owned by `cms_owner` with no stored password; the login must be a member of
`cms_owner`, which the role migration grants to the Supabase migration runner.
On this machine `migrate:status` may read through the run-time connection.
Every command of the runner that is handed an address not on this machine,
`migrate:status` and the generators included, goes through the same hosted
check as a migration.

A hosted CMS schema is migrated only by the release job
([`docs/ops/release-job.md`](../../ops/release-job.md); plan 7.4 and 7.5).
Its migrate step alone sets `PAYLOAD_MIGRATION_DATABASE_URI`, to the
`cms_owner` login, and `CMS_HOSTED_MIGRATION_REF`, to the project. The runner
then checks that the host and the user belong to that project and refuses
routing overrides. It also requires `sslmode=verify-full` in the address and
the project's CA: `PAYLOAD_DATABASE_SSL_CA` and `PGSSLROOTCERT`, which the job
sets from `RELEASE_DATABASE_SSL_CA`. There is no hand-run hosted migration.
This section described one until stage 1 of the CRM and CMS program; those
instructions are withdrawn. That is a rule for people: the code enforces only
the runner's hosted check, which a person who holds the release job's
`cms_owner` login, its CA and the project's approval would still pass. Keep schema push disabled, and never use a local
reset or demo seed to set up a hosted database. Payload's run-time certificate
setup is described below.

### Public-v4 migration and rollback boundary

The selected cohort is public `4.0.0-beta.9`. Check `apps/admin/package.json`,
`bun.lock` and [the checkpoint](../../maintenance/modernization/payload.md)
before a release; do not mix internal/public package versions. Every version
change runs the scripted qualification on a disposable loopback database:

```bash
PAYLOAD_QUALIFICATION_ADMIN_URL=postgresql://postgres:<password>@127.0.0.1:<port>/postgres   bun run cms:qualify -- --database=<new_disposable_name>
```

It applies every Supabase migration and every Payload migration from empty
(Payload's as the `cms_owner` login), checks ownership, grants, the closed
Data API roles, the read-only migration ledger and confinement, starts the
pinned release as `cms_runtime` with schema push off while recording every
statement it sends, checks Local API access defaults and version-read access,
and confirms that a start with push on, or against a missing database, fails
and changes nothing. It drops the database unless `--keep` is given.

The pooling check sends authenticated REST autosaves for eight distinct pages
at once through a transaction-mode pooler. Two editors then autosave different
titles on a ninth page from the same loaded timestamp. One must succeed and
the other must receive a `409 stale_document` response. Each page must have
exactly one latest version, an autosave with the winning title.
Without a pooler the run stays on direct Postgres and reports that check as
SKIPPED. Add `--transaction-pooler` to run it as CI does: the script starts its
own PgBouncer on a free loopback port and stops it after the check, and any
skipped check then fails the run. It needs `pgbouncer` on the `PATH`. To test
another pooler on this machine, set `PAYLOAD_QUALIFICATION_POOLER_URL` instead.
A run that is killed before it ends leaves what it created: the database,
that PgBouncer, and a `cms-qualify-pooler-*` folder in the system's temporary
folder that holds the run's `cms_runtime` password. Stop the PgBouncer and
delete the folder. The next run gives both roles new passwords.

1. Verify the actual database/project and its migration status. On a hosted
   database, that is the release job's `preflight`, the first step of every
   release: its ledger check reads Payload's ledger over the verified
   connection ([`docs/ops/release-job.md`](../../ops/release-job.md)). On
   this machine, `bun run cms:migrate:status`. Preserve a pre-cutover
   database backup and media assets; restore the
   backup into an isolated database and compare counts and relationships. Inspect
   custom `sizes`/`variants` field collisions, additional media metadata and the
   existing long missionary-giving version-table/index/constraint names.
2. Pause CMS writes and uploads. Keep public readers available only through the
   existing authorized serializer boundary. Drain in-flight CMS writes before
   capturing the final pre-cutover preservation checks. For an existing flat
   page store, complete the [page inventory](#page-inventory-before-the-tree-upgrade)
   before either the Core address backfill or Payload migration.
3. Run the committed migration runner; on a hosted database, that is the
   release job ([`docs/ops/release-job.md`](../../ops/release-job.md)). A
   fresh database first applies
   `20260515_173042_init_payload_cms`; an existing database must already record it.
   Then apply `20261022_002409_payload_v4_sizes_to_variants` (the official
   predefined rename) followed by
   `20261022_002412_payload_v4_public_beta_metadata` (nullable media metadata and
   in-place shortening of the one versioned impact-stat items table), then
   `20261117_040437_payload_v4_beta_9_upload_state` (five nullable upload-state
   columns on `media` that beta.8 and beta.9 add) and
   `20261117_082928_cms_runtime_ledger_read_only` (no schema change; it makes
   the migration ledger read-only for `cms_runtime`). Do not use
   schema push, a fresh/reset command, or regenerate the baseline migration.
4. Confirm the migration ledger, records, relationships, original/variant asset
   hashes, both public serializers, tenant denials and authenticated editor,
   upload, draft/publish and preview behavior. Resume writes only after the
   selected application revision and migrated schema pass these checks.

#### Page inventory before the tree upgrade

For #1354 and #1355 run this check while writes are paused, before Core
`20270357366769` and `20270357366793` and before Payload
`20261229_030000_page_tree`. A clean install without a CMS store has no old
claims to migrate. The check exits 2 if either Core step or the Payload tree
column is already in place. Use the saved report or rehearse on a
pre-upgrade backup.

Rehearse on the restored backup first. Run `ANALYZE;` on that copy before
the check. Without fresh table statistics, Postgres can take many times
longer to compare the addresses.

Use the [release job](../../ops/release-job.md) environment for the verified
target. The operator needs the release database read across both schemas.
Neither Payload role can see all these rows. Supply `RELEASE_ENVIRONMENT`,
`RELEASE_SUPABASE_PROJECT_REF`, `RELEASE_DATABASE_URL` and the project's
`RELEASE_DATABASE_SSL_CA` through the approved environment. Only a local
rehearsal sets `RELEASE_ALLOW_LOOPBACK_DATABASE=1`. Keep the input and report
in a private directory outside source control.

Inventory every additional static or legacy route outside Postgres in a JSON
array. Each entry needs `tenant` and `site` UUIDs, `locale` set to `en`, a
non-sensitive source identifier in `source`, an exact `path`, the expected
Page UUID in `page` and `retired` set to false. For deliberate retirement
supply null for `page` and true for `retired`. Use an empty array only after
verifying there are no additional routes.

```sh
umask 077
node scripts/cms/check-page-tree.mjs "$inventory" > "$report"
```

The check asks whether each address will have one owner on its website, in
its organization and language. It reads all organizations in one snapshot,
including closed ones. It lists the latest draft for each Page, replaced
stored spellings, released addresses, reserved routes and the static or
legacy addresses you supplied. A mapping grants no permission to serve or
redirect a page.

**Links never stop the upgrade.** The report lists nonblank links from
stored pages, latest versions, draft menus and live releases. It skips links
in past releases but keeps their page addresses. It counts external, email,
phone and same-page links separately. It matches other links to a page ID
or an exact address on the list, ignoring queries and fragments. External
URLs and query strings stay out of the report.

An `unassigned` link was “not matched to one page on this list”. It may
point to a file, a screen or a missing page. Two drafts may compete for the
address, or the link may spell it differently, for example with a trailing
slash. A menu that names a page by ID needs a mapped draft or a mapped
live release on that website. An unmatched link may still work. Check
the destination separately before asking for an edit.

**Drafts with a missing, invalid or reserved address** appear in
`unassigned` with the reason. They could not be published before the
upgrade. Editors can correct them separately. Use the Page ID to find a
draft if the report omits its address. When the latest version has a null
address, the Payload tree migration uses the stored address to resolve
conflicts. In an open organization, the check stops if that stored address
matches another page's usable draft address.

Drafts in closed organizations never stop the upgrade. Their conflicts
also appear in `unassigned`. Live releases still count in every organization.

Compare `pages` with the Page count and `counts` by kind with the source
inventory. The disposition counts in `totals` must sum to `totals.total` and
the length of `claims`. Stop if the counts disagree.

- **Exit 0** allows the upgrade. Keep the `unassigned` list. Past addresses
  can appear there for deleted pages, disputed ownership without a live
  owner, another language, invalid or reserved paths, former home pages and
  page kinds other than standard pages and articles. Never edit a past
  release or infer a redirect. History alone cannot reserve `/`.
- **Exit 1** means stop. Resolve every address in `blocking` using the steps
  below, then repeat the check with writes paused.
- **Exit 2** means there is no complete inventory. Verify the target, read
  access, flat schema and legacy JSON. If the upgrade has started, use the
  pre-upgrade backup for rehearsal. If the inventory exceeds the output
  limit, have the release engineer arrange a complete read before retrying.
  Never trim the input or accept a partial report.

| Reason for stopping                                                                            | What to do                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Competing drafts, another live owner or disputed history                                       | Keep the live owner's address. Have editors choose distinct unused addresses for competing drafts. If several pages held the address and none is live, leave it unused.                  |
| Another page reserved the address, or this page already left it                                | Give the draft a fresh address or keep its current one. The head path takes precedence, then the last eligible release if the head has no path. Withdrawal does not free an old address. |
| Stored address of a page with no draft address                                                 | Find the matching stored row on this website. Give that page an unused draft address so the other page can keep its address.                                                             |
| Missing, invalid or reserved live address                                                      | Have the website owner publish a valid, unused address or withdraw the release. Escalate to the data owner if the organization is closed.                                                |
| No declared legacy owner or conflicting destination                                            | Verify the website, exact path and Page ID in the input. Declare retirement only for a valid unused route that the website owner has retired.                                            |
| Unknown website, wrong language or version from another website                                | Correct the input or have the data owner verify the organization, website and English page records. Resolve live releases in other languages before retrying.                            |
| Missing page, missing or multiple latest versions, multiple live owners or unmatched live head | Have the data owner reconcile the page, versions and live release with the backup. Never pick a winner by age or ID.                                                                     |

Keep writes paused through the release job. Compare the resulting address
owners with the saved report before resuming writes. When drafts share an
address in a closed organization or share an unusable address, the tree
migration can add part of a Page ID to distinguish them. The live address
stays the same, so this draft rename alone is no reason to stop or start
recovery.

If any other address owner differs, stop and use the release recovery
procedure. The tree rollback does not undo renamed addresses.

#### Reversing the media upgrade

On a database marked `disposable`, before new media/storage metadata has been
written, the guarded down migration can reverse the qualified batch while writes
remain paused. It locks media before checking compatibility and refuses rollback
if new metadata would be lost. Inspect the migration batch before
`migrate:down`; it reverses that batch. Do not clear legitimate metadata to
force the guard to pass. A hosted CMS schema is never rolled back this way: the
runner runs `migrate:down` only on a database marked `disposable`, and on a
hosted database it reads the marker as `cms_owner`, which holds nothing outside
`cms`, so it refuses. After the boundary is crossed, use a reviewed forward fix,
shipped through the release job, or the verified pre-cutover restore with an
explicit reconciliation of writes after that backup. No production application
is part of the modernization rehearsal.

Core authenticates the CMS through Supabase cookie sessions with Payload's local
strategy disabled. Those sessions need no reauthentication solely for the token
header change. Old internal Payload JWTs lack public v4's protected `authVersion`
header and are rejected; reissue any such tokens through the approved auth flow,
without a legacy-token bypass. Verify sign-in, refresh and sign-out separately.

For the one-command local path, use:

```bash
bun run cms:local:reset
```

For non-destructive repair, use:

```bash
bun run cms:local:bootstrap
```

---

## 4. Import map

After changing Payload component paths or `payload.config.ts` admin components:

```bash
bun run cms:importmap
```

The command loads the repo-root `.env.local`, runs Payload generation, and writes
`apps/admin/app/(payload)/web-studio/importMap.js` (post-processed by
`scripts/dev/postprocess-payload-importmap.mjs`). Do not set `NODE_ENV=test` for
the normal import-map workflow unless you also export the required public
Supabase env vars; Next.js intentionally skips `.env.local` in test mode.

---

## 5. Start apps

```bash
bun run dev:admin   # Mission Control + Payload at http://127.0.0.1:3030
bun run dev:donor   # Donor (for preview / public CMS consumer tests)
```

Unauthenticated visit to `/web-studio` should redirect to login.

---

## 6. Quick verification

- Native shell: `data-testid="web-studio-native-shell"` on `/web-studio/collections/pages`
- Interim authenticated preview: `/web-studio/preview/pages/<id>` redirects
  unauthenticated users to `/login`; signed-in staff/admin can inspect the
  mutable Payload draft through Payload access control. This verifies current
  infrastructure only and is not Phase 22 D10 certification.
- Public: retired `/api/cms/public/*` paths answer `404` on admin port (checked by `cms:local:verify`); the donor catch-all reads admitted releases and returns 404 for missing pages
- Template gallery: `/web-studio/templates`

---

## 7. Preview / live preview gotchas

- **Interim draft preview URL** for pages is built in
  `apps/admin/src/cms-ui/web-studio/adapters/preview-url.ts` and opens
  `/web-studio/preview/pages/:id`.
- The interim route reads mutable drafts with Payload Local API,
  `overrideAccess: false`, and the current Web Studio user. Do not convert it
  to a public route or expose/share its URL as a review capability. Successful
  Payload authentication, `overrideAccess: false`, or document-ID possession
  is not Phase 22 D10 authorization. D10 requires one exact saved revision or
  immutable candidate, current Phase 12/10/D9 reproof on every request, the
  production-equivalent renderer, inert consequential controls, and a
  private/no-store/non-indexable response.
- Public donor links in the native editor inspector use `NEXT_PUBLIC_DONOR_URL` / `DONOR_APP_URL` and are shown only for published documents.
- **Live preview** depends on Payload live preview config and donor app
  availability; nested live preview may still be **stock Payload UI** (see
  living spec). If later adopted for Public Ministry Pages, it is transport
  over coherently saved exact versions and cannot weaken D10 authorization.
- If preview opens wrong host, check env and that donor dev server matches.

### Phase 22 D14 public search-and-sharing certification note

Public release reads, metadata helpers, URL builders and sharing controls alone cannot establish D14 certification. For each exact current release, verify the real public URL,
complete initial body/head, `GET`/`HEAD` parity, canonical and reciprocal
admitted locales, crawler directive, exact-host sitemap disposition, visible-
fact JSON-LD, D9-certified card image and contextual alt, and native Share plus
Copy-link fallback from one manifest digest. Prove all three postures:
Listed-public is search eligible and shareable; Shared-by-link is shareable and
`noindex` but not path-blocked in `robots.txt`; non-public emits no content-
specific anonymous metadata or card. No public response may expose an original
filename or source metadata, and no provider submission, crawl, index, rank,
cache, share, refresh, or removal result is guaranteed by this local proof.

### Content Library folders (D18)

Ordinary **Pages** (`standard`) and **Articles** (`article`) can be organized
into optional staff-only folders plus derived **Unfiled**. The [capacity
profile](../operations/website-capacity.md) sets `folder.treeRows`, `folder.depth`,
`folder.nameCharacters` and `folder.moveItems`. Folders are private to Web
Studio. They never change `parentPage`, `slug`, navigation, publication status,
page versions, `updated_at`, releases, release heads, or public output.
Missionary and project pages stay outside folders.

- **Data model:** Two hidden `cms` tables (`cms.library_folders` and
  `cms.library_placements`), one append-only privacy-safe audit log
  (`cms.library_folder_audit`, holding only IDs, counts, action names and the
  version of the limits—never folder labels), and `cms.save_receipts.result` for idempotent command replay.
  Payload’s built-in folder feature stays disabled in `4.0.0-beta.9`.
- **Command boundary:** Every create, rename, folder move, item/bulk move
  (up to `folder.moveItems` items, all-or-none), removal preview, and safe
  removal runs through `GET`/`POST /web-studio/api/web-studio/folders` inside
  one serialized PostgreSQL transaction (`pg_advisory_xact_lock` per tenant and site) using
  `overrideAccess: false` and `overrideLock: false`. Direct REST or Local API
  writes against `library-folders` or `library-placements` are refused.
- **Concurrent changes.** A list or removal preview reads the latest audit ID
  under a shared lock. Before the first recorded change it uses the website ID.
  The caller sends this value as `expectedGeneration`. The writer checks it
  under the exclusive lock, after checking for a matching receipt. A change to
  any folder or placement on the same website requires a fresh selection or a
  new removal preview. A retry after a lost reply keeps its original key and
  generation. Apply `20270101_000100_folder_generation` before starting the
  new build. The audit position orders concurrent requests by their writes,
  even if they began in the opposite order. After the first ordered write,
  keep the migration and correct forward.
- **Selected website:** Folders show and change the website chosen in Web
  Studio. A command for another website answers `409` with `site_mismatch`
  before anything is read. A folder address of another website answers like one
  that does not exist, and the list shows all pages of the selected website.
  Switching website loads the page again without the open folder.
- **Many rows, one statement:** Moving a group of pages, and emptying a folder
  before it is removed (its pages and its subfolders), each take one SQL
  statement in `service-port.ts`, whatever the number of rows. Only one save
  runs at a time per server, so one write per page would hold up everybody
  else’s saves. These statements do not pass through Payload’s access rules.
  They run after the checks, under the same lock, name the organization and the
  website, and compare the number of changed rows with the expected one. If it
  differs, nothing is kept and the person reads that the contents changed.
- **On screen:** A page counts as **Unfiled** only when the server has said so.
  Until then, or when the answer fails, the list shows “—” and offers no move.
  The folder column starts closed while a website has no folder and remembers
  the person’s choice. The page’s own folder stands beside the text from 1280
  pixels with the inspector open, and below the text otherwise.
- **Removal safety:** Removing a folder never deletes, trashes, or unpublishes
  content. Direct items rehome to the parent folder (or **Unfiled**), immediate
  subfolders move up one level, and sibling name collisions block removal until
  resolved.
- **Migration and rollback:** Applied by
  `20261229_031500_al1376_content_library_folders` (expand-only, no Core
  migration). Its guarded `down` migration runs only on a disposable database
  while all folder tables are empty.

### Preparing forms in a draft

Open **Forms**, choose the website and save a General inquiry or Resource
request. Add a **Form** section on a draft page of that website, select the
form and open the saved preview. Try it with made-up answers. The browser
checks them locally and sends nothing. Review lists the pages using the form.
Remove it from those pages before deleting it. After first use its purpose
stays fixed, even if the section is later removed.

A page containing a form cannot go live, including after restoring a version
or when publishing with a menu. Remove the section and save to publish the
rest. The current live page and menu stay in place. There is no public
submission endpoint or answer store. Delivery still needs verified addresses
(#1383), email (#1384) or Support Hub (#1385), and a released copy of the
exact wording and purpose version.

Apply the additive Payload migration before enabling the editor. Only roll
alongside a version that rejects unknown sections on both save and publish.
The migration refuses rollback if forms or placements remain, including in
page history. Roll forward in that case.

### Phase 22 D16 public-page writing-assistance note

Do not add provider SDK calls, credentials, prompts, hidden context retrieval,
or suggestion-application authority to Payload hooks, Lexical nodes, generic
toolbars, or browser routes. Web Studio may eventually render D16's same quiet
**Help me write** and **Translate to English** actions, but the server-owned
Phase 22 semantic authoring boundary must reauthorize the exact working
revision/field digest, consume the shared Phase 21 D10 binding and Phase 10
egress result, and return one private suggestion for explicit comparison and
CAS Use. Translation targets an existing exact Phase 24 English locale and must
show the code-owned check-work warning; it never changes locale or release
state.

---

## 8. Test commands (copy/paste)

| Command                                                                         | When                                                      |
| ------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `bun run cms:importmap`                                                         | After component path, Payload plugin, or admin UI changes |
| `bun run lint:admin`                                                            | Before PR                                                 |
| `bun run typecheck:admin`                                                       | Before PR                                                 |
| `bun run test:unit:cms`                                                         | CMS unit tests                                            |
| `bun run cms:local:verify`                                                      | Strict local DB/Payload/CMS seed verifier                 |
| `bun run test:e2e:cms:local`                                                    | Strict local Web Studio + public CMS Playwright proof     |
| `bun run test:unit`                                                             | Full unit suite                                           |
| `node scripts/run-with-ci-env.mjs -- bunx turbo run build --filter=@asym/admin` | Strict admin build                                        |
| `bun run test:e2e:cms`                                                          | Full CMS Playwright — needs **DB + ports 3005/3030 free** |
| `bun run test:e2e:smoke:cms`                                                    | Smaller CMS smoke set                                     |
| `bun run verify:data-boundary`                                                  | After adding `apps/*/app/api/**` routes                   |

**E2E failure modes:** port in use (`EADDRINUSE`); admin dev never becomes ready without Postgres for Payload — free ports and run `supabase start` or valid `PAYLOAD_DATABASE_URI`.

### E2E + Payload Postgres (hosted Supabase)

- **Docker is required** for `supabase start` locally (`npx supabase start` talks to Docker). Sandboxes without Docker cannot bring up `127.0.0.1:54322` automatically.
- **IPv4-only runners** often cannot open Supabase **direct** DB URLs (`db.<ref>.supabase.co` resolves to **IPv6**). Use a **Supavisor session pooler** connection string in `PAYLOAD_DATABASE_URI` (see root `.env.example` notes).
- **`test:e2e:smoke:cms` / `test:e2e:cms`:** Web Studio specs skip when Payload cannot reach Postgres (see `tests/e2e/cms-skip-if-no-payload.ts`). With a working `PAYLOAD_DATABASE_URI` they sign in a fixture staff person (`signInAs` in `tests/e2e/helpers/tenant-address.ts`) and go through Payload access control like any other login. If the Mission Control sign-in answers in place of the shell, the test fails: either access is broken, or the server runs with `E2E_AUTH_BYPASS=false`.

### Production Web Studio load failure

**Symptom:** `/web-studio` redirects through login correctly, then shows the global "Something went wrong" page or the Web Studio database configuration screen. Vercel logs may include `cannot connect to Postgres`, `getaddrinfo ENOTFOUND db.<ref>.supabase.co`, `EMAXCONNSESSION`, `max clients reached in session mode`, `payloadInitError`, or `unhandledRejection: reason was undefined`.

**Blank screen variant:** if `/web-studio` loads a white screen and Vercel logs
contain `getFromImportMap: PayloadComponent not found`, the generated Payload
import map is stale for the current `payload.config.ts` or plugin set. Run
`bun run cms:importmap`, commit
`apps/admin/app/(payload)/web-studio/importMap.js`, and run
`bun run test:unit:cms` before redeploying. Since AL-1343
`tests/unit/cms/payload-generated-files.test.ts` fails on a stale map before a
change can merge.

**Cause:** Payload initializes before Web Studio renders. In protected Vercel deployments, Payload must not use Supabase's direct `db.<ref>.supabase.co` database host because that host is often IPv6-only and Vercel functions cannot reliably resolve or reach it. Hosted Payload also needs a bounded Postgres pool because the default node-postgres pool can open up to 10 clients per Vercel worker while the Supavisor session pool is finite.

**Fix:**

1. In the Supabase production project, open **Connect** and copy the **Session pooler** Postgres URL. The host should look like `aws-0-<region>.pooler.supabase.com`; do not use the direct `db.<ref>.supabase.co` URL.
2. Prepare the verified runtime pair: the session-pooler URI with exactly one `sslmode=verify-full`, and server-only `PAYLOAD_DATABASE_SSL_CA` containing the trusted PEM downloaded from that project's Database settings. Remove `sslrootcert`, `sslcert`, `sslkey`, `ssl`, and `uselibpqcompat` URI options when using the PEM variable; the runtime rejects conflicting TLS settings. The CA is public, but database credentials remain opaque. A certificate failure requires checking the project's current CA and hostname.
3. Qualify this pair in an isolated preview first. The production release package must schedule the same approved environment update and redeployment; production execution is outside the modernization delivery. If `SUPABASE_DB_URL` is also used by hosted CLI scripts, supply its trusted local `sslrootcert` file separately rather than assuming the product PEM variable configures psql.
4. Keep `PAYLOAD_DATABASE_POOL_MAX` unset unless the Supabase pool size is deliberately raised. The runtime defaults to `2` on Vercel/protected deployments and raises a lower value to `2`. When document locking is enabled, a REST update or delete of an existing document holds one connection for its Payload transaction and reads the lock on a second connection. With a pool of one, that read can reach the five-second connection timeout and fail the operation. Creating a document does not require this lock read. So that saves never use up every connection and wait for each other, a server opens at most one transaction fewer than its pool holds (`apps/admin/src/cms/payload-save-queue.ts`): with `2`, saves that arrive together on one server run one after another, and a save that has waited five seconds for its turn is refused. The check that runs while somebody types waits in the same queue when it has to place or renew an edit lock, because it can wait for a save that needs the second connection. If its turn doesn't come within five seconds, the editor still gets the answer about the form, the server logs `A typing check could not place or renew an edit lock`, and a later check tries again. The `cms_runtime` role itself takes 10 connections, five servers at once; a sixth server is refused with `too many connections for role "cms_runtime"` until one closes its idle connections, after five seconds.
5. Keep `RESEND_API_KEY` configured in production. Payload auth email uses Payload's official Resend adapter and defaults to `Mission Control <noreply@asymmetric.al>` unless `PAYLOAD_EMAIL_FROM_ADDRESS` / `PAYLOAD_EMAIL_FROM_NAME` override it.
6. Redeploy the admin app from the current production branch/commit.
7. Verify `https://admin.asymmetric.al/web-studio` while signed in, then run `vercel logs --environment production --since 30m --query web-studio --level fatal` and confirm no new Web Studio fatal entries appear.
8. Run `vercel logs --environment production --since 30m --query "No email adapter" --limit 20`; it should return no new Payload startup warnings. Payload has no storage adapter: Web Studio uploads pictures straight to the Supabase Storage bucket `cms-media`.

### Admin dev: Contributions live query + stderr noise

- **`QueryBuilderError: … alias "donation"`** can indicate multiple physical DB runtimes. The qualified TanStack DB, React and Query bindings now resolve one runtime through their aligned dependencies. Run `bun run test:unit tests/unit/packages/database/tanstack-runtime-identity.test.ts` to verify the actual installation, then restore the frozen install if needed. The former DB override and install-time symlink repair were removed after fresh-install mutation, rollback, join and realtime tests passed.
- `useDataTableWithLiveQuery` must pass a **callback** `(q) => …` into `useLiveQuery` (see `packages/ui/components/shadcn/data-table/hooks/use-data-table-live-query.ts`).
- **`TypeError: controller[kState].transformAlgorithm is not a function`** still appears in **Next dev / Turbopack** stderr in some runs; **admin E2E passed** with it present. Treat as **dev noise** unless it reproduces on `next start` / production builds.

---

## 9. When an editor screen fails

1. Pages, navigation and media have one editor each. Go back with the admin
   app's previous release or forward with a fix; no setting brings back
   Payload's own list and editor.
2. Emergency: remove `endpoints: [webStudioCreateFromTemplateEndpoint]` from `payload.config.ts` disables template instantiation only.
3. Neither rolls back the schema. For that, follow the public-v4 migration
   boundary in section 3; do not drop `cms` data.

---

## 10. Data access boundary

Route files under `apps/admin/app/api/**/*.ts` must be **thin re-exports** to `@asym/api/*` when touching Supabase. See `docs/guides/architecture/data-access-boundary.md`.

---

## 11. Common failures

### Why can’t I publish this picture?

Open the picture in **Media** and check **Where this picture may be shown** for the
page’s website. You can also open the questions while choosing a picture.

- **Needs review**. Check the source and who or what someone could recognise. A
  publisher must confirm the answers for this website. If the answers changed
  while you were working, cancel and review the latest answers.
- **Blocked**. Choose another picture if permission ended, the file is unavailable
  or someone needs protection. The last day includes the whole day in UTC.
  Web Studio cannot check consent yet. Keep identifying details and consent
  documents out of the library.
- **Allowed**. The same answer covers every placement on this website. After a
  break in permission, publish each affected page again. A page that moves with
  the page above it counts as published again.

An old live page can keep an unanswered picture until the next publish. Staff
can still edit its text. When somebody saves answers without confirming them, the
page leaves the picture out until a publisher confirms. It then comes back
without a new publish only if nothing but that confirmation was ever missing. If
an answer was ever uncertain or needed consent, the last day passed or permission
was withdrawn, publish the page again.

Withdrawing permission stops new picture requests on this website, including
checks for a saved copy. It leaves the file and the other websites alone. Use
**Contain image** for an urgent restriction across websites. A copy someone
already downloaded cannot be recalled. If Web Studio says that it couldn’t
confirm the withdrawal, the picture may still be public: try again until the
picture says **Blocked**.

The picture’s description and caption stay on every page that uses it. If they
name somebody, change them and publish the page again, or withdraw the page.

A draft can keep a picture it already has, and restoring an older version brings
its pictures back with it. Publishing asks about every one of them again.

A picture that **Undo removal** of a section brings back counts as new, so it has
to be allowed first. Automatic saving pauses and the picture is marked. Answer
its questions, choose another picture or remove the section again.

### Other failures

| Symptom                                                   | Likely cause                                                                                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PAYLOAD_SECRET must be configured`                       | Set secret or `NODE_ENV=test` for importmap                                                                                                       |
| `.env.local` still points at hosted DB during local setup | Run `bun run cms:local:reset -- --force-env` to rewrite local CMS values                                                                          |
| Import map wrong paths                                    | Re-run `cms:importmap` + check postprocess script                                                                                                 |
| 404 on `/api/cms/public/*`                                | Expected after WP6 part 2a retired the prototype public CMS routes                                                                                |
| 403 on `/web-studio/api/*` write with `overrideLock`      | Writes refuse any query where `overrideLock` appears in any decoded key or value unless it appears once as the whole key with exact value `false` |
| Wizard POST 403                                           | Not staff / wrong session                                                                                                                         |
| `verify:data-boundary` fails                              | Direct `@asym/database` import in `app/api`                                                                                                       |
| Nested `<html>` / hydration warning                       | `(payload)/layout.tsx` must embed public `RootProviders` with `getRootLayoutData`; do not use Payload `RootLayout` under the admin root layout    |

### Recover a page or menu

One person edits a page, menu, image or page form at a time. Anyone else who
opens it can read it, but not change or delete it. A notice above the form says
who is editing and when they were last active. Everybody who may edit the
document can choose **Take over editing**. On a page or menu this also keeps the
last saved draft as a checkpoint in the history. A save of the other person that
arrives before the handover is kept, and the new person starts from it. After
the handover no save of theirs is stored while the new person holds the
document, not even one that was already on its way, and no bulk edit from the
list either. Their tab says who is editing when they next type, save or come
back to it, and what they had not saved stays in that tab only. Publishing and
withdrawing keep working while somebody else edits, with the saved draft.

Reading alone does not keep a document. The lock ends when the person leaves, or
five minutes after their last change. On an image or page form each save ends it
too, and the next change starts it again. Once it has ended, a tab that was
waiting says that nobody else is editing and offers **Continue editing**. If the
other person finishes while you are opening the document, or while you are on
another screen of Web Studio, it opens for you by itself, with the newest saved
draft. On a page or menu your own second tab has to take over too. Images and
page forms count all your tabs as one, so there only a save from an older
version is refused.

If a Delete gets no answer within 30 seconds, Web Studio says that it doesn’t
know yet whether the page, menu, image or page form was deleted. Unsaved text
stays in the form and still counts as unsaved. Check the connection, then try
again. If it is gone, the notice says so: copy what you want to keep, then
reload. **Delete image** first asks who is editing the image. If it gets no
answer, it deletes nothing and says so.

Choose **Compare changes** to check **Started from**, **Current draft** and
**Your unsaved work**, also after a conflicting save. An image or page form
shows only your unsaved work. Copy what you want to keep before you reload. If
somebody saved a newer version while you still have unsaved text, taking over
waits until you have reloaded.

Open **Menu history** on a saved menu or the versions list on a page. Compare
the earlier version with the current draft, then choose **Restore as a new
draft**. Save local edits first. Restore repeats validation and keeps the
previous draft in history. Visitors see the same live release until you publish.

Apply the additive Payload migration `20270101_093732_menu_history` before
deploying the menu editor. Existing menus acquire their first checkpoint when
edited or taken over. Older servers do not record these checkpoints. Roll
forward if any exist. The down migration refuses to discard them.

After a save, cleanup can trim more than 120 ordinary versions back to 100
in bounded batches. It keeps the current draft, live and recently published
sources and recent conflict and takeover checkpoints. If membership or
publication information is unavailable, cleanup waits for a later save.

### Did my page get saved?

If Web Studio could not confirm a new page or menu, keep the same form open
in the same organization. Before retrying a menu creation, **check Menus
first** if the original attempt was at least 30 days ago or if the app
rolled back to a release from 28 December 2026 or earlier. Those releases
have no save receipts. Without the original receipt or support for checking it,
a retry can’t bring back the first answer. A release that knows main and footer
menus refuses a second one of the same kind, so open the menu that is there
instead of submitting the form again. An older release can save a second menu,
so there the check in Menus is the only protection.

For a recent save on a version that supports receipts, check the connection
and choose **Try again**. Web Studio checks the original request first.
If the form has closed, look in Pages or Menus for the title and check the
latest saved time before starting again. A later edit or deletion can
explain why the original change is no longer visible.

A save receipt records that one request committed for that editor and
organization. It holds a fingerprint of the request, the document ID and
the saved time, never the text. Publication has a separate confirmation.
A missing receipt alone cannot tell you whether a save failed. Older tabs
and ordinary edits can still submit without a key.

Each insert into `cms.save_receipts` triggers cleanup of up to 50 eligible
receipts across all organizations, oldest first, skipping locked rows.
Receipts become eligible when they are older than 30 days for creates or
two days for updates and restores. They can remain longer, including
indefinitely if no new receipts arrive.

Web Studio uses these rows for retries. Keep receipt keys and fingerprints
out of website content exports. For [organization offboarding](../../adr/0245-unified-supporter-portal-and-production-saas-readiness-seams.md),
account for the organization's remaining rows in the final deletion checks
after retention requirements are met. Routine cleanup cannot certify that
deletion. The scope of the separate closed-organization export for these
receipts is still undecided.

**28 December 2026 · #1347.** Receipt keys include the language (English,
`en`, only). The general page kind called `general_page` in the issue is
stored as `standard`. The page address is its slug.

### Where does my menu appear?

Each website has a Main menu at the top and a Footer menu at the bottom.
Existing menus are main menus. Open the existing menu to change it. Publish
each menu separately, or choose one to publish with a page. Publishing one
leaves the other in place. A group holds up to eight links. One link at the
top of the main menu can appear as a button. The footer shows its columns in
the saved order: each group is a column, and links next to each other share one.

On a saved page, **Where visitors find this page** shows the menu, group and
label of each link to the page, such as Main menu › About us › Our team. If
visitors see something different from the draft, the card shows **Live** and
**Draft** separately. If the live menu or a web address in the draft can’t be
checked, the card says so and still shows the links it found. **Show in the
menu** takes you to an existing link, also when its web address was typed.
**Add to a menu** opens the menu with a new link. Save the menu to keep the
change. **Back to** the page, above the menu items, returns you to the same
place on the card. If the menu is full, can’t be checked or was saved by
somebody else, nothing is added and the menu says why.

In the menu, each page link shows the page’s current title and full address. If
visitors don’t get the link, the menu and the card say why and what to do next.
Renaming the page leaves the menu label alone.
Choose **Use the page’s title** to copy the latest title.

Use the arrows to move an item, or move a link into or out of a group. When
removing a group, choose whether to keep its links. **Undo removal** brings
the group back. Save before publishing.

When you take down a page or change it to Shared by link, visitors stop
seeing links to it in either menu. A group disappears when it has no links
left. Publishing the page as Listed brings the links back. Choose a page
directly so its link follows the page when its address changes. If the page
was deleted, choose a new destination or remove that link before publishing.

### Did my page get published?

If a reply goes missing, Web Studio can retry the same confirmation up to three times before checking the result. In the dialog, **Try again** sends the same choice. After you close the dialog, **Check again** only checks the result. Reloading the editor in the same tab also checks once if Web Studio could save the question for this publisher. The tab keeps no page text or withdrawal reason.

- **Published** means the release, media uses, published version and audit entry were committed together. A later publication or withdrawal can change what visitors see. Check the page and its menu separately.
- **Withdrawn** confirms the withdrawal of that particular version. A later version stays published.
- If the published version changed while you were deciding, review it and the latest save before confirming again. An expired, unfinished confirmation also needs a fresh decision.
- If every reply says the server is busy, the attempt is over. You can use **Publish now** or **Withdraw now** again.
- If Web Studio cannot confirm the result, check your connection and choose **Check again** outside the dialog. A publish or withdrawal can take up to five minutes from the last submission to appear. If your access changed, reload the same tab after you regain access.
- While you wait, you can still choose **Withdraw** for a live page or menu. Review the version and enter a new reason. Web Studio checks that version before withdrawing it. If the reply goes missing, **Check again** now checks this withdrawal.

Support can check the website, document, language, approximate time and confirmation key with the original publisher. The read-only `POST /web-studio/api/web-studio/publish-result` checks current publishing rights. It takes `siteId` and `requestKey`. For a withdrawal, use the expected release ID as the key and set `withdrawal` to true. A missing result means no completed action was found for this publisher. Check again after five minutes from the latest submission. A 503 from the result check leaves the question open. Compare the returned release IDs with the current published versions and the publication or withdrawal audit entry. Keep names, page text and withdrawal reasons out of support logs.

### Phase 22 D17 certification note

Do not treat a project page's `fundId`, a fund-backed New page result, copied source
text, Payload relationship success, a public serializer field, or an
application-level duplicate precheck as Page Subject authority. D17 requires an
operational, same-scope, typed and immutable-versioned binding to one certified
source, release-time source/Phase 10 reproof, and an opaque Payload Page
reference. The setup and tests must keep subject, Giving, progress,
contributors, reach/release, and lifecycle separate; a released subject is
never changed in place.

### Phase 22 D18 runtime-composition certification note

Do not treat a Payload published read, cache tag, revalidation request,
deployment, or provider acceptance as current Public Ministry serving truth.
Phase 5 executes runtime/cache mechanics; Phase 22 owns current-serving
admission and adverse-first controlled-surface convergence. Certification must
prove that no Asym-controlled response bypasses the current-serving evaluation
and that no cache or effect path becomes a second public authority. See
[ADR-0135](../../adr/0135-release-bound-public-ministry-runtime-composition.md).

### Phase 22 D19 Ministry Assignment certification note

Do not certify `missionaryId`, a Payload relationship, one visible spouse name,
a shared login, a household edge, a page contributor, a Designation, or a
Support Assignment participant as the Missionary Page subject or as support
access. Prove one exact same-scope Ministry Assignment, non-overlapping
effective-dated Party memberships, separately current display/contributor
assignments, and—only when enabled—one prospective Phase-21-owned Support
Binding. For each support reader, prove the current Phase 12 purpose, target,
module, field, ISO-currency, history-floor, and authorization epoch; revoke
deny-first; expose no raw table or financial Realtime stream; and verify
cross-tenant, cross-entity, cross-assignment, stale-session, service-role,
concurrency, and performance cases. The **People & access** review must state
literal consequences and may never hide an implicit spouse/team grant.

### Phase 22 D20 semantic-catalog certification note

Do not certify the generic block builder, template copy, `pageType`, free CTA
URL, Payload validation, or preview/public serializer agreement as a Page Family
Semantic Catalog. Prove both code-owned family catalogs, finite role and zone
identities, tenant-profile compatibility, fail-closed unknown semantics, and a
D2 release manifest that pins every required generation. Invalid successor
input must preserve the last certified release and expose an owner-actionable
editor exception rather than silently dropping a block.

### Phase 22 D21 complete-surface adoption certification note

Do not treat a Payload publish, successful shadow render, cache warm,
deployment, or provider response as public-reader authority. Certification must
prove: the smallest complete host/locale/shared-
artifact dependency closure; an immutable successor plan and complete one-
disposition manifest; private side-effect-dark full-surface shadowing distinct
from D10 human preview; exact Phase 12 adoption authority; precomputed digest/
epoch reproof inside one CAS; an atomic local receipt plus D18 outbox cause;
old-code fail-closed behavior; and no raw Payload, mock `/workers`, old cache, or
legacy reader after cutover. No editor or deployment rollback may reverse the
D21 authority head or bypass D1-D20 owners. See
[ADR-0138](../../adr/0138-complete-public-ministry-surface-authority-cutover.md).

### Phase 22 D22 Public Pages operations certification note

Do not certify Payload list membership or `_status`, the public directory, or
generic Mission Control **Needs attention** and task state as D22 cause,
action, resolution, or Page health authority. Prove one private, rebuildable,
permission-filtered projection with exactly **To review**, **Needs attention**,
and **All pages** views; complete cause-to-impact coverage; deterministic
deduplication; and authorization before rows, counts, search, cache, or
notifications become observable. Every enabled action must reauthorize and
route to the applicable current source-owner command. Prove that owner resolution
alone clears or reopens impacts and that completing, dismissing, deleting, or
failing an optional shared task closes nothing.

### Phase 22 D23 Public Page setup/settings certification note

Do not certify mutable `org-settings`, Payload preferences or collection
defaults, tenant-only browser selection, or toast-reported saves as D23 truth.
Prove one private, complete-scope, permission-filtered disposable projection;
distinct organization-choice, built-in, safe-fallback, creation-seed, Off,
unavailable, partial, unknown, and not-applicable states; and authorization
before labels, rows, options, counts, history, preview, deep links, or caches.
Every enabled Change action must reauthorize and invoke exactly one owner command
with immutable successor, idempotency, CAS, ambiguous-outcome inspection, and
authoritative readback. Prove D23 failure cannot block public serving and that
no operation can activate D21, clear D22 work, publish, expose a credential, or
change per-Page truth.

### Phase 22 D24 Staff-authored Page Revision certification note

Do not certify broad tenant/Payload roles, locks, autosave/version history,
`_status`, restore, Publish/Unpublish, API access, or the current coarse audit
hook as D24 authority. Prove independent edit/review/release capabilities,
complete same-scope actor/predecessor/content-source evidence, D3/D20 target
enforcement, current authorization and safety reproof, expected-head CAS,
idempotency, authoritative readback, ambiguous-outcome inspection, and orphan
reconciliation. Test concurrent editors, stale tabs, revocation, active and
submitted contributor supersession, `Use as starting point`, retention pins,
unknown legacy attribution, tenant isolation, and negative review/release/public
effects. Actor-context Payload calls must set `overrideAccess: false` and
`overrideLock: false`, while remaining subordinate to the product command.

### Phase 22 D25 Derived actionability and recovery certification note

Do not certify Payload autosave age, locks, `_status`, version history/caps,
restore, trash, audit hooks, browser storage, or retained bytes as current
actionability, recovery, access, or retention authority. Prove that the finite
server resolver derives each action from exact current D1-D24 owner heads and
that the owning command independently re-proves at commit. Verify zero D25
operational status/queue/content/per-autosave event/expiry-scan persistence.

Against the exact installed Payload prerelease, certify one coalesced recovery
buffer for the exact Page and locale: two-second trailing dirty debounce,
15-second maximum wait, explicit **Save draft**, safe navigation/handoff flush,
digest no-op suppression, one in-flight write per generation, late-write
fencing, and no semantic-head or candidate advancement. Prove deliberate
semantic sealing before reference, blind native pruning disabled, D24-only
reference-safe scratch cleanup, ambiguity-preserving quarantine, and negative
review/release/public/notification effects. Test stale and losing tabs,
concurrent editors, revoked access, old submitted candidates, changed catalogs/
media/subjects/safety, same-scope reuse, cross-scope denial, save ambiguity,
orphan cleanup races, mobile recovery comparison, and accessible quiet status.

### Phase 22 D26 Public Content Sharing Attestation certification note

Do not certify upload completion, D9 sanitization, terms, Payload roles,
autosave, `_status`, or native publish as permission evidence. Prove that the
existing D4/D5 final action visibly carries the correct code-owned sentence and
atomically freezes the exact candidate plus statement version, actual actor,
server time, complete scope, normalized digest, and action. Verify unchanged
staff approval creates no second attestation, while a material D24 successor
requires its own actual-actor action.

Test every client, service, import, clone, translation, restore, native publish,
and ambiguous-retry path for bypass and inheritance denial; prove tenant and
scope isolation, CAS concurrency, legacy **not captured** classification,
current Phase 10 override, D9/D2/D11/D18 containment, content-free diagnostics,
and no public-render lookup or D26 table. Complete mobile, keyboard,
screen-reader, reflow, localization, forced-colors, and no-extra-step usability
proof before certification.

### Phase 22 UI-quality evidence

For any Phase 22 implementation slice that changes `packages/ui`, review the
advisory Shadscan report on the slice's pull request and triage each new
failing rule as the [Shadscan guide](shadscan.md) describes: repair a confirmed
defect with a behavior test or track it as an issue. Record the exact changed
paths in the release evidence manifest. The score is advisory and never
accessibility, browser, performance, or public-safety certification.
