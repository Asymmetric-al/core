## 1. Record and recover failure

- [x] 1.1 Reproduce routing exhaustion, classify the failed step and test transient recovery and existing lifecycle behavior.
- [x] 1.2 Add guarded, auditable failure and retry commands, rollback and generated types. Exercise them on disposable Postgres under worker and caller roles.
- [x] 1.3 Project the failed run in tenant summaries and accept a routing retry on the staff endpoint with focused tests.

## 2. Verify cutover

- [x] 2.1 Verify migration replay, rollback, grants, generated types and relevant workflow, API and OpenSpec checks. Leave deployment to the release process.
