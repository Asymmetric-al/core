## AL-3339 ISM-24 — Mission Control automation rule saves

| Function                                                                                                              | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.save_mission_control_automation_rule(uuid, uuid, text, text, jsonb, jsonb, jsonb, text, boolean, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270278010000_al3339_ism24_automation_rule_save.sql` replaces the command in place. The public wrapper, membership checks and privileges stay the same. The command accepts only disabled rules because it has no trusted preview, test run or activity log evidence. Omitting the status preserves an inactive status. A rule already marked active requires an explicit inactive status, such as `paused`, so a save cannot leave it marked active and switched off. The migration leaves stored rules untouched.
