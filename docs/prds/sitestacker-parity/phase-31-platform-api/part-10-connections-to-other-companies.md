# Part 10: Connections to other companies

Staff see who connected each account, what it can do, what it did and how to fix it.
Today mail, payments and accounting have separate arrangements. Asym has no shared register or store for company sign-ins. Nothing in this part is live.
After Phases 1, 3, 4 and 6, #2123 builds the store first. The ministry's own AI uses it at Annex A step 3.
The newsletter program is the first company connection a ministry sees after its AI account. It opens with the full register at step 6 (Part 9).
After the store, the order of the Missionary Support Feed and missionaries' calendars and mail remains open.

### One page for every connection

**483.** As a staff member, I want one list of connections, so that I can find stalled work. [Roadmap P31, Constraints P31]

- Open "Integrations & Agent Access" in Mission Control. List the connections I may see for this ministry. Show the company, account, purpose, Legal Entity, who connected it and its state in words.
- For an empty list show that nothing is connected and offer permitted setup. On failure offer reload instead.
- Include assistants, ministry AI and released programs. Link to their own controls, including "AI features" under Settings. Keep Part 2's assistant states.
- Use the existing lists, saved views, tasks, messages, history, job checks and Needs attention. Connections Asym runs do not wait for a ministry to bring a program under D7.

**484.** As an administrator, I want to see each grant, so that I can check what may leave. [D18, Phase 12, Roadmap P31]

- Open one line. Show the name verified with the company, the destination, test or live, who allowed what, the second person if any, last use, next expiry if known, last change of key and any end with its reason.
- Separate what the company granted from what Asym has enabled. List what each may read and change in plain words.
- Check rights to view, connect, change credentials, enable a use, repair, stop and read evidence against that area's rules. Using a result grants no management right. Sharing across ministries requires a separate Phase 38 process.
- To connect a ministry account require the right for that connection in Asym and the required role at the company. Only the owner signs in to a personal account. An administrator gets no right to read private mail or calendar details.

**485.** As a staff member, I want the last result, so that I know whether to wait. [D18, D24, Constraints P31]

- Separate last check, last successful work, last complete catch-up and the most recent delivery or update. Give the time, the operation and the evidence for its result. Say when there has been no success yet.
- Show how many wait, the age of the oldest, what failed, what is unknown, and which work has stopped. If counting fails, show the count as unknown. Show zero only after a complete check of the permitted work.
- A check can pass while a mailing waits. Link to permitted results. A company result proves only that step.
- Story 395 uses these facts and the repair action.

**486.** As an administrator, I want to know about a break even on a quiet day, so that I can act before the next mailing. [D18, D24]

- Schedule a harmless read even on an idle connection. Stop routine checks on disconnection. Name the people to alert and their stand-in. Check the account and permission without sending mail or counting use. Where no safe read exists, check local validity and overdue work. Say exactly what was checked.
- Each company profile sets the interval and deadline for success. Show the last attempt, its result, when the next check is due and when the last good result became too old. A missed check cannot keep a healthy label.
- Record when the break was found. Show the affected operation, work held, person who can fix it and next action that day. For the newsletter program email the administrator and every waiting mailing's owner the same day, even when the fault affects several ministries. Show it in Mission Control even if email fails (story 476).
- Story 608 sets the ordinary schedule and alarms. Story 609 keeps Part 2's timing for the ministry's web address.

**487.** As a staff member, I want one contact, so that I can ask for help when the cause is unclear. [D24]

- "Get help" shows the contact the ministry chose first. Otherwise show Asymmetric.al where it hosts and supports the ministry. Part 12 passes the safe reference, operation, state and time.
- Say what is known and what is still unclear. If only the account holder can put credit on the account, link to that step. Asymmetric.al repairs its part for hosted ministries.
- Givers and missionaries ask their ministry. A copy run by somebody else names its own operator. If the setting is missing, say so.

**488.** As an auditor, I want a history, so that I can compare permission with use. [Constraints P31, Phase 1]

- Let authorized administrators search by connection, person, operation, result and time. Show the time, action, result, who acted and for whom, the right used, changes of scope, tests, key revisions, pauses, failures, repairs, transfers, stops and evidence of cleanup. Flag access to sensitive fields without displaying their contents.
- Record changes once against the reviewed version. Refuse stale edits. Append corrections without changing history.
- Give each new record kind its own Phase 1 ownership row in its specification before release. Annex A, section 9, has this phase's rows. Name one writer, the same-ministry and environment links, uniqueness, conflict rule, retention, deletion order and repair. This applies also to credentials, events, tries and delivery evidence.
- Phase 31 writes the facts of access and transport. Each source owns its records, eligibility, what counts as the same act and its outcome. No list, index, report or outside message decides the outcome. Each company works only through its area's adapter, the code that talks to it.

### Connecting, repairing and disconnecting

**489.** As an administrator, I want a preview, so that I can choose the right account. [D18, Roadmap P31]

- Before leaving Asym show the company, reason, destination, rights requested, what will stay private, required plan, who may connect and which uses could end together. Explain any wider reach in the company's own permission.
- Settle the exact rights with the owner before opening each use. Show any excess returned. It gives no extra right in Asym. Ask only for the smallest permission for the job. (default)
- Offer a second manager for a shared account during and after setup. Distinguish invited from checked. The second person proves their own rights on both sides. They may help with repair but cannot guarantee that the connection continues. Story 461 covers the one-use newsletter invitation.
- Use the company's own sign-in page and return to Asym. No company password goes to Asym. For a service that requires a key use story 496. A newsletter manager copies no key.

