# Moving 2,000 published pages on a local database

On 2 January 2027 a publisher moved a parent with 2,000 picture pages from
`/about` to `/work`. A concurrent reader saw either zero or all 2,001 new
addresses. After the change, each of the 2,000 pages had its new breadcrumb,
picture, release and address history. Replaying the confirmation left one audit
entry.

| Fact | Value |
| --- | --- |
| Commit | `c24d7f30c27aba1aba5d0cbdf2b2cc15802c05e8` |
| Version of the limits | 4 in the application, 4 in the database |
| Last Supabase migration | `20270357366969` |
| Software | PostgreSQL 17.11 with ICU en-US and JIT off, Node 24.22.3, Vitest 5.0.5 |
| Computer | Shared Linux computer, Intel Core i9-14900K |

The case ran three times, each time in a fresh process. Other work kept the
computer busy: its load was between 16 and 22 on 30 processors. Such a load
makes every step slower.

A first run on 1 January activated the move in 1,218 ms; its commit was not
recorded. Since then a check that keeps erased people off the website runs
twice for each page. In two trial runs without that check the activation took
1,351 and 2,487 ms. See also the
[earlier single-page measurement](2026-12-29_website-capacity.md).

## Publication

Elapsed milliseconds:

| Operation | Run 1 | Run 2 | Run 3 |
| --- | ---: | ---: | ---: |
| First review | 803 | 417 | 449 |
| Prepare pages 1–250 | 1,349 | 963 | 781 |
| 251–500 | 227 | 247 | 333 |
| 501–750 | 237 | 293 | 274 |
| 751–1,000 | 230 | 221 | 400 |
| 1,001–1,250 | 423 | 222 | 282 |
| 1,251–1,500 | 499 | 252 | 339 |
| 1,501–1,750 | 1,100 | 537 | 346 |
| 1,751–2,000 | 1,062 | 288 | 251 |
| Request confirmation | 32 | 32 | 38 |
| Activate through commit | 5,162 | 3,623 | 2,426 |

The client timed each preparation transaction, including its role setup and
commit. The replay of batch one and the intervening review are excluded.
Activation includes the fulfilment, the reader's check before the commit and the
commit itself, which took 1 ms. One database process did the first
batch and the activation. It used 3,230 to 6,540 ms of processor time.

The highest memory in the three runs: the Node worker reached 103,028 KiB
before preparation and 214,752 KiB by commit. The three PostgreSQL
processes reached 152,584 KiB (fixture and later batches), 102,012 KiB
(first batch and activation) and 70,492 KiB (reader). These are process
high-water marks including shared pages. Adding them would double-count memory.
They include test work and cannot establish a production memory limit.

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
