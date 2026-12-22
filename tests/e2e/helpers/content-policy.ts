import { test as base, expect } from "@playwright/test";
import type { BrowserContext, Request } from "@playwright/test";
import { z } from "zod";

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
  take: () => Promise<PolicyViolation[]>;
  reportsAnswered: () => Promise<number[]>;
  reportEvidence: () => Promise<ReportEvidence[]>;
};

type ViolationEvent = {
  directive: string;
  blocked: string;
  at: string;
};

type ViolationWindow = Window & {
  __contentPolicyViolation?: (event: ViolationEvent) => void;
};

const reportingApiEntrySchema = z.object({
  body: z
    .object({
      effectiveDirective: z.string().optional(),
      blockedURL: z.string().optional(),
      documentURL: z.string().optional(),
    })
    .optional(),
});

const legacyCspReportSchema = z.object({
  "csp-report": z
    .object({
      "effective-directive": z.string().optional(),
      "violated-directive": z.string().optional(),
      "blocked-uri": z.string().optional(),
      "document-uri": z.string().optional(),
    })
    .optional(),
});

function recordViolations() {
  document.addEventListener(
    "securitypolicyviolation",
    (event) => {
      const { __contentPolicyViolation: send }: ViolationWindow = window;

      if (!send) {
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

function violationsInReport(request: Request): PolicyViolation[] {
  let parsed: unknown;

  try {
    parsed = JSON.parse(request.postData() ?? "null");
  } catch {
    return [{ seenBy: "report", directive: "unreadable", blocked: "", at: "" }];
  }

  if (Array.isArray(parsed)) {
    return parsed.map((entry: unknown) => {
      const parsedEntry = reportingApiEntrySchema.safeParse(entry);
      const body = parsedEntry.success ? parsedEntry.data.body : undefined;

      return {
        seenBy: "report" as const,
        directive: body?.effectiveDirective ?? "",
        blocked: body?.blockedURL ?? "",
        at: body?.documentURL ?? "",
      };
    });
  }

  const parsedLegacy = legacyCspReportSchema.safeParse(parsed);

  const body = parsedLegacy.success
    ? parsedLegacy.data["csp-report"]
    : undefined;

  return [
    {
      seenBy: "report",
      directive:
        body?.["effective-directive"] ?? body?.["violated-directive"] ?? "",
      blocked: body?.["blocked-uri"] ?? "",
      at: body?.["document-uri"] ?? "",
    },
  ];
}

async function settle(context: BrowserContext) {
  await Promise.all(
    context.pages().map((page) =>
      page
        .evaluate(
          () =>
            new Promise<void>((resolve) => {
              setTimeout(resolve, 250);
            }),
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
      await context.addInitScript(recordViolations);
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
