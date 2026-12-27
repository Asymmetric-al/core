import type { Json, RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import type { OutcomeCode } from "./outcome-codes";
import { refuse, SOURCE_MODES } from "./source-binding-ports";
import type {
  NamespaceReader,
  Refused,
  SourceNamespace,
} from "./source-binding-ports";

const requestSchema = z.strictObject({
  sourceSystem: z.string().regex(/^[a-z][a-z0-9_]{0,79}$/),
  installation: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/),
  mode: z.enum(SOURCE_MODES),
});

export const namespaceSchema = z.object({
  id: z.guid(),
  tenant_id: z.guid(),
  environment: z.enum(["production", "preview"]),
  source_system: z.string(),
  installation: z.string(),
  mode: z.enum(SOURCE_MODES),
});

export const namespaceOf = (
  row: z.output<typeof namespaceSchema>,
): SourceNamespace => ({
  tenantId: row.tenant_id,
  environment: row.environment,
  sourceSystem: row.source_system,
  installation: row.installation,
  mode: row.mode,
});

const answerSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.enum(["registered", "existing", "found"]),
    namespace: namespaceSchema,
  }),
  z.object({ outcome: z.literal("not_found") }),
]);

export type RegisterResult =
  | {
      readonly outcome: "registered" | "existing";
      readonly id: string;
      readonly namespace: SourceNamespace;
    }
  | Refused;

export interface Reply {
  readonly data: Json | null;
  readonly error: { readonly code: string; readonly hint: string } | null;
}

export function failureCode({
  code,
  hint,
}: NonNullable<Reply["error"]>): OutcomeCode {
  if (hint === "SESSION_EXPIRED" || code.startsWith("PGRST3")) {
    return "sign_in_needed";
  }

  if (code === "42501") {
    return "access_refused";
  }

  return /^2[23]/.test(code) ? "request_refused" : "temporarily_unavailable";
}

function answered(tenantId: string, { data, error }: Reply) {
  if (error !== null) {
    return refuse(failureCode(error));
  }

  const answer = answerSchema.safeParse(data).data;

  if (answer === undefined) {
    return refuse("unexpected_failure");
  }

  if (answer.outcome === "not_found") {
    return refuse("import_not_found");
  }

  const { namespace: row } = answer;

  return row.tenant_id === tenantId
    ? {
        outcome: answer.outcome,
        id: row.id,
        namespace: namespaceOf(row),
      }
    : refuse("unexpected_failure");
}

export async function registerSourceNamespace(
  client: RpcClient,
  tenantId: string,
  request: Json,
): Promise<RegisterResult> {
  const parsed = requestSchema.safeParse(request);

  if (!parsed.success) {
    return refuse("request_refused");
  }

  const result = answered(
    tenantId,
    await client.rpc(
      "register_imports_source_namespace",
      rpcArgs("register_imports_source_namespace", {
        p_tenant_id: tenantId,
        p_source_system: parsed.data.sourceSystem,
        p_installation: parsed.data.installation,
        p_mode: parsed.data.mode,
      }),
    ),
  );

  if (result.outcome === "refused") {
    return result;
  }

  return result.outcome === "found"
    ? refuse("unexpected_failure")
    : { ...result, outcome: result.outcome };
}

const listSchema = z.object({
  outcome: z.literal("found"),
  namespaces: z.array(namespaceSchema),
});

export interface KnownSource {
  readonly id: string;
  readonly namespace: SourceNamespace;
}

export async function listSourceNamespaces(
  client: RpcClient,
  tenantId: string,
): Promise<
  | { readonly outcome: "found"; readonly sources: readonly KnownSource[] }
  | Refused
> {
  const { data, error } = await client.rpc(
    "list_imports_source_namespaces",
    rpcArgs("list_imports_source_namespaces", { p_tenant_id: tenantId }),
  );

  if (error !== null) {
    return refuse(failureCode(error));
  }

  const answer = listSchema.safeParse(data).data;

  return answer?.namespaces.every((row) => row.tenant_id === tenantId)
    ? {
        outcome: "found",
        sources: answer.namespaces.map((row) => ({
          id: row.id,
          namespace: namespaceOf(row),
        })),
      }
    : refuse("unexpected_failure");
}

export const staffNamespaceReader =
  (client: RpcClient): NamespaceReader =>
  async (tenantId, namespaceId) => {
    const result = answered(
      tenantId,
      await client.rpc(
        "read_imports_source_namespace",
        rpcArgs("read_imports_source_namespace", {
          p_tenant_id: tenantId,
          p_namespace_id: namespaceId,
        }),
      ),
    );

    return result.outcome === "refused"
      ? result
      : { outcome: "found", namespace: result.namespace };
  };
