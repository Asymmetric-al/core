## AL-2685 WP12 monthly checkout

| Function                                                                                                                  | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.begin_recurring_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text)` | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.signed_in_recurring_gift(uuid, jsonb, jsonb)`                                                               | DEFINER  | `service_role`, `tenant_guard` (owner) |

Migration `20270235010000_wp12_intake.sql` replaces the two monthly checkout
bodies. The existing service-only wrappers resolve the tenant from a claimed
host or the first designation. The definer checks admission, freezes the terms
and queues one subscription. No role gains execution or direct table access.
