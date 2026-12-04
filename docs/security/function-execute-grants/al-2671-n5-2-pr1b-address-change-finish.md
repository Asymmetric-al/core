## Function replaced by AL-2671 (N5 part 2, pull request 1b, a change of address is finished only on the name its links were issued for)

| Function                                                                                         | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------------ | -------- | -------------------------------------- |
| `tenant_guard.finish_address_change(uuid, text, text, bytea, bigint, text, uuid, uuid, boolean)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20261214010200_n5_2_address_change_finish_host.sql` re-creates the function with CREATE OR REPLACE as `tenant_guard`, keeping its owner, signature and grants. It refuses a link whose stored host is no longer the Core name its surface is mapped to, as the other link and landing guards have done since `20261212010100`.
