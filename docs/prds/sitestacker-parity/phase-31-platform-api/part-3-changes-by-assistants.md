# Part 3: Changes by assistants: the yes in Asym, and one draft page

A person's yes to an assistant's change counts only in Asym (D5). The first change is one new draft of a web page (D6).

**Today** no assistant can connect or write. Staff can move a posted gift by hand. **Needs attention** has no owners for its lines. There is no store for prepared changes. Web Studio can save a page once for staff. That save is merged. Publishing is built. Public pages are switched off.

**The first change comes at step 4 of Annex A.** Saving a draft needs no yes. The ordinary **Publish** button is the yes to publishing. The first release has no prepared change. The first saved request and page for a yes would come with moving one gift to another fund (story 164), after the founder's yes (proposal).

Part 2 must work first. Web Studio (Phase 23) must have released saving with a saved result for a repeated request.

A _waiting change_ still needs a person's yes. A _draft page_ is a new, unpublished page saved by an assistant. Ruth is an administrator and Naomi a web editor.

## Stories

### A yes counts only in Asym

**112.** As an owner of an assistant, I want my assistant to prepare a change and leave the yes to me in Asym, so that nothing changes because an app said that I agreed. [D5]

- For a change that needs a yes, the assistant has one action that prepares it and no action that makes it.
- Preparing leaves the record alone. Asym saves a reference to it, its version, the proposed change, the reason, the assistant, the owner and the time.
- A yes counts only when the person gives it on Asym's own page, signed in. A reply in the chat, a button or question inside the AI app (elicitation), an email and a text message never count as a yes, for any change.
- The place is the same for every ministry. No setting moves it.
- Staff decide in Mission Control. Asym knows whose sign-in was used. It cannot tell who answered in an app. This works with every assistant.
- The record's area owns the change and its checks. Phase 31 owns the saved request and decision page. Phase 40 owns further limits, the stop switch and history across areas.
- A yes in the chat is not opened yet. It would need a new decision of the founder, after tests on phones and after easier sign-in has not been enough, and then only for changes that can be put back (story 138) and apps tested individually.

**113.** As an owner of an assistant, I want Asym to tell my assistant plainly that nothing has changed yet, so that neither of us believes that the change is done. [D5; ADR-0240 §6]

- Asym's answer begins with "NOT DONE. Nothing has changed yet." After it come the exact permitted values before and after, the day and time at which the request ends, and a link with the words "Review it in Asym".
- Programs read the same as the state `approval_required`. `asym` ends with code 15.
- The text of the action asks the assistant to say in the chat what it prepared, and "Nothing has changed yet."
- Only the preparing assistant with current access can ask how its request stands. It gets one of the states in the table "States and what changes them" and no record details. It learns neither the person's alternative nor who changed the record. A decline includes the reminder in story 123 (default).

**114.** As an owner of an assistant, I want a link from the chat to be harmless, so that staff never get used to typing a password after a link in a chat. [D5]

- Every link to a waiting change uses one fixed address of Asym, the same for all ministries. It holds a random number of at least 128 bits (default) and nothing about the change.
- The link never leads to a password box, even for a change needing fresh proof. If proof is due, direct the owner to open Asym as usual. Somebody who is signed out reads "Open Asym the way you always do. This change is waiting under Needs attention." The page has no password field and no button that leads to one.
- Connecting an assistant (Part 2) is the one case in which a link may lead to a password, because the person started it in Asym.
- Opening a link, even by a mail scanner, uses nothing up and never submits, signs or approves. Only the owner can open the request from that link. Everybody else gets the same answer as for a number that does not exist.
- Only Asym's own code makes such links, in the chat's answer and in emails. Staff, a template and AI cannot make or change them.
- The link is tried from Claude's phone app before the page opens to a ministry.

**115.** As an owner of an assistant, I want a waiting change to stand in the list that I already use, so that I do not need to look in a new place. [D5; Platform boundaries]

- Each waiting change is one line in **Needs attention**. No new inbox is built.
- The line belongs to the person whose assistant prepared the change, stands above lines without an owner, and opens the page on which that person decides. It reads "Claude prepared a change for you. It ends on 12 January 2027 at 10:20." (default)
- A notice points to the request. Reading it, opening the line or ticking it gives no yes. The line cannot be closed while the change waits.
- Colleagues see "A change waits for Ruth." They do not see the kind of change, the record or a link.
- While loading, show that the list is being checked. If the check fails, offer **Try again**. Show the ordinary empty state only when no lines remain.
- Widen the accepted rule for this list beyond contributions before its first other use (Annex B). Lists and chat refresh through Asym, never straight from the database.
- A list above the daily number also waits here (story 52). It is a read. It ends after 24 hours (default) and takes none of the five places for changes.

**116.** As an owner of an assistant, I want the page to show Asym's own facts about the change, so that I decide on the record and not on the assistant's words. [D5]

- The heading names the change as a question, for example "Move this gift to Kenya Water?" (default). Under it show "Prepared by Claude. These details are Asym's own."
- For a gift the page shows the amount, the giver and the date, "Fund now" and "Fund after" (default words). Asym reads each of them from the record when the page opens.
- Show details only to those who may see them. The only words from the assistant are the reason (story 118). Show the source, what is proposed, what is saved and what is unknown.
- The assistant's name comes from Asym's checked list of programs (Part 4), never from what a program calls itself.
- If the facts cannot be loaded, the page says so, offers **Try again**, and shows no button for a yes (default).

**117.** As an owner of an assistant, I want to read what else the change sets off before I press the button, so that no giver gets an email that surprises me. [D5; Contribution detail, story 47]

- Above the button Asym names everybody who gets an email because of this change. If nobody does, it says "Nobody gets an email." (default)
- Above the button Asym names the month and the funds whose totals change, for example "In December 2026 General Fund goes down by $50.00, Kenya Water goes up by $50.00." (default)
- Asym shows the actual effect on the receipt, including whether a new one will be made and sent under current settings. Holding a corrected receipt back needs a separate right and a reason. "The receipt may need an update." is not enough.
- If Asym cannot work out one of these effects, it says which one, and the change cannot be made on this page (default).
- Staff who make the same correction by hand see the same effects. Today's **Change fund** form says nothing about receipts. _Built by:_ the area that owns corrections of gifts and their receipts.

**118.** As an owner of an assistant, I want the reason filled in and mine to change, so that I type less and the history still shows whose words they are. [D5]

