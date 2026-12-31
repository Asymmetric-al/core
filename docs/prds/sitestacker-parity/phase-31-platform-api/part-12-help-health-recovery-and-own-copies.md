# Part 12: Help, health, limits, recovery and copies run by others

This part follows a fault from the first missed check to the person who can put it right. It also says what survives a stop, a move or a restore, and what must be erased.
Part 10 shows each connection to the ministry. Phase 31 supplies the facts behind it, the checks, alarms, "Get help" and a way to reach help during an outage.
Some checks, limits and saved steps exist today. No connection has passed this whole test. Ministry help, support grants and the outside check are still planned.
Before each connection opens, publish its limits and help hours, name its support owner and test recovery and alarms. Saving and sorting requests for help has a release of its own. This phase builds it.

### Get help

**599.** As a staff member, I want to ask for help where my work stopped, so that I need not guess which company to call. [D24]

- Put "Get help" on every connection in "Integrations & Agent Access". Link from the affected work. Show who answers first, even when the cause is unknown.
- Where Asymmetric.al hosts, it takes the first call for all five connections in story 542. Administrators can put a ministry administrator or computer helper first. Keep the route to Asymmetric.al visible.
- For hosted ministries a person at Asymmetric.al checks and repairs Asym's part. They explain what is known, what is unclear, who can do the rest and the next safe step.
- Givers and missionaries still ask their ministry. Its Support inbox stays closed to AI (story 340). It is separate from requests to Asymmetric.al. Website editors and visitors see no change.

**600.** As a staff member, I want to know what went out before I ask for help, so that I do not send a letter twice. [D18, D24]

- Show "The connection to your newsletter program stopped. Your email is still here. Nobody has got it yet." only with proof that the break prevented the entire mailing. Offer "Connect again" to whoever can use it. Others can reach that person.
- For a lost answer show "unknown". For partial results use story 476. Neither help nor repair releases a mailing.
- Name a known account fault. For billing link the account holder to the company's billing page. Never guess the cause.
- Keep the draft, state and "Get help" after failure. No server codes, capacity talk or advice to keep reloading.

**601.** As a staff member, I want to see what I am sending for help, so that I can explain a fault without exposing a giver. [D24, Phase 23]

- Preview destination, ministry, site, page, connection and request references, action, time, save status, fault class, last success, tries and service trouble. Mark unknowns.
- Omit giver details by default. Exclude protected content, record values, links with secrets, sign-in data, raw errors, chat words and mailing text. Ask for no screenshot.
- Let me describe the fault and mark it urgent. Warn against personal details or keys. Keep my words private, outside alarms. Explain that asking gives no record access.
- Show waiting until saved with original time and number. Only then confirm. A second press checks that number first, even after a lost reply. On failure show the separate address.

**602.** As a staff member, I want a way back to my request even during an outage, so that I know whether anybody has it. [D24]

- Show the sender the number, age, arrival time, person responsible, last human update and next step. Only the sender and assigned help staff can open the request (default). Receipt, alarm, acknowledgement, reply and repair are distinct.
- Give staff the operator's independent help and status address in advance. Test without app, sign-in, ministry mail or runner. Public updates name service, impact, time, last check and next update only.
- Save reports there even without a number. Match privately on recovery, preserving age and sender. Verify the asker. A number alone opens nothing.
- If checks fail show the last known time. Silence alone proves nothing.

**603.** As an administrator, I want the promise of help in writing, so that I know what to expect before we entrust real gifts to Asym. [D24, Phase 30]

- Until decided show "No reply time is promised yet." Configure the receiving role, people, stand-ins, hours and alarm destinations. Alerts still reach named people.
- When drafting the first real data agreement ask the founder about hours and weekday reply times, then night calls including leaks. Ask who answers, what it costs, who writes the promise and whether to allow story 655. Allow time to arrange cover.
- Publish each connection's hours, zone, holidays, clock start and update terms before use. Do not imply a repair time or guaranteed availability.
- When drafting that agreement ask whether saving and grouping requests must work before real gifts or only before payment. Aim for this separate release and the promise before real data. (default)

### Sorting requests

**604.** As a support person at Asymmetric.al, I want reports of one fault together, so that I can work on its cause without losing a question. [D24]

- Use fixed rules to group by ministry and fault, listing every affected connection. Link to shared incidents without joining ministries' reports.
- Keep each number, sender, age, urgency, assigned person and reply. Show how long the oldest unanswered request has waited. Regrouping or reassignment never resets it.
- Distinguish no requests from failed loading. Saving, routing and ownership work with AI off.
- A person corrects groups, records checks, answers and closes with the result. Repair alone closes no request.

**605.** As a staff member, I want an urgent report to reach a person directly, so that a wrong label cannot hide danger. [D24]

- Route urgent, unclassified, possibly protected and suspected leak reports directly to a person. Start story 654 on suspicion. Seal sensitive words.
- Never wait for AI. On delivery failure alert the stand-in independently. Record when somebody takes it.
- A rule or person can raise urgency. Grouping, reassignment, time or suggestions cannot lower it. Urgency promises no night call.

**606.** As an administrator, I want to decide whether AI may help sort what we send for help, so that declining costs us no help. [D24, ADR-0241]

- This is Asymmetric.al's work on its own AI account, at its expense. It is separate from daily AI and future paid services. It uses neither the ministry's key nor Eve. Eve serves engineers only and reads no ministry records. Its pages and switches require Asymmetric.al's operations address, operator role and second factor.
- Keep sorting by AI off until story 607 passes, the founder chooses the company and what it may read, and Annex B W4 is in force. Ask after the trial, with the support promise before real data if ready. If undecided, fixed rules and people continue.
- A lawyer reviews the ministry's written instructions and authorization, each company's matching duties, change notice and chance to object.
- Offer the clause in the first agreement and name the company when chosen. (default)
- Require the ministry's written agreement before the first real request goes to AI. Check it again at use. If absent or withdrawn, send nothing further and give the same human help.

**607.** As a reviewer, I want evidence that AI helps with sorting, so that we only add it where the rules fall short. [D15, D24]

- Compare the same made-up requests with fixed rules alone and with suggestions added. Count right groups, wrong routes, urgent misses and minutes through human correction. Use rules for known codes. Test AI on descriptions in people's own words. (default)
- Pass only if correct groups increase or total time falls, without more errors or any urgent miss. (default) Try a wrong label, stopped model, urgent report during an outage, hidden order and possible protected detail. Prove each reaches a person and a late answer changes nothing.
- Screen on the server first. Withhold anything doubtful. Send only the permitted screened text, marked "came from outside", with no attachments, tools, record access or access to the ministry's Support page.
- AI may suggest a group, who should look and greater urgency. Only a person or fixed rule decides. AI cannot move, hide or close a request, lower urgency, repair or answer. A person answers. An AI first reply is not opened yet. It needs a new founder decision after real questions exist.
- Phase 40 may separately explain delivery failures, draft safe words or summarise repairs.

