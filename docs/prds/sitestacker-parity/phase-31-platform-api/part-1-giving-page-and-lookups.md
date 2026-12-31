# Part 1: The monthly giving page, and what outside AI apps may read about giving

This part holds two things. The first is one page in Reports with a month's giving by fund, which people see before any assistant may read it. The second is the page on which a ministry decides what outside AI apps may read about giving: nothing, monthly totals, one giver at a time, or lists.
Today neither exists. Reports has a **Summary** button, but it has no single finished month, no line for each fund, and it prints the stored fund name. No assistant can connect, and nothing in the code lets an assistant look up a giver.
The giving page opens first. It needs Phase 33's written definition of giving for this one page, and its own setup page. Monthly totals for assistants follow, with Parts 2 and 4.
Looking up one giver comes after that, and lists come last. Neither opens before Phase 10 can review many people's safety levels in one step (story 316, Annex A, sections 5 and 7). Both need "Keep out of AI", Phase 12's staff groups and its test with two real apps and made-up people. One leak of a protected worker in that test stops the release.
Until the founder settles the questions about small groups and rounding in Annex A, section 7, every figure on these pages is made up. In this part "giver" also means a church or another organization that gives.

### One finished month

**1.** As a finance lead, I want one page with a month's giving by fund, so that I can check the figures before I tell anybody. [D1; Phase 33]

- The monthly giving summary is one fixed page in Reports. It opens to staff with both rights that Reports checks today, to view reports and to manage giver records (default). It must be published first.
- It opens with the last finished calendar month beside the month before it. Use the gift date that the books fixed, in the time zone saved with the Legal Entity, for both months (default). The page names the zone. A gift without such a date counts on the day on which Finance shows it. Today's monthly chart uses UTC, so gifts near midnight can fall in a different month. The running month cannot be chosen.
- I can choose any of the last 13 finished months (default), so that the same month a year ago is among them.
- Each fund shown in either month has one line with both months and the change between them. The table names the month, the currency and the Legal Entity.
- The page shows amounts only. It gives no number of gifts or givers (default), because a small number says nearly as much as a name.
- It has no builder, export, schedule, dashboard or filter of its own.

**2.** As a finance lead, I want the page to count giving the way Reports counts it, so that two pages never give two answers. [D1; ADR-0233; Phase 33; Constraints P31]

- Use the existing calculation of "how much was given", after refunds. Use the amount given to the fund, without any fee the giver covered, even when the receipt includes it (default). A split gift contributes only its share to each fund.
- The page, its plain summary, outside assistants and the chat share one calculation in the database. It checks rights on each call. A test compares all four for the same person, month and settings. They differ only where the support line is not for assistants (story 21).
- Only money that was received counts. A payment that is pending, open, failed or only promised is not in any amount, and is never shown as received.
- Work from exact amounts even when an older or rounded figure is easier to get. Apply any chosen rounding only after the safety checks. If the calculation cannot finish, show no amount.
- Each figure, including a comparison, a copy or an answer about gifts, names its source, definition and version, Legal Entity, currency, which date puts a gift in the period and when the figures were true.
- All analysis, including AI answers, uses Phase 33's definitions for reports, dashboards and exports. Check the same facts against Finance. Keep contributions, Field Accounts, payouts, bank matches and accounting releases separate. No total combines them.
- _Built by:_ Phase 31 builds this page early (default). Phase 33 must first write and approve its definition in the accepted text. Only this definition comes forward.

**3.** As a staff member who writes for the board, I want to see what changed since the month before, so that I can explain the month in one sentence. [D1, D10]

- Each line says "up", "down" or "none" with the amount, for example "up 4,100". Direction is never shown by color alone.
- Above the table stands the largest change of the month, for each currency. Measure size by the amount, up or down. Name all ties. If no line can be compared, say so. If all are unchanged, say so and name no winner (default).
- Compare a line only when it has a figure in both months. Otherwise the change reads "Not compared".
- The total is compared only when the same lines have a figure in both months. Otherwise its change reads "Not compared" (default).
- The page says how much was given. It never says why an amount went up or down.
- The chat can describe a change or the largest change only once the page itself shows it (Part 5).

