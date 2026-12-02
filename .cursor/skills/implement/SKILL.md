---
name: implement
description: "Implement a piece of work based on a spec or set of tickets."
disable-model-invocation: true
---

Implement the work described by the user in the spec or tickets.

If the user passes a ticket reference, fetch it from the issue tracker and state its title before starting. If the reference is ambiguous, ask.

Apply Core `tdd` at an established public seam. Ask only when material behavior or the seam is ambiguous.

Run each changed test and use `node scripts/verify/tests-naming-changes.mjs --run` to find its callers in tests. Follow the local checks in `docs/ci.md` (“Local checks before a handback”) and size review using `docs/ai/rules/general.md`.

Once done, call the Skill tool with "code-review" to review the work.

Commit to the current branch when the task authorizes committing, following the repository commit and verification rules.
