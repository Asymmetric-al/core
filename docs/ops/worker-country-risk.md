# Country risk and worker protection

AL-2687 (WP14), Phase 10 PRD A2 and A10. This describes the database commands, the handlers in `packages/api/src/admin/worker-country-risk/` and the routes under `/api/admin/worker-country-risk`. In Mission Control, the policy and its reviews are on **Workers > Country risk**. A worker's country and the lowering of a level are on that worker's page.

## What the organization decides

Each organization has its own policy: a level for each country that it lists. A country that is not listed raises nobody. Core ships no list, recommends no level, and calls no outside service.

An organization can do two things:

- **Set its own levels** (`set_country_risk`). Each entry is a country code and a level. An empty level clears the organization's own entry.
- **Adopt a list that Core offers** (`adopt_country_risk_seed`), by its exact version. A list that nobody adopted changes nobody. A newer version is never adopted by itself.

For one country, the organization's own entry counts first, and then the adopted entry. Each change is a new version. Older versions stay as they were.

Both commands need `safety.restrict_publication`, Security Clearance held through a role, a fresh sign-in, a reason, and the version that the person was looking at.

## What happens to workers

The countries that staff can choose are the 249 officially assigned ISO 3166-1 alpha-2 codes, written out as `COUNTRY_CODES` in `contract.ts`. They are not read from `Intl`, because Node, Bun and Safari give different answers and some accept retired codes. Codes that ISO has not assigned, such as `UK`, `XK` and the retired `YU`, `SU` and `AN`, are refused.

Staff record a country for each worker (`set_worker_country`, or `create_worker_in_country` for a new worker). Nobody has one until then. `read_country_risk` counts the workers without a country and the workers whose country is not listed.

| The worker                                                         | What the policy does                                                                              |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Nobody decided their level, and the country asks for more          | Raises them. Live pages and the approved profile come down in the same transaction.               |
| The same, but the level needs a public alias that they do not have | Makes them at least sensitive, hides them (a country hold), and opens an `alias_required` review. |
| Staff chose a level that is as safe or safer                       | Nothing.                                                                                          |
| Staff chose a level that is less safe                              | Keeps it, and opens a `manual_below_country` review.                                              |
| The policy raised them, and the country is now safer               | Keeps their level, and opens a `country_lowered` review.                                          |

Sent email, issued receipts and past exports are not taken back. Mission Control says so before staff save a policy, a country or a restriction, and the handlers return that notice whenever a worker was raised or hidden.

A country hold is a fact of its own, in `private.worker_countries.hold_level`, and not a reading of the open reviews. The column keeps the highest level that the policy asked for since the hold began. The hold ends in two ways only:

- The worker agrees, and staff record that with `lower_worker_protection` when they clear the do-not-publish.
- The worker has the level in `hold_level`. That level needs a public alias that the alias rule accepts. Do-not-publish stays on until staff clear it, and that then needs no agreement.

Another country, a lower or cleared country level, and a kept review do not end it. A do-not-publish that the policy did not set is no country hold, and staff clear it without an agreement. `worker_has_country_hold` answers yes or no to staff with `safety.restrict_publication`. It needs no Security Clearance, and it names neither the country nor the level. The worker page uses it to ask for the agreement.

## Lowering a worker

`lower_worker_protection` is the only way to lower a level, or to end a country hold. It needs `safety.restrict_publication`, Security Clearance held through a role, a fresh sign-in, the level that the person was looking at, a reason, the date on which the worker agreed, and where that agreement is recorded.

The record says what staff wrote down. It is not proof from the worker. Lowering restores no page and no profile. Emergency and requested access open one identity and give no right to change a policy, a country or a level.

To keep a level as it is, close the review with a note (`keep_country_risk_review`). An `alias_required` review closes only when the worker has an alias and reaches the country's level, or when they are lowered.

## Who can see a worker's country

The country is private. `read_worker_country` needs Security Clearance and a reason, and writes one row in `private.sensitive_read_audit`. The ordinary audit log and the reviews never name it. An erasure deletes the country and blanks the words that staff wrote about the worker.

`party_restricted.real_country` is separate free text. Core does not read a country code from it.

## Offering a list

A list is rows in `private.platform_country_risk_seed`, added by a migration after an owner ratified the content. Give each list a new `seed_version`. The database refuses a change to a list that exists.

## Release order

1. `20270357366946_al2687_country_risk.sql` adds tables and commands. It changes no existing command.
2. `20270357366947_al2687_country_risk_lowering.sql` makes `lift_worker_restriction` refuse a lowering without a recorded agreement. Release it together with the worker page that calls `lower_worker_protection`. On an older page, staff who lower a level or end a country hold get a general failure, and the worker stays protected.

To go back, run the two `rollback_` files in the opposite order. The first file's rollback refuses once a list, a policy, a worker's country, a review or an agreement is on record.
