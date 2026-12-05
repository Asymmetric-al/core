import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const RUNTIME_SKILL_ROOTS = [
  ".agents/skills",
  ".cursor/skills",
  ".claude/skills",
] as const;
const EXPECTED_EXA_TOOLS = [
  "web_fetch_exa",
  "web_search_advanced_exa",
  "web_search_exa",
] as const;

function readRepoFile(relativePath: string): string {
  return readFileSync(join(REPO_ROOT, relativePath), "utf8");
}

function assertCuratedExaUrl(rawUrl: string, label: string): void {
  const parsed = new URL(rawUrl);
  expect(parsed.protocol, label).toBe("https:");
  expect(parsed.hostname, label).toBe("mcp.exa.ai");
  expect(parsed.pathname, label).toBe("/mcp");

  const tools = (parsed.searchParams.get("tools") ?? "")
    .split(",")
    .filter(Boolean)
    .sort();
  expect(tools, label).toEqual([...EXPECTED_EXA_TOOLS]);
  expect(tools, label).not.toContain("agent_run");

  expect(parsed.searchParams.get("dynamicHighlights"), label).toBe("true");
  expect(parsed.searchParams.has("login"), label).toBe(true);
  expect(parsed.searchParams.has("exaApiKey"), label).toBe(false);

  for (const key of parsed.searchParams.keys()) {
    expect(key.toLowerCase(), `${label}: param ${key}`).not.toMatch(
      /key|token|secret/,
    );
  }
}

function stripTomlComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;

  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index];
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === "#") {
      return line.slice(0, index);
    }
  }
  return line;
}

function unquoteTomlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitTomlKeyPath(rawPath: string): string[] {
  const segments: string[] = [];
  let current = "";
  let inDouble = false;
  let inSingle = false;
  let escaped = false;

  for (let index = 0; index < rawPath.length; index += 1) {
    const ch = rawPath[index]!;
    if (inDouble) {
      current += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      current += ch;
      if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      current += ch;
    } else if (ch === "'") {
      inSingle = true;
      current += ch;
    } else if (ch === ".") {
      segments.push(unquoteTomlScalar(current));
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) {
    segments.push(unquoteTomlScalar(current));
  }
  return segments;
}

function findUnquotedEquals(line: string): number {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;

  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index];
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === "=") {
      return index;
    }
  }
  return -1;
}

function parseTomlMcpServers(
  toml: string,
): Record<string, Record<string, string>> {
  const servers: Record<string, Record<string, string>> = {};
  let currentSection: string[] = [];

  for (const rawLine of toml.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) {
      continue;
    }

    if (line.startsWith("[") && line.endsWith("]")) {
      const headerBody =
        line.startsWith("[[") && line.endsWith("]]")
          ? line.slice(2, -2)
          : line.slice(1, -1);
      currentSection = splitTomlKeyPath(headerBody);
      if (currentSection[0] === "mcp_servers" && currentSection[1]) {
        servers[currentSection[1]] ??= {};
      }
      continue;
    }

    const eqIndex = findUnquotedEquals(line);
    if (eqIndex <= 0) {
      continue;
    }

    const keySegments = splitTomlKeyPath(line.slice(0, eqIndex));
    const fullPath = [...currentSection, ...keySegments];
    if (fullPath[0] !== "mcp_servers" || !fullPath[1]) {
      continue;
    }

    const serverName = fullPath[1];
    servers[serverName] ??= {};
    const fieldName = fullPath.slice(2).join(".") || "__inline__";
    servers[serverName][fieldName] = unquoteTomlScalar(line.slice(eqIndex + 1));
  }

  return servers;
}

