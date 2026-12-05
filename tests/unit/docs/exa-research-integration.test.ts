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

function extractFencedBlocks(markdown: string, language: string): string[] {
  const regex = new RegExp("```" + language + "\\r?\\n([\\s\\S]*?)```", "g");
  return Array.from(markdown.matchAll(regex), (match) => match[1] ?? "");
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

  it("enforces the curated fail-closed Exa MCP URL and auth structure across every documented client example", () => {
    const guideUrls = Array.from(
      exaGuide.matchAll(/https:\/\/mcp\.exa\.ai\/[^\s`'")]+/g),
      (match) => match[0],
    );
    expect(guideUrls.length).toBeGreaterThanOrEqual(5);
    for (const [index, url] of guideUrls.entries()) {
      assertCuratedExaUrl(url, `docs/ai/exa.md URL #${index + 1}`);
    }

    const jsonBlocks = extractFencedBlocks(exaGuide, "json");
    expect(jsonBlocks.length).toBeGreaterThanOrEqual(2);
    for (const [index, block] of jsonBlocks.entries()) {
      const parsed = JSON.parse(block) as {
        mcpServers?: Record<
          string,
          { url?: string; headers?: Record<string, string> }
        >;
      };
      const exaServer = parsed.mcpServers?.exa;
      expect(exaServer, `json example #${index + 1}`).toBeDefined();
      assertCuratedExaUrl(
        exaServer?.url ?? "",
        `json example #${index + 1} url`,
      );
      expect(
        exaServer?.headers?.["x-api-key"],
        `json example #${index + 1} auth header`,
      ).toMatch(/^\$\{(?:env:)?EXA_API_KEY\}$/);
    }

    const tomlBlocks = extractFencedBlocks(exaGuide, "toml");
    expect(tomlBlocks.length).toBeGreaterThanOrEqual(1);
    for (const [index, block] of tomlBlocks.entries()) {
      expect(block, `toml example #${index + 1}`).toContain(
        "[mcp_servers.exa]",
      );
      const urlMatch = /url\s*=\s*"([^"]+)"/.exec(block);
      expect(urlMatch?.[1], `toml example #${index + 1} url`).toBeDefined();
      assertCuratedExaUrl(urlMatch?.[1] ?? "", `toml example #${index + 1}`);
      expect(block, `toml example #${index + 1} auth`).toMatch(
        /bearer_token_env_var\s*=\s*"EXA_API_KEY"/,
      );
    }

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
    expect(codexToml).not.toMatch(/^\[mcp_servers\.exa\]/m);
    expect(codexToml).not.toMatch(
      /mcp\.exa\.ai|exa-mcp-server|EXA_API_KEY|exaApiKey/i,
    );

    const exampleToml = readRepoFile("docs/mcp-config.example.toml");
    const contributing = readRepoFile(
      "docs/guides/development/contributing.md",
    );

    expect(exampleToml).toContain("# [mcp_servers.exa]");
    const exampleUrlMatch = /#\s*url\s*=\s*"([^"]+)"/.exec(
      exampleToml.slice(exampleToml.indexOf("# [mcp_servers.exa]")),
    );
    expect(exampleUrlMatch?.[1]).toBeDefined();
    assertCuratedExaUrl(
      exampleUrlMatch?.[1] ?? "",
      "docs/mcp-config.example.toml",
    );
    expect(exampleToml).toContain('bearer_token_env_var = "EXA_API_KEY"');
    expect(exampleToml).toContain("docs/ai/exa.md");
    expect(contributing).toContain("docs/ai/exa.md");
    expect(contributing).toContain("docs/ai/skills/research/SKILL.md");
  });
});
