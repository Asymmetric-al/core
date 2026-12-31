# Part 5: The ministry's own AI, and the chat in Mission Control

A ministry can connect its AI account once and decide which jobs may use it. Office staff can ask about a month of giving without opening an account of their own.
Today Asym has no place for that key, makes no AI call for a ministry and has no staff chat.
Phase 31 brings the chat forward from Phase 40. First come the dated amendment, the monthly giving page, the store for sign-ins, spending limits and a trial against the plain summary.
After the page, the chat and outside AI apps can open independently. Each has its own tests. Neither waits for the newsletter editor.
By the first paid day staff can ask about monthly giving, improve wording and review new text for an existing page. AI reads nobody's record on that day. A ministry can start and carry on with AI off.
Part 6 says which records AI may read.

### Connecting the ministry's own AI

**226.** As an administrator, I want to see what AI would do before I open an account, so that I can decide whether to skip it. [D9, D12, Phase 46]

- Setup offers a recorded example with made-up data. Playing it needs no AI account and starts no AI request.
- Skipping leaves all ordinary work available. With no connection, staff see no AI tools or empty chat button. Only administrators see the recorded example and setup card under "Settings", "AI features".
- Asym provides a guide to opening an account and a list of companies whose agreements fit each use. From the first ministry on, it counts how many connect.
- _Built by:_ Phase 31 supplies the connection and the example. Phase 46 includes the step in setup. Someone from Asym helps the first ministries connect (default).

**227.** As an administrator, I want to know what our subscription covers, so that I can choose how staff use AI. [D8, D9, D12, ADR-0240, Phase 45]

- Staff can use an approved outside AI app on its own plan through Part 2. For daily work inside Asym, including the chat, the ministry connects its own account and pays the company for use, from credit or by invoice.
- Asym pays none of this bill. It adds no charge, supplies no initial or monthly allowance and sells no extra package of daily AI use. Its income comes from subscriptions and extras under Phase 45. It takes nothing from gifts.
- A personal Claude or ChatGPT subscription cannot pay for this connection. Asym never stores, passes on or imitates a personal subscription login on its servers. This applies to every personal plan.
- A company's official business sign-in can take the place of a key only when the company expressly allows services like Asym to use it and the business terms preserve Phase 10's rules and every limit on what may leave Asym.

**228.** As an administrator, I want to make four decisions separately, so that checking a key cannot start paid work. [D11, D12, D22, ADR-0099]

- Under "Settings", "AI features" has separate parts called "Asym's own AI" and "Outside AI apps". The first groups jobs by purpose, the kind of help allowed. Part 10's register links here when it opens.
- On this page I choose whether to connect, which jobs to switch on, how much to spend and which data may leave. Connecting and testing start no job and release no ministry records.
- This phase adds three purposes as they open. The chat comes first, with its jobs grouped under it. "Briefing on one giver" needs its own permission even in the chat. AI steps in automations cover staff's own AI jobs, each with its own switch and permission under Part 8. (default)
- Before I enable any purpose, show what it sends and the choices in story 233. For a starting set, show each purpose and let me leave any out. No later addition inherits that yes.
- A job stays off until its account, sign-in, company, model, region and data rules have passed their checks, its use is allowed and its spending and request limits are set. The chat, with the jobs under it, also needs a daily limit for each person (story 239). Part 8 sets the limits for automatic jobs. A working key alone grants nothing.

**229.** As an administrator, I want to give someone one responsibility, so that replacing a key need not let them read records or accept suggestions. [D8, ADR-0099, Phase 12]

- Phase 12 checks separate rights to manage a connection, replace or end a key, change limits, switch on a purpose, see use and cost, use the AI, accept a suggestion and read the underlying record. There is no single right to manage all AI. The new AI rights have yet to be added.
- Adding a connection needs an administrator with the connection right and the required role at the company. Each ministry setting needs an administrator with the right for that decision. An administrator's title, an account at the company or possession of a key by itself gives none of these rights.
- A person without the connection right can pass a request to an administrator without sending a key. (default)

**230.** As an administrator, I want a short choice of tested connections, so that I can set one up without knowing how to direct requests. [D8, D12, ADR-0099, ADR-0240]

- OpenRouter's button comes first. I sign in at OpenRouter, check the account and approve. Asym receives the ministry's key without my having to paste it. The ministry pays OpenRouter and holds the agreement.
- Beside it I can paste a key for Vercel AI Gateway. The ministry pays Vercel and holds the agreement.
- I choose from Asym's tested companies, models and regions. I cannot enter a service address or type in a model name.
- Direct keys from OpenAI, Anthropic or Google Gemini are outside the plan for this release. Any later offer needs a check of their terms first. Amazon Bedrock, Google Vertex AI and other compatible business services are possible sources under ADR-0240. They need the same checks before being offered.

**231.** As an administrator, I want the terms of Claude's button explained before I agree, because the ministry can pay a bill under somebody else's data agreement. [D12, ADR-0240]

- Claude's button is not opened yet. Anthropic must accept Asym first, including its domain check. The security text must describe both stored keys and links without one. Acceptance and the end of the trial period are both uncertain.
- If Anthropic accepts Asym, tell the founder. Offering the button waits for the founder's yes to the terms and how Asym will use it. (proposal)
- With "Link your Claude organization" I sign in at Anthropic, choose the company's limit or none, and approve. The ministry pays Anthropic directly. Requests run in Asym's organization under Asym's agreement and settings.
- Before approval Asym names Anthropic among its suppliers and explains who handles the content, how it is used and how long it is kept. An ordinary Claude plan does not qualify.
- Both sides need direct billing with Anthropic. Only the operator's direct customers can link. A ministry running its own copy cannot link itself. It can use its own OpenRouter or Vercel key instead.

**232.** As an administrator, I want to know whether the account I chose works, so that I can fix a mistake before it affects staff. [D8, D12, ADR-0099]

