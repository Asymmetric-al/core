## AL-3339 ISM-49 Eve model-policy versions older than the catalog

| Function                                                              | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.eve_model_policy_versions(integer, integer)`                 | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_eve_model_policy_versions(uuid, integer, integer)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_eve_model_policy_versions(uuid, integer, integer)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357369000_al3339_eve_model_policy_versions.sql` adds the three functions. They page the shared platform model-policy versions older than the ones `public.read_eve_model_policy_catalog` lists, keyed on the version, so that an operator can evaluate or activate an older version. The grants match the catalog's in `al-2677-wp4b-wave2b-eve.md`. The guard function opens with `tenant_guard.begin_eve_operator_command(p_tenant_id)`, as the catalog has since `20270145010000_al2910_eve_operator_only.sql`.

The rollback file drops the three functions.
