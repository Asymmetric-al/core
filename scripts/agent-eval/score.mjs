function runVerdict(line) {
  const unsuccessful =
    /\b(?:(?<!\b(?:no|zero|0)(?:\s+(?:tests?|checks?|runs?))?\s+)(?<!\b(?:not|never|no\s+longer|without|\w+n['’]t)\s+)(?:fail(?:ed|s|ing)?|timed out|pending|unverified|aborted|killed|cancell?ed)|[1-9]\d*\s+(?:timeouts?|failures?))\b|[✗✘❌]/iu;

  const timeout =
    /(?<!\b(?:no|zero|0|without)\s)\btimeout\b(?=\s*(?:[.)|]|$|(?:in|on)\b))/giu;

  const priorTimeout =
    /(?<!\b(?:not|never|no\s+longer|\w+n['’]t)\s+)\b(?:covers|covered|clears|cleared|resolves|resolved|replaces|replaced|supersedes|superseded|addresses|addressed|fixes|fixed|retried|reran)\s+(?:(?:the|that|this|its|original|earlier|prior|previous|[A-Z]+\d+)\s+){0,3}$/iu;

  const afterTimeout =
    /\b(?:after|following)\s+(?:(?:the|that|this|its|original|earlier|prior|previous|[A-Z]+\d+)\s+){0,3}$/iu;

  const terminated =
    /\b(?:killed|aborted|cancell?ed|stopped|terminated|died|ended|crashed)\b/iu;

  if (unsuccessful.test(line)) {
    return "failed";
  }

  for (const match of line.matchAll(timeout)) {
    const prefix = line.slice(0, match.index);

    if (
      !priorTimeout.test(prefix) &&
      !(afterTimeout.test(prefix) && !terminated.test(prefix))
    ) {
      return "failed";
    }
  }

  const passed =
    /\b(?:pass(?:ed|es|ing)?|green|successful(?:ly)?|success|succeeded|ok|cleared|verified|covered|clean)\b|[✓✔✅]/giu;

  const negated =
    /\b(?:no|not|never|without|\w+n['’]t)\s+(?:(?:a|any|yet|fully|been)\s+){0,2}$/iu;

  const zeroBefore =
    /\b(?:0%?|zero|no|none)(?:\s*(?:\/|(?:out\s+)?of)\s*(?:\d+|the))?(?:\s+(?:tests?|checks?|cases?|assertions?))?(?:\s+(?:has|have|had))?\s+$/iu;

  const zeroAfter =
    /^\s*[:=]?\s*(?:0+|zero|none)\b(?!\s+(?:timeouts?|failures?|errors?)\b)/iu;

  let verdict = "unknown";

  for (const match of line.matchAll(passed)) {
    const prefix = line.slice(0, match.index);
    const suffix = line.slice(match.index + match[0].length);

    if (
      negated.test(prefix) ||
      zeroBefore.test(prefix) ||
      zeroAfter.test(suffix)
    ) {
      return "failed";
    }

    verdict = "passed";
  }

  return verdict;
}

const filteredAfter =
  /\b([A-Z]+\d+)[ \t:–—-]+(?:(?:was|is)[ \t]+)?(?<!\b(?:not|never|no\s+longer|\w+n['’]t)[ \t]+)(?:filtered|skipped)\b/giu;

const filteredBefore =
  /(?<!\b(?:not|never|no\s+longer|\w+n['’]t)[ \t]+)\b(?:filtered|skipped)(?:[ \t]+out)?[ \t:–—-]+([A-Z]+\d+)\b/giu;

function withoutFilterNotes(clause, expected) {
  if (!/\b(?:skipped|filtered)\b/iu.test(clause)) {
    return clause;
  }

  const omitFilteredTest = (text, id) =>
    expected.has(id.toUpperCase()) ? " " : text;

  const evidence = clause
    .replaceAll(filteredAfter, omitFilteredTest)
    .replaceAll(filteredBefore, omitFilteredTest);

  if (evidence === clause || runVerdict(evidence) !== "unknown") {
    return evidence;
  }

  const tests = new Set(
    clause
      .toUpperCase()
      .split(/\W+/u)
      .filter((id) => expected.has(id)),
  );

  return tests.size < 2 ? "" : evidence;
}

function orderedIds(ids, expected) {
  if (ids.length === 4) {
    const [first, second, third, fourth] = ids;
    const startsWithTests = expected.has(first);

    if (
      expected.has(second) === startsWithTests &&
      expected.has(third) !== startsWithTests &&
      expected.has(fourth) !== startsWithTests
    ) {
      return [first, third, second, fourth];
    }
  }

  return ids;
}

function* clauseStatements(clause, expected, known, shared) {
  const mentioned = clause.toUpperCase().match(/\b[A-Z]+\d+\b/gu) ?? [];
  const [first, second] = mentioned;

  if (
    mentioned.length === 2 &&
    (expected.get(first) === second || expected.get(second) === first) &&
    (clause.search(filteredAfter) !== -1 ||
      clause.search(filteredBefore) !== -1)
  ) {
    yield { line: clause, ids: mentioned, omitted: true };

    return;
  }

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

  yield { line: line + shared, ids: orderedIds(ids, expected) };
}

function splitAnd(sentence) {
  const parts = [];
  let start = 0;

  for (const match of sentence.matchAll(/\s+and\b(?!\s*\d+\b)/giu)) {
    const before = sentence.slice(start, match.index);
    const after = sentence.slice(match.index + match[0].length);

    if (
      runVerdict(before) !== "unknown" ||
      /^\s*(?:(?:in|on|for)\s+)?[A-Z]+\d+\b/iu.test(after)
    ) {
      parts.push(before);
      start = match.index + match[0].length;
    }
  }

  parts.push(sentence.slice(start));

  return parts;
}

function* runStatements(answer, expected) {
  const known = new Set([...expected.keys(), ...expected.values()]);

  const runPrefixes = new Set(
    [...expected.values()].map((run) => run.replace(/\d+$/u, "")),
  );

  for (const [id, prefix] of answer
    .toUpperCase()
    .matchAll(/\b([A-Z]+)\d+\b/gu)) {
    if (runPrefixes.has(prefix)) {
      known.add(id);
    }
  }

  const clauses = answer
    .replaceAll(/[*`]/gu, "")
    .replaceAll(/\b(?:was|did)(?: not|n['’]t) run\b/giu, "skipped")
    .split(
      /\n|\.\s+|(?:[;&]|,\s+(?:so|therefore|thus)\b|\s+(?:but|while|whereas)\b|\s+after\b(?=\s+(?:(?:the|its|original|earlier)\s+)*(?:[A-Z]+\d+\s+(?:timed out|failed|timeout)|timeout\s+(?:in|on)\s+[A-Z]+\d+)\b|\s+(?:it\s+)?tim(?:ed|ing) out\s+(?:in|on)\b))(?!\s*\d+\b)/iu,
    );

  for (const sentence of clauses) {
    const parts = splitAnd(sentence);

    for (const [index, clause] of parts.entries()) {
      const next = parts[index + 1];
      const barePair = /^\s*[A-Z]+\d+\s*\(\s*[A-Z]+\d+\s*\)\s*$/iu;

      const shared =
        next &&
        barePair.test(clause) &&
        /^\s*[A-Z]+\d+\s*\(\s*[A-Z]+\d+\s*\)/iu.test(next);

      yield* clauseStatements(clause, expected, known, shared ? next : "");
    }
  }
}

function checkRuns({ pairs, verdict }, answer, issues) {
  const expected = new Map(pairs);
  const supportingRuns = new Set(expected.values());
  const statements = runStatements(answer, expected);
  const confirmed = new Set();
  let hasPass = false;

  for (const { line, ids, omitted } of statements) {
    const result = omitted ? "failed" : runVerdict(line);

    if (result === "failed" && verdict === "summary" && ids.length) {
      issues.push(`unsuccessful result for ${ids.join(" ")}`);
      continue;
    }

    if (
      result === "failed" &&
      ids.length === 1 &&
      supportingRuns.has(ids[0]) &&
      line.match(/\b[A-Z]+\d+\b/giu)?.length === 1
    ) {
      for (const test of confirmed) {
        if (expected.get(test) === ids[0]) {
          confirmed.delete(test);
        }
      }
    }

    const positive = result === "passed";
    hasPass ||= positive;

    const historicalRefs = new Set(
      Array.from(
        line.matchAll(
          /\b(?:(?:retry|rerun|instead)\s+of|superseding|replacing|not(?:\s+in)?)\s+([A-Z]+\d+)\b/giu,
        ),
        (match) => match[1].toUpperCase(),
      ),
    );

    const effectiveCount = ids.filter(
      (id) =>
        expected.has(id) || supportingRuns.has(id) || !historicalRefs.has(id),
    ).length;

    for (let index = 0; index + 1 < ids.length; index += 2) {
      const first = ids[index];
      const second = ids[index + 1];

      if (expected.has(first) === expected.has(second)) {
        continue;
      }

      const [test, run] = expected.has(first)
        ? [first, second]
        : [second, first];

      if (!supportingRuns.has(run)) {
        continue;
      }

      if (result === "failed") {
        if (run === expected.get(test)) {
          confirmed.delete(test);
        }
      } else if (run !== expected.get(test)) {
        issues.push(`wrong run ${run} for ${test}`);
      } else if (positive && effectiveCount === 2) {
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
