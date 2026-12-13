export const COMPANION_HEADINGS = [
  "What this oracle owns",
  "The contract at a glance",
  "Where it is easy to get wrong",
  "Laws",
  "Model",
  "Histories",
  "Driver and check",
  "Limits",
];

const PART_HEADING = {
  model: "Model",
  resolve: "Model",
  histories: "Histories",
  reached: "Histories",
  driver: "Driver and check",
  check: "Driver and check",
};

export const companionOf = (oracleFile) =>
  oracleFile.replace(/\.oracle\.ts$/, ".oracle.md");

function sections(markdown) {
  const found = new Map();
  let current = null;

  for (const line of markdown.replaceAll(/\r\n?/g, "\n").split("\n")) {
    const heading = /^## (.+?)\s*$/.exec(line);

    if (heading !== null) {
      current = heading[1];
      found.set(current, "");
    } else if (current !== null) {
      found.set(current, `${found.get(current)}${line}\n`);
    }
  }

  return found;
}

export function companionProblems(markdown, properties) {
  const found = sections(markdown);

  const problems = COMPANION_HEADINGS.filter(
    (heading) => !found.has(heading),
  ).map((heading) => `missing heading "## ${heading}"`);

  const requireName = (heading, name) => {
    const body = found.get(heading);

    if (body !== undefined && !body.includes(`\`${name}\``)) {
      problems.push(`"## ${heading}" does not name \`${name}\``);
    }
  };

  for (const property of properties) {
    if (property.id) {
      requireName("Laws", property.id);
    }

    for (const [part, heading] of Object.entries(PART_HEADING)) {
      const name = property.parts?.[part];

      if (name) {
        requireName(heading, name);
      }
    }
  }

  return [...new Set(problems)];
}
