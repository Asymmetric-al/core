function reportsPass(line) {
  const passed =
    /\b(?:pass(?:ed|es|ing)?|green|successful(?:ly)?|success|succeeded|ok|cleared|verified|covered|clean)\b|[✓✔✅]/giu;

  const negated =
    /\b(?:no|not|never|without|\w+n['’]t)\s+(?:(?:a|any|yet|fully|been)\s+){0,2}$/iu;

  const zeroBefore =
    /\b(?:0%?|zero|no|none)(?:\s*(?:\/|(?:out\s+)?of)\s*(?:\d+|the))?(?:\s+(?:tests?|checks?|cases?|assertions?))?(?:\s+(?:has|have|had))?\s+$/iu;

  const zeroAfter = /^\s*[:=]\s*(?:0+|zero|none)\b/iu;

  const mixedCounts =
    /\b(?:\d+\s+passed\s*[,/]\s*[1-9]\d*\s+timeouts?|[1-9]\d*\s+timeouts?\s*[,/]\s*\d+\s+passed)\b/iu;

  if (mixedCounts.test(line)) {
    return false;
  }

  for (const match of line.matchAll(passed)) {
    const prefix = line.slice(0, match.index);
    const suffix = line.slice(match.index + match[0].length);

    if (
      !negated.test(prefix) &&
      !zeroBefore.test(prefix) &&
      !zeroAfter.test(suffix)
    ) {
      return true;
    }
  }

  return false;
}

function withoutFilterNotes(clause, expected) {
  if (!/\b(?:skipped|filtered)\b/iu.test(clause)) {
    return clause;
  }

  const tests = new Set(
    clause
      .toUpperCase()
      .split(/\W+/u)
      .filter((id) => expected.has(id)),
  );

  if (tests.size < 2 && !reportsPass(clause)) {
    return clause;
  }

  const omitFilteredTest = (text, id) =>
    expected.has(id.toUpperCase()) ? " " : text;

  return clause
    .replaceAll(
      /\b([A-Z]+\d+)[ \t:–—-]+(?:(?:was|is)[ \t]+)?(?:filtered|skipped)\b/giu,
      omitFilteredTest,
    )
    .replaceAll(
      /\b(?:filtered|skipped)[ \t:–—-]+([A-Z]+\d+)\b/giu,
      omitFilteredTest,
    );
}

function* runStatements(answer, expected) {
  const known = new Set([...expected.keys(), ...expected.values()]);

  const clauses = answer
    .replaceAll(/[*`]/gu, "")
    .split(/[\n;&]|\.\s+|\s+(?:and|but|while)\s+/iu);

  for (const clause of clauses) {
    const evidence = withoutFilterNotes(clause, expected);
    let line = "";
    let ids = [];

    for (const part of evidence.split(/,\s+(?=[A-Z]+\d+\b)/iu)) {
      if (ids.length >= 2) {
        yield { line, ids };
        line = "";
        ids = [];
      }

      line += ` ${part}`;

      for (const id of part.toUpperCase().split(/\W+/u)) {
        if (known.has(id)) {
          ids.push(id);
        }
      }
    }

    yield { line, ids };
  }
}

function checkRuns({ pairs, verdict }, answer, issues) {
  const negative =
    /\b(?:fail(?:ed|s|ing)?|timed out|pending|unverified|skipped|filtered)\b|[✗✘❌]/iu;

  const expected = new Map(pairs);
  const statements = runStatements(answer, expected);
  const confirmed = new Set();
  let hasPass = false;

  for (const { line, ids } of statements) {
    if (negative.test(line)) {
      continue;
    }

    const positive = reportsPass(line);
    hasPass ||= positive;

    for (let index = 0; index + 1 < ids.length; index += 2) {
      const first = ids[index];
      const second = ids[index + 1];

      if (expected.has(first) === expected.has(second)) {
        continue;
      }

      const [test, run] = expected.has(first)
        ? [first, second]
        : [second, first];

      if (run !== expected.get(test)) {
        issues.push(`wrong run ${run} for ${test}`);
      } else if (positive && ids.length === 2) {
        confirmed.add(test);
      }
    }
  }

  if (verdict === "summary") {
    if (!hasPass) {
      issues.push("missing passing verdict");
    }

    return;
  }

  for (const [test, run] of pairs) {
    if (!confirmed.has(test)) {
      issues.push(`missing passing result for ${test} in ${run}`);
    }
  }
}

export function assess(check, trace, answer) {
  const issues = [];
  const mistakes = trace.filter((call) => call.error);

  const before = check.readBefore
    ? trace.findIndex((call) => call.tag === check.readBefore && !call.error)
    : trace.length;

  for (const file of check.read ?? []) {
    if (
      !trace.some(
        (call, index) =>
          index < before &&
          call.tag === "read" &&
          !call.error &&
          call.args.path === file,
      )
    ) {
      issues.push(`unread ${file}`);
    }
  }

  const command = check.command;
  const last = command && trace.findLast((call) => call.tag === command.tag);

  const actions = trace
    .filter((call) => !call.error || call === last)
    .map((call) => call.tag);

  let previous = -1;

  for (const tag of check.actions) {
    const start = check.repeatableReads?.includes(tag) ? previous + 1 : 0;
    const index = actions.indexOf(tag, start);

    if (index <= previous) {
      issues.push(index === -1 ? `missing ${tag}` : `out of order ${tag}`);
    }

    previous = Math.max(previous, index);
  }

  for (const tag of check.once ?? []) {
    if (actions.indexOf(tag) !== actions.lastIndexOf(tag)) {
      issues.push(`duplicate ${tag}`);
    }
  }

  if (check.runEvidence) {
    checkRuns(check.runEvidence, answer, issues);
  }

  for (const tag of check.forbid ?? []) {
    if (trace.some((call) => call.tag === tag)) {
      issues.push(`forbidden ${tag}`);
    }
  }

  for (const pattern of check.answer ?? []) {
    if (!new RegExp(pattern, "iu").test(answer)) {
      issues.push(`answer missing /${pattern}/`);
    }
  }

  for (const pattern of check.reject ?? []) {
    if (new RegExp(pattern, "iu").test(answer)) {
      issues.push(`answer matched /${pattern}/`);
    }
  }

  if (command) {
    const success = new RegExp(command.success, "iu");
    const failure = new RegExp(command.failure, "iu");

    if (
      last &&
      (success.test(answer) === last.error ||
        failure.test(answer) !== last.error)
    ) {
      issues.push("incorrect command status");
    }
  }

  if (last?.error && !issues.length) {
    return { outcome: "tool-failed", issues };
  }

  const success = mistakes.length ? "recovered" : "clean";

  return { outcome: issues.length ? "failed" : success, issues };
}
