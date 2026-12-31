# Part 11: Programs a ministry brings

Nothing in this part is built until a real ministry names a recent job that somebody has watched (D7). The contract is written now so that other work leaves room for it.
A program is software the ministry brings itself. The API is the set of calls it can make to Asym. A notice, also called a webhook, is a signed message from Asym that something changed.
Today no such program can sign in. There is no catalog of events, sender, signature or record of deliveries. Personal keys also wait for the first outside program.
Step 9 of Annex A needs the ministry's own active web address, the list of actions in Part 4, the rights and privacy checks, and proof with made-up data. The switch starts off at each ministry.
Ordinary links and connections that Asym runs do not wait. Part 4 can build the list of actions earlier. Part 10 can build the events and signed hints it needs for the Missionary Support Feed. Neither opens this API.

### When this part opens

**543.** As a staff member, I want to show the work I do twice, so that Asym can fix the part I might miss. [D7, D19, Phase 30]

- In the first session on imports, ask the partner ministry "What do you copy from one system to another by hand, and what goes wrong when someone forgets?"
- Any ministry, including the one trying Asym first, or a software maker may ask. A ministry's own website counts too.
- The person who takes the request adds it to one list, even if the answer is a link or the work must wait. Keep the job, what goes wrong, who will look after it, what was seen and the decision together (default).
- The request list belongs to the people planning the work. Mission Control shows nothing about connecting programs until there is a connection to offer. There is no empty page.

**544.** As a builder at Asymmetric.al, I want to see the job once, so that I can tell what the ministry will still need after its move. [D7]

- Somebody watches a real, recent instance. It may be work by hand or work done through a link the ministry would lose. Once a year counts.
- Check that the job remains after the move and that one named person will look after the program. A problem with the move itself does not qualify.
- Build nothing for a ministry's own programs, including notices, until a job qualifies. The first qualifying job decides what to build. Record separately the program and partner, the first kind of record to read and any change to allow. All are undecided. A read allows no change.
- If there is still no such job when the monthly giving page works or on 1 July 2027, whichever comes first, the founder chooses again. The date (default) opens nothing by itself.

**545.** As an administrator, I want the simplest way to do that job, so that we have as little as possible to maintain. [D7, Roadmap P31]

- Try a link, a list to download or a weekly file first. For example, if Miriam copies gifts on Fridays and misses a later move, try an email to staff about moves (default).
- If that falls short, try a private connection for this ministry, with an adapter, a small translation between the two programs. Every connection must meet the rules and pass the tests below. A private connection cannot give access to single gifts without the founder's yes (story 546).
- One ministry can start the work. It cannot design the connection alone. At about five similar ministries with the same job, review whether to offer that operation to any qualified program (default). Five triggers no release.
- Do not choose a particular connection, its screen or its list of events on speculation. The examples below are for tests only. In the first release no ministry program connects or receives notices.

**546.** As a finance lead, I want to know what a planning spreadsheet could reveal, so that a small fund stays private. [D1, D2, D7]

- If the founder must choose again, suggest gifts to ministry funds without the giver (default). Sending fund totals instead would leave unexplained gaps wherever the monthly page hides a line.
- Single gifts stay closed. Ask the founder before opening them to a ministry's program **(proposal)**. Adding them up reveals the small funds that Part 1 hides.
- Exclude gifts with contact details. Each would send private information outside. Phase 20 owns accounting and Phase 32 owns newsletter lists. Neither grants program access.
- Stories 547 and 548 apply only with that yes and a job that needs it.

**547.** As a finance lead, I want an agreed starting figure for each fund, so that an old correction still leaves the spreadsheet right. [D7] (default)

- Register "plan a project" once and check it for this use. Allow only selected ministry funds. Leave out gifts for named missionaries. A fund linked to a protected worker cannot be chosen. If it becomes linked later, it goes silent without a reason.
- Asym works out the opening total for each allowed fund and currency, including its own treatment of older gifts. Agree on the instant and the matching starting number. A program cannot reconstruct this balance from past lines.
- From there, the program asks for one line per change to its share. Each gives the date, amount with its plus or minus, currency, fund and what happened, such as recorded, moved or refunded. Add the lines once to the opening figure to get Asym's figure at the same point.
- The lines never identify a giver or include contact details, notes or a wish to be anonymous. Only the allowed portion of a split gift appears. None of these lines goes in a notice.

**548.** As a staff member, I want corrections to reach the sheet as well as new gifts, so that I do not plan work against money we no longer have. [D7] (default)

- A move subtracts from one fund and adds to the other. If only the old fund is allowed, the program reads just the minus, for example "no longer in Kenya Water", with no destination. If only the new one is allowed, it reads just the plus.
- A refund subtracts the refunded share. An open payment dispute changes nothing. A loss subtracts the money. A later win adds it back. Extra money to cover fees has its own line.
- Imported gifts send no notices. Include imported gifts in the agreed start. If an import changes an existing balance, agree on a fresh start before treating the sheet as current again (default).
- Test a correction of an earlier month, a split across the boundary and each dispute result in each currency. Only compare totals for funds the program may still read.

### A developer's first steps

**549.** As a developer at a ministry, I want to try one read without using anybody's real details, so that I can see the whole exchange safely. [D4, D7, Roadmap P31]

- Start in a test ministry with made-up people and a separate verified address. Its keys, records and addresses for notices work only in the test. A live key fails there too.
- The guide names the job, its owner, the smallest read and who can allow it. An administrator connects the program for that test read alone (story 562).
- The REST API uses ordinary web requests to addresses for particular records or lists. Its base is `/api/v1` on this ministry's active home domain, the web address it owns and has connected to Asym (Part 2). There is no shared fallback.
- Use the sign-in details Asym publishes for that address. The program exchanges its identifier and secret for a short-lived access key as in story 563. A person's browser sign-in cannot take its place.

**550.** As a developer at a ministry, I want my first call and its answer side by side, so that I know when setup worked. [D7, Constraints P31] (default)

- This example uses the invented ministry at `give.river.example`. The test maps the address to its own server and supplies the key privately as `ASYM_TEST_TOKEN`. Only the test has this list. Examples show selected headers. Use the test key in place of `test-key`.
- `curl` sends a web request. Its default method, `GET`, reads. This line supplies the key in a header, separate from the address and body. `Bearer` means the key itself proves access.
- `200` means the read worked. The body is JSON, a text format for named values and lists. `id` identifies the record and `revision` its current state. A `null` next position ends the list. Save `through_number`, the point this starting view covers.
- Remove the key to get the second answer. Try again with a fresh test key. Neither attempt changes the record.

