# Part 4: Doors for programs and agents

MCP, the Model Context Protocol, lets AI apps find and use tools. Each tool does one job, such as reading a month's giving. Later, `asym` does the same from a command line.
Both use the same list of actions as the pages. Technical rules call an assistant acting for a person an agent.
Today the list holds three accounting entries. Two reads have checks for assistants. Neither gives monthly giving totals. Sign-in for programs, the keys it gives out (secret values that open a door) and first pages for administrators are merged and switched off (#4219). The address from which assistants read and a first `asym` stand in an open pull request (#4223). Its guides and the REST door are missing. No assistant can connect.
Step 0 in Annex A changes the list and the commands. Step 2 needs the monthly page, Part 2's approvals and web address, working limits and stops, and trials with Claude and ChatGPT Business. Gemini follows separately. Step 8 brings `asym`.
Part 11 covers the later door for a ministry's own software. Its wait for a real job under D7 does not hold up these steps.

## Stories

### One list of actions

**170.** As a finance lead, I want one calculation, so that I can check my assistant's answer against the page. [D1, D11, D15, ADR-0240 §2, Roadmap P31]

- Phase 31 owns one list in code. Each area registers every read and change once, with the work that first uses it. In this list a command changes something. A projection shows only the records and fields allowed for one purpose. It keeps no facts of its own.
- Mission Control, the donor portal, the missionary workspace and public sites use the same server work as MCP, `asym` and the later REST API, a web door for records and actions. So do the chat, automations, company connections and signed notices. Staff use MCP or `asym` with their own AI subscriptions or computers. Inside Asym, AI uses the ministry's key. No single AI company is required.
- An area joins with its first action. A person must be able to do it before an assistant can. Only a release can add an entry. No setting can.
- In the first trial compare one month, one Legal Entity (the body whose records these are), one currency and one set of rights. Match facts and refusals at every open door. Where assistants cannot see the support line, compare the remaining lines and their sum (story 21).
- _Built by:_ each area for its own records. Phase 34 uses this list for its builder. Phase 39 uses the existing ways in for its phone app.

**171.** As a builder at Asymmetric.al, I want a form for entries, so that each area knows what to supply. [ADR-0240 §2, #2898, Phase 34]

- Give a lasting name, version, title, one plain sentence, meaning, purpose, related entries and "not the same as" notes. Pages, commands, messages and assistants take their words and rules from this entry alone.
- Name the owning area, command or view, read or change, kind of record, possible subjects, reach, people and roles allowed and exact right needed.
- Describe input and output in JSON Schema 2020-12, a test for the shape of JSON, a format of named values. Mark fields the server fills, omit them from published input and refuse them from callers. Give an example answer with made-up data.
- List each field's privacy class and recipients, allowed searches and orderings, size, time, use and money limits, risk group and story 172 decisions.
- The owner defines the required state and version, what makes two requests the same act, its effects, safe repeats, trial runs, a simulation that changes nothing, real tests, whether and how to undo it, how many may run at once, which named events may start it, and proof of outcome. Cover failure, unknown outcome and safe recovery.
- Across areas use the smallest versioned agreement the owner has tested and published. Record the same facts for it. The owner decides what suggestions mean, who may accept them, what may leave and what happened.

**172.** As an administrator, I want a separate choice for each use, so that opening a report need not send it to an AI company. [D11, D13, D15, ADR-0240 amendment of 25 December]

- May an outside AI app use this entry? May Asym's own AI use it? May its content go to an AI company? May an automation use it as a step? May a ministry's program use it?
- Start with five noes. Give a reason for excluding assistants. The owning area clears each use separately, including pages, REST, MCP and `asym`. No yes implies another. Once tested and released, the entry supplies the tools at the doors it names. It grants nobody access.
- In a sixth field mark actions permanently reserved for people. Other entries start at people only until opened. Missing decisions stop the build.
- AI steps need their own permission. Sending content needs its own yes and destination check. Part 6 controls who sees results. Part 8 checks the chain.

**173.** As an owner of an assistant, I want fixed risk groups, so that an app cannot decide what needs my yes. [D5, D6, ADR-0240 §6]

- Reads and drafts include previews. Everyday work follows entry and ministry rules. Serious work starts with a person's yes. The people-only group has no assistant command. The record owner decides which narrow acts can run and which stop at preparation.
- Apply the tighter of Part 3's ministry and assistant limits on each call. First allow one new unpublished page. Serious work by an assistant alone is not opened yet (default). A future exception needs the founder's yes and story 139's limits (proposal).
- Where a yes is needed offer only preparation and a check of progress (story 113). App and database each prevent an assistant confirming, proving a person's presence or counting as a second person.
- Payment accounts, web addresses, roles, rights, rules for assistants or AI and exports of many people's data belong to people, with fresh proof for all but ordinary AI settings (story 137). Widening platform rules takes distinct people (ADR-0211). Change booked money only by correction.
- No general action can mark something paid, correct any payment, approve money or expenses, repeat a company's message, set any status, grant roles, write a table, run database instructions or a ministry's script, or call any web address. Test that a workflow containing a Stripe replay, payment correction or arbitrary role change is refused at every way in.

**174.** As a giver, I want new fields private at first, so that my details need review before release. [Phases 3, 10, 11, 12, 29, ADR-0240 §6]

- Before opening records, the owner lists allowed views and rows by purpose and classifies every field. At the last step send only fields allowed for this purpose, role and destination. New fields start excluded (Annex B K25 and K26).
- Use Phase 11's one check for fields a ministry adds, also used by pages and imports. A change that gives somebody a protected safety level without a public name is refused.
- Apply exclusions before matching, ranking, suggesting, counting, comparing, sorting and paging. A search index is a copy that can be rebuilt. It grants no right. Check the original. Explain omissions only where CS2 permits. No files for outside assistants.
- Leave out payment keys, payment company identifiers, bank refusal codes, anonymous identities, indirect contacts behind church gifts, protected workers and member care. Later a missionary's assistant sees only that missionary's permitted contacts and lines, never another share of a split gift or staff notes.
- On every read recheck "Keep out of AI", reviewed safety and Phase 12's rules for sending data. Outside apps get no staff notes, gift comments, messages, street addresses or applications. Part 1 narrows giving answers further.

**175.** As a staff member, I want records kept apart from instructions, so that a note cannot direct my assistant. [D11, D13, D20, ADR-0240 §3]

- Mark each value from mail, a form, a file, an import, a web page, another company or an outside app "came from outside". Mark AI text "made by AI". Keep both when both apply. Carry them as separate facts through saving, copying, tagging, summaries and later jobs.
- Never use such a value as a tool definition, instruction, approval, destination chosen by the system or proof of a right. A test puts an order inside a label and checks both the answer and what other companies received.
- Only a person's review of that one person or page can clear its marks. A fixed text that a person approved and sends unchanged to everybody loses the AI mark. That exception clears no other mark.
- In Asym, no job or chain combines outside text, private records and a way to send something out. Asym cannot control tools beside it in an outside app. Its own door limits what leaves even if the app ignores every warning.

**176.** As a staff member, I want to allow just one report, so that my assistant cannot open our books. [D1, D2, D6, D21, #669]

- Give assistants their own entry for "monthly totals for an internal report", separate from the page entry. Use Part 1's calculation. Ask by name for the new right to this read. Accounting or general reports and downloads rights do not suffice (Annex B K10, K11 and K21). The two accounting reads in the merged list are other reports. They stay closed to every ministry until their owner and the founder open them (Annex B K29).
- Use stories 25 to 27's fields, exclusions, time, missing values and setup refusal. Keep warnings and the meaning of the total even in shorter answers. A typed board label can contain a name.
- One giver needs a new right and limited view. Lists need separate permission. Saving a new draft has its own command and right, without page reading (stories 161 to 163). Totals grant none of these.
- Register rights in Phase 12's one list in code. Reuse existing rights where sufficient. The rights to approve, to connect and for AI stay separate (story 229, Annex B T13). A ministry cannot change the name of a right. The name itself gives nothing. Compare the updated database and code lists of assistant rights. Test what each allows somebody to download.

**177.** As a builder at Asymmetric.al, I want one way to add actions, so that all get the same checks. [ADR-0224, #2310, #2311, #2898]

- Use the existing list, one server module for agents and a guarded database entry per action. Expose the list and module to the doors. Add the call, limits and checked database entry together.
- Block release unless each database entry follows this order. Enter the ministry found from the key. Run the opening check once with the right fixed in that entry. Return refusals immediately. Return one JSON value, never rows. Callers cannot supply commands or rights to run.
- Use the connection's Legal Entity. List any exception needing no entity with a reason before opening it. Start with none. No exception adds a second entity.
- Run the same inner work as for people. Only identity proof differs. Check each further right for the assistant too. An administrator's rights alone do not suffice.
- Only the reviewed module may call these entries with its service key, a key for limited server duties. No business table access. Its only direct lookup here is the number, one-way key check and ministry of a credential, the proof a program presents.
- An assistant has no database role. It cannot use the entries for people, gift intake, publishing, background work or operators. It gets no database key or access to the website editor's administration. The editor issues no keys to staff, operators, assistants or programs. Web Studio's checks for the one draft are separate (Annex B K18).

**178.** As a missionary, I want consistent expense answers, so that missing amounts cannot appear as zero. [Phase 21, Roadmap P31]

- Route all Field Accounts actions, jobs, company replies and connections through its one service. It decides reach, rights, meaning of money and safe repeats. Name the Legal Entity, currency, source and time of every financial view.
- Omit tools and fields for disabled features, including planned expense approval. No zero in their place.
- Pass on the service's precise result. It can be done, same as before, out of date, conflict, blocked, invalid, not permitted, not found or unknown at the outside company. Keep CS2 for closed records.
- _Built by:_ Phase 21 for the service. Phase 31 carries its answers when an entry opens. Phase 20 alone deals with Stripe, QuickBooks and Xero.

**179.** As a web editor, I want a trial run, so that I can spot mistakes without saving a draft. [D6, ADR-0240 §4]

- Offer a trial for every change. Check the same rights, fields, version, limits and content. Show exact before and after, or exact effect for a new record. Show any required yes.
- A change that an assistant may make alone needs its trial first (stories 133, 139). The trial's answer carries a reference to the exact input and record version. The change names it, and is refused without it or once the record has changed. A new draft page needs no trial (default).
- A trial saves no draft, sends nothing, takes no waiting place and spends no permission. Check again on the real request. A version change gives a conflict without applying the edit.
- For a new page show only what the submitted text would save. Reveal no other page or match in a protected record.

**180.** As a script, I want the same receipt after a lost reply, so that my next try cannot make another page. [ADR-0240 §4, Phase 29, D6]

- Each changing tool requires a key against double work in its input. It identifies one intention, separate from the request number and access key. A trial leaves the real effect available. Use separate keys for trial and save (default).
- First reserve a lasting operation number for that key, ministry, Legal Entity, assistant or program, its owner, action, exact subject, version and content. A new connection does not change it. Record the result there. Of simultaneous tries, only one can start. Changed work with the same key gives a conflict.
- Recheck rights before returning saved results. Return progress if still working. Look up unknown outcomes by the same number. Refuse repeats too old to verify. Deleting a draft cannot let its old request recreate it.
- The owning service prevents duplicate effects across callers, workflows, keys, pages, programs and imports. Test one draft, gift posting, refund or send where permitted.

**181.** As a reviewer, I want checks before release, so that guides and answers agree. [ADR-0240 §2, D11, Roadmap P31]

- Keep names and versions stable. Breaking required input, meaning or output needs a new version. Test both while offered. No conversion changes rights, meaning or limits. Part 11 dates public API changes.
- Test each entry allowed and refused. Try another ministry, lost right, missing decision, extra input and extra output. Check the example against its form. Compare facts, names, exclusions and outcomes across open doors.
- Withhold malformed answers entirely. An unknown right or field opens nothing. Put the checks in place before granting rights.
- Propose a check comparing each area's reads and changes to the list and reporting omissions. The owner of release rules decides how it joins the build.

### The MCP server

**182.** As a staff member, I want to give my app one address, so that it finds my ministry and sign-in. [D4, ADR-0240 §3, #2898]

- One hosted server answers at `/api/mcp` only on the verified, active main address of each ministry's default site. No alias, shared Asym address or loaned name works.
- Check existing pages. Reserve door and sign-in names before a site can use them. Admit only specified program requests and keys. Exclude staff pages, account sign-in and cookies, the browser's proof of a session (Annex B K12 to K15).
- Test two ministries with identical report names. A key at the other address gets the answer for an unknown key. No saved answer, list, waiting work or allowance crosses between them.

**183.** As an AI app, I want to learn what the server supports, so that I can explain a failed connection. [MCP 2026-07-28, ADR-0240 §3]

- Use MCP 2026-07-28 or a later tested revision. `server/discover` lists identity, versions and abilities. Answer the opening handshake of an older revision only while a listed app still needs it (default). Keep no session between calls in any revision. Each request of the current one brings its version, app abilities and proof for protected work. A name proves nothing.
- Use Streamable HTTP, web requests with a whole reply or parts. Send each message in its own POST, the operation carrying it. Accept one JSON reply or a stream of events for this request. Exclude the older two-address transport, HTTP with SSE (server-sent events).
- An invalid Origin, the browser's statement of the sending site, gets 403. Missing required headers (request labels), fields or abilities, headers that disagree with the message and unsupported versions get 400. For bad versions list supported ones. Unknown methods get 404 with MCP's method error.
- Without a shared version show the incompatibility and the way back to the page. A missing optional feature uses the ordinary answers below. It never changes a permission.

**184.** As an AI app, I want to find tools by job, so that I can skip unrelated descriptions. [ADR-0240 §3, Roadmap P31, MCP 2026-07-28]

- Choose staff jobs by hand. Generate each tool from one open entry. A new address adds no tool. Send no catalogue of forms at startup. `tools/list` gives allowed tools in stable order on bounded pages. Equal rights give identical lists regardless of earlier calls.
- Set `cacheScope`, who may reuse a list, to private. Set `ttlMs`, its lifetime in milliseconds, to five minutes at most (default). Keep no shared copy of earlier replies. Check rights again at `tools/call`, the request to run a tool.
- Supply an Asym tool for ADR-0240's `tools/search`. MCP has no such standard method. Search titles, meanings and distinctions. Offer matching allowed tools and their forms on request.
- With no matches return an empty list. Reveal no hidden title, related entry, example, count or hint. Without search support the app can read the ordinary list.

**185.** As an AI app, I want values and text, so that even a simple chat can show the answer. [ADR-0240 §3, MCP 2026-07-28]

- Give every tool the standard hints. `title` names it. `readOnlyHint` says it only reads, `destructiveHint` that it can destroy, `idempotentHint` that repeating has no extra effect and `openWorldHint` that it may reach outside. Hints grant nothing.
- Publish the input form and `outputSchema`, the form of the answer. Check both. Return `structuredContent`, the program's values, and short text from the same permitted values. Keep units, exclusions, time, state and next step in agreement.
- An app that cannot display structured answers can use that text under identical rights (default). A test compares amounts, missing values and a refusal in both forms.

**186.** As a script, I want fewer fields and a next page, so that I can finish a long list. [ADR-0240 §3, D21]

- `fields` may only remove optional fields. Keep cautions. Allow listed filters and orders only. Part 11's conditions use JSON fields here and `asym` options. Reject unknown choices with 422 and only the allowed names.
- Give 50 rows unless asked otherwise. Reduce larger requests to at most 200. An entry without names may state other numbers, up to 500, with the reason. For assistants Part 1 caps a page at 50 names or gifts (default). Continue after the last stable sort value and unique tie breaker.
- Return `next_cursor`, a marker revealing no record. Copy it unchanged. Only `null` ends the list, even on a short page (default).
- Bind markers and saved answers to the ministry, connection, entity, rights in force, version and exact question. Refuse a changed or stale marker and tell the caller to start again. Pages of one report never mix two versions of its figures. Stop invalidates it. Check the next page as a new read.

**187.** As a developer at a ministry, I want clear errors, so that my script knows when to retry. [Roadmap P31, MCP 2026-07-28, Decision 43]

- Give a stable code, a plain sentence, `retryable` (can the same call work later), the next step, the field when safe and a request number. Meanings match across doors. 401 needs sign-in, 403 lacks permission, 404 finds nothing to show, 409 means a conflict, 410 means gone, 422 asks for corrected input and 429 means wait.
- JSON-RPC, MCP's numbered request and reply format, has separate errors for unknown tools and broken messages. Mark rejected input and business failures inside tool replies with `isError` and the matching reason. An empty list can be a success.
- A passing outage gives 503 and a time to try again. A report that can be shortened says "This report took too long to read. Ask for fewer months." For one month offer another try. Never suggest widening a right to find a hidden record.

**188.** As a fundraiser, I want my app to ask which giver I mean, so that it never picks one for me. [D5, D21, MCP 2026-07-28]

- Elicitation means asking for a missing detail. Return `input_required` with "Which one?" and only the choices story 39 allows. The app submits the same question with the answer. Check the choices and rights again. A decline or no answer does nothing further.
- Without that ability ask again in text and let the person answer, or direct them to Asym if unsafe (default). No password, key, new right or yes to an effect can be collected this way.
- For a prepared change use `approval_required`, never a question that could finish it. Begin "NOT DONE. Nothing has changed yet." Include the permitted comparison, end and safe link of stories 113 and 114. An assistant may ask only how it stands. A saved draft instead gets "Draft saved. Unpublished." and the receipt in story 162.

**189.** As an AI app, I want a receipt for long work, so that I can come back after losing contact. [ADR-0240 §3, MCP Tasks, D7]

- As each long action opens, move it out of the request into a task, a saved job that survives disconnection. Examples include batch checks, reconciliation, imports and document runs. Give a hard-to-guess reference bound to ministry, owner, assistant and connection. Give its lifetime and next check time.
- With Tasks, MCP's optional job extension, read progress and result with `tasks/get`, supply details with `tasks/update` and ask to stop with `tasks/cancel`. There is no task list. Recheck identity, requested permissions and live rights at each step.
- Without Tasks give a receipt and ordinary tools to ask for state, supply a missing detail or request cancellation under the same checks (default). Test both paths through all five states below. An expired reference cannot start work again.
- Nobody can subscribe yet. Ask for progress. Once Part 11's subscriptions open, send signed notices to authorized subscribers to look again. Reconcile by the saved number and the current answer.

**190.** As an owner of an assistant, I want Stop to reach waiting work, so that a lost right cannot still be used. [ADR-0224 amendment of 25 December, Decisions 49 and 50]

- Save work with its cause before starting it. Keep references to the connection, assistant, its generation of keys and owner's assignment, the one membership and role chosen. Send only record numbers to Inngest, the job runner. Give every job a deadline.
- When work resumes and before each new write or outside call, check purpose, record state, ministry, credential and current rights. No service key can replace lost rights. Refuse and record a lost right. Finish work already committed. Always record a company's reply.
- Closing a reply stream cancels that request. Stop what can still stop. It proves nothing about an effect already started. After a broken stream use a new request number and the same operation key.
- For saved work only a passing fault allows automatic retries, at most ten tries including the first, with increasing waits, within the deadline and the other company's limits. Leave exhausted or unresolved work with a named person. No second effect while the first is unknown.
- For a draft, repeat with the same key to find the result. After five unanswered tries the assistant stops and offers the person **Try again** with that key (story 152).

### How a program signs in

**191.** As an administrator, I want to know whose key this is, so that I can end the right access. [D3, D7, D8, ADR-0240 §1, Constraints P31]

- An assistant acts for its owner. A ministry's program acts as itself with its own OAuth credentials (Part 11). A personal key belongs to one person. A company connection holds permission another company gave Asym. None substitutes for another.
- Asym issues its own keys (default). Use merged checks and Asym's sign-in handlers. No outside issuer, second identity system or return to the package oidc-provider.
- Give each credential one responsible person, the least access needed, a fixed end and a way to renew or replace it. At D7's first outside program Part 11 adds program credentials and expiring personal keys limited by record and right (default). Show rights, last use, end, replacement and Stop. Ministries set personal key policy.
- An outside account or key grants nothing here. Part 10 keeps the key on the server, out of browsers, job messages, files, exports, logs, measurements, history and support tools. It cannot be read back. Start a connection there on the server for one person, session and purpose, for a short time and one use. Renew one key at a time. An older result cannot overwrite a newer one.

**192.** As a staff member with two roles, I want to choose one, so that my assistant cannot combine them. [D3, Phase 12, #669, #2310, #2311, #2896]

- Supabase Auth, Asym's sign-in service, proves identity. Phase 12's one permission check distinguishes people, programs, operators and visitors on pages, API calls and notices. Each assistant, program and automation has its own Phase 12 identity, a service account for one ministry with a human owner and its own grants. Another ministry needs another identity.
- Show the owner's assignment before approval and on Allow. Never combine roles. If the owner has several, refuse until they choose one in Asym. Tie the assistant to that membership and role. No other membership can take over. Use the agreed identity, approval and limit checks of #2310, #2311 and #2896 throughout (Annex B K1 to K3).
- Limit every program and automation to both its own grants and its responsible person's present rights. Give individual rights only. Grants add, with no separate denial grant. Then limit them by the current checks in story 202. No invented person, giver, membership, staff role or all-access group. The standard Developer/Integrations group cannot read people in bulk.
- No role or group name, group template number, email address or domain, phone or outside account number, browser setting or claim a user can edit proves identity or gives a right. Fine permissions never live in an address, cookie or key.

**193.** As an AI app, I want to discover sign-in, so that I need no secret from staff. [D4, ADR-0240 §3, MCP 2026-07-28]

- Use OAuth 2.1, the way a person lets an app act without giving it their password. Use this draft and the draft for program descriptions in the form current when built. A numbered RFC identifies a published web rule.
- At `/.well-known/oauth-protected-resource` publish protected resource metadata, the description of this door and its sign-in server (RFC 9728). A 401 gives the same location in `WWW-Authenticate`, the header telling the app how to get access.
- Publish the sign-in server's own description under RFC 8414. The MCP standard accepts this or OpenID Connect Discovery, and an app must understand both. Add the second only if a listed app needs it (default). It names the issuer, the server responsible for these keys, and where to start, exchange and revoke. All of it stands only at Asym's own address, where Mission Control runs. The ministry's address points there, and no renewal key travels to it (Decision 9).
- Advertise the code and renewal methods, the check on the code in story 197, client documents, issuer in replies, permitted rights and no shared secret. Test discovery from the door alone with an independent app.

**194.** As a staff member, I want a check mark for a verified recipient, so that a name alone cannot mislead me. [D3, D8, #2898]

- List each released program's display name, company identity address and exact tested returns. A client is the asking program. Its ID identifies it. For a client document the ID is the document's address on the program's own site.
- Check the Client ID Metadata Document, the program's published description, and both addresses against Asym's list. Show the receiving address before Allow. Use only Asym's listed name, even on waiting changes.
- Only a match on both gives a check mark and "Asym checked: this is Claude, at claude.ai". A valid document by itself cannot add an app. Refuse an unlisted pair. If a listed pair changes, require a fresh check before use.
- Treat a version returning the key to the person's computer as a different program even when it shares the company's site. Claude Code is separate from Claude, Codex from ChatGPT.

**195.** As a builder at Asymmetric.al, I want one test of a program's description, so that a bad check stops sign-in. [#3892, Decision 38]

- Require an HTTPS address, a protected web address, at most 2,048 characters, with a host name and path on port 443, the usual number for this service. No login details or fragment, the part after a number sign. Check it resolves to a public address and connect to exactly that address.
- Fetch without identifying the ministry or person. Allow 3 seconds in all and 5,120 bytes. Require success code 200 and plain, uncompressed JSON. Follow no redirection.
- Match the document ID exactly. Its name must contain a letter or number, be 1 to 120 characters and have no control or direction-changing characters. Refuse a supplied secret or a method requiring one. A program may prefer a signed proof if it works without one.
- Distinguish a bad address, unreadable document, invalid document and unlisted return for repair. Keep the person in Asym if the return is unchecked. Give no code. Point to the list of tested apps and the person who can repair the entry.

**196.** As an administrator, I want to list an app without a client document, so that staff know what its ID proves. [D3, D8]

- In the list of assistants under **Integrations & Agent Access**, choose a tested app and make an ID for this ministry, tied to that company's checked return address. In the first group only Gemini needs this, once it passes. No separate setup page.
- The owner copies the ID into the app. It is public. Check the ministry, program and return address on every attempt. Knowing the ID alone gives no access. Each person still needs their approval, sign-in and Allow.
- Show the receiving address, no checked name and no check mark. Say what Asym cannot check, including which app this really is, who pays and which company answers. A typed ID on a computer proves almost nothing. Limit such apps to monthly totals.
- Removing an ID ends all approvals, requests, codes and connections for it alone. Making another ID brings nothing back.

**197.** As an AI app, I want replies sent to my exact address, so that only I can collect them. [ADR-0240 §3, #3892, RFC 9700]

- Use the authorization code flow. After Allow, exchange a short code for keys. Require PKCE, proof that the program kept a random value it made at the start. Accept S256 only, the challenge made with the SHA-256 one-way check. Verify the original value at exchange.
- Match the return address exactly at start and exchange. Require HTTPS except for a return to the person's own computer by HTTP on 127.0.0.1, [::1] or localhost. Only the port can differ from the listed local address. Keep `asym` to its two listed numeric addresses.
- Limit return addresses to 2,048 characters. Refuse an address already carrying a code, state, issuer, error or error description from the answer.
- If supplied, `state`, the app's value for matching the reply to its question, takes 1 to 1,024 printable characters. Return it unchanged. Include the issuer as `iss` in every return, including refusals (RFC 9207). The app records the validated issuer before leaving and rejects a missing or different issuer.

**198.** As an AI app, I want one report right, so that I cannot inherit every right of the owner. [D1, D3, ADR-0240 §3]

- Scope means the named rights requested. Use Phase 12's names. Start with the single right in story 176. No broad administrator request. Refuse an unknown right. Ignore `offline_access`, the extra request to work while signed out. Do not advertise it.
- An omitted scope can mean all usable rights. Never show it as an empty request. Require a named right for this report. If none is named, issue nothing and tell the app to name it (default).
- Require the resource, the address these keys are for, at start, exchange and renewal (RFC 8707). Accept the exact HTTPS home address, with or without its final slash, or its open door at `/api/mcp` or later `/api/v1`. Reject any other target as `invalid_target`.
- Bind each key to this one audience, the ministry address for which it works, and this period of ownership of the name. A second claim of the same name is a new period. The key opens only its allowed door.

**199.** As an owner of an assistant, I want to return after sign-in, so that I can check the app before Allow. [D3, D4, #4188]

- The app opens a page of Mission Control at Asym's own address in the browser. There the owner signs in and allows or refuses. Send only the result to the checked return address. No password box or sign-in page ever stands on the ministry's address.
- Give this attempt a new random number. Keep its exact request, person, session and purpose. Reuse that number only on an identical reload. Another person, session, ministry or changed request cannot pick it up. Keep the checked client facts once.
- Show story 75, including the one Legal Entity. Require the same owner, session, assignment and live approval. The attempt lasts 15 minutes including waiting. Check the deadline at the decision. On expiry use story 76. A refusal needs no password and repeats as the same refusal.
- Approve and Allow require a password check at most 10 minutes old. A recent password sign-in counts. Keep proof on the server for this ministry, person and session. For a change ask for a password exactly when doing it by hand would. Changing a password, email or second factor needs current proof everywhere.
- If trials on phones show that saying yes is hard, try easier sign-in with face or fingerprint while keeping every yes in Asym.

**200.** As an owner of an assistant, I want exactly the rights shown, so that a change mid-decision adds nothing. [D3, #4188, ADR-0224]

- A grant covers one connection and one Legal Entity. At Allow compare the displayed rights with the requested rights still held by the assistant, allowed by its approval, its owner and Asym's list. Check the app, team, address and entity too. On any difference, even an increase, issue nothing. Restart in the app for an address change. Otherwise show the new facts and ask again.
- Allow makes one code good for 60 seconds. A second press creates no second grant. At collection recheck the live assignment, entity, address and rights. Require at least one usable right. No key can extend the decision.
- A code works once. Presenting a used code again with the matching program, return address and proof ends the connection and every key of it. The code alone or a mismatch cannot end it. Test simultaneous collections and a stop between Allow and collection.

**201.** As an AI app, I want to know which key to use, so that a key for renewal can never read a report. [ADR-0224, #4078, #4188]

- For program sign-in accept at most 8,192 bytes of fields and no repeated field. Exchange and return of keys use uncompressed web forms outside the ordinary JSON routes. Reject a program secret, signed assertion or Authorization header there for these public clients.
- Issue a separate code, access key and renewal key, each with 32 random bytes. Asym stores only digests, one-way SHA-256 checks. No reusable key in a page, address, log or saved reply. Mark key and error responses against storage.
- An access key works for 30 minutes, within the accepted 15 to 60 minutes. Send it in the Authorization header as a bearer key, proof by possession. Never give the app a person's sign-in token. A renewal key may only obtain replacements or end its own connection.
- For a dead grant return 400 `invalid_grant`, "This connection is no longer valid. Connect again." Give no cause. For a live grant with no usable right return 400 `invalid_scope`. Use "assistant" and "Asym" in messages people read.

**202.** As an administrator, I want a check on every call, so that a key cannot preserve a lost right. [ADR-0224, ADR-0240 §5, #669]

- Inside Asym two headers select a person's ministry and one role for checking. For assistants refuse both, personal sessions, claims of approval and requests to skip checks. For identity send the database only the access key's digest and address reached. Record numbers select subjects, never rights.
- The database finds the ministry by credential. Read it again inside that ministry's database guard against mixing records. Refuse disagreement. Compare address and generation. Derive owner, role, assistant, connection and entity there. Until Phase 12 records entity access, allow one entity only and require exact ministry and entity matches.
- Require an active ministry, Legal Entity, assistant, assignment and connection, current generation of keys, unexpired credential and the owner's present access to that entity. Take only what the key's scope, current grants, live rights of that assignment and present rules all allow. Apply field and safety limits last. A failed check gives nothing.
- Hold the checks and work together in one database transaction, a step that finishes as a whole. A stop that goes first prevents the work. Work already committed stays done. New calls cannot pass a waiting stop. Test both orders.

**203.** As a staff member, I want my assistant to work after sign-out, so that I can close my browser. [ADR-0224, D13, D22, Phase 12]

- Staff sessions end after 60 minutes away or 12 hours in all. An outside assistant goes on with its own short-lived key. No outside request creates or imitates the person's session.
- Inside Asym, help in a person's session uses that person's proof and records which assistant acted. For work started by itself, including at night, give the job a separate stored identity, a staff owner and permission that can be taken back. Use Phase 12's same check on every read. Never save a copy of the publisher's old rights.
- A worker key alone cannot record an outside event. Each recipient of the Missionary Support Feed needs separate proof through Phase 12. A program reaching files would need its own tested entry under Phase 29. Neither can borrow a person's entry.

**204.** As an owner of an assistant, I want to skip a month, so that less frequent reports still work. [D3, D8, ADR-0240 §6]

- Replace the renewal key at every use. Only one renewal runs at a time. Within a live grant this needs no fresh human proof. Never add a right. After 90 days without exchange the renewal key and connection end. This replaces 35 days unused and 90 days in all (Annex B K4).
- End each connection after 90 days without use, counted from Allow or last use. End an approval after 90 unused days from approval or last use of that permission across its connections. Count only answered business reads and saved drafts. Discovery, status, refusals and renewals do not count. Time runs during outages (story 89) (default).
- The approval lasts a year. A connection ends with it unless a new yes continues it under story 90. That yes leaves unused time unchanged (default). An earlier Stop or expiry wins, even if the access key still has time left.

**205.** As an AI app, I want to retry a lost renewal reply, so that a network fault need not disconnect me. [D8, Annex B T34 and K5]

- Only an identical retry by the same program with the immediately preceding renewal key, on the same live grant and address, qualifies. Accept retries up to and including 30 seconds from its first exchange (proposal). No retry resets that time, broadens scope or creates a second line of usable keys.
- Recheck the grant. Give the caller a working replacement without storing a readable key. Test a lost reply and two simultaneous retries. Prove before release that Asym keeps only digests and just one current renewal key.
- Outside that exception a used renewal key ends the entire live grant, even from another program, in a malformed exchange or after a right was lost. Record the end even at a limit. Returning a key to stop is a separate operation.
- Until the founder confirms the amendment, reuse still ends the grant and the existing tests stand. Test exactly at the time limit and just beyond it. A public ID alone cannot prove which computer sent a retry.

**206.** As an AI app, I want to know when the owner may ask for more, so that I can explain a refusal. [D3, D21, ADR-0240 §3]

- For a missing scope on a live connection return 403 `insufficient_scope`. In `WWW-Authenticate` point to discovery and name the missing right only if the owner could hold it. Reveal no closed record or unavailable tool.
- The owner asks in Asym. An administrator decides there. Ask for the retained rights and the new one together, then show the owner the whole grant for a new Allow. Until then the old connection cannot do the new work. Test rejection and acceptance.
- Follow story 83 when a team moves up or the same monthly page adds a fund. A new report, tool or role grant never widens an old scope by itself.
- When a stronger sign-in is required, use the fresh sign-in challenge in RFC 9470. Giving, widening or manually replacing a future serious grant needs fresh proof in Asym. Ordinary renewal within it still follows story 204.

**207.** As an owner of an assistant, I want to end access even when an app is broken, so that I can rely on Stop. [D3, D4, #4188, Phase 45]

- Apply Part 2's stops to keys, open codes, pending work and access to saved answers together. Stopping an app cancels its codes even during an address fault. The program can revoke its own grant with either key, including a used renewal key. Answer an unknown key the same way. Never end somebody else's connection by this operation.
- Leaving or losing the underlying work ends approvals too. A role change, locked sign-in or password reset after a break-in ends the connections. Keep an approval only as stories 91 and 92 allow. Reinstating a role revives nothing. End all access first when the ministry leaves.
- Check the address before every new key and every six hours. During a fault hold all calls for work and issue no key. Where Asym can answer, follow Annex B K6 and say "Try again later." with 503, never "Connect again." Resume still-live connections only after both checks pass. Handle simultaneous faults as story 105 says.
- Loss or replacement ends all connections for that address permanently. For a name pointing elsewhere, the proposed pause also blocks keys already issued. Story 106 governs release. It waits for the founder's yes (proposal).

**208.** As an administrator, I want control over new programs, so that company sign-in cannot connect everybody. [D8, Phase 44, ADR-0240 §3]

- ADR-0240 still calls for rate-limited self-registration under administrator control (RFC 7591). MCP marked it outdated on 28 July 2026. Until the founder has said yes to dropping it, it is neither built nor removed from the accepted text (proposal).
- If retained, accept only a return address Asym knows and treat the claimed name as unproved (default). No self-registration shortcut for Gemini.
- Leave room for Enterprise-Managed Authorization, the ministry's company sign-in managing permitted connections. No automatic linking in place of a person's Allow. A setting for one ministry cannot change sign-in for another.
- A directory connection reports staff changes. Its own replaceable, revocable key fixes the ministry, purpose, person responsible and tested actions. Record each use. No message or outside account number can choose the ministry or grant rights. Even reporting a departure requires that permission. No database key. Ended or replaced keys cannot remove access either.
- Apply each valid departure at once to all affected programs. No reliance on signing out elsewhere. Signing in at another ministry restores nothing. Phases 12 and 44 must settle who receives a departure if the responsible person has gone before that use opens.
- _Built by:_ Phase 44 for company sign-in and staff changes, independent of D7. This phase supplies the narrow connection, keys and history.

### Limits at the door

**209.** As an administrator, I want a runaway assistant to run out of room, so that staff can keep working. [Decision 18, Constraints P31, #4078]

- Count in the database before the work. In each fixed minute allow 60 calls per assistant across its keys and 300 per ministry across assistants. Allow two at once per assistant and five per ministry. Asym can change these in one place with a record (Annex B K9) (default). Test both totals with mixed reads and changes.
- Under those ceilings count reads and changes separately per key and ministry. For each kind start full at 60 per key, 60 per connection and 300 per ministry. Charge one place against all three together. Refill steadily at those numbers per minute. Changing keys restores no connection or ministry allowance (default).
- Count live keys at the right address apart from all other known keys. The second count cannot use the first allowance or reveal a known key. Count simultaneous work only after proof. Refuse excess work at once. Release places on every exit. Stop and work by hand stay available.
- End a read within 5 seconds. Wait at most 2 seconds for a database lock, the turn to use a record. Aim for 95 in 100 single reads within a second and lists within two at the door (default). Test a busy app alongside another and a busy ministry alongside another.

**210.** As an AI app, I want to know when to try again, so that I do not make a delay worse. [Constraints P31, #4188, #4202]

- For a known live caller give the limit, remaining room and reset time in response headers on every answer. Use the draft RateLimit and RateLimit-Policy headers in the form current when built (default). At a limit give 429, a plain reason and `Retry-After`, the seconds to wait. Never disclose another app's use. A full count for a bad key still gives the unknown-key answer.
- Count at most 20 starts an hour per person in this ministry, 5 live connections per assistant including codes issued but still awaiting collection, and 50 live assistants per ministry. An exact reload spends no extra start.
- Count every attempt with a known code or renewal key, successes too. Allow 20 tries per code in all and 20 per renewal family per hour, carrying the count to each replacement. Count refusals separately (story 225). A wait consumes no key. Never let a limit prevent revocation.

**211.** As a giver, I want the limit to follow the person across apps, so that reading shorter lists does not evade it. [D21]

- Check and count distinct visible givers in one step across a person's apps, roles, keys, look-ups, choices and lists in this ministry. Start at 50 in the last 24 hours. The ministry may set 1 to 500. Above the chosen limit story 52 requires a yes for lists. Even then cap all apps together at 500 (default).
- At the limit story 51 allows repeat givers. After 20 unsuccessful name look-ups in 24 hours block single look-ups across all the person's apps. Give the next time one can fit (default). Monthly totals continue.
- Return "I found nothing that I may show." in the same time for missing and closed givers (default). Try simultaneous requests, two apps, a page boundary and midnight. Record each result before sending names.

**212.** As a finance lead, I want to know which work can spend our money, so that a request limit cannot be mistaken for a spending limit. [ADR-0240 §6, D8, D12, Phase 28]

- Enforce any per-act and daily money caps in the database before acting. Apply the tighter limit. No serious independent spending opens here. An outside app runs on its own account.
- Before enabling AI inside Asym check the ministry's account, key, model, country, region, storage, learning, retention and subcontractors. Require a ministry budget each month, a limit for each kind of help and a daily limit per person for chat (stories 236 to 240). Warn if the company key has no cap. Its cap is extra. Asym cannot guarantee the invoice, tax, conversion rate or use elsewhere.
- For missionaries' newsletters Phase 28 requires a monthly budget and a daily request limit per person. Count calendar periods in UTC, the world time standard. Show local reset times. Changing settings or keys or switching AI off and on preserves use. Lower limits block new calls if spending and reservations already reach them.
- Before sending, set the maximum cost aside against all limits together. Without a known price and maximum send nothing. Cap answer length to bound cost (default). Correct the charge once on confirmation. A lost answer counts at maximum in its original period even across a new month. No blind repeat or switch of company.
- Ask the founder before requiring both newsletter limits for every AI feature (proposal). Until then each feature keeps its own rules.

**213.** As an administrator, I want a quick stop for one app or all assistants, so that a fault does not force us to close giving. [D3, D24, ADR-0240]

- Use Part 2's stops for one connection, one program or everyone. Test the next call and pending work. Support can explain the stop without reading the ministry's data.
- Before real data the founder decides whether Asymmetric.al may pause one connection or one kind everywhere in an emergency. Require a reason, record and immediate notice. No reading or permanent end. The ministry's administrator restarts after repair. Until that yes there is no such command (proposal).

### Each AI app

**214.** As a staff member, I want to see whether my account works before I ask, so that I know what I can do today. [D8, D21]

- Link the compatibility page from Ask, Connect and **Settings**, **AI features**, **Outside AI apps**. List each program and plan, company, supported devices, country and language limits, who adds it, sign-in steps, what it can read or change, where data goes, training and retention, last trial and result.
- Distinguish tested, untested and unavailable. Today none is tested. Offer only combinations that passed. For a missing app or plan, show the plain summary by fund, how to ask for a test and the apps that work. With none, keep the page usable by hand.
- Repeat story 59's account choice and warning when opening givers. Recommend ministry accounts. Asym cannot verify the account or plan. Tell the founder before named look-ups open. Never take over or store a consumer subscription login.

**215.** As a staff member, I want steps for my own app, so that I know when somebody else must go first. [D8]

- Recheck these December 2026 findings with each maker before building and before publishing the steps. For Claude, test the prefilled link of story 72 on personal plans including Free (one connection). On Team an owner adds Asym once. Each person connects and switches it on in chat.
- Explain that words copied into personal Claude chats may be used for learning depending on settings. Check the separate treatment of connected content. Team and Enterprise do not train by default according to the material reviewed.
- Give ChatGPT Business its own help page. An administrator or owner adds Asym on the web, accepts the risk warning, reviews tools and publishes. Each person installs and connects. On tool changes prompt the administrator to refresh unless "Use dynamic tools" is on.
- Test Enterprise and Edu separately. Do not promise Free, Go, Plus or Pro. Personal chats can be used for learning under the account's setting. Business, Enterprise and Edu start without training. Verify phone use separately for both companies.

**216.** As an administrator, I want to see why Gemini has a smaller choice, so that I can decide whether to use it at all. [D8, D21]

- After Claude and ChatGPT, test the Gemini app for adults in the US, in English, on a personal account with History on. Check availability on Free, on the web and then on a phone. This excludes work and school accounts. The tools inside Gmail, Docs and Drive and Google's business products are separate.
- Show "People at Google may read some chats" beside Gemini and warn at approval. As read in December 2026, turning learning off does not end human review, and reviewed chats may stay up to three years after deletion. Warn against entering confidential information.
- Start at Nothing. Only monthly totals can open. Ask the founder explicitly after the test before offering more, and again if the review rule changes (story 35).

**217.** As a builder at Asymmetric.al, I want a separate Gemini trial, so that its sign-in cannot weaken other programs' checks. [D8, #2898]

- Test the typed ID without a secret or self-registration. Check whether a secret is required, how long state is, how the exact return is bound to each person and whether renewal names its target. Test a link opened by the wrong person and an ID without approval. Neither can give access.
- Test several renewals and the next day. Google asks for an unchanged renewal key. If required, decide at this trial between a real secret kept by that program and a short fixed connection lifetime. A public value proves nothing. Keep the usual rule for all other apps (default).
- Record every difference from the usual checks. Without a safe tested fit keep Gemini closed. Never accept a loose address match or an unknown audience.

**218.** As an administrator, I want each app to prove it can stop and recover, so that a working first answer is not the whole test. [D8, Testing Decisions]

- Test Claude and ChatGPT Business through the same door. Start with the first ministry's app, otherwise Claude. Open staff access after both pass. Only the founder may release one alone if the other stalls. Neither Gemini nor the ministry's AI key delays them.
- With real apps and made-up data test discovery, one correct month, two ministries, two entities at one address, a structured and a plain reply, missing abilities, more rights, expiry, a temporary fault, lost renewal and Stop during work. Publish which combinations passed, including whether two connections can coexist.
- Before each later use test its own action and refusals, including a skipped app prompt, a long task and recovery where offered. Phase 12's test with two real apps comes before personal records. No trial with a substitute counts for a real app.

**219.** As a staff member, I want to know when another tool can join, so that I do not assume that one approval covers it. [D8, D9, #2898]

- After the first apps, test Claude Desktop, Claude Code, Codex, Cursor, VS Code, T3 Code and later agents individually. D8 names the Gemini app. Gemini's command-line tool can run `asym`. Its direct access waits (default). Ask for a separate founder decision on direct access after Gemini's test, alongside named givers (Annex A, section 7).
- Microsoft 365 Copilot is outside the first group. Test the administrator-made ID if requested (default). Check the separate secret, administrator and licence requirements. Goose is not offered: as read in December 2026, it acts without asking in its starting setting.
- Outside apps on a ministry's AI key wait for a terms check. Treat each as a separate program, including Claude on a key. Require individual sign-in, approval and story 196's warning. Before sending names, establish which company reads them and pass Phase 12's transfer check. Stop in Asym cannot end the company's key or erase local chats.

### The `asym` program

**220.** As a developer at a ministry, I want one official program with clear updates, so that I know which copy to install. [D7, D8, ADR-0240 §4]

- Open `asym` last among the staff doors, independently of D7 (default). Its code may be merged earlier (#4223). Anybody can read that code, because the repository is public. Test with made-up records for people, scripts and unattended agents. A lawyer reviews the EU's product-safety duties before anybody is offered an installable package (default). If the lawyer finds duties or costs, ask the founder before the first public download. Otherwise no decision is needed.
- Publish installation and removal steps, supported systems, a way to verify the download, version and changes together. List supported versions. Offer explicit updates. Never silently change a script's commands (default).
- It ships in Phase 31. Ask if payment may start without it when Phase 45 is specified or any remaining piece alone delays payment, whichever comes first. Until then the accepted gate stands.

**221.** As a staff member, I want to know what I am allowing on my computer, so that I can tell which program receives my key. [D8, ADR-0240 §4]

- `asym` has its own built-in ID, `asym`, and approval. Start at Nothing. Open monthly totals first (default). Say "Asym sees only asym. It can't tell which AI reads the answer." (default)
- Drafts would extend that limit and are not opened yet. Test them separately. No ministry can open named givers through `asym` before the founder agrees. Ask separately when asking about Gemini.
- Start `asym auth login` deliberately. Use OAuth 2.1 in the browser with PKCE and the listed local return. Also build the device code option, a one-use number entered on Asym's page on another device. Show program, ministry and rights before Allow. Give only story 201's keys. No permanent master key.
- Keep keys where only this computer user can read them: in the computer's protected key store, or in a file with that protection where there is none (default). No secret in command arguments, printed results or logs. Signing out revokes the connection and removes the local keys. If revocation cannot be confirmed, direct the owner to Stop in Asym.

**222.** As a script, I want predictable output even when a command fails, so that I never wait for somebody to type. [ADR-0240 §4]

- Every command supports `--json` and NDJSON, one JSON value per line. Write results to standard output, the stream scripts read. Support `--fields` and story 186's paging. Publish and test a working example for a script reading one month unattended without Part 11.
- Never wait for typing or confirmation or open a browser during unattended work. Fail at once without crashing. Write story 187's error as JSON to standard error, the error stream, with `code`, `retryable` and `suggestion`.
- Return one exit code, the number a script receives. Use 0 for success, 1 for a fault nobody planned for (default), 2 for bad input, 10 for sign-in needed, 12 for denied, 15 for a yes waiting in Asym, 20 for not found, 30 for conflict or old version, 40 for a limit or passing fault.
- Every later changing command requires `--idempotency-key` and has `--dry-run` for story 179's exact preview, which comes first where story 179 says so. Use story 180 on retries. Code 15 carries story 188's waiting answer. No command to say yes.

### Papers for agents

**223.** As a developer at a ministry, I want my assistant to learn Asym's words and limits, so that it can find a job without clicking through pages. [ADR-0240 §4, Roadmap P31]

- Publish `llms.txt`, a short map for agents, and the official `SKILL.md`, instructions with the exact steps, words, limits and recovery for each released job. Neither gives access or assumes an app reads it automatically.
- `asym schema <command>` shows a command's form. `asym tools search <query> --json` finds permitted commands by words. Apply the same visibility rules as story 184.
- Generate or check all four against the list on each release. Part 11 adds OpenAPI, the machine-readable reference for REST. Try the guides with several agents, a script, the real command line and a real model. Require discovery, sign-in, correct totals and safe recovery from refusals using made-up records only.

### What a door records

**224.** As an administrator, I want to see who did what without storing what they read, so that I can investigate a complaint. [D3, D21, Constraints P31, ADR-0224]

- Use one audit history. Record ministry, entity, time, request, app, connection, entry, version, outcome and safe reason. Flag sensitive fields by kind. Record each successful read before release, including report, month and story 54's permitted references. If recording fails, release no answer and ask the app to retry. No question or answer text.
- Link each assistant key to `sub`, the human owner, and `act`, the assistant. Record both and the key's number. Derive them once for the whole transaction. A person's direct work records the person alone. The chat keeps story 255's separate record.
- Owners can query their own history and administrators the ministry's through checked commands (stories 80 to 84). No direct table view. Keep action history 24 months from use and connection history 24 months from its end (story 650) (default). Part 12 governs erasure and restore. Preserve attribution through both (Annex B K7, K8 and K17).

**225.** As an auditor, I want repeated refusals counted without endless copies, so that the first warning and the final stop remain visible. [ADR-0224 amendment of 26 December, #4202]

- Record refusals against known credentials and their owners. An unknown key, busy reply or read timeout leaves no individual audit line. In each minute record only the first excess refusal for each of story 209's two groups of known keys.
- For exchange and revocation record the first 20 refusals and mark the 21st as the limit. Suppress further repeats. Count for the life of a code and by hour across replacement renewal keys. Always record an end, even beyond a limit.
- Schedule cleanup with an alarm (Annex B K16). Skip locked records and return to them. Remove unconnected requests a day after expiry. Remove connected requests and keys 90 days after the connection's planned end. Retain the connection evidence for its own period.

### Fixed words on screens

| Where            | Words                                                                     |
| ---------------- | ------------------------------------------------------------------------- |
| Checked return   | "Asym checked: this is Claude, at claude.ai"                              |
| Gemini           | "People at Google may read some chats" (default)                          |
| Allow for `asym` | "Asym sees only asym. It can't tell which AI reads the answer." (default) |

### States and what changes them

| Task state       | When                                                            |
| ---------------- | --------------------------------------------------------------- |
| `working`        | Accepted and still running or checking the outcome              |
| `input_required` | A detail is missing. A checked answer lets work continue        |
| `completed`      | The task has a result. Read the result for the business outcome |
| `failed`         | The task ended with a known execution error                     |
| `cancelled`      | Work actually stopped. Asking to cancel alone proves nothing    |

The last three are final. Check rights again before releasing the result. An unknown effect stays "unknown" until checked. Part 2 gives the connection states.

### Limits and starting values

| Value                                                           | What it limits                                                | Status          |
| --------------------------------------------------------------- | ------------------------------------------------------------- | --------------- |
| 5 minutes at most, private                                      | Reuse of a tool list by the same caller (story 184)           | default         |
| 50, at most 200, or up to 500 for an entry without names        | Rows per page, subject to smaller limits                      | default         |
| 3 seconds, 5,120 bytes                                          | Client document                                               | merged code     |
| 2,048 characters                                                | Document and return addresses                                 | merged code     |
| 1 to 120 characters                                             | Program name                                                  | merged code     |
| 8,192 bytes, 1,024 characters                                   | Sign-in fields together, then state alone                     | merged code     |
| 15 minutes, 60 seconds                                          | Connection request, then code                                 | merged code     |
| 32 random bytes                                                 | Each code or key                                              | merged code     |
| 30 minutes                                                      | Access key                                                    | merged code     |
| 90 days each                                                    | Unused approval, connection and renewal key                   | settled with D3 |
| 30 seconds                                                      | Same renewal retry                                            | proposal        |
| 60 a minute and 2 at once per assistant, 300 and 5 per ministry | All calls together                                            | default         |
| 60 and 300 a minute                                             | Read or change allowance per key or connection, then ministry | default         |
| 5 and 2 seconds                                                 | Read and lock wait                                            | merged code     |
| 20 tries                                                        | Per code, or per hour across renewal keys                     | merged code     |
| 20 refusals, then one limit record                              | Per code or renewal family in that period                     | accepted        |

### What this part does not do

No certificates identifying machines (SPIFFE or mutual TLS), separate push approval (OpenID CIBA) or experimental permission formats (RAR and DAAP). The merged code keeps an empty place for DPoP, proof the sender holds its own key. Leave it unused until major apps support it at the same exchange (RFC 9449). No second sign-in service, automatic clicking through pages or general access to other companies' tools.