- The reason stands under the label "Reason, suggested by Claude" and can be edited.
- Both the suggestion and any edit must be plain text of 3 to 500 characters, the limit of today's form. Neither may hold links or formatting. Asym refuses to prepare a change whose reason breaks this rule, and says why.
- When the person leaves it as it is, the history keeps "Reason from Claude, kept by Ruth" for the life of that history. When the person changes it, the history keeps both texts and "Reason from Claude, changed by Ruth" (default).
- The same mark stands on the page of a second person.

**119.** As an owner of an assistant, I want my yes to be my own ordinary command from a page that is filled in, so that the same rules hold as when I do it by hand. [D5; ADR-0224]

- The buttons name the choice, **Don't change** and **Change fund** (default words).
- The yes needs the same rights, passes the same checks and follows the same password rule as the change by hand. Moving a gift by hand needs no new proof. A refund always does (story 136).
- The person must tick the empty box "Confirm this correction". The button cannot be pressed during the first second after the page appears.
- One press after the tick confirms. Two presses make the change once. If saving fails, say nothing changed and offer **Try again**. If the outcome is unknown, check the saved result first (CS8).
- If the session ends while the page is open, nothing is sent by itself after the person has signed in again. Check the person again. Offline, nobody can approve, grant access, publish or change money, even on a phone.
- The page says that the change is made only when Asym has saved it. The history then names Ruth as the person who made it, with "Prepared by Claude".

**120.** As an owner of an assistant, I want an old yes to be refused when the record has changed, so that I never approve something that is no longer true. [D5]

- Asym compares the version of the record that the assistant saw with today's. If the version or the effects shown have changed, refuse the yes wherever it came from. Show current facts before a new decision.
- If the gift changed, show "This gift changed. Nothing was moved." Say who changed it, to what and when, within the viewer's rights. If only the effects changed, show which ones (default words).
- It offers **Leave it there** and **Review again** (default words). **Leave it there** closes the request. **Review again** shows today's facts, and the person decides anew. The request keeps its end and its marks (default).
- If the gift is already in the suggested fund, the page says "Already done", offers no button for the change, and the request closes.

**121.** As an owner of an assistant, I want to correct the suggestion on the page, so that I do not have to go back to the chat for a better one. [D5]

- The person can choose another fund on the page. The effects above the button are worked out again before the button can be pressed.
- Choosing another fund makes this the person's own change. Record both the suggestion and the choice.
- When two requests wait for one gift, each page names the other. A colleague's request is named only as another waiting change, without its owner, details or link (default).
- Once one is made, story 120 applies to the other.

**122.** As a finance lead, I want one yes to cover one gift, so that many small gifts cannot slip under the amount that calls for a second person. [D5]

- One request holds one gift. An assistant that sends several gets a refusal that says so.
- One authorized approver is the usual rule. A ministry can require two people, always or from a chosen amount. Check each gift separately. When the ministry sets a dollar threshold, other currencies always need two.
- Several gifts under one yes are not opened yet. They first need a rule that compares the total and counts what the same assistant prepared on that day (default for the daily count).

**123.** As an owner of an assistant, I want Asym to remember my no, so that a new chat cannot wear me down with the same question. [D5]

- **Don't change** needs no reason and no password (default). The record stays as it is.
- Asym itself keeps the no and refuses the same change to the same record, from every assistant of this person. Asym tells the assistant "Ruth said no to this. Don't ask again unless Ruth asks you to." (default)
- The no counts for 90 days, or until the record has changed (default). On the closed request the person can press **Let my assistant prepare this again** (default).

**124.** As an owner of an assistant, I want a waiting change to end by itself with a word to me, so that nothing old is made by mistake and nothing is forgotten in silence. [D5]

- A waiting change ends 14 days after it was prepared, to the minute. Nothing has changed.
- Three days before the end, remind the person whose yes is due. Move the line to the top and send one email (default). The email says that a change waits and until when. It names no person, amount or record, and has no button for a yes.
- After the end "Ended, nothing was changed" stays until the person closes it, even after the details are deleted. If nobody closes it, it goes 24 months after the end, or when the person leaves (default).
- The end cannot be moved. The person can ask the assistant to prepare the change again (default).

**125.** As an owner of an assistant, I want no more than a handful of waiting changes, so that I look at each one instead of clicking through a pile. [D5]

- At most five changes wait for one person, over all their assistants together (default for the counting).
- A sixth is refused, and nothing is saved. The assistant reads "Five changes already wait for Ruth in Asym. Decide on one of them first." (default)
- One button, **End all waiting changes** (default), ends every change that waits for the person. It asks once, and then says how many ended with nothing changed.
- After **End all waiting changes** the assistant may prepare them again when the person asks (default).

**126.** As an owner of an assistant, I want a request that arrives twice to be one request, so that a lost answer does not fill my list or change something twice. [D5; ADR-0240 §4]

- Every action that changes or prepares something needs a key against double work. Without one it is refused.
- The key stays tied to the ministry, assistant, owner, action and occasion. A repeat gets the saved result. Another person or other content with that key is refused.
- For the same assistant and change to the same record, return the waiting request even under a new key. Check for repeats before counting places, in one step. A new key alone never counts as a new wish of the person.

**127.** As an administrator, I want waiting changes to end with the assistant that prepared them, so that a stopped assistant leaves nothing behind that still takes effect. [D5, D3]

- When an assistant is stopped, every change that it left waiting ends at once with nothing changed. The same happens when its approval or its connection ends for good (default). The line says "Ended, nothing was changed" and names the reason.
- Connecting again does not bring an ended request back.
- While a ministry's web address does not answer, waiting changes stay, because the yes is given in Asym. The 14 days go on (default). During an address pause (proposal), hold the change without extending its end.

**128.** As a staff member with the right, I want to make a needed change while Ruth is ill, so that the work does not hang on one person. [D5]

- Only the person whose assistant prepared a change can give the owner's yes. Nobody can say yes in Ruth's place.
- A colleague who holds the right makes the change by hand, from the gift's own page. It is that colleague's own change, and the history says so.
- When a colleague has made the same change, Ruth's request closes with "Already done". Say a colleague did it (default). When the colleague made another change to that gift, story 120 holds.
- Asym does not tell the colleague which gift it is, because the line shows only that something waits for Ruth. The colleague learns it from Ruth or from the gift itself.

**129.** As a second person, I want an assistant's change to come to me with its history, so that my yes is a real second look. [D5; ADR-0224]

