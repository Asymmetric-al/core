# Prepare an empty production database

**Proposed WP11 procedure, disabled.** [ADR-0226](../adr/0226-one-release-job-environment-marker-and-repair-not-reset.md) and the [release job](release-job.md) still govern hosted changes. Only a separately reviewed change with owner approval may adopt this two-project procedure, name a candidate, or run it against a hosted database. The release workflow does not call the candidate command. The candidate reference in `scripts/lib/database-project-ref.mjs` is null. Once named, the candidate is refused by both regular release environments, `production` and `preview`, until a separately reviewed promotion change admits it.

## Keep rehearsal and launch separate

Use disposable preview for realistic fixtures, the four-surface giving journey with two organizations, restore and provider rehearsals. Keep shared development on its own forward migration path. Use a newly provisioned, offline project for the candidate. No apps, background jobs, webhooks, mail senders or importers may write to it. Restrict access to the approved release runner and have a second operator check the project identity and isolation before each step. A disposable marker alone is never permission to reset the candidate.

Use the same reviewed commit for both projects. Rehearsal proves the artifacts. The candidate requires its own checks of permissions, configuration, empty data and connectivity. Do not qualify a data-bearing project and reset it for launch. Keep the rehearsal and candidate project IDs and the shared development ID distinct.

## Rehearse locally before seeking approval

Use a fresh, disposable, loopback database. Run the CI integration migration setup through Supabase and pinned Payload migrations, stopping before the demo seed. With the runner's local database environment, run `node scripts/verify/production-bootstrap.mjs`. This checks that an unmodified fixture can be removed and rejects changed fund details, view names, relationship labels and unrelated application data. Each trial rolls back. The migration-created GiveHope organization must still exist afterward. The ordinary CI job can then continue with its demo seed.

Skipping the seed alone leaves a migration-created organization, GiveHope, across nine tables. `scripts/release/lib/bootstrap-data.mjs` removes only that fixture, in one transaction that locks those nine tables, the environment marker and the migration heads. Before it deletes anything, it checks:

- **The nine fixture tables.** Each row count and a fingerprint of the rows must match the pinned values. The fingerprint omits generated IDs, `created_at` and `updated_at`. For funds it also omits the fund code and legal entity, which are checked separately.
- **Every other application table.** It must be empty, unless it is one of the 20 tables in `REFERENCE_TABLES`. Application tables are those outside the schemas Supabase manages.
- **People and files.** `auth.users`, `auth.identities`, `storage.objects`, memberships, profiles, parties, donors and donations must be empty, and the Supabase CLI must have recorded no seed run.

These checks have limits. A reference table may hold rows, and their contents are not compared. They are refused only when a `tenant_id` column holds a value, so a reference table without that column gets no organization check. Storage buckets are counted only to tell a pristine project from one already started. Their names and settings are not compared, and existing buckets do not stop the removal or the final data scan. Other data in Supabase-managed schemas, such as Vault secrets and scheduled jobs, is not inspected. Check reference data, buckets and those schemas by hand.

If a migration deliberately changes the fixture, compare two fresh replays field by field and review the new expected values before changing the pins. Never derive the expected values from the target being prepared.

## Keep the evidence with the release

1. In the clean reviewed checkout run `node scripts/release/production-bootstrap.mjs artifacts`. Save the JSON output with the exact commit and the head, count and SHA-256 digest of each migration set.
2. Rehearse that commit on the approved disposable preview. Save the clean replay fingerprint file from the release job, the comparison result, restore results, WP9 evidence and Payload qualification. For provider tests use approved test accounts and verify that no real message, charge or payout occurred.
3. Prepare a private JSON record with exactly the fields below. Two reviewers must open every evidence link, verify the project and commit, and verify that all checks passed. The command checks the record structure, digests and link format. It cannot authenticate the record or establish what actually ran.

| Field               | Required value                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------ |
| `version`           | Number `1`                                                                                                   |
| `projectRef`        | The configured disposable preview reference                                                                  |
| `artifacts`         | The complete object emitted in step 1                                                                        |
| `replayFingerprint` | The replay file's `digest` value                                                                             |
| `qualification`     | An object with exactly `schema_fingerprint`, `restore_rehearsal`, `core_journey` and `payload_qualification` |

Each qualification value is an object containing `result` equal to `passed` and `evidence` equal to a full HTTPS link to an Asymmetric-al/core issue, PR, issue comment or Actions run. Keep secrets and personal data out of those records.

## Candidate procedure after separate approval

The approved release runner supplies only the following release inputs using the prefix `RELEASE_BOOTSTRAP_`. Never paste secrets into shell history. Other `RELEASE_` variables cause a stop.

- Supply `DATABASE_URL`, `DATABASE_SSL_CA`, `CMS_OWNER_PASSWORD` and `CMS_RUNTIME_PASSWORD` from isolated release secrets. Use the approved hosted postgres login with verified TLS and separate CMS role credentials.
- For writes, `REHEARSAL_RECORD` and `REPLAY_FINGERPRINT` are protected file paths. `CONFIRMATION` must match the step, one space and the approved candidate project reference.

Run `node scripts/release/production-bootstrap.mjs check` first. Use the reported state to select the only permitted next step.

| Result                                                           | Action                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pristine                                                         | After both operators verify the target, run `node scripts/release/production-bootstrap.mjs prepare` once.                                                                                                                                             |
| Partial                                                          | Stop writers. Compare the recorded start commit and applied files with the reviewed release, including reference data. Only after confirming identical inputs and correcting the failure, run `node scripts/release/production-bootstrap.mjs resume`. |
| Closed                                                           | No further bootstrap writes. Check both recorded heads against the applied ledgers and the release artifacts. Verify empty data again.                                                                                                                |
| Unexpected state, one recorded head, drift or missing provenance | Keep the project isolated. Preserve evidence, escalate to the owner and start with a new project if the state cannot be proven. Never reset, repair a ledger by hand or erase unexplained data.                                                       |

Preparation restores the hosted defaults on a pristine target, applies pending migrations without the seed, checks the marker, removes the verified fixture and scans for data. It configures the CMS roles, runs Payload migrations, checks the ledgers, scans again and runs the catalog and fingerprint gates. The last write records both heads atomically. Earlier steps can commit independently. On interruption preserve the logs, check the marker and both ledgers, and start again with the read-only check. Ledger version strings alone cannot prove which bytes an interrupted attempt applied. Do not resume across commits.

## Stop before serving traffic

Record the final fingerprint, both heads, zero organizations, accounts and gifts, and the disposable marker. Confirm Auth, Storage, CMS ownership and runtime privileges, host configuration for all three applications, operator MFA and non-financial smoke checks. Review the behavior of every production-marker consumer. Rehearse partial app deployment and forward repair using the release job. Keep the candidate offline until the owner approves the marker transition in a separate change.

A successful bootstrap does not authorize a release. Require signed-off WP8 retirement, WP9, WP10, WP12, WP13 and WP14 evidence, N7 and N8 domain checks, TP3 public serving and withdrawal checks, operator-only Eve verification (#2910), working alerts, a hosted restore and the applicable finance, tax, recurring payment and provider approvals. Require separate Stripe test-mode and Connect qualification before any payment activation. Commercial onboarding remains gated by #2914.
