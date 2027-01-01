import type { FullResult, Reporter } from "@playwright/test/reporter";

import { journeySteps } from "./journey-steps";

type Step = { title: string; results: { status: string }[] };

export default class NothingSkipped implements Reporter {
  private steps: Step[] = [];

  onBegin(_config: unknown, suite: { allTests: () => Step[] }) {
    this.steps = suite.allTests();
  }

  async onEnd(
    result: Pick<FullResult, "status">,
  ): Promise<{ status: FullResult["status"] }> {
    const required = Object.values(journeySteps);

    const incomplete = required.filter((title) => {
      const matching = this.steps.filter((step) => step.title === title);
      const attempts = matching[0]?.results;

      return (
        matching.length !== 1 ||
        attempts?.length !== 1 ||
        attempts[0]?.status !== "passed"
      );
    });

    if (this.steps.length === required.length && incomplete.length === 0) {
      return await Promise.resolve({ status: result.status });
    }

    console.error(
      `Expected each of the ${required.length} one-gift cases to pass once. Received ${this.steps.length} cases. Check ${incomplete.join("; ") || "unexpected cases"}.`,
    );

    return { status: result.status === "passed" ? "failed" : result.status };
  }

  printsToStdio() {
    return false;
  }
}
