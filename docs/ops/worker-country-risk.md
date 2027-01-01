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

Staff record a country for each worker (`set_worker_country`, or `create_worker_in_country` for a new worker). Nobody has one until then. `read_country_risk` counts the workers without a country and the workers whose country is not listed.

| The worker                                                         | What the policy does                                                                |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Nobody decided their level, and the country asks for more          | Raises them. Live pages and the approved profile come down in the same transaction. |
| The same, but the level needs a public alias that they do not have | Makes them at least sensitive, hides them, and opens an `alias_required` review.    |
| Staff chose a level that is as safe or safer                       | Nothing.                                                                            |
| Staff chose a level that is less safe                              | Keeps it, and opens a `manual_below_country` review.                                |
| The policy raised them, and the country is now safer               | Keeps their level, and opens a `country_lowered` review.                            |

Sent email, issued receipts and past exports are not taken back. The handlers return that notice whenever a worker was raised or hidden.

## Lowering a worker

`lower_worker_protection` is the only way to lower a level, or to end the hiding that a missing alias caused. It needs `safety.restrict_publication`, Security Clearance held through a role, a fresh sign-in, the level that the person was looking at, a reason, the date on which the worker agreed, and where that agreement is recorded.

The record says what staff wrote down. It is not proof from the worker. Lowering restores no page and no profile. Emergency and requested access open one identity and give no right to change a policy, a country or a level.

To keep a level as it is, close the review with a note (`keep_country_risk_review`). An `alias_required` review closes only when the worker has an alias and reaches the country's level, or when they are lowered.

## Who can see a worker's country

The country is private. `read_worker_country` needs Security Clearance and a reason, and writes one row in `private.sensitive_read_audit`. The ordinary audit log and the reviews never name it. An erasure deletes the country and blanks the words that staff wrote about the worker.

`party_restricted.real_country` is separate free text. Core does not read a country code from it.

## Offering a list

A list is rows in `private.platform_country_risk_seed`, added by a migration after an owner ratified the content. Give each list a new `seed_version`. The database refuses a change to a list that exists.

## Release order

1. `20270357366943_al2687_country_risk.sql` adds tables and commands. It changes no existing command.
2. `20270357366944_al2687_country_risk_lowering.sql` makes `lift_worker_restriction` refuse a lowering without a recorded agreement. Release it together with the worker page that calls `lower_worker_protection`. On an older page, staff who lower a level get a general failure, and the worker stays protected.

To go back, run the two `rollback_` files in the opposite order. The first file's rollback refuses once a list, a policy, a worker's country, a review or an agreement is on record.
