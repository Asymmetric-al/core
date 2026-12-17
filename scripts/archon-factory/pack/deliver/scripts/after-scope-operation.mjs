import { planCheckpoint } from "../../.shared/workitem.mjs";
import { snapshotAcceptanceBaseline } from "./define-logic.mjs";
import {
  hasScope,
  parkingStop,
  planScopeStages,
  protectedBlock,
  protectedTouches,
  reserveAreas,
  scopedBrief,
  validateScope,
} from "./scope-logic.mjs";

export async function afterScope(
  round,
  { input, emit, workItem, writeWorkItem, assignment },
) {
  const claim = round.ledger.read("claim");
  const context = round.ledger.read("context");
  const scope = input("scope");
  const stop = (reason, ledger) => {
    round.ledger.write("after-scope", {
      define: false,
      build: false,
      stopped: true,
      reason,
      ...ledger,
    });
    emit({
      proceed: "no",
      define: "no",
      build: "no",
      ezra_assignment: "",
      reason,
    });
    process.exit(0);
  };

  let document = await workItem(round);
  const value = document.value;
  const allowProtected = (await round.archon.get("core/scope")).value
    ?.allowProtected?.[String(round.issue)];
  let brief = value.brief;
  const newScope = claim.route === "initial" || Boolean(scope);
  if (newScope) {
    const checked = validateScope(scope, { allowProtected });
    if (!checked.ok) stop(checked.reason, { blocked: checked.blocked });
    brief = scopedBrief(scope, checked, context.fingerprint);
  } else if (!hasScope(brief)) {
    stop("No recorded scope for a follow-up round", {
      blocked: { code: "no-brief", detail: "Retry from the initial route" },
    });
  } else {
    const touches = protectedTouches(
      [...brief.source_paths, ...brief.test_paths],
      allowProtected,
    );
    if (touches.length)
      stop("The recorded scope reaches protected repository policy", {
        blocked: protectedBlock(touches),
      });
  }

  const reservation = await reserveAreas(round.archon, {
    issue: round.issue,
    areas: brief.shared_areas,
  });
  if (reservation.kind === "parked") {
    const parked = parkingStop(reservation);
    stop(parked.reason, parked.ledger);
  }
  if (claim.route === "feedback" || claim.route === "deliver") {
    round.ledger.write("after-scope", { define: false, build: false });
    emit({
      proceed: "yes",
      define: "no",
      build: "no",
      ezra_assignment: "",
      reason: `Shared-area gate passed for the ${claim.route} round`,
    });
    process.exit(0);
  }
  if (newScope) {
    await writeWorkItem(
      round,
      planCheckpoint(document, {
        runId: round.runId,
        fields: { brief },
        now: round.now(),
      }),
    );
    document = await workItem(round);
  }

  const plan = planScopeStages({
    route: claim.route,
    brief,
    contextChanged: context.changed,
    fingerprint: context.fingerprint,
  });
  brief = plan.brief;
  if (plan.briefChanged)
    await writeWorkItem(
      round,
      planCheckpoint(document, {
        runId: round.runId,
        fields: { brief },
        now: round.now(),
      }),
    );

  const runContext = round.context.read();
  round.context.write({
    ...runContext,
    nodes: {
      ...runContext.nodes,
      define: {
        ...runContext.nodes.define,
        write: [{ root: round.where.repo, globs: brief.test_paths }],
      },
      build: {
        ...runContext.nodes.build,
        write: [{ root: round.where.repo, globs: brief.source_paths }],
        denyWrite: [{ root: round.where.repo, globs: brief.test_paths }],
      },
    },
  });

  const acceptanceBaseline = plan.define
    ? await snapshotAcceptanceBaseline({
        git: round.git,
        repo: round.where.repo,
        sourceGlobs: brief.source_paths,
        testGlobs: brief.test_paths,
      })
    : undefined;
  const ezraAssignment = plan.define
    ? assignment(value, brief, plan.stage)
    : "";
  round.ledger.write("after-scope", {
    define: plan.define,
    build: plan.build,
    stage: plan.stage,
    contextChanged: plan.briefChanged,
    ...(acceptanceBaseline ? { acceptanceBaseline } : {}),
  });
  emit({
    proceed: "yes",
    define: plan.define ? "yes" : "no",
    build: plan.build ? "yes" : "no",
    ezra_assignment: ezraAssignment,
    reason: plan.reason,
  });
}
