import { z } from "zod";

import { readLimited } from "./archon";
import { BackendError } from "./backend-error";
import { StateUnavailableError } from "./state";
import { controlActionSchema, CONVERSATION_PATTERN } from "../lib/factory";
import {
  EVIDENCE_CATEGORIES,
  HISTORY_KINDS,
  LEDGER_PAGE_LIMIT,
} from "../lib/ledger";

import type { Factory } from "./factory";

const requestId = z.string().min(8).max(128);

const bodies = {
  control: z
    .object({
      requestId,
      action: controlActionSchema,
      confirmed: z.boolean().optional(),
    })
    .strict(),
  ask: z
    .object({
      requestId,
      conversation: z.string().regex(CONVERSATION_PATTERN).nullable(),
      question: z.string().min(1).max(2000),
    })
    .strict(),
  apply: z
    .object({
      conversation: z.string().regex(CONVERSATION_PATTERN),
      message: z.string().min(8).max(128),
      priority: z.number().int().min(0).max(100).optional(),
      endState: z.enum(["PR_READY", "MERGED"]).optional(),
      confirmed: z.boolean().optional(),
    })
    .strict(),
};

const page = {
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(LEDGER_PAGE_LIMIT).default(50),
  q: z.string().trim().max(200).optional(),
};

/** Query parameters of one History or Checks & reviews page. */
const ledgerQuery = z.discriminatedUnion("view", [
  z
    .object({
      view: z.literal("history"),
      ...page,
      kind: z.enum(HISTORY_KINDS).optional(),
    })
    .strict(),
  z
    .object({
      view: z.literal("evidence"),
      ...page,
      category: z.enum(EVIDENCE_CATEGORIES).optional(),
      currency: z.enum(["current", "superseded", "all"]).optional(),
    })
    .strict(),
]);

const noStore = (status = 200): ResponseInit => ({
  status,
  headers: { "Cache-Control": "no-store" },
});

async function body(request: Request) {
  if (Number(request.headers.get("content-length") ?? 0) > 40_000) {
    throw new BackendError("Request too large", 413);
  }

  const text = await readLimited(request.body, 40_000);

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BackendError("Invalid Console JSON", 400);
  }
}

/**
 * The Console BFF. `authorize` has already run (Basic auth, exact origin and
 * host, same-origin for writes); every path below is an explicit capability.
 */
export async function dispatch(
  request: Request,
  factory: Factory,
): Promise<Response> {
  const url = new URL(request.url);

  const path = url.pathname
    .slice("/api/console/".length)
    .split("/")
    .filter(Boolean)
    .map((part) => decodeURIComponent(part));

  const [head, second, third] = path;

  try {
    if (request.method === "GET") {
      if (path.length === 1 && head === "snapshot") {
        const offset = Number(url.searchParams.get("offset") ?? "0");

        if (!Number.isInteger(offset) || offset < 0 || offset > 100_000) {
          throw new BackendError("Invalid page offset", 400);
        }

        return Response.json(await factory.snapshot(offset), noStore());
      }

      if (path.length === 2 && head === "issues") {
        const issue = Number(second);

        if (!/^[1-9][0-9]{0,7}$/.test(second ?? "")) {
          throw new BackendError("Invalid issue number", 400);
        }

        return Response.json(await factory.issue(issue), noStore());
      }

      if (path.length === 2 && head === "runs") {
        return Response.json(await factory.runDetail(second ?? ""), noStore());
      }

      if (path.length === 3 && head === "runs" && third === "artifacts") {
        return Response.json(
          await factory.runArtifacts(second ?? ""),
          noStore(),
        );
      }

      if (path.length === 1 && head === "chat") {
        return Response.json(await factory.chat(), noStore());
      }

      if (path.length === 2 && head === "chat") {
        return Response.json(await factory.conversation(second), noStore());
      }

      if (path.length === 1 && head === "ledger") {
        return Response.json(
          await factory.ledger(
            ledgerQuery.parse(Object.fromEntries(url.searchParams)),
          ),
          noStore(),
        );
      }

      if (path.length === 1 && head === "performance") {
        return Response.json(await factory.performance(), noStore());
      }

      if (path.length === 2 && head === "analysis") {
        return Response.json(await factory.report(second), noStore());
      }

      throw new BackendError("Unavailable Console capability", 404);
    }

    if (request.method === "POST") {
      if (path.length === 1 && head === "request-ids") {
        return Response.json({ requestId: factory.mintRequestId() }, noStore());
      }

      const parsed = await body(request);

      if (path.length === 1 && head === "controls") {
        const input = bodies.control.parse(parsed);

        return Response.json(
          await factory.execute(input.action, input.requestId, {
            confirmed: input.confirmed === true,
          }),
          noStore(),
        );
      }

      if (path.length === 2 && head === "chat" && second === "ask") {
        const input = bodies.ask.parse(parsed);

        return Response.json(
          await factory.ask(
            input.requestId,
            input.conversation,
            input.question,
          ),
          noStore(),
        );
      }

      if (path.length === 2 && head === "chat" && second === "apply") {
        const input = bodies.apply.parse(parsed);

        return Response.json(
          await factory.apply(
            input.conversation,
            input.message,
            { priority: input.priority, endState: input.endState },
            input.confirmed === true,
          ),
          noStore(),
        );
      }

      throw new BackendError(
        "Unavailable Console operation; no fallback is performed",
        404,
      );
    }

    throw new BackendError("Method not allowed", 405);
  } catch (error) {
    if (error instanceof BackendError) {
      return Response.json({ error: error.message }, noStore(error.status));
    }

    if (error instanceof StateUnavailableError) {
      return Response.json({ error: error.message }, noStore(503));
    }

    if (error instanceof z.ZodError) {
      return Response.json({ error: "Invalid Console request" }, noStore(400));
    }

    return Response.json(
      {
        error:
          "Console unavailable. Reconcile configuration and backend health.",
      },
      noStore(503),
    );
  }
}
