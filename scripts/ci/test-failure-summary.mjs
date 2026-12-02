import { appendFileSync } from "node:fs";

export function shellArgument(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function appendTestFailures(entries) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file || entries.length === 0) return;
  const escape = (value) =>
    value
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  const lines = [
    "### Failed tests",
    "",
    "Run from the repository root with the same local test dependencies.",
    "",
  ];
  let size = 0;
  for (const { names, command } of entries) {
    const section = "<pre>" + escape([...names, command].join("\n")) + "</pre>";
    size += Buffer.byteLength(section);
    if (size > 64 * 1024) {
      lines.push("Additional failures are in the job log.");
      break;
    }
    lines.push(section);
  }
  try {
    appendFileSync(file, lines.join("\n") + "\n");
  } catch {
    console.warn("Could not append test failures to the GitHub job summary.");
  }
}
