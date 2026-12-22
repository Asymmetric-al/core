// TEST-ONLY loopback fixture for the Playwright run (127.0.0.1:39994).
// It serves the synthetic Archon HTTP surface and answers the two fake
// executables the production Console spawns unchanged:
//   tests/fixtures/archon-cli.mjs  -> POST /fixture/cli     (archon state get|list)
//   tests/fixtures/control-cli.mjs -> POST /fixture/control (control.mjs commands)
// Nothing here is used by the production build.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { z } from "zod";

import { createEngine } from "./fixtures/engine-fixture";
import { FixtureControl, createFixtureState } from "./fixtures/factory-fixture";
import type { FireHook, FixtureDocument } from "./fixtures/factory-fixture";
import { seedScale } from "./fixtures/scale-fixture";

const PORT = 39_994;

const jsonList = z.array(z.json());

const invocationSchema = z.object({
  argv: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
});

type Invocation = z.infer<typeof invocationSchema>;

const scaleRequest = z.object({
  issues: z.number().optional(),
  history: z.number().optional(),
});

const failureRequest = z
  .object({ reason: z.string().nullable().catch(null) })
  .catch({ reason: null });

const issueFieldsRequest = z.object({
  issue: z.number().int().positive(),
  fields: z.record(z.string(), z.json()),
});

const healthRequest = z
  .object({ healthy: z.boolean().optional().catch(undefined) })
  .catch({});

function proposal(question: string) {
  const hold = /hold\s*#?(\d+)/i.exec(question);

  if (hold) {
    return {
      kind: "hold",
      issue: Number(hold[1]),
      issues: [],
      endState: "unchanged",
      reason: "Operator asked to hold it",
      status: "proposed",
    };
  }

  const priority = /priorit\w*\s*#?(\d+)/i.exec(question);

  if (priority) {
    return {
      kind: "reprioritize",
      issue: Number(priority[1]),
      issues: [],
      endState: "unchanged",
      reason: "Operator asked to reprioritize",
      status: "proposed",
    };
  }

  if (/stop the factory/i.test(question)) {
    return {
      kind: "stop",
      issue: 0,
      issues: [],
      endState: "unchanged",
      reason: "Operator asked to stop",
      status: "proposed",
    };
  }

  return null;
}

function listed(document: FixtureDocument | null, key: string) {
  return document ? jsonList.parse(document[key]) : [];
}

function build() {
  const engine = createEngine();
  const state = createFixtureState();
  const timers: ReturnType<typeof setTimeout>[] = [];

  const fire: FireHook = (workflow, inputs) => {
    const runId = randomUUID();

    if (workflow === "answer") {
      engine.start(runId, "core-answer", "Synthetic Samson turn");
      timers.push(
        setTimeout(() => {
          const name = `core/chat/${inputs.conversation}`;
          const messages = listed(state.value(name), "messages");
          const question = inputs.question;
          const operation = proposal(question);
          const at = new Date().toISOString();
          state.set(name, {
            v: 1,
            messages: [
              ...messages,
              { role: "operator", text: question, request: inputs.request, at },
              {
                role: "samson",
                request: inputs.request,
                at,
                run: runId,
                text: `Synthetic Samson reply: ${operation ? `I can ${operation.kind} as proposed below.` : "two rounds are running (#101 build, #102 reviews)."}`,
                sources: ["core/issues/101", "core/issues/102"],
                operation,
              },
            ].slice(-24),
          });
          engine.finish(runId);
        }, 1200),
      );
    } else {
      engine.start(runId, "core-analyze", "Synthetic analysis");
      timers.push(
        setTimeout(() => {
          const at = new Date().toISOString();
          state.set(`core/analysis/reports/${runId}`, {
            v: 1,
            run: runId,
            scope: inputs.scope,
            trigger: "operator",
            status: "completed",
            problem: "",
            at,
            result: {
              result: "no-actionable-concern",
              observations: [
                {
                  text: "Synthetic observation: rounds are progressing",
                  evidence: ["E1"],
                },
              ],
              findings: [],
              coverage_limits: ["Synthetic fixture packet"],
            },
          });

          const reports = listed(state.value("core/analysis"), "reports");

          state.set("core/analysis", {
            v: 1,
            reports: [
              ...reports,
              {
                run: runId,
                scope: inputs.scope,
                trigger: "operator",
                status: "completed",
                at,
                findings: 0,
              },
            ],
          });
          engine.finish(runId);
        }, 1200),
      );
    }

    return {
      ok: true,
      outcome: "accepted",
      status: 200,
      receipt: `receipt-${runId.slice(0, 8)}`,
    };
  };

  const control = new FixtureControl(state, {
    cancel: (runId) => engine.cancel(runId),
    fire,
  });

  return { engine, state, control, timers };
}

let world = build();

function send(
  response: ServerResponse,
  status: number,
  body: string,
  type = "application/json",
) {
  response.writeHead(status, { "Content-Type": type });
  response.end(body);
}

function sendJson(response: ServerResponse, status: number, value: unknown) {
  send(response, status, JSON.stringify(value));
}

