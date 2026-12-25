# Editor image storage contract

The `document-uploads` bucket holds images inserted in the rich-text editor.
Migration `supabase/migrations/20261028100000_editor_image_storage.sql`
(#2407, PR a) scopes writes to the owner's folder, limits object reads through
the API to the owner, and sets size and type limits. Rollback:
`supabase/migrations/rollback_20261028100000_editor_image_storage.sql`.

## Upload route

The Mission Control care editor posts `FormData { file, purpose }` with its session bearer to
`POST /api/upload/editor-image`. The handler in `packages/api/src/upload/editor-image.ts`
accepts `care-thread` and `care-note` from staff. Other purposes return 400.
Missionary updates use `/api/updates/media/start` and `/api/updates/media/finalize`.

- The file must be JPEG, PNG, WebP or GIF with matching leading bytes (415)
  and at most 5242880 bytes, checked on the declared and streamed body (413).
- Historically (under `#2407` PR a), the route uploaded to `document-uploads`
  with the caller's bearer client (never the service role) and `upsert: false`,
  answering 201 `{ url, path }` with the public URL (with a generic 502 on
  storage errors).
- Since WP4b (`20270128010000`), care images (`care-thread` and `care-note`)
  upload into private media custody and serve through `/api/media/<id>`. Since
  Media Purge PR 2b (`20270133010000`), `document-uploads` is closed with
  `public = false`.

## Key layout

```
editor/{tenantId}/{userId}/{uuid}.{ext}
```

- `tenantId` is the tenant of the membership row the request resolved
  (`ctx.tenantId` from `getAuthContext`, since WP2b's first release, AL-2675),
  and the policies accept it only where the caller holds a live membership.
  Before that release it was the caller's `profiles.tenant_id`, with
  `DEMO_TENANT_ID` for a `super_admin` whose `tenant_id` was NULL.
- `userId` is `auth.uid()` (`ctx.userId`); `ext` comes from the detected type.
- Nothing in the key comes from client text.

## Policies on `storage.objects`

Exactly four policies cover the bucket. All are `TO authenticated`; `anon`
has none.

As they stand since AL-2671 (below). "A live tenant" is one where the caller
holds a live membership row, through `authz.caller_tenant_ids()`. "A Member
Care tenant" is one where the caller holds a live `member_care` staff row under
a current staff session, through `authz.caller_member_care_tenant_ids()`.

| Policy                              | Command | Rule                                                                                                                                                      |
| ----------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `editor images owner folder insert` | INSERT  | WITH CHECK: the name is `editor/{a Member Care tenant}/{auth.uid()}/{non-empty rest}`                                                                     |
| `editor images owner folder update` | UPDATE  | USING and WITH CHECK: `owner = auth.uid()`, and the name is `editor/{a Member Care tenant}/{auth.uid()}/{non-empty rest}`, before the update and after it |
| `editor images owner select`        | SELECT  | USING: `owner = auth.uid()`, and the name is `editor/{a live tenant}/...`                                                                                 |
| `Owner delete document-uploads`     | DELETE  | USING: `owner = auth.uid()`, and the name is `editor/{a live tenant}/...`                                                                                 |

- The folder check splits the name with `string_to_array(name, '/')` and
  wraps `auth.uid()` as `(SELECT auth.uid())`; it never casts a segment.
- Objects already at `editor/<random>-<timestamp>.<ext>` stay where they are;
  historically their public URLs served them while the bucket was
  `public = true`, but since Media Purge PR 2b (`20270133010000`) set
  `document-uploads` to `public = false`, unauthenticated public URLs are
  rejected. Because they are outside the owner-folder layout, no signed-in user
  can read, update, move or delete them through the Storage API; only the
  server can.
- Historically (under `#2407` PR a and WP2b) the bucket stayed `public = true`,
  so public object URLs were served without any SELECT policy to anyone holding
  the URL. Since Media Purge PR 2b (`20270133010000`), `document-uploads` has
  `public = false`: public `/storage/v1/object/public/document-uploads/...` and
  `/storage/v1/render/image/public/document-uploads/...` requests are rejected,
  and reads go through authenticated owner-folder Storage RLS or the custody
  `/api/media/<id>` proxy. Listing, signed URLs and downloads through the API
  go through RLS.
- Until the second release of WP2b the two folder policies read
  `profiles.tenant_id`, which put them in the sanctioned reader set of
  `docs/security/identity-person-anchor.md` (#2267). No policy reads it now.

**Since the second release of WP2b (AL-2675,
`20261119135300_request_tenant_policies.sql`).** The upload, replace, read and
delete policies of the editor images all test a live membership of the caller
in the tenant the `editor/{tenantId}/...` path names, through
`authz.caller_tenant_ids()`, with no assignment, because Storage cannot carry
the request headers (plan 5.2; activation review Q10). A person with two
memberships, or two rows in one tenant, uploads in each; a person whose
membership has ended no longer reads or deletes their images in that tenant's
folder through the API. While the bucket remained `public = true` in WP2b,
ending a membership did not withdraw a public URL; Media Purge PR 2b
(`20270133010000`) closed that gap by flipping `document-uploads` to
`public = false`. Reads and deletes now require the owner-folder layout, so
the legacy `editor/<random>-<timestamp>.<ext>` objects above are reachable
through the API only by the server (the coordinator's no-legacy ruling). No
policy reads `profiles.tenant_id` any more.

**Since Media Purge PR 2b (AL-2678,
`20270133010000_media_purge_2b_close_public_buckets.sql`).** After an
automatic fail-closed 7-table legacy URL preflight check and a strict
`storage.objects` `pg_policies` safety guard, `document-uploads` is set to
`public = false`. Existing `storage.objects` rows, bucket limits (`5242880`
bytes and the four image types), and all four authenticated owner-folder
policies stay intact; reads now require either authenticated owner-folder
Storage access or the `/api/media/<id>` custody proxy. Earlier historical
migration behavior (`public = true` at `#2407` PR a and WP2b) is preserved
only when replaying up to those historical migrations.

**Since AL-2671 (`20270250030000_al2671_editor_images_care_only.sql`).** The
two write policies admit only the class that reaches the uploading editor.
The editor is mounted on Mission Control's care screens, and its route admits
only the `care.access` capability, which only the `member_care` staff role
carries (a tenant administrator gets it only with that staff role). Since
WP4b the route stores the image in `cms-media` through a signed upload the
server issues with its own key, so no build writes `document-uploads/editor/`
with a signed-in token; the policies match the route all the same. Their
tenant segment stays bound to `authz.caller_tenant_ids()`, as the catalog
gate requires of every request-role Storage policy, and must also be among
`authz.caller_member_care_tenant_ids()`, which mirrors it and also requires a
live `member_care` staff row and a current staff session. A donor, a missionary and staff of
every other role are refused (`42501`); another organization's folder and
another member's folder stay refused. The read and delete policies are
unchanged, so an owner still reads and deletes their own earlier uploads.
Rollback: `supabase/migrations/rollback_20270250030000_al2671_editor_images_care_only.sql`
restores `authz.caller_tenant_ids()` in both write policies and drops the
helper. The real-stack suite is
`tests/unit/acceptance/issue-2671/editor-images-care-only.realstack.acceptance.test.ts`.

## Bucket limits

| Column               | Value                                                |
| -------------------- | ---------------------------------------------------- |
| `file_size_limit`    | `5242880` (5 MB, the upload route's cap)             |
| `allowed_mime_types` | `image/jpeg`, `image/png`, `image/webp`, `image/gif` |

### Recorded prior limits

Before changing the limits, the migration copies the bucket's previous values
into `private.storage_bucket_limits_20261028100000` (`bucket_id`,
`file_size_limit`, `allowed_mime_types`, `recorded_at`). The first record is
kept if the migration runs again. `ALL` is revoked from `PUBLIC`, `anon`,
`authenticated` and `service_role`, and nothing is granted.

## Pre-deploy listing

Only after the owner's go-ahead, the Samson workflow runs a read-only listing
of `document-uploads` objects outside the layout, not one of the four types, or
over 5242880 bytes; the bucket's current limits and policy list, flagging any
policy on this bucket that is not in the migrations (that goes back for
security sign-off before apply); and counts and row ids of care rows whose
content embeds this bucket's URLs. The result goes in Samson's handoff note,
not the repository. Nothing is moved, deleted or rewritten.

## Deploy

- The migration depends only on `20250101000000_init_schema.sql` and creates
  the `private` schema if it is missing.
- Apply the migration and deploy the apps together. Migration first: the old
  editor's direct uploads are refused until the apps deploy. Apps first: the
  new route works, but the old policies still allow direct uploads.
- Historically for `#2407` PR a (before WP4b `20270128010000` and Media Purge
  PR 2b `20270133010000`), deploy checks verified signed-out public URL reads
  (`200`); after `20270133010000`, signed-out
  `/storage/v1/object/public/document-uploads/...` requests must be rejected
  (`400`/`404`) while authenticated owner reads and `/api/media/<id>` custody
  reads succeed (`200`).

## Rollback

The rollback file drops the three new policies, recreates
`Public read document-uploads`, `Authenticated upload document-uploads` and
`Owner update document-uploads` exactly as init_schema defines them, sets both
limit columns back to the recorded values, and drops the record table, in one
transaction. If the recorded row is missing it raises and changes nothing; it
never sets the limits to NULL. It restores the earlier upload and read
policies, so apply it only together with reverting the app commit. If the
recorded values differ from the pre-deploy listing, restore the listed values.
