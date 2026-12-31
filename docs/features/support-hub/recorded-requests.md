# A request made by phone or in person

Built by AL-1835 (`20270357366796`), for a first part of REQ26-D26: R01, R08, R09, R10 and
R24. It is off until `SUPPORT_REQUESTS_ENABLED` is `true`.

## Recording one

A Support agent opens **Record a request** from the inbox. They say how the person asked, what
it is about and what the person wanted, and choose the inbox that looks after it. Who asked, how
to reach them and when they asked may stay empty. Core says so later instead of guessing.

- The request becomes one open conversation that nobody has. It is in
  [Unassigned](unassigned.md) until somebody takes it. What staff wrote is its first internal
  note. Only staff see it.
- No email is written or sent, now or later. Core stores what staff were told about how to reach
  the person as plain text. It doesn't check it, and never writes to it.
- It isn't linked to a person in the CRM, and creates none.
- The day the person asked is kept as a day. A time is kept only when staff know it. Neither can
  be in the future. When Core recorded the request is a separate time. Where the clocks change, a
  time that was skipped or came twice is refused, because it names no single moment.
- The note names the agent as the rest of Core does. A field worker whose public pages must not show
  who they are gets the name of those pages, and no address or picture.

| What happened                                           | What it becomes                       |
| ------------------------------------------------------- | ------------------------------------- |
| The answer is lost, and staff send the request again    | one conversation, and it opens        |
| The same request arrives with other details             | refused; the first one stays as it is |
| The inbox is gone, or nobody covers it any more         | refused; choose another one           |
| The request went to Member Care, and then arrives again | not found; it doesn't come back       |
| Somebody is no Support agent, or was switched off       | refused                               |

While nobody covers the chosen inbox, the form says so, and what to do. An administrator gets a link
to the page where they choose somebody, in a new tab. Everybody else is told to ask one. What staff
wrote stays in the form. The form looks again every minute, and when they come back to the tab, so
they can send the request as soon as somebody covers the inbox.

## Working on one

It is a conversation like any other: it can be assigned, labelled, moved, snoozed, resolved and
handed to Member Care. It differs in this:

- There is no reply. The database refuses to store an email in it. Staff add internal notes.
- Notes don't count as messages, so it doesn't count as waiting for an answer, and no response
  time runs.
- Lists and reports use the time it was recorded where an email conversation has the time of its
  messages.
- Member Care sees how the person asked, when, and how to reach them.

## An inbox without an address

A request needs an inbox. A tenant administrator adds one under **Support settings → Inbox**,
with a name and at least one person who covers it. It has no email address, so nobody can write
to it, and the database refuses a saved route for incoming email that leads to it. Two inboxes of one organization can't have the same name this way. The settings for email
appear only for an inbox with an address. While nobody is a Support agent, nobody can cover an inbox
either. The page then says so, and leads to where the administrator chooses an agent.

An email conversation that is moved to such an inbox can't be answered by email while it is
there, because an answer could not come back. The reply says so. A reply that still waits to
leave is not sent, and stays that way. A draft is kept, and can be sent once the conversation is
back in an inbox that receives email.

## Turning it on and going back

The release before this one can't read such an inbox or conversation. So turn the switch on only
when no older release is running or is one to go back to. The switch closes both ways to add
something. What is already recorded stays visible and can be worked on.

The two database commands don't know the switch. They check the same rights, so an administrator
or agent who calls them directly gets the same result as with the switch on. The release before
this one couldn't show what they add.

The migration can be taken back only while no recorded request exists, here or with Member Care,
and no inbox without an address.

## Not built

- starting from a person, gift or missionary, and showing related records;
- choosing who takes the request, or a reminder, while recording it;
- correcting a recorded request, and adding files to it;
- starting an email conversation from it;
- searching in what staff wrote, and archiving an inbox;
- deleting requests after a time: Core has no rule for that yet (REQ26-D17).
