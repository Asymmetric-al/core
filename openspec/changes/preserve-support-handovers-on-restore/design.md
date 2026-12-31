## Context and goals

AL-2683 owns one ordered outbox, writer, retention policy and generation held outside the database. The 26 December amendment to AL-2346 keeps disposal separate. AL-2899 owns transfer, replies and access. This change covers new Support handovers during a running journal, on disposable loopback systems.

## Decisions

- Give each source a random identity in private storage before backup. Move its association to the private intake in the transfer transaction. A reusable text key, an intake born after backup and the absence of a Support row each fail to establish continuity.
- Compare the copy with an opaque checkpoint in the writer's head. Keep custody facts in Postgres. A waiting intake alone cannot establish a later case link, participant removal or reply. Only accept the original verified copy. A lost writer can be replaced from a matching backup if the interval after the cut is independently accounted for. Otherwise stay isolated.
- Check all positions, including retained local evidence after expiry. Keep this restriction out of the ordinary missing, closed and omission paths. Recheck before takeover. Restrict reports to anonymous positions. Do not give the application, agents or operators any new read surface.
- Keep the recovery environment inaccessible to readers, jobs and exports until a confidential review confirms current permissions and the interval through cutover. A database check cannot establish events never delivered to either copy.

- Separate cancellation from takeover. After custodians confirm the intact original, require its writer identity, the prior checkpoint and all retained decisions. Check present containment under the source lock, invalidate prior approvals with a fresh generation and publish the original's new checkpoint. A restored copy still needs its own successful replay and takeover. An identity match alone cannot rule out an in-place restore.

## Risks and rollback

The private check adds work proportional to the handovers being proved. Require a fresh journal for the new format. Reject incomplete coverage and keep the target offline. Test the guarded down migration only on an unused disposable installation. Keep active evidence and fix forward.
