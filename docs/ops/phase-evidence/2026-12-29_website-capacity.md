# Website page size: local measurements

On 29 December 2026, one page at its limits, published together with a menu, was saved, published and read on a local database. The middle time of the first pass in three fresh Node processes was **56 ms to save, 400 ms to publish and 46 ms to answer**. The stored answer was 1,025,304 bytes. The measurement chose limits for version 1 of the [capacity profile](../../../packages/lib/cms/capacity-profile.ts). It is not a production result and supports no size of organization.

## Setup

- Commit `d550351a1f`, Node 24.22.3, Postgres 17.11 in a disposable local container.
- Linux on a shared Intel Core i9-14900K. Other jobs used the host at the same time.
- One organization, one website, one person. The page had 50 sections: three texts of 100,000 Thai characters, one of 40,000 and 46 quotes. Each Thai character takes three bytes.
- Each process ran three passes. The first pass is cold for the application code only. The database was already running.

## Raw numbers

Times are in milliseconds.

| Process | Pass | Save | Publish | Answer |
| ------- | ---- | ---- | ------- | ------ |
| 1       | 1    | 56   | 400     | 29     |
| 1       | 2    | 49   | 376     | 30     |
| 1       | 3    | 57   | 401     | 30     |
| 2       | 1    | 52   | 393     | 48     |
| 2       | 2    | 57   | 385     | 43     |
| 2       | 3    | 82   | 416     | 36     |
| 3       | 1    | 71   | 437     | 46     |
| 3       | 2    | 61   | 500     | 46     |
| 3       | 3    | 81   | 484     | 25     |

Save is one Payload update of the draft. Publish is the whole publish endpoint, with both reads, both checks and both database commands. Answer is the admission and release read in the database.

The times leave out the network, the data API, rendering the page, the browser and pictures. The page had no pictures, so nothing here measures the picture limit.

## How the limits were chosen

- **Sections, bytes and characters.** The slowest publish took 500 ms, and a confirmation request has 10 seconds. The slowest answer took 48 ms, and a public read has 3 seconds. The starter pages have at most 3 sections and 689 bytes of layout, and the local seed page has 4 sections and 1,153 bytes. The limits leave room above them and keep one page near one mebibyte.
- **Levels of nested text.** 32 is far above what a person writes. Code that reads a saved page fails at about 1,000 levels, measured in the same Node version.
- **Pictures.** 100 is a judgement. It matches the most pictures that one lookup can carry.
- **Open confirmations.** 40 for one organization is a judgement. Publishing takes well under a second, so an ordinary team stays far below it. An abandoned confirmation holds its place for five minutes.
- **Rows in one list.** 100 is the largest page size that the Web Studio lists already offer.

## At the limit and one beyond

The same test then saved the page with 51 sections. Saving worked. Publishing was refused, the live page and menu stayed the same, and the page could be published again after the extra section was removed. Unit tests cover one character, one byte, one level and one picture beyond the limits. Two database connections asked for the last open confirmation at the same time, and one was refused.

## Repeat the measurement

Use a fresh disposable database with the repository migrations and local fixtures. Supply it through `TENANT_GUARD_IT_ADMIN_DATABASE_URL` and keep the value out of reports. Run this command three times:

```sh
bunx vitest run --no-file-parallelism \
  tests/unit/acceptance/issue-2680/publish-endpoint.realstack.acceptance.test.ts \
  -t 'at its limits'
```

Read the `Website page at its limits` line of each run.

## Not measured

Production traffic, hosted functions and connections, caches, many organizations at once, bursts, recovery and cost. Every result in the profile therefore stays "not measured".
