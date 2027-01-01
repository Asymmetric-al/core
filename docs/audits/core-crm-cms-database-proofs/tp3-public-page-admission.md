# TP3: one release-backed public page, admission, withdrawal and a 200-visitor burst

**Status:** thin proof, 2 January 2027. Issue [#2680](https://github.com/Asymmetric-al/core/issues/2680), task 0.3. It addresses two rows of section 15.2 of [the plan](../core-crm-cms-database-target-architecture.md): "Admission before any cached content, under Cache Components" and "Admission reads under a public burst". The plan asks for both on a preview deployment. This run was local, so it is evidence for both rows and closes neither.

**Base.** `develop` at `60a86d0f0b`. No product code was changed.

## 1. Verdicts

**Admission and withdrawal: pass, locally.** A page published through Mission Control's own endpoints answered 200 to an anonymous visitor, and so did its 24 pictures. After the real withdrawal command answered, every later document request got 404 for the page and 404 with no bytes for the pictures, while the page body was still cached (client-side navigation and prefetch requests answer 200 carrying the not-found page with none of the withdrawn content; see section 5). That held in two full runs and a smaller rehearsal, with visitors asking throughout. The fallback, a blocking public route, is not needed on this evidence.

**The 200-visitor burst: fails, on one local server process.** With 200 visitors, 13% to 19% of page requests timed out, and the p95 time to first byte was 13 to 14 seconds against a budget of 400 ms. The donor process was the first limit, not the database: a page cost it about 40 to 55 ms of CPU, so one process answered about 19 pages a second. The admission function averaged 5 ms. Two hundred callers sent straight to the database API got no errors.

**No defect was found** in proxy admission, the withdrawn page or the withdrawn picture. Section 6 lists what the burst leaves open.

## 2. Where it ran

| Part             | What it was                                                                                                                                                                                         |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database and API | A disposable local Supabase stack of its own (project `tp3-proof-2680-r2`, ports 55681 to 55689, loopback only): Postgres 17.11, PostgREST 16.4, Kong, Auth and Storage. All 846 forward migrations |
| Donor            | `next build` and `next start`, Next.js 16.5.0, one process on port 3968, `PUBLIC_RELEASES_ENABLED=true`, with the command and environment of `playwright.public-release.config.ts`                  |
| Mission Control  | `next dev` on port 3969, used only to publish and withdraw                                                                                                                                          |
| Load             | Node 24.22.3 on the same machine, over loopback, with no think time                                                                                                                                 |
| Machine          | Intel i9-14900K, 30 CPUs visible, **shared and busy**: load average 51 to 73 throughout                                                                                                             |

The busy machine matters. The donor process got 0.65 to 0.71 of a core during the 200-visitor phases, not a whole one. Treat every latency here as an upper bound for this machine, not as a prediction for a hosted one.

**The isolation failed once, during setup.** Bun loaded the worktree's `.env.local`, and the first Payload migration ran against the shared local stack on port 54322 instead. It created 24 `cms` tables there, all empty except for 12 migration ledger rows. That database is marked `disposable`, and its `cms` schema had no ledger before. It was then read but not changed again. Every result below comes from the isolated stack.

## 3. The page was published by the real commands

Fixture SQL made only the surroundings: the organization, its verified host, the Site's Web Studio row and the staff membership. From there, a signed-in member of staff used the HTTP endpoints Mission Control uses:

1. `POST /api/cms/media/start`, the signed upload to Storage, `POST /api/cms/media/finalize`, then `media/register` and `media/answers` in Web Studio, for each of 24 JPEG pictures (1600 by 900).
2. `POST /web-studio/api/pages?draft=true`, then `POST /web-studio/api/web-studio/publish`, which runs `request_site_publish` and `fulfil_site_publish`.

The database then held one live head, a fulfilled intent, 24 media uses and one `site_release.published` audit row. A second page with its own picture was published as a control.

| Anonymous request, no cookie               | Answer                                                                  |
| ------------------------------------------ | ----------------------------------------------------------------------- |
| The page                                   | 200, title and 24 pictures in the markup, `private, no-cache, no-store` |
| Each of its 24 pictures                    | 200, `image/jpeg`, about 71 KB at width 960, `private, no-cache`        |
| A picture with its current `If-None-Match` | 304                                                                     |
| A path never published                     | 404                                                                     |
| The page, or a picture, on an unknown host | 404                                                                     |

## 4. The burst

Percentiles are in milliseconds and **cover only requests answered 200** (304 for the harness's pictures), so they understate what visitors met. A timeout is 15 seconds without a byte.

| 200 visitors                                   | Requests | Answered | Failed      | First byte p50 / p95 / p99        | Whole answer p50 / p95 / p99 |
| ---------------------------------------------- | -------- | -------- | ----------- | --------------------------------- | ---------------------------- |
| One wave, page only                            | 200      | 174      | 26 (13%)    | 8,051 / 14,422 / 14,958           | 8,546 / 15,172 / 15,692      |
| Sustained for 20 s, page only                  | 555      | 447      | 108 (19%)   | 1,866 / 13,283 / 14,407           | 5,833 / 14,325 / 16,690      |
| One visit each, page and 24 pictures: the page | 200      | 133      | 67 (34%)    | 910 / 11,834 / 13,452             | 6,102 / 15,843 / 17,322      |
| One visit each, page and 24 pictures: pictures | 4,800    | 2,692    | 2,108 (44%) | 2,245 / 14,179 / 19,637           | 2,248 / 14,180 / 19,637      |
| The repository's harness, 60 s                 | 5,674    | 5,476    | 198 (3.5%)  | page p95 8,374; picture p95 1,437 | not recorded                 |

Every failure was a timeout or a reset connection (371 resets in all). No request got a wrong status or a 5xx. The harness reported `passed: false`, for the response failures, both latency budgets and the picture count explained below.

**Below 200 visitors** nothing failed, but the page budget of 400 ms was met only by a single visitor. Page only, 8 seconds a step:

| Visitors | Requests | Failed | First byte p50 / p95 / p99 | Whole answer p50 / p95 / p99 |
| -------- | -------- | ------ | -------------------------- | ---------------------------- |
| 1        | 40       | 0      | 45 / 118 / 225             | 177 / 380 / 390              |
| 10       | 69       | 0      | 332 / 634 / 1,076          | 1,181 / 1,803 / 1,932        |
| 25       | 111      | 0      | 550 / 1,422 / 1,789        | 1,941 / 2,726 / 3,065        |
| 50       | 112      | 0      | 1,328 / 6,835 / 8,657      | 3,564 / 10,160 / 10,512      |

With 10 visitors for 20 seconds, the harness had no errors. Its picture p95 was 207 ms, inside the 300 ms budget, and its page p95 was 426 ms, just outside 400 ms.

### 4.1 The database

| Measure                                                 | Result                                                                                           |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Admission reads per page, picture and prefetch          | Exactly 1 each, in the clean 10-visitor harness run (60, 1,440 and 60 requests)                  |
| `read_public_release` during the burst                  | 0 calls: the body came from cache, and admission still ran for every page that reached the proxy |
| Mean time in the function at 200 visitors               | 5 to 6 ms for a page, 12 ms for a picture                                                        |
| PostgREST connections                                   | 11 at most, and at most 9 active                                                                 |
| All client connections                                  | 42 at most, of 100 allowed, including Mission Control's own                                      |
| 200 callers straight to the API, page admission, 8 s    | 2,327 calls, 0 errors, p50 / p95 / p99 550 / 1,806 / 2,898 ms                                    |
| 200 callers straight to the API, picture admission, 8 s | 2,012 calls, 0 errors, p50 / p95 / p99 639 / 2,222 / 3,334 ms                                    |

In the 200-visitor harness run, pictures counted 1.007 admission reads per request (33 extra in 4,848). The phase before it had abandoned about 2,000 picture requests, which the server was probably still working through. The clean run counted exactly 1.

The database is the next limit on this machine. About 260 page admissions a second means 200 visitors opening a page with 24 pictures at once, 5,000 admissions, need about 20 seconds of it. The slowest direct calls (5.1 and 5.6 seconds) were also past the 3-second deadline the app gives an admission read, after which it answers 503.

## 5. The withdrawal

The same member of staff sent `POST /web-studio/api/web-studio/withdraw`, which runs `withdraw_site_release`, while visitors kept requesting the page and its pictures. "After" means requests started after the command's answer arrived.

| Run                               | Command     | Page before | Page after | Pictures after |
| --------------------------------- | ----------- | ----------- | ---------- | -------------- |
| Rehearsal, 20 visitors, 1 picture | 200, 691 ms | 48 × 200    | 82 × 404   | 204 × 404      |
| First, 200 visitors, 24 pictures  | 200, 715 ms | 200 × 200   | 56 × 404   | 512 × 404      |
| Second, 10 visitors, 24 pictures  | 200, 603 ms | 60 × 200    | 117 × 404  | 245 × 404      |

"82 × 404" is 82 answers with status 404. No other status appeared in those columns. Half of the picture requests sent the validator that had earned a 304 before.

Afterwards, with the visitors gone, in both full runs:

- The page answered 404 to `GET`, `HEAD`, a query string and a forged release ID header, with `no-store` and `noindex`. Neither the body nor the headers held its title, summary, text, picture descriptions, picture IDs, release ID or document ID.
- All 24 pictures answered 404 with no body, with and without the old validator, and so did every size and made-up size tried.
- The control page and its picture still answered 200, so the 404s came from the withdrawal and not from a failing site.
- The head was `withdrawn` with cause `manual` and no release. The release and its 24 media uses were kept, and one `site_release.withdrawn` audit row named the member of staff.

**One difference to know about.** A client-side navigation or prefetch to the withdrawn address answers **200**, not 404, as `text/x-component`. It carries the Site's not-found page and none of the withdrawn content. A never-published address answers the same way, with the same number of bytes. The 404 is therefore a property of document requests, which is what a crawler or a direct visit makes. ADR 0001 of the donor app does not mention this.

The image optimizer (`/_next/image`) answered 400 for these pictures before and after the withdrawal, because the donor app allows it no local paths. It says nothing about withdrawal.

## 6. What this leaves open

1. **Run the burst where the plan asks**: a preview deployment against a disposable project, 200 visitors for five minutes. A host that adds instances removes the single-process limit found here. It then sends the full admission load to the database, which this run could not do through the app.
2. **Page rendering cost.** At 40 to 55 ms of CPU a page with its body already cached, rendering sets how many instances a burst needs. It was measured, not profiled.
3. **Pictures multiply admission.** One visit to a full directory page costs 25 admission reads if every picture loads. Lazy loading, the first relief in plan 9.3, is already on. The load here requested all 24, which is the worst case.

## 7. What was not measured

- **Anything hosted**: the Vercel proxy and functions, hosted Supabase, its pooler, network distance or TLS.
- **Five minutes of load.** The longest 200-visitor phase was 64 seconds.
- **A quiet machine.** Section 2 gives the load.
- **Real browsers.** The load was plain HTTP with no scripts, lazy loading or client router. A page already open in a browser was not tested. The page's answer allows the client router to reuse it for 300 seconds (`x-nextjs-stale-time`), so what an open tab shows after a withdrawal needs its own check.
- **Withdrawal by worker restriction**, a suspended organization and a withdrawn picture permission. Other acceptance tests for #2680 cover these paths; they were not run here.

## 8. To run it again

The repository's own harness gives the harness rows. Point it at a local stack and a page at `/tp3-directory`:

```bash
bun --no-env-file tests/perf/public-release-load.ts --origin http://<site host>:3968 --visitors 200 --duration-seconds 60
```

It reads the admission counts through `PUBLIC_RELEASE_E2E_DB_URL`. To leave `/tp3-directory` published for a standalone run, seed it by calling `seedDirectory(db)` from `tests/perf/seed-directory.ts` (or publish it through Mission Control as in section 3). Do not rely on `tests/perf/local.spec.ts` to leave the page live: when that spec passes, it invokes `tests/perf/local-proof.ts`, which withdraws `/tp3-directory` at the end. The publish driver and the script behind the other rows were throwaway and are not committed. Sections 3 to 5 name every request they made.

Run Bun with `--no-env-file`, export `PAYLOAD_DATABASE_URI` pointing to the disposable stack, and export `PAYLOAD_MIGRATION_DATABASE_URI=""` (empty, not unset). `scripts/cms/run-payload-command.mjs` still loads `.env.local` through `@next/env`, where any non-empty `PAYLOAD_MIGRATION_DATABASE_URI` takes precedence over `PAYLOAD_DATABASE_URI` for `migrate`; exporting it empty forces the fallback to `PAYLOAD_DATABASE_URI` instead of the database in `.env.local`, which is how the mistake in section 2 happened.

## 9. Clean-up

Both servers were stopped, and the stack's containers, volumes and network were removed and checked as gone. The other containers on the machine were not touched.
