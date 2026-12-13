import { test as base, expect } from "@playwright/test";
import type { BrowserContext, Request } from "@playwright/test";

import { redactAddress, violationLog } from "./policy-violation";
import type { PolicyViolation } from "./policy-violation";

export { describeViolation, type PolicyViolation } from "./policy-violation";

export const POLICY_REPORT_ROUTE = "/api/csp-report";

const BINDING = "__contentPolicyViolation";

export type ReportEvidence = {
  origin: string | null;
  site: string | null;
  referer: string | null;
};

export type ContentPolicyRecorder = {
  take(): Promise<PolicyViolation[]>;
  reportsAnswered(): Promise<number[]>;
  reportEvidence(): Promise<ReportEvidence[]>;
};

type ViolationEvent = {
  directive: string;
  blocked: string;
  at: string;
};

function recordViolations(binding: string) {
  document.addEventListener(
    "securitypolicyviolation",
    (event) => {
      const send = (window as unknown as Record<string, unknown>)[binding];

      if (typeof send !== "function") {
        return;
      }

      send({
        directive: event.effectiveDirective || event.violatedDirective,
        blocked: event.blockedURI,
        at: event.documentURI,
      } satisfies ViolationEvent);
    },
    true,
  );
}

function isPolicyReport(request: Request): boolean {
  if (request.method() !== "POST") {
    return false;
  }

  try {
    return new URL(request.url()).pathname.endsWith(POLICY_REPORT_ROUTE);
  } catch {
    return false;
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function violationsInReport(request: Request): PolicyViolation[] {
  let parsed: unknown;

  try {
    parsed = JSON.parse(request.postData() ?? "null");
  } catch {
    return [{ seenBy: "report", directive: "unreadable", blocked: "", at: "" }];
  }

  if (Array.isArray(parsed)) {
    return parsed.map((entry) => {
      const body = (entry as { body?: Record<string, unknown> })?.body ?? {};

      return {
        seenBy: "report" as const,
        directive: text(body.effectiveDirective),
        blocked: text(body.blockedURL),
        at: text(body.documentURL),
      };
    });
  }

  const body =
    (parsed as { "csp-report"?: Record<string, unknown> } | null)?.[
      "csp-report"
    ] ?? {};

  return [
    {
      seenBy: "report",
      directive: text(
        body["effective-directive"] ?? body["violated-directive"],
      ),
      blocked: text(body["blocked-uri"]),
      at: text(body["document-uri"]),
    },
  ];
}

async function settle(context: BrowserContext) {
  await Promise.all(
    context
      .pages()
      .map((page) =>
        page
          .evaluate(
            () => new Promise<void>((resolve) => setTimeout(resolve, 250)),
          )
          .catch(() => undefined),
      ),
  );
}

export const test = base.extend<{ contentPolicy: ContentPolicyRecorder }>({
  contentPolicy: [
    async ({ context }, use) => {
      const violations = violationLog();
      const answers: Promise<number>[] = [];
      const evidence: Promise<ReportEvidence>[] = [];
      await context.exposeBinding(BINDING, (_source, event: ViolationEvent) => {
        violations.add({ seenBy: "page", ...event });
      });
      await context.addInitScript(recordViolations, BINDING);
      context.on("request", (request) => {
        if (!isPolicyReport(request)) {
          return;
        }

        violations.add(...violationsInReport(request));
        evidence.push(
          request
            .allHeaders()
            .then((headers) => ({
              origin: headers.origin ?? null,
              site: headers["sec-fetch-site"] ?? null,
              referer:
                headers.referer === undefined
                  ? null
                  : redactAddress(headers.referer),
            }))
            .catch(() => ({ origin: "(unread)", site: null, referer: null })),
        );
        answers.push(
          request
            .response()
            .then((response) => response?.status() ?? 0)
            .catch(() => 0),
        );
      });
      await use({
        async take() {
          await settle(context);

          return violations.take();
        },
        async reportsAnswered() {
          return await Promise.all(answers.splice(0));
        },
        async reportEvidence() {
          return await Promise.all(evidence.splice(0));
        },
      });
      await settle(context);
      expect(
        violations.describe(),
        "no page may violate its content policy",
      ).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect } from "@playwright/test";
