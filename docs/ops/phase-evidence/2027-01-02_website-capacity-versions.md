# The version of the limits in the record of an operation

On 2 January 2027 the suites below ran on a local database that was made for
this commit. 31 other test files had run on it before. The suites show that each
operation in the table of the
[guide](../../guides/operations/website-capacity.md#the-version-in-the-record-of-an-operation)
records the version of the limits. The guide also names the operations that keep
no version.

| Fact | Value |
| --- | --- |
| Commit | `c24d7f30c27aba1aba5d0cbdf2b2cc15802c05e8` |
| Version of the application | 4 |
| Version of the database | 4 |
| Last Supabase migration | `20270357366969` |
| Last Payload migration | `20270102_000100_operation_capacity` |
| Software | PostgreSQL 17.11, Node 24.22.3, Vitest 5.0.5 |
| Result | 11 files, 317 tests passed, 0 failed, 11 skipped |

The 11 skipped tests are the guards at the top of each file. They run only when
the database address is missing.

| Suite in `tests/unit/acceptance/` | Passed |
| --- | ---: |
| `issue-2671/n2-3-site-identity` | 10 |
| `issue-2679/cms-clean-baseline` | 19 |
| `issue-2679/cms-page-history` | 30 |
| `issue-2679/library-folders` | 12 |
| `issue-2679/media-custody` | 23 |
| `issue-2679/media-purge` | 20 |
| `issue-2679/service-command-matrix` | 23 |
| `issue-2680/address-repairs` | 38 |
| `issue-2680/capacity-profile` | 75 |
| `issue-2680/large-moves` | 17 |
| `issue-2680/restriction-preview` | 50 |

These files ran together with 27 related ones, one after the other. The command
was `vitest run --maxWorkers=1 --no-file-parallelism`, with the files as
arguments and `TENANT_GUARD_IT_ADMIN_DATABASE_URL` set to the local database.

This run says nothing about speed, and nothing about the three sizes. No size is
supported yet.