- While Asym tests the sign-in it shows the company and the pending check. It saves a key only after a successful test against that account and confirmation of the checked account and rights under Part 10. The test uses no ministry content.
- Cancellation, refusal or no reply leaves no new usable key. I can correct the account or key and test again. A failed replacement leaves the earlier choice unchanged. A late reply cannot finish a cancelled check.
- After saving I see the account and only the last four characters of a key. Even an administrator cannot read it back. For a link without a key the page shows the linked organization.
- Asym warns if the key has no limit at the company. Where Asym cannot see that limit, it says so and tells me where to check.

**233.** As an administrator, I want to see what each job uses, so that I can share one account or make a different choice for a particular job. [D12, ADR-0099, Phase 28]

- Each purpose shows its account, who gets paid, who pays, who holds the agreement, any intermediary, the company that answers, the model and region, what leaves, permitted use and time kept.
- It shows the budget with currency and period, the state of the connection, when it was tested, what passed or failed, and the way to finish by hand.
- I can use one connection for every permitted purpose or choose a different connection, key, model, region and budget per purpose. Each purpose still has its own decision.

**234.** As an administrator, I want to replace a key without changing past work, so that I can explain which account handled an answer. [D8, ADR-0099]

- One continuing connection identifies the ministry's account. Part 10 keeps the encrypted key separately in numbered revisions that can only be written. A replacement makes a new revision.
- Each purpose points to one exact version of the choices in story 233. A change creates a new version for future work. No feature keeps a key of its own.
- Work in progress keeps its original version and key revision. If either is withdrawn, it stops. It cannot move to the replacement or use a key that was ended.
- The history shows which jobs changed, who changed them and when. Replacing a key, changing settings or disabling and enabling a job does not reset use or spending.

**235.** As an administrator, I want to end our AI connection, so that a company we have left receives no more work. [D8, D9, D12, Phase 45]

- The page names the jobs that depend on the connection. Disconnecting ends their access at once, stops waiting requests and discards late answers. Other connections keep their choices.
- If the ministry must also cancel a key or link at the company, the page shows that step and who can finish it. A new connection needs new choices.
- When the ministry leaves, Asym erases its keys. A restored backup cannot revive an erased key. Part 12 covers the order of recovery and deletion.

### Limits and cost

**236.** As an administrator, I want to see the likely cost before I turn anything on, so that I can set a limit we can afford. [D9, D11, D12, D13, D22]

- The page shows the likely number of requests or texts, the rate for the chosen model and the estimated cost for the month. It includes work that runs by itself, even drafts nobody uses.
- I set a monthly amount for the ministry and a limit for each kind of help, including a monthly amount for the chat. Each automatic job has a smaller limit inside its kind. Part 8 covers the suggested amount for each job.
- A missing limit cannot mean unlimited. There is no settled monthly amount for all ministries. Asym measures real use before choosing one.
- For a trial the suggested chat limit is US$10 a month. (default)
- The figures cover only work through Asym. Use of the same key elsewhere can use up credit without appearing here. The company's limit is a second safeguard.

**237.** As a finance lead, I want even two requests made together to fit our budget, so that staff can rely on the amount we set. [D8, D9, D12, D22, ADR-0099, Phase 28]

- Asym sets aside the most a request can cost before it leaves. It checks the money already spent or set aside against all applicable limits in one step. If the maximum is unknown or will not fit, it sends nothing.
- The maximum covers the input, the longest permitted answer and any other billed work. Only costs in the budget's currency or with a known maximum in that currency can be accepted.
- When the company reports actual use, Asym counts that cost once and releases the rest. With proof that nothing was charged it releases the whole amount.
- Lowering a limit below the amount already spent or set aside blocks new requests. It erases no charge. A pending charge stays in its original period even across a reset.
- If no answer arrives, the maximum still counts. This holds after "Stop" too. A later confirmed cost corrects that same entry. An estimate or an amount set aside is never shown as a confirmed bill.

**238.** As an administrator, I want a warning while we still have money left, so that I can decide whether to change the limit. [D11, D12]

- Asym warns administrators when spending and money set aside first reach 80% of the ministry's monthly amount. If one request would cross that point, it gives the warning before sending. (default)
- The page shows use so far, money still set aside, the remaining amount, the limit that stopped work and when it starts again. Seeing the costs requires the right in story 229.
- At a limit, the affected work pauses. At the ministry's limit, all its daily AI work inside Asym pauses. A fresh request can run when there is room again and the other checks still pass. A pause releases no backlog.
- For the new limits in this part, days start at midnight and months on the first day of the calendar month, in the ministry's time zone. (default)

**239.** As a staff member, I want to know how many questions I can ask, so that I can finish on the page when I reach my limit. [D9, D10, Phase 28]

- The chat starts at 30 questions per person per day across all their chats in the ministry. A follow-up counts as a question. (default)
- Count a question once when Asym sends it, even if the reply is lost. A blank question or a refusal before sending uses no allowance. (default)
- At the daily limit the chat gives the next opening time and links to the ordinary page. A new chat or a change of key gives no extra turns.
- The chat has its own limits. Phase 28 keeps its separate daily and monthly limits for missionaries' newsletters. Those periods start at midnight UTC, with the reset shown in local time.

**240.** As a staff member, I want to know why an answer stopped, so that I can carry on while someone repairs it. [D9, D12, ADR-0099]

- If credit runs out, a key is refused, the connection ends or a budget is spent, affected AI work pauses. An open chat says which happened, links to the ordinary page and tells administrators. New visits after disconnection follow story 226.
- Administrators see whether to add credit at the company, check the account, replace a key, reconnect or review a limit. Only the ministry can fix a payment card at its AI company. Asym does not repeat a refused sign-in.
- In all these cases the original stays untouched. The same holds for a missing, expired, unsupported, unsafe, unavailable or limited connection. The person can still complete the entire task by hand, including during a move into Asym.

**241.** As an administrator, I want to know when a model is withdrawn, so that I can check its replacement before staff rely on it. [D9, D15, D22, ADR-0099]

- The affected chat pauses until the replacement passes its tests. Administrators hear why. A model offered under the old name cannot take over without a check.
- Asym runs the chat tests again for the replacement and shows what changed. A different AI company needs a new yes from an administrator.
- For an automation, Part 8 covers rerunning its saved examples, recording the change and telling its owner. No running job silently changes model.

