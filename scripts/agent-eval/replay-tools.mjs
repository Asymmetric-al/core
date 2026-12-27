import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { findNextGuides } from "../next-guide.mjs";

const pathProperty = { path: { type: "string" } };

const guideInput = z.strictObject({
  app: z.enum(["admin", "donor", "missionary", "committed"]),
  topic: z.string().min(1),
});

const guideTool = {
  name: "find_next_guide",
  description:
    "Find Next.js App Router guide paths by topic or filename in one app's installed docs. Falls back to committed docs for missing topics. Choose committed to skip installed docs. Open the returned paths with read_file.",
  inputSchema: z.toJSONSchema(guideInput),
};

const fileTools = [
  {
    name: "read_file",
    description: "Read a file by project-relative or absolute path.",
    inputSchema: {
      type: "object",
      properties: pathProperty,
      required: ["path"],
    },
  },
  {
    name: "list_files",
    description: "List project files recursively under a directory.",
    inputSchema: { type: "object", properties: pathProperty },
  },
  {
    name: "search_files",
    description: "Find literal text in project files, optionally under a path.",
    inputSchema: {
      type: "object",
      properties: { ...pathProperty, query: { type: "string" } },
      required: ["query"],
    },
  },
];

const missing = { result: "Path not found.", tag: "missing", error: true };

const invalid = {
  result: "No matching tool or arguments.",
  tag: "invalid",
  error: true,
};

function filePath(project, path = ".") {
  if (typeof path !== "string") {
    return null;
  }

  if (path === project || path === ".") {
    return "";
  }

  const relative = path.startsWith(`${project}/`)
    ? path.slice(project.length + 1)
    : path;

  return relative.replace(/^\.\//u, "").replace(/\/$/u, "");
}

function fileTool(fixture, tool, args) {
  const path = filePath(fixture.project, args.path);

  if (path === null) {
    return invalid;
  }

  if (tool === "read_file") {
    return path && Object.hasOwn(fixture.files, path)
      ? { result: fixture.files[path], tag: "read", error: false }
      : missing;
  }

  const files = Object.keys(fixture.files)
    .filter((file) => !path || file === path || file.startsWith(`${path}/`))
    .sort();

  if (path && files.length === 0) {
    return missing;
  }

  if (tool === "list_files") {
    return { result: files.join("\n"), tag: "list", error: false };
  }

  if (typeof args.query !== "string" || !args.query) {
    return invalid;
  }

  const lines = files.flatMap((file) =>
    fixture.files[file]
      .split("\n")
      .flatMap((line, index) =>
        line.includes(args.query) ? [`${file}:${index + 1}:${line}`] : [],
      ),
  );

  return {
    result: lines.join("\n") || "No matches.",
    tag: "search",
    error: false,
  };
}

export function callTool(fixture, tool, args) {
  if (fixture.guideLookup && tool === guideTool.name) {
    const input = guideInput.safeParse(args);

    if (!input.success) {
      return invalid;
    }

    const matches = findNextGuides(
      Object.keys(fixture.files),
      input.data.app,
      input.data.topic,
    );

    return {
      result: matches.join("\n") || "No matches.",
      tag: "guide",
      error: false,
    };
  }

  if (fileTools.some(({ name }) => name === tool)) {
    return fileTool(fixture, tool, args);
  }

  const spec = fixture.tools.find(({ name }) => name === tool);

  if (!spec) {
    return invalid;
  }

  const parsed = z.fromJSONSchema(spec.inputSchema).safeParse(args);

  if (!parsed.success) {
    return {
      ...invalid,
      result: `Invalid arguments. ${parsed.error.issues.map((issue) => issue.message).join(" ")}`,
    };
  }

  const reply = spec.replies.find(({ when }) =>
    Object.entries(when ?? {}).every(
      ([key, value]) =>
        Object.hasOwn(args, key) && isDeepStrictEqual(args[key], value),
    ),
  );

  return reply
    ? { result: reply.result, tag: reply.tag, error: reply.error ?? false }
    : invalid;
}

function respond({ method, params }, fixture, trace) {
  switch (method) {
    case "initialize": {
      return {
        result: {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "core-fixture", version: "1.0.0" },
        },
      };
    }

    case "ping": {
      return { result: {} };
    }

    case "tools/list": {
      const tools = fixture.tools.map(({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema,
      }));

      if (fixture.guideLookup) {
        tools.push(guideTool);
      }

      const local = fileTools.map((tool) => ({
        ...tool,
        description: fixture.localDescriptions?.[tool.name] ?? tool.description,
      }));

      const annotations = {
        readOnlyHint: true,
        openWorldHint: false,
        destructiveHint: false,
      };

      return {
        result: {
          tools: [...local, ...tools].map((tool) => ({
            ...tool,
            annotations,
          })),
        },
      };
    }

    case "tools/call": {
      const tool = typeof params?.name === "string" ? params.name : "";
      const { arguments: supplied = {} } = params ?? {};

      const valid =
        supplied !== null &&
        typeof supplied === "object" &&
        !Array.isArray(supplied);

      const args = valid ? supplied : {};

      const { result, tag, error } = valid
        ? callTool(fixture, tool, args)
        : invalid;

      appendFileSync(trace, `${JSON.stringify({ tool, args, tag, error })}\n`);

      return {
        result: { content: [{ type: "text", text: result }], isError: error },
      };
    }

    default: {
      return { error: { code: -32_601, message: "Method not found" } };
    }
  }
}

if (invokedDirectly(import.meta.url)) {
  const [file, trace] = process.argv.slice(2);
  const fixture = JSON.parse(readFileSync(file, "utf-8"));
  const input = createInterface({ input: process.stdin });

  for await (const line of input) {
    const request = JSON.parse(line);

    if (Object.hasOwn(request, "id")) {
      const response = respond(request, fixture, trace);

      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: request.id, ...response })}\n`,
      );
    }
  }
}