- Where the ministry's rule asks for two people, the owner says yes first. Use the ordinary second review. Keep the original deadline and place among the owner's five until both decide (default). Stop and loss of rights still end it.
- Only another person with the right to see and approve it sees the same facts and effects, "Prepared by Claude" and the mark of story 118. If nobody qualifies, tell the owner to contact an administrator. Nothing changes.
- An assistant and its owner count as one person. The owner cannot be the second person for what their own assistant prepared.
- An assistant never gives the second person's decision, for its owner or for anybody else.
- A no leaves the gift alone and tells the owner. Keep it under story 123. Only the person who declined can lift it. Tell the assistant only that the answer was no and to wait for a new request (default).
- A yes covers only the same version and effects. If either changed, invalidate both decisions and keep their history. Return it to the owner under story 120 if time remains. Otherwise end it (default).

**130.** As an administrator, I want to see which changes ended when somebody left, so that needed work is not lost with them. [D5]

- When a person leaves, all their waiting changes end at once with nothing changed. An administrator sees their kind, record and date on the person's page, within the administrator's rights.
- When a person loses the right to make a change, their waiting changes of that kind end in the same way (default).
- The list only informs. A change that is still needed is made by hand.

**131.** As a builder at Asymmetric.al, I want the app and the database to refuse separately when a yes is missing, so that one mistake in the code cannot move money. [D5; ADR-0224; Identity and access]

- The app refuses without every required yes for the exact change. The database independently checks those decisions and refuses without them. The database's own entries for assistants prepare such a change and do not run it.
- Tables for money, memberships, consent, care, audit and support audit are written only through commands. Each command checks again in the database that the person belongs to the ministry and has the right, asks for a reason where one is needed, and applies the ministry's rule for approvals.
- The proof of who is asking and the work are one transaction, and the locks of the proof hold until it is saved. What one command changes is saved together or not at all.
- An assistant's request never counts as a person's recent password and never as a second person.
- Waiting work carries only references to the connection, assistant, its generation (which changes when keys end) and the owner's membership. It carries no key. Check both identities, purpose, rights, limits, risk group, data, version and repeat key again at every write. Refuse old drafts and keys after access ends.
- Neither a suggestion nor the AI's confidence or past results give anyone rights. Correct booked gifts by adding a correction. Never overwrite them.

**132.** As a reviewer, I want to read later who prepared, who said yes and what came of it, so that I can answer for a change to the books. [D5; ADR-0240 §5]

- For each change the history names the assistant, its owner, the person who said yes, the second person if there was one, the reason with its mark, the value before and after, and the times.
- A change that was refused, ended or declined keeps its state, times and assistant. It never looks like a change that was made.
- Delete prepared requests 90 days after they end (default). Keep only the short line of story 124, for as long as it says there. The record's own history keeps the actual change for its usual term.
- Record the assistant and owner before acting. History requires its own right and respects access to the record. Use the connection reference, never its key.

### Which change needs what

**133.** As an administrator, I want to know which changes an assistant can make alone, which ones wait for a yes and which ones only people make, so that I can allow one without fear of the others. [ADR-0240 §6; D6, D21]

| Group                             | What belongs to it                                                                                                                                                                                      | Rule when open to outside assistants                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Reads and drafts                  | Reading, searching, reports, reconciliation checks, trial runs, new drafts                                                                                                                              | Run at once inside the granted rights. The only draft at first is one new web page. Reading follows Part 1 |
| Everyday changes with little risk | Creating and updating tasks, logging contacts, sorting, tagging, permitted contact details of direct supporters, edits to unrestricted drafts                                                           | Later. Run directly within the granted rights unless a yes is required. D6 excludes edits to pages         |
| Serious or final changes          | Money movements, refunds, voids, financial corrections, posting offline gift batches, expense payments, final payroll and ledger steps, payroll exports, emails to givers, mass mailings and publishing | Not opened yet. When a kind opens, each change waits for a person's yes                                    |
| People only                       | Payment accounts, web addresses, roles and rights, the rules for assistants or AI, exports of many people's data                                                                                        | Closed for good to assistants, automations and AI                                                          |

- Every entry in the list of actions names its group. An entry without one does not build.
- Every change offers the assistant a trial run showing the exact difference and effects within its rights. It changes nothing. Everyday changes require this preview, a key against repeats and a record naming assistant and owner.
- A ministry can narrow the first group to reading only, or to some areas, for all assistants or for one assistant or connection.
- Bulk deletions and merges are serious (default). A person always decides whether to merge possible duplicates. Protected workers' data stays closed.

**134.** As an administrator, I want to set each kind of change for outside apps on one page, so that the ministry decides how far they go. [D21; ADR-0240 §6] (default)

- On the AI settings page each available kind starts **Off**. Show only choices that are allowed. Kinds still closed have no line.
- **Ask first** waits for the owner's yes in Asym. Until that page exists, keep the kind off if a yes is required. **Alone** runs within the granted rights. Which kinds get these two choices waits for the founder's yes (story 164) (proposal).
- The setting is the most that anybody can have. An administrator's approval lets one person in, for each person and each kind (Part 2). The stricter of the two counts. An administrator can tighten any everyday change for everyone, one assistant or one connection.
- For new draft pages use **Off** or **Allowed**. Saving needs no further yes.
- When enabled, moving a gift or changing a giver's email or postal address starts with **Ask first**. ADR-0240 allows direct address changes. Start more strictly because receipts depend on them. A ministry may loosen either only once that choice opens (story 139 for serious changes).
- Every change of a rule needs a recent password, even setting a line to **Off**. Apply it at the next request and before any waiting work runs. A changed rule never carries out a change that waits for a yes. A person still decides it.

**135.** As an administrator, I want serious changes to wait for a yes from the start, so that nothing costly happens before a person has looked. [ADR-0240 §6; D5, D14]

- All serious changes in story 133 need a yes by default. This includes one email to one giver and any change to restricted pages.
- The administrator can add other kinds to this list, for the whole ministry or for one assistant.
- The administrator can ask for a second person on a kind, or keep assistants off a kind altogether.
- In the first version no serious change runs without a yes at any door (default). A later exception needs a new decision by the founder.
- Stricter rules of other areas stay. AI cannot approve an expense (ADR-0102). A person makes the last check of a newsletter and presses Send.

**136.** As an administrator, I want some acts to belong to people for good, so that nobody can talk an app into opening the ministry to a stranger. [ADR-0240 §6; Tenant-owned domains]