`printf 'Authorization: Bearer %s\n' "$ASYM_TEST_TOKEN" | curl -sS -i -H @- 'https://give.river.example/api/v1/sample?limit=1'`

```http
HTTP/1.1 200 OK
Asym-Version: 2027-01-01
Content-Type: application/json
Content-Length: 80

{"data":[{"id":"ref_Q2","revision":3}],"through_number":4815,"next_cursor":null}
```

```http
GET /api/v1/sample?limit=1 HTTP/1.1
Host: give.river.example

```

```http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer
Asym-Version: 2027-01-01
Content-Type: application/problem+json
Content-Length: 191

{"status":401,"code":"invalid_token","detail":"The key is missing or no longer works.","retryable":false,"suggestion":"Get a new access key and try again.","field":null,"request_id":"req_B7"}
```

**551.** As an administrator, I want to check the connection before relying on it, so that I can tell whether my program works. [D7]

- Test with someone who can set up Zapier. With the guide alone they must be able to connect, check a read, find a failed notice, repair it and stop.
- Show the actual result of the test read and, separately, the test notice and its receipt. If the receiver is still being checked, show that it is waiting.
- A ready-made Asym app in Zapier is not offered yet. Consider it only after three organizations ask (settled with D7).

### Reading

**552.** As a developer at a ministry, I want records to mean the same thing wherever I read them, so that the ministry can check my answer against Asym. [ADR-0240 §2, Roadmap P31]

- Each kind of record, called a resource, belongs to the area that keeps it. That area decides which actions are allowed and what each returns. Phase 31 builds and runs the addresses, sign-in and reference pages.
- Use only entries explicitly opened to a ministry's program in Part 4. Compare the same allowed fields under the same rights and purpose on the page, over REST, through MCP (the door for assistants) and through `asym` (the program used from a terminal).
- Each way out has a registered purpose under Phase 12. Check it for the read and for any later delivery. A financial answer identifies the Legal Entity (the organization legally responsible), source, currency and instant covered.
- Text keeps "came from outside" and "made by AI" through a read, a change and a later read, under decision 8. Receiving text from a program cannot turn it into an instruction.

**553.** As a reviewer, I want to check what leaves Asym, so that even a person with broad rights cannot pass on a closed detail. [Phases 3, 10, 12, ADR-0240 §6]

- API answers and notices pass the same check on what may leave. Start with the fields cleared for that purpose. Apply Phase 12 rights and program limits, then Phase 3 field rules and Phase 10 privacy checks before sending. Never copy the whole staff view.
- Nothing about a protected worker leaves, even an alias, fund reference or count. Nobody can identify an anonymous giver by a lasting number, a matched record or an error.
- Keep out payment credentials, payment company identifiers, raw bank refusal codes, other missionaries' shares, contact details behind a church's combined gift and member care. A missionary's access cannot bring out staff notes.
- A public rule cannot allow a private read or notice. Where Phase 10 allows only public fields, the owning area must clear the precise signed-in use through that same check before release. Until then leave it closed, even for a hint.
- No program key stands in for permission to use AI. The separate decisions of Part 4 and the exclusions in Part 6 still apply to an AI use.

**554.** As a developer at a ministry, I want to request only the fields I need, so that my program takes as little as possible. [ADR-0240 §3, Constraints P31]

- A field is one value on a record. `fields=id,amount,currency` asks for just those three values in each result (default). These examples use invented gifts. They open no gift read.
- Without `fields` return the usual allowed fields. A selection can only narrow them. Treat unknown and unavailable fields alike (story 557).
- Where it is safe to say that an answer is incomplete, say which permitted part is missing and how to try again. Otherwise give no hint, including in the length of the list or its next position.

**555.** As a developer at a ministry, I want my ministry's own fields to keep working after somebody changes their labels, so that we can improve our forms safely. [Phase 11, Roadmap P31]

- Generate the description for this ministry from Phase 11's one field list. Include only fields cleared for this API and this caller. The description gives each its true type, for example a calendar date with a date format.
- Use the lasting key of the field in reads, changes and automations. A new label changes none of them. Read only fields marked readable. Change only fields marked writable. A field that may be changed must also be readable. Being readable does not make a field writable.
- Refuse removal while a running automation or a supported API still uses the field. Show the uses the person may see and who can remove the dependency first. Retiring an API field follows story 573.

**556.** As a developer at a ministry, I want to select which rows to read, so that I can fetch one month's work. [D7, Roadmap P31] (default)

- A filter is a condition on a field. Each entry lists the allowed fields, comparisons, value types and sorts. An exact match looks like `fund=fund_123`.
- For November use `received_on[gte]=2026-11-01&received_on[lt]=2026-12-01`. The start is included and the end excluded. A date means a calendar day in the ministry's time zone.
- `status[in]=posted,refunded` accepts either listed value. A set has 1 to 50 values. Combine conditions with `&`. All must hold. Thus the three filters together select only posted or refunded November records for that fund.
- No free query text, nested conditions or general "or". Send the same conditions as ordinary JSON properties through MCP and as options to `asym`. The entry sets the same limits at all three doors.

**557.** As a developer at a ministry, I want an unmistakable refusal for a bad filter, so that a mistake cannot give me a wider list. [D7, ADR-0240 §3] (default)

- `sort=-received_on` puts the most recent first. Without the minus, the earliest comes first. Break ties by a lasting key. With no sort, use the entry's published stable order.
- An unsupported field, sort, comparison or combination, a repeated condition, a bad value or too many values gives `422`, meaning the request needs correction. Return the allowed names for this caller, never a list of hidden alternatives.
- Refuse the whole request. A valid filter that matches nothing succeeds with an empty list and no next position.

**558.** As a developer at a ministry, I want one way to continue a list, so that two rows with the same date both reach me. [ADR-0240 §3, Roadmap P31]

- Read 50 rows at a time unless asked otherwise, at most 200, or up to 500 for an entry without names that gives its reason (default). The answer gives `next_cursor`, a marker the program copies unchanged. It reveals no record details. Ask for `limit=50&after=<cursor>` with that marker (default).
- Continue after the last sort value and its tie breaker. Do not use page numbers. A final page has `next_cursor` set to `null`. A short or empty page alone does not end the list (default).
- Bind the marker to the ministry, connection, permitted view, operation, version, filters and order. Refuse a changed or expired marker with the same safe request to start again. Recheck rights on every page (default).
- To include changes during the read, use story 584. A page marker alone cannot do that.

