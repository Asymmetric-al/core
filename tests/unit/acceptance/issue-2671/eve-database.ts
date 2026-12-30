import type { Client } from "pg";
import { z } from "zod";
import { asCaller, asRoleInTx } from "../issue-2681/eve-human-commands-harness";
import type { Answer, Caller } from "../issue-2681/eve-human-commands-harness";

const columns = `id, run_id, tenant_id, actor_id, actor_profile_id, actor_role,
  identity_mode, initiator_type, initiator_id, policy_id, policy_status,
  governance_state_version, action, target, result, tool_name, subagent_name,
  model_role, evidence_summary, change_summary, decision_summary, debug_metadata,
  redaction_version, created_at`;

const functions = new Set([
  "append_eve_audit_event_for_session",
  "append_eve_shared_context_claim",
  "append_eve_shared_context_claim_for_session",
  "claim_eve_session_ownership_for_session",
  "consult_eve_approval_budget_policy",
  "consult_eve_runtime_budget_for_session",
  "consult_eve_runtime_budget_policy",
  "read_eve_governance_for_worker",
  "read_eve_governance_snapshot_for_session",
  "record_eve_governance_decision_for_worker",
  "resolve_eve_shared_context_conflict",
  "resolve_eve_shared_context_conflict_for_session",
]);

const ownership =
  "session_id, tenant_id, owner_actor_id, owner_profile_id, identity_mode, actor_role, initiator_type, initiator_id";

export function eveDatabase(db: Client, operator: Caller | null) {
  const refusals: string[] = [];
  let pending = Promise.resolve();

  async function query(sql: string, params: unknown[]): Promise<Answer> {
    return operator
      ? await asCaller(db, operator, sql, params)
      : await asRoleInTx(db, "service_role", sql, params);
  }

  async function dispatch(request: Request) {
    const { pathname, searchParams } = new URL(request.url);
    const name = pathname.split("/").at(-1) ?? "";

    if (request.method === "GET") {
      const eq = (key: string) => searchParams.get(key)?.slice(3);
      const tenant = eq("tenant_id");
      const root = eq("root_session_id");

      switch (name) {
        case "eve_session_ownership": {
          return await query(
            `SELECT ${ownership} FROM public.eve_session_ownership WHERE session_id=$1`,
            [eq("session_id")],
          );
        }

        case "eve_shared_context_claims": {
          return await query(
            "SELECT * FROM public.eve_shared_context_claims WHERE tenant_id=$1 AND root_session_id=$2 ORDER BY created_at",
            [tenant, root],
          );
        }

        case "eve_shared_context_conflicts": {
          return searchParams.has("id")
            ? await query(
                "SELECT * FROM public.eve_shared_context_conflicts WHERE tenant_id=$1 AND id=$2",
                [tenant, eq("id")],
              )
            : await query(
                "SELECT * FROM public.eve_shared_context_conflicts WHERE tenant_id=$1 AND root_session_id=$2 ORDER BY created_at",
                [tenant, root],
              );
        }

        case "eve_shared_context_resolutions": {
          return await query(
            "SELECT * FROM public.eve_shared_context_resolutions WHERE tenant_id=$1 AND conflict_id=ANY($2::uuid[])",
            [tenant, searchParams.get("conflict_id")?.slice(4, -1).split(",")],
          );
        }

        default: {
          throw new Error(`Unexpected Eve read ${pathname}`);
        }
      }
    }

    const body = z
      .record(z.string().regex(/^[a-z_]+$/u), z.unknown())
      .parse(await request.json());

    if (pathname.startsWith("/rest/v1/rpc/") && functions.has(name)) {
      const args = Object.keys(body).map(
        (key, index) => `${key} => $${index + 1}`,
      );

      return await query(
        `SELECT public.${name}(${args.join(",")}) AS r`,
        Object.values(body),
      );
    }

    if (name === "eve_audit_events" || name === "eve_session_ownership") {
      const fields = name === "eve_audit_events" ? columns : ownership;

      return await query(
        `INSERT INTO public.${name} (${fields}) SELECT ${fields} FROM jsonb_populate_record(NULL::public.${name},$1)`,
        [body],
      );
    }

    throw new Error(`Unexpected Eve write ${pathname}`);
  }

  async function respond(input: RequestInfo | URL, init?: RequestInit) {
    const request = new Request(input, init);
    const task = pending.then(async () => await dispatch(request));
    pending = task.then(() => undefined).catch(() => undefined);
    const answer = await task;

    if (!answer.ok) {
      if (
        answer.code !== "23505" ||
        !request.url.endsWith("/eve_session_ownership")
      ) {
        refusals.push(`${answer.code} ${answer.message}`);
      }

      return Response.json(answer, { status: 400 });
    }

    if (request.method === "GET") {
      return Response.json(answer.rows);
    }

    return answer.rows.length
      ? Response.json(answer.rows[0]?.r)
      : new Response(null, { status: 201 });
  }

  return { respond, refusals };
}
