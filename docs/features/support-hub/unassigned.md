# The conversations nobody has

Built by AL-1668 (`20270357366798`), for the Unassigned view of REQ26-D06-R02 and the paging and
counting that REQ26-D03-R13 asks of it. The rest of both is not built.

A person finds the work of the inbox they cover here, takes it, and has it under **Mine** until it is
resolved.

## What is in it

Every conversation in the organization that no agent has and that is not resolved.

- **Snoozed work counts.** It keeps its status and shows its reminder, or that the reminder has
  passed. Pending work counts too.
- **A team is not a person.** A conversation that only a team has is still unassigned.
- **[A request made by phone or in person](recorded-requests.md) counts**, like an email. The search
  also finds how to reach the person, as in the other views.
- **Age doesn't matter.** Unassigned looks at all conversations. The other views look at the 2,000
  most recently updated ones, except that [Mine](#what-somebody-took) has everything unfinished. When an
  organization has more than 2,000, a note above the inbox says so.
- **Who has it decides, not whether a name could be read.** A conversation whose agent can't be shown
  is not in it.

Looking changes nothing. Searching, opening and reading leave a conversation with nobody until
somebody assigns it.

## One inbox

An organization with several inboxes gets an **Inbox filter** beside the search.
[Covering an inbox](inbox-cover.md#who-covers-an-inbox) gives no access and hides nothing, so the
filter only helps to find the work:

- The inboxes a person covers come first, under **You cover**. Whoever covers none gets one plain
  list.
- It narrows every view, the count on each tab, the search and **Load more conversations**.
- It stays in the address of the page, so a refresh or a link keeps it. A saved view keeps it too.
- As long as no inbox is chosen, each conversation in Unassigned says which one it is in. The table
  has an Inbox column for that, in place of the Assignee column. **Columns** switches either on and
  off. Both together need a wide screen, otherwise the table shows cards.
- It is there with two inboxes or more. When a link names an inbox that doesn't exist, the filter
  says **Inbox unavailable** and can be cleared.
- When the names of the inboxes can't be read, a note says so and offers another try. Until then the
  filter and the names on the conversations are missing. Only an inbox that was already chosen still
  shows, as **Inbox unavailable**.

One inbox can be chosen at a time.

## What somebody took

Taking a conversation moves it from Unassigned to **Mine**, and there it stays until it is resolved or
handed on. How many other conversations change in the meantime doesn't matter, and neither does a
reminder that passes: the conversation then says **Reminder passed** and keeps its status.

- `GET /api/admin/support/conversations` answers the 2,000 most recently updated conversations. When
  there are more, `restOfMine` has the unfinished ones of whoever asks that are not among them.
- Mine, its count and the **For you** note use both. So does the assignee filter when somebody chooses
  themselves. Resolved conversations count only while they are among the 2,000.
- Mine never stops short without saying so. When the rest can't be read, the whole read fails and
  says that. When Core can't read which agent somebody is, Mine says that it could not load, and its
  tab shows no number.

## Who sees what

The list and its counts are read with the caller's own session, under the same row rules as every
other Support read. Another organization's work is not in them.

Handing a conversation to Member Care takes it out of Support, so no list or count finds it
afterwards. The window it was handed over from drops it at once. Another open window drops it at its
next read, within a minute.

## How it is read

`GET /api/admin/support/conversations/unassigned` calls `public.unassigned_support_conversations`.
One statement answers the page, the total and the total of each status, so they can't disagree.

- Status, inbox, labels and search narrow the work before it is counted and paged.
- A page holds 100 conversations, the last updated first. When times are equal, the ID decides.
  **Load more conversations** brings the page after the last one shown.
- A conversation that changes while somebody is paging moves to the top. The view is read again every
  minute and when somebody comes back to it, with as many pages as were open.

## Counts

The tab counts what matches the filters. The card above counts everything nobody has. On the board,
each lane counts its whole status and not only the cards that are loaded. While a count is unknown, no
number is shown: it is never zero because a read failed.

## Not built

- Unassigned work in the reports, which still look at the 2,000 most recently updated conversations.
- Sorting by who has waited longest, and a filter for whose turn it is.
- A complete list for All, Past due and Escalated, for a colleague's conversations, and for the
  search in those.
- Several inboxes at once in the filter, and a filter that starts on the inbox a person covers.