- Only a person can change a payment account, a web address, a role or right, or the rules for assistants or AI, or export many people's data. No setting of a ministry opens these to an assistant, an automation or AI, in any area.
- Refunds, exports (including a newsletter download) and all acts above except ordinary AI settings need fresh proof from that person, by password or second factor. Story 137 names the AI choices that need it too. "Recent" means within 10 minutes. Asym checks this itself.
- An assistant can never change the settings of the monthly giving page.
- For people-only acts tell the assistant a person does it in Asym. Prepare nothing.

**137.** As an administrator, I want to know when Asym checks my sign-in again, so that I can tell what a recent password covers. [ADR-0240 §6; Tenant-owned domains; D3, D21]

- The 10-minute check in story 136 covers **Approve** for myself or a colleague, **Allow**, **Turn on again**, switching off "Ask Ruth before a new app connects", and every change to a web address: add, check, cancel, activate, end a pause, report as lost, remove (Part 2).
- It covers every change of assistant rules, opening givers to apps and allowing a list above the daily number (Part 1). Use it also for allowing automatic group mail (story 438). As a default use it for opening all staff notes, or all records of another kind, to AI (story 297), and for connecting the ministry to a company or changing that account (story 490).
- The assistant's door and API answer only at the ministry's own active web address, never under Asym's name (Decision 9). This does not move the person's decision page.
- Giving, widening or manually renewing the right to make serious changes alone would need fresh proof too (story 139).
- Declining, closing something to Asym's own AI and the immediate stops in Part 2 need no password. Ending access this way does not edit the team rules.
- What an assistant shows or says never counts as this proof.

**138.** As an administrator, I want to know which changes can be put back, so that I choose **Alone** only where a mistake is cheap. [D5; ADR-0240 §4] (default)

- Every kind of change says on its line whether it can be put back, how, and by whom.
- A sent email or a change at another company cannot be put back. It is excluded even from the possible future chat decision in story 112.
- Putting back is a new change by a person. Both stay in the history. Moving a gift back takes a second correction.
- A deleted draft page can be brought back from Trash by the rules of Web Studio.

**139.** As an administrator, I want hard limits around any serious change that may one day run alone, so that opening it does not mean losing control. [ADR-0240 §6]

- No switch is built until the founder approves the kind (proposal). Phase 40 sets its starting limits for money and speed. Phase 31 enforces them.
- An administrator must allow it for the ministry and one connection. Only explicitly named actions run. Giving, widening or manually replacing the right or key takes fresh proof (story 136). This proof covers later acts. Automatic key renewal within a live grant needs no new proof and cannot extend the grant.
- Require a trial run, a repeat key, amount limits per act and day, a request rate limit and an end date. Stop at once for one connection, one app or everyone.
- Keep the ministry's own financial approval rules, including separate people and amount thresholds (story 122).
- No grant lifts story 136, field and privacy limits, the owner's current rights, the wall between Legal Entities or the rules for expenses and the books. Widening a platform rule still takes a different person's approval.
- Keep the grant, trial run, repeat reference, assistant and owner in the history. Show the change on the page of loosened rules (Part 9).

**140.** As a staff member, I want to know what the AI inside Asym does by itself, so that I know what is left for me to decide. [D11, D14]

| Area                     | AI may do by itself                                                                        | A person decides          |
| ------------------------ | ------------------------------------------------------------------------------------------ | ------------------------- |
| Givers and churches      | Sort, tag, log a call                                                                      | Merging two records       |
| Gifts                    | Nothing                                                                                    | Refunds, corrections      |
| Email                    | Save a draft, record that somebody asked for no more email, from what a staff member wrote | Sending to givers         |
| Website                  | Save a suggestion for a person to check                                                    | Using it, publishing      |
| The ministry's own books | Match a bank line when a confirmed rule decides it                                         | Posting, closing a period |
| Member care              | Nothing                                                                                    | Nothing is prepared by AI |

- The table is the rule for Asym's own AI (default). The first release of the chat changes nothing (Part 5), and each row opens only when its area has been tested.
- Before AI inside Asym changes anything, the history names both the person and the AI. This includes the chat.
- AI never moves money, sends to givers or publishes by itself. Each of these takes a person's yes. Fixed automations without AI, such as receipts, follow their own rules (Parts 8 and 9).

**141.** As a builder at Asymmetric.al, I want one foundation for every AI that acts in Asym, so that more can be opened later without a second system. [D11; ADR-0240]

- Through the shared list, an AI does the work that it is allowed to do, asks for a yes where one is needed, and looks up afterwards what came of it.
- Asym sets no lasting ceiling of "drafts only" and no rule that everything AI does needs a yes. How much runs alone depends on the risk of the action and on the ministry's setting.
- An assistant can get wider rights over time, within the ministry's limits, budgets and stop switches. Sending and repairing a connection follow the same risk rules.
- Phase 40 chooses the first everyday and serious actions for its own AI. Test against fixed examples and count mistakes. Show the sources, preview, reason and unknowns. Keep suggested and confirmed facts distinct. Correcting or dismissing a draft leaves its source alone.
- Phase 40 keeps each proposed action, references to permitted inputs and sources, model and instruction versions where used, evidence, confidence and the person's decision or grant. Keep this separate from logs. Never save chat text.
- Pages, assistants and the API use the same commands and checks. Refuse a value outside a field's list and explain why. No direct table writes.

**142.** As a finance lead, I want the ministry's own books to stay under people, so that nothing is posted, closed or approved because a program found it likely. [ADR-0246; Phase 49]

- Open only what Phase 49 allows. Keep acts reserved for people closed. People and assistants use the same commands in the books. Everything works with AI off. For books kept at QuickBooks or Xero, the accepted rules for assistants still hold.
- In the first release no assistant posts without a person, and the page for permissions offers no right to do so. Posting by Asym itself under accounting rules that people confirmed, such as a gift, a refund or a payout, is a fixed rule at work and no act of an assistant. A later decision may open one routine kind of posting at a time, for one Legal Entity and one assistant's grant (proposal).
- This will never cover new vendors, payments out, policy, unclear matches, judgments on restrictions, closing or reopening.
- Only a person with finance authority may move an entity to or from the ministry's own books, approve an opening, reopen a closed period or edit a vendor's bank or tax identity. An assistant may prepare them, except the tax identity.
- An assistant never counts as the second person. What it prepared is its owner's work, so the owner cannot approve it as the second person.
- _Built by:_ Phase 49, on the list of actions from this phase.

