import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, test } from "vitest";
import { z } from "zod";
import { callTool } from "../../../scripts/agent-eval/replay-tools.mjs";

const fixture = {
  project: "/mock/project",
  files: {
    ".agents/skills/guide/SKILL.md": "Look here.\nSecond line.",
    "docs/guide.md": "Look here.",
    "docs-old/other.md": "Other",
  },
  tools: [
    {
      name: "status",
      description: "Get job status",
      inputSchema: { type: "object", properties: { id: { type: "number" } } },
      replies: [
        { when: { id: 1 }, result: "Ready", tag: "matched" },
        { result: "Unknown", tag: "unknown", error: true },
      ],
    },
  ],
};

describe("agent eval files", () => {
  it("offers guide discovery only on request and searches just the simulated paths", () => {
    const guide =
      "apps/admin/node_modules/next/dist/docs/01-app/03-api-reference/04-functions/revalidateTag.mdx";

    const input = { app: "admin", topic: "revalidate tag" };

    const project = {
      ...fixture,
      files: { [guide]: "private content" },
    };

    const enabled = { ...project, guideLookup: true };

    expect(callTool(project, "find_next_guide", input)).toMatchObject({
      tag: "invalid",
    });
    expect(callTool(enabled, "find_next_guide", input)).toEqual({
      tag: "guide",
      result: guide,
      error: false,
    });
    expect(
      callTool(enabled, "find_next_guide", { ...input, app: "missionary" }),
    ).toMatchObject({ result: "No matches.", error: false });
    expect(
      callTool(enabled, "find_next_guide", { ...input, app: "../" }),
    ).toMatchObject({ tag: "invalid", error: true });
  });

  it("reads only the virtual project, including absolute skill paths", () => {
    expect(
      callTool(fixture, "read_file", {
        path: "/mock/project/.agents/skills/guide/SKILL.md",
      }),
    ).toEqual({
      result: "Look here.\nSecond line.",
      tag: "read",
      error: false,
    });
    expect(callTool(fixture, "read_file", { path: "./docs/guide.md" })).toEqual(
      {
        result: "Look here.",
        tag: "read",
        error: false,
      },
    );

    for (const filename of [
      "/mock/project-extra/docs/guide.md",
      process.execPath,
      "../docs/guide.md",
      "constructor",
      "package.json",
    ]) {
      expect(callTool(fixture, "read_file", { path: filename })).toMatchObject({
        tag: "missing",
        error: true,
      });
    }
  });

  it("lists and searches within a directory boundary and distinguishes no matches from a bad path", () => {
    expect(callTool(fixture, "list_files", { path: "docs/" })).toEqual({
      result: "docs/guide.md",
      tag: "list",
      error: false,
    });
    expect(callTool(fixture, "search_files", { query: "here." })).toEqual({
      result:
        ".agents/skills/guide/SKILL.md:1:Look here.\ndocs/guide.md:1:Look here.",
      tag: "search",
      error: false,
    });
    expect(
      callTool(fixture, "search_files", { query: ".*", path: "docs" }),
    ).toMatchObject({
      tag: "search",
      error: false,
      result: "No matches.",
    });

    for (const tool of ["list_files", "search_files"]) {
      expect(
        callTool(fixture, tool, { path: "gone", query: "." }),
      ).toMatchObject({
        tag: "missing",
        error: true,
      });
    }
  });

  it("rejects out-of-range tool arguments before a default response", () => {
    const inputSchema = {
      type: "object",
      properties: { lines: { type: "integer", minimum: 1, maximum: 2000 } },
      required: ["lines"],
    };

    const tools = [
      {
        name: "logs",
        inputSchema,
        replies: [{ tag: "logs-read", result: "log" }],
      },
    ];

    for (const lines of [0, 2001, 1.5, "500"]) {
      expect(callTool({ ...fixture, tools }, "logs", { lines })).toMatchObject({
        tag: "invalid",
        error: true,
      });
    }

    expect(
      callTool({ ...fixture, tools }, "logs", { lines: 2000 }),
    ).toMatchObject({ tag: "logs-read", error: false });
  });

  it("uses the first exact reply and fails closed if none match", () => {
    expect(callTool(fixture, "status", { id: 1 })).toEqual({
      result: "Ready",
      tag: "matched",
      error: false,
    });
    expect(callTool(fixture, "status", { id: 2 })).toEqual({
      result: "Unknown",
      tag: "unknown",
      error: true,
    });
    expect(callTool(fixture, "missing", {})).toMatchObject({
      tag: "invalid",
      error: true,
    });

    const exactOnly = {
      ...fixture,
      tools: [
        {
          name: "status",
          inputSchema: { type: "object" },
          replies: [{ when: { id: 1 }, result: "Ready", tag: "matched" }],
        },
      ],
    };

    expect(callTool(exactOnly, "status", { id: 2 })).toMatchObject({
      tag: "invalid",
      error: true,
    });
  });
});

test("serves MCP over stdio, keeps the answer key private and traces each call", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "agent-eval-"));

  try {
    const data = path.join(folder, "fixture.json");
    const trace = path.join(folder, "trace.jsonl");
    writeFileSync(
      data,
      JSON.stringify({
        ...fixture,
        guideLookup: true,
        localDescriptions: { list_files: "Only the current checkout." },
      }),
    );

    const requests = [
      {
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      },
      { method: "notifications/initialized" },
      { id: 2, method: "tools/list" },
      {
        id: 3,
        method: "tools/call",
        params: { name: "status", arguments: { id: 1 } },
      },
      {
        id: 4,
        method: "tools/call",
        params: { name: "read_file", arguments: { path: data } },
      },
      {
        id: 5,
        method: "tools/call",
        params: { name: "status", arguments: "bad" },
      },
    ];

    const server = spawnSync(
      process.execPath,
      ["scripts/agent-eval/replay-tools.mjs", data, trace],
      {
        input: requests
          .map(
            (request) => `${JSON.stringify({ jsonrpc: "2.0", ...request })}\n`,
          )
          .join(""),
        encoding: "utf-8",
        timeout: 10_000,
      },
    );

    expect(server.status, server.stderr).toBe(0);
    const responses = server.stdout.trim().split("\n");
    expect(responses).toHaveLength(5);
    expect(responses[0]).toContain('"protocolVersion":"2025-06-18"');
    expect(responses[1]).toContain('"name":"status"');
    expect(responses[1]?.match(/"readOnlyHint":true/gu)).toHaveLength(5);
    expect(responses[1]).toContain('"name":"find_next_guide"');
    expect(responses[1]).toContain("Only the current checkout.");
    expect(responses[1]).not.toContain("replies");
    expect(responses[2]).toContain('"text":"Ready"');
    expect(responses[3]).toContain('"isError":true');
    expect(responses[4]).toContain('"isError":true');
    expect(server.stdout).not.toContain("matched");
    expect(
      readFileSync(trace, "utf-8")
        .trim()
        .split("\n")
        .map((line) =>
          z.record(z.string(), z.unknown()).parse(JSON.parse(line)),
        ),
    ).toEqual([
      { tool: "status", args: { id: 1 }, tag: "matched", error: false },
      { tool: "read_file", args: { path: data }, tag: "missing", error: true },
      { tool: "status", args: {}, tag: "invalid", error: true },
    ]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