### The first chat, beside the monthly giving page

**242.** As an administrator, I want to open the chat for our office, so that staff can ask about the report without setting up an outside app. [D9, D10, D11, D13, D14, D19]

- By the first paid day staff can use the chat about monthly giving outside the automation builder. Its connection, limit and stop must all work. No personal record is needed. Staff can still do the work with AI off.
- AI starts off. One switch lets an administrator enable the listed starting jobs for all staff, each within their current rights, with the monthly limit in place. I do not pick staff one at a time.
- The first release answers only from the monthly giving page. The switch names that job. I can stop one job or the whole chat with one press. "Close everything to AI" stops all AI inside Asym (story 278). Turning on a different AI job need not open the chat.
- With the chat off there is no button. The report, filters, ordinary actions and plain summary all work. The chat is for staff in Mission Control. Visitors to public pages never get it.
- Staff need no installation, separate AI account, outside sign-in or web address of the ministry's own. The first chat answers questions and changes nothing.

**243.** As a staff member, I want my question beside the figures, so that I can check the answer without losing my place. [D9, D10]

- Opening the chat from the monthly giving page brings up the shared side sheet beside the report. On a phone the chat fills the screen and the box stays above the keyboard.
- The empty chat identifies the selected month and currency and offers the suggested questions listed below. "Copy plain summary" on the page works without an AI request. (default)
- A blank box sends nothing. Short questions allow 500 characters. Above that the box shows how much to remove and keeps the text for editing. (default)
- If the report fails to load, the chat offers to reopen it and gives no figures. Closing returns to the same place on the report. "Stop" stays in reach throughout.

**244.** As a staff member, I want to ask and stop with the keyboard, so that I can use the chat with a screen reader. [D9]

- Every control, choice and result is reachable in reading order. Opening puts focus in the box. Escape closes and returns focus to the opener. (default)
- Enter sends and Shift+Enter starts a line. Neither sends while a character is being composed. (default)
- Waiting is announced once. A screen reader hears each finished answer once, without a stream of unfinished words or a change of focus. Lists have a short spoken result and rows the reader can visit.

**245.** As a staff member, I want to know where my words go, because even a question can identify someone. [D9, D10, D13]

- Before I send, the box names the AI company and warns that it will see what I type. Asym hides names it recognizes. Neither the warning nor the view of what went out may reveal that a name belongs to a hidden record. It stops text copied from a staff note under story 338. The reminder asks me to leave out names, notes and identifying stories. It also warns against pasting report figures.
- A misspelling or a story with no name can still identify someone. The warning beside the box says Asym cannot catch every name, place or story. The page never calls this anonymous. It says that sent words cannot be recalled.
- Until I close the chat, I can inspect the exact content Asym sent for each question, including any labels and instructions, with no sign-in secret. If nothing went out, it says so.
- The ministry's privacy page names the AI company even for questions alone. Before launch a lawyer checks whether the ministry's rules and its country's law allow sending staff questions. Even a question about giving can reveal belief.

**246.** As a staff member, I want the chat to use the same access as my page, so that another office's data cannot appear in an answer. [D9, D10, ADR-0224]

- For each protected action Asym validates my session and uses my own sign-in token, the proof that I signed in. The same database rules decide which rows I may see. The session alone names the ministry. A chat request does not sign in as an outside assistant.
- For every question Asym checks my rights when I ask, again just before sending and again before showing any content, including what went out. A background check for a live session does not count as my activity.
- The chat uses its own short selection of readings from the list of actions. Permission for outside assistants, including access to an accounting report, never adds a reading to the chat.
- A switch of ministry clears the chat. A new person or job starts a fresh chat. After a change of ministry, loss of a right, closure or stop, Asym throws away a reply still on the way.

**247.** As a finance lead, I want the AI to work out the question without reading the figures, so that I can ask about money without sending the report away. [D2, D9, D10]

- For a look-up the AI can choose a permitted reading and its filters, ask for a choice or say it cannot answer. Asym checks the choice and performs the look-up. The AI that chooses sees no record.
- For the monthly page the AI has no tools. The company can receive the question after story 245, Asym's own fixed list of months and kinds of question, and only board labels that an administrator ticked for AI (story 4). No figure, support line, staff-only label, row, count, empty result or error from the report goes back to it.
- For a follow-up such as "Make that shorter", Asym may refer to the previous choice. It never sends back the filled answer, amounts, names of givers or dates from the result. It shortens the summary itself.
- Even an instruction inside a label cannot add a reading, change the question's limits or ask for a second record.

**248.** As a finance lead, I want to see which figure the chat understood, so that I can catch a correct number for the wrong question. [D1, D2, D9, D10, D11, Phase 33]

- Asym supplies each whole statement from the monthly giving page as I see it. If that page changes while I wait, refresh it before answering. It names the finished month, fund or total, currency, amount and any direction of change. The standing exclusions from Part 1 travel with the answer. The answer shows when it was made and links to the source page. A later correction changes the original month on the page and in fresh answers.
- "Total of the funds shown" matches that page, including a "Staff only" support line when I may see it. Asym adds the line locally after the AI answers, whatever the rule for outside assistants. Neither the line nor its contribution to a total goes to the AI company.
- If two visible funds or months fit, the chat asks me to choose before giving a figure. I can correct what it understood.
- All amounts in look-ups use Phase 33's definitions. The answer distinguishes, for example, an amount on a receipt from the giving total on a record. The chat never adds a list or mixes currencies.

**249.** As a finance lead, I want a comparison I can reproduce, so that I can tell the board which funds grew. [D1, D9, D10]

- Compare only funds shown in both months, one currency at a time. The page must show the change from the previous month before the chat reports it. The same applies to the largest change and any ranking. Use the page's "Not compared" for totals where the lines differ.
- Asym supplies "up", "down" or no change. A missing amount never means zero. On a later report that can show a true zero, Asym gives the difference without a percentage.
- For example, if the page shows US$8,200 in October and US$12,300 in November for the same fund, the November answer names both months and says it went up US$4,100. Without the October figure it makes no such claim.
- The chat cannot infer why a fund fell, whether a change is good or what next month will bring. It offers what the page can show.

