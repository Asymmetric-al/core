# Message inventory

`scripts/lib/message-census-rows.mts` lists every place in Core that can send, prepare or receive mail. Each row has an owner, one disposition and the action that closes it. The `lint` job in CI reads the code and fails when a place has no row, or when a row names code that is gone. This is the first part of [#874](https://github.com/Asymmetric-al/core/issues/874).

## Run it

- `bun run verify:message-census` checks the code, the list and the report.
- `bun run verify:message-census -- --write` writes the report, `tooling/quality/message-census.json`. Commit it with your change.

The check reads tracked files only, so `git add` a new file first.

## When it names your code

1. **Is it part of a place the list already has?** For example, a second function in the receipt sender. Add `{ file, symbol }` to that row's `anchors`.
2. **Is it a new place?** Add the row that the failure text prints at the end of the list, with the next ID. Never widen an old row to cover a new thing.
3. Fill in the owner and the action, choose the disposition, and run the command with `--write`.

You don't need to ask anyone first. The review of your pull request looks at the row.

New mail goes through `deliverMail` in `packages/api/src/email/gateway-core.ts` ([ADR-0218](../../adr/0218-capture-at-the-sole-email-gateway.md)). A row doesn't permit another way out; the lint rules on the provider still apply.

## Choose the disposition

| Disposition               | Use it for                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| `target_live_candidate`   | Code that sends a product message, or will. It gets a stable key before it counts as Live. |
| `reserved`                | A meaning that is set aside. Nothing may send it yet.                                      |
| `history_only_alias`      | Old names or tables kept only so that history stays readable.                              |
| `remove_or_retire`        | Code or a table that should go, or that has gone.                                          |
| `operational_test`        | A test of a connection or a template.                                                      |
| `human_authored_external` | Mail that a person writes, such as a support reply.                                        |
| `inbound_owned_elsewhere` | Received mail.                                                                             |
| `not_a_message`           | Plumbing: the adapter, the gateway, event handlers, records, checks.                       |

`retired` and `deferred_with_owner` belong to message keys and obligations, not to code.

## When code moves or goes

- **Moved or renamed:** correct the anchor. An anchor is a file and a symbol, never a line number.
- **Removed:** keep the row and its anchors. Set `remove_or_retire` (a `history_only_alias` stays one) and `closure: { state: "done", action, commit }` with the full commit that removed it. If the code comes back, the check fails.
- **A database function:** its anchor is the first migration in which it writes a mail table. A later migration that replaces the function doesn't change the anchor.

An ID is never used again for something else. To undo a wrong change to the list, revert it and run the command with `--write`. Don't take a path out of the check.

## Tests and examples

`NONPRODUCTION_CLASSES` in the same file names the two classes of files that may use the mail code freely, each with an owner, a review date, a trigger for the next review, and either an expiry date or a reason for having none. Production code that imports a test or an example fails the check.

## What the check can't see

- An address or a table name that is put together at run time.
- Code that calls an existing database function which writes mail records. The function has a row; its callers don't.
- A provider package with a name the check doesn't know. The names are in `MAIL_PACKAGE` in `scripts/lib/message-census-scan.mts`.
- The settings of the hosted Supabase projects, such as their own mail server. It reads `supabase/config.toml` only.

It says that a place is known, not that the place is right. The report calls a row `implemented` only when its closure is done, and `specified` otherwise.
