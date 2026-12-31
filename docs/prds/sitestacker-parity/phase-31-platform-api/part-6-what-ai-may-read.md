# Part 6: What AI may read, and the settings page for AI

This part says what the AI inside Asym may read, what always stays closed, how a ministry opens its staff notes, how givers are told and can say no, and what the settings page shows. It also holds the rules for every AI job in Asym.
No AI reading described here is live. No AI company gets anything from a ministry's records. Every person starts without a safety review, givers too. Staff notes have two levels, standard and Restricted, and the forms cannot set Restricted yet. No field marks a person "Keep out of AI". The privacy page for givers names no AI company.
The settings page opens together with the ministry's AI connection. Jobs that read a person's record open later, one by one. **No AI company is cleared for notes about health, so no job that reads staff notes or applications can run for any ministry today.** story 306 lists what must be there first. Building and testing with made-up records does not wait.
In this part, "staff notes" means what staff write about givers, churches and gifts, calls and visits included. "AI" means the AI inside Asym on the ministry's own account. Outside AI apps are named as such.
The connection, its limits and the chat are Part 5. Applications are Part 7. Jobs that staff write themselves are Part 8. What outside AI apps read about giving is Part 1.

### Which parts of Asym AI may touch

**283.** As a builder at Asymmetric.al, I want to answer three questions for each entry in the list of actions, so that one yes never stands for another. [D10, D11; ADR-0099; ADR-0240]

- The questions are: may an outside AI app use it, may Asym's own AI use it, and may its content go to an AI company. Each starts at no. They are the three of Decision 6's five that concern AI.
- A yes to the third question names one purpose, such as "Briefing on one giver", and the exact fields. A field that is not named is not sent.
- Each purpose is a use of its own with its own test. A new field needs a new answer. A new use of the ministry's AI account goes back to the founder first (Annex A, section 7).
- Only text that AI has to read may leave Asym. What Asym can look up or fill in, it does itself.
- The entry also says who may see the result (story 318).
- Before anything leaves, even for a summary, the server checks the current right through Phase 12's one permission service. It checks the person, record, purpose, consent and field rules. Phase 10's one check on what may leave Asym applies to every way out, including summaries and answers to outside apps. The strictest rule wins.
- Private code, operational records and evidence need an explicit rule from the ministry too. Without one they stay closed.

**284.** As an administrator, I want to see what AI may do in each area of Asym, so that I can explain it to my staff. [D11] (default)

- The table "Areas and today's answers" below belongs to this story. It is the starting point for each area. The answers are still open. The owner of each area settles its answer before release.
- Every area has an answer. "Not yet" and "closed" are answers.
- Each row separates three things: what AI reads and drafts, what it does by itself, and what it prepares for a person's decision. What it never does stands in stories 286 and 288, and in the row's words "Nothing" and "Closed".
- What "by itself" allows is an upper limit. Nothing in that column works in the first release of the chat, which changes nothing.

**285.** As a reviewer, I want each area to prove its answer before it counts as finished, so that nothing opens by accident. [D11, D13]

- Records and conversations start closed to AI in every ministry.
- Each area is tested once with AI on and once with AI off. For "not yet" and "closed" the test shows that nothing of the area reaches the stand-in for the AI company.
- Tests use made-up people only. They include a made-up note that mentions illness among ordinary notes, a note with an order in it and an empty record. No real care material goes into tests.
- A new area, a new kind of record and a new field start closed. Part 7 explains how the ministry's existing choice applies when applications arrive.

**286.** As a giver, I want the most private records closed to AI whatever a ministry chooses, so that I need not know its settings. [D10, D11, D13, D22, D23; Phases 10, 12, 38; ADR-0099; ADR-0240]

