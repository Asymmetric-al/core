# Publication firewall

One function decides what the public and outside parties may see of a worker:
`toPublicProjection` in `packages/api/src/projection/public-firewall.ts`.
It implements part of rulings A1, A4, A6 and A8 of the
[Phase 10 PRD](../prds/sitestacker-parity/phase-10-sensitive-data-safety.md)
(WP14, AL-2687).

## What it returns

| Worker                                                | Name shown                                     | Photo, country, place | Reach ceiling |
| ----------------------------------------------------- | ---------------------------------------------- | --------------------- | ------------- |
| `do_not_publish` is anything but `false`              | none                                           | none                  | `not_public`  |
| `restricted`, `high_risk`, or a missing/unknown level | the alias, if it does not give the legal name  | none                  | `link_only`   |
| `standard`, `sensitive`                               | the alias, the public name or the display name | as supplied           | `listed`      |

- The result is built field by field, so a locked-room value in the input (legal
  name, real country, precise location, real photo) never reaches the output.
- A protected worker's name comes from `public_alias` or `public_name`, never
  from `display_name`, which may be the name staff know the person by.
- Field policies for the `public` surface can be passed in. The stricter of the
  policy and the level wins.
- `toPublicFundProjection` does the same for a fund's name, slug and statement
  descriptor. The fallback name is "Project". A slug or descriptor of a
  protected worker's fund is kept only when the legal name was supplied and
  does not appear in it.
- `assertNoRestrictedLegalNameLeak` throws when public text contains a protected
  worker's legal name, or when that name was not supplied to check against.

`packages/api/src/projection/security-level.ts` holds the only order of the
levels. An unknown level ranks as `high_risk`.

## Security scope in the resolver

`resolveProjection` takes an optional `scope.security`: the worker's level, the
viewer's ceiling, the team relationship and the viewer's access (clearance or a
grant). It only removes fields or refuses the row. Access counts on Mission
Control alone, for the same person, tenant and record, and while it is live. A
malformed scope refuses the row. The tables behind clearance and grants do not
exist yet, so no caller supplies this scope today.

## Telemetry

`packages/lib/locked-room.ts` lists the locked-room fields. The Sentry hooks
replace those keys with `[Filtered]` in events, breadcrumbs, transactions and
spans. Use `redactLockedRoomTelemetry(value)` for logs and support payloads; it
returns a redacted copy. Both match keys, not names inside free text.

## The lint

`bun run verify:publication-firewall` reads the syntax tree of every file on a
public or external path (`PUBLIC_EGRESS_PATH_PATTERNS` in
`scripts/verify/publication-firewall-sole-entry.mjs`). It fails when such a file:

- reaches `party_restricted`, `reveal_worker_identity` or
  `read_party_restricted`, directly or through a module it imports (the list of key names in
  `packages/lib/locked-room.ts` is the one exemption);
- names a locked-room field, other than the donor and issuer legal names on a
  tax receipt;
- reads `security_level` or `do_not_publish` other than to select it, parse it
  or pass it to the firewall.

Add a pattern when a new public or external path is created. The lint cannot
see a path that no pattern covers.

## What SQL decides

Some public reads get a name that the database already resolved and receive no
level with it: the worker and project frames, the public fund list, the donor
portal's `worker_public_name` and posted receipt lines. Their rule lives in the
SQL functions. They cannot pass through `toPublicProjection` until those
functions return the level and the flag.
