## Functions added by AL-2681 (WP8b pull request 3, P4a: the receipt file)

| Function                                                    | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------------- | -------- | ---------------------------------- |
| `public.gift_receipt_file_claim(integer)`                   | DEFINER  | `postgres` (owner), `service_role` |
| `public.gift_receipt_file_finish(uuid, uuid, text, bigint)` | DEFINER  | `postgres` (owner), `service_role` |
| `public.gift_receipt_file_fail(uuid, uuid, text)`           | DEFINER  | `postgres` (owner), `service_role` |
| `public.gift_receipt_file_hold()`                           | DEFINER  | `postgres` (owner), `service_role` |
| `private.gift_receipt_files_seed()`                         | DEFINER  | `postgres` (owner)                 |
| `private.gift_receipt_files_ready_frozen()`                 | DEFINER  | `postgres` (owner)                 |

`20261228010000_wp8b_3_p4a_receipt_files.sql` adds `public.gift_receipt_files`,
one row per frozen receipt-facts row and template version, which only
`service_role` may read and no API role may write. `gift_receipt_files_seed`
(after every insert into `public.gift_receipt_facts`) adds the pending row and
never fails the insert; `gift_receipt_files_ready_frozen` (before every update)
refuses any change to a ready row. The four public functions are the renderer
job's only writers, as `postgres`-owned definers with an empty search path:
`claim` seeds a row for a current facts version that has none, takes up to 25
current-version rows with `FOR UPDATE SKIP LOCKED` and returns their frozen
inputs; `finish` marks a claimed row ready only when its token matches and an
object is stored at the row's own key, keeping the first hash for good; `fail`
gives a claim back; `hold` marks waiting rows `renderer_not_configured`. None
takes a storage key or an organization from its caller; the job that calls
them is a service-role site admitted by coordinator ruling W8-R43, and the
staff route that reads the table by W8-R44. Each revokes `PUBLIC`,
`anon`, `authenticated`, `service_role` and `tenant_guard` by name before
granting.