**490.** As a staff member, I want Asym to check my return, so that I finish my own setup. [Phase 20, Phase 28, #2123]

- Bind a single-use return to the signed-in person, session, ministry, Legal Entity where one applies, company, purpose and exact return address. Require the same browser and expire the request after ten minutes. (default)
- Check the return and exchange its code on the server. Refuse an expired, cancelled, repeated or mismatched return. On failure or cancellation discard the new key. Leave existing connections unchanged. Offer a fresh start.
- Have the company prove the exact account ID, environment and granted rights. Prove it is the intended account for this ministry. A typed name, the person who signed in and a successful return cannot prove that. Only checked server evidence may reach the command that records it.
- Show the name supplied by the company and the exact destination. If there is a choice, require an explicit selection. Let the person confirm or go back. Recheck their right at confirmation. Starting a connection for the whole ministry, or changing its account, needs a recent password, as accounting does today (story 137). (default)

**491.** As an administrator, I want a test, so that I can catch a wrong account early. [D18, Phase 20, Phase 31]

- Hold the answer for review. Check identity, scope and the operation the profile requires. Missing, partial or unreadable answers leave the test incomplete. Explain what failed and offer a new test. No typed override.
- On successful proof and confirmation, record the connection, its permission and the selected destination together or none of them. Keep one active record for the same outside identity within its defined scope and environment.
- Only now show "Connected". Show first catch-up separately as waiting until complete. For a newsletter read the refusals before adding a person. For AI leave each purpose off until enabled in Part 5. A test grants no rights in Asym.

**492.** As an administrator, I want one repair button, so that we can keep our work. [D18, D24]

- An outage pauses affected work. Say why. On refused sign-in stop attempts, show "Needs repair", name who can help and offer one repair button. Use the exact words in Part 9 for a waiting mailing.
- "Connect again" checks the same account and destination. For a newsletter follow stories 477 and 478, including the colleague option. Recheck rights, sign-in, account and a real answer. On failure keep work and status. Explain why and offer "Get help".
- Look up uncertain attempts first. Catch up from the last complete check, including refusals both ways. Show what remains. Return the person to the affected work. Repair sends no mailing, resets no refusal and resumes nothing explicitly stopped.
- If the company, account or scope differs, refuse replacement through repair. Start a separate reviewed connection. Show what would move, keep old attempts with their original destination and require a new decision for future work. Never change a live address in place.

**493.** As an administrator, I want to know what depends on a departing colleague, so that I can arrange a handover. [D18, Phase 28, Phase 44]

- Before removal show dependencies, checked managers and sign-ins at risk. Offer a qualified replacement without delaying removal.
- End personal authority at departure. Stop work that depended on it immediately. For a ministry account check whether the organization's permission still holds. If uncertain, hold affected work for proof. A replacement manager never inherits the old person's sign-in.
- Phase 44 must settle its own departure rule before opening company sign-in.

**494.** As an administrator, I want to disconnect here at once, so that a company outage cannot keep my permission alive. [D18, D24, Roadmap P31]

- Beside Disconnect show what stops at once, what stays available, outstanding work and what the ministry must do. Accept it during setup, normal operation, pause or repair. End local use first, even if the company is down. Stop only this access. Before withdrawing shared permission, apply story 517. History and evidence of earlier hand-overs stay under their retention rules.
- Advance the connection's authorization number. Old sessions, returns, jobs and late messages cannot start work under a new number. Record late evidence only against its original attempt. Reconnection needs new proof.
- Track taking back the permission there and removing eligible copies separately. Give each step an owner, last result and next action. If the company requires a person, lead them there. Never infer removal from a local stop or lost access.
- Apply the company's deletion terms and story 479 to newsletter data. Never revive an ended permission.
- After a restore every connection stays off until Part 12's checks pass and its owner confirms it once with a fresh sign-in or key. Record who confirmed, when and the result (story 633). Confirmation releases no waiting work. (default)

### The store for sign-ins

**495.** As a builder at Asymmetric.al, I want one store, so that every company sign-in gets the same protection. [#2123, Constraints P31, D8]

- #2123 builds it first for mail and calendars. Phase 31 owns it for all new uses, including ministry AI keys. Keep it separate from the keys Asym issues to assistants and programs in Parts 4 and 11.
- Separate the connection, the permission granted at the company and each revision of its key. Record the company, account, purpose, environment, scope, dates, readiness and evidence of issue, change and withdrawal. A link without a stored key still needs proof of the permission.
- Only the shared server commands handle secrets or changes. App routes pass requests on. No quick browser save handles a connection, payment, refund, record change, automation start, email, incoming notice, role or history entry.
- A worker uses its service key only to call the restricted work command. The command takes the ministry and authority from the saved work. The credential alone cannot authorize a read or change for the ministry.

**496.** As an administrator, I want write-only keys, so that nobody can read one back. [ADR-0099, Phase 17, Phase 20]

- For approved key entry send it straight to the server for testing. Never put it in a saved form or a reply. After success show only a masked hint, the last four characters for ministry AI and Resend keys. On failure discard the new key.
- Encrypt before storage. Use a separate encryption key for each revision, protected by a managed main key. Bind it to ministry, company, account, permission, purpose and revision. Prove that a copy moved to a different context cannot be used.
- Protect renewal keys and signing secrets likewise. Only the authorized server operation opens them. Work orders and history keep references.

**497.** As an administrator, I want to replace a working key safely, so that the work already accepted stays traceable. [ADR-0099, Phase 17, Phase 21]

- Make key changes, locks, stops and destination changes one at a time. Prove the replacement before switching new work to it. A failed replacement leaves the earlier choice alone unless its own proof failed.
- Keep prepared and running work on the version it started with. Let permitted work finish within the reviewed overlap, then retire and destroy the old key. A withdrawn revision stops its work immediately. Show unresolved attempts for review.
- Routine renewal under the same grant can supply a fresh short-lived key. Two renewals at once run one after the other and never lose the newest key. Record the revision used. A new grant, changed scope or changed account is a new authorization. Never fall back to a different key, account or company.
- When changing the main encryption key, prove existing secrets can be opened under the new protection, end the overlap and retire the old protection. A change of key changes no past use, charge or refusal.

**498.** As an administrator, I want to lock a suspect key immediately, so that keeping evidence does not keep access. [Phase 17, Phase 21]

- Block new work and use of that revision, including notices signed with a withdrawn secret. Disable affected notices or cut the connection. Check what already happened without sending through a substitute.
- Record separately when use ended, when removal from running systems finished, whether backups still hold a copy and when destruction is proved. Show only the stage reached. Restoring a key cannot revive it.
- For a planned change test a prepared message and a new one on either side of the switch. For a lock test a waiting job and a late notice. Neither can use the locked secret.

### Records that belong together

**499.** As a staff member, I want an outside number to lead to the same record next time, so that reimporting cannot duplicate a giver. [ADR-0001, Phase 9, Phase 30 D9, Constraints P31]

- Identify a source by five fixed facts. Keep the ministry, environment, outside system, installation or account there, and whether it is live or a test. Two accounts with the same company name are two sources.
- Within that source link the record kind and exact outside ID to one Asym record of the permitted kind in the same ministry. Check the Legal Entity where one applies. Show only authorized links under External IDs in Phase 9.
- Use one authority for each link across imports and connections. Keep only a reference to the outside record. Add and audit a binding once. A repeat finds it. Never edit, delete or silently point it elsewhere. Stop on a missing expected link or conflict. Ask the source owner. Preserve the marker that keeps an erased record from being created again.
- A missing or changed outside ID changes neither identity nor money. No link, name, tag or email proves identity or permits merging. An address can still block sending. Finance retains its own references.

**500.** As a builder at Asymmetric.al, I want a reliable lookup, so that failure cannot look like a new person. [ADR-0001, #2295, Phase 30 D9]

- Before proposing another writer or mapping, reconcile ADR-0001, Phase 9's External IDs, Phase 30's Source Record Bindings and the older record links. Include the importer's existing external identifiers and private bindings. Follow Annex B K23.
- Phases 30 and 31 supply Phase 9's links together.
- Before writing, builders for Phases 4, 9, 30 and 31 agree where each kind lives and which single checked command writes it. (default)
- Use no old CRM link as proof. The older table must first be made general. Prove staff cannot write directly and that the checked command enforces story 499. No parallel writer during the move.
- Without a working store report the lookup as unavailable. Block creation. Reserve "not found" for a working lookup within the caller's permitted scope.

**501.** As a finance lead, I want a missing row reported, so that a shorter file cannot erase a gift. [Phase 30 Q11, #2543, Phase 21]

- Phase 30 brings files into Asym with the importer inside Asym. No hosted or embedded importer, second importer or AI mapping in this release. Report what disappeared since the previous file without treating it as deleted.
- For money require the ministry, Legal Entity, currency, source system and stable outside ID. Guess none of them. Every financial figure sent out identifies its Legal Entity, currency, source and the time it describes.
- A hand-over from Field Accounts also fixes ministry, purpose, Support Assignment, Field Account, source version, coverage, policy version and proof of the right. Acceptance, drafting or posting elsewhere never rewrites that history.
- Fetching over another program's API belongs to Phase 31 if a need is approved. It is not opened yet. An outside travel allowance feed can count as complete for Phase 21 only with proof of completeness. Sending records out and starting a feed afresh both stay outside imports.

### Messages from other companies

**502.** As a builder at Asymmetric.al, I want to check a message where it arrives, so that the sender cannot choose a ministry for it. [Roadmap P31, Phases 17, 24 and 43]

- At Asym's receiving address select the registered company and candidate connection. Use the exact provider method and pinned library version. Keep the original bytes for verification. Where required, check the signature on those bytes before parsing, including for notices from the website host.
- Check the time and protection against repeats the company actually supports. No invented time field or common signature rule replaces its method. Reject an invalid signature, a retired secret or a time outside the allowed window.
- Prove the account and active connection against Asym's registration before looking up any business record. Check environment, allowed action, message shape, version and scope. Neither an address nor a ministry named in a message establishes ownership.
- Treat the content as data marked "came from outside". No text in it changes rights or selects the next action. Perform these checks on the server at receipt, before a job can run.

**503.** As a staff member, I want an accepted message kept through an outage, so that we can catch up when jobs run again. [ADR-0222, D24, Roadmap P31]

- Save the permitted facts of the verified event, lasting ID, source time and work due in the database before confirming receipt. Do this in the request itself. Do not store messages from the sign-in company (story 649). No queue or job runner comes before the save.
- Answer within the receiving profile's deadline. If the save fails, return an error so that the company can try again. If the save succeeded while Inngest was down, confirm receipt. A scheduled scan finds the work when service returns.
- The database accepts a given event for that account and connection once. Recognize the same event across deliveries. Keep evidence of a repeat without reapplying it. A different message under the same ID is a conflict.
- Keep an untrusted or unclear event out of processing for review, with only safe evidence. Distinguish it from accepted work whose attempts are exhausted. Show the latter to its owner in Needs attention.

**504.** As a staff member, I want late reports checked, so that old news cannot undo a final result. [Phase 6, Phase 17, D18]

- For ministry mail use a private receiving address and signing secret per connection. Check both. Require one matching connection and then one matching existing message. Never create a sent message from the company's report.
- Refuse to apply repeats, ambiguous matches, other ministries' notices and signatures made with a withdrawn secret. Set aside unresolved evidence without guessing by recipient or subject.
- Keep the occurrence time apart from the time each notice arrived. Record late and out-of-order evidence. Do not move a final state back. Pass a later refusal to its owner even if an earlier yes arrives last.
- Calendar copies and AI calls stay out of message history. They trigger no notice merely by leaving Asym.

**505.** As an administrator, I want missing changes found even when no message arrives, so that I know how current our copy is. [D18, D24, Roadmap P31]

- On schedule, after an interruption or on a gap, read back from the last proved position in bounded pages. Check against the source, including entries around a gap. Save progress only for complete work. Continue from there after a crash.
- With missing, late, repeated and swapped messages, prove one effect and the same final result as at the source. A failed page, a silent source or an outage proves neither deletion nor loss of a right. Keep the last complete time visible.
- Use Part 9's separate checks for refusals and its check immediately before hand-over. For a feed use stories 523 to 526. Give an unresolved difference to the source owner with its scope and last successful check.

### Calling out safely

**506.** As an administrator, I want Asym to check where it is sending work, so that only the intended service can receive it. [Implementation Decision 38, Phase 45]

- Check every address supplied by a ministry or company before each call. Require HTTPS on the standard port. Resolve the name and reject it if any result is private, local, reserved or otherwise non-public. Connect to the exact checked address with the original host and certificate check. Follow no redirect.
- Use only the destinations and methods approved for the purpose. A changed address needs fresh proof. A public website redirect under ADR-0194 cannot forward a sign-in, company callback, payment return or API request to a new home.
- Enforce the profile's size and time limits (Part 11 for notices). Incomplete answers prove no success. For account checks start with ten seconds and 1,048,576 bytes or stricter company limits. (default)

**507.** As a staff member, I want a record of each attempt, so that a restart cannot lose or repeat my work. [D24, Implementation Decision 49, Phase 6]

- Fix the exact content and destination before making the key against double work. Save the intent, source change, authority, deadline and work order together. Refuse changed content on the same key. Keep the original connection and key revision.
- Use the common Inngest clock and saved work. A worker takes a time-limited claim with a rising number. Check the current claim and connection numbers, permission, source and deadline immediately before the effect. An old claim cannot authorize it.
- Record that a call may begin before making it. Call outside the database transaction. Record the result against that attempt. Giving work to the job runner proves only that hand-over. No database transaction can promise that the company acted.
- Turn off hidden repeats in the client, library, proxy and worker for irreversible acts. A call may have begun even if the lock expired. Keep the hand-over record even where the company accepts keys against double work.

**508.** As an administrator, I want bounded retries, so that one outage cannot block other ministries. [D24, Roadmap P31, Implementation Decision 49]

- Count each try. Respect the company's current limits and its request to wait, including Retry-After. Keep separate read and change budgets and fair turns per ministry, connection and destination. Never assume a company's quota stays fixed.
- Keep essential accepted work. Show optional work as waiting or refused before accepting more than the profile permits. Limit both queued and simultaneous work.
- Retry only a passing fault for which another attempt is safe. Use growing waits, unchanged content, destination and key. Stop at the earliest of the original deadline, end of the company's protection against repeats or ten attempts including the first. Apply tighter rules for the operation, including Part 5 for AI.
- A refused sign-in goes straight to a person. Show the next try or why there will be none. After the last try leave the work with a named owner. No administrator can replay a raw company request.

**509.** As a staff member, I want a warning after a lost answer, so that I avoid sending twice. [D24, Implementation Decision 50]

- If the company may have acted, lock the effect as unknown. A second press finds that attempt. Look up its exact result where permitted, otherwise tell the person how to check. A new key or destination cannot bypass the lock.
- Distinguish confirmed, refused and unclear results. Repair only the part proved not to have happened, under current rights and within the original limits. Keep the proof and who made the decision.
- Use story 616 for the limit on checking. Where the owning contract allows a person to settle an unknown result, record their decision and reason separately from company proof. No manual observation unlocks another personal email. No new route replaces an uncertain hand-over.

### Calendars and mail of missionaries

**510.** As a missionary, I want to choose my own calendar or mailbox, so that I know how much access I give. [#2123, #2124, #2125, Phase 28]

- #2123 starts personal mail and builds the shared store. #2124 and #2125 cover calendar copies and their upkeep. Phase 31 supplies account proof, permission, keys, company calls and transport evidence. Phase 28 shows choices, content and results. Phase 9 owns appointments. Phase 17 prepares mail and Phase 6 sends it and records outcomes. None waits for D7. See Annex B T32.
- For #2124 start with Google's permission for the calendar Asym creates. Explain its real reach before sign-in. Other companies may follow.
- Test the reach of each permission at each company. Weigh the first ministry's mail system when setting priority. (default)
- As read in December 2026, Microsoft's permission covers all calendars, even with a dedicated one. Wait for the founder's yes before building Microsoft calendars in #2124 or asking for any broader personal permission.
- For personal mail request sending only, with proof of identity. No permission to read the inbox. Use an authorization code with PKCE, the check that binds the code to this start, and OpenID Connect for identity. Apply story 490 separately to each purpose. A calendar never needs a mailbox connection, personal mail switched on or a mail permission (#2124).

**511.** As a missionary, I want to add one appointment deliberately, so that the rest of my calendar stays private. [Phase 28 M23, Phase 9]

- Save the appointment in Asym first with start, end and named time zone. It works without a calendar. All-day and repeating appointments are not opened yet. Phase 28 must settle their rules first.
- Connecting copies nothing. On Add check current rights and show the exact account, calendar and proposed copy. Explain who might see it through sharing, administration or device notifications, even if marked private.
- Copy only a generic appointment label, times, a private link that still requires sign-in and unavoidable technical fields. No names, contacts, notes, location, meeting secrets, money, care information, attachments or attendees. Send no invitations.
- On the first tap give the copy one lasting identity per appointment, person and ministry. Map it to one event at that destination. At most one active or unresolved managed copy can exist, across keys, sessions, requests and worker claims.

**512.** As a missionary, I want a second tap to find the first copy, because my calendar may have saved the appointment before the answer was lost. [Phase 28 M25, #2124]

- Show that the appointment is saved in Asym. Show "Unknown" for the copy until Asym can prove the result. A second tap on Add looks for that copy and blocks a new one.
- Recover only on the proven link between this appointment, copy, operation and event at the exact destination. No title, email, expired repeat window, new key or unreadable event proves the outcome.
- Prove the match separately at Google and, before opening it, at Microsoft. Test a lost answer after a successful save. Find the one event. Also test when proof is impossible. Keep "Unknown", give a way to check and promise no retry.
- Record and check creation of a dedicated calendar separately. A lost answer must not create another calendar. Phase 31 limits checks. Before release Phase 28 sets the button words, when checks stop and how to close unresolved cases.
- Label a hand-made copy as separate and without updates. Use the same minimal information. Never offer it as a retry for an unresolved Add.

**513.** As a missionary, I want a change of time to update the same copy, so that I know which appointment to follow. [Phase 28 M24, #2124, #2125]

- Save the change in Asym, desired copy revision, history and work order together. Combine newer work only with work proved never dispatched. An attempted change keeps its original contents and destination.
- Show update pending, last proved revision and time, known refusal, uncertain result, conflict or confirmed removal apart from the saved appointment. Outside edits do not change the appointment in Asym.
- Phase 31 updates or removes only if the company's version still matches at the instant of the call. Reading before an unconditional write is insufficient. Detect conflicting edits, changed organizers or added attendees. Preserve unrelated colors and reminders.
- On conflict pause updates. Offer "Restore from Asym" or "Stop updates" where safe. A missing or unreadable event is no proof of deletion. Never recreate it silently or send invitations or cancellation messages.

**514.** As a missionary, I want to stop updates without cancelling my appointment, so that I can leave my calendar as it is. [Phase 28 M26, #2124, #2125]

- "Stop updates" ends ordinary work on the copy. "Remove" also asks to delete that exact copy. "Cancel" changes the appointment in Asym and asks for removal. Show the result of each action separately.
- Never delete a whole calendar or another event. After loss of ordinary access, cleanup needs a separate narrow right and surviving company permission over proven Asym copies. Otherwise show unresolved removal and how to check it.
- A temporary fault pauses enabled work. Disconnect ends it. A late answer updates only the old try. Connecting again adds or resumes nothing by itself. To resume, review the destination, current rights and the exact retained copy, keeping its identity.

**515.** As a missionary, I want to connect my own primary mailbox, so that I can write one personal follow-up. [Phase 28 M27, #2123]

- The ministry starts with personal sending off. Turning it on connects nobody. Allow one owned primary mailbox per person and ministry. Verify the mailbox and send permission at the company. A typed address, guessed login, alias, a profile or list of senders read with a permission to send only, calendar permission or reply for another account is insufficient.
- Fix company, account, mailbox, connection and grant. Another scope or account requires a new connection. A new permission for the same account is a new authorization and never a renewal (story 497). Setup, tests and renewal send no mail.
- No system message, newsletter or fallback uses this mailbox. Replies to a newsletter require no copy of the inbox. Attachments, CC, BCC, aliases, shared or delegated mailboxes, scheduled sends, series, tracking and importing inbox or replies are not opened yet. They need a later Phase 28 decision.
- The workspace uses the shared services. It adds no direct company calls, second contact database, second sending queue, general inbox or workflow engine.

**516.** As a missionary, I want one press of Send to count once, so that a slow reply cannot send another email. [Phase 28 M29 and M30, #2123]

- Check the final message, sender, recipient, permission and consent. One Send needs no staff approval or second confirmation. Lock the reviewed draft and save one authorization, message and history entry together. A double press with different keys still counts once.
- Reject a finished message over 262,144 bytes or the company's lower limit. Ask the sender to shorten it. Distinguish waiting, prepared but unsent, possibly submitted and accepted.
- Admit a call only before five minutes from local acceptance of Send. If no submission could have begun by then, show "Not sent" and keep the eligible draft. An already admitted call keeps its actual outcome.
- Allow 30 seconds for the call. On timeout after possible submission show "Unknown". Explain the email may have gone out and point to the person's own email app. Ask for no reading rights. An empty Sent folder, missing notice or person's observation cannot prove no send.
- Google or Microsoft acceptance proves neither delivery, reading nor reply. Show later proved failure separately. Neither company gives this send the repeat protection of Resend. Never call again after acceptance or uncertainty.
- Retry only after the company proves a temporary refusal. Repeat unchanged with fresh checks before the original deadline. No copied draft, changed body, key, account or reconnect can replace a possible send. An independent later message remains possible.

**517.** As a missionary, I want to stop email and keep calendar updates, so that I can change one choice at a time. [Phase 28 M32, #2123]

- Keep independent local switches. "Stop email" prevents new sends at once. Preserve the actual result of anything already handed over. Stopping calendar use leaves local mail settings alone.
- Record which purposes really share one permission at Google or Microsoft. Two registered apps do not prove independence. Asking for less does not take a permission back.
- Before removing company access show all affected uses, without revealing another ministry's details. Stop those uses here first. If the company withdraws access first, block all affected uses on learning of it and show which stopped.
- Reconnecting a calendar requests no mail rights. Record and show any accumulated rights returned. No stopped mail, old send permission or message body returns.

### The Missionary Support Feed

**518.** As a missionary, I want to see support activity and balances in an approved program, so that I avoid entering them twice. [ADR-0097, D7, #1166]

- This first read-only feed follows ADR-0097. Phase 21 owns the facts and supplies the source views through #1166 after its four prerequisites. The work on participants and access is merged (#4096), and its ticket #1137 is still open.
- Ask the first ministry at its first session which support programs missionaries use. The feed does not wait for a real ministry under D7. Wait for the source, vendor permission and both sets of tests in story 529.
- Start off in every ministry. Before enablement create no subscription, permission or copy. Show no menu item, count, search result, page or API indication. After enablement share nothing until an administrator with the right activates one recipient.
- Phase 31 alone puts the feed together. Its one versioned view can be rebuilt from those sources at any time. No second contact database, ledger, migration store or editable copy. Phase 31 owns subscriptions, company authorization, record links, snapshots, delivery, cursors, resets, signed hints, health, withdrawal and proof. Its adapters translate for each company.

**519.** As an administrator, I want to name who receives whose support, so that one assignment cannot open another. [ADR-0097, Phase 12, Phase 21 D19]

- Select the recipient and subject separately, even where the destination shows them as one. The subject is one exact Support Assignment the ministry controls. A person, household, relationship, participant or right cannot stand for it.
- Use a separate program identity and separately approved subscription for each recipient and assignment. Phase 12 checks the recipient. Give distinct rights to manage, activate, view, stop sharing and see technical proof.
- Management alone allows no reading of givers, export, contact, access to books or outside deletion. Participation, a workspace role, switching over old balances and choosing what a missionary sees cannot open this feed.
- Fix one ministry, Legal Entity, destination organization, product, environment, purpose and Designation or Field Account. Record the resources, closed field list and their versions, currencies, exact history bounds, format version, adapter certification and current authorization number.
- Record when each version begins. It applies forward only. Bulk setup makes separate subscriptions with separate approvals, coverage, reading positions, substitute IDs and withdrawals. This holds for one person with several assignments too.

**520.** As a finance lead, I want the feed to use the same figures as Field Accounts, so that a missionary does not see two balances. [ADR-0090, ADR-0097, Phase 21 D8]

- Phase 21 supplies checked support activity and separately dated support balances. It supplies versions for the purpose, recipient and assignment, hidden identifiers, privacy checks, how far each source is complete and marks for withdrawn records. Its list of permitted fields is closed.
- Phase 14 owns supporters and recognition. Phase 16 owns commitments. Phase 21 already includes the permitted results. Never read those sources again from rosters, credits, recurring payments, permissions or raw tables. Copy the ministry's administrative share without recalculating it.
- Show one live balance per currency with its own date. Unposted or processing work cannot change it. No second provisional or confirmed balance. Keep exact amounts, ISO currency codes and original dates. No combined converted total counts as official.
- Say that "Received" describes the ministry's gift record. The support balance is neither the books nor the bank balance. It cannot establish ownership or say money is available, withdrawable, ready for payroll, payable or paid.
- Exclude readiness to close, settlement, payouts, bank and accounting data, assessment rules, compensation funding, reimbursement obligations, payroll drafts, company operations and payments. A fetch, acceptance, notice or end changes none of them. Payroll permissions, connections, adapters, evidence and operations remain separate.
- At the move to Field Accounts rebuild current results once for authorized readers through the normal version and snapshot. Imported reference history is read-only and stays out of feeds and notices. Replay no old changes, notices, accounting work, emails or automations.

**521.** As a missionary, I want private records to remain private on every page, so that comparing two months cannot reveal a giver. [ADR-0097, Phase 14, Phase 21]

- Apply the source owner's checks and the field checks for release outside Asym before listing, counting, calculating, paging, assigning positions, storing copies, sending hints or recording diagnostics. Leave out any field without a clear yes. Exclude protected workers from ordinary activation.
- If the ministry hides a balance from the missionary, do not look it up, calculate it, cache it, export it or alert them about it. No figure derived from it can reveal it. Other funds in a split gift stay out.
- Only after the checks, replace source IDs with stable references unique to this destination, recipient and subscription. No global number leaves. For anonymous or private gifts give only the individual occurrence the identity necessary for corrections and repeats. Never link two such gifts by a hidden person.
- Test Phase 14's prohibited disclosures across first copies, changes, withdrawals and comparisons between periods. Recognition gives no permission to contact anybody.

**522.** As an administrator, I want the feed to stay within the purpose I approved, so that adding a field elsewhere cannot widen it. [ADR-0097, Phase 28 D41]

- Before every read and waiting transfer ask the one permission service again. A personal key, company sign-in, role, reading position, saved page, successful earlier read or "Connected" cannot substitute for current permission.
- Refuse extra methods, contact fields and changes before reading a protected list. Leave valid reads working. A correction to allowed giving data can still go out. Take no gift or contact writes back.
- Phase 28 opens no contact exchange, hidden connection, advance switch or automatic export. Explain what the giving feed shares. Promise neither contact updates nor that nothing ever leaves.
- Later relationship and contact data from Phase 28 require separate approval for a purpose and independently versioned resources. They cannot widen Phase 21's fields or decide support, giving, commitments or balances. No connection copies changes to goals or support plans. Leave these out along with coverage estimates, reserves and forecasts. Any addition needs a separate decision and certification.
- Widening needs explicit permission for a new future version. For a reduction block further disclosure first, invalidate affected reading positions and cancel or recheck waiting deliveries before any cleanup.

**523.** As a developer at a ministry, I want a complete first copy for the approved period, so that I can tell what it covers. [ADR-0097]

- Begin with a snapshot, the full permitted view at one cut. Save one fixed list called the Coverage Manifest. It states the inclusions and exclusions, bounded history, fields, currencies, adapter and format versions, how far each required source was read and the common cutoff called snapshot_through.
- Require a start and end for the permitted history. Offer no whole-history default. "Complete" applies only to that coverage and cut. Show freshness separately, including when a complete copy is now old.
- The receiver reads the feed at the ministry's own web address, like every program (Decision 9).
- Read every page from the same generation. Resume an interrupted page using its page cursor, a marker that tells Asym where to continue. Only the last page gives a change cursor, even for an empty snapshot.
- Changes start strictly after the cut. Test a gift recorded during paging. It appears in the snapshot or the first round of changes with no gap. Never fill a gap by guessing a date.

**524.** As a developer at a ministry, I want to resume by number, so that a late correction with an old date reaches me. [ADR-0097]

- Asym's saved position only rises. Delivery numbers order transfers, never financial events. Never catch up by date. Keep financial dates at the source values. A receiver uses the cursor unchanged. It cannot read or sort the value.
- Bind each cursor to its subscription, current authorization and number, query and format. Permit replay within those bounds. Start with a lifetime of 30 days from issue for both kinds. (default)
- On an otherwise authorized request with an expired, incompatible or out-of-scope cursor, answer with status 410 ("gone") and the fixed reason `cursor_reset_required`, in the error format of story 590. Start a new bounded snapshot at a fresh cut under current rights.
- Reset only Phase 31's disposable view and delivery position. Preserve the unchangeable subscription, coverage, change envelopes, delivery evidence and source versions under their retention rules. Rewrite no source in Phases 14, 16, 21 or 28.
- A reset imports and merges nothing. It deletes no outside work and proves no deletion.

**525.** As a finance lead, I want linked corrections to arrive together, so that half a transfer never changes a balance. [ADR-0097]

- Deliver each change at least once. The receiver recognizes repeats by a fixed ID for each change within its subscription. Apply changes by record reference and rising record version, never by date alone.
- Include the recipient's reference, kind of operation, full current permitted record, source and version. For money give the ISO currency and whole minor units such as cents.
- Send financial corrections, reversals and reallocations as new fixed entries linked to their originals. A merge at the source also creates a change. Overwrite no history and merge nothing at the destination.
- Give each related group its full member count and a digest to check the contents. Deliver it whole in one page and apply all members in one step. If the group cannot fit or a member is missing, do not advance. A receiver applies no part of a split group until it verifies the whole. Test a crash between receipt and application.

**526.** As a developer at a ministry, I want scheduled checks, so that a lost notice costs no data. [ADR-0097, Annex B T19]

- For a certified receiver only, a signed hint says something changed. No personal details or amounts. The receiver fetches under current rights. Scheduled comparisons and fetching decide what arrived.
- Show the last complete fetch, the last confirmed position, delay and gaps by subscription. Slow delivery to a receiver that falls behind. Keep accepted changes and give other ministries and receivers fair turns.
- Keep proof of each transfer against its subscription. Distinguish fetching, acknowledging receipt and applying changes there. If application cannot be proved, say so. None proves a payment, accounting release or final reconciliation.

**527.** As an administrator, I want to stop sharing at once, so that I can protect a person even when the other program cannot answer. [ADR-0097]

- "Stop sharing" denies new reads and waiting transfers first. For a record withdrawn from a continuing feed, use only a substitute ID previously disclosed to that same subscription. Send no current identity or reason. Never infer withdrawal from an absent row.
- A withdrawal says only that the recipient can no longer get that record through this subscription. It gives no instruction or assurance about keeping an outside database, local copy, export or backup.
- Show five facts distinctly where they apply. Further access denied. Withdrawal delivered. Removal confirmed by the program. Removal unsupported. Outcome unknown. Record the evidence for each. Disconnection and a delivered withdrawal are no proof of erasure.

**528.** As a missionary, I want separate pledges, so that no monthly promise is invented. [ADR-0097, Phase 16]

- Keep each pledge separate, with its currency, frequency and corrections. Preserve recognition, privacy and levels of authority. Never combine unlike amounts or infer a monthly value.
- For any unsupported meaning, including a second currency or pledge, offer only what the product can express without loss. Tell the authorized reviewer exactly which meanings are omitted. Otherwise keep that kind of data off.
- TntConnect is not opened yet. It requires its maker's exact authorized DonorHub route and certification for production. MPDX is limited to expressly authorized organizations already using it. Neither a logo, a query interface, a local adapter, a test environment nor a guessed protocol qualifies a product.

**529.** As a reviewer, I want two sets of proof before any feed opens, so that I can tell what was tried with the actual program. [ADR-0097]

- Require company approval and both sets of tests for each adapter, product label and subscription version before live use. The common tests prove what Phase 21's own decisions leave out, exact currencies, complete versus fresh, no gaps, replay, crashes, final cursor, reset, linked corrections and whole groups.
- Change each boundary in story 519 in turn, including account, assignment, field, period and authorization number. Prove isolation, current permission, anonymity across snapshots, safe hints, fair slowing and evidence without private details.
- The company tests fix the exact product, observable version, region, environment, direction, production organization and authorization. Prove format, supported meanings, history, limits and volume. Record proof owner, date, expiry and what suspends approval.
- Test that fetching or confirming is never shown as application and that delivering a withdrawal or disconnecting is never shown as removal. Use made-up people throughout.

### Doors of other phases and optional adapters

**530.** As a finance lead, I want one way to manage each money account, so that nobody can post twice through different pages. [Phase 20, ADR-0246, D7]

- Phase 20 alone connects, tests, delivers, retries, repairs and disconnects Stripe, QuickBooks Online and Xero. Phase 31 shows Phase 20's status and links to its commands. It adds no sign-in, destination list, hand-over or book entry. Phase 20 builds no general connection service. Stripe uses its own setup pages. Store no ministry Stripe key.
- Keep payment, bank data and accounting connections separate per ministry and Legal Entity. Each Legal Entity chooses its books under Phases 20 and 49. No ended connection, outage, unpaid bill, rehearsal or restore moves them. Accounting does not wait for D7. Sharing storage later requires an explicit move preserving ownership, identity and proof.
- Stripe has test support. The merged accounting sign-in can reach QuickBooks and Xero, and is switched off. Read-only accounting evidence needs separate permission later. Exchange with church management programs has no owner, company or date yet.

**531.** As a finance lead, I want payroll drafts kept apart from accounting, so that an accepted line cannot be paid or sent again by this connection. [Phase 21, Phase 20]

- Phase 21 fixes ministry, Legal Entity, product, account, country, test or live, payee, currency, cycle, operation and live approval. Keep payroll separate even at the same company. No calculation, approval, submission, posting, payment or writing into books.
- The planned profiles are Gusto drafts, ADP Workforce Now input, Xero Payroll Australia and New Zealand drafts, QuickBooks Workforce and Xero Payroll UK files and read-back only. A test account cannot prove live use. Finishing payroll requires at least two companies cleared for live direct writing.
- Share only the steps. Check limits, preview, prevent repeats, read back, detect changes and allow Stop. No common payroll interface, shared message, overwrite, general AI relay, ministry code or automatic switch. Never resend or reroute confirmed or uncertain lines. Repair only the proven remainder.

**532.** As an administrator, I want to know which service sends our mail, so that I can repair the right one. [D18, ADR-0244, #2913]

- Phase 17 starts with managed mail. For a ministry's own Resend account an administrator enters a send-only key. Check it on the server, set up signed notices, prove the address, prove that tracking is off, and send a test before Ready. An open or a click never proves reading. No Resend sign-in button or other mail company until separately approved.
- A switch makes a new version. Preserve messages, consent and refusals. Asym's own mail has its own owner. No invented ministry. See Annex B T22 and T25.
- Phase 31 supplies newsletter access, state and hand-over. Phase 32 moves people and refusals under Part 9 with Phase 12. A mass send test alone proves none of those rules. Neither Resend nor Mailchimp creates a second contact database or bypasses Phase 6.

**533.** As a giver, I want my texted keyword to lead to the right gift, so that I can check its purpose before paying. [Phase 43, Phases 5 and 13]

- Phase 43 owns the channel, sender and evidence. Before activation check Phase 3 and 6 consent and compliance, the law then in force for this ministry and use, nonprofit rules, the provider's limits and privacy. Phase 28 mail and calendars grant no texting rights.
- Phase 43 uses the existing giving target check and carries keyword, source code and giving context through the link to secure checkout. An unknown number gets only the approved public reply. No payment inside a text.
- Phase 31 supplies the connection, key, renewal, checked receipt and repair without waiting for D7. Prove registration for this ministry, mode, account, sender, purpose and country. No typed approval. Twilio is a candidate only until Phase 43 qualifies a company.
- Bind each message to the verified connection before reading it. Apply stories 502 and 503 before confirming receipt. Account and message IDs identify neither ministry nor act. Never retry an unknown send with a new key, number or company. Automations add no sender.

**534.** As an administrator, I want to test company sign-in without granting access, so that I can introduce it gradually. [Phase 44]

- Phase 44 owns sign-in and automatic account setup. It takes only the scoped connection, credentials, renewal, withdrawal, checked messages, limited history and repair. Test control of the account in this ministry and environment. A test grants no live rights.
- Track draft, test, available, required for chosen staff, degraded, suspended, retiring and disconnected apart from permission. Try a small group before everyone. Bind the automatic setup key to one ministry, one connection and only the certified steps.
- Review replacement and the finite overlap of certificates and settings. Retire old trust explicitly. Late messages cannot reopen it.
- While suspended, a connection lets in nothing that would open access. New sign-ins and new accounts can also be stopped alone. Ending access and repairing it still work. Only work that ends access, and was checked or safely accepted before, may still finish.
- An account created only in part has no rights and stays visible for repair. A retry makes no second one.

**535.** As a finance lead, I want to keep a complete records package without a storage connection, so that we can leave with our records. [Phase 21 D26, Phase 29, ADR-0115]

- Phase 21 owns the Field Accounts package and custody. Phase 29 holds the files. Phase 31 uses only permitted file views and events. First provide full browser download and print, with JSONL, spreadsheet-safe CSV, readable PDF or HTML, originals and checksums. Download, print, a claimed copy, proven transfer, keeping and deletion are separate facts.
- Only then may Phase 31 certify and prove optional transport to one destination chosen and owned by the ministry. Keep the right to send separate from read-only inspection. No general file key, pasted key or automatic attachments. No set of Drive, Dropbox, Box, SharePoint, S3 or SFTP connections at launch.
- For each use document the creating action, evidence, readers, storage, failure repair and tests. A connection must qualify for the exact event it reports. Identify person, Asym or connection as reporter. The report alone cannot end a contract, settle payment or prove receipt or acceptance.

**536.** As an auditor, I want proof that the right place received every file, so that a partial upload cannot count as safe custody. [Phase 21 D26, Phase 29]

- Require the company's own authorization with minimum rights for this purpose and exact destination. Prove current access, version, limits, region, other processors, key handling, backup, restore, withdrawal and exit. Storage grants no new reading rights.
- Write and read back the package list and files. Check integrity against the checksums. A mark that the company gives a file (its ETag) or a message that the upload was accepted is not enough. Detect a changed destination. Keep the original operation and safe copy on failure or uncertainty. Resolve partial writes before retry.
- Preserve holds and restrictions. Export authorizes no deletion. Restore revives no expired package. To leave, copy, verify, register, switch reads and watch before deciding about earlier copies.

**537.** As a web editor, I want measurement to respect visitors' choices, so that nobody gets a person's browsing history. [Phase 22 D15, ADR-0132]

- Phase 22 keeps local totals and reports with small groups removed. Only those safe totals may leave after separate approval and certification. A read by a program, an assistant or a search engine never counts as a visit. No company script, key or choice of service at launch. One optional Phase 31 adapter waits for proof of purpose, fields leaving, consent or objection, company, region, retention, deletion and measured versus estimated figures.
- No visits, identifiers, visitor hashes, raw requests, timelines, replays, past logs, custom events, free content or pasted keys. No page switches, custom measures, report builder, funnels, heatmaps, advertising pixels or tag managers.
- Outside estimates or observations establish no people, shares, conversions, gifts, attribution, settlement or payment.

**538.** As a fundraiser, I want a possible employer match kept separate from a gift, so that our total stays true. [ADR-0006, Phase 14]

- Employer search and then submission and status exchange wait for a ministry's need. Phase 31 uses only Phase 14's versioned event contract and payer names for Double the Donation, HEPdata or Benevity. Apply export and consent rules. Reveal neither giver nor gift existence.
- Archive originals starting with the first outside sender. Keep free text out of Asym's tables. Use story 499 links without changing Phase 14's tables. There, company IDs belong only in the external reference and source fields and archived messages.
- Separate unclear events for review from exhausted processing failures. If a similar match is open, create nothing and ask a person. If automatic creation opens later, use ministry and event ID against repeats. Count no expected match as received.
- Volunteer hours, payroll giving and program delivery of donor advised grants have no date. A later DAFpay or Chariot grant uses the manual record with a different origin.

**539.** As a staff member, I want to know which work can proceed by hand, so that we need no unproved connection. [Phase 41, ADR-0243, #2912]

- Signing and background checks stay manual until a ministry needs them. Phase 41 selects each service and settings. Phase 31 tests and clears each company and connection separately. A checked scan stays manual evidence, never a certified electronic signature.
- Phase 42 uses Phase 31 connections only. Outside sites use links and approved operations. No Git connection. See Annex B T30. Only an explicit founder decision could reopen it. First settle repository and branch proof, approval on both sides, revisions ending old keys, callbacks, late events after reconnect, stopping and recovery. Phase 42 would own the app pages and builds.

### Which connection may be promised

**540.** As a reviewer, I want one written profile per company and use, so that a trial cannot become a promise to every ministry. [Roadmap P31, D24]

- Weigh seriousness, fit for missions, ministries helped and upkeep. Neither request count nor money decides alone. Before building check actual sign-in, permission, terms, licence and plan.
- Name source, receiver, facts, allowed actions, versions and exclusions. Document time, size, volume and retry limits including story 506. Name the support owner (story 487). Specify checks, suspension and recovery. Publish instructions. Test stopping, failure and recovery with the actual company before enabling that ministry and purpose.
- Prove scoped access, key rotation, checked receipt, withdrawal and repair without any consumer, including Phases 43 and 44. Show one scoped operation, event delivery, failure and withdrawal in the order of Annex A. No universal company interface.

**541.** As an operator, I want to know whose agreement applies, so that I offer only what my copy can support. [D24, Implementation Decision 4]

- An independent operator applies at each company with its own accounts. Availability depends on implementation, terms and its agreements. No Asymmetric.al keys, listings or agreements transfer. Offering its connections to other copies would need a new founder decision.
- Compare managed sign-in such as Nango with building inside Asym alongside the decision on notice delivery. Start in Asym. (default)
- Another company carrying notices or holding sign-ins needs the founder's yes. Never start both alongside the importer.

**542.** As an administrator, I want to know which connections have passed their checks, so that I can plan our work. [D8, D18, D24]

- Asymmetric.al will support all five for hosted ministries. See Part 12 for contacts, hours and alarms. None has complete limits and proven recovery today.
- Signed notices for a ministry's programs wait for D7. The feed follows story 518.

| Connection    | Limits and account                                                                                                                                                             | Recovery today                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| Staff AI apps | Staff or ministry. Claude and ChatGPT Business first, Gemini later for monthly totals only. Parts 1 to 4 set limits                                                            | Database stops tested. No real app trial  |
| Ministry AI   | Monthly and daily limits in Part 5. Ministry agreement for OpenRouter and Vercel. Asym agreement for Claude's button if approved                                               | Pause and manual work planned             |
| Newsletter    | Ministry account and maker agreement. Part 9 limits. Try the first ministry's program if approved, or Constant Contact first for a US or Canadian ministry with none (default) | Signed approval and break test missing    |
| Resend        | Managed or ministry account. As read in December 2026, news requires Yes. Keep shared complaints below 0.08% (Part 9)                                                          | Stand-ins only. Brake pending             |
| Inngest       | Operator account. The reviewed free plan pauses at 50,000 monthly runs and steps combined. Paid plan before first ministry                                                     | Simulated recovery. Outside check planned |

### Fixed words on screens

"Integrations & Agent Access", "Get help", "Connect again", "Unknown", "Not sent", "Stop updates", "Remove", "Cancel", "Stop email" and "Stop sharing". Part 9 gives the newsletter messages.

### States and what changes them

| State               | When                                                              |
| ------------------- | ----------------------------------------------------------------- |
| Not connected       | No setup completed, including a cancelled or failed first attempt |
| Connecting          | Sign-in or proof pending                                          |
| Connected           | Real answer and confirmation, including after repair              |
| Needs repair        | A person must restore access                                      |
| Off after a restore | Until its owner confirms it once (story 633, default)             |
| Disconnected        | Final from any state                                              |
| Paused              | Beside the state with the reason, until cleared                   |

### Limits and starting values

| Value                                    | What it limits                                                          | Source                        |
| ---------------------------------------- | ----------------------------------------------------------------------- | ----------------------------- |
| One confirmation per eligible connection | Owner after a restore                                                   | default                       |
| Last four characters                     | Key hint for ministry AI and Resend                                     | D8 and existing mail practice |
| Ten minutes                              | Company sign-in, and the age of a recent password (story 490)           | default                       |
| Ten seconds and 1,048,576 bytes          | Account check                                                           | default                       |
| Ten tries including the first            | Safe retries of passing faults                                          | accepted                      |
| One                                      | Active or unresolved calendar copy per appointment, person and ministry | accepted                      |
| Off                                      | Personal sending and the feed in each ministry                          | accepted                      |
| One                                      | Primary mailbox per person and ministry                                 | accepted                      |
| Five minutes                             | Personal mail hand-over                                                 | accepted                      |
| 30 seconds                               | Personal mail call                                                      | accepted                      |
| 262,144 bytes                            | Personal message before a lower company limit                           | accepted                      |
| 30 days                                  | Feed cursor from issue                                                  | default                       |
| Two companies                            | Live direct writers to finish payroll                                   | Phase 21                      |
| Below 0.08%                              | Shared spam complaints                                                  | Resend                        |
| 50,000                                   | Monthly runs and steps combined                                         | Inngest free plan reviewed    |

### What this part does not do

No marketplace, ministry code, hosted editor, general AI relay, separate key hosting service, SQL or free web calls. New products need their own decision. No import pulls records out of another system. Imports use files (Phase 30). A later pull would be a connection under this part and end in that import (default). Phase 21 builds no second connection service or AI endpoint. Phase 34 uses only registered actions. If a fund feed opens later, gifts for named missionaries stay with the Missionary Support Feed. (default)
