## AL-2671 own linked records (CRM notes, map markers and Eve run records)

| Function                                                                                                           | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `tenant_guard.append_eve_audit_event_for_session(uuid, jsonb)`                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.create_crm_note(uuid, uuid, text, text, text, text, text, text, uuid)`                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_eve_governance_decision_for_session(uuid, jsonb)`                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.upsert_admin_location(uuid, uuid, text, double precision, double precision, text, text, text, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357364341_al2671_own_linked_records.sql` changes no signature,
owner or grant. A new CRM note, a new or changed map marker link and an Eve audit
row accept only a record of the caller's own organization, and an unknown ID gets
the same refusal as another organization's. Recording an Eve run names the
organization in its update branch.

The rollback file restores the earlier bodies.
