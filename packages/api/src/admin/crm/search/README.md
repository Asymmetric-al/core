# Mission Control record search

`GET /api/admin/crm/search` accepts `q` (2 to 100 Unicode code points after trimming), `recent` (up to 20 comma-separated party IDs), or both. Each request requires a current staff assignment with `admin.crm.manage` in the selected organization.

Search uses the first 200 characters of the staff-facing name, 320 of a readable donor email and 60 of the first nonblank phone, mobile or work number. Each index starts with the organization ID. The search uses adjacent pairs for two-character terms. Longer terms with no searchable trigram, such as `...`, return no records. Similar spellings can match names with at least five letters separated by spaces, commas, hyphens or apostrophes.

Each party appears once. The endpoint groups up to 20 results by kind, separating churches from other organizations. It returns a label, lifecycle status, available record IDs, list access, match source and recent flag. It omits snippets and contact values. The SQL readers cap results at 50.

With a term, matching visible recent records come first in the order supplied, including recently opened archives. Active and inactive matches follow, then archives. Within each tier, exact names, emails and phone numbers come first, followed by names starting with the term, other words starting with the term, literal substrings and similar spellings. Ties use the latest edit first and then party ID. Protected aliases use only the ID to break ties because a private edit can change the timestamp.

Each of seven indexed lookups considers up to 128 candidates, taking unarchived hits first and filling up to 20 spare places with archives. Exact names, emails and phones each have a separate allowance. Which records make the cut among more than 128 equal hits is unspecified. The lookup checks up to 20 recent IDs separately.

The palette stores only the last 20 distinct party IDs for the signed-in user and organization. Record links can call `rememberCrmRecord(partyId)` from `@asym/database/hooks`. With no term, the endpoint resolves these IDs against the current staff list, omitting merged, withheld and inaccessible records. A protected person with a public alias appears by that alias in the empty palette and gets no recent boost when searching. Only the alias can match. A protected result has no donor link and opens the worker page if available. Otherwise it is disabled. The planned relationships target is `/crm/relationships?party=<id>`. Both staff archives and withdrawn imports carry the Archived label. Pages and funds keep their existing positions.

Keep this endpoint and response contract if search needs to cover notes or communications bodies, support multilingual stemming, or serve tenants beyond about ten million rows. Those changes need a fresh review of readable fields and ranking. Consider a hybrid with `tsvector` or a dedicated search service behind this endpoint at that scale.
