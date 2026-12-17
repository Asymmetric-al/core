// Admit: validate Samson's choice against the recomputed frontier, preflight
// the owner's native profile, re-check intake and the authorized scope right
// before recording the durable assignment, and fire the first delivery round
// keyed by the assignment write's revision. The selector never holds the
// delivery run's lease.
import { observeAdmission } from "./admission-observations.mjs";
import { admit } from "./admit-operation.mjs";

await admit(observeAdmission);