### Checks and alarms

**608.** As an operator, I want to know when a connection last worked, so that silence is visible before somebody complains. [D24, #2683]

- Check even idle connections under story 486. Require an interval, deadline for success, recipients and stand-in. Report a break to the repair owner the day it is found. Name who maintains each connection and certificate, gets warnings and approves replacements.
- Keep first failure, last try, last proven success and consecutive misses. Count missed starts. A check cannot spend AI credit, extend an approval or advance the last complete catch-up. No routine calls after Stop.
- Unless a profile sets a shorter interval, stagger hourly checks. Alarm after three consecutive misses or three hours without the due success, whichever comes first. (default)
- Act immediately on refused sign-in, confirmed withdrawal or safety trouble. End a withdrawn AI connection even if the company sent no notice. Keep Part 9's separate refusal checks.

**609.** As an operator, I want a failing web address brought to me, so that staff can keep the right address without risking their sign-in. [D4, D24]

- Check destination and answer at each new access key and every six hours. Alert the operator on the first failed check. Keep the start of the fault.
- Show failure at once. Use story 109's expiry checks and story 104's one-day warning and recovery message (default).
- Three ministries failing within 30 minutes means immediate operator alarm and no pause or end. (default)
- Apply stories 103 to 108. Pausing when an address points elsewhere awaits Annex B W2 (proposal).
- When only assistants still use a name show "Other uses remain". Link to Part 2's list. Without access give no names or count.

**610.** As an operator, I want a check outside Asym and Inngest, so that the alarm works when the service it watches has stopped. [D15, D24, #2683]

- From a separate service check the public response, database readiness and a fresh sign that a scheduled job actually finished. Distinguish the app being down, a stopped runner and a check that itself went missing.
- Check every minute and alert after five minutes without a healthy result. Test the alarm route itself on the same schedule with an independent receiver that notices silence. (default)
- Send through a route independent of those services and the affected ministry's mail, to a named operator. Record arrival and acknowledgement separately. Escalate failure of delivery at once and missed acknowledgement at the deadline set for that alarm.
- Prove with a person receiving the test, including failure of the first route. An error report, a status page or a successful send alone cannot pass. See Annex B K27.

**611.** As an operator, I want each alarm to say what needs attention, so that I can limit the harm and prove recovery. [Phase 17, Phase 28, #2683]

- Watch overdue accepted work, missing calls, old queues, repeated limits, expired sign-ins, unknown results, failures after the last try and missed deletion. Check age against the promised time even for one item. Measure time to detection and to recovery.
- Set an owner, backup, threshold, acknowledgement deadline, impact, safe check, way to contain, repair or reverse, proof of recovery and next contact for each. Group repeats of one fault. Escalate new harm. Clear only on fresh evidence.
- For Phase 28 personal mail, stop on one confirmed unauthorised read or send. Alert on five unknown outcomes for one provider profile in 60 minutes. Reduce work after three consecutive rate refusals. Look for waiting confirmations after five healthy minutes. For calendar copies flag a change without a result after five minutes and an unconfirmed removal after 60 seconds.
- Send repeated mail limits to the connection team and delayed missionary AI results over 30 minutes or provider errors to the shared AI team. Keep the manual editor working. Apply story 420 for a missing list.
- Measurements have no labels with a ministry ID, name, web address, form value, personal detail, key or content. Use a safe reference to find the protected case.

**612.** As a staff member, I want to hear when I can help, so that routine retries do not bury urgent work. [Phase 17, D18, D22]

- Confirm my action at once with its true state. Leave routine success and retries visible in reports. Use Workflow runs, Needs attention and the shared task and notification systems. Keep technical failures on the engineers' list alone.
- Use Information for context, Attention for work to do and Urgent for time-sensitive harm. Start money failures and exhausted attempts as urgent. A ministry may quiet ordinary faults. Required safety warnings cannot be muted. Direct critical trouble immediately to whoever can act.
- Enter every automatic message in Phase 17's catalog, including connections, stops, limits and failures. Use made-up people in previews. Packages shared across ministries contain no keys, recipients or history. Send only the fields allowed for that message.
- Open work cannot be dismissed. After it ends the internal notice stays readable for 90 days. Loss of access hides it at once. Keep operator mail off ministry connections. The platform mail plan covers only Eve's owner. Staff account mail needs its own approved contract.
- Email every waiting mailing's owner and an administrator the day a newsletter connection breaks. Use the independent route if required. Do not take an email for proof of a reply.

**613.** As an administrator, I want the last good result beside today's trouble, so that I know which work to check. [Roadmap P31, D24]

- Supply Part 10 with account, permissions, last use, last success, last complete update, affected operation, count and age waiting, unknowns, owner and next step. Include items set aside and missing mail notices, and feed delivery evidence.
- Show asked for, waiting, accepted, refused, unavailable, failed or unknown separately for each action. Give people and programs safe errors without company or database details. A failed read cannot undo acceptance or mean an empty list. Unknown is neither zero nor No. No fallback to old private data.
- Separate AI failure, failed search and source refusal. A short failure pauses affected work. It proves no deletion, withdrawal or end at the company.
- Phase 43 shows pending, rejected, out of date, disconnected or ready per text number step. Phase 34 shows what each run awaits. Both name owner and next step.

**614.** As a builder at Asymmetric.al, I want work saved at every step, so that a crash cannot lose it or start it twice. [D15, D24, Decision 49]

- Write each hand-over to Inngest in Postgres with its cause. Commit before calling out. Save completed steps and the next due step. Use the shared clock. A callback alone cannot carry required work.
- Apply stories 393 and 507 across runs, versions and recovery. The source gives each effect a lasting identity and decides what happened. Allow one worker at a time per effect. A regular scan repairs missed hand-overs only.
- Before each effect or redelivery recheck claim, version, rights, Legal Entity, privacy, recipient consent, limits and deadline. Use only references and safe routing codes in events, step results and repeat keys. No batch mixes ministries. Save the hand-over and each result in Asym. Company checks for duplicates are extra. Resume from the saved step after a crash, with no second runner.

**615.** As an operator, I want retries to stop at a known point, so that a passing fault cannot turn into a flood. [D24, Implementation Decision 49]

- Repeat only safe work after passing faults (story 508). Count all tries, including the first. Keep content, destination and key. Vary growing waits and honour longer waits from the company. Adjust the rate per ministry and connection to each reply.
- For a refused hand-over to the runner wait one minute first. Add a minute per refusal (default). Stop by ten tries or earlier at the deadline or end of the company's protection for that key.
- Refused sign-in stops work and asks a person. Apply Decision 49 to AI. Show the next try or what the person must still remove. Leave exhausted work with an owner and its original identity. No useless retry button.

**616.** As a staff member, I want a missing answer investigated, so that a second press finds the original work. [D18, D24, Phase 28]

- If a call may have gone out but no answer came, show "unknown". Check that exact effect at the source at most three times within the deadline before handing it to a person. With no safe lookup go straight to the person. (default)
- Apply story 509 even on a second press. Promise no exact delivery count. Use story 477 for mailings and story 512 for calendar copies. Do not switch account, destination or key. Repeat automatically only with proof of no effect.
- A stop before source acceptance prevents the effect. Afterwards show what can still be cancelled. Record valid late evidence without starting more work.

**617.** As a reviewer, I want contradictory evidence kept together, so that the last answer to arrive does not decide what happened. [Phase 6, Phase 28]

- Stop conflicting content under one identity. Preserve contradictory final facts separately. Open one repair case. Neither wins by arrival time.
- Use story 513 for calendar conflicts. Repair through the source command with approved references. No company console replay, direct edits, deleting people, clearing ended rights or broad reading of private history.

**618.** As an operator, I want a tried plan for each failure, so that the next person can repeat the repair safely. [Roadmap P31, Phases 34, 43 and 44]

- Cover setup failure, refused registration, expired evidence, transferred number, wrong account, last owner gone, lost certificate, stolen key, wrong recipient, disputed consent, abuse, missing work, wrong automation version, lost rights, unknown result, outage and restore.
- For each name the responsible person, safe evidence, exact supported command, when to stop, whom to call and proof to collect before reopening. For a stolen key block use at once, end it at the company, replace it and check what happened in between.
- Try each connection with a deliberate break and a lost answer. Show that the right person knows the same day, repairs without losing a refusal and finds one effect. Distinguish tests with stand-ins from trials with the company. A green status page cannot pass this test.

### Limits on use and cost

**619.** As an administrator, I want to know the limits before connecting, so that I can plan the work. [Constraints P31, ADR-0177]

- For each operation publish the fields, size, count, rate, parallel work, queue size, wait, deadline, retries, fair share, pauses, retention and measured results. The owner sets missing numbers before release. Record changes in one place and tell ministries before applying them.
- Say whether excess work is queued with a receipt or refused before anything changes. A program gets Decision 18's limit, remainder, reset and wait. Tell people when to try again and preserve their work.
- Show no hosting cost chart, capacity page or hosting quota meter. Do not take down a public site for cost without an accepted rule.

**620.** As an operator, I want the limits checked together, so that parallel calls and a change of key cannot buy extra turns. [ADR-0240, #2914]

- Use stories 209 and 210 for separate refillable read and change limits by token and ministry. Preserve shared ceilings as keys change. Check all remaining allowances together in one database function. Refuse excess simultaneous work immediately. If a limit check fails, refuse the call rather than opening the door. Keep Stop available. Store only disguised network addresses in counters.
- Phase 12 checks and records each governed release before sending. Allow one permission lookup and one counter update per read at most. Count per person or assistant and purpose. A zero allowance blocks the read. Above an ordinary limit require fresh, stronger proof from the person or assistant's owner. Protected limits are final.
- Check the owner's live limits, exact grant, money, rate, expiry and instant stop in Postgres. Assistants move no money here. A serious unattended action needs a new decision, named rights and limits per action and day.
- Phase 40 adds spending ceilings, amounts per action, rates and stops by program or key inside Integrations & Agent Access. It opens no second console.

**621.** As an auditor, I want proof of refusals without a flood of identical lines, so that I can find the first one. [ADR-0240, #2898]

- Keep a known credential's refusal and protected reason even when the action fails. Record only the first excess per assistant per minute, separately for live keys at the right address and other known keys.
- On exchange or ending, record 20 refusals and the 21st as the limit. Then suppress repeats for the life of the code or the hour for a renewal family. Replacements inherit counts. Story 210 counts all tries separately.
- No line for unknown keys or busy or timed-out calls that did nothing. Never omit stops, lost rights, actual reads or possible effects.

**622.** As a finance lead, I want room kept for essential work, so that a busy campaign cannot hold up a receipt. [ADR-0177, #3573, #678]

- Bound queues, batches, concurrent work and database connections per ministry and overall. Take turns between ministries and connections, including feeds. Move older work up. Priority changes order only. Limit tests, exports and transfers per ministry and per person or service.
- Reserve room for receipts, imports, withdrawals, ended access and proven results. Accept refusals and delivery evidence even when sending is off, a sender has left or a campaign is over budget.
- Keep giving, public pages, accepted events, scheduled work, publishing, removal, redirects, deletion and recovery even when optional work such as AI jobs and exports stops. Refuse new optional work before the database, server or company is exhausted.
- Test overload with two ministries and continuous traffic. Prove that a stop, an accepted message and an incoming refusal survive. No lock over all ministries, endless retry or scan of all files during a request.

**623.** As an operator, I want to try protections under real conditions, so that useful traffic keeps getting through. [ADR-0177, Phase 34]

- Observe before blocking. Test one restriction at a time with people using made-up gifts, assistive technology, weak devices, staff, recognised crawlers, outside assistants and signed incoming calls. Prove allowed and refused cases and the way back.
- Measure peak work, backlog age, automation queue costs and recovery with the launch host, runner and database together. Repeat after a change of provider or deployment layout. Keep the independent alarm working.
- Phase 34 starts with one representative ministry. Prove 250 steps, depth 8, 10 branches per group, four nested workflows, 25 outside participants per request and 100 planned operations together. (default)

**624.** As a staff member, I want a timely answer under load, so that I know whether to wait or look up a saved request. [Phase 34, ADR-0240]

- At the door measure 95 in 100 single reads within one second and lists within two. Compare the monthly page with other reports under the same load. Start a notice within a minute of its event. These are release tests before any promise. (default)
- Run server code that uses the database in one tested region close to it. Allow five seconds per read and two seconds per lock. Each new assistant database command needs time limits or a written exception. Keep the next request after Stop closed even at peak load.
- Phase 34 tests a screen response under 100 milliseconds for 95 in 100, an entry under one second and event to task under ten seconds for 95 in 100 and 60 seconds for 99 in 100. (default)

**625.** As a finance lead, I want to distinguish our AI spending from hosting, so that a limit stops only the intended work. [D8, D12, D24]

- Staff or the ministry pay for outside apps. For daily work inside Asym apply stories 236 to 240 and 402. Check the named payer and reserve the maximum before sending. Keep the warning, monthly pause and separate permission to see AI use and cost.
- Never fall back to another account. Keep Claude's proposed billing account separate from anything Asymmetric.al pays for. A company limit is additional protection.
- For Phase 28 newsletter writing allow one text at a time per person and purpose. Refuse above 8,000 characters or 32,000 bytes in and 16,000 or 64,000 out. No silent cut, memory, tools or web access. Selected text cannot change the instructions, sources, keys or limits.
- Phase 42 provides neither model billing nor a hosted service for ministries' AI keys. Paid AI services wait for their own plan.

**626.** As an operator, I want the full cost and a way out before choosing a service, so that I can keep running if its terms change. [D15, D24, Constraints P31]

- Compare licence, running it ourselves, expected and peak volume, cost, data location, work to run it, support, export, replacement and deletion. Check permission for even the identifiers the company would see. Record the choice and test the exit.
- Stay on free plans until production. Use only made-up data in development. Give the founder one list and one monthly sum before the first real data. At the move to production secure paid plans, including Inngest before the first ministry.
- Count runs and steps together. The reviewed free plan pauses at 50,000 a month. Check the current terms and alert before the plan's limit. Keep the work in Asym through a pause.
- Asym carries notices and holds sign-ins itself (Decision 4). An outside company doing either needs the founder's yes before any contract or ministry data, even for the first feed (proposal).

**627.** As a giver, I want to keep my gifts and receipts when the ministry owes a bill, so that its account problem cannot change my records. [Phase 45, #2914]

- Phase 45 sets prices, subscriptions, measured extras and the stages of read-only access. Asym takes no share of gifts. Apply each stage to assistants, programs, automations, connections and waiting actions too. Show which work paused and how the ministry can repair it.
- Neither a bill nor a connection limit changes booked gifts, stops recurring charges, removes the giver's right to stop them or blocks tax receipt downloads. Do not make these depend on the ministry's optional work.
- Restored service revives no ended right and releases no mass mailing. Check waiting work again.

**628.** As an operator, I want the same checks wherever Asym calls out, so that a ministry cannot direct it into a private network. [#2914, Phase 45]

- Phase 45 owns API, MCP and notice protection, capacity, exit and single-ministry recovery. Phase 31 supplies assistant limits, ended access and checked destinations before payment. Payment waits for all of Phase 31, including API and notice limits. Annex B W3 would shorten that list (proposal).
- Apply story 506 to every attempt, including discovery, settings, app identity documents and notices. Check name and IP, connect only as checked and limit size and time. Block every address that is not public: private networks, the machine itself (loopback), its nearest neighbors (link-local), internal names and the address at which a cloud hands out its own keys (metadata). No redirects.
- Reject hostile content and other ministries' claims. Check receiver rights every time. Files trigger no fetch. Company calls run on the server, outside the visitor's browser.

### Recovery

**629.** As a staff member, I want to keep working through an outage, so that one company cannot stop the whole office. [D15, D24, Phase 34]

- Suspend only what depends on the missing service. Keep source records, manual commands, the public page and giving available. Optional search, writing help, notices and adapters see only released material. Never invent a source or hide a substitute.
- Save accepted work through downtime. Give work done by hand the same identity. On recovery find due stalled work within five healthy minutes for Phase 34. Do not rely on a half-hour scan alone.
- Leave prior deadlines in force. Switching back on revives no ended right or job. An ordinary outage requires no restore confirmation. Confirm the service with a fresh check and reopen only work that still has permission.

**630.** As an operator, I want to work off a backlog in order, so that delayed events cannot undo a later refusal. [D17, D18, Roadmap P31]

- First apply stops, refusals and withdrawals. Compare unknown effects with their sources. Settle every uncertain mailing under story 477 before resuming work. Find gaps from the last proven position in bounded pages. Keep the position until each page is safely applied. A partial list proves no removal.
- Hold events missing their parent. Apply each once in source order when verified. Ignore older state, preserve a later No and keep unmatched items with a repair owner. At the check limit in story 616 ask a person.
- Resume eligible work in fair batches. Check the current record and owner before every effect. Combine missed reminders for review. Skip expired actions with the reason. Do not automatically release work accumulated under a lost right, an AI pause or a mailing hold.
- Show remaining count, oldest age, unknowns and last complete catch-up. Close the incident after comparison and a successful check. Tell affected people what still needs them.

**631.** As an operator, I want a record of stops outside the backup, so that restoring yesterday cannot undo today's decision. [#2683, #4209, Phase 45]

- Add ended connections, withdrawn approvals and grants, and destroyed keys as kinds of their own to the one recovery journal outside the database being restored. Build no second one. Each kind says up to when it is complete. Link the ministry, kind, generation, source decision, time and order without secrets. Keep independent evidence of ministry closures, stopped monthly gifts and Phase 49's books. Compare it after a restore.
- Record a stop locally at once. Track its receipt in the journal. A missing receipt or gap alarms the operator and blocks reopening the affected scope until compared with independent evidence. A failure to record outside cannot delay refusal here.
- Keep enough independent evidence to compare later effects, blocks, erasures and legal holds. Protect it against alteration. Use it only for recovery and its audit.
- _Built by:_ Operations under #2683 with the owner of each decision. Phase 31 supplies the connection decisions.

**632.** As an operator, I want a restored copy isolated, so that it cannot send, read privately or grant access from old evidence. [#2683, Phases 34, 43, 44 and 45]

- Restore away from live traffic with all connections, outgoing work, protected reads and new access off. Old sessions, an active flag and jobs give no right. Apply the list of destroyed keys before opening any secret. Reject restored credentials.
- Compare journal entries through the cutover, once per decision. Reapply closures, erasures, blocked IDs, spent codes, lost rights, memberships, consent, routes, refusals and suppressions. Preserve holds, audit attribution and accepted effects. Rebuild counts and compare waiting work and attempts.
- Take in fresh stops through an independent protected route during recovery. Compare through the last change before opening. A gap blocks reopening. Settle all uncertain mailings under story 477 before resuming work. No stale program version may restore a reader that ignores a newer restriction.
- For one ministry use Phase 45's separate save and restore. Never turn back the others. A shared database restore reaches every ministry on it.

**633.** As an owner of a connection, I want to check it once after a restore, so that old access stays closed. [D24, #2683] (default)

- Every restored connection stays off. Old keys stay dead. Stops and refusals stand.
- After comparison, tell each affected owner at every restored ministry. Show what remains off, the account, scope, last proven effect, unresolved work and who must confirm. If nobody is left who may confirm, it stays off.
- Until this page is built and rehearsed, the merged procedure counts. It ends every assistant after a restore, and each is set up again (#4219).
- Each owner confirms each eligible connection once through the ordinary checks with fresh credentials. For a ministry's connection the second person (story 489) may do it instead, with rights of their own (default). Record who confirmed, when and the result. A failed check leaves it off.
- An ended connection cannot be confirmed. Make a new one with the required new permissions. Confirmation does not approve an action, restart a job or send waiting work.
- No job that reads records starts until an administrator confirms the AI setting and all marks since the backup (story 327). Restored automations need Part 8's own review and switch. (default)

**634.** As an administrator, I want to see what a hosting move will break before agreeing, so that we can prepare both sides. [D4, D24]

- In either direction show each approval and connection that stays, ends or must be made again, with the reason, next owner and work at risk. Compare address, operator, company registration, agreement and account. Never transfer another operator's keys.
- Stop the old sender before starting the new one. Resolve every uncertain mailing under story 477 before any work resumes. Carry refusals, withdrawn rights, marks, history, holds and saved results across. Compare through the hand-over as in story 632.
- A new main address ends old connections and keeps valid approvals under story 107. A changed company account needs a new connection. A rollback follows the same checks. Keep a single active destination and test help at the new one.

**635.** As an operator, I want proof from an actual restore, so that a written plan cannot pass on its own. [#2683, Phase 29, Phase 45]

- In automatic checks restore the real database structure with made-up records in isolated containers only. Include two ministries, a lost answer, a withdrawn key, a closed account, a later refusal, a removed reader, an erased giver and a stopped gift. Verify audit attribution after loading.
- Prove the next call with each old key fails, no outward work starts and one ministry can recover without altering the other. Test a whole restore too. Before each file group opens include its keys and later withdrawals in a separate rehearsal.
- Practise outages and moves both ways, including a refusal and uncertain mailing. Record time, gaps, owner and proof of repair. Rehearse before opening and twice a year afterwards. (default)

### Copies run by others

**636.** As an operator of a copy, I want my own name and addresses on it, so that questions and traffic reach the right place. [D24]

- Name the operator, legal entity, privacy contact, support contact and independent status address. Use those settings in the app, public pages, privacy text and messages. An agency hosting several ministries is their operator.
- If missing, state that the operator is unset. Block the dependent operation. Never supply another operator's identity, contact, address, account or servers. Test an unset copy for both what it shows and where it calls.
- Independent operators arrange everyday help. Asymmetric.al provides no installation, upgrades or everyday help for their copies. The project security policy remains open to all. The public hosting offer stays unchanged until its owner decides.
- Require the operator's own verified app, sign-in, return, operations and job addresses. Check expired sessions and unknown names. Use only a trusted configured destination or stop.
- Configure release checks, job registration, diagnostics, error reporting, build uploads, sender identities and links for this installation. Bind every secret to the intended service and environment. No live key goes into public code.
- Correct and verify release destinations before inviting others to run a copy. Use made-up names only in public material, tickets, examples and tests. Describe a real ministry's or partner's job without naming it.

**637.** As an operator of a copy, I want to know what I must arrange myself, so that I offer only connections that work here. [D4, D12, D17, D18, D22, D24]

- Supply hosting, payment registrations, a verified mail domain, job service, alarms and company accounts. Get each approval, listing, return address, licence and support agreement separately. Access depends on the implementation, country, plan and current terms. No registration or promise transfers with the code.
- Arrange the manual web setup step and alerts, initial AI setup help, country guidance for mail, the newsletter company's written permission and tests of replacement models. Keep the same gates and shared mail protections.
- Check workspace approval for outside apps. The ministry brings its own eligible AI account. A Claude subscription cannot fund the proposed button. Require separate direct billing and approval for direct customers. No link to the account that owns the app.
- With Constant Contact check approval beyond the creator and arrange support for other users. Technical access is no permission for a mailing. Offering Asymmetric.al's connections to independent copies would need a new service decision.

### Records, privacy and safety

**638.** As an administrator, I want one check of authority everywhere, so that a connection cannot acquire a second set of rights. [Phases 10 and 12, ADR-0240]

- Put safety and rights first, record and financial truth second, clarity for givers third and convenience last. Refuse even useful AI work that weakens these. No token or ministry can remove the safeguards or the audit.
- Phase 12 checks one live role of the required kind, one ministry, its state, one fixed Legal Entity, site, environment and the purpose assigned to the route from a closed list. Refuse missing, stale or unreadable context. No remembered role or union of memberships. Never assume all staff share a right.
- Intersect that right with the current grant and permanent limits. No relationship, participation, assignment, template, outside account, service role, key, AI result or past decision alone grants access or consent. In Phase 34 distinguish publisher, starter, operator, owner, reviewer, participant and executing identity.
- Only a person may change roles, rights, rules for assistants or AI, payment accounts or web names or export personal data in bulk. Asym checks fresh proof for all but ordinary AI settings (story 137). Assistants cannot approve their own suggestions. Check every download by hand before adding a right. Pin forbidden rights in unit tests, including members, erasure, payments, sites, imports, refunds and reopening periods.

**639.** As a builder at Asymmetric.al, I want a second refusal in the database, so that a missing page check cannot open a record. [ADR-0225, ADR-0228, ADR-0238, ADR-0240, Decision 47]

- Close every entry until registered. Check in app and database. Give every ministry table its ministry, same-ministry parent links and row rules using one trusted source. Remove direct public and signed-in grants on internal tables.
- Give each database command a fixed list of places in which it looks for tables (its search path), and remove the general right to run it as it is created. Review every elevated command's narrow contract. Write all rows together or none, only through the owning command, including money, roles, consent, care, help and history.
- Separate human, background and assistant entries. Only Asym's server calls assistant entries. Assistants reach no other kind. Keep cross-ministry commands in the platform's separate space on the operations address. Each checks operator membership and a second factor in the database. No ministry assistant reaches them. Operator tools never run at ministry addresses.
- A service command has its own purpose and owner, including repair and withdrawals. It cannot borrow another area's private code, reveal staff-only facts, widen reads or act as a person. No Asym program gets import authority. No production demo identity. No ministry scripts in served pages, rules turned into code, raw website system API or second publishing route.
- Apply story 177. Register the one server module for review. Its service key can only call a guarded entry. No new direct table access or database role. The module holds no database owner key or key for changing tables. Refuse if the checked client is missing.
- Expose only credential ID, digest and ministry to the private lookup outside the public interface. Resolve the ministry again in the guarded entry and refuse disagreement. Check the credential and exact right before business reads in that transaction.
- Test the whole call. Fail if it asks who signed in or substitutes an administrator check. Never widen access or remove a test to make a call pass.

**640.** As a staff member, I want private work to disappear when I lose access, so that a page cannot outlive my role. [Phase 12, D4]

- End streams, notices, waiting work and private views on withdrawal or ministry change. Clear the open Mission Control view within three seconds of role loss. Discard late private results. Background checks on the role, chat or status never count as activity.
- Never store unfinished input after expiry in browser storage, cookies, addresses or logs. No shared private cache. Provider, identity, permission and assistant changes require a live connection. No offline replay.
- Require security headers and a content security policy on all names. Block embedding approval and stop pages. No sensitive storage there. Program doors neither read nor set session cookies. A ministry's name hosts no sign-in form, session cookie, session callback or renewal.
- A host, link or previous page gives no identity or right. Return from ordinary sign-in only to a public page on an active name of the same ministry. A program returns to its registered address under Part 4.
- Staff sign-in supplies "Sign out other devices" separately. PDF Studio and Email Studio must turn off the bought editor's separate AI setting. Neither is built here.

**641.** As a reviewer, I want each field checked at the last moment, so that even a filter cannot reveal a closed record. [Phases 3, 10 and 12]

- Register every way out, including files, search conditions, streams, live updates and diagnostics. An unlisted way fails the build. Classify every record, column, key and surface first. Include assistants and connections in Phase 3's one table of view, change, export and sensitivity rules. Unknown means closed.
- For reads, changes and exports the server can only narrow Phase 3's permitted view. Database visibility adds no right. Apply ownership, relationship, state, anonymity and consent before joins, sorting, grouping, sums, pages, cursors, caching, suggestions, logs and hints. No search, sort or grouping by hidden fields. Filters can only narrow access. Enforce Phase 10 again as the answer leaves.
- Use the one approved view for people. Asym owns people and relationships. Programs receive permitted views and events only. Apply the same rules to derived conditions, templates, scores, links, downloads, notices and errors. Only the source may approve a less sensitive view. No restricted search index. Recheck between parts of long answers.
- An omitted row leaves no trace in counts, tasks, names or time. Match refusal length too. Expose no raw history, payment, notice or synchronisation tables through live updates. Check each scheduled report recipient at creation and again before delivery.

**642.** As an administrator, I want to know whose old records a new field choice would expose, so that a wider setting is deliberate. [Phase 11, ADR-0211]

- A ministry's own fields start in Mission Control only. Set each way out separately, including API, automation, notices and logs. Phase 11 settles the single source of classification before opening. Phase 31 never reads the table directly.
- Name field, audience and count of affected old records first. For any widening of an own field, including contact data, one person asks and another agrees. Offer no outside choice for money, care or security fields. Closing counts at once.
- For ordinary permitted missionary fields one ministry administrator can switch immediately unless the ministry requires two. No locked field opens. Record rule facts and identifiers only.
- For a wider platform rule keep the old one until a different authorised operator approves. Count doubt or incomparable surfaces as widening. Reject stale or concurrent decisions without publishing.

**643.** As a missionary, I want a change of protection to count at once, so that no further clue gets out. [Phases 3, 10, 12 and 38]

- Phase 10 sets a public name before protected status. Where a public view is allowed use only that name or omit. Keep the real name out of fund names. Exclude legal name, exact location, country and photo from public answers, logs, traces, errors and tests. Never fetch protected names for sums, search or AI.
- Stop new disclosures immediately and clear old views. Send no update about a protected person, even of deletion. Say that copies already sent cannot be recalled. No exception for an AI agreement is open without a new decision.
- Remove protected workers and care on the server before any AI. No assistant sees even a hint of either. Anonymous identities stay hidden from assistants, missionaries and the public. Care notes stay with named case readers. Administration or managing connections adds nothing. Departures and outages leave sealed history intact.
- Keep missionaries and their future assistants out of others' givers, other parts of split gifts, staff notes and church members' contacts when only the church gave. Public, giver and missionary limits survive any staff setting.

**644.** As a giver, I want the path to checkout kept separate, so that a connection cannot give or agree for me. [Phases 13, 20, 21 and 43]

- A public link, preview, keyword by text or program opening a link gives no account access, amount, payment authority, saved method, charge, subscription or consent to further contact. AI cannot infer text consent, decide identity from an email address or bypass a directory.
- A connection grants no power to move money. Only the source accepts gift evidence naming its origin and decides publication and legal class. Correct the books by a new entry. Even the server cannot delete permanent money records. Check money rights live. Never store them in a token or browser.
- Keep payment data, processor IDs and raw bank reasons from assistants and missionaries. No internal fields or tax numbers to assistants. Keep processor IDs out of programs, notices and bulk exports. Receipts stay closed to tools pending classification by Phases 7, 17 and 18. Keep Phase 21's claimant proof and confirmation.
- A finance change and its history commit together. Record the person acting and any preparing assistant and owner. Phase 20 alone releases accounting facts through its own permission and view.

**645.** As a missionary, I want the same privacy on a feed as in Asym, so that another program cannot put hidden facts together. [ADR-0097, Phase 21]

- Apply stories 519 to 522. Recheck Phase 12 rights and the ministry in the database at each read and delivery. On narrowing close old positions, stored views and pending deliveries before cleanup.
- Give each recipient and subscription separate references and positions. Neither grants access. Keep source IDs, accounting data and payment company reasons out. For private or anonymous gifts identify only the entry for corrections and duplicate checks. No lasting giver ID. Keep refusals. No feed, assistant or notice may fetch, calculate, cache or disclose a hidden balance or anything derived from it. Recognition gives no contact or export right.
- Withdraw only by a reference already sent there. Give no identity, reason or claim about deletion. End availability on that subscription only.

**646.** As a reviewer, I want files and links checked at each use, so that forwarding an address cannot transfer a right. [Phases 21, 29 and 34]

- Prove actor, ministry, file, action and classification on intake and release. Protect title, existence and count. Unknown stays closed. A storage sign-in is insufficient. Block harmful files. Never call unchecked files clean or send private files to public scanners.
- Serve private files through Asym after each check. No reusable signed permission. No records package in public storage, guessable or bearer links, attachments or live messages. Export changes no retention or hold and proves or books nothing.
- Bind a limited task link to one ministry, task and person. Never widen a visitor's right instead. Store only a hash of a random secret. Keep the secret out of paths and queries. Require expiry, replacement, withdrawal and a fresh check each time. No care access or approval through possession.

**647.** As a missionary, I want a connected mailbox to stay private, so that setup gives nobody my correspondence. [Phases 6, 17 and 28]

- Make separate connections even for the same account in two ministries. Explain effects only within this ministry. No directory-wide rights for convenience. Staff and administrators get no mailbox access. Leave sent text with the mailbox holder. Promise no deletion there. After the text is gone, a late notice, log, backup or Recent copy never rebuilds it. Apply story 511 before calendar copying.
- Lasting message history excludes text, address and personal subject. Start with staff visibility only. A link adds no rights. No search, export, assistant or AI use of the temporary copy. Reading is no right to send to AI.

**648.** As a builder at Asymmetric.al, I want incoming calls tied to the registered account, so that a message cannot choose a ministry. [Phases 6, 13, 20 and 43]

- Keep company calls, internal events, commands and browser views distinct. Trust each only for its own purpose. Use Decision 39 with the configured public address, never a forwarded header. Check shape, action, receiving route and signed account against registration before scheduling. Reject conflicting scope. Derive background work from stored records.
- Apply this to mail, employer matches and Phase 20's Stripe intake. Never answer a matching company whether a person or gift was found. Any future transfer of employer and email needs Phase 3's export and Phase 6's consent.
- Identity, reading, export and marketing consent are separate. Administration alone cannot export givers. If safe storage fails, tell the company to retry and alert the operator. Keep safe proof of refusals without raw input.

**649.** As an administrator, I want to search the history of people and assistants, so that I can reconstruct who acted. [D3, D21, ADR-0240, Phase 12]

- Append time, source, ministry, Legal Entity, purpose, action, result and request reference. Name the assistant, credential ID, owner and program on each assistant act. Record anyone acting for another person. Never attribute it to a personal click.
- Flag sensitive fields. For restricted reads and exports record who, what, when and from where. Save protected read evidence before release or refuse. An extra recorded attempt is safer than a missing read. Record chat uses separately. Phase 40 links successive AI decision entries by hash to reveal alterations.
- Keep the exact cause in protected history. Ordinary logs say "not permitted" for absent or closed. No credential digest, message body, signed link, prompt or answer in operational records. Keep AI inputs and answers out of public views, general search, live updates, statistics and support tools. Evidence uses digests only where permitted.
- Keep each company secret independently revocable under managed encryption bound to ministry, company and account. No secret in support, exports, previews or prepared items. No sign-in assertions, directory copies, keys or codes in analytics, history or diagnostic links. Never keep identity company messages. No protected identity or secret in AI or job messages. Never expose keys or sign-in data in addresses, apart from the required one-use sign-in return in Part 4. No raw identities, mappings, sign-in statements or credential lists in browsers.
- Through checked commands search API and audit records by time, person, program, assistant, connection, entry, report, month and result. Include approval, scope, use, changes, attempts, stops and causes. Distinguish permission from use.
- Owners see their own lines. Administrators can search across the ministry under current record rights. Apply story 55 on the giver's page and story 310 to AI use. Show no hint of inaccessible work. Separate no matches from history unavailable.
- No switch turns off attribution. Apply Annex B K7 and K8 before opening.

**650.** As an administrator, I want a deletion date for each record, so that private history does not accumulate for good. [Decision 48, #2310]

- Apply the schedule below, including stories 84, 132 and 152. End access first. Remove content and dependent links, then expired evidence of reads and tries, keys and requests, then connections, assistants and approvals when their dependants are gone. Detach still-required evidence to a minimal reference so it cannot extend a shorter period.
- Schedule deletion and alarm on a missed run. Erase indexes, caches and copies too. Keep a specific legal hold sealed until release, then delete overdue material. No general extension of look-up history to match another record.
- Settle erasure of ended evidence before real connections. Before real look-ups a lawyer reviews the periods and the founder decides. Apply Annex B K16 and K17. The 24-month schedule is a working default.

**651.** As a giver, I want erasure to reach saved references, so that a later import cannot bring me back. [Phase 30, D21]

- Remove my name and identifying links from look-ups, lists and AI uses. Keep that a read happened, by whom and when, until expiry. Block erased external IDs under Phase 30. Respect that block on imports, feeds and newsletter updates.
- Track erasure at the other company separately under story 479. Preserve required evidence of a No. A disconnected account gives its holder the outside step. Never claim that a copy was erased without proof.

**652.** As an administrator, I want access to end before a person or ministry leaves, so that no old key or new invitation restores it. [D3, D4, D7, Phases 44 and 45]

- When a person leaves, in one step end personal approvals, assistants, keys, connections, jobs and dependent waiting work. Invalidate open sessions and views. Preserve who approved earlier work. A role change follows story 91. An approver leaving does not end somebody else's approval.
- Keep source observation, receipt by Asym, local refusal and company cleanup time and result separate. No late event reopens access. For ministry accounts check the underlying authority. A stand-in starts afresh with their own proof.
- Before erasing the person remove live dependencies, detach required history and remove ended assistant links before membership. Reinviting them restores nothing.
- When the ministry leaves, at Phase 45's cutoff end assistant keys and connections first. Block approvals, programs, personal keys, sessions, work and entry through the old name. Fence the web name against reuse. Keep it closed while it points here or removal by the host is unconfirmed.
- End all grants and routes, including Stripe through Phase 20, Resend, MCP and OAuth. Track unresolved cleanup with the account owner. Destroy secrets, including AI keys, and bar recovery from backups. Show local end, company result and proven destruction separately.
- Apply story 650 to history and dependencies. Remove remaining ministry records and files after required periods, including backup copies. Certify permanent deletion only when proved. Phase 45 owns exit and certification.

**653.** As an administrator, I want to see any support access, so that a question gives nobody an unseen way in. [ADR-0174, ADR-0228]

- Start with safe diagnostics. Phase 12's recorded "View as" shows only what both may see. It cannot impersonate, switch ministries silently, write, open outside routes, delete an account, change sign-in or renew keys.
- Operator status alone opens no ministry record. Until a separately governed diagnostic session exists the only way in is an explicit support grant with second factor. Require a grantor authorized under ADR-0228. Record operator, ministry, purpose, grantor, expiry and actual end. Show administrators live grants and history. Refuse access without a current grant, including through "View as".
- Check each time. Never combine with membership. At first open only the dashboard and reports, with what all staff may see there (default). The grant shows no connections. Until ADR-0228 adds them, help works from story 601's facts. Exclude care, protected identities, records of kept files, imports and Data Tools. No stop, change or repair under that grant. The same command can end it early. Otherwise it ends after 15 minutes unless set otherwise, never beyond 60.

**654.** As an administrator, I want a suspected leak handled immediately, so that a reply schedule cannot delay protection. [D24, Phases 10, 12 and 30]

- Reach a person and the security owner directly. Contain the suspected exposure, preserve restricted evidence and check who and what was affected. Tell the ministry without undue delay on learning of a breach. Use its named contact and record delivery.
- One confirmed wrong reader, disclosure or action after refusal closes the affected readers, writers and ways out at once. Cancel what can still be stopped. Reopen only after the source owner and security team verify the repair and repeat the failed test.

**655.** As an operator, I want to pause just the affected connection in an emergency, so that other ministries are protected without stopping gifts. [D24, Annex B W5] (proposal)

- Ask the founder with the first real data agreement. This power could not be switched off by a ministry. Until approved build no such command. Keep Phase 17's separate stops by producer, contract and connection.
- One separate platform command could pause one connection or one kind everywhere, as with import switches. Apply story 639, require a reason, record it and tell each affected ministry immediately. Give no view of data and no power to end permanently.
- Only the ministry's administrator could restart after repair and fresh checks.

**656.** As an operator of a copy, I want a private way to report a security problem, so that the project can fix it for everyone. [D24, Security policy]

- Anyone with the code can use GitHub's private "Report a vulnerability" under Security and Advisories. No public issue. Security fixes cover only the latest stable release.
- The project's aims are acknowledgement within 72 hours, updates at least every seven days while investigating and typically a fix in 30 days. Allow up to 60 days before public disclosure unless risk is urgent. These are separate from help hours and breach notice.

**657.** As an operator, I want the agreements checked before real work, so that we know where data goes and who answers for it. [D24, Phase 30]

- The founder names the country where ministries' data is kept before the production database is made (WP11). Until then it is the United States, as today. Complete the rebuild before real data. Before accepting a real export require a lawyer's review and named signatures covering deletion and breach notice.
- Check AI terms and written answers, privacy, retention and each country before use. Review the public code, installed command line and any phone app with a lawyer under the EU Cyber Resilience Act before anybody is offered `asym` to install. Take duties and costs to the founder before release. Make no claim of certification.

### Support

**658.** As an administrator, I want to know who talks to the company, so that the person with the right account can act. [D24]

- Asymmetric.al answers for all five under story 599 and contacts companies about its registrations and shared services. Account holders handle bills and account changes. Keep one person updating the ministry.
- The ministry holds staff's outside AI accounts unless it allows personal ones. The ministry pays for AI inside Asym. Asymmetric.al handles the proposed Claude button agreement.
- The ministry handles its newsletter account. Asymmetric.al handles the maker's agreement. Asymmetric.al handles shared mail and the automation runner, Inngest. A ministry handles its own mail account if chosen.
- Publish this division before each further connection opens. Part 10 lists connections. Ministry programs wait for D7.

### Fixed words on screens

"Get help" (story 599), "Connect again" and "The connection to your newsletter program stopped. Your email is still here. Nobody has got it yet." (story 600), "No reply time is promised yet." (story 603) and "Other uses remain" (story 609).

### States and what changes them

| Fact              | Proof                                                                           |
| ----------------- | ------------------------------------------------------------------------------- |
| Connected         | Checked link                                                                    |
| Accepted          | Receiver took responsibility                                                    |
| Delivered         | Receipt at destination                                                          |
| Synchronized      | Complete comparison through a stated time                                       |
| Completed         | Source confirms the intended result                                             |
| Unknown           | Evidence missing or contradictory                                               |
| Off after restore | Only a confirmation under story 633 can reopen an eligible connection (default) |

A person's reading and acceptance as evidence each need separate proof.

### Limits and starting values

| Value                                                   | What it limits                                                                                                 | Status      | Story |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------- | ----- |
| Hourly, three misses or three hours                     | Ordinary connection check and alarm                                                                            | default     | 608   |
| Every minute, five minutes                              | Outside check and alarm                                                                                        | default     | 610   |
| 90 days after closure                                   | Internal notices                                                                                               | accepted    | 612   |
| Ten tries                                               | Automatic attempts including the first                                                                         | accepted    | 615   |
| Three checks                                            | Unknown effect before human review                                                                             | default     | 616   |
| Once per eligible connection at every restored ministry | Owner confirmation with fresh credentials after a restore                                                      | default     | 633   |
| Twice a year                                            | Restore rehearsal after opening                                                                                | default     | 635   |
| Three seconds                                           | Clearing a view after role loss                                                                                | accepted    | 640   |
| One day after expiry                                    | Unconnected requests                                                                                           | merged code | 650   |
| 90 days after planned end                               | Connected requests and key digests even after early Stop                                                       | merged code | 650   |
| 24 months from end                                      | Approvals, assistants, connections, programs, grants and their history                                         | default     | 650   |
| 24 months from each use                                 | Reads, lists, look-ups, AI uses and other action history                                                       | default     | 650   |
| 90 days from end                                        | Prepared requests. Story 123 governs a refusal. Story 124 keeps its short line until closed, at most 24 months | default     | 650   |
| Life of the draft plus 90 days                          | Receipt of a saved draft                                                                                       | default     | 650   |
| 90 days from each creation                              | Events, notices and tries                                                                                      | default     | 650   |
| 90 days from closure                                    | Help requests, faults, repairs and other saved results                                                         | default     | 650   |
| 90 days from check                                      | Check history                                                                                                  | default     | 650   |
| Within 24 hours after need ends                         | Encrypted personal mail text and sending keys in primary storage                                               | accepted    | 650   |
| At most 24 hours                                        | Encrypted Phase 22 writing suggestion until used, discarded, stale or withdrawn                                | accepted    | 650   |
| 15 minutes, maximum 60                                  | Support grant                                                                                                  | accepted    | 653   |

Delete secrets at end of need. Clear unfinished sign-ins on expiry. Expire counters at reset. Remove inactive destinations and positions. Preserve source bindings and erasure blocks under story 499. Feed cursors expire under Part 10. Keep settings, published board labels and job versions through ministry exit (default). Apply the source schedule to completed changes, finance evidence including temporary copies, and required blocks. A saved result expiring never allows a second effect. Keep unresolved work separately until settled. Record backup expiry separately for each kind before activation. Keep recovery decisions until the last affected backup expires (default).

### What this part does not do

No second inbox for staff, second job runner, independent billing system or guarantee of a human reply at all hours.
