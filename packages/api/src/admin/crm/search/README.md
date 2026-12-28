# Mission Control record search

`GET /api/admin/crm/search` accepts `q` (2 to 100 Unicode code points after trimming), `recent` (up to 20 comma-separated party IDs), or both. Each request requires a current staff assignment with `admin.crm.manage` in the selected organization.

Search matches the staff-facing party name or a readable donor email or phone number. The phone is the first nonblank value in phone, mobile and work phone order, as shown in the list. Only the alias can match for a protected worker. Each party appears once. The response groups up to 20 records by kind, separating churches from other organizations. It includes the label, lifecycle status, party and donor IDs, match source and recent flag. It omits snippets and contact values.

With a term, readable matching recent IDs take priority in the supplied order before the result limit. An unrelated, unknown, foreign or protected ID gives no ranking boost. Other archived matches follow all unarchived matches. Within each tier the search favors exact names and names starting with the term, including word starts, then other exact and prefix matches, trigram similarity and last edit. Ties between protected aliases use the party ID because a private edit can change the timestamp.

For common terms, each of five probes contributes up to 128 candidates. Exact names and word starts have their own allowances, separate from name substrings and typos, email and phone. Up to 20 recent IDs are checked independently against both sources. A common email domain cannot displace a matching name from the candidate pool. When a probe has more than 128 hits, the search ranks a subset of those hits.

The palette keeps the last 20 distinct party IDs in browser storage scoped to the signed-in user and organization. Record links can call `rememberCrmRecord(partyId)` from `@asym/database/hooks`. With no term, the endpoint resolves those IDs against the current staff list, omitting merged and inaccessible records. Both staff archives and withdrawn imports carry the Archived label. Pages and funds keep their existing positions.

Keep this endpoint and response contract if search needs to cover notes or communications bodies, support multilingual stemming, or serve tenants beyond about ten million rows. Those changes need a fresh review of readable fields and ranking. Consider a hybrid with `tsvector` or a dedicated search service behind this endpoint at that scale.
