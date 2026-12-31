# Part 2: Assistants of staff: ask, approve, connect, stop

This part holds the way in which a staff member gets their own AI app connected to Asym: they ask, an administrator decides, they connect and allow it, both can watch it, and either can stop it. It also holds the ministry's own web address, without which no assistant connects.

**Today.** Nothing here can be used. On 30 December 2026 a first version for administrators was merged: pages on which they make an assistant, allow a program and stop it, and the addresses where a program signs in (#4219). It follows the older plan, and connecting is switched off everywhere. The address from which an assistant reads stands in an open pull request (#4223). No ministry can set up its own web address yet.

**When it opens.** Step 2 of the order in Annex A: approved staff read monthly totals. This needs the approval record, commands and pages to connect, list and stop assistants, web address setup and the monthly giving page (Part 1). Staff start when Claude and ChatGPT's business plan have both passed their tests. Test the first ministry's app first. If one stalls, only the founder can open the other alone. Gemini follows after its own test.

**Whose decision.** The founder decided that any staff member whom an administrator approves may own an assistant, simply and with a clear experience (D3), and that the ministry's own web address comes first (D4). D8 sets the order of apps. D21 sets the limits for teams.

### Ask and approve

**57.** As an owner of an assistant, I want it to work for me alone, so that it can never do more than I can. [D3, D5; ADR-0240 §3]

- Any staff member can own an assistant once an administrator approves it. The approval is a new record, separate from the assistant and each connection.
- An assistant belongs to one ministry and one active membership there. Each connection has its own key. The assistant never uses the owner's sign-in session. It cannot pass its access on, and nothing hands it to another person: a new owner means a new assistant. A directory change transfers no work.
- Each AI app is an assistant of its own with an approval of its own, because each approval decides which company gets the information. A second app of the same person needs a separate approval. None of this depends on whether the ministry uses AI inside Asym (Part 5).
- Only one named staff member's own sign-in can ask or allow. A shared office sign-in cannot connect an assistant. Require one active owner in this ministry.
- Asym cannot see that several people share one sign-in. The Ask page therefore says: "This is only for your own sign-in. Don't connect an assistant to a sign-in that several people use." (default)
- When the owner is also a missionary or a giver at the ministry, the assistant works with their staff role only. Choose one assignment before approval and show it again at Allow (story 192).
- People use Asym's pages. They can connect assistants on existing subscriptions or ministry accounts through the door for AI apps (MCP) or, later, the command line (`asym`, Part 4). Automations have separate authority (Part 8).

**58.** As a staff member, I want to ask for an assistant from the page that I want to use it with, so that I need not look for a setting. [D3]

- The monthly giving page has the button **Use with my AI assistant**. Everybody who may open that page sees it, unless an administrator has turned assistants off for everyone.
- The person chooses an app from the list of apps that have passed their tests (Part 4). The Ask page "Use Claude with Asym?" then says what the app can read, what it cannot do, and "Asym can't take back what Claude has read."
- It shows what the app could get after approval (stories 65 and 66). At Totals it reads "Monthly giving totals for the funds your organization chose. Some small amounts are left out.", and Claude can't "Open giver records, see single gifts or change anything". At a higher step, or with draft pages, both sentences change with it.
- For a request the page has one button, **Ask for approval**, and no box for a reason.
- When approval is by notice, show Connect instead (story 69). At Nothing with the question off, explain who can open the team line (story 36). An administrator who needs a decision goes straight to story 67.

**59.** As an administrator, I want to say which AI accounts my staff may use, so that they know it before they connect a private one. [D8]

- The settings for outside AI apps have one line with two choices: "Only accounts that the ministry holds" and "Personal accounts too". Asym suggests the first and starts with it (default).
- The Ask page and the Connect page show the choice in one sentence.
- Asym cannot check which kind of account somebody uses, or whose it is. It says so to the administrator and to the staff member, and it does not ask.
- The setup page for outside apps warns staff and administrators (story 169). "While you're signed in to Asym, an assistant in your own browser can press every button you can press, and no setting prevents this." (default words)
- Beside the choice, warn that an AI company may learn from data sent to a personal account. Show the choice and warning again before opening named givers (story 32). The ministry still decides.

**60.** As a staff member who has asked, I want to see where my request stands, so that I am not left waiting without a word. [D3]

- After asking, the page says "Request sent", with the date and the buttons **Copy message** and **Cancel request** (default).
- "Copy message" gives a short text with a link to the request, which the person can send to an administrator. The link gives no right to anybody. It opens the request only for an administrator who is signed in.
- When nobody has been chosen to hear about requests, the page says so and shows that link at once.
- After two working days without an answer the page adds "Talk to your administrator" (default).
- Asking again for the same app and permission while a request is open shows the first request and makes no second one.
- **Cancel request** withdraws it at once. Both lists show "Withdrawn" and when. A late Approve has no effect (default words).

**61.** As a staff member, I want my request to stay open until somebody has decided, so that a holiday does not end it. [D3] (default)

- A request has no end date of its own. It shows its age, and the oldest stands first in the administrators' list.
- It ends when an administrator answers, when the person cancels it, when the person leaves or loses the right that the request needs, when the app's ID is removed, or when assistants are turned off for everyone.
- Silence never counts as a yes.
- A request holds no right. Whether it can still be granted is checked again at the moment of the yes.

**62.** As an administrator, I want requests for assistants in the list where I already decide about access, so that I have one place to look. [D3; Phase 12; ADR-0184]

- They stand in **Access requests** as a kind of their own: new access, beside the review of access that somebody already has. Until Phase 12 has built that list, they stand only in the list of story 78, with **Review** (default).
- Every administrator who holds the right to approve assistants can decide. It is a right of its own (Annex B, T13), and at the start every administrator holds it (default). The first valid answer counts. A second administrator sees "Already approved" or "Already declined", with the name and the time (default).
- Up to three named people are told about requests, in Asym. The email to them stays off until somebody turns it on.
- This differs from the answer to the person who asked, which always appears in Asym and goes by email when the sender is ready (story 68).
- A request notice shows only that a request waits. It holds no button that decides, and nobody can answer from the email.
- _Built by:_ Phase 12 builds the list. This phase adds this kind of request, who may decide it, how long it waits, and its messages.

**63.** As an administrator, I want one short question, so that I can decide on my phone in half a minute (default target). [D3; ADR-0240 §6]

- The heading is the question itself: "Let Miriam's Claude read the monthly giving summary?" At a higher step it names that step as well.
- Show what Claude can read and what it cannot do. Say where the information goes ("To Anthropic, the company behind Claude. Asym can't tell whose Claude account it is, or take anything back.") and how long approval lasts ("One year, or until you stop it"). Also show the 90-day limit without use.
- What it cannot do is worked out from the level and the permission asked for. "No giver records, no single gifts, no changes." stands there only when all three are true.
- There are two buttons, **Decline** and **Approve**. The page works at 320 CSS pixels without scrolling sideways.
- Approving needs a password check that is at most 10 minutes old, as does granting, widening or renewing any right for an assistant, even for serious changes later (story 137). A password sign-in within that time in this session and ministry counts. The password step exists and already guards making an assistant and allowing a program. It must also guard this approval, and counting a sign-in must still be built. Apply the same check to every edit of assistant rules. Declining and immediate stops need none.
- The answer is checked against what the page showed. If the team's line, the person's rights or the app changed in between, nothing is saved and the page loads again with the new facts.

**64.** As an administrator, I want to see what is missing before I say yes, so that no colleague gets an approval that leads nowhere. [D3, D4]

- **Approve** needs a working, active home address. Reading also needs the monthly giving page set up. Drafts need Web Studio and story 70 instead. Otherwise the page shows a short list with each missing point, its state, and a link to the place where it is done.
- The staff member can ask before that. Their page then says "Your organization needs its web address first" or "The monthly giving page isn't set up yet" (default).
- Asym looks at the web address again when the person presses Connect and when they press Allow.
- Apply these checks to self-approval and approval by notice too. An approval never sets up the monthly giving page and never adds the support line. Both keep their own switches (Part 1).

**65.** As an administrator, I want my first yes to turn assistants on, so that I need no separate setup. [D3, D21]

- The first approval turns assistants on after release for that ministry. Only a reading approval opens the monthly giving page to that assistant. There is no setup page for this before it.
- Approving a fund for the page does not approve sending it to an AI company. Only the yes to an assistant does that, for that one person and app.
- Every team starts at Nothing. For a reading request there, the question says "Donor care is set to Nothing. Approving also sets it to Totals. Everybody else in the team still needs a yes of their own." One press does both (default).
- An approval can raise a team from Nothing to Totals and no further. One giver and Lists are opened only on the page with the team lines, with their own warning and password (Part 1).
- If several teams hold the person at Nothing, show each change before the yes. A lower person or app setting still counts. If it blocks Totals, show who can change it. Approve stays unavailable (default).

**66.** As an administrator, I want the yes for one person and the line for their team to fit together, so that I can tell what somebody's assistant may read. [D21]

- The team's line sets the most that assistants in the team may read. The approval lets one person with one app in, and names a level. The question starts at the team's step subject to story 65 and any lower limit, and the administrator can lower it there and not raise it (default).
- Within what the owner allowed on that connection, use the lowest of five: the lowest team line (story 29), the setting for that person, the setting for that app, the level of the approval, and what the owner may see in Asym.
- The ministry decides for whom and how much. A person must switch on each action that sends anything outside Asym. People and apps each have a scope of their own.
- There is no second system of permissions. A team's line and an exception for one person or one app are limits: they take away and never give. The rights of Phase 12 only add up, so none of them could do that. Phase 12 decides who may do what, and a connection never does.
- A limit to one region or one fund belongs to the person and never to the app alone. Phase 12 plans the limit to a region. One for a fund is not planned there yet and is noted for that phase.
- Asym fixes what each permission means. An approval covers only what it names. Even finding, reading, previewing, downloading, printing, exporting and sharing a file are separate rights. Files are not opened here.

**67.** As an administrator without a second one beside me, I want to approve my own assistant, so that a small ministry can use one too. [D3; Phase 12]

- An administrator answers the same question about themselves and confirms with their password, as in story 63. No request to oneself is made.
- The other administrators get a notice in Asym, and the list shows "Approved for their own use".
- When there is no other administrator, it still works. Where Phase 12 would normally require two people, flag the decision in the list and history. An outside reviewer checks it.
- The approval gives the administrator no right that they lack. If they cannot open the monthly giving page, they cannot ask to read it.

**68.** As a staff member, I want the answer by email and in Asym, so that I can go on without asking around. [D3; Phase 12]

- After a yes the email says that the app is approved and has one button, which leads to the Connect page in Asym. It never leads straight to the AI app.
- After a no the person sees "Not approved" and, if the administrator typed one, a short reason of at most 300 characters (default). They can ask again.
- Only administrators see who decided, in their list and history.
- The email goes from the ministry's own mail sender, which has to be ready before the ministry can set up its web address (story 97).
- If the sender is missing or delivery fails, the answer stays in Asym. Show the delivery problem to administrators. The owner can continue from the list (default).

**69.** As an administrator of a larger office, I want to replace the question by a notice, so that nobody has to wait for me over an app that I have already accepted. [D21]

- The settings have the switch "Ask Ruth before a new app connects", with the administrator's name, or "an administrator" where there are several. It starts on. Switching it off needs a recent password.
- While it is off, a staff member whose settings allow reading connects without waiting for a decision, and the administrators get a notice with name, app, level and a link to **Stop**.
- The switch opens nothing by itself. Teams at Nothing stay closed, and draft pages always need a yes for the person (story 70).
- On Connect, Asym records an approval under this setting, with the same end after a year and after 90 days without use. No yearly question is asked. After a year the owner connects again, and the administrators get a new notice (default).
- Turning the question back on requires an administrator's yes for new approvals and renewals. Existing approvals keep their end dates (default).

**70.** As an administrator, I want the permission to save draft pages apart from the permission to read, so that a web editor's assistant does not see giving. [D6]

- "Save new draft pages" is a yes of its own, for one person and one app. A person can have it with or without the monthly giving page.
- It can be asked for only by somebody who may create pages in Web Studio, and only when the draft page has opened (step 4 in Annex A). The same button **Use with my AI assistant** then stands in Web Studio's list of pages (default).
- The ministry's setting for this kind of change (Part 3) sets the limit. The yes for the person lets them in.
- Ask separately, "Let Naomi's Claude save drafts of new pages?" State what it can do (Part 3). A reading approval and a draft approval have separate ends.

**71.** As an administrator, I want to be told what Asym cannot check about an app, so that I do not trust a name that anybody could type. [D8]

- Administrators choose which programs may connect. Some apps, including Gemini, need an ID typed into the app. For these an administrator makes an ID in the one list of assistants, not on a page of its own.
- The question for such an app shows no checked name and no check mark. It says that Asym cannot check which app this really is, who pays for it, and which AI company answers.
- An app known only by a typed-in ID gets monthly totals at most, even with a higher team line. Gemini starts at Nothing. Warn the administrator, "People at Google may read some chats" (story 35).
- A yes covers exactly one program. Claude Code, Codex and an app on a ministry's own AI key each count as a program of their own, so a yes to Claude does not cover Claude Code or Claude on such a key.
- When an administrator removes such an ID, every connection and approval for it ends for good. Nobody else is affected.
- Asym must build the checked list. Only when the program's identity address and return address both match it may the question show a checked name (Part 4). An app on the ministry's own key is not opened yet.

### Connect, allow, use

**72.** As a staff member, I want one button that opens my AI app with everything filled in, so that I need not copy an address. [D3]

- The Connect page is headed "Claude is approved" and has the button **Connect Claude**. It opens Claude's own form in a new tab, with Asym's details filled in.
- The page says which buttons come next in Claude: "Choose **Continue**, **Add**, then **Connect**." These names belong to Claude and are checked again before each release.
- The page can be opened again from the list for as long as the approval lasts.
- Somebody who starts in Claude and still needs an administrator's yes gets the same request: "Claude needs approval first. Ask now, then connect from Claude later." (default)
- Asym's part has at most four presses for the staff member before the app opens: use, choose the app, ask, connect (default for the ordinary path).

**73.** As a staff member whose office shares one Claude or ChatGPT account, I want to know who has to add Asym, so that I do not get stuck on a missing button. [D3, D8]

- The Connect page has the link "Can't add Asym? You may share a Claude account". It explains that the owner of the shared account adds Asym once, and gives a ready message with the ready link to send to them (default).
- After that each person still connects with their own sign-in to Asym and their own approval.
- For ChatGPT the page has steps of its own: an administrator or owner of the business plan adds and publishes Asym first, on the web, and accepts a risk warning. The page says that this warning comes.
- Before asking, people see which accounts cannot connect, with a link to the page that lists the apps (Part 4) and to the plain summary, which needs no AI (Part 1).

**74.** As a staff member, I want to sign in and say yes only at Asym's own address, so that I can recognize a false page. [D4; ADR-0243; ruling of 2 December 2026]

- Every page on which somebody signs in, approves, allows or stops stands on an address that Asym controls, never on the ministry's address and never inside another website. This includes links in messages. Mission Control, Web Studio, dashboards and the signed-in pages of missionaries and givers stay there too. Nobody gives their Asym password to the app.
- A verified address can help find a sign-in. Neither the name nor access to the public site proves membership or gives staff rights. The ministry's public site on its own name can serve guest giving and leads to Asym for sign-in.
- A person who has to sign in first comes back to the very page that they had asked for.
- The Allow page shows the ministry's name and logo, so that somebody who works for several ministries sees for which one they answer.

**75.** As a staff member, I want one clear page before my assistant gets anything, so that nobody can trick me into it. [D3]

- The page asks "Let Claude read the monthly giving summary?", says who is signed in ("You're signed in to Asym as Miriam."), and names what the app gets, the Legal Entity, and the day on which it ends.
- For a checked program it shows a check mark and "Asym checked: this is Claude, at claude.ai". Part 4 says when this may stand there. For any other program it shows the address that would get the key and the words of story 71.
- It says "Only allow this if you just chose Connect in Claude."
- It has the buttons **Don't allow** and **Allow**. Allow needs a password check at most 10 minutes old. A sign-in within the last 10 minutes counts, so somebody who just signed in enters nothing more.
- Exactly what the page showed is allowed, or nothing. If rights or approval changed, show the new facts and ask again. A changed web address requires a fresh start in the app.
- Only the owner can allow. They choose one Legal Entity from those they may work in. Show the web address and assignment. For totals, explain that the ministry chooses the funds.
- For draft pages, put both warnings from story 148 above the owner's **Allow** button before first use. Say that a person checks every fact. For drafts alone, ask about saving drafts, with no offer to read giving.

**76.** As a staff member, I want to be told what to do when connecting is interrupted, so that I do not have to ask for approval again. [D3]

- A request to connect lasts 15 minutes from the start, including time spent signing in or waiting. After that, if still approved, it says "This page timed out. Your approval is still good. Go back to Claude and choose Connect." (default)
- After **Don't allow** nothing is given out, and the approval stays. The person can connect later.
- When the app does not collect its key within 60 seconds after Allow, the attempt ends and the same rule applies. If approval ended, show the cause instead (story 93).
- An approval that was never connected shows "Approved, not connected yet" in the list. It ends 90 days after the yes.
- A reload or a second press of Allow makes no second connection.
- If Asym cannot check the return address, keep the browser in Asym. Say that the program could not be checked and offer the list of supported apps.

**77.** As a staff member, I want to be told the last step and a first question, so that I see at once that it works. [D3]

- After Allow the browser goes back to the app, which has to collect its key. In Asym the tab with the Connect page, and the assistant's line in the list, now show "One step left" (default).
- It says "In a new Claude chat, choose +, then Connectors, and switch on Asym. Then ask:" and gives the question "Use Asym to summarize last month's giving for our board." with the button **Copy question**. Each app has its own checked steps.
- The page works without live updates. Until the first result or an end it looks again every 10 seconds, and it has the button **Check again** (default).
- For drafts alone, show how to save one draft and confirm only a real save (default). For totals, after the first answered read it says "Claude read November 2026, today at 10:14". Until then it does not say that everything works.

### Watch

**78.** As a staff member, I want one list of assistants, so that I can see what is connected in my name. [D3]

- The list is headed "AI assistants". Staff see their own lines only. Administrators see everybody's, in the same list under **Integrations & Agent Access**. Staff reach theirs from the monthly giving page and from their own menu (default).
- Every line names the person and app ("Miriam · Claude") with the program's address. Each connection shows who connected it, its Legal Entity, what it may read, what it read last and when ("Read November today, 10:14"), and its end ("Ends 29 December 2027"), with **Stop**.
- An approved line without a connection shows "Approved, not connected yet", with **Cancel**. A request shows "Waiting for you" with **Review** to administrators, and "Waiting" with **Cancel request** to its owner.
- An assistant that never read anything says "Nothing read yet" (default).
- Ended lines stand in a part of their own, with the cause and the day, for 90 days. After that they are in the history.
- An empty list says "No assistant is connected or approved." (default) If the list cannot be loaded, it says that, and never shows an empty list instead.
- Use the same words as on the ordinary pages for what the app may change alone, what needs a yes and what is closed. Show each key by number with its rights, last use, end, replacements and withdrawal. Show **Stop** even while waiting or paused.

**79.** As a staff member, I want pages that show only what I may use, so that I never meet half a page or a button that leads nowhere. [Contract for platform surfaces; ADR-0243]

- Approving, stopping and overseeing assistants stand in Mission Control. The ministry's public website has no page for them.
- What a person may not use is left out completely. Leaving out a button protects nothing by itself: the server and database each take the person from the session and recheck membership, role and right at each step.
- The pages keep Asym's neutral look and show the ministry's logo and name.
- They work by keyboard and screen reader, on a small screen and on a weak connection. Live updates stay off until proved on the ministry's own name. After a lost answer they show what Asym has saved.
- A notice in Asym shows only what its reader's role may see, and links to the record. It is no record of its own.

**80.** As an owner of an assistant, I want to see everything it has read, so that I can answer when somebody asks me. [D3]

- Each answered read is recorded with the report, the month and the time. Look-ups of givers add the giver and the parts (Part 1).
- Record the owner, app and its address, assistant, connection and key number where present, action, time and kind of result. Allow records the Legal Entity, address and exact rights. Record who acted. A notice-based approval names the setting and who enabled it.
- The owner sees their own assistant's history. Administrators see everybody's, including who decided or stopped access. Owners see no administrator's name. Each reader's current rights still apply.
- Asym never records the conversation, the question or the amounts, and says so on the page.
- The history shows what Asym sent. It cannot show who saw it in the AI app.

**81.** As an owner of an assistant, I want a message when an app connects in my name, so that I notice when it was not me. [D3]

- The owner gets an email and a notice in Asym with the app, the time and a link to stop it. Nobody can switch this message off, because it is a safety message.
- Opening the link changes nothing, also when a mail scanner or a preview opens it. The page behind it has the button **Stop**, and only a press on it stops.
- Notify administrators in Asym, including the security administrator, of each approval, new API access or connection.
- Each of these messages needs its own live entry in the catalog of system messages (Phase 17). No ministry can connect an assistant before these entries are live.
- When a connection ends for a cause that the owner did not choose, they get a message with the cause and the next step (story 93).

**82.** As an administrator, I want an assistant to lose at once what its owner loses, so that I need not remember to change two things. [D3; ADR-0224; ADR-0240 §5]

- At every request the owner's rights at that moment are the limit, and the rules of Phase 12 about passing data on are checked again.
- Narrower rights or settings apply at the next request. A frozen person and all their assistants lose access immediately. A role change ends the connections (story 91).
- When the owner gets more rights, their assistant does not get more. The level of the approval and what the owner allowed stay as they were.
- At Nothing, reading approvals stay in the list with "Can read nothing now" and give nothing (default).

**83.** As an administrator, I want one decision when a report or a team's line gets wider, so that I do not approve the same thing twice. [D3, D21]

- Before the monthly giving page shows more or a team, person or app moves up, its settings name the assistants that would get more. Saving is the one decision.
- When the monthly giving page itself shows more, for example one more fund, assistants with an approval for it get that from the next read. Only funds the owner may see count. Allow already explained that the ministry chooses the funds.
- When a team, person or app moves up a step, the administrator's save raises the approvals of the assistants that the page named. Each owner is then asked once on Asym's page whether their app may read that too. Until they press Allow, it reads at most what it read before (default).
- An owner whose approval is lower than the team's line can ask for more on the same page. An administrator answers as in story 63, and the owner then presses Allow. Only if the owner could hold the missing right may Asym name it and explain how to ask (story 206).
- A program, an assistant or an AI can never make this decision, answer a request, change a team's line or loosen any other rule.

**84.** As an administrator, I want an answer to "who could read this last month", so that I can report to the board after a problem. [D3] (default)

- The history can be filtered by person, app, report, month and time, and shows approvals, connections, answered reads, stops and their causes.
- A stop, an end by itself and a lost right are always recorded, even when the limit for other entries has been reached.
- It shows who approved and until when, also after that administrator has left. An approval does not end because the administrator who gave it leaves (default).
- The history of an approval, an assistant or a connection is kept until 24 months after its end, and each read for 24 months from that day (default). Part 12 has the order of deletion.
- _Built by:_ Phase 40 adds the view across all areas. It explains each starting level in plain words, says before saving what a change of a rule will do, shows person and assistant together and offers one press to pause or end access. Phase 31 enforces the stops.

### Stop and keep

**85.** As an owner of an assistant, I want to stop it myself at once, so that I need nobody's permission to be careful. [D3]

- The line says "Stop Claude? It can't read anything new. It keeps what it already read." One press of **Stop** acts without a second question, password or reason. Say that work already saved stays saved.
- The owner's Stop ends that connection for good, even when the owner is an administrator. The approval stays, so the owner can press **Connect Claude** again until the approval ends. That makes a new connection with a new yes on the Allow page.
- **Cancel** on an approved line ends the approval, and a new one has to be asked for.
- The page says "Stopped" only after Asym has confirmed it. Otherwise it says "Couldn't confirm. Check again.", and **Stop** stays there.
- Taking Asym out of the AI app does not tell Asym anything for certain. The page says that Stop in Asym is the sure way.
- A wrong connection must end before a new Allow. For a wrong assistant, stop it and make a new one. No restore revives an old key or permission. A program may give its key back to end just its own connection (story 207).

**86.** As an administrator, I want to stop anybody's assistant, so that I can act when its owner is away. [D3]

- An administrator stopping access for a staff member ends the approval and all connections using it. Show the scope first. The owner needs a fresh approval under the current rule.
- The owner is told "An administrator ended Claude's access on 4 January 2027. Claude keeps what it already read." No name is given to the owner. The history has it.
- Beside the one-press Stop for a colleague stands "Stop Miriam's access through Claude? What Claude has already read stays in Claude." A reason is optional (500 characters at most, merged code). No password is asked.
- An administrator can stop one app for everybody. That ends its connections and approvals and leaves other apps alone. They can also withdraw one key by number at once. This ends just its connection, including renewal. The approval stays (default).

**87.** As an administrator, I want one switch that turns assistants off for everyone, so that I can stop first and look later. [D3]

- **Turn off for everyone** stands at the top of the list, for administrators only. Before the one press, show the numbers. For example, "Stop 8 connections, 2 approvals and 1 request?" (default)
- It ends every connection, every approval and every open request of staff's assistants for good. Nobody can ask or connect while it is off, and the button **Use with my AI assistant** is not shown.
- The AI inside Asym (Part 5) and the ministry's connections to other companies (Part 10) are not touched. The page says so.
- The list then says who turned assistants off and when, and has the button **Turn on again**, which needs a recent password.
- Turning on again brings nothing back. Everybody asks anew. The team lines stay as they were, and the switch "Ask Ruth before a new app connects" is on (default).

**88.** As an administrator, I want a stop to work at the next request, so that nothing slips through afterwards. [ADR-0224; ADR-0240 §3]

- After a stop the next request is refused. The check and the read are one step in the database, so there is no gap between them.
- A stop or the end of an approval or connection invalidates its unused codes and keys, bars waiting reads and ends its waiting changes immediately with no effect (story 127). Reconnecting revives none.
- Work that was not yet passed on to another company checks the assistant again first, and stops.
- An answer that was already on its way can still arrive. What the AI company has received stays there. The page says both.
- Stop keeps the history, changes no sign-in method and touches no other ministry. Show cleanup in the app separately, with who must act. Mark it confirmed only on evidence, otherwise pending, unknown or unsupported. Never promise deletion.

**89.** As an administrator, I want what nobody uses to end by itself, so that forgotten doors close. [D3]

- Time each connection separately from its last use or, if unused, from Allow. Time each approval from the last use of that permission across its connections, otherwise from approval. Each ends after 90 days unused. Count only an answered business read or saved draft. Discovery and status checks do not count (default).
- Renewing a key in the background does not count as use (default). A refused request does not count either.
- For an ended approval tell the owner that day. For example, "Claude was disconnected because it wasn't used for 90 days. You can ask for it again." (default)
- Time during which the web address did not answer counts too (default).

**90.** As an administrator, I want to be asked once a year whether an assistant is still wanted, so that nothing lasts only because it was forgotten. [D3; Phase 12]

- An approval lasts one year from the yes. Ending it ends every connection that used it. Other approvals stay. An assistant ends with its last approval.
- For approvals needing a decision, 30 days before expiry administrators see "Keep for another year?" in Access requests (story 62), with the person, app, rights and last use. A second notice comes 7 days before (default).
- A yes gives one more year from the old end. It does not reset the unused time. It is a new decision with the checks of a first one. The connection goes on, and nobody has to connect again (default).
- Without an answer the approval ends on its day. The owner gets a message 7 days before and on the day itself (default).
- A "no" to the question keeps the old end and tells the owner the day.
- "Until somebody stops it" and "a new decision every 90 days" are not offered as lengths.

**91.** As an administrator, I want old connections to end when a person leaves or changes role, so that nobody works on through an old assistant. [D3; ADR-0224]

- Leaving ends the person's assistants, approvals, keys and connections together. Test erasure at one ministry (only that membership ends) and account closure (all memberships end, even if the sign-in record stays).
- Losing the monthly page or the right to create pages ends the matching approval. Losing any right ends waiting work needing it, including rights lost through company sign-in.
- On the departed person's page, list ended waiting changes and remaining unshared drafts for an administrator. Show kind, record and date within their rights. They can open or delete those drafts. This list collects no keys and delays nothing (stories 130, 159).
- A change of role always ends the connections. The approval stays when the person may still open the page, and they connect once more. So an administrator who becomes ordinary staff keeps the approval.
- What has ended stays ended when they are invited again or get the role or the right back.
- The end comes at once, also when a ministry's sign-in company reports that somebody left (Phase 44). No end waits for an automation, task, budget, approval, key expiry or change of time limits. A recipient's Stop works even after the responsible person leaves (Part 9).
- When a ministry leaves, Phase 45 ends assistant and program keys, including MCP and OAuth, in the same departure plan as Stripe and Resend. Close its names before removal (story 107, Part 12).

**92.** As a staff member, I want to know what to do when my phone or my AI account is lost, so that nobody reads on in my name. [D3; ADR-0228]

- The list and the notice say: "Lost your phone or your Claude account? Stop the assistant here. Changing your password at Claude isn't enough." (default)
- When a password is reset after a break-in, all connections of that person end. The approvals stay, and the person connects again (default).
- The operator locks a stolen sign-in and records the reason without deleting it. Locking ends all that person's connections immediately. Only unexpired approvals remain on unlock. They give nothing while locked (default).
- An ordinary change of one's own password ends nothing. The page lists the person's connected assistants with **Stop** beside each (default).

**93.** As an owner of an assistant, I want each end to say its cause, so that I know whether to connect again, ask again or leave it. [D3] (default)

- "You stopped it", "Not used for 90 days", "A year is over", "An administrator ended it", "Turned off for everyone", "Your own access changed", "Your ministry's web address changed", "The app's ID was removed", "You cancelled approval", "Sign-in locked", "Password reset after a break-in", "Its key was withdrawn", "The app ended it itself", "An old key or code was used twice, which can mean that somebody copied it", "Asym was restored from a backup" (only until story 633 is built). Each stands with its date.
- When approved and able to reconnect, show **Connect again**. Otherwise explain what must happen first. Where it has ended, it has **Ask again**, if the person may still ask.
- When approval is by notice, offer Connect instead of Ask if reading is still allowed. The first cause counts. A later one does not overwrite it.
- The app itself hears only that the connection is no longer valid, and never why.

**94.** As a staff member, I want nobody to be able to connect an assistant in my name, so that every connection starts with my own yes. [D3]

- An administrator of Claude or ChatGPT can add Asym to their company's account. They cannot link staff to Asym without each person's Allow on Asym's page.
- An administrator in Asym can approve, and cannot connect or allow for a colleague.
- The door never accepts a statement of an AI company about who somebody is in place of Asym's own sign-in. Company sign-in (Phase 44) may later manage connections there (Part 4). Phase 44 must settle what happens if its own connection's installer leaves before it opens. The way back from such a sign-in runs over Asym's own address. An exception needs a proof before Phase 44 is planned.

**95.** As an administrator, I want small numbers that hold by themselves, so that one mistake stays small. [Merged code]

- A ministry has at most 50 live assistants, an assistant at most 5 live connections including open codes, and a person at most 20 attempts to connect an hour. The last of these stops a program that tries again and again.
- At a limit the page says which one is reached, how many are in use within the reader's rights, and what frees a place or when to try again. It never fails without a word.
- There is no "approve all". Each request is answered by itself (default).
- How often an assistant may ask is in Part 4.

### The ministry's own web address

**96.** As an administrator, I want to know that our own web address comes first, so that I can plan for it. [D4]

- Assistants and other software reach a ministry's data only at that ministry's own verified and active home domain, for example `https://example.org/api/mcp`. `asym` uses the same address.
- There is no exception and no stand-in. A ministry without such an address cannot connect an assistant, and is never sent to an address of Asym instead. Sign-in at Asym still works. The ministry has no public site on Asym until its name is ready.
- Asym lends no address of its own, neither for good nor until the ministry has one. Lending could be added later without harm, and it needs the founder's decision.
- The page for assistants shows the state of the address and a link to its setup, before anybody asks.
- The first version uses one main web address. There is no second address for connections, and no time in which an old and a new one both work.

**97.** As an administrator, I want to be led through the setup of our web address, so that I can do it without a specialist, or give a specialist exactly what they need. [D4; #2877; ADR-0196]

- For a ministry without a ready name the operator may start the first proof. The administrator activates.
- Connect the mail sender and type the name. Add Asym's proof record where the name is managed (DNS). The operator then attaches it to the host by hand and records why. Add the pointing record. Press **Check again**, then **Activate**.
- The mail sender stays the first step, because without it the warnings about the address could be shown only inside Asym.
- Each record is shown with its exact name and value and a copy button. There are two records, and sometimes a third for the hosting company, shown as a separate step. Give a message to copy to whoever can change DNS. Support cannot waive proof.
- Each step shows who has to act: the administrator, the operator, or nobody because Asym is waiting for the record. A record can take up to 48 hours to be seen. Show the exact end of the 7 days for proof, including the time zone. On expiry issue a new challenge.
- The page says that the work is spread over some days. A number of hours is shown only after real setups were timed.
- When the operator's step waits longer than one working day, the operator is reminded, and the page says so (default).
- Only a person with a recent password and the right for that step may add, check, cancel or activate the name. Managing and activating are separate rights. Until they exist, today's one right for web addresses covers both (Annex B, K34). On failure show the step, reason and next action. Cancelling setup leaves the active address alone.

**98.** As an administrator, I want to hear before I start that the address must point straight to Asym, so that I do not add records twice. [D4]

- The address must point straight to Asym. With a service in front of it, such as Cloudflare's proxy, Asym could not tell the ministry from a stranger who passes the traffic on, and refuses it.
- The page says this before it shows the first record, and tells how to switch such a service off for this one name.
- The setup checks where the address points, and refuses any other destination.
- It asks the hosting company for the records of Asym's own project and shows those, instead of fixed ones.

**99.** As an administrator whose website stands with another company, I want to use a name only for connections, so that our website can stay where it is. [D4] (default)

- The ministry can connect a name such as `connect.example.org`. No public website in Asym is needed for it. The name belongs to the site record that Asym makes for every ministry.
- A visitor sees a plain page that says what the address is for, and nothing else. Check that page for Asym's answer instead of looking for a ministry front page.
- The page warns that this name is then the main address, and that a later change of it ends every connection.

**100.** As a builder at Asymmetric.al, I want the setup to open only when its own conditions are met, so that no ministry connects an address that is not safe. [#2877; D4]

- Items 70 to 80 of #2877 are settled first. Made-up data does not waive any of them. Tests prove for administrators, other staff and the operator what each may do with a name. The lists of web addresses in all hosted environments agree.
- The setup reads the hosting company's real records and checks where an address points (story 98).
- The operator can start the first proof. Only Asym's own fresh DNS challenge counts. A host's verification, certificate, screenshot or email never substitutes. Serve nothing for an unverified ministry. Only an active home domain serves assistants. The first active name of the ministry's main site becomes its home domain.
- _Built by:_ Phase 24 owns the domain steps. After the launch, Phase 46 automates the mail sender, DNS checks, certificates and the change without a break. The first ministries get help by hand.
- Before a ministry's name goes live, tests show that no page for sign-in, no return address of a sign-in, no signed-in page and nothing that sets or renews a session answers there. A ministry with a running website needs a proven way to move its name without a gap.
- Before the first real key, test a failed check, diversion and loss separately. Test the pause before use if approved. Try renewal with Claude and ChatGPT told to try again later before building that pause (default).

**101.** As a reviewer, I want a key to work only at the address for which it was made, so that no other address can use it. [ADR-0224; ADR-0240 §3; ADR-0243]

- Asym's app checks each request against both the key's address and its ministry's active home domain, including the current claim on that name. The database relies on the app for the incoming address. The app takes it from the name that the hosting company has proved, never from a `Host`, `Forwarded` or `X-Forwarded-Host` value that a caller can set (ADR-0193). A wrong, old or foreign address gets the same answer as an unknown key.
- The MCP server (`/api/mcp`), the API (`/api/v1`) and the description that leads to the sign-in (`/.well-known/oauth-protected-resource`) answer there alone. Other `/.well-known` addresses, with which the hosting company proves a certificate, stay with that company. Nothing can be read under either of Asymmetric.al's own names.
- Only a key for that ministry opens its data. A browser session cannot. Reserve the program addresses and check for existing pages before opening them.
- At that address a program learns where to sign in. It starts a connection, renews its key and gives it back at Asym's own address, where Mission Control runs (Decision 9). So no renewal key reaches the ministry's address. Asym still checks that address at every renewal. The person signs in and allows only at Asym (story 74).
- These doors are an explicit exception to the public website rule. No page on a ministry name runs a service worker, a script that stays in the browser. Release instructions keep the switch for all apps on one name unset in every environment.

**102.** As an administrator, I want Asym to check that our address still works, so that a fault or a theft is noticed. [D4]

- An address counts as working only when it points straight to Asym and Asym answers there. One without the other is not enough.
- Asym checks both each time an assistant asks for a new access key. That is at least every 30 minutes while it is in use.
- Extend the existing six-hour check to cover both and send messages. Today it sends none. Part 12's general check does not replace this one.
- Keep the first failure time until recovery, the last result and time. Where two checks overlap, the one that began later counts. Record a failed look-up as "could not check".
- When somebody deletes the check record after the setup, nothing happens.
- These checks lower the risk and do not replace a report. The page says: "If this name is no longer yours, report it at once." (default) story 107 says what happens then.

**103.** As a staff member, I want my assistant to go on by itself after a short fault, so that nobody has to connect again because of it. [D4]

- When the address does not answer, gives a wrong answer, or cannot be looked up, the ministry's assistants wait. Allow no new access while control is uncertain. The fault alone ends no connection. Ordinary deadlines continue. Waiting changes keep their deadlines in Asym (story 127).
- An app asks for a new key at Asym's own address, which still answers. It is told to try again later, and never to connect again.
- When both checks pass again, assistants still waiting go on at their next request. A pause or an end takes precedence.
- The list shows "Waiting: your web address isn't answering" on each affected connection, with who can repair it (default).

**104.** As an administrator, I want to hear when our address stays broken, so that I can repair it before the next board meeting. [D4]

- The administrators see the state in Asym as soon as a check has failed, with what Asym saw and the next step.
- If it still fails one day after the first failure, they get an email. It is not repeated daily. One message follows when the address works again (default).
- Alert the operator's support people at the first failed check. Record when each alert was sent to avoid repeats. In a copy that somebody else runs, that operator arranges it.
- The message goes to mailboxes outside the failing name where Asym knows one, and it always stands in Asym as well (default).

**105.** As a support person at the operator, I want a fault of our own to look like one, so that no ministry pays for it. [D4]

- When the addresses of three or more ministries fail within 30 minutes (default), Asym treats it as its own fault and alerts its own staff at once.
- Nobody is paused or ended because of it, and the administrators are told that the fault is not theirs.
- Assistants wait and go on by themselves, as in story 103.

**106.** As an administrator, I want our assistants to pause when our address points somewhere else, so that a stranger gets nothing and nobody has to connect again after a false alarm. [D4] (proposal)

- While checking, apply story 103. Require two sightings 5 minutes apart (default). Rule out a shared fault first (story 105). Then every assistant of that ministry pauses, and the access keys already given out stop working too.
- A paused app is told to try again later, and not to connect again. The list says "Paused: your web address points somewhere else" (default).
- The pause ends only when a person with the right to manage web addresses, usually an administrator, says with a recent password that the address is theirs, and both checks pass. From the first change that assistants may make, which is the draft page, a new check record is needed as well.
- A pause never lifts by itself. Surviving connections resume without another Allow. Proof that a stranger controls the name ends its sessions and connections even during a pause (story 107).
- The pause is a state of its own in the database. It does not use the rules that end connections for good.
- Until the founder has said yes it is not built. Such an address then does not count as working: assistants get no new key, and story 107 applies on loss.

**107.** As an administrator, I want to report our address as lost or to set a new one, so that nobody who gets the old name can use our connections. [D4]

- Only a person with a recent password and the right to manage web addresses, usually an administrator, can press **Report as lost**. Setting a new main address needs the right to activate them. Before either, the page says how many connections will end.
- In the same step close the old address to use and end every connection made through it, even in a move between hosts. Approvals keep their deadlines. When the new address works, each owner with approval gets a link back to Asym to reconnect.
- Giving up the name also ends its connections. A new main address passes all checks of the setup before it takes the place of the old one.
- A name that has lapsed or points somewhere else serves nothing for the ministry. That alone ends no connection (story 106). Proof of a stranger's control counts as loss immediately. Block use of that claim and end its sessions. Accounts at Asym remain, subject to story 108.
- After a loss the operator starts the new name with the ministry. A ministry may keep a spare name ready for a loss. Only one name serves connections.
- For removal, and for a move of a name between two sites of the same ministry, Phase 31 registers its doors with Phase 24 as a critical path (ADR-0197, ADR-0198). For each name answer 'still needed' while a door or connection depends on it, otherwise 'free'. Until all owners give current, clear permission, block removal. Show what still needs the name.
- Only a person with the separate right to remove web addresses and a recent password may start removal. Block new connections from that moment. Keep the name closed. Never detach while DNS points to Asym. Release only after the host confirms removal.
- Even the same name needs new proof and setup. No earlier sign-in, connection, key, right or saved response follows it to a new holder, including the old sign-in description.

**108.** As a staff member, I want to choose a new password after our address was lost, so that a false sign-in page that I may have seen does no more harm. [D4]

- Everybody who signed in through an assistant since the loss has to choose a new password. The message says why.
- The administrator names the day of the loss. If nobody knows it, Asym takes the last check at which the address still worked (default).
- The old password stops at once (default). No link for a new password goes to a mailbox on the lost name until somebody at the operator has confirmed the person.
- A person with a mailbox elsewhere on record gets the link there.

**109.** As an administrator, I want to hear 30 days before our web name runs out, so that we do not lose it by an unpaid bill. [D4]

- Administrators get an email and a notice 30 days before the end of the name, with the date and what depends on it. A second one comes 7 days before (default).
- Some names publish no such date. The page then says "We can't see when this name runs out. Please check it yourself." (default)
- When the public record shows that the name was registered again after the setup, Asym treats that as a loss, as in story 107 (default). Nobody has tested this yet. It is tried with made-up names first, and it is not switched on if it takes an ordinary renewal for a loss.

### What may come next

**110.** As a missionary, I want my own assistant one day, so that it can help me with my own supporters. [D3; ADR-0240]

- Not opened yet. ADR-0240 allows it. It comes after staff's assistants, with pages and approvals of its own. The order set with D1 names the first job of a missionary's assistant: the missionary's own task list.
- Such an assistant will belong to a person inside a ministry. A missionary cannot open a connection for a ministry of their own. They choose from the staff's checked list (default).
- It sees only what the missionary may see of their own supporters. No ministry can open other missionaries' supporters, the other parts of a split gift, anonymous givers, payment data, notes for staff or about care, and contact data of givers who gave through a church.
- Somebody who is staff, missionary and giver at once never has the rights of all three in one request, and neither has their assistant.
- Recheck access to private missionary updates on every request by a missionary's or giver's assistant. The missionary confirms changes in their own Asym app. Staff cannot do it for them.

**111.** As a giver, I want my own assistant one day, so that it can tell me about my own gifts. [D3; ADR-0240]

- Not opened yet. Givers come last, after missionaries.
- Before that it has to be settled whether a change to a giver's own monthly gift needs a yes.
- A giver allows and confirms inside their own Asym app. No page, including approval, reveals their other ministries. Staff cannot confirm for them.

### Fixed words on screens

Words marked "settled" come from the decisions and their agreed screens. The others are starting texts (default) that are tested with staff. "Claude" stands for the app that was chosen. On screens the monthly giving page is called "the monthly giving summary".

| Where                         | Words                                                                                                                          | Status             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| Monthly giving page           | **Use with my AI assistant**                                                                                                   | settled            |
| Ask                           | "Use Claude with Asym?" "Claude can read" "Claude can't" "Good to know"                                                        | default            |
| Ask, at Totals without drafts | "Open giver records, see single gifts or change anything" (under "Claude can't")                                               | default            |
| Ask                           | **Ask for approval**                                                                                                           | settled            |
| Approve                       | "Let Miriam's Claude read the monthly giving summary?"                                                                         | settled            |
| Approve                       | "Claude can read" "Where it goes" "How long" **Decline** **Approve**                                                           | default            |
| Connect                       | **Connect Claude**                                                                                                             | settled            |
| Connect                       | "Claude is approved" "Claude will open with Asym's details already filled in. Choose **Continue**, **Add**, then **Connect**." | default            |
| Allow                         | "Only allow this if you just chose Connect in Claude."                                                                         | settled in meaning |
| Allow                         | "Let Claude read the monthly giving summary?" "You're signed in to Asym as Miriam." **Don't allow** **Allow**                  | default            |
| Use                           | "One step left" **Copy question**                                                                                              | default            |
| List                          | **Stop**                                                                                                                       | settled            |
| List                          | **Turn off for everyone**                                                                                                      | settled            |
| List                          | "AI assistants" "Approved, not connected yet" "Waiting for you" **Review** **Cancel**                                          | default            |
| Yearly question               | "Keep for another year?"                                                                                                       | settled            |

### States and what changes them

| Thing                        | States                                                                                               | What changes them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Request and approval         | asked → approved, declined or withdrawn; approved → ended                                            | An administrator decides, or story 69 records approval by notice. The owner can withdraw. Asym withdraws on departure, lost rights, ID removal or shutdown for everyone. An approval ends after a year without a new yes, after 90 days without use, by an administrator's Stop, by the owner's Cancel, when assistants are turned off for everyone or the app's ID is removed, or when the owner leaves or loses the required right                                                                                                                                                                          |
| Connection                   | started → allowed → connected → ended. Off after a restore → connected or ended (story 633, default) | The app starts it (15 minutes). Refusal or timeout ends the attempt. The owner allows it. The app collects its key (60 seconds). It ends with its approval, by the owner's or an administrator's Stop, after 90 days without use, when the person's role changes, when their sign-in is locked or reset after a break-in, when the app's ID is removed, on key withdrawal or misuse (Part 4), when the app gives back its key, or when the web address is lost or replaced. After a restored backup it stays off until its owner confirms it once (story 633, default). Until that is built a restore ends it |
| Connection, beside its state | waiting; paused (proposal)                                                                           | Waiting begins and ends with the checks of the address. Paused begins when the address points somewhere else, and ends only by a person (story 106)                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Web address                  | not set up → being set up → active → lost or replaced → removal in progress → removed                | The ministry and the operator set it up. A person with the right for that step reports it lost or activates another (story 107). "Not answering" stands beside "active" and is no state of its own                                                                                                                                                                                                                                                                                                                                                                                                            |
| Assistant                    | live → ended                                                                                         | Made for one owner and app. End with the last approval or when stopped as an identity. Replacing it always makes a new one                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Assistants in the ministry   | off → on → turned off for everyone → on                                                              | The first approval turns them on. After "Turn off for everyone" only **Turn on again** does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Every end is final and keeps its cause, time and who acted. An earlier stop or expiry wins over renewal.

### Limits and starting values

"Founder" means settled with that decision, and not objected to.

| Value                           | What it limits                                                                                                         | Status                                                     |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 1 year                          | An approval and its connections before renewal                                                                         | founder (D3). Merged connections last at most 90 days      |
| 90 days                         | Without use for each approval and connection                                                                           | founder (D3). Merged renewal keys end after 35 days unused |
| 1 yes                           | One person, one app, one reading level or one draft permission                                                         | founder (D3, D6, D21)                                      |
| 30 and 7 days before the end    | Yearly question. Tell the owner 7 days before expiry and at expiry if unanswered                                       | default                                                    |
| No automatic expiry             | An open request. It shows its age                                                                                      | default                                                    |
| 2 working days                  | Until a waiting person is told to talk to an administrator                                                             | default                                                    |
| Up to 3                         | Named people who are told about requests                                                                               | accepted                                                   |
| 300 characters                  | The reason for a no                                                                                                    | default                                                    |
| 10 minutes                      | Maximum age of any required recent password check here. A fresh sign-in counts                                         | founder (D3), accepted (ADR-0240)                          |
| 15 minutes, 60 seconds          | A request to connect. The code after Allow                                                                             | merged code                                                |
| 50, 5, 20 an hour               | Live assistants of a ministry. Live connections and open codes together per assistant. Attempts of a person to connect | merged code                                                |
| 90 days                         | Ended lines in the list                                                                                                | merged code                                                |
| 24 months                       | The history of approvals and connections, from their end. Each read, from its day                                      | default                                                    |
| 7 days, 48 hours                | Time to prove the name. Time for a record to appear                                                                    | accepted                                                   |
| Each new key, and every 6 hours | Checks of the web address                                                                                              | founder (D4)                                               |
| 30 seconds, 4 presses           | Phone decision target and ordinary path to opening the app                                                             | default                                                    |
| 10 seconds                      | Time between checks on the Connect page                                                                                | default                                                    |
| 500 characters                  | Optional reason for an administrator's Stop                                                                            | merged code                                                |
| 1 working day                   | Operator reminder during setup                                                                                         | default                                                    |
| 30 minutes                      | Life of an access key while in use                                                                                     | merged code                                                |
| 1 Legal Entity                  | Each connection                                                                                                        | accepted                                                   |
| 1 day                           | Until administrators get an email about a failing address                                                              | founder (D4)                                               |
| 3 ministries in 30 minutes      | Taken as Asym's own fault                                                                                              | default                                                    |
| Twice, 5 minutes apart          | Until an address counts as pointing somewhere else                                                                     | proposal, 5 minutes default                                |
| 30 days, then 7 days            | Before a web name runs out                                                                                             | founder (D4), second message default                       |

### What this part does not do

- It does not say what an assistant may change (Part 3), what it may read about giving or how the team lines are set (Part 1), or how a program signs in and proves its name (Part 4).
- It opens nothing to missionaries or givers.
- It cannot show whose AI account is used, take back what an AI company has received, or stop somebody from copying the page into an AI app by hand.