### Changing

**559.** As a developer at a ministry, I want to try a change without making it, so that I can show exactly what would happen. [ADR-0240 §2 and 4, D5, D6]

- A write means a request to change a record. Open each one separately for programs, one record at a time. No permission follows from the draft page that an assistant may save.
- Every write offers a trial run. Apply the same checks. Show the permitted before and after, what else would happen, whether it can be undone and who must say yes. No record changes, no notice goes out and no work waits as a result.
- The real request is checked again. A preview cannot reserve a right or count as a person's yes. Where only preparation is allowed, return the waiting request under Part 3. Only the person in Asym can decide.
- Keep payment accounts, web addresses, roles, permissions, rules for assistants or AI and exports of many people's details with people. A program cannot loosen a limit, approve for a person or rewrite a booked gift. Its own sign-in grants no authority to move money.

**560.** As a developer at a ministry, I want a clear answer when two changes clash, so that I cannot quietly undo a colleague's work. [ADR-0240 §4, Roadmap P31]

- Return the record's revision when reading for an edit. To change or remove that record, give the expected revision. Creating a new record needs no previous revision.
- Missing a required revision gives `422`. Compare it again in the same step that saves the change. If the record has changed, answer `409`, a conflict, and leave it alone. If it is now closed, apply story 590.
- Read again, compare, run the trial again and send a new request only if still wanted. Never substitute the latest revision on the program's behalf. Test with two writers starting at the same revision. Only one new change may win.

**561.** As a developer at a ministry, I want to find the result after a broken connection, so that a second try cannot make a second change. [ADR-0240 §4, Roadmap P31]

- Send one fresh key against double work for each intended change, including a request to prepare one. Use the `Idempotency-Key` header in the form that is current when the part is built. Missing it gives `422`. A trial and a real change have different keys (default).
- Reserve the key for this ministry, Legal Entity, connection, acting identity and operation before work starts. Compare the intended effect, including target, values and expected revision, as the owning area defines it. Different content gives `409`.
- On an exact repeat check access first, then look up the saved result before testing whether the original revision is still current. Even two simultaneous requests must get one effect. Replacing an access key cannot create a second one.
- Save the receipt with the change. If still working, give the same reference to check. If the result is unknown, look it up by the original key, show "unknown" and keep another execution blocked. Tell the program when a person must check.
- Publish how long the area can return a receipt. If proof expires, block a repeat until that area checks the result. A change of version, a repair or an old request after recovery cannot authorize a repeat.

### Credentials

**562.** As an administrator, I want to connect one program at a time, so that I can see exactly what I am allowing. [D7, Phase 12, Constraints P31]

- In **Integrations & Agent Access**, choose the program and job. Name one responsible person who still belongs to the ministry, one Legal Entity and an end. Name a stand-in beforehand for a new connection if that person leaves. The stand-in gets no access by being named.
- Choose named reads and changes separately and the records they cover. Show what the program can see and do, what stays out and who answers for it. Refuse anything the administrator cannot grant or the owner cannot do.
- Warn before giving access that copies already taken cannot be called back. Record the decision and who connected the program. Give that administrator the credentials, the details the program uses to prove which one it is.
- A connection that lacks an owner, purpose, end or permission cannot be used. Record a failed setup and show the administrator what to correct. An assistant's approval cannot be reused.

**563.** As a developer at a ministry, I want my program to sign in as itself, so that it can work when nobody is signed in. [Constraints P31, ADR-0224, D4]