/** The Console must pass the documented minimal environment and project. */
function environmentProblem(env: Invocation["env"]) {
  if (
    !env?.ARCHON_HOME ||
    env.ARCHON_USER_ID !== "core-factory" ||
    !env.HOME ||
    !env.PATH
  ) {
    return "fixture: missing or unexpected factory environment";
  }

  if (Object.keys(env).some((key) => /PASSWORD|CONSOLE_/.test(key))) {
    return "fixture: Console variables leaked into the child environment";
  }

  return null;
}

async function archonCli({ argv = [], env }: Invocation) {
  const problem = environmentProblem(env);

  if (problem) {
    return { code: 64, stdout: "", stderr: problem };
  }

  const project = argv[argv.indexOf("--project") + 1];

  if (project !== "_folder/control") {
    return { code: 64, stdout: "", stderr: "fixture: wrong project" };
  }

  const [group, verb] = argv;

  if (group !== "state") {
    return { code: 64, stdout: "", stderr: "fixture: unsupported command" };
  }

  try {
    if (verb === "get") {
      return {
        code: 0,
        stdout: JSON.stringify(await world.state.get(argv[2])),
      };
    }

    if (verb === "list" && argv.includes("--values")) {
      const prefix = argv[argv.indexOf("--prefix") + 1];

      return {
        code: 0,
        stdout: JSON.stringify({ documents: await world.state.list(prefix) }),
      };
    }
  } catch (error) {
    return { code: 1, stdout: "", stderr: String(error) };
  }

  return { code: 64, stdout: "", stderr: "fixture: unsupported state command" };
}

function controlCli({ argv = [], env }: Invocation) {
  const problem = environmentProblem(env);

  if (problem) {
    return { code: 64, stdout: "", stderr: problem };
  }

  const result = world.control.invoke(argv);

  return {
    code: result.exit ?? 1,
    stdout: result.json ? `${JSON.stringify(result.json)}\n` : "",
  };
}

async function readJson<T>(
  request: AsyncIterable<Buffer>,
  schema: z.ZodType<T>,
) {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(chunk);
  }

  const body = Buffer.concat(chunks).toString();

  return schema.parse(body ? JSON.parse(body) : {});
}

async function respond(request: IncomingMessage, response: ServerResponse) {
  const url = request.url ?? "/";
  const path = new URL(url, `http://127.0.0.1:${PORT}`).pathname;

  try {
    if (path === "/fixture/reset" && request.method === "POST") {
      for (const timer of world.timers) {
        clearTimeout(timer);
      }

      world = build();
      sendJson(response, 200, { reset: true });

      return;
    }

    // TEST-ONLY: replace the factory state with the labeled synthetic scale
    // fixture (about 2,000 issues with long histories).
    if (path === "/fixture/scale" && request.method === "POST") {
      const body = await readJson(request, scaleRequest);
      const issues = Math.min(5000, Math.max(1, body.issues ?? 2000));
      const history = Math.min(40, Math.max(1, body.history ?? 40));
      world.state.docs.clear();

      for (const [name, value] of Object.entries(
        seedScale({ issues, history }),
      )) {
        world.state.set(name, value);
      }

      sendJson(response, 200, { issues, history });

      return;
    }

    if (path === "/fixture/state-failure" && request.method === "POST") {
      const failure = await readJson(request, failureRequest);
      world.state.failure = failure.reason;
      sendJson(response, 200, { failure: world.state.failure });

      return;
    }

    if (path === "/fixture/issue-fields" && request.method === "POST") {
      const { issue, fields } = await readJson(request, issueFieldsRequest);
      const name = `core/issues/${issue}`;
      const current = world.state.value(name);

      if (current === null) {
        sendJson(response, 404, { error: `${name} is not seeded` });

        return;
      }

      world.state.set(name, { ...current, ...fields });
      sendJson(response, 200, { issue });

      return;
    }

    if (path === "/fixture/engine-health" && request.method === "POST") {
      const { healthy: requested } = await readJson(request, healthRequest);
      const healthy = requested !== false;
      world.engine.setHealthy(healthy);
      sendJson(response, 200, { healthy });

      return;
    }

    if (path === "/fixture/calls") {
      sendJson(response, 200, { calls: world.control.calls });

      return;
    }

    if (path === "/fixture/cli" && request.method === "POST") {
      sendJson(
        response,
        200,
        await archonCli(await readJson(request, invocationSchema)),
      );

      return;
    }

    if (path === "/fixture/control" && request.method === "POST") {
      sendJson(
        response,
        200,
        controlCli(await readJson(request, invocationSchema)),
      );

      return;
    }

    if (path.startsWith("/api/")) {
      const result = await world.engine.handle(request.method ?? "GET", url);
      send(
        response,
        result.status,
        await result.text(),
        result.headers.get("content-type") ?? "text/plain",
      );

      return;
    }

    sendJson(response, 404, { error: "No test fixture endpoint" });
  } catch (error) {
    sendJson(response, 500, { error: String(error) });
  }
}

const server = createServer((request, response) => {
  respond(request, response).catch((responseError: unknown) => {
    response.destroy(
      responseError instanceof Error ? responseError : undefined,
    );
  });
});

server.listen(PORT, "127.0.0.1");

process.once("SIGTERM", () => server.closeAllConnections());