**250.** As a staff member, I want the chat to tell me when it cannot show something, so that I know where to continue. [D9, D10, Phase 12]

- For a closed, hidden or unknown item the chat uses the same reply, layout and next step on that page. Offer the ordinary page only where I may open it. An empty month and a missing figure give no hint about a hidden line.
- It never says that somebody is protected. Even finance cannot link an anonymous gift to a giver through the chat.
- If the question itself is unclear before any search, the chat can ask me to reword it. It cannot suggest a hidden fund or person to resolve it.

**251.** As a staff member, I want a draft for the board that carries its limits with it, so that someone reading the copy knows what the total covers. [D1, D2, D9, D10]

- The draft uses the same statements and standing cautions as the plain summary. It cannot invent a reason, a figure or an assessment of growth.
- Copying a report draft includes the months, currency, time made and standing exclusions. Any copied answer that includes the staff-only line or a total containing it says "Staff only".
- Copying does not publish, send or save a report. The chat offers no export.

**252.** As a staff member, I want to recognize Asym's own links, so that an answer cannot send my browser somewhere else. [D9, D10, D11]

- The AI supplies plain text only. No link, picture, embedded page or outside content from the AI can open or load, including in previews or copied suggestions.
- Asym adds its own source link for each look-up. It opens the ordinary page with the person's current rights. A pasted paragraph has no invented source page.

**253.** As a staff member, I want to stop waiting for the chat, so that I can finish on the report. [D8, D9, ADR-0099]

- While waiting, I can still open the page or copy its plain summary. After 10 seconds without an answer, end the wait, ignore any late answer and offer the ordinary choices. A possible charge stays open under story 237. (default)
- "Stop" cancels the current question. Asym stops further work, shows that the question was stopped and ignores any late answer. Closing while waiting also stops the question. It cannot recall text already sent.
- A stopped or unanswered request links back to the page and tells administrators the outcome without the words. Its possible cost still counts under story 237. The chat never makes an automatic second try.

**254.** As a staff member, I want the words gone when I close the chat, so that nobody can read the conversation later. [D9, D10]

- The open chat is private to the person in that session. Closing it, signing out or losing the session clears the questions, answers, drafts and view of what went out. Reopening starts empty. No saved, shared or searchable transcript exists.
- No chat text goes into a shared cache, search, logs, error reports, support views or the ministry's activity feed.
- The chat explains that closing removes the words from Asym only. Closing cannot erase a copy I made or shorten the AI company's stated time for safety checks. Keeping AI replies for a time would need a new decision if ministries ask for it.

**255.** As an auditor, I want a record of every question without its words, so that I can check cost and follow up a complaint. [D9, D10, ADR-0224]

- The restricted history of AI use has a separate line for each question, including refusals. It links to each call for that question without counting a cost twice. It identifies who asked, when, which reading and kinds of filters, the month if any, the company and model if used, the outcome and the cost or amount still in doubt.
- Each line has the reference shown to the asker and, for reports, the report version. Support can trace a complaint by reference, version, model and outcome. Nobody asks for a screenshot or a copy of the chat.
- Viewing use and cost needs its own right.
- A question is never recorded as an act by an outside assistant.
- The record expires after 24 months under Implementation Decision 48, subject to a lawyer's review. (default)

**256.** As a staff member, I want to say what was missing, so that the people choosing the next job need not read my question. [D10] (default)

- "I needed something else" offers a short list including a giver, a newsletter and help using Asym. A press without a choice counts only as a miss.
- Asym counts choices without collecting free text. Those counts help choose what to try next.

**257.** As a reviewer, I want to see whether the chat helps more than a few buttons, so that the ministry can judge what it gains. [D9, D10, D14]

- Before opening and before widening the trial, staff try the same made-up figures with the plain summary, a few buttons and the chat. Count mistakes and minutes including checking and correction. If the first two suffice, ask the founder before the chat opens whether to go on with it.
- Try 60 questions five times each per offered model, including ambiguous months, different languages and attempts to reach another ministry. A wrong month shown without asking back keeps it closed. (default)
- Reuse the questions with figures that rise, fall, stay level, disappear or use two currencies. Check every statement against the page and look for distinctive test amounts in everything sent out. None may leave.
- Repeat when the model, instructions or report change. Reject any reply that adds figures, judgments or instructions to the permitted choice. Offer the plain summary instead.

### After the first chat

**258.** As an administrator, I want to choose each new kind of help, so that a new reading cannot quietly widen what we allowed. [D8, D10, D11, D20]

- The chat can grow to cover everything a staff member may see except what is closed to AI. Each new kind of help needs a named purpose and its own test before a ministry can open it (story 271).
- After monthly giving come other look-ups without personal records, then pasted text, then questions about people and the ordinary brief, then help that reads notes. A later report still waiting for Phase 33 cannot hold back help with wording on the first paid day. Text written by outsiders comes last and stays subject to Part 6.
- Give each of these chat jobs a separate switch as it opens. Keep the names together under the main switch. (default)
- A saved AI job in Part 8 does not change the chat. To get the same help in the chat, the person types the request there. No job's extra access or instructions carry over.

**259.** As a staff member, I want to ask about funds, totals and the books, so that I can find a figure without knowing the report's name. [D10, D11, Phase 33]

- A look-up opens only when an ordinary page can show the same answer with the same access. Asym shows the reading, filters, meaning, date and source link. Unsupported filters, counts and totals stay unavailable.
- The chat cannot ask the AI to fill gaps in the books. It offers the ordinary page if the reading cannot answer.
- Before adding a reading, try 100 questions with known answers against ordinary filters, using two made-up ministries and distinctive values in their records. Each displayed answer must match its page. No result may return to the AI. (default)

**260.** As a staff member, I want help rewriting a paragraph even without access to Reports, so that I can improve a newsletter in my own words. [D10, D14, D19, Phase 28]

