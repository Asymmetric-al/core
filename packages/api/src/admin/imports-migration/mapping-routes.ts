import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ensureJsonBody } from "../../shared/http-errors";
import { accessSubject, createDataToolsAccess } from "./data-tools-access";
import type { AccessDecision } from "./data-tools-access";
import { importPorts } from "./import-bindings";
import { searchIn } from "./import-handlers";
import { wantedIn } from "./import-list-answer";
import { LIST_WORDS, momentIn } from "./import-list-words";
import { tidyName } from "./import-name";
import { answered } from "./import-records";
import { changeRequest, exceedsMappingLimit } from "./mapping-answers";
import type { MappingsAnswer } from "./mapping-answers";
import { refusal } from "./outcome-codes";
import { SOURCE_MODES } from "./source-binding-ports";
import { sourceLabel } from "./source-names";
import { withImportsOperation } from "./with-imports-operation";

const listed = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  time_zone: z.string(),
  can_manage: z.boolean(),
  any: z.boolean(),
  total: z.int().nonnegative(),
  page: z.int().positive(),
  mappings: z.array(
    z.object({
      id: z.guid(),
      name: z.string(),
      version: z.int32().positive(),
      sequence: z.int32().nonnegative(),
      source_system: z.string(),
      installation: z.string(),
      mode: z.enum(SOURCE_MODES),
      used_by: z.string().nullable(),
      used_at: z.iso.datetime({ offset: true }),
    }),
  ),
});

const recorded = z.object({ outcome: z.enum(["existing", "recorded"]) });

function requireAccess(answer: AccessDecision) {
  if (!answer.allowed) {
    throw refusal(
      answer.reason === "not_held"
        ? "access_refused"
        : "temporarily_unavailable",
    );
  }
}

const PRIVATE = { headers: { "cache-control": "no-store" } };

export const listMappings = withImportsOperation(
  async ({ auth, request, sessionClient }) => {
    const ports = importPorts();
    const subject = accessSubject(auth);
    const access = createDataToolsAccess(ports.access);
    requireAccess(await access.decide(subject, { key: "imports.view" }));
    const hidden = await ports.hidesValues(request, subject);
    const { page, size } = wantedIn(request.nextUrl.searchParams);
    const search = searchIn(request)?.trim() ?? "";

    if (hidden && search) {
      throw refusal("search_hidden");
    }

    if (exceedsMappingLimit(search)) {
      throw refusal("request_refused");
    }

    const result = answered(
      listed,
      await sessionClient.rpc(
        "read_remembered_mappings",
        rpcArgs("read_remembered_mappings", {
          p_tenant_id: subject.tenantId,
          p_page: page,
          p_page_size: size,
          p_search: search,
        }),
      ),
    );

    if (result.outcome === "refused") {
      throw refusal(result.code);
    }

    if (result.tenant_id !== subject.tenantId) {
      throw refusal("unexpected_failure");
    }

    const canChange =
      !hidden &&
      result.can_manage &&
      (await access.decideManage(subject)).allowed;

    const answer: MappingsAnswer = {
      any: result.any,
      total: result.total,
      page: result.page,
      pageSize: size,
      mappings: result.mappings.map((row) => ({
        name: hidden ? null : row.name,
        source: hidden
          ? null
          : sourceLabel({
              sourceSystem: row.source_system,
              installation: row.installation,
              mode: row.mode,
            }),
        when: momentIn(row.used_at, result.time_zone),
        by: hidden ? null : (row.used_by ?? LIST_WORDS.noStarterName),
        edit: canChange
          ? { mappingId: row.id, sequence: row.sequence, version: row.version }
          : null,
      })),
    };

    return NextResponse.json(answer, PRIVATE);
  },
);

export const changeMapping = withImportsOperation(
  async ({ auth, request, sessionClient }) => {
    const ports = importPorts();
    const subject = accessSubject(auth);
    const access = createDataToolsAccess(ports.access);
    const manage = await access.decideManage(subject);

    if (!manage.allowed && manage.reason === "not_held") {
      requireAccess(await access.decide(subject, { key: "imports.view" }));
      throw refusal("mapping_not_found");
    }

    requireAccess(manage);

    if (await ports.hidesValues(request, subject)) {
      throw refusal("access_refused");
    }

    const change = changeRequest.safeParse(await ensureJsonBody(request)).data;

    if (change === undefined) {
      throw refusal("request_refused");
    }

    const name = tidyName(change.name);

    if (
      !name ||
      exceedsMappingLimit(name) ||
      (change.activity === "deleted" && name !== change.name)
    ) {
      throw refusal("mapping_name_needed");
    }

    const answer = answered(
      recorded,
      await sessionClient.rpc(
        "change_remembered_mapping",
        rpcArgs("change_remembered_mapping", {
          p_tenant_id: subject.tenantId,
          p_mapping_id: change.mappingId,
          p_operation_id: change.operationId,
          p_expected_version: change.version,
          p_expected_sequence: change.sequence,
          p_activity: change.activity,
          p_name: name,
        }),
      ),
    );

    if (answer.outcome === "refused") {
      if (answer.code === "import_not_found") {
        throw refusal("mapping_not_found");
      }

      throw refusal(
        answer.code === "name_needed" ? "mapping_name_needed" : answer.code,
      );
    }

    return NextResponse.json({ saved: true }, PRIVATE);
  },
);
