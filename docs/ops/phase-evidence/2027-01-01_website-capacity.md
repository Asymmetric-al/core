# Moving 2,000 published pages on a local database

On 1 January 2027 a publisher moved a parent with 2,000 picture pages from
`/about` to `/work`. A concurrent reader saw either zero or all 2,001 new
addresses. After the change, each of the 2,000 pages had its new breadcrumb,
picture, release and address history. Replaying the confirmation left one audit
entry.

These are observations from one run on a shared Linux Intel Core i9-14900K,
PostgreSQL 17.11 with ICU en-US and JIT off, Node 24.22.3 and Vitest 5.0.5.
The last migration was `20270357366968`. The run used capacity profile 2. The
commit was not recorded, so this note cannot prove which version ran: two earlier
migrations had already set versions 3 and 4. See the
[earlier single-page measurement](2026-12-29_website-capacity.md).

## Publication

| Operation | Elapsed milliseconds |
| --- | ---: |
| First review | 306 |
| Prepare pages 1–250 | 611 |
| 251–500 | 177 |
| 501–750 | 179 |
| 751–1,000 | 181 |
| 1,001–1,250 | 181 |
| 1,251–1,500 | 183 |
| 1,501–1,750 | 247 |
| 1,751–2,000 | 181 |
| Request confirmation | 30 |
| Activate through commit | 1,218 |

The client timed each preparation transaction, including its role setup and
commit. The replay of batch one and the intervening review are excluded.
Activation includes 1,216 ms for fulfilment, the reader's check before commit
and a commit that rounded to 0 ms.

The Node worker's peak resident memory was 87,092 KiB before preparation and
112,292 KiB by commit. The three PostgreSQL processes reached 111,452 KiB
(fixture and later batches), 92,792 KiB (first batch and activation) and
64,192 KiB (reader). These are process high-water marks including shared
pages. Adding them would double-count memory. They include test work and
cannot establish a production memory limit.

## One visit after activation

Each row is a separate anonymous, read-only transaction. Counts are the
change in sequential tuples read plus index tuples fetched across heads,
releases and address history. The database recorded zero writes across all
user tables. Nested plans showed no sequential scan of those three relations.

| Request | Result | Tuples read | Writes |
| --- | --- | ---: | ---: |
| `/about/page-2000` | Direct destination `/work/page-2000` | 16 | 0 |
| `/work/page-2000` | Released body and parent trail `/work` | 19 | 0 |

The old address used `site_page_addresses_pkey` and
`site_release_heads_tenant_doc_idx`. Both used
`site_release_heads_live_path_uidx` and `site_releases_tenant_id_id_key`.
The new address also used `site_releases_pkey`. Before correcting the
admission row estimates, the old address read 4,017 tuples, including two
sequential scans of the heads.

## Reproduce

Point `TENANT_GUARD_IT_ADMIN_DATABASE_URL` at a disposable local database
with the migrations, seed, fixtures and PostgreSQL's auto_explain available.
Run the case in a fresh process.

```sh
PGOPTIONS='-c jit=off' bunx vitest run --no-file-parallelism \
  tests/unit/acceptance/issue-2680/large-moves.realstack.acceptance.test.ts \
  -t '2,000'
```

Read the `Branch move` and `Branch lookup` lines. For the optional database
memory sample, use an isolated database container and read `VmHWM` from
`/proc/<pid>/status` in the container for each of the test's three connections
in connection order. Take the highest reading per process while all three
are open. This run sampled roughly every 300 ms.

The fixture bypasses the editor and HTTP layer. It measures one branch, one
publisher and one reader. It does not qualify hosted capacity, competing
publishers, concurrent organizations, cache behavior, traffic or cost.