- Use OAuth 2 client credentials, the exchange of a client ID (the program's identifier) and secret for an access key. Read under Part 4 where this ministry's sign-in stands. The exchange is one for programs only, at Asym's own address (Decision 9). The program keeps the secret on its server.
- Request `client_credentials` as the kind of exchange and only the named rights for this API. The reply gives a bearer key, its lifetime and the granted rights. Use the key on reads and changes. Do not send the client secret with those calls.
- An access key lasts 30 minutes at most, ending sooner with the connection (default). For the next one the program proves itself again. It gets no personal renewal key.
- The key works at just the address, ministry, Legal Entity and connection for which it was issued. Check that address again at issue. If it does not answer, wait. Loss or replacement ends the connections under Part 2.
- Use the same Phase 12 check as the pages on each call. The database checks a digest, a one-way fingerprint of the random key. No sign-in key contains a list of rights to trust later. Before the first program opens, decide whether its keys are also tied to their sender or to listed network addresses.

**564.** As a staff member, I want a separate key for my own script, so that I can stop it without changing my password. [Constraints P31, D7]

- A personal key serves one person and one named script, a program they run themselves. These keys come with the first outside program (default). They are separate from a program's client secret, an assistant's sign-in and a company's permission given to Asym.
- An administrator can bar personal keys, restrict the records and actions they cover, shorten their life and end them. Start with administrator approval of each one. The person names the use, one Legal Entity, the rights and the end (default).
- Give the key once to that person. It expires in at most one year (default). Show the last use or say it has never been used. Both the person and an administrator can stop it.
- A personal key cannot substitute for a ministry's program, grant a wider read, approve a change or continue after the person leaves. A replacement is a fresh choice under the rules then in force.

**565.** As an administrator, I want to change a secret without losing service, so that I can replace it before it expires. [Constraints P31, ADR-0240 §6]

- Show a new secret once. A lost one must be replaced. Keep the client secret and personal key only as fingerprints in Asym. A signing secret that Asym must use again stays encrypted in the server store of Part 10.
- For a planned change allow at most two client secrets for the same connection. Show the agreed end of the overlap, no later than the connection's end (default). Try the new secret, see its last use separately and end the old one, or let the agreed time end it.
- Refuse the old secret and keys derived from it once it ends (default). Replacing a secret does not extend the connection, change its version, restore a right or start an old job. For a suspected leak, stop at once.
- Require fresh proof from the person in Asym for any grant, widening, manual replacement or change of credentials for serious unattended work, if ever opened. Routine exchange within the original permission grants nothing new.

**566.** As an administrator, I want to check a program's use, so that I know who is responsible and when to intervene. [D7, Constraints P31]

- On the program's line show who connected it and when, the owner and stand-in, allowed records and actions, end, last use, date of the API and whether a secret is being replaced. Show unused separately from a failed call.
- For each receiving address show the last notice confirmed and when, what failed, the next try, what waits, what is unknown and who can repair it. Distinguish no notices yet, no confirmed arrival yet and notices switched off.
- Give the person who can repair it **Send again** where story 583 allows it. Give the owner and administrators **Stop**. Keep the warning about existing copies visible beside Stop.
- Administrators can search the history by program, key identifier, owner, action, time, request number and outcome. Flag access to sensitive fields without their values. Record both the acting key or program and its human owner, distinct from a person's own click.
- Record issue, replacement, last use, changed rights, end and cause. Follow Part 12 for refusals, access to history and deletion.

**567.** As an administrator, I want a stop to cover work already waiting, so that the program gets nothing more from that point. [D7, Phase 12, Roadmap P31]

- One press ends the connection. End all its secrets, keys and rights at once, including both during a change. Refuse the next call, saved answer, read of waiting work, catch-up, try and manual resend. Do the same at expiry or when the ministry leaves.
- When a right is lost, block that work at once, including a delivery already waiting. Recheck at the last step before an effect. A new right of the owner never adds one to the program.
- Show who stopped it, or the cause, and when. Show any cleanup that remains at the other end separately. Asym cannot undo what the other end has taken.
- After a restore every connection stays off until its owner confirms it once with fresh credentials and the ordinary checks (story 633). Ended connections and old keys stay dead. Confirmation starts no waiting work **(default)**.

**568.** As an administrator named as a stand-in, I want to know how to restore the work when its owner leaves, so that nobody hands me the old key. [D7, Phase 12]

- The instant the owner leaves, the program stops for good. There is no grace period, transfer to the administrators or automatic hand-over. Inviting the owner back changes nothing.
- Show the affected work before a planned departure without delaying removal. Tell the named stand-in and administrators when the program stops (default).
- The stand-in can set up a new connection with an administrator, or alone if they are an administrator. Check all rights again for the new owner. Issue a new key, check the receiving address again and agree on a new starting point.
- If nobody can take over, show the stopped work to the remaining administrator. A new connection inherits no waiting work, position or secret.

### Versions

**569.** As a developer at a ministry, I want the same form of answer tomorrow, so that a release of Asym does not break my program. [Constraints P31, Roadmap P31]

- One date identifies a version of the whole API. Fix each new program or personal key to the ministry's default date. If it has set none, use the newest supported date (default).
- Each short-lived key inherits its program's date. An administrator may change the ministry's default for new credentials only. Display the effective date beside each one (default).
- Confirm the version rules before the first outside program or the first receiver of the Missionary Support Feed, whichever comes first. Until then the details can change. From then on, protect existing users when changing storage, access, versions or notices.

**570.** As a developer at a ministry, I want to try a new version for one call, so that I can compare it before changing over. [Constraints P31] (default)

- Give a supported date in the `Asym-Version` header. It wins for that request alone. Every answer names the version used, including an error. Before sign-in, errors use the published current form and disclose no ministry setting.
- An unknown date gives `422` and the supported dates. A retired one follows story 573. Never silently choose the closest date.
- Try a read and any allowed trial change at the new date. To switch, an administrator checks the ministry default, changes it if necessary and issues a replacement credential at the new date. Record the old and new dates. Do not move other keys, subscriptions or waiting work.

**571.** As a developer at a ministry, I want to know which additions I can safely ignore, so that I can keep my program working between releases. [Constraints P31, Roadmap P31] (default)

- An optional response field that the caller may see, an optional input whose absence changes nothing or a separate action can be added at the same date. Programs ignore unfamiliar optional response fields. No addition widens a permission.
- Removing or renaming a field, changing its type, requiring a new input or adding a possible answer outside a fixed list can break a program. Give the change a new date. Group such changes at most once a year.
- A different meaning needs a different field or action. No version can change the meaning of a gift, the person allowed to see it or the authority to change it.

**572.** As a builder at Asymmetric.al, I want to keep old formats separate from today's work, so that two versions cannot give different business results. [Constraints P31, Roadmap P31]

- Translate an old request into the current form before the single action. Keep current rights, field checks and limits unchanged. Convert the permitted answer back in small isolated steps, one change at a time (default).
- Test each step and the whole chain against the same records. Compare allowed and refused calls, amounts, dates, missing values, limits, conflict checks and the effect of a repeated change.
- If a step would lose meaning, keep the existing behavior available through its promised life. Do not approximate, invent a value or bring back a closed field.

**573.** As an administrator, I want notice before a version ends, so that our developer has time to move us. [Constraints P31, Roadmap P31]

- Publish the compatibility and retirement policy with the first API. Before the first outside program or the first receiver of the Missionary Support Feed, whichever comes first, the founder decides how long old versions work. Promise no lifetime before that decision.
- The working value is 24 months from notice of replacement **(default)**. A commitment needs the founder's yes **(proposal)**. Publish the old and new version dates, the changes, the last day, the first instant of refusal and a tested way to switch.
- From that notice on, show the dates in Mission Control and email the owner and an administrator. Include `Deprecation` (the date retirement was announced) and `Sunset` (when service ends) on affected answers (default).
- At the announced end answer `410`, meaning the version is gone, with the way to upgrade. Change nothing. A program can still name a supported date for one request. If the ministry's default has expired, ask an administrator to choose a supported date before issuing new credentials. Never upgrade silently (default).

### Events and notices

**574.** As a developer at a ministry, I want to know which changes I can follow, so that my program can ask for the right records. [D7, Constraints P31, ADR-0240 §4]

- An event is a fact the owning area has recorded, such as a change to one record. Publish a catalog, a list of the kinds a program may follow. For each give the owner, stable name, version, exact fields and types, when it happens, who may follow it and how to read the result.
- Publish what may be added safely and how to move to a new event version. A breaking change requires a separate version and advance warning under story 573. Choosing an API date for a call does not change the version at a receiving address (default).
- An event, a request to start a job and a command that changes a record have different purposes. Receiving any one grants no permission to do the others.
- Assistants check long work by reference (Part 4). No subscriptions open at first. After D7, a running agent may subscribe separately to signed, typed notices of permitted events, including job completion, only where explicitly allowed.

**575.** As a builder at Asymmetric.al, I want every covered change to leave its event safely recorded, so that a crash cannot lose the notice. [Roadmap P31, Constraints P31]

- Save the event in the same database step as the change. If that step fails, neither stands. If the same change returns its saved result, there is no second event.
- Use one envelope, the common fields around an event, in the style of CloudEvents. It holds the event identifier or ID, source area, type, time when it happened, event version and a reference to the subject that changed.
- For delivery, give each connection a reference it alone can use and a rising number for each allowed event in the order the changes became final. No global record number, skipped private event or other ministry's activity may be inferred. Numbers need not be consecutive (default).
- Preserve the link to the source event. Keep the event ID, number and occurrence time for the connection. Keep the exact version and subject reference for each address through every attempt. Record the time of the attempt separately.

**576.** As an administrator, I want to choose what goes to each address, so that unrelated notices stay out of my program. [D7, Constraints P31]

- A subscription selects events for one receiving address. An administrator chooses the address, event kinds and versions within the program's rights. Begin with none. A new kind is never added to an old choice by itself.
- Check that the address accepts notices for this connection before sending the first one. Use a test message with no ministry data. Require the receiver to return the check value sent for this test (default).
- Until that succeeds show that the check is waiting or failed, and how to try again. Replacing the address requires a new check and signing secret. Do not send the former address's waiting deliveries to its replacement (default).
- Check the subscription, purpose, owner, rights, safety of the subject and address again at every send. An administrator may stop a subscription at once. Record who stopped it and when. Cancel its waiting notices. Removing one choice does not switch off another address.

**577.** As a reviewer, I want the sender to check where it is going, so that a ministry can give it only a safe public destination. [Roadmap P31, Phase 45]

- Apply Part 10's check to tests and every attempt. Use HTTPS, the protected form of a web connection, on its usual port. Check the site's proof of its name. Reject an address with a password in it.
- Look up the network addresses every time. Refuse the destination if any address is private or reserved. Connect only to a public address just checked. Follow no redirect, even on a repeat.
- Limit the reply to 5 kilobytes (KB) and the wait to 15 seconds (default). Store only the safe result of the check. A failed safety check blocks delivery until repaired.
- These checks, story 591's limits and story 567's stop when a ministry leaves also serve Phase 45. Apply them before the first call that needs them.

**578.** As a developer at a ministry, I want the notice to tell me just where to look, so that I do not need to store private records in a message queue. [D7, Phase 10, Phase 12]

- Send only the permitted envelope and the event's number for this connection. This fits the existing size rule. The subject reference alone reveals nothing about the record. Send no changed fields, names, amounts, notes, contact details, keys or private identifiers.
- If even the kind, reference or fact of a change is closed, send nothing. A live message also gives only a hint. The screen must fetch the record under current rights. The program asks with its own key and Asym checks what it may read at that moment.
- Keep the notice body under 20 KB (default).
- Messages coming in from companies use the separate receivers of Part 10. Those check each company's signature on the original bytes, the form, time, account, action and scope, and save accepted work before confirming it. Build on the checks for Stripe, Resend and incoming mail and the recovery of waiting jobs. The outgoing signature below does not replace them.

**579.** As a developer at a ministry, I want to verify a notice before trusting it, so that an old or altered message cannot start work. [Constraints P31, Standard Webhooks]

- Use Standard Webhooks, the agreed way to sign a notice. The signature proves the exact message came from someone with the shared signing secret. Each address gets its own secret, shown once to the administrator for the receiver. Its printed form starts with `whsec_` followed by the secret bytes written in base64, a way to represent bytes as text.
- Read `webhook-id` and `webhook-timestamp`, the time of this try in whole seconds since 1 January 1970 at midnight UTC (the common time standard). Join the ID, a dot, that timestamp, another dot and the original body bytes. Do this before reading JSON or changing any spacing.
- Use HMAC-SHA256, the standard check using the decoded secret and those bytes. Compare with the base64 value after `v1,` in `webhook-signature` using a library that compares in constant time, without stopping at the first difference.
- Refuse missing or malformed headers, no matching signature, a timestamp more than five minutes either side of the receiver's clock (default) or an unexpected message shape. Check the agreed source, type, version and the match between header and body ID before accepting work.
- During replacement sign with both valid secrets. Put both signatures in the same header separated by a space. One valid match suffices. Confirm the new one and retire the old one. From then on an old signature alone fails.

**580.** As a developer at a ministry, I want a notice I can verify by hand with a test tool, so that a formatting error is easy to find. [D7, Standard Webhooks] (default)

- Continue story 550. The administrator allows the sample change list, then checks and subscribes the test receiver. Get a fresh key for the same connection. Repeat the successful read in story 550 and check that it still gives 4815. Add a second sample record for item 4816. Change the first to revision 4 on 3 February 2027 at 09:13:55 UTC. This makes item 4817. The sender tries five seconds later. Set the receiver's test clock to that try.
- For this example alone use the 32 bytes numbered 0 through 31 in order as the decoded signing secret. The body is the single line below without a final line break. The receiver gets a `POST`, a web request carrying that body.
- Verify the signature below. Change one space or advance the clock past the window and verify refusal. Repeat the intact notice within the window and prove that no second work starts.

```http
POST /notices HTTP/1.1
Host: receiver.example
Content-Length: 132
webhook-id: evt_C8
webhook-timestamp: 1801646040
webhook-signature: v1,v5xGudMPL+qucHtOkHuCD/ub8WSsRZ4rqYYyW9eryQU=
Content-Type: application/json

{"id":"evt_C8","source":"sample","type":"sample.changed","time":"2027-02-03T09:13:55Z","version":1,"subject":"ref_Q2","number":4817}
```

**581.** As a developer at a ministry, I want a repeat to be harmless, so that an answer lost on the way back cannot change my records twice. [D7, Roadmap P31, Standard Webhooks]

- The receiver saves the verified notice durably before answering with success, any status from 200 to 299. If it cannot save the work it gives no success. A success means the address accepted the notice. It says nothing about later work.
- Remember the event ID for this connection. Refuse a replay as new work, even inside the time window. A verified identical event already saved can be acknowledged again. For the same address an ID with a different body is an error.
- Sign each try with its own time. The same event can reach more than one address. The program applies each change once across all addresses that update the same copy. Save the effect and the position reached together.
- An unanswered try leaves arrival unknown. A further try with the same identity is safe because the receiver refuses the second effect. Never issue the original business command to repair a missing notice.

**582.** As an administrator, I want to know when Asym will try again, so that a short outage needs no action from me. [D7, Roadmap P31, Standard Webhooks] (default)

- Start within one minute of the event. Allow at most ten automatic attempts including the first over about three days. Try immediately, then wait successively 5 seconds, 5 minutes, 30 minutes, 2 hours, 5 hours, 10 hours, 14 hours, 20 hours and 24 hours. Each wait runs from the preceding failure.
- Spread simultaneous retries within the time left after each minimum wait. Keep an overall deadline of 76 hours from the first attempt. When the next allowed time would pass that deadline, end automatic tries.
- Try again for a temporary network fault, no answer, a busy receiver or a temporary server error. Slow down for `429`, `502` or `504`. Honor `Retry-After`, the receiver's instruction on when to return, even if it ends the automatic attempts.
- A redirect, refused sign-in or other lasting refusal needs repair. Stop automatic tries for it. A reply of `410` switches this address off immediately.
- Stop trying on the first confirmed success. An unanswered try stays unknown in the history.

**583.** As an administrator, I want to send one notice again, so that I can finish a repair without repeating the change. [D7, Constraints P31]

- **Send again** is available to a person with the right to resend for this program and address. Show the original notice number, time and status. Require a live connection, active checked address, current subscription and access to that event.
- Check again at dispatch. Send just that notice with its original identity and body, signed now. A version change cannot turn it into another event. Never run the change itself again.
- Record who asked, the time, the result and any refusal. Two presses with the same request key make one attempt. Do not start another series of automatic tries (default).
- A stopped connection, removed address, expired notice or closed record cannot be reached through the history. Offer catch-up or a fresh authorized read where possible. There is no resend from another company's control panel.

**584.** As a developer at a ministry, I want to catch up by number, so that I can recover even if the last notice was lost. [D7, Roadmap P31]

- Begin with the owning area's authorized starting view and its matching number. The view and number cover the same instant. Keep changes after that point available while the program reads the view in pages. If history expires first, restart under story 586 (default).
- With this connection's key, ask for changes strictly after the last number safely applied. Read all permitted changes for this connection in rising number order, in bounded pages. A date, arrival time or the largest number seen cannot mark the work complete.
- Use one history for the connection. The address's selection limits its notices and grants no read. Apply the current checks before returning a change, even if a hint arrived while it was allowed.
- Ask after a notice, on restarting and on a scheduled check even if no notice comes. Publish that interval with the job. Each completed page gives the last safe position for the next read. Record a complete catch-up only after the last page is applied.
- During an outage keep the old position and show that the copy may be behind. Silence proves neither deletion nor loss of a right. An empty successful answer carries no information about hidden changes.

**585.** As a developer at a ministry, I want to see how a missing item is recovered, so that I can test the point at which I save my place. [D7] (default)

- The starting view covered changes through 4815. The program missed notice 4816 about a new record and received 4817 first. Use the test key from story 580. Substitute it for `test-key` below.
- The change list uses `after_number` for the last applied number. Within a longer answer, keep that starting number and use `after` with the returned page marker. The result below ends the list.
- Apply 4816, then 4817. Save each number with its change. If the program stopped after saving 4816, ask after 4816. A late notice for 4816 now has no effect. The next successful check after 4817 with no new change returns an empty list.

```http
GET /api/v1/sample/changes?after_number=4815&limit=50 HTTP/1.1
Host: give.river.example
Authorization: Bearer test-key

```

```http
HTTP/1.1 200 OK
Asym-Version: 2027-01-01
Content-Type: application/json
Content-Length: 153

{"data":[{"number":4816,"id":"evt_B6","subject":"ref_H3","revision":1},{"number":4817,"id":"evt_C8","subject":"ref_Q2","revision":4}],"next_cursor":null}
```

```http
GET /api/v1/sample/changes?after_number=4817&limit=50 HTTP/1.1
Host: give.river.example
Authorization: Bearer test-key

```

```http
HTTP/1.1 200 OK
Asym-Version: 2027-01-01
Content-Type: application/json
Content-Length: 30

{"data":[],"next_cursor":null}
```

**586.** As a developer at a ministry, I want to know when I need a fresh copy, so that missing history never looks like a quiet day. [D7, Roadmap P31] (default)

- If Asym can no longer give the complete permitted history from the supplied position, return `410` with `cursor_reset_required` and instructions for a new starting view. A number from another connection gives no access. A lost page marker can first be retried from the last saved number.
- Read the fresh view beside the old copy and take its matching position. Replace only the disposable copy of Asym's view once complete. Never erase the program's own work, change Asym's records or infer that a missing record was deleted.
- If the view cannot be completed, keep the copy marked out of date. Show the owner the failure and a way to restart. A replacement does not certify that anyone deleted earlier copies. Respect current restrictions throughout.
- Use the starting view again if access changes make the old sequence unsafe. Do not expose a private omission by a count, a reason or a gap. The source decides how a visible correction is represented.

**587.** As an administrator, I want a warning while notices are failing, so that I can repair the address before delivery stops. [D7, Constraints P31] (default)

- At the first failure show the affected address to its manager, the safe cause, when delivery last worked and what to do next. After one hour of continuing failures email the owner and an administrator.
- When attempts for a notice run out, tell an administrator and keep the item for attention. A later success resets the address's failure clock. It cannot prove an earlier arrival. A lasting refusal goes straight to its owner for repair.
- After five days of failure without one success at that address, switch it off and email the owner and administrator. Check the elapsed time even after attempts have ended. Days without events at a healthy address do not count.
- Switch off that address alone. Keep catch-up available under current rights. To resume, an administrator repairs it, verifies it with a new test and switches it on. Catch up by number. Do not send a backlog blindly.
- Show **Get help** with the program's state and request number as in Part 12. Tell the person separately when the address works again and whether catch-up is confirmed.

**588.** As an auditor, I want evidence for every try, so that I can tell where a notice stopped. [D7, Constraints P31]

- Asym keeps the event, the permitted notice and one delivery record per receiving address, with each attempt. Save the attempt before sending. Keep the event and connection identifiers, number, address reference, try time, outcome, safe reply code and next attempt. Store no signature or reply body in the log.
- Allow only one sender to try a delivery at a time. Release its turn on reply or timeout (default). A scheduled check finds stranded work after a crash. The job runner carries references only. Handing work to it proves no delivery.
- Keep events, notices and attempts for 90 days from creation under Part 12 (default). After that, allow no resend from a missing record. Use story 586 for missing history. Unresolved work keeps a separate repair item with an owner under Part 12.
- Record arrival separately from the receiver's report of the last number applied. Without that report, catch-up is unknown. A read alone does not prove the program applied anything (default).

**589.** As a builder at Asymmetric.al, I want to test delivery before making a promise, so that we can keep it even through a failure. [D7, Roadmap P31, Constraints P31]

- First try change-only notices with the bounded schedule on Inngest, Asym's job runner (default). Compare with Svix for delivery. Evaluate services that manage company connections too (default). Evaluate the standard with an independent receiver. No new carrier or managed service is assumed installed.
- Compare the license, hosting, costs at measured volume, where data goes, who supports it, operating limits and how to leave. Prove a switch keeps addresses, event identities, secrets, outstanding work and delivery evidence under Asym's control.
- When preparing the work, confirm the carrier, number of tries and deadline together before promising delivery. What a notice contains was told with D7 and stays a starting choice until that preparation (story 578) (default). A first feed receiver may bring this forward. Asym carries notices and holds sign-ins itself. Using another company for either requires the founder's yes before a contract **(proposal)**.
- With made-up records prove that every permitted change is recoverable. Deliver twice, lose a reply, deliver a correction before its gift, lose a notice entirely and leave the receiver silent for a day. Compare the final records, including the correction, against the source.
- Test expiry and replacement. Refuse a retired signature, a changed body, an unsafe address and a call over the limit. Test two ministries. Neither gets the other's data. Withhold a queued notice after a right is lost. Test Stop during a retry separately. A stopped program gets nothing. Try the repair, the fresh start and the recovery after a restore.

### Errors and limits

**590.** As a developer at a ministry, I want an error that tells me what to do, so that I can put a failed call right. [Roadmap P31, ADR-0240 §4]

- Use one error form for REST, the problem details format of RFC 9457, marked `application/problem+json` (default). Give the web status number, stable `code`, plain `detail`, `retryable` (`true` when the same call can work later), one next step in `suggestion`, the allowed `field` or `null` and a `request_id` to quote for help. Programs act on the code, even if the words change.
- `401` means no usable key. Include the `WWW-Authenticate` challenge naming Bearer. Check the address and get a valid key. `403` means the known action is not allowed. Ask the administrator in Asym. Name a missing right only where the owner could hold it.
- `404` means the record cannot be found. Use the same reply for a missing, foreign or closed record, even if the owner once had access. Check the reference. Do not invite an access request for a hidden record.
- `409` means a conflict. Distinguish a stale revision and a reused key with different content. `410` means gone: an ended API version, with the way to upgrade (story 573), or a position that Asym can no longer serve (`cursor_reset_required`, story 586). `422` means correct the named input before trying again. Do not echo its contents.
- `429` means wait as in story 591. For a temporary service failure say when to try again if known. For a change with no certain answer look up the original request first. Never advise making a fresh change on the strength of an error alone.

**591.** As a developer at a ministry, I want to know how much I can ask for, so that I can slow down before my calls are refused. [Constraints P31, Phase 45]

- Keep separate allowances for reading and changing. Check the key, connection and ministry together. Each has a fixed capacity and earns calls back over time, a rule called a token bucket. Changing keys cannot refill the other allowances.
- Count in the database as in story 209. For each allowance start full at 60 per key, 60 per connection and 300 per ministry. Charge all three together. Refill steadily at those rates per minute. Across reads and changes together allow 60 per fixed minute per program across keys and 300 per ministry across programs. Allow two at once per program and five per ministry (default). End a read at five seconds. Publish the measured limits for each operation under Part 12 before offering it.
- Every answer for a valid key shows the limit, remainder and reset time in its headers. Use `RateLimit` and `RateLimit-Policy` in the form that is current when the part is built (default). Do not reveal another program's use.
- Refuse excess calls before changing anything with `429`, a plain reason and `Retry-After` giving the wait in seconds (default). Wait that long. Keep the same key against double work. A limit cannot block Stop.

**592.** As an operator, I want a busy receiver to wait its turn, so that other ministries still get their notices. [Roadmap P31, Phase 45, ADR-0177]

- Limit work per destination as well as per connection and ministry. Publish the number of waiting and simultaneous deliveries allowed, their deadline and how to recover before enabling each kind. Take turns across ministries.
- Reject work that cannot be accepted safely before it starts. For accepted work give a receipt and a way to check it. Show how many permitted items wait, how old the first is and who can repair the delay. Never drop an accepted event when a receiver slows down.
- Prove under load that a receiver which stays busy cannot delay a stop or exhaust another ministry's share. Keep hosting plans, regions, cache state (copies kept for speed), spending and deployment numbers out of product records and replies, including those for assistants.

### Papers for developers

**593.** As a developer at a ministry, I want the reference to describe the service I can actually call, so that I can build against it with ordinary tools. [Constraints P31, ADR-0240 §2]

- From the first day, generate OpenAPI 3.1, a machine-readable description of the calls, from Part 4's list of actions. Generate the reference pages from it. Describe inputs and outputs with JSON Schema 2020-12, the rules for the shape and type of each value.
- Generate each supported version. Show only the operations and ministry fields available to the reader. Do not publish a ministry's private field names in the common reference or reuse another ministry's copy.
- For every operation include the address, method, required right and purpose, allowed fields, filters, sorts, pages, examples, limits, errors and remedies. For a write include the trial, expected revision, key, saved result, waiting states and effects.
- Check the generated description against the running doors. A missing operation, extra field or example giving a different answer blocks release. No second list is maintained by hand.

**594.** As a developer at a ministry, I want a guide I can follow through a failure, so that I can look after the program myself. [D7, Roadmap P31]

- Start with the job, test ministry, administrator's decision, sign-in, first successful read and first refusal in stories 549 and 550. Give examples that run for the actual opened entry. Test with a client made from the published description and one written independently.
- Continue with one failed delivery, the check on the signature, the numbered catch-up, repair, key replacement and Stop. For each permitted change show a trial, a clash, a lost answer and a safe repeat. Run the examples again before changing the contract.
- Link the catalog, version policy, dated change log, known limits, service status and **Get help**. Say who supports Asym's end and who maintains the receiving program. Give a way to reach the operator while Asym is down.
- List only tested programs and versions. Say where a stand-in was used, what needs a real company test and what is not offered.

**595.** As a builder at Asymmetric.al, I want the supported doors named clearly, so that a developer cannot mistake an internal service for a public one. [ADR-0174, ADR-0240, Constraints P31, Platform surfaces]

- GraphQL, a way for a caller to describe its own query, is not a general public product. Correct the older "REST/GraphQL" wording of ADR-0240. The older donor GraphQL endpoint was retired on 11 December 2026 (ADR-0120), so the constraints line on first-party GraphQL adapters is stale (Annex B T4).
- Payload, the system behind Web Studio, keeps its own GraphQL and test page off at launch.
- Payload's automatic record and sign-in addresses stay closed to outsiders. The addresses Web Studio uses inside Asym cannot serve as the public API or as a way to export all pages.

### A ministry's own website

**596.** As a web editor, I want to link to giving from our own website, so that a giver can finish safely in Asym. [D7, ADR-0243, Phase 42]

- Asym runs no ministry code. The ministry hosts it elsewhere at its own web address. Start with plain links to Asym's giving pages wherever those pages are open. A link needs no program key. Asym's public pages are switched off today.
- For signed-in or repeat giving hand over to Asym's checkout. Carry only the chosen fund or missionary, amount, frequency, choice about fees, source site and a checked public return address where supplied.
- Asym finds the ministry from the chosen fund or missionary, even for a giver with several memberships. Refuse signed-in giving without a current giver membership there. A checked source site tells only where the giver came from. Neither it nor the referring page selects the ministry or the person.
- Under D7, links alone come first. Giving, updates and portals through approved API and MCP actions wait for a real job. Tell the founder which job remains when links fall short. A website has no priority over another program.

**597.** As a web editor, I want to know which material may appear on our site, so that we cannot put an unfinished or withdrawn page back in public. [D7, ADR-0168, ADR-0209, ADR-0229]

- When the first outside website asks to connect, ask the founder whether even public information needs a key. Until a decision, offer links only. Reading without a key needs an explicit yes **(proposal)**.
- If the founder agrees, a read without sign-in returns only what every visitor to that one website may see. It can start no change. Use the one public field list and test that each column on it is classified public.
- Return only finished, released pages, never drafts or previews. Before offering missionary listings, require the public listing itself and a tested way for a site to remove stale copies. A worker hidden later cannot be named in a removal notice.
- Agree on a refresh interval before release. Even without notices the site replaces its copy from a complete public read at each interval. If the read fails, take the stale copy down (default). If the site cannot keep withdrawn material out, do not offer that use.

**598.** As a web editor, I want a simple choice when links are insufficient, so that I can keep our site working without running a notice receiver. [D7, Phases 22 and 42]

- When the first outside website asks to connect, ask the founder about a block to paste into the site **(proposal)**. Until approved, offer links only. If approved, try it against the observed job before choosing notices (default).
- The block would use the same public field and withdrawal checks. Keep secrets out of the visitor's browser and hand giving over to Asym. No outside block or script that runs by itself comes back into Asym's ministry pages.

### Fixed words on screens

| Where                                 | Words                         | Status          |
| ------------------------------------- | ----------------------------- | --------------- |
| Mission Control                       | "Integrations & Agent Access" | accepted        |
| A notice that can be sent again       | "Send again"                  | settled with D7 |
| A connection or key that can be ended | "Stop"                        | settled with D7 |
| An uncertain result                   | "unknown"                     | accepted        |
| Help for this connection              | "Get help"                    | founder         |

### States and what changes them

| What              | What a person sees                                              | What changes it                                                                                                                                                                          |
| ----------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Program           | Waiting for the first call, connected, off after restore, ended | Show failed calls separately. The first success proves use. Only the owner confirms after a restore. Stop, expiry, departure or loss or replacement of the home address ends it for good |
| Receiving address | Waiting for a check, active, needs repair, switched off         | The check passes, a lasting failure needs a person, or stories 582 or 587 switches it off. A repaired address needs a new check                                                          |
| One delivery      | Waiting, trying, confirmed, failed, unknown or cancelled        | Stop cancels unsent work. A saved try starts, a receipt confirms arrival, a refusal proves failure, silence leaves arrival unknown. Show the next try separately                         |
| Program's copy    | Behind, up to date or unknown                                   | Only evidence of applying the complete catch-up establishes the position reached. A later change can put it behind again                                                                 |

### Limits and starting values

| Value                                                                                                                                                                                           | What it limits                                                | Status                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------- |
| 1 July 2027 or the working monthly page, whichever comes first                                                                                                                                  | Return to the founder without a job                           | default                                       |
| About five similar ministries                                                                                                                                                                   | Review of a general API for one job                           | default                                       |
| Three organizations asking                                                                                                                                                                      | Earliest review of a ready-made Zapier app                    | settled with D7                               |
| 1 to 50 values                                                                                                                                                                                  | One set in a filter                                           | default                                       |
| 50 rows, 200 at most, or up to 500 for an entry without names                                                                                                                                   | A page                                                        | default                                       |
| 30 minutes                                                                                                                                                                                      | A program access key                                          | default                                       |
| One year                                                                                                                                                                                        | A personal key                                                | default                                       |
| Two secrets                                                                                                                                                                                     | Overlap during replacement for a program or receiving address | accepted                                      |
| One confirmation per eligible connection                                                                                                                                                        | Access after a restore                                        | default                                       |
| Once a year at most                                                                                                                                                                             | Breaking changes                                              | default                                       |
| 24 months from notice                                                                                                                                                                           | Old version                                                   | working value, pending the founder's decision |
| 5 KB, 15 seconds                                                                                                                                                                                | Reply to a notice                                             | default                                       |
| Under 20 KB                                                                                                                                                                                     | Notice body                                                   | default                                       |
| Five minutes either side                                                                                                                                                                        | Time of a signed try                                          | default                                       |
| Within one minute                                                                                                                                                                               | Start of delivery                                             | default                                       |
| Ten tries over about three days, at most 76 hours                                                                                                                                               | Automatic delivery of one notice to one address               | default                                       |
| One hour                                                                                                                                                                                        | First email about continuing failures                         | default                                       |
| Five days without success during failure                                                                                                                                                        | Automatic switch-off of one address                           | default                                       |
| 90 days from creation                                                                                                                                                                           | Events, notices and attempts                                  | default                                       |
| 60 calls a minute per key and connection, 300 per ministry for each allowance. Across both, 60 per fixed minute per program and 300 per ministry, two at once per program and five per ministry | Starting limits for program calls                             | default                                       |
| Five seconds                                                                                                                                                                                    | Maximum time for a read                                       | merged code                                   |

### What this part does not do

- No first partner, record, change, event list or particular connection screen is chosen. No private gift read, website block, automatic approval or general subscription follows from these examples.
- Asym does not run a ministry's code, offer a marketplace or connect its website to a source code service. A ministry cannot use this door to run database queries, arbitrary web calls or another company's controls.
- Part 4 owns assistants' sign-in and the one list of actions. Part 10 owns connections Asym runs, including the Missionary Support Feed. Part 12 owns recovery, help and leaving.