function extractClientBlock(
  markdown: string,
  sectionLabel: string,
  language: string,
): string {
  const startIndex = markdown.indexOf(sectionLabel);
  expect(startIndex, `missing section ${sectionLabel}`).toBeGreaterThanOrEqual(
    0,
  );
  const rest = markdown.slice(startIndex);
  const nextHeadingOffset = rest
    .slice(sectionLabel.length)
    .search(/\r?\n(?:Standalone |#{1,6}\s)/);
  const sectionSlice =
    nextHeadingOffset >= 0
      ? rest.slice(0, sectionLabel.length + nextHeadingOffset)
      : rest;
  const regex = new RegExp("```" + language + "\\r?\\n([\\s\\S]*?)```");
  const match = regex.exec(sectionSlice);
  expect(
    match?.[1],
    `missing ${language} block for ${sectionLabel}`,
  ).toBeDefined();
  return match?.[1] ?? "";
}

describe("Exa external research integration", () => {
  const agents = readRepoFile("AGENTS.md");
  const routing = readRepoFile("docs/ai/rules/agent-skill-routing.md");
  const exaGuide = readRepoFile("docs/ai/exa.md");
  const researchSkill = readRepoFile("docs/ai/skills/research/SKILL.md");
  const researchUpstream = readRepoFile(
    "docs/ai/skills/research/references/upstream.md",
  );

  it("routes Exa conditionally from AGENTS.md and agent-skill-routing without root bloat", () => {
    expect(agents).toContain("docs/ai/exa.md");
    expect(agents).toContain("never required for basic repository correctness");
    expect(agents).not.toContain("web_search_exa");
    expect(agents).not.toContain("EXA_API_KEY");
    expect(routing).toContain("docs/ai/skills/research/SKILL.md");
    expect(routing).toContain("docs/ai/exa.md");
  });

  it("enforces the curated fail-closed Exa MCP URL and client-specific auth syntax across every documented example", () => {
    const guideUrls = Array.from(
      exaGuide.matchAll(/https:\/\/mcp\.exa\.ai\/[^\s`'")]+/g),
      (match) => match[0],
    );
    expect(guideUrls.length).toBeGreaterThanOrEqual(5);
    for (const [index, url] of guideUrls.entries()) {
      assertCuratedExaUrl(url, `docs/ai/exa.md URL #${index + 1}`);
    }

    const claudeBlock = extractClientBlock(
      exaGuide,
      "Standalone Claude Code",
      "json",
    );
    const claudeConfig = JSON.parse(claudeBlock) as {
      mcpServers?: Record<
        string,
        { type?: string; url?: string; headers?: Record<string, string> }
      >;
    };
    expect(claudeConfig.mcpServers?.exa?.type).toBe("http");
    assertCuratedExaUrl(
      claudeConfig.mcpServers?.exa?.url ?? "",
      "Standalone Claude Code url",
    );
    expect(claudeConfig.mcpServers?.exa?.headers?.["x-api-key"]).toBe(
      "${EXA_API_KEY}",
    );

    const cursorBlock = extractClientBlock(
      exaGuide,
      "Standalone Cursor",
      "json",
    );
    const cursorConfig = JSON.parse(cursorBlock) as {
      mcpServers?: Record<
        string,
        { url?: string; headers?: Record<string, string> }
      >;
    };
    assertCuratedExaUrl(
      cursorConfig.mcpServers?.exa?.url ?? "",
      "Standalone Cursor url",
    );
    expect(cursorConfig.mcpServers?.exa?.headers?.["x-api-key"]).toBe(
      "${env:EXA_API_KEY}",
    );

    const codexBlock = extractClientBlock(exaGuide, "Standalone Codex", "toml");
    const codexExampleServers = parseTomlMcpServers(codexBlock);
    expect(codexExampleServers.exa).toBeDefined();
    assertCuratedExaUrl(
      codexExampleServers.exa?.url ?? "",
      "Standalone Codex url",
    );
    expect(codexExampleServers.exa?.bearer_token_env_var).toBe("EXA_API_KEY");

    for (const token of [
      "web_search_exa",
      "web_search_advanced_exa",
      "web_fetch_exa",
      "agent_run",
      "objective",
      "enableHighlights",
      "highlightsMaxCharacters",
      "maxAgeHours",
      "startPublishedDate",
      "3000",
      "RESTRICTIONS_RELAXED",
      "docs/ai/working-set.local.md",
      "exaApiKey",
    ]) {
      expect(exaGuide, token).toContain(token);
    }
  });

  it("keeps the research skill Core overlay, provenance, audit record, and mirrors synchronized", () => {
    expect(researchSkill).toContain("<!-- CORE-OVERLAY-START -->");
    expect(researchSkill).toContain("<!-- CORE-OVERLAY-END -->");
    expect(researchSkill).toContain("## This repository (Asymmetric-al/core)");
    expect(researchSkill).toContain("### Triggers");
    expect(researchSkill).toContain("### Workflow");
    expect(researchSkill).toContain("### Checklist");
    expect(researchSkill).toContain("docs/ai/exa.md");
    expect(researchSkill).toContain("docs/ai/nia.md");
    expect(researchSkill).toContain("docs/ai/working-set.local.md");
    expect(researchSkill).toContain("bun run skills:sync");

    expect(researchUpstream).toContain("<!-- CORE-OVERLAY-START -->");
    expect(researchUpstream).toContain(
      "npx --yes skills@1.5.7 add <reviewed-matt-checkout> --skill research --agent codex --copy -y",
    );
    expect(researchUpstream).not.toContain(
      "npx skills add mattpocock/skills -y",
    );

    const audit = JSON.parse(
      readRepoFile("docs/ai/skill-source-audit.json"),
    ) as {
      skills: Array<{
        name: string;
        adaptations?: string[];
        reviewEvidence?: Array<{
          kind: string;
          matchesAfterRepositoryMarkdownFormatting?: boolean;
          acceptedDifferences?: string[];
        }>;
      }>;
    };
    const researchAudit = audit.skills.find(
      (entry) => entry.name === "research",
    );
    const upstreamComparison = researchAudit?.reviewEvidence?.find(
      (entry) => entry.kind === "immutable-upstream-entrypoint",
    );
    expect(researchAudit?.adaptations?.length ?? 0).toBeGreaterThan(0);
    expect(upstreamComparison?.matchesAfterRepositoryMarkdownFormatting).toBe(
      false,
    );
    expect(
      upstreamComparison?.acceptedDifferences?.length ?? 0,
    ).toBeGreaterThan(0);

    for (const root of RUNTIME_SKILL_ROOTS) {
      expect(readRepoFile(`${root}/research/SKILL.md`), root).toBe(
        researchSkill,
      );
      expect(
        readRepoFile(`${root}/research/references/upstream.md`),
        root,
      ).toBe(researchUpstream);
    }
  });

  it("keeps Exa out of every committed repo MCP config while documenting valid optional setup", () => {
    for (const configPath of [".mcp.json", ".cursor/mcp.json"] as const) {
      const parsed = JSON.parse(readRepoFile(configPath)) as {
        mcpServers?: Record<string, unknown>;
      };
      for (const [serverName, serverConfig] of Object.entries(
        parsed.mcpServers ?? {},
      )) {
        const serialized = JSON.stringify(serverConfig);
        expect(
          serverName.toLowerCase(),
          `${configPath}:${serverName}`,
        ).not.toBe("exa");
        expect(serialized, `${configPath}:${serverName}`).not.toMatch(
          /mcp\.exa\.ai|exa-mcp-server|EXA_API_KEY|exaApiKey/i,
        );
      }
    }

    const codexToml = readRepoFile(".codex/config.toml");
    const codexServers = parseTomlMcpServers(codexToml);
    expect(Object.keys(codexServers).length).toBeGreaterThan(0);
    for (const [serverName, serverConfig] of Object.entries(codexServers)) {
      expect(
        serverName.toLowerCase(),
        `.codex/config.toml:${serverName}`,
      ).not.toBe("exa");
      expect(
        JSON.stringify(serverConfig),
        `.codex/config.toml:${serverName}`,
      ).not.toMatch(/mcp\.exa\.ai|exa-mcp-server|EXA_API_KEY|exaApiKey/i);
    }
    expect(codexToml).not.toMatch(
      /mcp\.exa\.ai|exa-mcp-server|EXA_API_KEY|exaApiKey/i,
    );

    const exampleToml = readRepoFile("docs/mcp-config.example.toml");
    const activeExampleServers = parseTomlMcpServers(exampleToml);
    expect(activeExampleServers.exa).toBeUndefined();

    const exaExampleStart = exampleToml.indexOf("# [mcp_servers.exa]");
    expect(exaExampleStart).toBeGreaterThanOrEqual(0);
    const uncommentedExample = exampleToml
      .slice(exaExampleStart)
      .split(/\r?\n\r?\n/)[0]!
      .replace(/^#\s?/gm, "");
    const parsedExampleServers = parseTomlMcpServers(uncommentedExample);
    expect(parsedExampleServers.exa).toBeDefined();
    assertCuratedExaUrl(
      parsedExampleServers.exa?.url ?? "",
      "docs/mcp-config.example.toml",
    );
    expect(parsedExampleServers.exa?.bearer_token_env_var).toBe("EXA_API_KEY");
    expect(exampleToml).toContain("docs/ai/exa.md");

    const contributing = readRepoFile(
      "docs/guides/development/contributing.md",
    );
    expect(contributing).toContain("docs/ai/exa.md");
    expect(contributing).toContain("docs/ai/skills/research/SKILL.md");
  });

  it("parses quoted TOML server keys and ignores commented auth lines", () => {
    const quotedServers = parseTomlMcpServers(
      [
        '[mcp_servers."exa"]',
        'command = "local-wrapper"',
        "[mcp_servers.'other']",
        '# bearer_token_env_var = "EXA_API_KEY"',
        'url = "https://example.com/mcp"',
      ].join("\n"),
    );

    expect(quotedServers.exa?.command).toBe("local-wrapper");
    expect(quotedServers.other?.url).toBe("https://example.com/mcp");
    expect(quotedServers.other?.bearer_token_env_var).toBeUndefined();
  });
});
