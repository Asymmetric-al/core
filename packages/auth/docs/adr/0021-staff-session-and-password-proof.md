# 0021. Staff sessions and password proof

Accepted for AL-2671, N6 part 2, 3 December 2026.

Core limits a staff session to twelve hours from its creation in Supabase Auth and sixty minutes since its last admitted activity. The private ledger uses the provider's session ID, which stays stable through access-token refresh. A first request uses the session's creation time as its initial activity. An existing staff session can therefore require a new sign-in on release. A donor-only login can use the donor portal beyond both limits.

The database takes its own time after locking the ledger row. At either deadline it records the end permanently. Overlapping admissions whose arrival is already covered by another recorded activity share that write. Proof lookups and the command owner's two read-only predicates leave the activity time alone. A proxy handling an expired cookie session requests local sign-out, clears the host's session cookies and document signal, and disables caching. Pages redirect with 307 to a Core-controlled login. Staff APIs, Web Studio and Eve answer 401. The operator area's independent AAL2 admission still applies.

Core's password endpoint verifies the identified person's current password through the cookie-free verifier and sign-in reservation. The privileged writer checks the live staff membership and session again. The proof belongs to that organization, login and session for ten minutes. The method is stored as text with an allowed-value constraint so another method can be added without rewriting existing rows. A guarded HTTP operation checks proof before performing work. A refusal opens the Mission Control prompt on a Core-controlled name. The person retries the action after confirming their identity.

This amends the password-setting recommendation in the plan's Appendix E. Keep `secure_password_change=false`, `jwt_expiry=3600` and refresh rotation enabled. Core verifies the current password without sending provider mail. Sign-in and callback routing on organization-owned names belongs to N5 part 2.

**Release dependency.** Direct authenticated PostgREST commands still need enforcement inside the database. The companion can call `private.staff_session_is_current(user_id, session_id)` and `private.staff_proof_is_fresh(tenant_id, user_id, session_id)` as `tenant_guard`. Use the verified caller and session for both. The functions answer a boolean without extending either deadline.