**143.** As a finance lead, I want to know what an assistant may do in the books and where each value came from, so that I check the judgments and not the copying. [Phase 49]

- An assistant may read working reports and what holds up a close, explain a figure, preview a release, draft entries, bills and matching rules, propose bank matches, and list vendors with no Form W-9 on file.
- It may import a bank statement, attach evidence, send a bill for approval, and match a bank line where the source or a confirmed rule decides.
- Every field that it fills says whether the value came from the source, from a rule or from a judgment. Only a person confirms a judgment.
- It never votes on an approval, confirms a policy, switches on a matching rule, sets an import mapping or adopts a budget.
- It never resolves parked work, decides unclear terms of a giver, posts a release that needs judgment, adjusts an earlier period or attests to foreign items.
- _Built by:_ Phase 49. Its decision record (ADR-0246) is accepted and its first parts are merged. No right for an assistant exists there yet.

**144.** As a staff member with an expense claim, I want people to decide about claims, approvals and payments, so that nobody is paid or refused because of an AI's reading. [ADR-0102; Phase 21]

- AI never changes a claim, an approval, a publication, a payment, a support balance or the books. A person with the right confirms each time.
- An expense is never approved by the person who claims it, by AI, by a time limit, by a link in an email or automatically.
- An AI reading of a receipt that arrives after the person has confirmed the claim changes nothing.
- An assistant acts under its own name, for its owner, and never as the other person.
- Asym does not hand in a payroll, moves no money for it, and never concludes that somebody was paid.
- _Built by:_ Phase 21. Its specification is ratified, and its expense claims are not built yet.

**145.** As a missionary or a giver, I want to confirm in my own app what my assistant prepared, so that nobody in the office decides for me. [ADR-0240, amendment of 25 December 2026; D3, D5]

- These assistants are not opened yet. Missionaries follow staff. Givers come last.
- When they come, a missionary's yes counts only in the missionary workspace and a giver's yes only in the donor portal. A yes in the chat does not count there either.
- Staff cannot confirm for them, and Mission Control shows no button for it.
- Before givers' assistants open, the founder decides whether changing one's own monthly gift needs a yes. Start with yes (default).
- Where such an assistant could get a right to make serious changes alone is not decided. None is offered.

**146.** As a missionary who writes a public page, I want AI's suggestions to stay suggestions until I use them, so that my page says what I mean. [Phase 22; ADR-0133]

- This help stays off until the ministry switches it on. It suggests text for one field, block or selection. There is no general chat or whole-page agent in this editor.
- The private, encrypted suggestion expires within 24 hours or sooner on use, dismissal, a change to the source or loss of access. Only a person who sees the exact comparison and applies it creates a new draft version.
- A suggestion cannot send in, approve, release or publish a page, change who sees it, choose a fund, change figures on progress, or create an update.
- Each call to AI and each use of its result can be repeated without a second effect. Old text never overwrites newer text.
- _Built by:_ Phase 22. AI help with ordinary pages inside Asym is in Part 5.

### One new draft page

**147.** As a web editor, I want my assistant to save one new draft of a web page in Asym, so that I check a finished page instead of copying two pages of notes step by step. [D6]

