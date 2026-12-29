# A busy neighbour's exports

Story 14 for exports. The neighbour exports, imports and mails while we use our
own organization.

- [busy-export](./busy-export.postgrest.acceptance.test.ts) is the story, told
  twice. Our export holds only our givers, neither side sees the other's
  records, and our export waits for none of the neighbour's locks. The second
  time, the neighbour's mail locks everybody's gifts, and one fact changes: our
  export waits. The merge queue runs it. None of its facts is a time.
- [busy-export-times](./busy-export-times.acceptance.test.ts) is the
  measurement: how long our export and our report page take. CI never runs it.
- [paired-times](./paired-times.ts) compares the times.

## What they do not show

- That our requests keep their ordinary speed beside a busy neighbour. No
  target is agreed, and a measurement only narrows down how much slower they
  may be, on that machine and with that work.
- What happens when a neighbour asks for more. Here it has at most five requests
  open at once. The local API has ten connections for all organizations
  together and no share for each, so ten slow requests of one organization hold
  up everybody (#2914).
- The times of the hosted product. All of it runs on one machine without a
  network.

## Run them

Use a new local Supabase stack that you may throw away. Its migrations mark it
`disposable`, and both refuse any other database. Mail goes to a fake provider,
receipts to a fake printer, and a request to any other address fails.

```sh
bun run supabase -- start

ASYM_LOCAL_STACK_SUITE_PROFILE=care \
BUSY_EXPORT_TIMES=/tmp/busy-export-times-1.json \
node --import ./tests/fixtures/load-local-stack-suite.mjs node_modules/vitest/vitest.mjs \
  run --maxWorkers=1 tests/unit/acceptance/issue-2682/busy-export-times.acceptance.test.ts
```

Set `AUTH_MAIL_SUPABASE_WORKDIR` when the stack has its own work directory. The
story runs with the same command and needs neither `BUSY_EXPORT` setting.

The measurement runs only when `BUSY_EXPORT_TIMES` names a file for the times.
Give every run its own file. A run has 24 blocks and takes one to two minutes.
`BUSY_EXPORT_BLOCKS` sets another number, at most 48.

## What is measured

A block asks for our export and our report page once in each condition. The
order changes from block to block, so that each condition comes first, last and
after each other one equally often.

| Condition     | The neighbour                                                          | What it is for                      |
| ------------- | ---------------------------------------------------------------------- | ----------------------------------- |
| `quiet`       | Does nothing                                                           | The base                            |
| `quiet again` | Does nothing                                                           | How far two equal conditions differ |
| `held up`     | Does nothing. A stranger locks everybody's gifts for 250 ms per answer | Whether the times show a hold-up    |
| `busy`        | Two people export, one imports files, and the mail worker sends        | The question                        |

The neighbour has over 10,000 gifts. A `busy` answer starts only when an export,
an import and a mail request are open, and `met` lists the work that it
overlapped. Preparing the records is not timed.

Two clocks run for every answer:

- `answerMs` is the whole answer of our handler. Here one Node process serves
  both organizations, so it also holds the time that our handler waits while
  the process works for the neighbour.
- `stackMs` is the part that the stack's gateway measured for our own requests:
  sign-in, API and database. Only this clock speaks for the shared services
  alone.

## Read the result

For each question, clock and condition the file holds `middleMs`, the median
time, and `timesQuiet`, the time divided by the `quiet` time of the same block:
the median and a 95 percent range for it. Fewer than six blocks give no range.

1. `held up` must lie clearly above 1. If not, the run cannot show a hold-up of
   250 ms, and says nothing about `busy`.
2. `quiet again` should hold 1 in its range. How wide it is shows how much the
   machine itself moves the times.
3. A `busy` range above 1 shows that the neighbour slows us. A range that holds
   1 does not show that the neighbour costs nothing: its upper end is the most
   that the run leaves open.

The test itself checks that our answers stay the same, that the work overlapped
and that both clocks saw the planted wait. It sets no limit for an answer.
