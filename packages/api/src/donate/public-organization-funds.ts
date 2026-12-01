import { createAnonymousClient } from "@asym/database/supabase/server";
import { z } from "zod";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const UNSHOWABLE = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;

const rowSchema = z.object({
  id: z.string().regex(UUID_PATTERN),
  name: z.string().min(1).max(300),
  public_note: z.string().max(500).nullish(),
});

export interface PublicOrganizationFund {
  id: string;
  name: string;
  publicNote: string | null;
}

export type PublicOrganizationFundsRpc = (
  fn: "list_public_organization_funds",
  args: { p_host: string },
) => Promise<{
  data: unknown;
  error: { code?: string; message: string } | null;
}>;

function safeText(
  value: string | null | undefined,
  maxLength: number,
): string | null {
  if (!value) return null;
  if (value.length > maxLength) return null;
  if (value.trim() === "") return null;
  if (UNSHOWABLE.test(value)) return null;
  return value;
}

function defaultRpc(): PublicOrganizationFundsRpc | null {
  const client = createAnonymousClient();
  if (!client) return null;
  return async (fn, args) => {
    const { data, error } = await client.rpc(fn, args);
    return { data, error };
  };
}

export async function listPublicOrganizationFundsForHost(
  host: string,
  getRpc: () => PublicOrganizationFundsRpc | null = defaultRpc,
): Promise<PublicOrganizationFund[]> {
  const trimmedHost = host.trim();
  if (!trimmedHost) return [];

  let rpc: PublicOrganizationFundsRpc | null;
  try {
    rpc = getRpc();
  } catch {
    return [];
  }
  if (!rpc) return [];

  let answer: Awaited<ReturnType<PublicOrganizationFundsRpc>>;
  try {
    answer = await rpc("list_public_organization_funds", {
      p_host: trimmedHost,
    });
  } catch {
    return [];
  }

  if (answer.error || !Array.isArray(answer.data)) {
    return [];
  }

  const results: PublicOrganizationFund[] = [];
  for (const item of answer.data) {
    const parsed = rowSchema.safeParse(item);
    if (!parsed.success) continue;
    const name = safeText(parsed.data.name, 300);
    if (!name) continue;
    const publicNote = safeText(parsed.data.public_note, 500);
    results.push({
      id: parsed.data.id,
      name,
      publicNote,
    });
  }

  return results;
}
