# Publication firewall

One function decides what the public and outside parties may see of a worker:
`toPublicProjection` in `packages/api/src/projection/public-firewall.ts`.
It implements part of rulings A1, A4, A6 and A8 of the
[Phase 10 PRD](../prds/sitestacker-parity/phase-10-sensitive-data-safety.md)
(WP14, AL-2687).

## What it returns

| Worker                                                | Name shown                                      | Story, photo, country, place | Reach ceiling |
| ----------------------------------------------------- | ----------------------------------------------- | ---------------------------- | ------------- |
| `do_not_publish` is anything but `false`              | none                                            | none                         | `not_public`  |
| `restricted`, `high_risk`, or a missing/unknown level | the alias, if it does not repeat the legal name | none                         | `link_only`   |
| `standard`, `sensitive`                               | the alias, the public name or the display name  | as supplied                  | `listed`      |

- The result is built field by field, so a locked-room value in the input (legal
  name, real country, precise location, real photo) never reaches the output.
- A protected worker's name comes from `public_alias` or `public_name`, never
  from `display_name`, which may be the name staff know the person by.
- A protected worker's story (`bio`) is never returned, whether or not a legal
  name was supplied. `private.approved_worker_profile` has the same rule: it
  returns a story for `standard` and `sensitive` workers only.
- Field policies for the `public` surface can be passed in. The stricter of the
  policy and the level wins.
- `toPublicFundProjection` does the same for a fund's name, slug and statement
  descriptor. The fallback name is "Project". A slug or descriptor of a
  protected worker's fund is kept only when the legal name was supplied and
  does not appear in it.
- `assertNoRestrictedLegalNameLeak` throws when public text contains a protected
  worker's legal name, or when that name was not supplied to check against.

### How a name is matched

The match is at least as strict as `private.fold_name_for_screening` and
`private.alias_repeats_name`:

- Invisible and control characters are removed, accents are stripped, case is
  folded, and letters that do not decompose become plain ones (`ß` to `ss`, `ø`
  to `o`, `ł` to `l`, `æ` to `ae`, `œ` to `oe`, `đ` and `ð` to `d`). `þ` is read both
  as `th` and as `t`, which is what SQL uses. An invisible character is also
  read as a space.
- An alias is refused when it equals the legal name, when all the words of one
  are among the words of the other (a one-word alias may share a word with a
  longer legal name, as in SQL), or when a word is two or more parts of the legal
  name run together.
- A fund slug, a statement descriptor and the text given to
  `assertNoRestrictedLegalNameLeak` are also refused when they hold a part of the
  legal name that the alias does not share: three letters or more as a whole
  word, four or more inside a longer word, or two parts side by side.

Limits:

- Look-alike letters from another script are not matched. A Cyrillic `а` or `о`
  in a Latin name reads as a different letter, here and in SQL.
- Other spellings are not matched: `Mueller` for `Müller`, a transliteration, a
  nickname or a cut-off name.
- A part of three letters or fewer inside a longer word is found only next to
  another part of the name.
- Common letter runs can match by chance (`Ross` in `across`). The text is then
  withheld or refused.

### Loaders that do not hold the legal name

`loadWorkerReceiptNames` and `loadFundPublicNames` in
`packages/api/src/admin/contribution-operations/worker-public-names.ts` do not
read the legal name, because it stays in the locked room. The firewall therefore
cannot compare the alias with it. They rely on the database: the alias checks on
`parties` and `private.party_restricted` refuse a protected worker's alias for
which `private.alias_repeats_name` is true. The firewall still applies the level
and the flag, returns no story, and withholds the slug and the descriptor.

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

`packages/lib/locked-room.ts` lists the locked-room fields, and the lint uses the
same list. A key matches when any part of it, split at dots, colons, slashes and
brackets, contains a locked-room name: `workerLegalName`, `legal_name[0]` and
`party.legal_name.0` all match. The donor and issuer legal names on a tax receipt
do not.

The Sentry hooks replace the values of those keys with `[Filtered]` in events,
breadcrumbs, transactions and spans. Use `redactLockedRoomTelemetry(value)` for
logs and support payloads. It returns a redacted copy and does not write to the
source:

- It covers maps, sets, errors, inherited properties, and what getters and
  `toJSON` return. A getter under a locked-room key is not called.
- Dates and patterns are copied. Binary data is passed through as it is.
- Class instances become plain objects, errors become `Error` with the same name,
  message and stack, and DOM nodes and other event targets become their type
  name.
- What cannot be read, and everything after 50,000 objects, becomes `[Filtered]`.

Both match keys, not names inside free text, and not a field name held as a value
(`["legal_name", "..."]`).

## The lint

`bun run verify:publication-firewall` reads the syntax tree of every file on a
public or external path (`PUBLIC_EGRESS_PATH_PATTERNS` in
`scripts/verify/publication-firewall-sole-entry.mjs`) and of every module those
files import, directly or through other modules. It fails when one of them:

- reaches `party_restricted`, `reveal_worker_identity` or
  `read_party_restricted`;
- names a locked-room field, other than the donor and issuer legal names on a
  tax receipt;
- reads `security_level` or `do_not_publish` other than to select it, parse it
  or pass it to the firewall. This includes a computed key held in a constant and
  a column selected under another name;
- uses a helper from `security-level.ts` in place of the firewall;
- declares its own `toPublicProjection`, or another firewall function;
- selects every column: of any table on a public path, of `parties` elsewhere.

`packages/api/src/projection/` may decide on the safety facts and is held to the
first rule only. `packages/lib/locked-room.ts` is exempt because it is the list of
names. `OTHER_LEGAL_NAME_FILES` names the modules whose `legal_name` belongs to
an organization or a donor; the other locked-room fields stay forbidden there.

The lint reads text, not running code. It cannot see:

- a key or column list that is built at run time, held in a `let` or an object,
  or imported from another module;
- a table name that is not a constant, when a module off the public paths selects
  every column of it;
- a whole row passed on or returned without naming a safety fact;
- an import whose path is not a literal.

Add a pattern when a new public or external path is created. The lint cannot
see a path that no pattern covers.

## What SQL decides

Some public reads get a name that the database already resolved and receive no
level with it: the worker and project frames, the public fund list, the donor
portal's `worker_public_name` and posted receipt lines. Their rule lives in the
SQL functions. They cannot pass through `toPublicProjection` until those
functions return the level and the flag.
