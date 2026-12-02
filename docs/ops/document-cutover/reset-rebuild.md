# Fresh reset/rebuild procedure — Phase 18 document cutover

**Procedure version:** 4
**Owner:** Phase 18 Generated Documents (`docs/prds/sitestacker-parity/phase-18-receipt-pdf-template-system.md`, D17)
**Consumed by:** `scripts/document-cutover/assess-document-cutover.ts` (presence + digest verified; never executed by the gate)

This procedure documents how a pre-production environment is rebuilt from
scratch after the Phase 18 destructive document cutover. The environment
assertion (`P18-D17-ENV-GATE`) requires this document to be present and
version-pinned before any destructive plan can be approved. The gate verifies
the document; it never executes it.

**Address check.** `scripts/document-cutover/assess-document-cutover.ts` checks `DOCUMENT_CUTOVER_DATABASE_URL` with a check of its own, weaker than the release job's ([`docs/ops/release-job.md`](../release-job.md), "The database's certificate") until it moves onto the shared one. On a hosted address it accepts `sslmode=require` and `verify-ca` as well as `verify-full`, and it checks the certificate and the host name against Node's own store of public CAs, which `NODE_EXTRA_CA_CERTS` widens, not against the project's CA alone. On a hosted address, set `sslmode=verify-full` yourself, and `NODE_EXTRA_CA_CERTS` to the project's CA file (`prod-ca-2021.crt`) and nothing else.

## Preconditions

1. A `clean_preproduction_proof` exists for the exact environment and the exact
   destructive-plan digest being executed, recorded within the proof freshness
   bound.
2. The proof verifies (`--verify <proof.json>` exits 0).
3. The rollback procedure
   (`docs/ops/document-cutover/rollback-before-first-canonical-write.md`) is in
   place at the pinned version.

## Reset

1. Stop all app deployments targeting the environment (`vercel` pause or branch
   gate) so no writer races the reset.
2. Reset the database to the migration baseline:
   - Local: `bun run supabase -- db reset --local` (applies
     `supabase/migrations` from scratch and re-seeds `supabase/seed.sql`).
     Always through the repository runner: it refuses a database not marked
     `disposable` (plan 7.5), a check that a plain `supabase db reset` skips.
   - Hosted pre-production: restore the project to a clean snapshot or recreate
     the branch database, then migrate it through the release job only
     (`.github/workflows/release.yml`: its dispatched `release` operation for
     that environment; see `docs/ops/release-job.md`). `bun run db:migrate:hosted`
     refuses; the release job is the only holder of migration credentials.
3. Remove any artifact objects referenced by the removed prototype tables from
   storage. The destructive plan enumerates the exact buckets/paths; delete
   only those.

## Rebuild

1. Apply the current migration set end-to-end and confirm the latest applied
   version matches the `schemaVersion` recorded in the proof, or newer only via
   the canonical migration chain.
2. Re-seed demo data with `bun run seed:demo:local`. The hosted seed is
   retired and always refuses; a hosted database is seeded only by the release
   job's one-off first rebuild (`docs/ops/release-job.md`).
3. The cutover operator runs `bun run check` on the dedicated rebuild machine and the supabase migration verify gate
   (`scripts/verify/supabase-migrations.mjs`) before reopening deployments.

## Verification

- `bun scripts/document-cutover/assess-document-cutover.ts` rerun after rebuild
  must reach the same clean evidence (all prototype surfaces absent or empty).
- Record the rebuild completion in the cutover evidence file for the Phase 18
  release proof pack.