- Always closed under these settings are member care, help requests, Restricted notes, minors and notes about them, missionaries' private notes and check-ins, givers' own emails, form answers other than applications (story 292), files, protected workers, people without a reviewed safety level and everybody marked "Keep out of AI".
- No setting, own AI key, instruction, notice or good result opens one of these. They are closed to the chat, to Asym's own jobs and to jobs that staff wrote.
- The server excludes these before it prepares a request or answers an outside assistant. It excludes protected people's data from AI search indexes, error services and backups or copies outside the permitted region too.
- Applications and offers to volunteer follow the same list. An answer in them that is marked Restricted stays closed too (Part 7). Sorting requests for help on Asymmetric.al's own AI account is a separate use (Part 12).
- ADR-0240 allows an exception for protected workers after separate clearance with no storage by the AI company. This phase uses no such exception. Care and Support stay closed to assistants until explicitly cleared and opened.
- Phase 38 keeps sealed care notes for named case participants. Being an administrator gives no access. Ordinary records, timelines, searches, counts, staff pages, notifications and programs give no hint that a case exists.
- Care notes have left the shared pages (merged in December 2026, #2899). None may come back into a timeline that AI can read. Clinical and pastoral care content stays out of ordinary fields, emails, workflows, AI requests, test data, public previews, Web Studio and source control.
- A staff note that mentions illness can still pass the checks for ordinary notes. This is why story 298 applies. A care record never becomes an ordinary note.

**287.** As a builder at Asymmetric.al, I want the class of a field to decide whether it can be sent, so that a new screen cannot open it. [D10, D11, D13; Phases 3, 11, 12, 14; ADR-0211]

- Fields classed as internal, care or security never go to an AI company. Even a second approval cannot open locked payment processor or internal fields.
- Amounts, dates and how often somebody gives are financial fields. They may go for an approved purpose.
- For AI inside Asym, the fund of a gift, its status (including failure), street addresses, tags, gift credits, tribute records and matching-gift records are not sent. The list of a ministry's tags is not sent either, because a tag can name a group. Outside assistants follow Part 1.
- Staff notes open through a new kind of note with its own rule (story 305), without changing the care class.
- Phase 11 gives each field the ministry adds an answer for all 26 ways out, including AI, automation conditions, what a step receives and logs. A missing answer leaves the field out.
- Reasons for keeping access after a group ends stay out of AI, analysis and exports. Protected text about access reviews and decisions stays out of AI, analysis, ordinary exports, tasks, alerts, email, logs, live updates and search.

**288.** As a staff member, I want decisions about people and money to stay with people, so that AI is a help and not a judge. [D11, D23; Platform principles; ADR-0099; Phases 38, 41, 49]

- AI does not judge a relationship with a giver, also when that costs money in the short run.
- In every area only people change payment accounts, web addresses, who may do what and how far AI may go, and only people export many people's data.
- AI does not post in the books, close a period, or confirm an expense in place of the person who claims it. An AI result, an email, silence or a timer is no proof of an expense, and a card transaction is never created from an AI result or a file.
- AI never consents for a person, adds a person to a group, grants group rights or sends a message on its own. A fixed mailing uses Part 9.
- An authorized person decides each application, including offers to volunteer. They accept, accept with conditions, defer or decline (Part 7).
- The application holds only the permitted result or reference for a clinical assessment. Clinical notes stay out of applications, ordinary counts, email and workflow state. Private answers never become public web content.
- Being a spouse, coach, giver or supervisor opens no other application or private assessment.

**289.** As an administrator, I want to know what outside AI apps do not get, so that I do not confuse them with the AI inside Asym. [D10, D11, D13, D21, D23]

- Outside AI apps get no staff notes, messages, gift comments, street addresses or applications and nothing about a person marked "Keep out of AI". What this part opens is for the ministry's own AI inside Asym only.
- A setting for outside apps never opens a kind of record that is added later.
- The page for outside apps says that Asym cannot ensure story 331 there: an app can hold outside text, private records and a way to send at the same time.
- A sensitive text message opens nothing that was closed to an assistant.

**290.** As a staff member, I want to know why AI does not read my files, so that I do not wait for it. [D13; Phases 21, 29 and 40]

- Files, photos and attachments are closed to AI. The right to open a file never opens a search through its contents by AI. Suggestions for where a file belongs use no AI, text recognition, similarity search or search of the contents.
- Reading files with AI is not opened yet. It needs a purpose of its own, a rule for what may leave, a class for how private the content is, all fixed in Asym's code. Both text recognition and AI need proof of the source, what left Asym, how much was read and how long it is kept.
- When it opens, a person confirms each result in the record that owns it. AI never writes that record itself. An answer that rests on part of the files says so.
- An order inside a file, or in text read out of it, is data. It can call no tool and change no rule. Reading for one purpose builds no hidden index or collection for AI. Restricted files and care files stay closed then too.
- Phase 21 has a separate purpose for expense receipts. It checks the exact version and permitted fields before any image leaves. Taking details out after a company reads it is too late. This gives no access to other files.
- _Built by:_ Phases 29 and 40, under the rules here.

**291.** As an administrator, I want the first AI jobs to need nobody's record, so that my staff can start before the hard questions are settled. [D14, D19, D20]

- On the first paid day AI may help only with totals that hide small groups and texts about nobody, such as public web pages. Asym keeps the monthly figures inside (story 321).
- An AI step with staff's own words may then read a whole web page, and not only one block of it. A person checks each new text (Part 5).
- No AI step reads an application on that day.
- Afterwards jobs that staff write, including jobs that start by themselves, may read what the ministry has opened to its AI. No ministry is locked out of that for good.

**292.** As a giver, I want what I write to a ministry to stay with its people, so that I can write freely. [D11, D13]

- Givers' own emails and all answers outsiders type into forms other than applications stay closed to AI, including in automations. This is not opened yet. It needs a separate yes of the founder after a lawyer's view.
- At first an AI step reads no text directly from outsiders, apart from the applications covered below. A question box may be the first exception after that yes, with advance notice and a lawyer's review. (default)
- Applications and offers to volunteer have their own answer in Part 7.

### Staff notes

**293.** As an administrator, I want to choose which staff notes our AI may read, so that our ministry decides how far it goes. [D11, D13, D22, D23]

- The setting "What your AI may read" has three positions: "Nothing", "Only what staff tick" and "All staff notes".
- Every ministry starts with "Only what staff tick". That is a start and no limit.
- The setting counts for the chat, for Asym's own jobs and for jobs that staff wrote. For applications and offers to volunteer, "Like your other records" follows it. "Only Asym's tested helpers" excludes the chat and jobs that staff wrote. "Nothing" closes applications under either choice (Part 7).
- Jobs have switches of their own. "All staff notes" with every job set to run only when somebody asks is allowed.
- Within the setting, AI reads only notes that the person it works for may see, and only for jobs that are switched on.

**294.** As a staff member, I want to tick a note for AI, so that it learns only what I have chosen. [D11, D13]

- Under each eligible note stands one switch, "AI may read this". It starts off. Nothing is ticked beforehand, and a list to choose from shows the newest note first.
- At "Only what staff tick" no note leaves Asym unless somebody on staff has chosen that note.
- A tick counts for every AI job that the ministry has switched on, until somebody takes it away. The other checks still apply. The note shows who ticked it and when. Record each change of tick or mark with the person, time and old and new values.
- Everybody who may see a note and write notes can tick it or take the tick away, also when a colleague wrote it. (default)
- Staff read each note before ticking it. The switch carries one line: "Read the note first. It can mention an illness, or somebody who never agreed to this." (default)
- If assistants may save notes one day (Part 3), such a note carries "made by AI". It stays closed to other AI at every position until a staff member ticks it. (default)

**295.** As a staff member who writes a note, I want to keep one note from AI, so that my colleagues can read it and AI cannot. [D11]

- "Keep from AI" is a mark on one note. It stands in the note's menu at every position of the setting. (default)
- The mark wins over a tick and over "All staff notes". Setting it removes the tick and blocks another tick until the mark is removed. (default)
- It says nothing about who on staff may see the note, and it never becomes a rule for access.
- Everybody who may see the note can set the mark. Its writer or an administrator takes it off. (default)
- Asym checks it at the one place that calls an AI company, before anything is sent.

**296.** As a staff member, I want to mark a note Restricted while I write it, so that a private matter is closed from the first minute. [D11, D13]

- Both forms in which staff write notes offer "Restricted".
- A Restricted note is closed to AI at every position and for every asker, also for an administrator who may read it.
- A Restricted note cannot be ticked. Marking an open note Restricted removes its tick. If somebody loosens the note later, the switch "AI may read this" starts off again. (default)
- _Built by:_ This phase together with the owner of staff notes, Phase 9. (default)

**297.** As an administrator, I want to see what "All staff notes" opens before I choose it, so that I do not send years of remarks by accident. [D11, D13]

- Only an administrator can choose "All staff notes", or open all records of any other kind.
- Asym checks for a password or second factor within the last 10 minutes (story 137). (default)
- The page first shows how many eligible notes it opens, that nobody has to read them again, which AI company gets them, and that a note can mention an illness or somebody who never agreed.
- It covers what staff write about givers, churches and gifts, calls and visits included. The page says that notes nobody ticked are included, and names what stays closed (story 286). For applications it says what Part 7 asks.
- It says that what an AI company has received cannot be called back.
- The position cannot be chosen until the route is cleared for notes about health and a lawyer has checked the ministry's country. The page says what is missing (stories 298, 311).

**298.** As an administrator, I want to know whether our AI company may get staff notes, so that I do not break its rules. [D11, D13]

- Any note or application can mention health. Every job that reads either waits as a whole for written agreements that allow this. Check the account plan, the AI company and every company on the way to it.
- As read in December 2026, Vercel's terms forbid such details, and the agreement behind Claude's button does not provide for them. With these connections no staff note goes out, ticked or not, and the page says why.
- OpenRouter's terms due on 10 January 2027 are no clearance. Require all notices and consents, no storage, logging or temporary copies of answers there, and no search, plug-in or tool. Get a written answer on whether Asym's own functions count as tools (Part 5).
- A model whose terms leave out details about health, such as Jev, gets no staff notes, also when it is reached through the same connection. No model searches notes for sensitive words.
- Until a company is cleared, the setting can stand at "Only what staff tick" and staff can tick notes. The page says: "Nothing is sent yet. No AI company is cleared for staff notes." (default)

**299.** As an administrator who moves our ministry to Asym, I want to decide about old notes by category, so that AI can know our history without a surprise. [D11, D13; Phase 30]

- For each category the import shows a sample the reviewer may see and asks once: "Does this contain care, counselling, health or safeguarding information?" A yes leaves only "Sealed (care)" or "Leave behind".
- Only a category marked Staff gets a second question for an administrator. May AI read these? Without a yes the category stays closed. A category that nobody can place starts as Restricted and stays closed.
- At "Only what staff tick" a note of an opened category still needs its own tick. At "All staff notes" it needs no tick. Both positions still exclude closed notes. (default)
- An imported note in a closed category shows no switch. It says whether an administrator can open the category. (default)
- Asym does not close all older notes for good. AI at a new ministry would then know no history.
- _Built by:_ Phase 30 for the two questions, this phase for the setting.

**300.** As an administrator, I want to close a category of old notes later, so that a mistake at the move is not final. [D11, D13]

- The settings page lists only visible imported categories, each answer and the count of notes the viewer may see. With none, it says there are no categories to show. An administrator can close or open one at any time, only while it has the Staff tier.
- Closing stops further reading at once and follows story 304. It cannot call anything back, and the page says so.
- An imported note keeps its category for as long as the note exists. Without that, a category can be neither opened nor closed.
- _Built by:_ Phase 30 keeps the category on the note. The people who build the import have to be told.

**301.** As an administrator, I want the move itself to run without AI, so that no old record leaves while we sort it. [D11, D13; Phase 10; Phase 30]

- The whole import runs without AI, and the Data Tools pages have none. Source files, memos and categories never go to AI. Personal data stays inside the import even when matching columns.
- Sorting old notes by how private they are uses the ministry's answers for each category. It uses no AI, no small model and no search for words.
- Asym does not look for words that sound like health and does not claim that a filter makes free text safe. To find a private note with a model, the note would have to be sent first.
- _Built by:_ Phase 30.

**302.** As a staff member, I want AI to read the notes of one giver at a time, so that a question about one person never becomes a search through everybody. [D11, D13, D22]

- One request holds the notes of one giver or church.
- Send at most ten notes, newest first. If more notes are open, the page says how many are left and offers to read the next ones. (default)
- A question across all notes, such as who has somebody ill in the family, is not offered. For a question about many people AI may suggest words, and Asym searches its own fields (Part 5). Part 1 covers outside apps.
- A job that staff wrote may go through givers one after the other and give its owner a list. After the first run it reads only new or changed notes in the agreed period (Part 8).

**303.** As a giver, I want an AI company to get as little about my giving as the work needs, so that my gifts do not name me. [D10, D11, D13]

- For a "Briefing on one giver" the AI company may get how much, how often and since when somebody gives. It may also read the notes allowed under story 293. The same purpose covers a church.
- For a simple look-up Asym shows the answer itself. No giving history or note goes to the AI company.
- The giving facts carry no name, fund, place, record number or other identifying field. A code stands in for the name. Asym puts name and fund into the finished text.
- No gift status goes with it, even through a date that would show a failure. A name or place written inside an open note can still go with the note (story 316).
- Asym does not call this anonymous. An unusual gift, or the history of a small church, can still point to somebody. The page says so where an administrator opens the purpose. (default)

**304.** As an administrator, I want closing to reach copies and running work, so that closed notes do not live on in a draft. [D13, D22]

- Closing notes stops waiting reads and running jobs that use them, throws away the waiting drafts and summaries made from them, and throws away results that come in late. This holds for the setting, a category, a single note and a person.
- Discard a draft or result when a source note changes or becomes Restricted, or when the owner leaves. Hide copies at once. If deletion fails, keep them hidden and show the owner of the repair what still waits.
- Moving from "All staff notes" to "Only what staff tick" stops the reading of notes without a tick at once.
- Asym checks the marks, setting, rights and note versions right before sending and again before saving a result. A changed version makes a late result unusable.
- The page says: "What your AI company has already received can't be called back."

**305.** As a builder at Asymmetric.al, I want staff notes for AI to be a kind of their own, so that opening them opens no export. [D11, D13; Phase 3; ADR-0211]

- Staff notes that may go to an AI company get their own class with one allowed way out: a named AI purpose inside Asym.
- Every ordinary export still leaves staff notes out.
- First the founder accepts the new kind of note in a dated change to Phase 3 A6. Then a second person who runs the platform approves its export rule (Annex B).
- Today's staff notes have no class of their own. The older note fields on givers and gifts stay in the care class. No approval opens them.

**306.** As a reviewer, I want one list of what must be there before the first real note goes out, so that a good test with made-up notes is not taken for permission. [D11, D13; Phase 12; ADR-0211; #687]

- The dated changes to Phase 3 A6 and Phase 30, story 143, under D13. The new kind of note with its own export rule. The approval by a second person who runs the platform.
- Phase 12's test with two real apps, made-up people and texts with hidden orders has passed. It also comes before any other AI work on information about a person, such as giving facts without notes. One protected worker who gets out stops the release.
- The written agreements and answers in story 298 are in place. Phase 10's checks and the mark in story 312 work.
- A lawyer has looked at the whole arrangement, and has settled for each country what its law asks.
- The ministry has published the text for its privacy page.
- Asym refuses to send a real note while one of these is missing, and the settings page names what is missing. (default)

**307.** As a staff member, I want a promise to a giver to have a place of its own, so that nobody has to find it in a note or send it to an AI. [D13]

- A promise has a date and a person, for example "call before the next letter". It stands outside the notes and covers every giver.
- Asym checks open promises before anybody writes to the giver, with AI on or off. This check sends nothing to an AI company.
- It helps with new promises. A promise that sits in an old note has to be entered by a person.
- _Built by:_ Phase 27 for the partnerships it covers. No accepted text names an owner for all other givers. Phase 9 is the starting choice. (default)

### Givers are told, and can say no

**308.** As a giver, I want to read that the ministry's AI may read about me, so that I can decide what I think of it. [D11, D13]

- Asym gives each ministry a text for its privacy page. It names the AI company, what may be read and why, and how to say no. It follows the setting. At "Nothing" it describes no reading of records.
- The starting text stands under "Fixed words on screens". A lawyer has read it before a ministry uses it. The ministry may change it. (default)
- The settings page shows whether the text is published. Until it covers the active company and purpose, no job may read a person's record. This also stops waiting work if the text changes. (default)
- Nobody asks givers for a yes beforehand. Story 311 holds the exception.
- The text names the AI company also while the ministry has opened no record, because staff can type somebody's details into the chat.

**309.** As a giver, I want to say no without giving a reason, so that our contact stays between people. [D13, D21]

- The text names an address and a phone number of the ministry. A staff member who may change the record sets "Keep out of AI" and chooses "They asked for it". Anyone else who hears the no takes it straight to someone who can record it. (default)
- From the moment the mark is set nothing of the record goes out, and story 304 clears what waits.
- The no changes nothing about gifts, receipts, news or how the ministry treats the giver.
- Givers cannot set the mark themselves in the donor portal yet. (default)
- From the first ministry on, Asym counts how often staff tick notes, how many ministries open all staff notes and how many givers ask to be kept out. It keeps no names in these counts.

**310.** As a giver, I want an answer when I ask what went to an AI company, so that I do not have to trust a general sentence. [D13]

- For one person an administrator with access to the history can open a list of what went out within their rights: the day, the purpose, the AI company, which kinds of giving facts and which notes went, and how long the company said it keeps text.
- The list holds no text of a note, a question or an answer. An empty list says there is no use to show for this period. Distinguish a request that never left, one that reached the company and one whose delivery is unknown.
- The list says what it cannot show: words that staff typed into the chat, and a person who is only named in somebody else's note.
- From the same list an administrator can delete what AI made from this giver's notes and is still in Asym. The page says that this does not reach the AI company, and names where to ask there. (default)
- An entry stays 24 months. When a giver is erased, their name leaves the list and the fact of the use stays. (default)

**311.** As an administrator in a country with stricter law, I want Asym to follow it before our wish, so that our setting does not break the law. [D11, D13]

- Where the law asks for a yes beforehand, the law wins, for givers and for applicants.
- A lawyer settles for each country whether new notes stay closed, or people are told or asked first. Until a country is settled, no real staff note of a ministry there, or about a person there, goes out. (default)
- Where a yes is needed, staff record who agreed, when and how. A giver cannot agree for somebody named in a note. If a required notice or consent cannot be confirmed, the note or record stays closed. An unknown country counts as the ministry's own. (default)
- Asym says what it knows. It is not the ministry's lawyer.

### Keep out of AI

**312.** As a staff member, I want to keep a person out of AI with one mark, so that nobody has to look after each note. [D11, D13, D21]

- The mark is called "Keep out of AI" and stands on the person's record. Every staff member who may change the record can set it.
- It asks one question: "They asked for it" or "Our choice". Before saving, the first answer says that nobody can take the mark off later. (default)
- The record shows the mark, who set it, when, and which answer was given. A later request from the person replaces "Our choice" at once. The reverse is refused. No reason in words is asked for.
- Confirm a stop only after saving the mark. If the save fails, say it has not taken effect and offer another try. If unsure, check the record first. (default)
- _Built by:_ this phase, by the rules of Phase 10 and with the owner of the record. The mark must exist before any AI, inside or outside, reads a person's record.

**313.** As a giver who asked to be kept out, I want to know what the mark covers, so that I am not promised too much. [D11, D13, D21]

- Nothing of the person's record goes to an AI company: no giving facts, no notes, no application.
- No note that is linked to the person goes out, also when it is linked to somebody else as well.
- The mark counts for the chat, for every AI job, for jobs that staff wrote and for outside AI apps. Check it at the doors for outside apps and again at the one place that calls an AI company.
- It cannot cover a person who is only named in the text of somebody else's note. Asym cannot reliably match a name in prose to a record. The form for the mark says so. (default)

**314.** As a giver, I want my no to hold, so that a new colleague cannot undo it. [D13, D21]

- Only an administrator with the right to lift the mark can take it off, and only when the answer was "Our choice". The change is recorded.
- When the giver asked for it, nobody can take it off, also not an administrator.
- If a giver changes their mind, Asym has no way back yet. A way for the giver's own new yes is not opened yet. (default)
- Taking the mark off starts no job for the past.

**315.** As an administrator, I want the strictest mark to win when records belong together, so that a merge does not bring somebody back. [D13]

- One record can stand for a couple, a family or a church. If one linked person carries the mark, the whole record and its notes stay out.
- The mark, and the answer "They asked for it", survive merging. After a split every new record carries them.
- The strictest mark also counts between a person's safety level, a Restricted note and "Keep from AI".
- A merge that brings a mark throws away waiting AI texts of both records.

**316.** As a worker in a dangerous place, I want a missing safety level to count as closed, so that a forgotten review does not send my name to a company. [D10, D13; Phase 10]

- Only a reviewed standard level can pass this check for any AI, inside or outside. Today's starting value "standard" is no review. Until the founder agrees to the group review, every unreviewed person stays closed (Annex A, section 7).
- Protected workers, their records and notes linked to them stay closed. An anonymous gift starts no AI job and goes into none.
- Phase 10 would offer one review for many people before giver look-ups open. It waits for the founder's yes. (proposal)
- Review current and former workers, anyone linked to one and all minors individually. Do the same for anyone with an address in or a link to a country on the ministry's list of dangerous countries. Minors stay closed even after review. (default)
- After the founder's yes, a person with the right to review safety levels can confirm the rest together. Show the count first. Save the count, reviewer's name and time with the confirmation. A failed save covers nobody. The confirmation never lowers a level or replaces an individual decision. (proposal)
- A later addition counts under that confirmation only if none of those signs applies. Check again whenever a sign changes or the ministry updates its list. A new sign ends group coverage at once. The person waits for individual review. (proposal)
- People with the right to review safety levels see how many records are closed for want of a review, and a link to the review. Nobody else learns the number. (default)
- A note about an ordinary giver can still mention a protected worker. Asym takes out the names it knows. It does not promise to catch each one.

### What the AI has not read

**317.** As a staff member, I want to know how many notes AI has not read, so that I do not take its summary for the whole story. [D11, D13; Phase 30]

- Every briefing, summary, piece of advice and prepared letter says how many notes AI has not read, for example "AI hasn't read 12 notes." One click shows them.
- The number counts only notes that the reader may see, separately for each text. The letter counts every visible note as unread, even when the advice used some. Asym never says or hints that there are others.
- For a note that the reader may see, the list gives the reason: not ticked, kept from AI, Restricted, closed category, or not reached yet. (default)
- On a record the reader can open, when the whole record is closed to AI or holds nothing to read, one sentence stands for every reason: "There is no AI summary for this record. You can read the record here." It is the same for a protected worker, a marked person and a record without notes. Story 328 covers the ministry's setting and the AI company. (default)

**318.** As a staff member who wrote a note, I want a summary to be as private as its sources, so that AI does not carry my note to somebody else. [D11, D13]

- Every summary or piece of advice made from notes links each point to its note. Only staff who may see all its sources may see it.
- Asym checks this again each time it is opened, copied or sent on.
- The text carries the strictest mark of all notes behind it. It counts as note text for the next AI job.
- A person who may not see it gets no hint that it exists.

**319.** As a staff member, I want a briefing that keeps facts and guesses apart, so that I go into a call without a false idea. [D11, D13; Platform principles; Phase 27]

- The briefing without AI from Phase 27 comes first and is complete by itself. AI adds what stands in the open notes, such as a promise, and sums up a long history.
- Every AI text about a giver keeps recorded facts apart from guesses.
- The briefing always says that it may be incomplete.
- It never concludes from missing notes that somebody was neglected, and never says why somebody gives less.
- Opening the ordinary briefing sends nothing. AI starts when a staff member asks for it. If AI is off, stopped or fails, the briefing without AI stays.
- _Built by:_ Phase 27 for the ordinary briefing. This phase supplies the chat entry and connection. Phase 40 owns wider drafting help.

**320.** As a giver, I want a letter from the ministry to be free of what staff noted about me, so that a private matter does not come back to me in print. [D13, D14]

- Advice for staff and the letter are two separate texts, made in two separate requests. The request for the letter gets the gift alone: how much and when. It never gets a note or the advice.
- The advice stands above, under "Only for staff", and links to its notes. It is never put into the letter.
- Asym puts in the name and the fund. Above the letter stands how many notes AI has not read.
- A person reads and presses Send for every letter that AI wrote anew for one giver. No setting changes that.
- AI prepares a letter only for a gift that needs its own words. The ordinary thank-you is a fixed text without AI (Part 8).
- _Built by:_ Phase 40, with the rules and the connection from this phase.

**321.** As a finance lead, I want every figure in an AI text to come from Asym, so that I never have to check a sum that a model made up. [D8, D9, D11; Phase 49]

- AI never writes a figure or a total. Asym puts each one in, with its meaning, its date and a link to its source.
- Asym sends none of the figures of the monthly giving page to an AI company. For questions about that page only what staff type, Asym's own fixed instructions and the board labels that an administrator ticked for AI (story 4) are sent. This is about AI inside Asym. A staff member's approved outside app gets the totals that Part 1 allows.
- A line that is kept for staff only never goes to an AI company.
- Names of givers, dates and figures from an earlier answer are not sent again, also not for "make that shorter".
- When AI explains the ministry's own books, each number comes from a named figure there.

### The settings page for AI

**322.** As an administrator, I want one page for everything that AI may read, so that no second switch hides somewhere else. [D11, D21, D22, D23; ADR-0099]

- The page is "AI features" under "Settings". Its two parts stand apart: "Asym's own AI" and "Outside AI apps". No single switch covers both.
- The first part says that this AI runs on the ministry's own AI account. It shows the main switch, "What your AI may read", the exceptions below it and the jobs with their switches.
- The second part leads to the team lines of Part 1. Every team starts at "Nothing", and staff notes never appear there.
- A kind of record gets a line of its own only when it can differ from the main setting. "Applications" is the first (Part 7).
- Only administrators with the right for that decision can change a setting. Staff can read the rules. Names, counts, history and costs show only within the reader's rights (Part 5). (default)

**323.** As an administrator, I want each line to say what holds right now, so that I need not work it out from several switches. [D8, D9, D13, D23]

- Each line shows the choice, what it covers, how many visible records it opens, who set it and when. A start value says "Set by Asym at the start. Nobody at your ministry has changed it."
- One sentence begins with "Right now:" and says what truly happens, for example "Right now: nothing is sent. No AI company is cleared for staff notes." (default)
- It names the AI company, the route, and for how long the company keeps text to catch misuse. A request for no storage is not shown as "nothing is kept".
- Below stands the list "Always closed" from story 286.

**324.** As an administrator, I want to see the result before I change a line and to take it back, so that a slip does no harm. [D13, D23]

- After a new choice the page shows "What will happen" with numbers and names, for example which jobs stop and whose they are. The old choice counts until the new one is saved.
- One button carries the result in its name. Beside it stands "Keep as it is". There is no extra warning box. (default)
- Closing takes no more steps than opening. While saving, show that the change is waiting. If it fails, keep the old choice and offer another try. If the result is unknown, check the saved choice before retrying. (default)
- After a successful save the page says "Done" and offers "Undo" until the administrator leaves it. Undo puts the setting back. It brings back no deleted text and calls nothing back from an AI company. (default)
- Undo checks the same rights and conditions as a new choice. If another change came first, show the current choice and who changed it. Never overwrite it. (default)
- Tell the other administrators of every change and tell owners when their jobs stop. Show waiting and failed notices separately. A late notice never delays a stop. Reopening notes does not restart a stopped job. The owner gives a fresh yes. Part 7 covers Undo for applications.

**325.** As an administrator, I want to know which changes Asym only tells me and which it asks me, so that an old yes is not stretched. [D12, D13, D14, D23]

- A new yes of an administrator is needed when another AI company gets the texts, also when it is reached through the same connection, and when a paid service on Asym's own AI would read records.
- Until that yes, nothing goes to the new company. "All staff notes" falls back to "Only what staff tick", and the ticks stay. (default)
- A new kind of record starts closed and needs a yes. Applications are the one exception: the ministry is told that its setting covers them from the day they are set up, and is not asked again. An existing job needs its owner to add applications and check the preview first (Part 7).
- If the company, or its rules on using or keeping text, change, the page and the places where staff send text say so again.

**326.** As an administrator, I want one switch for all AI in Asym, so that I can start with something useful and stop everything at once. [D11, D13, D14]

- The main switch starts off. An administrator turns AI on for all staff, each within their own rights. It works only when a connection, a monthly limit and the starting set of jobs are shown on the same page. Connecting an account alone starts nothing.
- The exact starting set is still open. Choose from jobs that have passed their tests, need nobody's record and run only when somebody asks. The first is the chat on the monthly giving page. The page names each job, and each can be left out before the switch is pressed. (default)
- So a small ministry does not have to open each job by itself. A job that starts by itself is never in the set. An administrator opens that use by name. Staff start their own jobs under Part 8. (default)
- "Close everything to AI" stops every job and the chat at once, takes one press and keeps the settings. Each job and each helper has its own switch. A stop cancels waiting work and discards late answers. Restarting sends no backlog. Outside AI apps keep their own controls.
- "Nothing" under "What your AI may read" is different. It stops everything that reads a record. The chat on monthly totals and help with web pages go on. (default)

**327.** As an administrator, I want our choices to survive changes at Asym, so that only we open our records. [D13]

- The setting for staff notes survives updates of Asym and a change of the ministry's plan.
- Only an administrator can loosen the ministry's setting for notes. An update, a new plan, a support person, an AI or a program cannot.
- The history shows every change of a line, a category or a job: person, time, old and new value. Administrators can read it.
- After a restore of a backup no job that reads records starts before an administrator has confirmed the setting and the marks set since the backup (Part 12). (default)

**328.** As a staff member, I want to learn at a closed door who can open it, so that I do not search the settings. [D13, D22] (default)

- Where a staff member asks for work that reads notes and the ministry's setting is "Nothing", the page says: "Your ministry hasn't opened staff notes to its AI. An administrator can open them under 'What your AI may read'."
- The job cannot go on, and nothing is sent. The page names the way to do the work by hand.
- If the AI company is the reason, the page says that instead, with the sentence of story 298.
- Closed records of story 286 are not listed one by one. With no connection, no budget left or a paused job, give the actual reason and who can act (Part 5).

### Rules for every AI job in Asym

**329.** As a builder at Asymmetric.al, I want each AI job to have fixed things that it reads, so that a job cannot reach for more. [D10, D20; ADR-0099]

- A job has a name, one purpose, the entries it may read, a fixed form of its result, a payer, a limit and a set of tests. A missing answer keeps it off.
- Asym limits what the job reads, for its own jobs and for jobs that staff write. An instruction in words cannot widen it.
- Restricted texts are left out before the instruction is read.
- Small and large models follow the same rules. Each offered model passes the shared tests for this job before use and before any change of model (Testing Decisions).

**330.** As a builder at Asymmetric.al, I want choosing a look-up and reading a text to be separate requests, so that a trick in a text cannot fetch another record. [D10, D13]

- The AI that picks a look-up gets the question and the list of look-ups. It never sees a record, a count or a result.
- The AI that reads text has no tools. It cannot look anything up and cannot send anything.
- A result made from notes goes to staff only.
- When staff ask about a person, a code stands in for the name.

**331.** As a giver, I want no AI job to hold three things at once, so that a hidden order in a text cannot carry my record outside. [D11, D13, D21]

- The three things are: text from outsiders, private records, and a way out by itself. No AI job inside Asym has all three.
- Every staff note carries "came from outside" because staff paste emails into notes. So a job that reads notes has no way out.
- Check the whole chain of automations before switching on and before each run. Asym refuses a chain that joins the three and names the step.
- An order inside a text changes nothing. It grants no right, overrides no rule and starts no action or message.
- Mark outside content in the data itself as "came from outside". This includes incoming email and text messages, Support conversations, giver notes, public forms, receipts, files, imported rows and company directory data. Keep it apart from instructions.

**332.** As a staff member, I want AI answers as plain text, so that opening one cannot load anything from outside. [D11; Phase 28]

- An AI answer never loads a picture or a link from another address.
- Asym takes plain text only. Links, HTML, code and fields for personal data in an answer are left out.
- Links to Asym's own records are made by Asym and not by the AI.

**333.** As an administrator, I want to switch on jobs that start by themselves one by one, so that work is ready in the morning without a flood. [D11, D13, D14, D22]

- AI starts by itself only as a named job that the ministry has switched on. Each ministry chooses its own. Such a job may read records that nobody has opened that day, within stories 286 and 293.
- Each job has an owner on staff. A job running while nobody is signed in has its own identity and permission. The owner can withdraw it at once. Check it against the owner's current rights at every run and every read.
- Stop at once on withdrawal, loss of a required right or closure of the source. Tell the owner and an administrator. When the owner leaves the job ends. No return restores that permission (Part 8).
- A job about gifts starts only with new gifts from the day it is switched on. It never starts for an imported, reversed or earlier gift.
- Before it is switched on, the page says how many texts are likely and what they cost.
- For a new gift that needs its own words the job prepares a letter by the next working morning, even before staff open the record. It waits for a person. A stop or failure leaves the work with staff.
- Delete an unused draft after 14 days from preparation unless its own rule ends it sooner. (default)
- _Built by:_ Phase 40 for Asym's own jobs, Phase 34 for jobs in automations.

**334.** As an administrator, I want each request to go to one named company that promised not to learn from it, so that I know who has our texts. [D8, D9, D13; ADR-0099]

- The company must state that it does not learn from the text. Where it gives no such promise, Asym sends nothing and says so.
- Some companies keep text for a time to catch misuse. The page says for how long. For notes and applications the stricter rule in story 298 applies.
- Asym never changes by itself to another AI company, and never between the ministry's key and one of its own.
- In the chat, Asym never sends a failed request again by itself. Outside the chat, only a passing fault with proof of no answer and no cost permits another try (Implementation Decision 49).
- An empty or broken answer fails. "Not sure" goes to a person. For "unknown", keep the cost set aside and check the original request. Send nothing again while it is unclear (Part 5).

**335.** As a finance lead, I want prepared texts to count against our limits too, so that quiet work cannot run up a bill. [D11, D13; ADR-0099; ADR-0244]

- The one place that calls AI companies keeps the budget. Each job's limit sits inside the limit for its kind of help, which sits inside the ministry's monthly limit (Part 5). Part 8 sets daily limits on people for automatic jobs.
- Texts that a job prepares count, also when nobody uses them.
- At a limit pause the affected jobs. Name the limit and when work can resume. The work goes on by hand.
- The ministry's email allowance is separate. Phase 45 links it to later billing.

**336.** As a reviewer, I want one record for each use of AI, so that I can see what happened without reading private words. [D10, D11, D13]

- This phase owns one form for the record of a complete run, for all areas. (default)
- It holds the job, its version, the person or owner, the time, the AI company and model, which records and which versions of which notes were sent, the outcome and the cost. It never holds the content, and there is no store of questions or of refused suggestions, and no analysis of the texts.
- Asym starts the record before it sends. If it cannot be written, nothing is sent. Record each request separately within the run and add its outcome and cost as they become known.
- For each text, link its sources and its request. Before AI changes anything, and whenever it prepares work, the history names both the person and the AI.
- Keeping another copy of AI's words if ministries ask is still open. For now, keep no copy in the history. Drafts and suggestions follow their own deletion rules.

**337.** As a staff member, I want AI suggestions to look the same everywhere, so that I always know what is mine and what is a suggestion. [D11; Phase 22; Phase 28]

- This phase owns one shared way to show a suggestion, and every area uses it. (default)
- A suggestion stands beside the text and outside the draft. It carries "Made by AI" and changes nothing until a person takes it over. That goes through one interface of Asym's own, so that no rule depends on the editor in use.
- Before the writing help sends anything it shows "What AI will use". For a job that staff wrote, the owner sees the exact text and a real example as it would leave, before the first call (Part 8).
- The marks "came from outside" and "made by AI" stay together where both apply, even when saved, tagged or passed on. Only a person's decision about that person or page clears them for that decision. An approved fixed text sent unchanged loses only "made by AI" (Part 8).

**338.** As a staff member, I want a warning before I send private words by typing them, so that I know what the company can see. [D10, D11]

- The AI company sees what staff type. Asym takes out names that it recognizes and never says why a name was taken out.
- The line beside the box says that Asym cannot catch every name, place or story.
- Asym stops text copied from a staff note. The proposed check compares sentences with the ministry's notes inside Asym. Test it before use. (default)
- It then says: "This looks like a staff note. It was not sent." (default)
- It cannot stop a story that somebody tells in their own words. No text on a page may claim that it can.
- Keys, full sign-in statements, sign-in messages and private messages stay out of AI requests and the search across Asym.

**339.** As a missionary or web editor, I want the writing help in my editor to keep its narrow rules, so that this part does not loosen them. [Phase 22; Phase 28; ADR-0133; D19]

- The help for ministry pages and for missionaries' newsletters is off until it is switched on, works on the selected text, field or block, uses only named sources and only suggests. The call runs on Asym's server, sends as little as possible, has no tools and no search, and cannot write to a page.
- For a page choose one field, block or selection from one saved working version, and one action from a short list that is fixed in Asym's code and begins with "Start from guided answers". The only instruction in the writer's own words is one short line under "More". For a newsletter there is no general question box. Save the selection first. A save that is waiting, failed or in conflict sends nothing older. Only the selected text goes out with Asym's own instructions: no recipients, gifts, care records, files, mailbox, earlier letters or learned writing history. The button says that the text goes to the ministry's AI company.
- For newsletters, text sent stays in Asym at most one hour. A newsletter suggestion can be read for at most 24 hours, only by the person who asked, and is deleted within one hour after that. Suggestions for pages are stored encrypted. They are gone after 24 hours at the latest, and sooner when they are used, discarded, outdated or withdrawn.
- Beside a translation stands: "Check this translation. AI translation can make mistakes or miss context. Review this English draft carefully before using it." It opens to what to check: names, dates, numbers, quotations, Scripture, ministry terms, relationships and cultural meaning, and says "This is not a certified translation." The main button is "Use English draft". Translation names a tested pair of languages, asks the writer to confirm a guessed language, and does not also rewrite, shorten or add facts.
- An accepted suggestion of this help carries no public sign that AI took part. This help does not write whole pages. New text for an existing page is the separate job in Part 5.
- _Built by:_ Phase 22 for pages, Phase 28 for newsletters.

**340.** As a staff member, I want Support Hub conversations kept apart from AI, so that asking for help does not open them to another company. [Phases 17, 26 and 40; ADR-0099; D13, D24]

- The first Support Hub has no AI button, AI search, background reading of conversations or automatic translation. Asymmetric.al's engineering assistant cannot handle ministries' Support data.
- Any later help needs separate clearance. It uses the ministry's one AI connection. What Support search excludes stays out of AI search too.
- AI cannot send, publish, assign work, change a giver or learn from real conversations. A person checks a suggested reply and sends it through the same checks as a reply they wrote.
- _Built by:_ Phase 40 with Phases 26 and 17. Part 12 covers requests to Asymmetric.al separately.

### Areas and today's answers

Today everything in this table is off. The three middle columns say what AI may do once the area has passed its tests. Except for the rows marked "closed", they are starting points. (default)

| Area                                                     | AI reads and drafts                                                                 | AI does it by itself                                                                                             | AI prepares, a person decides                              | Today's answer                                                                                 |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| The monthly giving page and reports                      | Works out which month, fund or comparison is meant. Asym puts in the figures        | Nothing                                                                                                          | Nothing                                                    | Not yet. First in line, with the chat (Part 5). Other reports wait for Phase 33                |
| Givers and churches                                      | Sums up a history, finds duplicates                                                 | Sorts, tags, logs a call                                                                                         | Merging two records                                        | Not yet. Waits for story 306. No company is cleared for notes                                  |
| Gifts                                                    | Explains a gift or a receipt                                                        | Nothing                                                                                                          | Refunds, corrections                                       | Not yet. Waits for Phase 12's test. Fund, status and name are not sent to AI inside Asym       |
| Email that the ministry sends                            | Writes drafts                                                                       | Records that somebody asked for no more email, from what a staff member wrote and not from the giver's own email | Sending to givers                                          | Not yet                                                                                        |
| Emails from givers, form answers other than applications | Nothing                                                                             | Nothing                                                                                                          | Nothing                                                    | Closed until a separate yes (story 292)                                                        |
| Website                                                  | Suggests text, translates into English                                              | An outside assistant saves one new draft page under Part 3                                                       | Publishing                                                 | Not yet. Early in line, because pages are public and a person checks each text (Parts 3 and 5) |
| The ministry's own books                                 | Explains a figure, drafts entries and bills                                         | Matches a bank line, only when a confirmed rule decides it. Otherwise it proposes the match                      | Posting, closing a period                                  | Not yet. Phase 49. Every function there works with AI off                                      |
| Expenses from the field                                  | Reads a receipt, suggests a match                                                   | Nothing                                                                                                          | Confirming and posting an expense                          | Not yet. Phase 21, for receipts only                                                           |
| Missionaries' newsletters                                | Helps with selected text                                                            | Nothing                                                                                                          | Using a suggestion, sending                                | Not yet. Phase 28. Their private notes are closed                                              |
| Applications and volunteers                              | See Part 7                                                                          | See Part 7                                                                                                       | Every decision about a person                              | Not yet. The ministry's one line is in Part 7                                                  |
| Automations                                              | Drafts an automation, fills one AI step                                             | Only the actions opened for that step (Part 8)                                                                   | Switching on, sending, publishing                          | Not yet. Phase 34                                                                              |
| Support Hub                                              | Nothing                                                                             | Nothing                                                                                                          | Nothing                                                    | Closed. Story 340 covers later help                                                            |
| Text messages and company sign-in                        | Explains a failed delivery or a repair with a link to its source, drafts safe words | Nothing                                                                                                          | Using a draft through the usual review, sending, repairing | Not yet. Phase 40, with Phases 43 and 44                                                       |
| Requests for help to Asymmetric.al                       | Nothing on the ministry's AI                                                        | Nothing                                                                                                          | Nothing                                                    | Closed to the ministry's AI. Asymmetric.al's own sorting is in Part 12                         |
| Member care                                              | Nothing                                                                             | Nothing                                                                                                          | Nothing                                                    | Closed                                                                                         |
| Imports and Data Tools                                   | Nothing                                                                             | Nothing                                                                                                          | Nothing                                                    | Closed (story 301)                                                                             |
| Files                                                    | Nothing                                                                             | Nothing                                                                                                          | Nothing                                                    | Closed. Not opened yet (story 290)                                                             |

### When AI may read a staff note

"Cleared" means that story 306 is complete and the AI company may get notes about health. Without that, every cell says no. Every yes also needs the job, rights and other checks above. Where rows overlap, a no wins.

| The note                                                                                                                           | "Nothing" | "Only what staff tick" | "All staff notes" |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------- | ---------------------- | ----------------- |
| Not ticked, written by staff                                                                                                       | No        | No                     | Yes, when cleared |
| Ticked "AI may read this"                                                                                                          | No        | Yes, when cleared      | Yes, when cleared |
| Marked "Keep from AI"                                                                                                              | No        | No                     | No                |
| Saved by an assistant and not ticked                                                                                               | No        | No                     | No                |
| Imported, its category has no yes                                                                                                  | No        | No                     | No                |
| Imported, its category has a yes                                                                                                   | No        | Only with a tick       | Yes, when cleared |
| Restricted, or linked to a protected worker, a minor, a person without a reviewed safety level or a person marked "Keep out of AI" | No        | No                     | No                |

### Fixed words on screens

Words marked (default) stand only in a sketch or were written here.

| Where                           | Words                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings                        | "What your AI may read" (default). Positions: "Nothing", "Only what staff tick", "All staff notes"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Under "Only what staff tick"    | "Every ministry starts here" (default)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Under "All staff notes"         | "2,140 notes. They go to [AI company] when a job needs them." (default, with the real number and company)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| List of closed records          | "Always closed: member care, help requests, protected workers, minors, missionaries' private notes and check-ins, Restricted notes, emails from givers, form answers other than applications, files, people without a reviewed safety level, and everyone marked 'Keep out of AI'." (default)                                                                                                                                                                                                                                                                                                                                      |
| Before and after a change       | "What will happen" (default). "Done", "Undo"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| The main switch, to stop all AI | "Close everything to AI" (default)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Under a note                    | "AI may read this"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| On a note, on a person          | "Keep from AI". "Keep out of AI"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Above a prepared text           | "AI hasn't read 12 notes." (with the real number)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Advice and letter               | "Only for staff". "From two notes. Open them." "Letter to Grace, written from the gift alone" (default)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Text for the privacy page       | "Our staff use AI software to prepare calls and letters. It may read how much, how often and since when you give, and notes that our staff wrote about our contact with you. Your name, address, emails and files are not sent with your gifts. A name inside a note is taken out only where our software recognizes it. The software is run by [AI company], which has promised not to learn from these texts. A person reads and sends every letter that AI wrote for one giver. You can ask us at any time to keep your record out of AI: [address, phone]. It changes nothing about your gifts or how we treat you." (default) |

### Limits and starting values

| Value                            | What it limits                                                    | Status                           | Story |
| -------------------------------- | ----------------------------------------------------------------- | -------------------------------- | ----- |
| Off                              | Main switch for AI inside Asym                                    | Settled with D9 and D11          | 326   |
| "Only what staff tick"           | Where each ministry starts                                        | Settled with D13                 | 293   |
| Off                              | The switch "AI may read this" on each eligible note               | Settled with D13                 | 294   |
| 1 giver or church                | Whose notes one request may hold                                  | Settled with D13                 | 302   |
| 10 minutes                       | Age of sign-in check before opening all staff notes               | Default under story 137          | 297   |
| 10 notes                         | Notes in one request                                              | Default                          | 302   |
| 1 AI question per Staff category | Whether AI may read imported notes. Without a yes: closed         | Settled with D13                 | 299   |
| 1 confirmation                   | Eligible people without signs requiring individual review         | Waits for the founder (proposal) | 316   |
| Without a review: closed         | People whose safety level nobody has looked at                    | Settled with D10 and D13         | 316   |
| 14 days                          | How long an unused draft waits unless its own rule ends it sooner | Default                          | 333   |
| 24 months                        | How long the record of an AI use is kept                          | Default, a lawyer looks at it    | 310   |
| 24 hours at most                 | Encrypted suggestions for pages                                   | Accepted                         | 339   |
| 24 hours, then 1 hour to delete  | Suggestions for newsletters                                       | Accepted                         | 339   |
| 1 hour                           | Text sent for a newsletter, kept in Asym                          | Accepted                         | 339   |
| Off                              | Writing help on pages and newsletters                             | Accepted                         | 339   |
| Until the page is left           | "Undo" after a change of a setting                                | Default                          | 324   |
| 0                                | Automatic second tries of a failed request in the chat            | Settled with D9                  | 334   |

### What this part does not do

- It clears no AI company. It gives no legal advice.
- It opens no staff notes, messages, files or street addresses to outside AI apps.
- It offers no question across all notes, no score for a giver, no guess about wealth, health or faith, and no filter that claims to find private notes.
- It does not find people who are only named in somebody else's note.
- It does not promise that a text without a name is anonymous, or that something sent can be called back.
- It builds no paid AI service. That needs its own plan and a new yes (story 325).