**4.** As an administrator, I want to choose which funds appear and under which names, so that a stored fund name never gives a person away. [D1; #2898]

- A fund appears only after an administrator has approved it and typed a board label for this page. The setup lists the ministry's own funds. A missionary's own fund is never offered as a fund line.
- Stored fund names, account names and names typed into designations never appear on the report, in the summary or in an answer or error.
- A line or label "No fund" never appears. "No fund" is refused as a label, and so is a label that another fund on the page has.
- Every label is checked for people's names. The check uses a general list of first names and the names that this administrator may see in Asym (default), so that it tells nothing about a protected worker. A hit asks for another label.
- Before saving, the administrator ticks "This label names no person, family or worker" (default). A label can still give somebody away, and the page says so beside the box.
- A new fund stays off the page until it is approved.
- Approving a board label for the page does not clear it for the ministry's AI. Beside each label in the setup stands a second tick, "Asym's AI may see this label". It starts off (default). The chat sends only ticked labels (story 247).

**5.** As a giver to a small fund, I want an amount with few givers behind it to be left out, so that nobody can work out what I gave. [D1; Phase 12]

- For each month and each currency, a fund with fewer than five different givers is left out (default). So is a fund in which one giver supplies half or more of the amount (default).
- Count merged records as one giver and all unknown givers together as one, also for the share of the amount. Count only givers with money left after refunds (default).
- Nothing says that a fund was left out: no empty line, no note, no gap in the order, no longer waiting time. If the fund has a figure in the other month of the table, it reads "No figure" here, exactly like a fund that got no gifts (story 11).
- The setup explains both limits without naming a hidden fund. It says "A fund with too few givers in a month doesn't appear in that month."
- The ministry sets the minimum and cannot switch the rule off. Test five to 50 on made-up gifts (default). Keeping five as the lowest permitted value for real gifts waits for the founder's yes (proposal).
- Test groups of four, five and six givers and a share just below, at and above half, in two currencies. Repeat with merged and unknown givers. Test the same boundaries for support, also with four, five and six missionaries.
- Before real figures, tell the founder the results and starting numbers. Settle the lowest minimum, whether half from one giver hides a fund and whether to round. A total an AI company has seen stays seen.

**6.** As a worker whose safety depends on not being named, I want money that was given for me to be taken out first, so that no amount leads to me. [D1; ADR-0240 §5; Phase 12]

- Gifts for protected workers are removed before anything is added up, compared or counted against the small-group rule.
- This includes a worker whose safety level nobody has reviewed. Remove the protected share of a split gift before working out the rest. Prove this with a real test database, made-up gifts and the assistant's actual answer, including the support line.
- Asym checks this again at every read. It keeps no older result that could be shown after somebody became protected.
- When a worker becomes protected, the amounts of every month leave their gifts out from the next read on.
- Neither the words, layout nor waiting time reveal that such gifts exist.
- An anonymous giver never appears or counts as a named person, even for finance. Where Phase 33 includes anonymous money in a fund, only the amount enters the calculation. It has no link to a giver. Treat it with the unknown amounts in story 5 (default). No individual anonymous gift goes to an AI.

**7.** As a finance lead, I want one honest total, so that nobody takes it for all giving. [D1]

- The only total is called "Total of the funds shown". It adds up the lines that this person sees, the support line included if there is one, and nothing else.
- Under the heading always stands: "Giving to the funds shown. This isn't all giving." (default)
- Nothing on the page, in the summary or in an assistant's answer gives a full total of all giving, because a full total uncovers a hidden amount by subtraction.
- A total is never shown from old or partly loaded figures.

**8.** As a finance lead, I want to know what the page always leaves out, so that I can compare it with the books. [D1, D2; ADR-0044; Phase 33]

- Every month shows the same list, word for word, whatever was left out that month. See "Fixed words on screens".
- It covers unchosen funds, small groups, a large share from one giver, safety exclusions, missing funds or Legal Entities and money that has not arrived. It says when support counts.
- Neither the page nor an assistant ever says which of these applied.
- Asym never guesses a Legal Entity for a gift that has none on record. No website, fund or default setting stands in for it.
- Someone with the books can still estimate the gap by comparing the two.

**9.** As a finance lead in a ministry with several currencies, I want each currency apart, so that no amount is invented by an exchange rate. [D1]

- Each currency has its own table, its own total and its own comparison. The ministry's main currency comes first, then the others by their code (default).
- Asym never adds two currencies together, never converts one, and never looks up, guesses or sets an exchange rate.
- Apply the small-group rule to each currency separately. Show no table or currency code when neither month has a visible line.

**10.** As a finance lead, I want a later correction to change the month the gift belongs to, so that the page stays true. [D1]

- A refund, correction, void or change in the amount after a dispute changes the original month, even months later.
- The page and every copy say when they were made, with date and time: "Made on 2 December 2026, 10:14".
- Beside the time stands: "Later refunds and corrections change the month a gift belongs to." (default)
- If a correction leaves too few givers behind a fund, the fund leaves that month without a word.

**11.** As a staff member, I want an empty place on the page to be plain about what it means, so that I never read "nothing" as "zero". [D1, D10; Phase 33]

- A line with no figure in one of the two months reads "No figure" there. Never put 0 in its place. A fund that got no gifts and a fund that was left out look the same.
- A month without a single line says: "There are no figures to show for November 2026. That doesn't mean that nothing was given."
- If loading fails, the page says: "We couldn't load November 2026. Nothing has changed. Try again." It shows no part of a table and no total.
- If the calculation is complete but Asym cannot confirm that every gift arrived, the page, copies and answers say "We couldn't confirm that these amounts include every gift of this month."
- While the page loads, it shows no amount from another month or another person's view.
- If either month is only partly read or too large to add up, show the failure for that month and no comparison or partial result. A fresh try reads both months again.

**12.** As an administrator of a ministry that gets a second Legal Entity, I want the page to stop, so that the money of two entities is never mixed. [D1; ADR-0044]

- From the moment a second Legal Entity exists, the page, the summary, the chat about the page and the assistants' reading stop. They come back when Reports can tell the entities apart.
- Staff read: "This page has stopped. Your ministry has more than one Legal Entity, and Asym can't show their giving apart yet. The other reports still work."
- An assistant gets: "The monthly giving page isn't available. Ruth can see why in Asym."
- The settings, labels and versions stay. Nothing has to be typed again.

### Setting it up

**13.** As an administrator, I want to set the page up in a draft that staff can't see, so that I can take my time. [D2]

- Nothing of the page appears before an administrator has published it once. Until then staff see no entry for it, and administrators see "Set up monthly giving" in Reports.
- The setup asks for funds, board labels, the support line and the numbers for small groups. It suggests the page for staff, with assistants off. Only a reading approval in Part 2 opens it to that assistant.
- A draft shows nothing to staff, finance or assistants. Only the administrator who made it sees it. It stays until they publish or discard it, leave or lose the right (default).
- "Preview" shows the page as staff would see it, and beside it what an assistant would get. It opens nothing for anybody. A preview uses the same exclusions and start dates as a published page. Use made-up gifts for the first preview and for new limits that have yet to take effect (default).

**14.** As an administrator, I want to read what a change will do before I save it, so that nothing surprises the office. [D2]

- Beside the settings stands a list with the title "If you save this". It is up to date with every change in the draft.
- It names each fund being added to or removed from the setup, who will see the support line, from which month a new number counts, and each assistant by name that would get more or less.
- It says when the support line will be switched off. It never says that the small-group rule will hide a line.
- "Publish" works for one administrator alone and at once. No second person is asked. The change is recorded.
- When the page itself shows more, the one save is enough. An assistant already allowed to read it gets the change at the next read. No fresh approval or press of **Allow** is needed (story 83). Raising a team line is different (story 33).
- While publication waits, the last published settings hold. If it fails, keep the draft, say what failed and offer another try. If the result is unknown, check the published version first.

**15.** As an administrator, I want to switch the page off again and go back to an earlier setup, so that a mistake is quickly undone. [D2]

- "Switch off" stops the page, its summary and reading by assistants and the chat at once. Staff following an old link see that an administrator can publish it again. Loss of the right to the report ends the approval (Part 2).
- Before it, the page says: "This can't take back a summary that somebody has already written or copied."
- Asym keeps every published version with its date and the person who published it, for as long as the ministry uses Asym (default). Then the order of deletion in Part 12 applies.
- "Use this version again" makes a new draft from an old one. It publishes nothing by itself, and approved labels are checked again.
- If two administrators work at once, the second one to publish reads who published in the meantime, and sees that version before going on. Nothing is overwritten without a word.

**16.** As a finance lead, I want to see how the page is set up, so that I can explain it to the board. [D2]

- Finance staff can read the published settings and their history. A finance role alone gives no right to change them.
- Only administrators change the settings. No setting, group or request gives this to an assistant (Part 3).
- Each change is kept with person, time, old value and new value, as long as the versions are kept (story 15).
- Other staff see the page and its standing list, and no settings.

### The support line

**17.** As an administrator, I want to decide whether missionary support appears as one amount, so that the board sees a fair picture without names. [D2]

- The three positions are "Off", "Staff only" and "Staff and assistants". The setup suggests "Staff only" (default). The suggestion alone opens nothing.
- "Off" works at the next request. The switch says that it cannot take back a summary that was already written.
- The line is one amount for each currency. It names no missionary, and neither the page nor an answer says how many missionaries or givers stand behind it.
- It is not split by missionary, team or region in the first version.
- While no such line is shown, the heading and the standing list make clear that support for missionaries is not part of the amounts.

**18.** As an administrator, I want to control how the line looks and when it appears, so that it fits our ministry. [D2]

- The ministry sets its name, initially "Missionary support, combined" (default), an explanation of its own of up to 300 characters (default), and its place among the lines.
- It sets the first month in which the line appears, and can leave out single finished months.
- Start without rounding unless testing shows a need (default). The ministry can round the support line to the nearest 100 or 1,000 currency units, ties upwards (default). Mark it as rounded and use that amount in the total and change too.
- It can ask for more givers, for more missionaries, and for a smaller share of one giver than half.
- Name and explanation go through the same check for people's names as a board label. Each change can be made as often as the ministry likes, by one administrator.

**19.** As a worker or a giver behind the line, I want a few things to hold at every ministry, so that a setting cannot expose me. [D2; ADR-0211; ADR-0240 §5; Phase 12; Phase 33]

- Gifts for protected workers are never in the line. A worker whose safety level nobody has reviewed counts as protected.
- The line stays hidden in a month and currency with fewer than five different givers or fewer than five different missionaries, or when one giver supplies half or more (default). Count as in story 5. A ministry can make these stricter and cannot switch them off.
- When the line is hidden for one of these reasons, nothing says so to anybody, administrators included.
- Asym's own description and the standing caution always stand beside the ministry's words. The ministry can add to them and cannot remove them.
- How the amount is worked out belongs to Phase 33's definition and is no setting. The setup shows these fixed points plainly, under "The same at every ministry".

**20.** As a giver, I want a new number for small groups to start with a new month, so that nobody learns something by switching it back and forth. [D2]

- A change of the smallest number of givers or missionaries, of the largest share of one giver, or of the rounding counts from the next calendar month on. Months before that keep the old values, also when they are opened again.
- The setup says it before saving: "This starts with the figures for January 2027. Earlier months stay as they are."
- The first setup fixes values for every earlier month. Restoring a version or publishing again never resets them.
- "Off", "Staff only" and a protected worker's status do not wait for a new month.

**21.** As an administrator, I want an assistant's total to leave the line out when the line isn't for assistants, so that nobody can work it out from the answer. [D2, D9]

- With "Staff only", the assistant gets no line and a total without it. The total is correct for the lines that it got.
- Recalculate the change, the largest change and any comparison without the line too. The answer gives no hint that the line exists. It carries the same standing list as the page.
- The chat inside Asym may show the line to staff who may see it. Asym puts that figure in itself, and it does not go to the AI company (Part 5).
- Approving an assistant never opens the line. Only the position "Staff and assistants" does.

### The plain summary without AI

**22.** As a staff member, I want a short written summary that I can copy, so that I can finish the board report without any AI. [D1, D8]

- "Copy plain summary" gives plain text: the month, each currency's total and its change, the largest change, one sentence for each line, the standing list, and when it was made.
- Asym writes it from fixed, checked sentences. No AI takes part, and it works for every ministry with AI off.
- By default it matches this person's view and follows the same rules for "No figure" and "Not compared".
- If the support line is "Staff only", the page says beside the button: "Missionary support is for staff only. Leave it out before you paste this into an AI app." A tick makes a new summary without that line, as in story 21 (default).
- After copying, the page says "Copied". If the browser refuses, it shows the text to select by hand.
- Check access and figures again before copying. If the page changed, show the new text for review first. While the page is waiting, stopped or failed, there is nothing to copy.

**23.** As a staff member, I want buttons for the questions I ask every month, so that I need no chat for them. [D8, D9]

- The page has three buttons (default), "What changed since October?" with the right month, "Which funds grew?" and "Which funds fell?".
- Each answers in fixed sentences, for the month and the lines on the page. If nothing can be compared, it says "These two months have no lines in common that can be compared."
- The answers need no AI account and send nothing out.
- This part adds no AI button of its own. When switched on, the chat of Part 5 opens beside the report.
- Before the chat opens, staff try the summary, these buttons and the chat on made-up figures. If the first two do the job, the founder hears that first.

**24.** As a staff member who uses an AI app that can't connect, I want to know which text is safe to paste, so that I don't paste names. [D8]

- Where Asym speaks about pasting, it names "Copy plain summary" on this page. For other periods it names **Summary** in Reports, in the view by fund.
- Asym warns that the older view uses stored names. Remove identifying details before pasting. Asym never suggests the views by missionary or giver, which can name a person.
- The older **Summary** button stays. It does not replace this page, and this page does not replace it.

### What an assistant gets from this page

**25.** As an owner of an assistant, I want it to read a month's giving and help me draft a summary, so that I don't type figures over. [D1, D3; ADR-0240]

- This is the first job for an outside assistant. It opens only after staff can use the page themselves, and it runs with made-up data first.
- The assistant asks for one month and gets that month beside the one before: labels, amounts, changes, currency, total, standing list, and the time when it was made. A script can ask through the same entry when its door opens (Part 4). The answer omits the average gift and the biggest fund's share.
- It gets the page exactly as its owner may see it, less the support line where that is not for assistants. It gets no names or records of givers or missionaries, no single gift and no stored fund name. Asym calls this "monthly totals, not records about people". A typed label can still name somebody.
- It can only read. Reading changes nothing, and drafting the text happens in the outside app.
- The draft that the app writes is not Asym's text. The person checks it against the page before saving or sharing it.

**26.** As an administrator, I want this reading to have its own narrow right, so that a yes to totals is a yes to nothing else. [D1; ADR-0240; Phase 12]

- The assistant reads through an entry of its own in the list of actions, with one right that opens only this page. It asks for that right by name. Never give it the general report right, which also opens a CSV download. The two accounting reports in the database do not supply this reading.
- The entry states its purpose, "monthly totals for an internal report". The app cannot name another one.
- Before anything leaves, Phase 12's rules on what may go to which company are checked. Publishing the page and approving a fund do not open it to an AI company.
- An approval never sets up the page. If an otherwise valid request reaches a page never published, the answer is "Monthly giving isn't set up at your ministry. Ruth can do that in Asym."
- No paying ministry uses this before Phase 45's limits are in place.
- Every successful read records the report, month, time and the identities in story 80. It records no conversation or figures.

**27.** As an owner of an assistant, I want it to be told what the figures don't cover, so that it doesn't call them all our giving. [D1, D2]

- Every monthly result carries the name of the total, the standing list and the time as fields of their own, and also in its short text.
- "No figure" is sent as a missing value with that word, never as 0 and never as "no".
- For a question that the page cannot answer, such as why a fund fell, the answer has nothing to offer, and says that the page shows how much was given and not why.
- Asym sends its fixed sentences with the answer. An outside app can still word them differently or leave them out. The page for outside AI apps says this.
- An empty month, a failed read and an unconfirmed month give the messages in story 11. A stopped page gives the message in story 12. No older answer replaces a missing one.

### What each team's AI apps may see

**28.** As an administrator, I want one line for each team, so that I can see in one place what outside AI apps may read. [D21; Phase 12]

- In the settings for AI, the part for outside AI apps has the heading "What may outside AI apps see?" (default). Asym's own AI has a part of its own (Part 6).
- Each team has one line with four steps: "Nothing", "Totals", "One giver" and "Lists". Each step includes the ones before it.
- Every team starts at "Nothing". A new team does too, and so does a line for people without a team.
- The teams are Phase 12's staff groups. Each line is a limit: it takes away and never gives, because the rights of Phase 12 only add up. There is no second system of rights. Until those groups exist, step 2 uses one line, "All staff", with "Nothing" and "Totals" only. When groups arrive, show administrators which assistants would lose access before replacing "All staff". Every group starts at "Nothing".
- Only administrators change the page. One administrator alone is enough. A lower step counts from the next request, and a higher one as story 33 says.
- Under "More choices" stand email and phone, whether to ask before a new app connects, and the daily number (default). Each change shows who saved it, when and the old and new settings.

**29.** As an administrator, I want to set one person or one app lower than the team, so that an exception doesn't need a new team. [D21]

- "Set one person differently" offers "Same as Donor care", with the right team name, and the steps up to the team's line. This exception is a limit too, and gives no right. "Set one app differently" offers "As each team", "Nothing", "At most totals" and "At most one giver" (default).
- Take the lowest of the team, person, app, approval, what the owner allowed and what they may see now. The team's line is the most that anybody in the team can have, so an exception can only lower it.
- If the team's line is later set below an exception, the lower line counts.
- For two or more teams use the lowest line (default). Show the resulting step for each person and app.
- Claude and ChatGPT start with "As each team". Later apps start at "Nothing" (default). An app known only by a typed-in ID gets at most totals (Part 2).

**30.** As an administrator, I want an app to see no more than its person, so that a setting on this page can't widen anybody's rights. [D21; ADR-0240; Phase 12]

- A step that nobody in the team can use in Asym cannot be chosen. The page says: "This team can't see givers in Asym, so its AI apps can't either."
- Whatever the line says, each answer is limited to what the owner may see in Asym at that moment.
- Each connection belongs to one Legal Entity. Gifts of another entity, or without one, are in no answer. Without a right for that entity nothing is listed, counted, added up or exported.
- A limit to one region or one fund belongs to the person's own rights and never to the app alone. A limit to a region comes with Phase 12's roles. A limit to a fund is noted for Phase 12 and is not planned there yet.
- An app that looks up givers or makes lists only reads. Changes are a separate matter (Part 3).
- Check rights, privacy and the rules for sending to that company before searching, adding, counting, paging, saving a copy, exporting, notifying, delivering or diagnosing a fault. Refuse a search on a closed field with a reason. Never drop the field and run a wider search.
- For confirmed monthly gifts, finance and administrators can see the giver in Asym. Other staff follow the giver export rule gift by gift. Protected people stay hidden from all. The extra exclusions in story 42 apply even to finance and administrators.

**31.** As an administrator, I want to try the settings as somebody else, so that I see the result before anybody uses it. [D21; Phase 12]

- "Try it" asks "Who asks" and "Which app", and shows the answers to three questions: a month's total, one giver, and a list. Under them stands the line that the history would get.
- It uses made-up givers and amounts (default). It asks no AI company, records no look-up and counts toward no number.
- It follows unsaved changes at once and labels the preview as saved or draft. A preview cannot bypass a lower limit for a person or an app.
- Use Phase 12's "view as" once available. Until then preview only the two steps of "All staff" on made-up data (default). No preview widens the administrator's own rights.

**32.** As an administrator, I want to be told plainly what leaves Asym before I open givers, so that I know the risk when I decide. [D21]

- Before opening givers for the first time, show which fields will leave and which companies will get them. Repeat the warning at every raise to "One giver" or "Lists" and when opening email and phone (default). Every change on this page needs a recent password, at most 10 minutes old (story 137).
- The text says: "What an AI company has received can't be taken back." and "A list of people who give to a mission also says what they believe."
- It says that Asym cannot see what else somebody has connected to their app, so a trick in an email or a web page could make the app pass something on. The limits make a leak smaller. They do not prevent it, and no page promises that they do.
- Beside the switch, warn that what an app sees may turn up in web searches. Recommend an account the ministry holds. Personal accounts may use data for learning. "Asym can't check which kind of account somebody uses." The ministry decides. Repeat the choice and warning before opening named givers. Before release the founder hears that D21 is read this way: personal accounts are allowed, with this warning.
- A setting never opens something that Asym adds later. A new kind of record needs a new yes.
- The two real apps are tested for what reaches a web search and whether a hidden order in outside text can move private data. Use made-up people only. Report what each app actually did.

**33.** As an administrator, I want one short question when somebody connects an app, so that I don't decide the same thing twice. [D3, D21]

- The question comes filled in from the team's line: who, which app, and what it may read. The administrator can choose less and never more than the line.
- If the team stands at "Nothing", the question says so. A yes then opens "Totals" for the team and approves this one person's app. Everybody else's app still needs a yes of its own (default).
- "One giver" and "Lists" are opened only on this page and never with such a question.
- Raising a line widens no connection by itself. "If you save this" names the assistants that could then read more, the administrator's save covers their approvals, and each owner allows the wider reading in Asym before the app gets it.
- The rest of asking, approving and stopping stands in Part 2.

**34.** As an administrator of a small office, I want to replace the question by a notice, so that I don't hold my colleagues up. [D21]

- "Ask Ruth before a new app connects", with the administrator's name or "an administrator" if several, is a switch that starts on.
- Switching it off needs a recent password (Part 2). With it off, nobody waits for approval to read. Administrators get a notice with the person, the app, what it may read and a way to stop it. The approval that comes about this way ends like any other under Part 2 (default).
- The team's line stays the most that such an app can have. At "Nothing" no app can connect to read giving with the switch off. Draft pages still need a separate yes.
- The daily number of givers and each person's own Stop hold either way, because the only administrator may be away.

**35.** As an administrator, I want to know how Gemini differs, so that I don't treat all apps alike. [D8, D21]

- Beside Gemini stands: "People at Google may read some chats".
- Gemini follows after Claude and ChatGPT, because its way of signing in needs more work (Part 4). It starts at "Nothing" for the whole ministry.
- Until the founder has said yes in so many words, Gemini's line offers only "Nothing" and "At most totals". No ministry can open named givers to it, and nothing more is promised.
- The founder is asked when Gemini has passed its own connection test, and again if Google changes its rule about people who read chats.
- After that yes, a verified Gemini app could get the same steps as the other apps, and each ministry would decide (proposal). A typed-in ID still has the limit in story 29.

**36.** As a staff member whose team is closed, I want my app to say so plainly, so that I know whom to ask. [D21] (default)

- At "Nothing", with no other access, the answer is "I have no access to Asym. Ruth can open it." It names an administrator who hears about requests, or else says "An administrator".
- At "Totals", a question about a giver gets "I can't look up givers." Below "Lists", a question about a list gets "I can't make lists of givers."
- With email and phone off, a question for them gets "I can't see phone numbers or email addresses. You'll find them in Asym."
- These answers depend only on access. Give the first one that applies, without looking for a giver. If there is no connection, show the reason in Asym. With draft access alone say "I can't read giving." A stopped key gets only the refusal in Part 4.

### One giver

**37.** As a fundraiser, I want to ask my own AI app what one giver has given, so that I am ready for a call in ten minutes. [D21]

- With the separate right for "One giver" or "Lists", the app can ask about one giver by name: "What has Grace Miller given this year?" It works in Claude and in ChatGPT's business plan first.
- The answer has this form: "I can see 4 gifts, 600 in total. The last one came on 12 December." The words "I can see" are the same for every giver.
- Without a period the answer covers the calendar year so far (default). Another period can be named.
- Each currency has its own total. When asked for the single gifts, the app gets date, amount, currency and state of each, newest first, 50 at a time (default).
- For a visible giver without a visible gift say "I can see 0 gifts", whatever the reason.

**38.** As a giver, I want only somebody who knows my full name to find me, so that nobody can browse the records with an AI app. [D21]

- Require the exact first and last name, or the full name of an organization. Capital letters, accents and extra spaces do not matter (default).
- A family name alone, a part of a name, a town, an amount or an email address finds nobody. A question that searches by such a field is refused with the reason, and the field is never quietly left out. "Everyone called Smith" is not possible.
- There is no "Did you mean", no similar name and no number of near hits.
- A question about two givers is two look-ups. Each one is checked, counted and recorded.
- After 20 unsuccessful name look-ups across all the person's apps in the last 24 hours, stop single look-ups until fewer than 20 remain (default). Every reason for finding nobody counts alike. Tell the owner when to try again.

**39.** As a fundraiser, I want to be asked which one I mean when two givers share a name, so that I don't mix them up on the phone. [D21]

- The app gets only "Which one?" with each town the owner may see. No street address goes out.
- At most five are offered (default). With more, the answer is "That name fits too many people. You'll find them in Asym."
- If two have the same town, or a town is missing, the answer sends the person to Asym and guesses nothing.
- Everybody who is offered counts toward the daily number and stands in the history, with "town" as the part that was shown (default).
- People who are closed are taken out before names are compared. If only one is left, there is no question.
- Recheck access and the choices when the person answers. If a choice changed, ask again from the start. If the choices exceed the remaining allowance, show no towns. Give the next time they fit or direct the person to Asym if they can never fit.

**40.** As a giver, I want an app to get only what I gave, so that the rest of my record stays in Asym. [D21; Phase 3]

- Besides the source details in story 2, give only the name as asked, town in "Which one?", number of visible gifts, amounts, dates and states. Email and phone come only with their own switch.
- Staff notes, messages, gift comments and street addresses are not opened yet. No tags, payment identifiers or reasons from a payment company go out.
- It holds no fund (default). Outside the monthly page, how to handle names typed into funds, accounts or designations is still open. Decide before sending any of them (#2898).
- Never report the last edit as "last contact". A recorded message alone cannot establish the last contact either.
- No free text goes out. An answer about an organization leaves out the people linked to it. A gift through a church never opens a member's identity or contact details, even in a list.

**41.** As an administrator, I want givers' email and phone to have a switch of their own, so that opening gifts doesn't open contact details. [D21]

- "Givers' email and phone" is one switch for the ministry. It starts off, and works only for people whose step is "One giver" or "Lists".
- When it is on, a single look-up can also give the email address and phone number that the owner may see in Asym, and only when the app asked for them.
- Lists never hold an email address or a phone number (default).
- The history names these parts by themselves, for example "gifts and phone number".

**42.** As a protected worker, an anonymous giver or somebody who asked to be kept out of AI, I want the app to find nothing, so that nobody learns that I am in Asym. [D13, D21; Phase 10; Phase 12]

- Every outside app excludes member care, protected workers, anonymous givers, people marked "Keep out of AI" and the other closed records in Part 6. A giver whose safety level nobody has reviewed stays out of look-ups, lists and counts (story 316). A starting value of "standard" is no review.
- Not opened yet to outside apps: staff notes and street addresses. The settings page says so in one sentence. Only when a ministry asks can the founder reconsider. Opening either needs that yes, a new step or switch, explicit permission for that kind of text to leave and a harder security test. What a ministry opens to its own AI inside Asym does not open here.
- Remove closed records before any search, list or count. Looking up a closed giver returns "I found nothing that I may show." It is the same answer, with the same waiting time, as for somebody who does not exist or whom the owner may not see.
- Remove anonymous gifts and gifts for protected workers before any search, list or count, even for finance. Use only the visible share of a split gift. Send no original amount, other share or hint of a gap.
- The mark applies at the next request. Only an administrator can remove it, and nobody can if the giver asked for it. It cannot take back what an AI company has already received, and the page that sets it says so.

**43.** As a finance lead, I want a payment to be called what it is, so that nobody thanks for money that never came. [Constraints P31; D21]

- Count each received gift once while it has a positive amount left (default). The detail shows the true state, including open, pending, failed, repeated, partly completed, refunded or partly refunded. A repeated request adds no gift.
- A refund lowers the total. Keep the gift and its state in the detail. Only gifts that still count determine the last date and membership of a list. A change must agree in Reports, assistants and any program allowed to read it.
- Reports and answers keep the states of gifts, payments, accounting, payroll and support balances apart. No single "paid" or "synced" covers them. A failed sign-in or an expired key is a connection problem, never an empty result.
- This part opens no support balance. The support line (story 17) adds up gifts. No page, summary or answer calls that support available, payable or paid. Phase 21 calls for one live balance per currency under the ministry's control. An assistant must never split it into provisional and confirmed balances.
- If Asym cannot read the gifts at that moment, the app gets "Asym couldn't answer. Try again." It never says "nothing" or "0" for a failure.

### Lists and numbers

**44.** As a fundraiser, I want to ask for a few useful lists, so that I can thank and call the right people. [D21]

- With the step "Lists" an app can ask for four fixed kinds and no other. There is no free search and no filter by amount, town, tag or note.
- Offer givers in a period, those who gave last year but not this year, first-time givers and monthly givers missing a payment. Story 45 defines them using visible gifts only.
- A period has a first and a last day and covers at most 12 months (default). "This year" and "last year" are calendar years in the ministry's time zone.
- More kinds follow when ministries ask for them. Each is a new entry that starts closed.
- Lists open last, after their own tests. A list does not authorize a mailing. Phase 32 keeps the saved selection rule separate from the exact people reviewed for one mailing (Part 9).
- For questions about many people inside Asym, AI may suggest search words. Asym alone searches permitted notes (story 302). Outside apps have no such search.

**45.** As a fundraiser, I want each kind of list to have an exact meaning, so that two people get the same names. [D21] (default)

- "Gave in a period": at least one visible gift was received in it.
- "Gave last year but not this year": at least one visible gift last year, and none this year so far.
- "First gift in a period": the first gift that the app may see falls in the period.
- "Monthly givers without a gift": a monthly gift brought at least one payment in the three months before the named month, and none in that finished month.
- Each heading speaks only of what can be seen, for example "Gave in 2025, no gift that I can see in 2026". No heading or line says that somebody has stopped giving.

**46.** As a giver, I want a list to hold little more than my name, so that it doesn't turn me into a number. [D21; Constraints P31]

- Each line holds the name and the date of the last visible gift (default). Amounts are not in a list. An app can ask for them one giver at a time.
- The order is by name (default) and never by amount. There is no score, rank, level or "top giver", and no text calls a giver worth more because of an amount.
- Show at most 50 names per page (default). Break ties by a stable internal number that stays in Asym. Each page says which part it is, for example "Names 1 to 50 of 120". A cut-off list says so and keeps its full number.
- A field must be marked for export and its kind allowed for that destination and purpose under Phase 3. Seeing it on a page is not enough. Phase 11 gives each custom field its readers, editors, sensitivity and export rule (include, omit or mask). No custom field is in these answers.

**47.** As a protected worker, I want no list to lead to me, so that two lists side by side don't give me away. [D21; Phase 12]

- Gifts for protected workers are taken out before anything is searched, counted or compared, by the same rule in every kind of list.
- A visible giver with a visible gift last year who gave only to a protected worker this year stays on "gave last year but not this year". Leaving them out would show the gap to anybody who compares two lists.
- Nobody can ask an app for the givers of one fund, one worker or one project (default).
- The sentence of story 48 stands on every list, whether something was taken out or not. So it gives nothing away.

**48.** As a giver, I want staff to check before they say that I stopped giving, so that I am not hurt by a wrong list. [D21]

- Every list ends with: "These are only the gifts I may see. Check before you tell anybody they've stopped giving."
- The sentence comes with every page of a list and also with a list that holds no name.
- An empty list starts with "I found nothing that I may show."
- For a failed list or count, give the failure in story 43. Send no names, count or partial page. Check access afresh for each next page.
- The test with real apps notes whether each app shows the sentence. If an app omits it in the test, lists stay closed for that app until it passes (default).

**49.** As a giver in a small group, I want numbers about a few people to be closed, so that a number can't point to me. [D21; Phase 12]

- With "Lists" an app can also ask how many givers a list holds, without the names (default). Fewer than five (default) gets "I found nothing that I may show."
- For a group total below the minimum, answer as if nothing was found. Use the ministry's higher minimum if set. For counts over several months use the strictest minimum in the period (default).
- A permitted list of names may show its length, even below the minimum. The total of one named giver is no group either. This rule protects totals only. It cannot hide small funds in individual gift records.
- No list or number gives a sum of money (default). A sum of all giving would uncover the small funds that the monthly page leaves out.

**50.** As an administrator, I want a daily number of givers for each person, so that no app can collect our whole list. [D21; Phase 12]

- Start at 50 different givers a day across a person's outside apps (default). Single look-ups and lists count together. The same giver counts once.
- A day means the last 24 hours (default).
- The ministry can set any number from 1 to 500 (default). Test 50 and 500 before release. The page says "Different givers a day, for each person".
- The number covers all requests together. Asking for page after page, for shorter periods or through a second app does not get around it.
- It holds even if the ministry opens every team at once.
- Check and count together before sending, even on simultaneous requests. Count each giver shown in the last 24 hours from their most recent appearance. A count without names uses no places (default).

**51.** As an owner of an assistant, I want to know when it has reached the number, so that I don't think that Asym is broken. [D21]

- At the number the app stops looking up new givers. It is told: "You've seen 50 different givers in 24 hours. The next one is possible on 3 December at 09:20." Use the actual number and the first time enough places will be free.
- I get a notice in Asym the first time this happens in 24 hours (default).
- Monthly totals go on. While at the limit, any single name not already shown gets the limit message before a search, even if nobody has that name. I can ask again about givers already shown (default).
- An administrator is told when one person reaches the number on three days within seven (default). The notice names the person and the app, and no giver.

**52.** As a fundraiser, I want to say yes in Asym when a list is longer than my number, so that a useful list isn't lost. [D21; ADR-0240 §6]

- If the list exceeds the daily number or would put the owner over it, the app gets no names, even on the first page. It is told "That's 23 givers, and you can see 20 a day. Say yes in Asym, then I'll show them." The numbers are the real ones. If part is used up, say how many places are left. Count only new givers against them.
- The list waits in my "Needs attention" for 24 hours (default). It shows the kind, period, people, count, app and AI company. Recheck who may be shown before the owner decides. My yes needs a password that I entered in the last 10 minutes.
- One yes covers this list on this connection for 24 hours (default). Recheck before each page. Compare the people with those reviewed, by identity. A new person needs a new yes even at the same length (default). Drop anyone no longer allowed.
- Even with a yes, allow at most 500 different givers across all apps in 24 hours (default). Check this first. For a longer list refuse without asking. Tell owners with export rights "That list is too long for an AI app. You can export it in Asym." Direct other owners to the People page.
- Only the owner can say yes, and a yes typed into the AI app counts for nothing.
- If earlier reads leave too little room under 500, give the next time the list could fit. No yes can override that limit. A yes for one list adds no places for other reads.
- The owner may decline. A refusal, expiry, lost right, lower line or stopped connection ends the request. Tell the owner and send nothing further. This is a read and takes none of the five places for waiting changes (Part 3).

**53.** As an administrator, I want files with many people's data to stay with a person, so that no assistant can take our records out. [ADR-0240 §6; Phase 3; Phase 21; Phase 29]

- No outside app and no assistant can start, approve or fetch an export. A person with export rights makes it in Asym, from a fixed selection they made. Even the smallest CSV needs the recent password check for exports. There is no "everything that matches" for files.
- The right to export is checked at each request and again at each download, and each download is recorded. An export that was refused cannot be had in smaller pieces.
- An export and a list for an app take their fields from the same list of what may leave. Internal, care and security fields and payment identifiers are never in it.
- Every CSV file goes through the one step that makes formulas in cells harmless.
- Export history keeps identifiers, time, field kinds, actual row count and sensitivity. It contains no personal details from the export.
- _Built by:_ the existing exports, under Phase 3's rules for fields. This phase adds only the refusal for assistants.

### Who looked

**54.** As an administrator, I want to see what went to which AI app, so that I can answer a giver who asks. [D21]

- Record each look-up and each page of a list with time, owner, assistant, app, connection, outcome, which givers were shown and which parts. Keep references and show names only after checking the reader's rights. A count alone records no giver.
- It reads in plain words: "Grace Miller and a list of 23 names went to Miriam's Claude."
- Save the entry before the answer leaves. If saving fails, send no data and ask the app to try again.
- A look-up that found nothing or was refused is kept with owner, app and time, without the name that was typed (default). Keep no chat words, question or content read (default).
- For a waiting list record the kind, decision and cause of ending. Delete the temporary selection as soon as the request or yes ends (default). Keep failures separate from completed reads.

**55.** As a fundraiser, I want to see on a giver's page that an AI app looked them up, so that I know what has already left Asym. [D21]

- The giver's page in Mission Control shows each look-up and each list that disclosed this giver, newest first: who, which app, which parts, when.
- Whoever may open that page can read it. The giver does not see it in the donor portal (default).
- In the history of all look-ups, an owner sees the lines of their own apps and an administrator sees everybody's. Nobody sees a line about a giver whom they may not open, and no count hints at one.
- When two records merge, move the entries to the remaining record. If history fails to load, offer a retry. Only a successful empty search says there are no matches.

**56.** As a giver, I want this history to end one day, so that Asym doesn't keep a list about me for good. [D21; Phase 10]

- Delete each private history entry automatically 24 months after the read (default), regardless of other records. A lawyer reviews the period and the founder decides before any real giver can be looked up. Part 2 sets the period for approvals and connections.
- When a giver is erased, remove their name and identifying links from the history. Keep the fact, who asked and when until the period ends (default).
- When an owner leaves, the lines stay, so that the ministry can still answer for them.
- At expiry delete the links to givers first, then the history entry (default). Remove expired entries from both views. If the ministry leaves first, follow the order in Part 12.
- Deleting a line in Asym deletes nothing at the AI company. The page says so.

### Fixed words on screens

Words marked "record" are fixed. The others are starting texts (default). Names, months and numbers are examples.

| Where                                | Words                                                                                                                                                                                                                                                                                                                                                                                        | Kind                       |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Page, only total                     | "Total of the funds shown"                                                                                                                                                                                                                                                                                                                                                                   | record                     |
| Page, under the heading              | "Giving to the funds shown. This isn't all giving."                                                                                                                                                                                                                                                                                                                                          | default                    |
| Page and every answer, standing list | "Always left out, whether or not there were any this month: funds that your ministry hasn't chosen for this page, amounts with too few givers or missionaries or too large a share from one giver, gifts that are kept private for somebody's safety, gifts without a fund or a Legal Entity on record, and money that hasn't arrived. Missionary support counts only where a line says so." | default                    |
| Page, no comparison                  | "No figure" and "Not compared"                                                                                                                                                                                                                                                                                                                                                               | default                    |
| Setup                                | "If you save this"                                                                                                                                                                                                                                                                                                                                                                           | record                     |
| Support line, positions              | "Off", "Staff only", "Staff and assistants"                                                                                                                                                                                                                                                                                                                                                  | record                     |
| Support line, Asym's description     | "One amount for the missionary support shown, without names."                                                                                                                                                                                                                                                                                                                                | default                    |
| Support line, standing caution       | "This can be lower than your books. We leave out any support that could put people at risk."                                                                                                                                                                                                                                                                                                 | default                    |
| Page, buttons                        | "Copy plain summary", "Use with my AI assistant" (Part 2)                                                                                                                                                                                                                                                                                                                                    | default, record            |
| Settings, heading                    | "What may outside AI apps see?" and "In Asym, every team starts at Nothing."                                                                                                                                                                                                                                                                                                                 | default                    |
| Settings, steps                      | "Nothing", "Totals", "One giver", "Lists"                                                                                                                                                                                                                                                                                                                                                    | record                     |
| Settings, exceptions                 | "Set one person differently", "Set one app differently", "More choices", "Try it"                                                                                                                                                                                                                                                                                                            | default, "Try it" record   |
| Settings, closed areas               | "Closed everywhere, to protect the people concerned: member care, protected workers, anonymous givers and anyone marked 'Keep out of AI'."                                                                                                                                                                                                                                                   | default                    |
| Settings, safety review              | "Until someone reviews a giver's safety level, outside apps can't find or count them."                                                                                                                                                                                                                                                                                                       | default                    |
| Settings, closed to outside apps     | "Not opened yet for outside apps such as Claude or ChatGPT: staff notes and street addresses."                                                                                                                                                                                                                                                                                               | default                    |
| Settings, beside Gemini              | "People at Google may read some chats"                                                                                                                                                                                                                                                                                                                                                       | default                    |
| One giver                            | "I can see 4 gifts, 600 in total. The last one came on 12 December."                                                                                                                                                                                                                                                                                                                         | "I can see 4 gifts" record |
| One giver, same name                 | "Which one?"                                                                                                                                                                                                                                                                                                                                                                                 | record                     |
| Every list                           | "These are only the gifts I may see. Check before you tell anybody they've stopped giving."                                                                                                                                                                                                                                                                                                  | record                     |
| Nothing found, closed, or too few    | "I found nothing that I may show."                                                                                                                                                                                                                                                                                                                                                           | default                    |
| History                              | "Grace Miller and a list of 23 names went to Miriam's Claude."                                                                                                                                                                                                                                                                                                                               | default                    |

### States and what changes them

| What                          | States                                                                                                                                                                                                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup of the page             | none → draft → published → switched off. A new draft can be made beside a published version, and publishing it replaces that version. A second Legal Entity stops a published page until Reports can tell the entities apart |
| Support line                  | "Off", "Staff only" or "Staff and assistants", changed by an administrator only. The small-group rule can hide it in one month and currency. That is no state, and nobody is told                                            |
| A list above the daily number | waiting → allowed → shown. Waiting or allowed → ended at the deadline or on a stop, refusal, lower line or lost right. A changed list with new names waits for a fresh yes                                                   |
| Daily number                  | free → reached → free again when fewer than the daily number remain in the last 24 hours                                                                                                                                     |

### Limits and starting values

| Value                                             | What it limits                                                           | Status                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------- |
| Last 13 finished months                           | Months that can be chosen on the page                                    | default                                                     |
| 5 different givers                                | Fund line, support line, numbers and totals, for each month and currency | default. The founder hears it before real figures are shown |
| 5 missionaries                                    | Support line                                                             | default, as above                                           |
| Half or more from one giver                       | Fund line and support line                                               | default, as above                                           |
| 5 to 50                                           | Smallest group that a ministry can choose                                | default for tests. The floor for real gifts needs a yes     |
| No rounding at first, then 100 or 1,000           | Support line                                                             | default                                                     |
| 300 characters                                    | The ministry's own explanation of the support line                       | default                                                     |
| 50 different givers a day                         | Each person, all outside apps, look-ups and lists together               | default, D21                                                |
| 1 to 500                                          | Daily number a ministry can set                                          | default. D21 suggests the upper limit                       |
| 500 in 24 hours                                   | What a person's apps can show also with a yes                            | default                                                     |
| 24 hours each                                     | Waiting for a yes, then using it                                         | default                                                     |
| Once in 24 hours                                  | Owner notice at the limit                                                | default                                                     |
| 10 minutes                                        | How old a password entry may be for a yes or for opening givers          | accepted                                                    |
| 20 names in 24 hours                              | Look-ups that found nothing, for each person                             | default                                                     |
| 5                                                 | People offered with "Which one?"                                         | default                                                     |
| 50                                                | Names or gifts on one page of an answer                                  | default                                                     |
| 12 months                                         | Longest period chosen for a list                                         | default                                                     |
| 3 prior months                                    | Monthly payment history for a missing gift                               | default                                                     |
| Calendar year so far                              | One giver, no period supplied                                            | default                                                     |
| 3 days within 7                                   | When an administrator hears that somebody keeps reaching the number      | default                                                     |
| Staff only                                        | Initial support line suggestion                                          | default                                                     |
| Missionary support, combined                      | Suggested name                                                           | default                                                     |
| 3                                                 | Buttons with fixed answers                                               | default                                                     |
| Until published, discarded or author loses access | Private setup draft                                                      | default                                                     |
| Nothing                                           | Each team and Gemini                                                     | settled, D21                                                |
| As each team                                      | Claude and ChatGPT                                                       | default                                                     |
| Off                                               | Email and phone                                                          | settled, D21                                                |
| On                                                | Ask before a new app connects                                            | settled, D21                                                |
| As long as the ministry uses Asym                 | Published versions of the setup, and its history of changes              | default                                                     |
| 24 months                                         | History of look-ups and lists                                            | default, on the lawyer's list                               |

### What this part does not do

- Part 2 handles approvals, connections and stops. Part 3 handles changes. The technical limits at the doors stand in Part 4.
- It gives no line for each missionary, no amount that includes protected workers, and no split by team or region. A ministry that turns the support line off still has the page.
- It opens no staff notes, messages, comments, files or street addresses to outside apps. These are not opened yet and need a new decision.
- It gives missionaries' and givers' own assistants nothing. They come later (Part 2).
- Missionary support is no longer an open question for the first job, so the job is not replaced by a count of gifts that wait for review.
- It builds no other report. Phase 33 does. Look-ups and lists need not hold back the first payment (proposal; Annex A, section 7).