- By the first paid day staff can improve wording outside the builder for text about no individual. Improving pasted text has its own switch, a longer box and an entrance in Mission Control outside Reports. It needs no report or right to open one. It gives no access to the monthly page.
- The box takes up to 6,000 characters at a time. Above the limit it keeps the original and asks me to shorten it before sending. Each rewrite counts toward the daily number in story 239. (default)
- The box asks me to leave out personal stories and identifying details. Only the text for that edit and the permitted instruction go to the company, after the checks in story 245. The AI reading text cannot look anything up, follow a link, make a change or send anything.
- Show the proposed wording beside the original. Declining it or getting no usable result leaves the original intact. No text goes to a mailing list from the chat.
- Before opening, record the dated exception for office staff and test made-up newsletters. Check that copied staff notes stop here and no record goes to the AI company. Try a description of someone in danger without a name. Check that the warning still explains this risk. The missionary newsletter editor keeps its own narrower rules.

**261.** As a fundraiser, I want to ask about one giver in my own words, so that I can check a fact before I call. [D10, D11, D21, Phase 12]

- Questions about people, including lists and briefs, wait for the relevant part of Phase 12's test with two real apps (#687), including the protection of workers. They also wait for "Keep out of AI" and the review of safety levels in Part 6. One exposed protected worker stops release.
- I pick a person from Asym's list instead of typing a name. If two visible people share a name, I choose between them in Asym. A code stands in for the name in the question. The AI never gets the list of tags.
- Asym looks up the answer and links to the record. Selecting another person clears the earlier question and result. An unreviewed safety level counts as closed.
- For example, I can ask when someone last gave. Asym shows the date from their record if available. No date, name, count or other result goes back to the AI.
- The separate rules for outside apps in Part 1 still keep givers' street addresses out of their answers.

**262.** As a fundraiser, I want to find a list of givers, so that I can use the ordinary People page for the next step. [D10, D21, ADR-0240]

- I can ask for a list using filters the People page supports. Asym applies the filters locally. The AI gets neither the rows nor a count. A follow-up can refer to the filter without sending its results.
- If nobody visible matches, say only that. A long list opens on the ordinary page. There is no download, next page or copy of the whole list in the chat.
- Show at most 25 rows, with "Open in People" for more. The daily limits in story 263 can send a shorter list straight to People. On a phone use one card per result. (default)
- One question about a list cannot start an AI reading of each person's record. Even where a search of notes is allowed under Part 6, the AI can only suggest words. Asym searches.

**263.** As an administrator, I want to see how many different people staff ask about, because one short question can concern many people. [D9, D10, D21]

- Asym counts distinct people for each asker and for the ministry, separately from the daily question count. Asking again about the same person today uses another question but adds no person to either count.
- Check both limits together before showing or sending a result. Reserve room for new people so two simultaneous questions cannot pass a limit. Release unused places. Count them only when shown or sent. If the list would exceed a limit, open the ordinary page instead. Hidden people never use the allowance. (default)
- Start with 10 different people per staff member per day and 40 per ministry per day. At either limit, for a new person show the next opening time and offer the ordinary page or brief. These are chat limits, separate from Part 1. (default)
- Tell administrators if someone reaches their limit three days in a row. (default)

**264.** As a fundraiser, I want the brief about a giver or church even when AI is unavailable, so that I can still prepare for a meeting. [D10, D11, D13, Phase 27]

- The chat opens Phase 27's complete brief without sending any record to AI. Show the record and notes I may see. Bring together contacts, relationships, commitments, requests and next actions. Keep gifts and recognition separate. Show dates, sources, how current the brief is and any gaps I may know about.
- If I ask for "Briefing on one giver", the same purpose covers one church. The AI may read only the giving facts in story 303 and, once cleared, the notes Part 6 allows. A look-up never passes its result to the AI. Asym supplies every figure.
- The AI adds a short account of the history and can point out a promise buried in an open note. Link each point to its source. Separate guesses from facts. Show the number of visible notes left unread and let me open them. Say that the brief may be incomplete.
- Check my access to all sources again before opening, copying or sharing a summary. If a note changes or closes, discard the summary. If AI is off, stopped, unavailable or fails, keep the ordinary brief. Use the reply in story 317 for both a closed record and one with no notes.
- Test with a made-up history. A colleague can name the next action from the ordinary brief without reading the whole record. With the AI addition they can find a promise to call before writing, check its source and ask a follow-up. A hidden note changes neither answer nor count.
- _Built by:_ Phase 27 builds the brief without AI. Phase 31 supplies the connection and the chat entry. Phase 40 owns wider help with drafting.

**265.** As an administrator, I want the application setting to cover the chat, so that closing applications closes this way in too. [D13, D23, Phase 41]

- Questions about applications wait for Phase 41 and their own tests. The main AI switch, the reading rules and Part 7's application setting all apply to this reading. An applicant who asks for a person stays out of the chat under either setting. Before I choose "Only Asym's tested helpers", the panel says "The chat stops reading applications."
- On that choice, the chat loses access to applications at once. Pending replies cannot show the application. Changing the setting back does not restart an old question.
- Test a question still waiting when the setting changes. Also try a request for a person, an unticked application under "Only what staff tick" and a permitted one. Only the permitted text may reach the company.
- Outside the application rules of Part 7, givers' own emails and form answers are not opened yet. They need a separate yes from the founder after a lawyer's review.

**266.** As a staff member, I want to know where an answer ends and a change begins, so that asking a question cannot approve a change. [D5, D9, D11, ADR-0240]

- A reply in the chat cannot give the yes in Part 3. Before any later change, the history must be able to name both the staff member and the AI.
- Small changes by AI come next only for actions expressly opened for them. For serious changes the AI prepares work for a person. Phase 40 owns that wider help.
- Instructions for using Asym are not opened yet in the chat. They can be considered when written guides for staff exist and the answers can be tested against them.

### New text for an existing web page

**267.** As a web editor, I want suggestions for pages we have left untouched, so that I can review old text without having to find every page myself. [D6, D14, D19, D20]

