# A busy neighbour's exports

Story 14 for exports. The neighbour exports, imports and mails while we use our
own organization.

- [busy-export](./busy-export.postgrest.acceptance.test.ts) is the story, told
  twice. Every file that anyone gets holds only the givers of their own
  organization, neither side sees the other's records, and our export waits for
  none of the neighbour's locks. It ends while the neighbour is still exporting,
  importing and mailing. The second time, the neighbour's mail locks everybody's
  gifts, and one fact changes: our export waits. The merge queue runs it. None of
  its facts is a time.
- [busy-export-times](./busy-export-times.acceptance.test.ts) is the
  measurement: how long our export and our report page take. CI never runs it.
- [at-the-same-time](./at-the-same-time.ts) starts and ends the work,
  [exported-file](./exported-file.ts) reads the files, and
  [paired-times](./paired-times.ts) compares the times. CI tests them without a
  stack.

## What they do not show

- That our requests keep their ordinary speed beside a busy neighbour. Three runs
  in December 2026, on one shared machine, found the middle answer 22 to 33
  percent slower, and 8 to 11 percent slower in the shared services alone. No
  target says how much is too much.
- What happens when a neighbour asks for more. Here it has at most five requests
  open at once. The local API has ten connections for all organizations
  together and no share for each, so ten slow requests of one organization hold
  up everybody (#2914).
- The times of the hosted product. All of it runs on one machine without a
  network.

## Run them

Use a new local Supabase stack that you may throw away. Its migrations mark it
`disposable`. Both tests refuse a database without that mark, an address outside
this machine, and an API that does not read the database they fill. Mail goes to
a fake provider, receipts to a fake printer, and a request or a redirect to any
other address fails.

```sh
bun run supabase -- start

ASYM_LOCAL_STACK_SUITE_PROFILE=care \
BUSY_EXPORT_TIMES=/tmp/busy-export-times-1.json \
node --import ./tests/fixtures/load-local-stack-suite.mjs node_modules/vitest/vitest.mjs \
  run --maxWorkers=1 tests/unit/acceptance/issue-2682/busy-export-times.acceptance.test.ts

bun run supabase -- stop --no-backup
```

Set `AUTH_MAIL_SUPABASE_WORKDIR` when the stack has its own work directory. The
story runs with the same command and needs neither `BUSY_EXPORT` setting. The
tests remove their records, but the bytes of their files stay in the stack's
storage until the last command.

The measurement runs only when `BUSY_EXPORT_TIMES` names a file for the times.
Give every run its own file: it is written last, after every check. A run has 24
blocks and takes about two minutes. `BUSY_EXPORT_BLOCKS` sets another number, a
multiple of 4 up to 48. After ten minutes the run ends, because a sign-in is good
for exports only that long.

## What is measured

A block goes through the four conditions. In each one we ask for our export and
our report page in turn, four times over, but only once while held up. In every
group of four blocks each condition comes once in each place, and once right
after each other one. The step from one block to the next is not balanced.

| Condition     | The neighbour                                                                                           | What it is for                      |
| ------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `quiet`       | Does nothing                                                                                            | The base                            |
| `quiet again` | Does nothing                                                                                            | How far two equal conditions differ |
| `held up`     | Does nothing. A stranger locks everybody's gifts for 250 ms per answer                                  | Whether the times show a hold-up    |
| `busy`        | Two people export, one imports files and the mail worker sends, at least until a file of gifts is saved | The question                        |

The neighbour has over 10,000 gifts. Its work starts with `busy`, and all of it
has ended before the next condition begins, with every answer read. We keep
asking until a file of 25 gifts is saved, so our answers meet every part of an
import. `met` lists the work that went on during an answer. `neighbour` counts
only what was checked: files with the right givers, gifts of committed imports
and mails without a failure. What the neighbour finished after our last answer
of a block counts too. When `mailsLeft` is 0, the mail worker had run out of
receipts and only looked for more. Not timed are the preparation of the records
and two first answers of each kind, before block one.

Two clocks run for every answer:

- `answerMs` is the whole answer of our handler. Here one Node process serves
  both organizations, so it also holds the time that our handler waits while
  the process works for the neighbour.
- `stackMs` is the part that the stack's gateway measured for our own requests:
  how long sign-in, API and database took to answer. The gateway's own time is
  not in it. Only this clock speaks for the shared services alone.

## Read the result

For each question, clock and condition the file holds `middleMs`, the median
time, and `timesQuiet`: the median of a block divided by its `quiet` median, then
the median of all blocks and a range for it with at least 95 percent confidence.
Four blocks are too few for a range.

1. `held up` must lie clearly above 1. If not, the run cannot show a hold-up of
   250 ms, and says nothing about `busy`.
2. `quiet again` should hold 1 in its range. How wide it is shows how much the
   machine itself moves the times.
3. A `busy` range above 1 shows that the neighbour slows us. A range that holds
   1 does not show that the neighbour costs nothing: a slowdown up to its upper
   end fits the run, and a larger one is unlikely, not impossible.
4. All of this is about the middle answer. Look for single slow ones in
   `answers`.

The test itself checks that our answers stay the same and hold the right amounts,
that the work overlapped, and that both clocks saw the planted wait. It sets no
limit for an answer.
