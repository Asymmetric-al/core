import { rpcArgs, toJsonArray, toJsonObject } from "@asym/database/types";

import {
  activeImportSchema,
  importClaimSchema,
  importPurgeReportSchema,
  importStatusSchema,
  importTickSchema,
  importUploadSchema,
} from "./contract";

import type {
  ApplyImportChunkArgs,
  ClaimImportChunkArgs,
  CommitImportArgs,
  ConfirmImportAddressesArgs,
  HumanImports,
  IssueImportUploadArgs,
  PurgeImportChunkArgs,
  PurgeImports,
  ReadImportBatchArgs,
  ResumeImportArgs,
  ReverseImportArgs,
  ReverseImportChunkArgs,
  StageImportChunkArgs,
  StartImportDryRunArgs,
  WorkerImports,
} from "./contract";
import type { RequestSessionClient } from "../../../shared/request-session-client";
import type { Database } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";

interface RpcFailure {
  message: string;
  code?: string | null;
  details?: string | null;
  hint?: string | null;
}

export class ImportRpcError extends Error {
  readonly code: string | null;
  readonly details: string | null;
  readonly hint: string | null;

  constructor(failure: RpcFailure) {
    super(failure.message);
    this.name = "ImportRpcError";
    this.code = failure.code ?? null;
    this.details = failure.details ?? null;
    this.hint = failure.hint ?? null;
  }
}

function unwrapRpc<T>(result: { data: T; error: RpcFailure | null }): T {
  if (result.error) {
    throw new ImportRpcError(result.error);
  }

  return result.data;
}

export const importArgs = {
  read_active_import() {
    return rpcArgs("read_active_import", {});
  },
  issue_import_upload(args: IssueImportUploadArgs) {
    return rpcArgs("issue_import_upload", {
      p_source: args.p_source,
      p_request_id: args.p_request_id,
    });
  },
  start_import_dry_run(args: StartImportDryRunArgs) {
    return rpcArgs("start_import_dry_run", {
      p_batch_id: args.p_batch_id,
    });
  },
  read_import_batch(args: ReadImportBatchArgs) {
    return rpcArgs("read_import_batch", {
      p_batch_id: args.p_batch_id,
      p_after: args.p_after,
    });
  },
  commit_import(args: CommitImportArgs) {
    return rpcArgs("commit_import", {
      p_batch_id: args.p_batch_id,
      p_digest: args.p_digest,
      p_expected: toJsonObject(args.p_expected),
      p_reason: args.p_reason,
    });
  },
  reverse_import(args: ReverseImportArgs) {
    return rpcArgs("reverse_import", {
      p_batch_id: args.p_batch_id,
      p_action: args.p_action,
      p_reason: args.p_reason,
    });
  },
  resume_import(args: ResumeImportArgs) {
    return rpcArgs("resume_import", {
      p_batch_id: args.p_batch_id,
      p_phase: args.p_phase,
      p_reason: args.p_reason,
    });
  },
  confirm_import_addresses(args: ConfirmImportAddressesArgs) {
    return rpcArgs("confirm_import_addresses", {
      p_batch_id: args.p_batch_id,
      p_action: args.p_action,
      p_reason: args.p_reason,
    });
  },
  claim_import_chunk(args: ClaimImportChunkArgs) {
    return rpcArgs("claim_import_chunk", {
      p_phase: args.p_phase,
    });
  },
  stage_import_chunk(args: StageImportChunkArgs) {
    return rpcArgs("stage_import_chunk", {
      p_batch_id: args.p_batch_id,
      p_attempt: args.p_attempt,
      p_offset: args.p_offset,
      p_next: args.p_next,
      p_rows: toJsonArray(args.p_rows),
      p_eof: args.p_eof,
    });
  },
  apply_import_chunk(args: ApplyImportChunkArgs) {
    return rpcArgs("apply_import_chunk", {
      p_batch_id: args.p_batch_id,
      p_attempt: args.p_attempt,
    });
  },
  reverse_import_chunk(args: ReverseImportChunkArgs) {
    return rpcArgs("reverse_import_chunk", {
      p_batch_id: args.p_batch_id,
      p_attempt: args.p_attempt,
    });
  },
  report_import_purge() {
    return rpcArgs("report_import_purge", {});
  },
  claim_import_purge() {
    return rpcArgs("claim_import_purge", {});
  },
  purge_import_chunk(args: PurgeImportChunkArgs) {
    return rpcArgs("purge_import_chunk", {
      p_batch_id: args.p_batch_id,
      p_attempt: args.p_attempt,
      p_problem: args.p_problem,
    });
  },
} as const;

