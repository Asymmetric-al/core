# Who can answer, who covers an inbox, and who has a conversation

Built by AL-1668 (`20270357366795`), for REQ26-D06-R02 and the first part of
REQ26-D06-R09. The rest of D6 (turns, limits, rules per inbox) is not built.

## Who can answer

A tenant administrator says who is a Support agent, under **Support settings →
Collaborators**. Before this release only somebody with access to the database could.

- A Support agent may answer people, hand a conversation to Member Care, get conversations
  and cover an inbox. Everybody else on staff can still open Support Hub and assign a
  conversation to an agent.
- Their name and sign-in address stand on their notes, in the lists and under their replies.
  So a field worker whose identity is protected can't become one, and neither can somebody
  without a name.
- A field worker whose identity is protected after they became an agent stays one. Their
  replies by email then carry the name of their public pages, or none, and no address. The
  lists, the menu to assign and their notes still show the name and address saved before
  that. What should happen then is not decided.
- Core never takes over an older agent row because the address is the same: that address may
  have belonged to somebody else. The administrator is told, and the row has to be sorted
  out by hand.
- Switching somebody off keeps their row, their conversations and their history. They can't
  answer or get conversations from then on, and don't count as cover. A reply of theirs that
  still waits to leave is not sent, and doesn't leave when they are switched on again.

## Who covers an inbox

A tenant administrator names the people under **Support settings → Inbox**. They look
after the conversations nobody has taken.

- Covering an inbox gives no access, and nobody loses any. Only Support agents can be
  chosen.
- The people of an inbox find its work with the
  [inbox filter](unassigned.md#one-inbox), where the inboxes they cover come first.
- A person counts only while they are live staff of the organization and a Support agent.
  When that ends, they stop covering at that moment, without a clean-up. If it starts again,
  they count again.
- An inbox that has people is never saved with nobody. An inbox can still end up with
  nobody, because its people left, or because nobody was ever chosen. Support Hub then says
  so to all staff: above the conversations when the inbox is opened, below them when it
  happens while the inbox is open. It looks again every minute. New messages still arrive
  and wait there.
- When Support Hub can't read who covers the inboxes, it says that, and offers to try again.
- Two administrators who change the same inbox at once: the second one is refused, sees what
  the first one saved, and keeps their own choice to save again or discard.

Teams can't cover an inbox yet, because a team has no members in Core.

## Who has a conversation

`assign_support_conversation` changes the person and writes the history line in one
transaction. The browser sends who had the conversation when the menu was opened.

| What happened                                        | What it becomes               |
| ---------------------------------------------------- | ----------------------------- |
| Two people take the same conversation                | the second is told who has it |
| The same request arrives twice, also after an undo   | one change, one history line  |
| The agent is inactive, or no longer works here       | refused; choose somebody else |
| The conversation went to Member Care in the meantime | not found                     |
| The page is from before this release                 | asked to reload it            |

The refusal names whoever has the conversation as Core names staff today, not by the name
saved with the agent. A field worker whose identity is protected gets the name of their
public pages. If those show none, the refusal says only that somebody has the conversation.

The menu and **Round-robin assign** offer only agents who can take a conversation. Any of
them can get one, also an agent who covers no inbox. **Assign to me** for several
conversations at once takes only those that nobody has.

An assignment changes no reply by email. A draft stays with the person who wrote it, and a
reply that already waits to leave goes out once.

A conversation keeps its team, and the history names it. Core can't check whether a person
fits a team, because a team has no members. Nothing in Support Hub puts a conversation with
a team yet.

**Unassigned** lists all unfinished work that nobody has, also when it is snoozed, old, or
only with a team. **Mine** keeps what somebody took until it is resolved, also when it is old.
[The conversations nobody has](unassigned.md) describes both.

## History

Every change is a line: `support_audit_log` for agents (`agent_changed`) and cover
(`inbox_cover_changed`), `support_assignments` for conversations. The ID of the line is the
ID of the request. That is how a repeated request is recognized.

Two older ways still write an assignment directly: a macro that assigns
(`support_run_macro`), and the release before this one. `authenticated` therefore keeps
its rights on `support_conversations.assignee_agent_id` and `support_assignments` for now.
