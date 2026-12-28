# Mission Control record search

`GET /api/admin/crm/search` accepts either `q` (2 to 200 characters) or `recent` (up to 20 comma-separated party IDs). Both require a live staff assignment with `admin.crm.manage` in the selected organization.

Search matches the staff-facing party name or a readable donor email or phone number. Only the alias can match for a protected worker. Results prefer exact matches, prefixes, trigram similarity and then the most recent edit. Ties between protected aliases use the party ID because a private edit can change the timestamp. Each party appears once. The response groups up to 20 records by kind, separating churches from other organizations. It includes the label, party and donor IDs, and the match source. It omits snippets and contact values.

The palette keeps the last 20 party IDs opened through search in browser storage scoped to the signed-in user and organization. Opening the palette resolves them through the current staff list and drops merged, archived and inaccessible rows. A typed query moves only matching recent IDs to the front of the record groups. Pages and funds keep their existing positions.

Keep this endpoint and response contract if search needs to cover notes or communications bodies, support multilingual stemming, or serve tenants beyond about ten million rows. Those changes need a fresh review of readable fields and ranking. Consider a hybrid with `tsvector` or a dedicated search service behind this endpoint at that scale.
