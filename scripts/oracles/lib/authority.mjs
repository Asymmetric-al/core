import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  readContracts,
  requirementBlocks,
} from "../../lib/openspec-contracts.mjs";

const CITATION = /^(.+?) :: "([\s\S]+)"$/;

const SPEC_SOURCE =
  /^(openspec\/specs\/([a-z0-9-]+)\/spec\.md) § (?:Requirement: )?(.+)$/;

const CONTRACT_SOURCE =
  /^(openspec\/contracts\/([a-z0-9-]+)\.md)#contract-([a-f0-9]{20})$/;

const DECISION_RECORD =
  /^Decision by .+ \(GitHub [^)]+\), \d{4}-\d{2}-\d{2}, recorded in (\S+): \S/;

const ADR_PATH = /(?:^|\/)adr\/[^/]+\.md$/;
const ACCEPTED_STATUS = /^\*\*Status:\*\*\s*Accepted\b/m;
const AS_BUILT_RECORD = /ratif(?:y|ies) no product intent/i;

const BOUND_SECTION =
  /openspec\/contracts\/[a-z0-9-]+\.md#contract-([a-f0-9]{20})/;

export const CITATION_FORM = 'a citation reads <source> :: "<quoted clause>"';
export const DECISION_FORM = "an owner decision must say where it is recorded";

export function foldMarkdown(text) {
  return text
    .replaceAll(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^\s*(?:>\s*)*(?:[-*+]|\d+\.)\s+/, ""))
    .join(" ")
    .replaceAll(/[*_`]/g, "")
    .replaceAll(/\s+/g, " ")
    .trim();
}

const holdsQuote = (text, quote) =>
  foldMarkdown(text).includes(foldMarkdown(quote));

const citedPath = (source) => source.split(" § ")[0].split("#")[0];

export const isPlainRepositoryPath = (file) =>
  file !== "" &&
  !file.includes("\\") &&
  !path.posix.isAbsolute(file) &&
  !/^[A-Za-z]:/.test(file) &&
  file !== ".." &&
  !file.startsWith("../") &&
  path.posix.normalize(file) === file;

export function parseCitations(authority) {
  return authority
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => {
      if (line.startsWith("Decision by ")) {
        const record = DECISION_RECORD.exec(line)?.[1];

        return record === undefined
          ? { raw: line, problem: DECISION_FORM }
          : { raw: line, kind: "decision", record };
      }

      const citation = CITATION.exec(line);

      if (citation === null) {
        return { raw: line, problem: CITATION_FORM };
      }

      const [, source, quote] = citation;

      return {
        raw: line,
        kind: "document",
        source,
        quote,
        path: citedPath(source),
      };
    });
}

const read = (root, file) => readFileSync(path.join(root, file), "utf-8");

async function requirementProblems(root, citation, match) {
  const [, file, capability, heading] = match;

  const block = requirementBlocks(read(root, file)).find(
    (candidate) => candidate.name === heading,
  );

  if (block === undefined) {
    return [`no requirement "${heading}" in ${file}`];
  }

  const bound = BOUND_SECTION.exec(block.raw)?.[1];
  const contracts = bound ? await readContracts(root, capability) : new Map();
  const text = `${block.raw}\n${contracts.get(bound)?.body ?? ""}`;

  return holdsQuote(text, citation.quote)
    ? []
    : [`quote not found in ${citation.source}: "${citation.quote}"`];
}

async function contractProblems(root, citation, match) {
  const [, file, capability, digest] = match;
  const section = (await readContracts(root, capability)).get(digest);

  if (section === undefined) {
    return [`no section ${digest} in ${file}`];
  }

  const spec = `openspec/specs/${capability}/spec.md`;

  const binds =
    existsSync(path.join(root, spec)) &&
    requirementBlocks(read(root, spec)).some((block) =>
      block.raw.includes(`${file}#contract-${digest}`),
    );

  if (!binds) {
    return [`no accepted requirement binds ${citation.source}`];
  }

  return holdsQuote(section.body, citation.quote)
    ? []
    : [`quote not found in ${citation.source}: "${citation.quote}"`];
}

function decisionRecordProblems(root, citation) {
  const content = read(root, citation.path);

  if (!ACCEPTED_STATUS.test(content) || AS_BUILT_RECORD.test(content)) {
    return [`not an accepted decision record: ${citation.path}`];
  }

  return holdsQuote(content, citation.quote)
    ? []
    : [`quote not found in ${citation.source}: "${citation.quote}"`];
}

export async function citationProblems(root, citation) {
  if (citation.problem !== undefined) {
    return [citation.problem];
  }

  if (citation.kind === "decision") {
    const { record } = citation;

    const recorded =
      /^https:\/\/\S+$/.test(record) ||
      /^#\d+$/.test(record) ||
      (isPlainRepositoryPath(record) && existsSync(path.join(root, record)));

    return recorded ? [] : [DECISION_FORM];
  }

  if (!isPlainRepositoryPath(citation.path)) {
    return [`cite a file by its plain repository path: ${citation.path}`];
  }

  if (citation.path.startsWith("openspec/changes/")) {
    return [`proposed text is not authority: ${citation.path}`];
  }

  if (!existsSync(path.join(root, citation.path))) {
    return [`cited file does not exist: ${citation.path}`];
  }

  const requirement = SPEC_SOURCE.exec(citation.source);

  if (requirement !== null) {
    return requirementProblems(root, citation, requirement);
  }

  const contract = CONTRACT_SOURCE.exec(citation.source);

  if (contract !== null) {
    return contractProblems(root, citation, contract);
  }

  if (ADR_PATH.test(citation.source)) {
    return decisionRecordProblems(root, citation);
  }

  return [
    `not a requirement, a bound contract section or a decision record: ${citation.path}`,
  ];
}

export function citedRequirement(citation) {
  const match =
    citation.kind === "document" ? SPEC_SOURCE.exec(citation.source) : null;

  return match === null ? null : { capability: match[2], heading: match[3] };
}

export function citedFiles(citation) {
  if (citation.kind !== "document") {
    return [];
  }

  const requirement = citedRequirement(citation);

  return requirement === null
    ? [citation.path]
    : [citation.path, `openspec/contracts/${requirement.capability}.md`];
}
