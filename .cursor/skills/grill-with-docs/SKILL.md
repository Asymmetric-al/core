---
name: grill-with-docs
description: A relentless interview to sharpen a plan or design, which also creates docs (ADR's and glossary) as we go.
disable-model-invocation: true
---

<!-- CORE-OVERLAY-START -->

## This repository (Asymmetric-al/core)

At the start of every discovery session, run the read-only Q21 hold check:

```bash
node scripts/github/q21-hold-check.mts
```

It prints the state of #2347 and #2087 and changes nothing on GitHub. Record
what it prints in the session's working record. If it exits 1, tell the
founder what each `SIGNAL` line says before you go on. If it exits 2, say
which issue could not be checked.
Never change a label, an assignment or either issue, and never release the
hold: those are the founder's own actions.

<!-- CORE-OVERLAY-END -->

Call the Skill tool twice, for "grilling" and "domain-modeling".
