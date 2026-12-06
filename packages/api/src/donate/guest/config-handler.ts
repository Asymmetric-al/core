import { isOrganizationNameRequest } from "@asym/auth/organization-name";
import { z } from "zod";

export type GivingConfigRpc = (
  fn: "checkout_giving_config",
  args: {
    p_host: string;
    p_targets: Array<Record<string, string>>;
    p_surface: "website" | "donor_account";
    p_source_site: string | null;
  },
  signal?: AbortSignal,
) => Promise<{
  data: unknown;
  error: { code?: string; message: string } | null;
}>;

export type GivingConfigDeps = {
  enabled: () => boolean;
  publishableKey: () => string | undefined;
  rpc: () => GivingConfigRpc | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const bodySchema = z.object({
  targets: z
    .array(
      z
        .object({
          fundId: z.string().regex(UUID).optional(),
          missionaryId: z.string().regex(UUID).optional(),
        })
        .refine(
          (target) =>
            (target.fundId === undefined) !==
            (target.missionaryId === undefined),
        ),
    )
    .min(1)
    .max(99),
  surface: z.enum(["website", "donor_account"]).default("website"),
  sourceSiteId: z.string().max(100).nullish(),
});

const rowsSchema = z.tuple([
  z.object({
    connected_account_id: z.string().regex(/^acct_[A-Za-z0-9]+$/),
    way_back_host: z.string().min(1).max(300).nullable(),
    recipient_name: z.string().nullish(),
  }),
]);

const NAME_MAX = 300;

const UNSHOWABLE = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;

const shownName = (name: string | null | undefined) =>
  name &&
  name.length <= NAME_MAX &&
  name.trim() !== "" &&
  !UNSHOWABLE.test(name)
    ? name
    : null;

const unavailable = () =>
  Response.json({ error: "giving_unavailable" }, { status: 503 });

export type GivingTarget = { fund_id: string } | { missionary_id: string };

export type OpenGiving = { publishableKey: string; rpc: GivingConfigRpc };

export type GivingConfig = {
  publishableKey: string;
  connectedAccountId: string;
  wayBackHost: string | null;
  recipientName: string | null;
};

export function openGiving(deps: GivingConfigDeps): OpenGiving | null {
  let enabled: boolean;
  let publishableKey: string | undefined;
  let rpc: GivingConfigRpc | null;
  try {
    enabled = deps.enabled();
    publishableKey = enabled ? deps.publishableKey()?.trim() : undefined;
    rpc = enabled ? deps.rpc() : null;
  } catch {
    return null;
  }
  if (!enabled) return null;
  if (!publishableKey || !/^pk_test_[A-Za-z0-9]+$/.test(publishableKey))
    return null;
  if (!rpc) return null;
  return { publishableKey, rpc };
}

export async function askGivingConfig(
  open: OpenGiving,
  question: {
    host: string;
    targets: readonly GivingTarget[];
    surface: "website" | "donor_account";
    sourceSiteId: string | null;
    signal?: AbortSignal;
  },
): Promise<GivingConfig | null> {
  const args = {
    p_host: question.host,
    p_targets: [...question.targets],
    p_surface: question.surface,
    p_source_site: question.sourceSiteId,
  };
  let answer: Awaited<ReturnType<GivingConfigRpc>>;
  try {
    answer = await (question.signal
      ? open.rpc("checkout_giving_config", args, question.signal)
      : open.rpc("checkout_giving_config", args));
  } catch {
    return null;
  }
  if (answer.error) return null;
  const rows = rowsSchema.safeParse(answer.data);
  if (!rows.success) return null;

  const [row] = rows.data;
  return {
    publishableKey: open.publishableKey,
    connectedAccountId: row.connected_account_id,
    wayBackHost: row.way_back_host,
    recipientName: shownName(row.recipient_name),
  };
}

export function createGivingConfigHandler(deps: GivingConfigDeps) {
  return async function POST(request: Request): Promise<Response> {
    const open = openGiving(deps);
    if (!open) return unavailable();
    const host = request.headers.get("host")?.trim();
    if (!host) return unavailable();

    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return unavailable();
    }
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) return unavailable();
    if (
      parsed.data.surface === "donor_account" &&
      isOrganizationNameRequest(request)
    )
      return unavailable();

    const config = await askGivingConfig(open, {
      host,
      targets: parsed.data.targets.map((target): GivingTarget =>
        target.fundId
          ? { fund_id: target.fundId }
          : { missionary_id: target.missionaryId ?? "" },
      ),
      surface: parsed.data.surface,
      sourceSiteId:
        parsed.data.sourceSiteId && UUID.test(parsed.data.sourceSiteId)
          ? parsed.data.sourceSiteId
          : null,
    });
    return config ? Response.json(config) : unavailable();
  };
}