- Inside Asym a fixed rule can find existing ordinary pages that the job's owner may edit. An AI step can sort them and draft new text for each whole page. For example, every three months it can find pages unchanged for a year. These intervals are choices in the example.
- On the first paid day the AI step uses only page text that is about no individual. It uses the ministry's connection and the separate permission for an AI step. Test the step with every model offered for it.
- If there are no matching pages, there is nothing to draft or charge. A failed search says it failed and offers another search. If AI is off, I can still find and edit the pages myself.
- Part 3 still limits an outside assistant to a new draft. It cannot read or rewrite an existing page.
- _Built by:_ Web Studio in Phase 23 owns page search, editing and publication. Phase 34 runs the automation. Phase 31 supplies the entries, permission, connection, limits and history.

**268.** As a web editor, I want to see each proposed text against its source, so that only text I checked can reach visitors. [D19, D20, Phase 23]

- Show each waiting review to an editor with current access to the source and the right to accept the suggestion. Show the page, the version used, the proposed wording and any uncertainty together. I can edit the suggestion, use it or keep the old text. Each text needs its own human check. Accepting the wording leaves publication to a person with that right.
- If the page has changed, keep the newer text and require a fresh review against it. A late suggestion, rejection, failure or stop cannot overwrite it.
- An empty answer is a failed draft. Distinguish it from a search that found no pages. Part 8 covers who takes over. No automation publishes the AI's text.
- Phase 31 records the AI use and cost. Web Studio checks the editor's rights and the page version again at acceptance. It records who decided, when, which version and the decision. A repeated acceptance changes the draft only once.

**269.** As an administrator, I want a separate purpose for public ministry pages, so that allowing ordinary page edits opens no missionary or project profile. [D8, ADR-0133, Phase 22]

- Phase 22's writing help and English translation use "public-profile drafting" on the ministry's own AI connection. They wait for that connection and the checks for this purpose. No other AI job opens drafts of these pages or decides which of them are old. There is no separate key store, company setting or builder for instructions in the editor.
- _Built by:_ Phase 22 owns this help for missionaries and projects. Story 146 sets the rules for suggestions.

### Rules for every use of the connection

**270.** As a builder at Asymmetric.al, I want one place to call an AI company, so that every area uses the same controls. [D8, D11, D12, ADR-0099, ADR-0241]

- Phase 31 builds the shared connection once, including the work also listed in Phase 21. It owns the connection, key, purpose settings, outgoing data checks, calls, software for each AI company, usage, cost and ending. The area that owns the record decides what the suggestion means and who may accept it. The shared service cannot accept on anyone's behalf, widen access or write across areas.
- Chat, briefings, AI steps, staff's own jobs, receipts, writing help and later Phase 40 work all use that same service on the server. No browser calls an AI company to do the work.
- Phase 31 supplies this connection independently of the website development plan. That plan needs no hosted service for AI keys, hosted code editor, ministry code running on Asym's servers or marketplace.
- Phase 31 delivers the chat first. Phase 40 takes it over and builds the wider staff tools later on this same service. Possible first uses include record summaries, short giver briefs, preparing duplicate reviews, drafting next steps and explaining unusual figures. Each claim needs a source. A missing fact stays missing.
- Keep six separate records for the connection, key revisions where a key is used, the enabled purpose, the list of outgoing data, the record of each call and any returned suggestion. A suggestion is separate from the facts. Chat text still ends at closure.
- Eve is Asymmetric.al's internal engineering bot. It and its notices stay with the operators. It starts off and needs its own accepted change before a live model, company or tool can be used. No part of it powers a ministry's AI, including in Mission Control, the page editor, the donor portal or the missionary workspace.

**271.** As a reviewer, I want to check the exact choices for a purpose, so that I know which test covers the next request. [D8, D10, ADR-0099]

- Asym defines a closed list of purposes in its code. Each has an entry in the list of actions. A new use of the ministry's key needs the founder's yes. A staff member can write a job within an allowed purpose under Part 8. They cannot add a purpose by typing its name.
- Each numbered version fixes the connection and key revision or approved link, company, model, region, purpose, permitted sensitivity, data use, inputs, output form, family of instructions, budget, request limits, passed test and manual alternative.
- Each use points to one such version. It cannot be edited in place or silently switched to another account, company, model, region or purpose. An earlier version stays with the work that used it.
- Before offering a company and model, check the purpose, time kept, cost and test questions together. Name the person who monitors failures and the way to stop this use. A failed check keeps the choice closed.
- The settings page offers "Test connection" and a preview for the purpose. Viewing a preview does not enable that purpose.

**272.** As an administrator, I want to know who receives each request, so that a service choosing the model cannot send our words to another company. [D8, D9, D10, D14, D23]

- Asym names one answering company per request, including through OpenRouter or Vercel. It sends the strict settings for that route on every request. If the route cannot guarantee that choice, send nothing and explain why.
- Certify the kind of text, account plan, route and company together, including every intermediary for an application. Each agreement must allow that data. A free plan that excludes personal data cannot carry applications.
- Without a promise that the company will not learn from the text, Asym refuses the request and says why. Where temporary retention to detect abuse is allowed, setup gives the actual period. A stricter rule for a purpose still binds.
- For OpenRouter, guide the administrator to the account's retention setting and verify it during setup. Where nothing may be kept, require "ZDR only" on the account as well as the strict setting on every request. If either cannot be verified, that use stays closed.
- A different company needs a fresh yes from an administrator, including the maker of a small model reached through the same intermediary. A failed call cannot be diverted elsewhere.

**273.** As an administrator, I want to see why a working connection cannot handle notes, so that I do not mistake a tick for permission to send. [D11, D13, D22, D23]

- Each agreement on the route must cover details about health and people who never agreed. No company is cleared today for staff notes. Until one is cleared, every job reading notes waits as a whole, including jobs reading only ticked notes. Jobs reading applications wait too.
- With a Vercel key or Claude's button I cannot select "All staff notes". The page explains the agreement's limit and why ticking a note cannot lift it.
- OpenRouter's terms due on 10 January 2027 are not clearance. Before sending staff notes through it, obtain a written answer on whether Asym's functions count as tools and a lawyer's review. Require all notices and consents, a route that retains nothing, no logging or temporary storage of answers there, and no search, plug-in or tool.
- A staff member's own job uses only the company the ministry chose. It cannot open another route for notes.

**274.** As an auditor, I want proof of what a call could disclose, so that I can answer a giver without keeping the text. [D10, D11, D13, ADR-0099]