export function humanImports(session: RequestSessionClient): HumanImports {
  return {
    async read_active_import() {
      const data = unwrapRpc(
        await session.rpc(
          "read_active_import",
          importArgs.read_active_import(),
        ),
      );

      return activeImportSchema.parse(data);
    },
    async issue_import_upload(args) {
      const data = unwrapRpc(
        await session.rpc(
          "issue_import_upload",
          importArgs.issue_import_upload(args),
        ),
      );

      return importUploadSchema.parse(data);
    },
    async start_import_dry_run(args) {
      const data = unwrapRpc(
        await session.rpc(
          "start_import_dry_run",
          importArgs.start_import_dry_run(args),
        ),
      );

      return importStatusSchema.parse(data);
    },
    async read_import_batch(args) {
      const data = unwrapRpc(
        await session.rpc(
          "read_import_batch",
          importArgs.read_import_batch(args),
        ),
      );

      return importStatusSchema.parse(data);
    },
    async commit_import(args) {
      const data = unwrapRpc(
        await session.rpc("commit_import", importArgs.commit_import(args)),
      );

      return importStatusSchema.parse(data);
    },
    async reverse_import(args) {
      const data = unwrapRpc(
        await session.rpc("reverse_import", importArgs.reverse_import(args)),
      );

      return importStatusSchema.parse(data);
    },
    async resume_import(args) {
      const data = unwrapRpc(
        await session.rpc("resume_import", importArgs.resume_import(args)),
      );

      return importStatusSchema.parse(data);
    },
    async confirm_import_addresses(args) {
      const data = unwrapRpc(
        await session.rpc(
          "confirm_import_addresses",
          importArgs.confirm_import_addresses(args),
        ),
      );

      return importStatusSchema.parse(data);
    },
  };
}

export function workerImports(
  client: SupabaseClient<Database>,
): WorkerImports & PurgeImports {
  return {
    async claim_import_chunk(args) {
      const data = unwrapRpc(
        await client.rpc(
          "claim_import_chunk",
          importArgs.claim_import_chunk(args),
        ),
      );

      if (data === null) {
        return null;
      }

      return importClaimSchema.parse(data);
    },
    async stage_import_chunk(args) {
      const data = unwrapRpc(
        await client.rpc(
          "stage_import_chunk",
          importArgs.stage_import_chunk(args),
        ),
      );

      return importTickSchema.parse(data);
    },
    async apply_import_chunk(args) {
      const data = unwrapRpc(
        await client.rpc(
          "apply_import_chunk",
          importArgs.apply_import_chunk(args),
        ),
      );

      return importTickSchema.parse(data);
    },
    async reverse_import_chunk(args) {
      const data = unwrapRpc(
        await client.rpc(
          "reverse_import_chunk",
          importArgs.reverse_import_chunk(args),
        ),
      );

      return importTickSchema.parse(data);
    },
    async report_import_purge() {
      const data = unwrapRpc(
        await client.rpc(
          "report_import_purge",
          importArgs.report_import_purge(),
        ),
      );

      return importPurgeReportSchema.parse(data);
    },
    async claim_import_purge() {
      const data = unwrapRpc(
        await client.rpc("claim_import_purge", importArgs.claim_import_purge()),
      );

      if (data === null) {
        return null;
      }

      return importClaimSchema.parse(data);
    },
    async purge_import_chunk(args) {
      const data = unwrapRpc(
        await client.rpc(
          "purge_import_chunk",
          importArgs.purge_import_chunk(args),
        ),
      );

      return importTickSchema.parse(data);
    },
  };
}
