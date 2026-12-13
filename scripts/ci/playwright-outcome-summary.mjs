import path from "node:path";

export const TIMING_ANNOTATION = "timing";

const LISTED_PER_SECTION = 50;
const TIMINGS_PER_ATTEMPT = 12;
const TIMING_LENGTH = 200;

function seconds(milliseconds) {
  return Number.isFinite(milliseconds)
    ? (milliseconds / 1000).toFixed(1) + " s"
    : "an unknown time";
}

function finalStatus(test) {
  return (test.results ?? []).at(-1)?.status;
}

function passedOnRetry(test) {
  return (
    finalStatus(test) === "passed" &&
    (test.results ?? [])
      .slice(0, -1)
      .some((result) => ["failed", "timedOut"].includes(result.status))
  );
}

export function classifyTest(test) {
  const outcome = test.outcome();

  if (outcome !== "flaky" && finalStatus(test) === "interrupted") {
    return "notFinished";
  }

  switch (outcome) {
    case "flaky":
      return "flaky";
    case "unexpected":
      return "failed";
    case "expected":
      return test.expectedStatus === "failed" ? "failedAsExpected" : "passed";
    default:
      return test.expectedStatus === "skipped" ? "skipped" : "notFinished";
  }
}

function attemptsOf(test) {
  return (test.results ?? []).map((result, index) => ({
    label:
      "attempt " +
      ((result.retry ?? index) + 1) +
      " " +
      result.status +
      " in " +
      seconds(result.duration),
    timings: (result.annotations ?? [])
      .filter((annotation) => annotation.type === TIMING_ANNOTATION)
      .slice(0, TIMINGS_PER_ATTEMPT)
      .map((annotation) =>
        String(annotation.description ?? "").slice(0, TIMING_LENGTH),
      ),
  }));
}

export function testName(test, cwd = process.cwd()) {
  const file = path.relative(cwd, test.location.file).split(path.sep).join("/");

  const titles =
    typeof test.titlePath === "function" ? test.titlePath().slice(3) : [];

  const project = test.parent?.project?.()?.name;

  return (
    file +
    ":" +
    test.location.line +
    (project ? " [" + project + "]" : "") +
    " " +
    (titles.length ? titles.join(" › ") : test.title)
  );
}

function section(heading, tests, describe) {
  if (!tests.length) {
    return [];
  }

  const lines = [heading];

  for (const test of tests.slice(0, LISTED_PER_SECTION)) {
    lines.push("  " + testName(test), ...describe(test).map((l) => "    " + l));
  }

  if (tests.length > LISTED_PER_SECTION) {
    lines.push(
      "  … and " +
        (tests.length - LISTED_PER_SECTION) +
        " more; the job log lists every test.",
    );
  }

  return lines;
}

function counted(parts) {
  return parts
    .filter(([count]) => count > 0)
    .map(([count, word]) => count + " " + word)
    .join(", ");
}

export function summarizeRun(tests, status) {
  const by = {
    passed: [],
    flaky: [],
    failed: [],
    failedAsExpected: [],
    skipped: [],
    notFinished: [],
  };

  for (const test of tests) {
    by[classifyTest(test)].push(test);
  }

  const incomplete =
    status === "interrupted" ||
    status === "timedout" ||
    by.notFinished.length > 0;

  let headline;

  if (!tests.length) {
    headline =
      "No tests ran (" +
      status +
      "): none was collected, or setup failed before the first one. The flaky count is unknown.";
  } else if (incomplete) {
    const finished = counted([
      [by.failed.length, "failed"],
      [by.flaky.length, "flaky"],
      [by.passed.length, "passed"],
      [by.failedAsExpected.length, "failed as expected"],
      [by.skipped.length, "skipped"],
    ]);

    headline =
      "Run incomplete (" +
      status +
      "): " +
      by.notFinished.length +
      " of " +
      tests.length +
      " tests did not finish, so the flaky count is unknown." +
      (finished ? " Finished: " + finished + "." : "");
  } else {
    headline =
      "Run complete (" +
      status +
      "): " +
      (by.failed.length ? by.failed.length + " failed, " : "") +
      by.flaky.length +
      " flaky, " +
      by.passed.length +
      " passed" +
      (by.failedAsExpected.length
        ? ", " + by.failedAsExpected.length + " failed as expected"
        : "") +
      (by.skipped.length ? ", " + by.skipped.length + " skipped" : "") +
      ".";

    if (status === "failed" && !by.failed.length) {
      headline +=
        " The run failed outside its tests (configuration, global setup or teardown, or a worker); see the job log.";
    }
  }

  const attempts = (test) => {
    const list = attemptsOf(test).map((attempt) => attempt.label);

    return list.length ? [list.join("; ")] : ["never started"];
  };

  const timed = tests.filter((test) =>
    attemptsOf(test).some((attempt) => attempt.timings.length),
  );

  const details = [
    ...section(
      "Flaky — failed, then passed on retry:",
      by.flaky.filter(passedOnRetry),
      attempts,
    ),
    ...section(
      "Flaky — the final attempt did not pass:",
      by.flaky.filter((test) => !passedOnRetry(test)),
      attempts,
    ),
    ...section("Unexpected outcomes:", by.failed, attempts),
    ...section("Did not finish:", by.notFinished, attempts),
    ...section(
      "Timings (annotation “" + TIMING_ANNOTATION + "”):",
      timed,
      (test) =>
        attemptsOf(test).map(
          (attempt) =>
            attempt.label +
            (attempt.timings.length ? ": " + attempt.timings.join("; ") : ""),
        ),
    ),
  ];

  return { headline, details };
}
