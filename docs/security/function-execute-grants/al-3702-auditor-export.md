## AL-3702 the auditor's export of a closed year

| Function                                                                                  | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.read_accounting_year_export(uuid, uuid, date, bigint, text, uuid, integer)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.read_accounting_year_export(uuid, uuid, date, bigint, text, uuid, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.accounting_entry_people(uuid, uuid[])`                                           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_entry_returns(uuid, uuid, bigint, uuid[])`                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_year_entries(uuid, uuid, bigint, jsonb, uuid)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_year_lines(uuid, uuid, bigint, jsonb, uuid, integer)`                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_year_open_items(uuid, jsonb, uuid, integer)`                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_year_record(uuid, uuid, bigint, jsonb)`                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_year_rows(uuid, uuid, bigint, bigint, jsonb, text)`                   | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357367001_al3702_auditor_export.sql`. One command is new. Its first statement enters the organization and asks for `accounting.view`. It asks again right after it has waited for the lock of the books, because the permission can end in between. It writes nothing. It answers one part of one closed fiscal year: its dates, or at most 5000 rows of one of its lists, of its entries, their lines or the open items of one bank statement. Each part names the hard close it stands on. The part `standing` holds nothing. While a file is sent, it answers before each part and before the end whether this person may still have the year and whether that close still stands. For a year with a month that isn't closed for good, or that is out of date, it answers which months those are and nothing else. A legal entity the person may not see answers like one that doesn't exist. No agent and no server job can run it.

It answers what staff wrote in reasons and references, and the names of the staff who posted, approved, closed or confirmed. It never answers a donor. An entry from a gift has the ID of the contribution, as `read_accounting_entry` does. A Fund that stood for one worker during the year has no name and no code, and its lines don't say the region. The purpose of a restriction that was ever in a Fund that ever stood for one worker is withheld in every Fund that holds it.

`private.accounting_year_record` runs in the hard close that ends a year, and what it returns becomes part of the record of that close. It keeps the name of a person only when a row of that year's export names them: it takes the people from `private.accounting_year_rows` and `private.accounting_entry_people`, which make those rows.

It replaces these functions with the same owner, mode and grantees: `private.accounting_close_content`; `tenant_guard.hard_close_accounting_period`, which now writes its decisions about late bank evidence before its record and not after it; and `tenant_guard.record_export_audit`, which now takes the action `accounting_year_exported` from a person with `accounting.view`. No table's grants change.
