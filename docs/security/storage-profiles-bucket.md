# `profiles` storage bucket contract

The `profiles` bucket holds avatar and cover photos. Migration
`supabase/migrations/20261027100000_profiles_bucket_owner_folders.sql` (#2406,
folds in #2417) scopes writes to the owner's folder, limits object reads
through the API to the owner, and sets size and type limits. Rollback:
`supabase/migrations/rollback_20261027100000_profiles_bucket_owner_folders.sql`.

## Key layout

```
{avatars|covers}/{tenantId}/{userId}/{rest}
```

- `avatars` or `covers` is the purpose.
- `tenantId` is the tenant of the membership row the request resolved
  (`ctx.tenantId` from `getAuthContext`, since WP2b's first release, AL-2675),
  and the policies accept it only where the caller holds a live membership.
  Before that release it was the caller's `profiles.tenant_id`, with
  `DEMO_TENANT_ID` for a `super_admin` whose `tenant_id` was NULL.
- `userId` is `auth.uid()` (`ctx.userId`).
- `rest` is non-empty. The upload route (`POST /api/upload/image`, #2308)
  writes `{uuid}.{ext}` with `upsert: false`.

## Policies on `storage.objects`

Exactly four policies cover the bucket. All are `TO authenticated`; `anon`
has none.

As they stand since the second release of WP2b (below). "A live tenant" is
one where the caller holds a live membership row, through
`authz.caller_tenant_ids()`.

| Policy                         | Command | Rule                                                                                                                                                          |
| ------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profiles owner folder insert` | INSERT  | WITH CHECK: the name is `{avatars\|covers}/{a live tenant}/{auth.uid()}/{non-empty rest}`                                                                     |
| `profiles owner folder update` | UPDATE  | USING and WITH CHECK: `owner = auth.uid()`, and the name is `{avatars\|covers}/{a live tenant}/{auth.uid()}/{non-empty rest}`, before the update and after it |
| `profiles owner select`        | SELECT  | USING: `owner = auth.uid()`, and the name is `{avatars\|covers}/{a live tenant}/...`                                                                          |
| `Owner delete profiles`        | DELETE  | USING: `owner = auth.uid()`, and the name is `{avatars\|covers}/{a live tenant}/...`                                                                          |

- The folder check splits the name with `string_to_array(name, '/')`, not
  `storage.foldername()`, and wraps `auth.uid()` as `(SELECT auth.uid())`.
- Uploading a new object needs INSERT only. Storage API `remove` and `move`
  need SELECT on the owner's own rows, which `profiles owner select` gives.
- An owned object outside the layout (a legacy path) stays where it is;
  historically its public URL served it while the bucket was `public = true`,
  but since Media Purge PR 2b (`20270133010000`) closed `profiles` to
  `public = false`, unauthenticated public URLs are rejected. Signed-in
  `profiles owner select` and `Owner delete profiles` still admit an owned
  legacy key when `owner = auth.uid()`, the purpose segment (`avatars` or
  `covers`), and a live tenant segment match (even without the user segment or
  a fourth segment), while `UPDATE` requires the full four-segment layout and
  all cross-owner and cross-tenant Storage API access remains blocked.
- Historically (under `#2406` and WP2b) the bucket stayed `public = true`, so
  public object URLs were served without any SELECT policy to anyone holding
  the URL. Since Media Purge PR 2b (`20270133010000`), `profiles` has
  `public = false`: public `/storage/v1/object/public/profiles/...` and
  `/storage/v1/render/image/public/profiles/...` requests are rejected, and
  reads go through authenticated owner-folder Storage RLS or the custody
  `/api/media/<id>` proxy. Listing, signed URLs and downloads through the API
  go through RLS.
- Direct browser uploads (the dormant `useBackendProcessing={false}` branch
  of `ImageUpload`) must use this layout and `upsert: false`.
- Until the second release of WP2b the two folder policies read
  `profiles.tenant_id`, which put them in the sanctioned reader set of
  `docs/security/identity-person-anchor.md` (#2267). No policy reads it now.

**Since the second release of WP2b (AL-2675,
`20261119135300_request_tenant_policies.sql`).** All four policies test a
live membership of the caller in the tenant the path names, through
`authz.caller_tenant_ids()`, which takes no assignment because Storage cannot
carry the request headers (plan 5.2; activation review Q10). The `tenantId`
segment is any tenant where the caller holds a live row, so a person with two
memberships, or two rows in one tenant, uploads in each. The reads and deletes
also require the `avatars|covers/{tenantId}` layout: a person whose membership
in a tenant has ended no longer reads or deletes their images in that tenant's
folder through the API, and an object outside the layout is reachable only by
the server. While the bucket remained `public = true` in WP2b, ending a
membership did not withdraw a public URL; Media Purge PR 2b (`20270133010000`)
closed that gap by flipping `profiles` to `public = false`. No policy reads
`profiles.tenant_id` any more, and the `super_admin` fallback to the demo
tenant is gone: WP2a gave such a profile a staff row in its tenant.

**Since Media Purge PR 2b (AL-2678,
`20270133010000_media_purge_2b_close_public_buckets.sql`).** After an
automatic fail-closed 7-table legacy URL preflight check and a strict
`storage.objects` `pg_policies` safety guard, `profiles` is set to
`public = false`. Existing `storage.objects` rows, bucket limits (`5242880`
bytes and the four image types), and all four authenticated owner-folder
policies stay intact; reads now require either authenticated owner-folder
Storage access or the `/api/media/<id>` custody proxy. Earlier historical
migration behavior (`public = true` at `#2406` and WP2b) is preserved only
when replaying up to those historical migrations.

## Bucket limits

| Column               | Value                                                |
| -------------------- | ---------------------------------------------------- |
| `file_size_limit`    | `5242880` (5 MB, the upload route's cap)             |
| `allowed_mime_types` | `image/jpeg`, `image/png`, `image/webp`, `image/gif` |

Storage enforces these on upload. If the route's cap changes, change the
bucket limit in the same PR.

### Recorded prior limits

Before changing the limits, the migration copies the bucket's previous
`file_size_limit` and `allowed_mime_types` into
`private.storage_bucket_limits_20261027100000` (`bucket_id`,
`file_size_limit`, `allowed_mime_types`, `recorded_at`). The first record is
kept if the migration runs again. `ALL` is revoked from `PUBLIC`, `anon`,
`authenticated` and `service_role`, and nothing is granted, so no API role
can read it. The rollback restores these values and drops the table.

## Profile image URL rule

`PATCH /api/profile` (`avatarUrl`, `coverUrl`) and `PATCH /api/donor/portal`
(`avatarUrl`) accept a value only when it is:

- `null`, which clears the field;
- equal to the currently stored value, which is accepted and not rewritten;
- exactly `{origin}/storage/v1/object/public/profiles/{purpose}/{tenantId}/{userId}/{rest}`,
  where `origin` is the origin of `NEXT_PUBLIC_SUPABASE_URL`, `purpose` is
  `avatars` for `avatarUrl` and `covers` for `coverUrl`, `tenantId` is
  `ctx.tenantId` and `userId` is `ctx.userId`.

Comparisons are exact strings. The URL must be canonical, with no query,
fragment, credentials, `.` or `..` segments (raw or percent-encoded), encoded
`/` or empty segments. Anything else returns 400 `{ error }` and writes
nothing. With `NEXT_PUBLIC_SUPABASE_URL` unset, a new non-null URL returns 503. The validator is `packages/api/src/profile/image-url.ts`; it runs before
any write.

## Pre-deploy listing

Before the migration is applied to a hosted environment, the factory runs a
read-only listing of `profiles` objects (`name`, `metadata->>'mimetype'`,
`(metadata->>'size')::bigint`) that are outside the layout
(`name !~ '^(avatars|covers)/[^/]+/[^/]+/.+'`), not one of the four types,
or over 5242880 bytes, plus the bucket's current limits and policy list. The
result goes in the factory handoff note, not in the repository. Nothing is
moved or deleted; any cleanup is a separate, owner-approved step.

## Deploy

- The migration depends only on `20250101000000_init_schema.sql` and creates
  the `private` schema if it is missing.
- Either order works with the upload route: its keys pass the new INSERT
  policy, and its upload needs no SELECT.
- `NEXT_PUBLIC_SUPABASE_URL` in each app must equal the URL storage public
  links are built from.
- Historically for `#2406` (before `20270133010000` set `public = false`),
  deploy checks verified signed-out public URL reads (`200`); after Media Purge
  PR 2b, signed-out `/storage/v1/object/public/profiles/...` requests must be
  rejected (`400`/`404`) while authenticated owner reads and `/api/media/<id>`
  custody reads succeed (`200`).

## Rollback

The rollback file drops the three new policies, recreates
`Public read profiles`, `Authenticated upload profiles` and
`Owner update profiles` exactly as init_schema defines them, sets both limit
columns back to the recorded values, and drops the record table, all in one
transaction. If the recorded row is missing it raises and changes nothing; it
never sets the limits to NULL by default. Because it restores the earlier
upload and read policies, apply it only together with reverting the app
commit. If the recorded values differ from the factory's pre-deploy listing,
restore the listed values.