- This first permission lets the assistant save one new draft at a time and write nothing else. It cannot read, change, publish or delete a page, not even its own draft.
- An administrator allows this for each person, apart from reading (Part 2). The person must also hold the right to edit the website.
- It is offered only to a ministry that builds its website in Asym's editor.
- The first version makes ordinary pages only. Articles follow with their own tests once that kind is released (#1353). Pages about a missionary or about a fund are not opened yet, and need a decision of their own.
- Everything else on the website stays closed to assistants. The website editor's own administration is not reachable for them.
- Only a new founder decision can widen this. Phase 23 leaves AI writing to other work. Under D19, AI steps inside Asym may draft text for an existing page. A person checks it (Part 5).
- Before draft pages open, watch three to five web editors make a page both ways, by pasting and with a saved draft.

**148.** As a web editor, I want to be told what to leave out before I paste my notes, so that no child and no worker in danger can be found through me. [D6]

- Before first use, show this warning above the button to allow drafts. "Before you paste notes into an assistant, take out names, schools and places that could show who a child or a worker in danger is. The AI company has your notes before Asym sees anything." (default words)
- Also show "Never type the name of a protected worker into an assistant." (default words)
- Both the page and the reply after saving warn that an assistant can make up facts. A person checks each one.
- The reminder stands beside every draft from an assistant until it is published. Drafting a page needs no giver's details, and the reminder says so.

**149.** As a web editor, I want the draft to hold words and nothing more, so that nothing hidden gets into the page. [D6]

- Require a title, a summary and page text. Allow plain headings and paragraphs only. Asym refuses anything else, such as a button, a picture, a form or code, and says which.
- The assistant sends words. Asym builds the page from them, in the Standard starter without its **Give** buttons and without other ready-made text.
- Photos, **Give** buttons and links are added by hand.
- Allow up to 120 characters for the title, 300 for the summary, 60 headings and paragraphs combined and 20,000 characters in all (default).
- Text that looks like an instruction to Asym is stored as text and has no effect.
- The draft uses only sections that are allowed for an ordinary page.

**150.** As a web editor, I want Asym to refuse a draft with a link or an account number, so that a false account in text that I pasted does not reach our givers. [D6]

- Asym refuses to save a draft that holds a link, a web address, an email address, a phone number or an account number. Check the title, summary, headings and paragraphs.
- The refusal names the kind and the place, for example "This draft holds a phone number in paragraph 4. Take it out and save again. A person adds it in Asym." (default words) Nothing is saved.
- Check for "http", "www.", domain names and an at sign between words. Refuse international account numbers and runs of seven or more digits even with spaces, dots, hyphens or brackets. For a date in digits ask for the month in words (default).
- A person adds links, addresses and numbers by hand afterwards. That person also checks how the page asks for gifts.

**151.** As a web editor, I want to say which website, language and kind of page I mean, so that the draft does not land in the wrong place. [D6; ADR-0150; Phase 23]

- The person chooses the website, language and kind of page. Every request names all three. Asym assumes none of them, also when there is only one.
- When one is missing, nothing is saved. List only sites and languages allowed to both person and assistant. If none qualify, ask the person to check access in Web Studio. Give no page details (default).
- The kind cannot be changed in ordinary editing. That is why it is asked before saving.
- Asym makes an unused, unreserved page address from the title. The person can change it. When the address had to be changed because it was taken, the assistant is not told (default).

**152.** As a web editor, I want a draft to be saved once even when the answer is lost, so that I find one page and not two. [D6]

- The editor pastes notes in the app and finishes the text there. The app sends the finished draft once. Repeating the request returns the same receipt and makes no second page or version.
- "Saved" is said only when the server has confirmed exactly that version. While saving, say it is in progress. If no answer comes, show "unknown". The app repeats the same request with the same key to find the result.
- After five unanswered tries, stop and offer **Try again** with that key. Settle that save before sending newer text. On confirmed failure, show the reason and how to correct it.
- Changed text is a new request and makes a new draft. The first draft stays. Later changes to a draft are made by hand.
- A deleted draft never comes back by itself. The same request then returns the old receipt and makes no page. Keep it for the life of the draft and 90 days more. After that refuse an expired request (default).

**153.** As a web editor, I want at most five drafts from my assistant to wait, so that the website does not fill up with pages that nobody has read. [D6]

- At most five unpublished drafts from assistants wait for one person. The number counts over all their assistants and stays when an assistant is connected again.
- A draft counts until publication or deletion. A shared draft still counts. Check the limit when saving or restoring, even for simultaneous requests (default).
- Refuse a sixth without saving anything. The assistant reads "Five drafts already wait for Naomi. One of them has to be published or deleted first." (default words)
- Drafts do not end by themselves. The owner sees the age of each one (default).

**154.** As a web editor, I want to see the draft before anybody else, so that a private figure from another chat stops with me. [D6]

- Only the owner of the assistant can open the draft until they have checked and shared it. Administrators cannot open it either, except as in story 159. This also holds for its preview, its versions and the search in the editor.
- Colleagues who may edit the website see only "A draft waits for Naomi." They do not see its title or text (default for the title).
- The owner's line in **Needs attention** points to the draft in the website editor's list. It takes no place among waiting changes and closes on sharing, publication or deletion (default).
- The editor shows the title and the mark "Draft". Under the title show "Prepared with Claude for Naomi, 5 January 2027".
- A private preview link opens nothing by itself. It asks for the same right as the draft.

**155.** As a web editor, I want to share the draft with my colleagues when I have checked it, so that somebody with the right can finish and publish it. [D6]

- The owner opens the draft and presses **I've checked it, share it** (default words). The button works only on the version that the owner has open (default).
- After that every colleague who may edit the website sees it as an ordinary draft. The mark "Prepared with Claude for Naomi" stays.
- Sharing cannot be taken back (default). The page says so before the press.
- An owner who may publish does not have to share first.
- A check by AI or by a scanner never counts as this check.

**156.** As a web editor, I want to finish the page with the ordinary tools, so that I learn nothing new. [D6; Phase 23]

- The editor offers **Edit**, preview and **Publish** to people with those rights. AI help inside Asym and outside assistants use the same page format, exact version, preview and release owner.
- Above the buttons a box says "Check before you publish" and "Names, numbers and quotes" (default words). It repeats story 148. Check how the page asks for gifts. Check nicknames, single names, photos and descriptions that could identify a protected worker.
- If the draft cannot be opened, the editor says so and offers to try again. The draft is not lost.
- One person edits at a time. A lock names one person and one session. It gives no right to read, save or publish.

**157.** As a staff member who may publish, I want to confirm the whole page by pressing **Publish**, so that a person stands behind every word that visitors read. [D6; ADR-0143]

- Nobody outside the ministry sees the page before a person presses **Publish**. Only an online, signed-in person can start publication in Web Studio. An assistant's key cannot.
- Everybody who holds today's right to publish may do so, once the draft is shared. Today the roles for fundraising (Development), finance, HR, member care and mobilizing may draft. Only administrators and the fundraising role may publish. Keep the ministry's review rules.
- Beside **Publish** show "By publishing, you confirm you're allowed to share the words and images on this page publicly." On an assistant's draft add "You also confirm that you've checked the whole page." (default words for the second sentence)
- There is no tick box. Pressing **Publish** is the confirmation, and it is the yes of D5. No second page asks again. Asym records the person, the time, the sentences and the exact version. Changed text needs a press of its own. A newer private draft alone neither replaces the confirmed version nor makes it invalid.
- Publishing is refused when the page holds the full name of a protected worker, as for every page. The message goes to the person only. It asks them to check the whole page again.
- Phase 42 uses two steps. Asym records the person's request for that exact version. It then checks the request, rights, site and version again and releases once. A status in the editor cannot publish. On failure keep the draft and show how to retry.
- Phases 22 to 24 and 42 keep their rules for content, drafts, addresses and publishing. Phase 23 adds the first sentence beside **Publish** on ordinary pages, whoever wrote them. It is not the agreement of the people who are shown (#636).

**158.** As a visitor of the website, I want to know that AI helped with a page, so that I can judge what I read. [D6]

- A published page that began as an assistant's draft shows "AI helped draft this page. Our team reviewed it."
- The second sentence is true because the person who publishes confirms that the whole page was checked (story 157).
- The line is there from the start. An administrator can switch it off for the whole website, and the change is recorded. The page of the setting says that it also counts for pages that are already public (default).
- There is no switch for a single page in the first release (default).
- The same line stands on a page whose whole text AI inside Asym wrote anew (Part 5). Help with one field, block or selection brings no line, as ADR-0133 says (default).

**159.** As an administrator, I want a clear answer for drafts whose owner or assistant is gone, so that no page stays locked and no work is lost. [D6]

- When the owner has left with a draft that was not shared, the page about that person lists it for an administrator, who can open or delete it. The same holds when the owner has lost the right to edit the website (default).
- When an assistant stops, refuse new drafts at once. Existing ones remain ordinary drafts under story 154. An old key gives no further access.
- When the ministry switches drafts off, saved drafts stay as ordinary drafts. Unshared ones stay private, including after a return from Trash.
- A deleted draft goes to Trash and follows the rules of Web Studio.

**160.** As an administrator, I want the history to show each draft that an assistant saved, so that I can see where a page came from. [D6]

- Each saved draft leaves one entry with the assistant, its owner, the website and the time. Staff with the history right can read it in Asym.
- The entry holds no text of the draft and no title (default).
- Checking and sharing, publishing, deleting and an administrator's opening of an unshared draft leave entries with their person and time.
- Records of approvals, connections and assistants' requests stay outside the website editor. The editor holds pages, drafts, versions and locks only.

**161.** As a builder at Asymmetric.al, I want assistants to save drafts through one narrow command of Web Studio, so that no second way into the website is opened. [D6; Phase 23; ADR-0224]

- The command is registered in code with its one purpose, its kind of record, how the ministry and the website are found, the largest input, the expected state, and what happens with repeats, new tries and old requests.
- What a person starts in the editor goes through one typed way in, which carries the signed-in request and the exact ministry and website. The assistant's command is a separate, narrower one.
- It checks the right again when it saves, names the version that it expects, and respects a lock on a page. What a client sends, an address, an account at another company or earlier access gives no right. The link between a person and the editor only records who did something.
- No script, import, hook or automatic route of the website system writes pages past these checks. No signed-in or anonymous role of the database has rights on the page tables. An assistant reaches them only through Asym's server.
- The editor uses its ordinary access check to separate ministries. Prove this with two ministries before opening.
- Web Studio can read and write only its own tables. No open data interface reaches them. Prove the assistant's right and save the draft, its version, the receipt and any order to start later work in one database transaction. A separate check before the save is not enough.
- _Built by:_ Phase 23 (the command and its checks), with the entry in the list, the right and the limits from this phase.

### What an assistant is told, and what it cannot learn

**162.** As a web editor, I want my assistant to say truthfully what it saved, so that I know that the page still waits for me. [D6]

- Asym's answer is "Draft saved. Unpublished." It holds the title as it was sent, the time and a link with the words "Open the draft in Asym".
- Ask the assistant to name the saved draft in chat and say "Nothing is public yet." Ask the owner to check names, numbers and facts, then publish in Asym if right or share for a publisher to check (default words).
- The link follows stories 114 and 154. It never leads to a password box. Somebody who is signed out reads "Open Asym the way you always do. Your draft is in the website editor." (default words)
- The assistant cannot ask later whether the draft was shared, changed, published or deleted. The receipt says what was saved and when, and nothing about today.

**163.** As an administrator, I want an assistant to learn nothing about our pages or our protected workers, so that a refusal does not tell an AI company what we keep quiet. [D6; Phase 10]

- Apart from the five-draft limit message, the right gives no list, title, text, address, version or count of existing pages. A trial run shows only what the assistant supplied and what saving would do.
- A protected worker's full name alone does not change the save result or time (default). Only the person sees the refusal in Asym at **Publish**.
- The assistant is never told that a name was refused, or that somebody is a protected worker.
- A refusal for a link, an address or a number is told with its reason (story 150), because it gives nothing away.
- A draft page never becomes the source for a giving figure or for the record of a giver. Pages and records stay two separate truths.

### The next changes, and what stays closed

**164.** As an administrator, I want each new kind of change to be opened alone and after its own tests, so that I can judge one thing at a time. [D5, D6, D21]

- The suggested order after the draft page is a note about a call, then moving one gift to another fund, then a look at gift batches (proposal).
- Before building the second kind, ask the founder which kinds, in what order and which choices each gets. Only the draft page opens until that yes (proposal).
- Each kind has its own entry, its own line on the page of story 134, its own proofs and its own release. Opening one opens no other.
- Other drafts that ADR-0240 names (emails, a ministry's updates, expense claims, offline gift batches, workflows, suggested merges) are not opened yet.
- For emails, updates and gift batches use the ordinary **Send**, **Publish** or **Post** as the yes (default). Keep all required reviews. If an assistant may change such a draft later, the page shows above the button what it changed since the person last opened it (default).
- A missionary's update is separate from a page. Nobody releases their own update, including one their assistant wrote (Phases 22 and 28).

**165.** As a staff member, I want my assistant to save a note after a call, so that what I heard is on record the same day. [D6, D21] (proposal)

- Not opened yet. Staff must first be able to correct and date a saved note (#616, #617), because a wrong note would otherwise stay.
- The assistant can save one new note with a person that the staff member may see. It cannot read, change or delete a note.
- The note carries "made by AI" and names both the assistant and its owner. It is closed to other AI until a person opens it under Part 6.
- Because it changes neither money nor access and sends nothing, it does not belong to the serious changes. A ministry chooses **Off** or **Alone**, and **Ask first** as soon as the page for a yes exists.
- Warn before use that names and private matters typed into the app reach its company first. Test one save, a repeat, refusal after loss of access and correction by hand.

**166.** As a finance lead, I want an assistant to prepare the move of one gift to the right fund, so that a mistake is found and repaired with my yes. [D5, D6] (proposal)

- Not opened yet. It is the first change that uses the page for a yes, and it opens only when stories 112 to 132 have passed their tests, with the effects on receipts and totals shown.
- It starts with **Ask first**. An assistant can prepare it only for a gift that its owner may see and correct.
- A new email or postal address for a giver also starts with **Ask first** when it opens, because receipts depend on it.
- After it comes a look at a batch of checks, once Phase 15 has built batches. Test that the assistant can point out a mismatch but cannot post the batch.

**167.** As a finance lead, I want refunds to stay closed until their own rules are built, so that one mistake does not pay a giver twice. [D5]

- Not opened yet, and not in the order above. An assistant that asks for a refund gets the answer that a person does it in Asym.
- When refunds open, the same request comes back instead of a second one. A yes is refused if another refund of that gift has started since the request was prepared.
- Open the refund from **Needs attention** inside Asym. The chat link only points there. The yes needs fresh proof (story 136).

**168.** As a staff member who builds automations, I want an outside assistant to draft an automation that only a person can start, so that a program never sets another program to work. [D15; ADR-0240 §6]

- An outside assistant may draft an automation when Part 8 opens this. The first release does not.
- Only a person inside Asym switches the automation on, and only a person makes it wider.
- _Built by:_ Phase 34, with the entry in the list from this phase.

**169.** As an administrator, I want to know what a yes in Asym cannot protect against, so that staff do not trust it too far. [D5]

- In one sentence the setup page in Part 2 warns staff that an assistant using their signed-in browser can press any button they can press, whatever the settings.
- The tick and the button carry a hidden mark for assistants that work in a browser (`data-agent-confirm`). It asks them to ask their person first. It is a request and no lock.
- An assistant belongs to one named person's own sign-in, never to a shared one (Part 2).

## Fixed words on screens

"Fixed" means settled with D5 or D6. "Default" means that the words can be changed in a test with people.

| Where                                    | Words                                                                                            | Status           |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------- |
| Answer to the assistant, prepared change | "NOT DONE. Nothing has changed yet."                                                             | Fixed            |
| Link in the chat                         | "Review it in Asym"                                                                              | Default          |
| Link opened while signed out             | "Open Asym the way you always do. This change is waiting under Needs attention."                 | Fixed            |
| Page for a yes                           | "Prepared by Claude. These details are Asym's own."                                              | Fixed            |
| Label of the reason                      | "Reason, suggested by Claude"                                                                    | Default          |
| Record changed first                     | "This gift changed. Nothing was moved."                                                          | Default          |
| Record already right                     | "Already done"                                                                                   | Fixed            |
| After 14 days, or after a stop           | "Ended, nothing was changed"                                                                     | Fixed            |
| History                                  | "Prepared by Claude". "Reason from Claude, kept by Ruth"                                         | Fixed            |
| Answer to the assistant, draft page      | "Draft saved. Unpublished."                                                                      | Fixed            |
| Draft in the editor                      | "Prepared with Claude for Naomi" and the date                                                    | Fixed            |
| Beside **Publish**                       | "By publishing, you confirm you're allowed to share the words and images on this page publicly." | Fixed (ADR-0143) |
| Public page                              | "AI helped draft this page. Our team reviewed it."                                               | Fixed            |

The names in these words are examples. Asym puts in the name of the app and of the person.

## States and what changes them

**A waiting change**

| State                              | Reached when                                                                                                              | What can follow                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Waiting                            | The assistant has prepared it                                                                                             | Every state below                                                                                                          |
| Waiting for a second person        | The owner said yes and two are required                                                                                   | Done, declined, refused, ended or unknown                                                                                  |
| Done                               | The change is saved                                                                                                       | Nothing. A correction is a new change                                                                                      |
| Declined                           | The owner or the second person said no                                                                                    | Nothing. Keep the no under stories 123 and 129                                                                             |
| Ended                              | The 14 days expire, the owner ends all, access ends, a colleague makes the change or the owner chooses **Leave it there** | Nothing                                                                                                                    |
| Refused because the record changed | The record or the effects changed                                                                                         | **Review again** opens a new decision on today's facts, with the same marks and the same end. **Leave it there** closes it |
| Unknown                            | Asym cannot tell whether the change was saved                                                                             | After checking, done or back to the last valid state. End if access or time ran out before any change                      |

**A draft page from an assistant**

| State                 | Who can open it                                                             | What changes it                                                       |
| --------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Waiting for its owner | The owner. An administrator only after the owner has left or lost the right | The owner shares, publishes or deletes it. Story 159 covers departure |
| Shared                | Everybody who may edit the website                                          | A person edits, publishes or deletes it                               |
| Published             | Visitors                                                                    | The ordinary rules of Web Studio                                      |
| Deleted               | As Web Studio says for Trash                                                | A person brings it back as a draft. It never comes back by itself     |

## What the assistant is told when Asym refuses

| Case                                                                         | Answer                                                                                                      | What helps                                                |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| The kind of change is off, not opened, or not allowed for this assistant     | All three say this is unavailable to the assistant. If the owner could hold the right, it names it (Part 4) | The owner asks an administrator                           |
| The act belongs to people only                                               | A person does this in Asym                                                                                  | Nothing the assistant can do                              |
| Five changes or five drafts already wait                                     | The number, and that one has to be decided first                                                            | The owner decides, publishes or deletes                   |
| The person said no before                                                    | The no, and not to ask again unless the person asks                                                         | The person who declined lifts it in Asym                  |
| Several gifts in one request                                                 | One request holds one gift                                                                                  | Send them one by one                                      |
| No key against double work, or the same key with other content               | Which of the two it is. Nothing is saved                                                                    | A key for this occasion                                   |
| The draft holds a link, an address or a number, or something other than text | The kind and the place. Nothing is saved                                                                    | Take it out and save again                                |
| The website, language or kind of page is missing                             | The permitted websites and languages (story 151)                                                            | Ask the person                                            |
| The record does not exist or is closed to the owner                          | One and the same answer                                                                                     | Nothing. It gives nothing away                            |
| Asym cannot tell whether it was saved                                        | "unknown"                                                                                                   | Check the result with the same key (story 152 for drafts) |

## Limits and starting values

"Founder" means settled with D5 or D6. The waiting times and counts are starting judgments.

| Value                                                         | What it limits                                                                                                          | Status      |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------- |
| 24 hours                                                      | A list waits for a yes (story 52)                                                                                       | Default     |
| 24 hours                                                      | Longest life of a Phase 22 suggestion                                                                                   | Accepted    |
| 5 tries                                                       | Unanswered draft save before **Try again**                                                                              | Default     |
| 1 person                                                      | Usual number of finance approvers                                                                                       | Accepted    |
| 3 to 5 people                                                 | Trial before draft pages open                                                                                           | Default     |
| 14 days                                                       | How long a prepared change waits                                                                                        | Founder     |
| 5                                                             | Prepared changes that wait for one person                                                                               | Founder     |
| 5                                                             | Unpublished drafts from assistants that wait for one person                                                             | Founder     |
| 1 gift                                                        | What one yes covers                                                                                                     | Founder     |
| 1 second                                                      | Time before the button for a yes can be pressed                                                                         | Default     |
| 3 days before the end                                         | The reminder                                                                                                            | Default     |
| 90 days                                                       | How long a no counts and how long to keep prepared requests after they end. The short line of story 124 can stay longer | Default     |
| 3 to 500 characters                                           | The reason                                                                                                              | Merged code |
| 10 minutes                                                    | How old a "recent" password may be                                                                                      | Accepted    |
| 128 bits                                                      | The random number in a link                                                                                             | Default     |
| 120, 300 and 20,000 characters and 60 headings and paragraphs | Title, summary and whole text of a draft page                                                                           | Default     |
| 7 digits in a row                                             | What counts as a phone or account number                                                                                | Default     |
| Life of the draft and 90 days                                 | How long the receipt of a saved draft is kept                                                                           | Default     |

## What this part does not do

- It does not approve, connect or stop an assistant (Part 2), and does not say what an assistant may read (Parts 1 and 6).
- It does not describe AI help with an existing web page inside Asym (Part 5), or the steps of an automation (Part 8).
- It builds no approval system of its own, no new inbox, and no page for a yes before the first change needs it.
- It opens no yes by chat, email or text message, no change by a missionary's or a giver's assistant, and no serious change without a yes.
- Assistants cannot publish or send to givers here. A correction can still trigger an ordinary receipt (story 117).
