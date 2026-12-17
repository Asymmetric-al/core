import { vi } from "vitest";
import { z } from "zod";
import type {
  claimVerifiedDomain,
  issueDomainCheckStart,
  recordDomainCheck,
} from "../../../../../packages/api/src/identity/domains";

export function domainWorker() {
  const workerClaim = vi.fn<typeof claimVerifiedDomain>();
  const workerIssueStart = vi.fn<typeof issueDomainCheckStart>();
  const workerRecordCheck = vi.fn<typeof recordDomainCheck>();
  const evidence = z.record(z.string(), z.json());

  async function respond(request: Request) {
    const url = new URL(request.url);

    if (
      url.origin !== "http://127.0.0.1:54321" ||
      url.search ||
      request.method !== "POST" ||
      request.headers.get("authorization") !== "Bearer offline-domain-worker" ||
      request.headers.get("apikey") !== "offline-domain-worker" ||
      request.headers.has("x-asym-tenant") ||
      request.headers.has("x-asym-assignment")
    ) {
      throw new Error("Unexpected domain worker transport");
    }

    const body: unknown = await request.json();

    switch (url.pathname) {
      case "/rest/v1/rpc/issue_domain_check_start": {
        z.strictObject({}).parse(body);

        return Response.json(await workerIssueStart());
      }

      case "/rest/v1/rpc/claim_verified_domain": {
        const args = z
          .strictObject({
            p_attempt_id: z.string(),
            p_observed_at: z.string().nullable(),
            p_evidence: evidence,
          })
          .parse(body);

        return Response.json(
          await workerClaim({
            attemptId: args.p_attempt_id,
            observedAt: args.p_observed_at,
            evidence: args.p_evidence,
          }),
        );
      }

      case "/rest/v1/rpc/record_domain_check": {
        const args = z
          .strictObject({
            p_generation: z.number(),
            p_observed_at: z.string().nullable(),
            p_observed_by_kind: z.enum(["human", "operator"]),
            p_observed_by: z.string(),
            p_observed_assignment_id: z.string().nullable(),
            p_observations: z.array(
              z.strictObject({
                proof_step: z.enum(["control", "routing", "https", "refusals"]),
                passed: z.boolean(),
                evidence,
              }),
            ),
          })
          .parse(body);

        return Response.json(
          await workerRecordCheck({
            generation: args.p_generation,
            observedAt: args.p_observed_at,
            observedByKind: args.p_observed_by_kind,
            observedBy: args.p_observed_by,
            observedAssignmentId: args.p_observed_assignment_id,
            observations: args.p_observations.map(
              ({ proof_step, passed, evidence: details }) => ({
                proofStep: proof_step,
                passed,
                evidence: details,
              }),
            ),
          }),
        );
      }

      default: {
        throw new Error(`Unexpected domain worker operation ${url.pathname}`);
      }
    }
  }

  return { workerClaim, workerRecordCheck, workerIssueStart, respond };
}
