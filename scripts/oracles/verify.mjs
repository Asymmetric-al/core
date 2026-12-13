#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  citationProblems,
  citedFiles,
  citedRequirement,
  isPlainRepositoryPath,
  parseCitations,
} from "./lib/authority.mjs";
import { companionOf, companionProblems } from "./lib/companion.mjs";
import { LEDGER_SUFFIX, ledgerOf, ledgerProblems } from "./lib/ledger.mjs";
import {
  ORACLE_CONFIG,
  ORACLE_DIRECTORY,
  oracleWorkspaces,
  ownedSource,
  readOracleFile,
} from "./lib/oracle-source.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

const DELTA_SECTION = /^## (ADDED|MODIFIED|REMOVED|RENAMED) Requirements\s*$/;

const DELTA_VERB = {
  MODIFIED: "modifies",
  REMOVED: "removes",
  RENAMED: "renames",
};

function collect(root) {
  return oracleWorkspaces(root).flatMap((workspace) =>
    workspace.oracleFiles.map((file) => ({
      workspace,
      file: `${workspace.dir}/${file}`,
      properties: readOracleFile(root, workspace.dir, file),
    })),
  );
}

function ownedProblems(root, workspace, source) {
  if (source === "") {
    return ["an owns entry names no file"];
  }

  if (!isPlainRepositoryPath(source)) {
    return [`owned path must be a plain path inside the workspace: ${source}`];
  }

  const file = path.join(root, workspace.dir, source);

  if (!existsSync(file)) {
    return [`owned file does not exist: ${source}`];
  }

  return statSync(file).isFile() ? [] : [`owned path is not a file: ${source}`];
}

async function propertyProblems(root, workspace, property) {
  const problems = [];

  if (!property.statement.startsWith("For every ")) {
    problems.push('the law must start "For every"');
  }

  for (const citation of parseCitations(property.authority)) {
    problems.push(...(await citationProblems(root, citation)));
  }

  for (const entry of property.owns) {
    problems.push(...ownedProblems(root, workspace, ownedSource(entry)));
  }

  return problems;
}

function ledgerFileProblems(root, file, ids) {
  const ledgerFile = ledgerOf(file);

  if (!existsSync(path.join(root, ledgerFile))) {
    return [];
  }

  const ledger = JSON.parse(readFileSync(path.join(root, ledgerFile), "utf-8"));
  const form = ledgerProblems(ledger);

  const laws = Array.isArray(ledger?.gaps)
    ? ledger.gaps.flatMap((entry, index) =>
        typeof entry?.law === "string" && !ids.has(entry.law)
          ? [`gap ${index + 1}: no property ${entry.law} in ${file}`]
          : [],
      )
    : [];

  return [...form, ...laws].map((problem) => `${ledgerFile}: ${problem}`);
}

function strayLedgers(root, workspace) {
  const directory = path.join(root, workspace.dir, ORACLE_DIRECTORY);

  if (!existsSync(directory)) {
    return [];
  }

  return readdirSync(directory, { recursive: true })
    .map((entry) => String(entry).split(path.sep).join("/"))
    .filter((entry) => entry.endsWith(LEDGER_SUFFIX))
    .map((entry) => `${ORACLE_DIRECTORY}/${entry}`)
    .filter(
      (ledgerFile) =>
        !workspace.oracleFiles.some((file) => ledgerOf(file) === ledgerFile),
    )
    .map(
      (ledgerFile) =>
        `${workspace.dir}/${ledgerFile}: no oracle file beside this ledger`,
    );
}

export async function verifyOracles(root = repositoryRoot) {
  const problems = [];
  const owners = new Map();
  const files = collect(root);

  for (const workspace of oracleWorkspaces(root)) {
    if (workspace.oracleFiles.length > 0 && !workspace.hasConfig) {
      problems.push(`${workspace.dir}: oracle files but no ${ORACLE_CONFIG}`);
    }
  }

  for (const { workspace, file, properties } of files) {
    if (properties.length === 0) {
      problems.push(`${file}: no oracleProperty call`);
    }

    for (const property of properties) {
      const label = property.id ? `${file}: ${property.id}` : file;
      problems.push(
        ...property.problems.map((problem) => `${file}: ${problem}`),
      );

      if (property.problems.length > 0) {
        continue;
      }

      if (owners.has(property.id)) {
        problems.push(
          `${label}: property id is already used by ${owners.get(property.id)}`,
        );
      } else {
        owners.set(property.id, file);
      }

      problems.push(
        ...(await propertyProblems(root, workspace, property)).map(
          (problem) => `${label}: ${problem}`,
        ),
      );
    }

    const companion = companionOf(file);

    if (existsSync(path.join(root, companion))) {
      problems.push(
        ...companionProblems(
          readFileSync(path.join(root, companion), "utf-8"),
          properties.filter((property) => property.problems.length === 0),
        ).map((problem) => `${companion}: ${problem}`),
      );
    } else {
      problems.push(`${file}: companion ${companion} is missing`);
    }
  }

  for (const { file, properties } of files) {
    problems.push(
      ...ledgerFileProblems(
        root,
        file,
        new Set(properties.map((property) => property.id)),
      ),
    );
  }

  for (const workspace of oracleWorkspaces(root)) {
    problems.push(...strayLedgers(root, workspace));
  }

  return { problems, files };
}