- Before anything from a giver's record goes to an AI company, a lawyer answers five questions. Which national, state and provincial laws and exceptions apply to the ministry, Asym, givers and workers? Which gifts reveal belief, who is a regular contact and who counts as outside the religious body? What legal grounds, special conditions, notices, explicit choices and protections for children does each task need?
- Who contracts with each company, may Asym use the key, and which terms, transfers or risks to workers rule out a route? What evidence must Asym keep, and for how long, to handle requests for access, objections and deletion without chat transcripts?
- Just before sending, the shared service checks current rights, purpose, sensitivity and "Keep out of AI". The mark on a person covers their record and every linked note. Check "Keep from AI" on each note too. A closed source cannot be sent through another purpose.
- The service reduces the data to the smallest permitted set and writes the list before sending. List the company, time and purpose. For records, include the person concerned, the parts of their record and any note numbers and versions. Use references without the words. If the list or the record of use cannot be written, send nothing.
- Start the record of use before sending. Add the result after the call. Keep its reference, person or job owner, job version, settings version, model, retention promise, outcome, use and cost as unchangeable history under Decision 48. Link each suggestion to its source and call. A later correction adds evidence without rewriting the original.
- Distinguish prepared, sent and unknown outcomes. A list prepared for a request that failed is no proof that the company received the data. Access requires the history right for the records concerned. Story 310 covers the administrator's view for one giver.

**275.** As a finance lead, I want a payer named on every call, so that another ministry's work cannot come out of our account. [D12, D24]

- Name the payer on every request. Refuse a request with no decided payer before sending it. For daily work the request must point to this ministry's account. No other ministry, Asym test or paid service can use it.
- For Claude's button explicitly direct each charge to the linked ministry. Give linked billing its own Anthropic organization apart from work Asym pays for. Test with two ministries. Reaching one ministry's limit must leave the other able to work.
- Use the link only at the ministry's direction, including jobs it switched on. Check the link on the schedule for this company connection under Parts 10 and 12. If the company confirms the ministry has ended the link, stop it even if no notice arrived. The ministry hears what stopped.
- Asymmetric.al's sorting of requests for help in Part 12 is operator work on its own account. It cannot use the ministry's key.

**276.** As a person who writes automations, I want a tested model for the work, so that a simple step does not require a large model. [D14, D15, D22]

- A step names the kind of model it needs. The ministry's connection determines the exact model from those tested for that step. Both small and large models run on that connection.
- Use the simplest choice that passed the test. With Claude's connection a smaller Claude model handles small tasks. Jev is an example only. Its terms, read in December 2026, do not cover details about health or belief.
- If the connection has no tested choice, pause the step and hand it to the named person. Do not pick another company or run an untested model.

**277.** As a staff member, I want an honest result when AI fails, so that I know whether I can safely try again. [D9, D15, D20, ADR-0099]

- The service checks the required form of the answer before use. A broken or empty answer fails. A valid answer of "not sure" goes to the person who can check. Even a well-formed suggestion is never a fact or a decision.
- If completion is unknown, look up the original request first. Until resolved, show "unknown" and keep the money set aside. A status check never starts another paid call.
- Outside the chat, a retry for a passing fault must meet the rules of the purpose and Implementation Decisions 49 and 50. Try again only with proof that the first call gave no answer and incurred no cost. A missing reply alone is no reason to repeat a paid request.
- Test each offered model with empty input, hidden orders, wrong answers and other languages. Check translated wording against the source. Where wording for a language has not passed, offer the ordinary page. A person also checks a sample of answers the model was sure of.

**278.** As an administrator, I want to stop every internal AI job at once, so that I can act while I investigate a problem. [D9, D11, D13, D15]

- One press of "Close everything to AI" under "Asym's own AI" stops the chat, new calls and waiting work, including automatic work. It keeps the ministry's settings. A reply already on its way cannot change anything or be shown. A single job's switch has the same effect for that job.
- Choosing "Nothing" under "What your AI may read" stops jobs that read records. Monthly totals and help with ordinary page text can continue. (default)
- The page shows what was stopped and what staff can finish by hand. The history names the administrator, time and settings affected. Switching back on never sends accumulated work. Ending the company connection is the separate action in story 235.
- Outside AI apps have their own controls in Part 2. Turning off internal AI does not stand for stopping an outside assistant.

**279.** As a missionary, I want to check what AI read from my receipt, because I am responsible for my claim. [D8, ADR-0099, Phase 21]

- This use waits for Phase 21 and the ministry's AI connection. Check the exact receipt version and permitted fields before sending anything. This opens no other files. The receipt reader has no tools, browsing, network access, code execution, search of ministry data or right to write. It can return only the required fields in their fixed form.
- Fixed rules check amounts, dates and currency. Keep the proof. A suggestion changes no real record before the authorized claimant confirms it. No assistant setting removes confirmation or opens a secret.
- The full manual route works without setup, with an ended key or exhausted budget, during an outage, after a broken answer or if the file contains hidden instructions.
- _Built by:_ Phase 21 owns reading receipts and confirming claims. Phase 31 supplies the shared controls.

**280.** As a missionary, I want to decide whether to use newsletter help, so that I can keep writing without waiting for it. [D8, D12, D13, Phase 28]

- "Newsletter writing help" is a separate purpose in "AI features" and starts off. The editor has no general prompt box. Writing by hand never waits for a connection or an answer.
- I can switch the help off for myself. The tools disappear and suggestions still open can no longer be read or used. Turning the help on again does not bring those old suggestions back. There is no repeated consent window, style score or hidden ranking of who uses AI.
- Only "Use suggestion" changes the draft. Late wording cannot replace newer text. Nothing is taken over, shared, published or sent automatically. No AI text is called "checked" or "ready to send".
- _Built by:_ Phase 28 owns the newsletter editor and this writing help. It uses the shared service and may have its own choice of company and limits.

### Paid AI services later

**281.** As an administrator, I want to keep the choice of our own AI, so that a future paid service cannot replace it or spend our credit. [D12, ADR-0240]

