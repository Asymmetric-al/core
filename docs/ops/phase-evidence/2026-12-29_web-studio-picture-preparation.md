# Web Studio picture preparation at the upload limit

On 29 December 2026, a fresh Node process prepared one 5,000 × 5,000 JPEG of 15,728,640 bytes against local Supabase Storage and Postgres. It wrote the master and all three widths, downloaded and checked each file, committed readiness and removed the staged copy. The final run took **6.222 seconds** and peaked at **482,956 KiB (472 MiB)**. Two earlier runs during development took 2.532 and 3.572 seconds, with peak resident memory of 446,400 and 480,372 KiB respectively (436 and 469 MiB). These are individual measurements on a shared host.

The host ran Linux on a shared Intel Core i9-14900K with Node 24.22.3, Sharp 0.35.5 and libvips 8.18.7. The transform limit is one at a time per process. A second request for the same picture reads the existing start time. Postgres allows a new attempt after 120 seconds. The preparation path sets a 110-second deadline for Storage and checks it before declaring or committing outputs.

## What the numbers cover

The timer starts after loading the storage adapter. It includes admission, download, decoding, rotation, metadata removal, sizing, writes, readback, database calls and cleanup. Uploading from the browser, application startup and library registration are outside the timer. Memory is the Linux high-water mark for the entire child process, including startup. Database and Storage processes run separately.

The measured duration fits the application deadline. The admin route at `apps/admin/app/api/cms/media/finalize/route.ts` declares no `maxDuration`. Neither the route nor `apps/admin/vercel.json` specifies a memory allocation or a function timeout. There is no root `vercel.json`. These measurements cannot establish the hosted limits or include the overhead of a deployed Next.js process. Compare a deployed run with the project's actual limits before release. If either budget is exceeded, bring forward the worker described in ADR-0231.

## Repeat the measurement

Use a fresh, disposable local Supabase stack with the repository migrations and fixtures. Supply its local URL, database connection and test keys through `WP6_MEDIA_IT_URL`, `WP6_MEDIA_IT_DATABASE_URL`, `WP6_MEDIA_IT_ANON_KEY` and `WP6_MEDIA_IT_SERVICE_KEY`. Keep those values out of reports.

```sh
CORE_VITEST_MAX_WORKERS=3 bunx vitest run --no-file-parallelism \
  tests/unit/acceptance/issue-2679/media-storage.postgrest.acceptance.test.ts \
  -t 'largest noisy picture'
```

The test generates repeatable RGB noise from seed 1389, encodes a JPEG at quality 68 and fills the remaining bytes with legal JPEG comment segments. It checks the exact input length, dimensions, four writes and ready state. Read the `ms` and `peakKiB` fields of the `Picture preparation` line. Each run starts a new child. To exercise contention, also run the concurrent finalize case in that file and the overlapping Sharp test in `packages/api/tests/unit/media-store.test.ts`.