export async function listOracles(root = repositoryRoot) {
  return collect(root).flatMap(({ file, properties }) =>
    properties.map((property) => ({
      file,
      id: property.id,
      statement: property.statement,
      authority: parseCitations(property.authority).map(
        (citation) => citation.raw,
      ),
      owns: property.owns,
      limits: property.limits,
    })),
  );
}

function activeDeltas(root) {
  const changes = path.join(root, "openspec/changes");

  if (!existsSync(changes)) {
    return [];
  }

  return readdirSync(changes, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "archive")
    .flatMap((change) => {
      const specs = path.join(changes, change.name, "specs");

      if (!existsSync(specs)) {
        return [];
      }

      return readdirSync(specs, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((capability) => ({
          change: change.name,
          capability: capability.name,
          file: path.join(specs, capability.name, "spec.md"),
        }))
        .filter((delta) => existsSync(delta.file));
    });
}

function touchedRequirements(deltaText) {
  const touched = [];
  let section = null;

  for (const line of deltaText.replaceAll(/\r\n?/g, "\n").split("\n")) {
    const heading = DELTA_SECTION.exec(line);

    if (heading !== null) {
      section = heading[1];
    } else if (line.startsWith("## ")) {
      section = null;
    }

    const verb = DELTA_VERB[section];
    const name = /### Requirement: (.+?)`?\s*$/.exec(line)?.[1];

    if (verb === undefined || name === undefined) {
      continue;
    }

    if (section === "RENAMED" && !/FROM:/.test(line)) {
      continue;
    }

    touched.push({ name, verb });
  }

  return touched;
}

export async function changedSourceNotes(root, changedFiles) {
  const changed = new Set(changedFiles);

  const deltas = activeDeltas(root).map((delta) => ({
    ...delta,
    touched: touchedRequirements(readFileSync(delta.file, "utf-8")),
  }));

  const notes = [];

  for (const { properties } of collect(root)) {
    for (const property of properties) {
      for (const citation of parseCitations(property.authority ?? "")) {
        for (const file of citedFiles(citation)) {
          if (changed.has(file)) {
            notes.push(
              `${property.id} cites ${file}, which this diff changes: confirm the law still reads it correctly`,
            );
          }
        }

        const requirement = citedRequirement(citation);

        if (requirement === null) {
          continue;
        }

        for (const delta of deltas) {
          for (const touched of delta.touched) {
            if (
              delta.capability === requirement.capability &&
              touched.name === requirement.heading
            ) {
              notes.push(
                `${property.id} cites "${requirement.heading}", which the active change ${delta.change} ${touched.verb}`,
              );
            }
          }
        }
      }
    }
  }

  return [...new Set(notes)];
}

function git(root, args) {
  const run = spawnSync("git", args, {
    cwd: root,
    encoding: "utf-8",
    shell: false,
  });

  if (run.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${run.stderr}`);
  }

  return run.stdout.split("\n").filter(Boolean);
}

export function changedSince(root, base) {
  const [forkPoint] = git(root, ["merge-base", base, "HEAD"]);

  return git(root, ["diff", "--name-only", forkPoint]);
}

const REVIEW_BASE_VARIABLE = "ORACLE_REVIEW_BASE";
const NOTICE = "::notice title=Oracle law to read again::";

export async function main(
  argv,
  root = repositoryRoot,
  { env = process.env, changed = changedSince } = {},
) {
  if (argv.includes("--list")) {
    for (const oracle of await listOracles(root)) {
      console.log(`${oracle.id}  (${oracle.file})`);
      console.log(`  law: ${oracle.statement}`);

      for (const citation of oracle.authority) {
        console.log(`  authority: ${citation}`);
      }

      console.log(`  owns: ${oracle.owns.join(", ")}`);
      console.log(`  limits: ${oracle.limits}`);
    }

    return 0;
  }

  const { problems, files } = await verifyOracles(root);
  const baseIndex = argv.indexOf("--changed-since");

  const base =
    (baseIndex === -1 ? undefined : argv[baseIndex + 1]) ||
    env[REVIEW_BASE_VARIABLE];

  const notes = await changedSourceNotes(root, base ? changed(root, base) : []);

  for (const note of notes) {
    console.log(`oracles: review ${note}`);

    if (env.GITHUB_ACTIONS === "true") {
      console.log(`${NOTICE}${note}`);
    }
  }

  for (const problem of problems) {
    console.error(`oracles: FAIL ${problem}`);
  }

  if (problems.length > 0) {
    return 1;
  }

  const properties = files.reduce(
    (count, file) => count + file.properties.length,
    0,
  );

  console.log(
    `oracles: ${properties} laws in ${files.length} oracle files cite accepted text; companions and ledgers are well formed`,
  );

  return 0;
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  process.exit(await main(process.argv.slice(2)));
}
