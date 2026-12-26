export function assess(check, trace, answer) {
  const issues = [];
  const mistakes = trace.filter((call) => call.error);

  for (const file of check.read ?? []) {
    if (
      !trace.some(
        (call) => call.tag === "read" && !call.error && call.args.path === file,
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
    const index = actions.indexOf(tag);

    if (index <= previous) {
      issues.push(index === -1 ? `missing ${tag}` : `out of order ${tag}`);
    }

    previous = Math.max(previous, index);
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
