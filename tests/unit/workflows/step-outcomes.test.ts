import { describe, expect, it } from "vitest";

import { runJobSteps } from "../helpers/step-outcomes";

const reads = (expression: string) => ({
  name: expression,
  if: `\${{ !cancelled() && ${expression} }}`,
  run: "true",
});

describe("the step simulator keeps a step's outcome and its conclusion apart (AL-2671)", () => {
  it("gives a failed step that continues on error the outcome failure and the conclusion success, and the job passes", () => {
    const excused = {
      id: "excused",
      name: "Fails and is excused",
      run: "false",
      "continue-on-error": true,
    };

    const outcomeFailed = reads("steps.excused.outcome == 'failure'");
    const conclusionFailed = reads("steps.excused.conclusion == 'failure'");
    const conclusionPassed = reads("steps.excused.conclusion == 'success'");
    const afterwards = { name: "Runs only while nothing failed", run: "true" };

    const run = runJobSteps(
      [excused, outcomeFailed, conclusionFailed, conclusionPassed, afterwards],
      { failing: [excused] },
    );

    expect(run.outcomes.get(excused)).toBe("failure");
    expect(run.outcomes.get(outcomeFailed)).toBe("success");
    expect(run.outcomes.get(conclusionFailed)).toBe("skipped");
    expect(run.outcomes.get(conclusionPassed)).toBe("success");
    expect(run.outcomes.get(afterwards)).toBe("success");
    expect(run.conclusions.get(excused)).toBe("success");
    expect(run.result).toBe("success");
  });

  it("gives a failed step without it failure in both, and the job fails", () => {
    const strict = { id: "strict", name: "Fails", run: "false" };
    const outcomeFailed = reads("steps.strict.outcome == 'failure'");
    const conclusionFailed = reads("steps.strict.conclusion == 'failure'");
    const afterwards = { name: "Runs only while nothing failed", run: "true" };

    const run = runJobSteps(
      [strict, outcomeFailed, conclusionFailed, afterwards],
      { failing: [strict] },
    );

    expect(run.outcomes.get(strict)).toBe("failure");
    expect(run.conclusions.get(strict)).toBe("failure");
    expect(run.outcomes.get(outcomeFailed)).toBe("success");
    expect(run.outcomes.get(conclusionFailed)).toBe("success");
    expect(run.outcomes.get(afterwards)).toBe("skipped");
    expect(run.result).toBe("failure");
  });

  it("gives a skipped step skipped in both, whatever it would have done", () => {
    const skipped = {
      id: "skipped",
      name: "Never runs",
      if: `\${{ false }}`,
      run: "false",
      "continue-on-error": true,
    };

    const conclusionSkipped = reads("steps.skipped.conclusion == 'skipped'");

    const run = runJobSteps([skipped, conclusionSkipped], {
      failing: [skipped],
    });

    expect(run.outcomes.get(skipped)).toBe("skipped");
    expect(run.conclusions.get(skipped)).toBe("skipped");
    expect(run.outcomes.get(conclusionSkipped)).toBe("success");
    expect(run.result).toBe("success");
  });
});