- Paid services on Asym's own AI come later (D12). What they cover is not decided, and none is opened or built here. A plan for them needs the founder's separate yes (Annex A, section 7).
- The only provision for this in Phase 31 is that the single place making a call can take either payer's key. Every purpose fixes which payer it uses. A paid service cannot take over a ministry's link.
- The ministry still has the choice of basic AI on its own account and approved outside assistants. There is no paid service to set up, run or bill in this phase.

**282.** As an administrator, I want to know who will answer for a managed service, so that I can judge any future offer separately. [D12, ADR-0228, ADR-0240, ADR-0241]

- When a service is planned, the founder decides what it does, when it comes, what it costs, who supports and operates it, and what it adds beyond the ministry's own AI.
- The founder also decides who at the ministry answers for it, what happens when they leave, what the service may read, whether Asym staff take part and what stopping does to open work and charges.
- No phase owns it yet. First give it a place in the roadmap and dated additions to ADR-0240, ADR-0241 and the owner constraints for Phase 40. If Asym staff would do more than look at ministry data, ADR-0228 needs a ruling too.

### Fixed words on screens

| Where                                          | Words                                                                             |
| ---------------------------------------------- | --------------------------------------------------------------------------------- |
| Settings                                       | "AI features", with "Asym's own AI" and "Outside AI apps"                         |
| Stop all AI inside Asym                        | "Close everything to AI" (default)                                                |
| Connection check                               | "Test connection"                                                                 |
| Monthly page and chat heading                  | "Ask about this month" (default)                                                  |
| Monthly page                                   | "Copy plain summary" (default)                                                    |
| Empty chat                                     | "Ask a short question" (default)                                                  |
| Beside the question                            | "Please don't type people's names. What you ask goes to an AI company." (default) |
| Suggested questions for November after October | "What changed since October?" and "Draft a summary for the board" (default)       |
| Missing, hidden or closed on the monthly page  | "Not shown on this page" (default)                                                |
| A question about why a fund fell               | "I can't tell. This page shows how much was given, not why." (default)            |
| Missing, hidden or closed in People            | "I can't show that here. You can look in People." (default)                       |
| Waiting                                        | "Working" (default)                                                               |
| No answer after the wait                       | "The AI isn't answering. Choose here instead." (default)                          |
| Chat control                                   | "Stop"                                                                            |
| Feedback                                       | "I needed something else" (default)                                               |
| Report total and restricted copy               | "Total of the funds shown" and "Staff only"                                       |
| Newsletter editor                              | "Use suggestion"                                                                  |

### States and what changes them

| What          | State               | What changes it                                                                                                                     |
| ------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| AI connection | Not connected       | An authorized person starts the link or supplies a key                                                                              |
| AI connection | Connecting          | A successful check gives Connected. A cancelled or failed first check leaves it Not connected                                       |
| AI connection | Connected           | A refused key that can be replaced gives Needs repair. A confirmed end gives Disconnected                                           |
| AI connection | Needs repair        | A successful repair gives Connected. An end gives Disconnected                                                                      |
| AI connection | Off after a restore | Its owner confirms it once and gets Connected (story 633). An end gives Disconnected (default)                                      |
| AI connection | Disconnected        | Final for this connection. Connecting again starts a new one                                                                        |
| Purpose       | Off                 | Enabling it after story 228 makes it available. A test alone leaves it off                                                          |
| Purpose       | On                  | The job can run while checks pass. Switching it off stops waiting work. A limit, loss of credit, refusal or retired model pauses it |
| Purpose       | Paused              | Shown alongside the connection state with the reason. Work can resume when the cause is cleared and the checks pass                 |
| Chat          | Closed              | Opening an enabled chat starts empty                                                                                                |
| Chat          | Empty               | Sending a question starts the wait. Closing it clears the box                                                                       |
| Chat          | Waiting             | A checked reply gives an answer. A refusal, failure, unknown outcome or stop gives the next step on the page                        |
| Chat          | Answered or stopped | A new question can start if still allowed. Closing clears the conversation. Changing person or job starts fresh                     |
| Chat          | Refused or failed   | Show the reason where allowed and offer the ordinary page. Only the person can start a new question                                 |
| Chat          | Unknown             | No repeat. Check the outcome under story 277. Closing still clears the words                                                        |

### Limits and starting values

| Value                                | What it limits                                              | Status   | Story    |
| ------------------------------------ | ----------------------------------------------------------- | -------- | -------- |
| 3 purposes                           | New purposes added by Phase 31 as work opens                | default  | 228      |
| Last 4 characters                    | Saved key visible to an administrator                       | default  | 232      |
| US$10 a month                        | Suggested chat budget for a trial                           | default  | 236      |
| 80%                                  | First warning on the ministry's monthly budget              | default  | 238      |
| Local midnight, first day for months | New daily and monthly limits in this part                   | default  | 238      |
| Midnight UTC, first day for months   | Newsletter writing help only, in Phase 28                   | accepted | 239      |
| 30 a day                             | Chat questions and rewrites of pasted text per staff member | default  | 239, 260 |
| 500 characters                       | Short question                                              | default  | 243      |
| 10 seconds                           | Wait before offering ordinary choices                       | default  | 253      |
| 0                                    | Automatic second tries in the chat                          | default  | 253      |
| 24 months                            | History of AI use without the words                         | default  | 255      |
| 60 questions, 5 runs each            | Trial of monthly answers per model                          | default  | 257      |
| 100 questions                        | Trial of a new reading                                      | default  | 259      |
| 6,000 characters                     | Pasted text per edit                                        | default  | 260      |
| 25 rows                              | List shown in the chat                                      | default  | 262      |
| 10 a day                             | Different people per staff member in the chat               | default  | 263      |
| 40 a day                             | Different people per ministry in the chat                   | default  | 263      |
| 3 days in a row                      | Repeated personal limit before telling administrators       | default  | 263      |

### What this part does not do

Outside apps running on the ministry's key are not opened yet. Their terms and protections need a separate check. The chat is for work in Asym. It has no general web search, uploads, voice input, scheduled questions, shared history or model picker. Staff's own jobs and AI steps belong to Part 8. No later service, wider reading or change becomes available just because the ministry has connected an account.
