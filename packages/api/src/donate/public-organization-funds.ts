import { createAnonymousClient } from "@asym/database/supabase/anonymous";
import { budgetLimit, safeLimit } from "@asym/lib/cms/capacity-profile";
import { z } from "zod";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const UNSHOWABLE = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;

const rowSchema = z.object({
  id: z.string().regex(UUID_PATTERN),
  name: z.string().min(1),
  public_note: z.string().nullish(),
});

export interface PublicOrganizationFund {
  id: string;
  name: string;
  publicNote: string | null;
}

export type PublicOrganizationFundsRpc = (
  fn: "list_public_organization_funds",
  args: { p_host: string },
  signal?: AbortSignal,
) => Promise<{
  data: unknown;
  error: { code?: string; message: string } | null;
}>;

function exceedsCodePointLength(value: string, maxLength: number): boolean {
  let count = 0;

  for (let index = 0; index < value.length; index += 1) {
    const codePoint = value.codePointAt(index);

    if (codePoint !== undefined && codePoint > 0xff_ff) {
      index += 1;
    }

    count += 1;

    if (count > maxLength) {
      return true;
    }
  }

  return false;
}

function safeText(
  value: string | null | undefined,
  maxLength: number,
): string | null {
  if (!value) {
    return null;
  }

  if (exceedsCodePointLength(value, maxLength)) {
    return null;
  }

  if (value.trim() === "") {
    return null;
  }

  if (UNSHOWABLE.test(value)) {
    return null;
  }

  return value;
}

function defaultRpc(): PublicOrganizationFundsRpc | null {
  const client = createAnonymousClient();

  if (!client) {
    return null;
  }

  return async (fn, args, signal) => {
    const request = client.rpc(fn, args);

    const { data, error } = await (signal
      ? request.abortSignal(signal)
      : request);

    return { data, error };
  };
}

export async function listPublicOrganizationFundsForHost(
  host: string,
  getRpc: () => PublicOrganizationFundsRpc | null = defaultRpc,
  signal?: AbortSignal,
): Promise<PublicOrganizationFund[]> {
  const trimmedHost = host.trim();

  if (!trimmedHost) {
    return [];
  }

  let rpc: PublicOrganizationFundsRpc | null;

  try {
    rpc = getRpc();
  } catch {
    return [];
  }

  if (!rpc) {
    return [];
  }

  let answer: Awaited<ReturnType<PublicOrganizationFundsRpc>>;
  const args = { p_host: trimmedHost };

  try {
    answer = await (signal
      ? rpc("list_public_organization_funds", args, signal)
      : rpc("list_public_organization_funds", args));
  } catch {
    return [];
  }

  if (answer.error || !Array.isArray(answer.data)) {
    return [];
  }

  const results: PublicOrganizationFund[] = [];

  const nameLimit = safeLimit("public.projectNameCharacters");
  const noteLimit = budgetLimit("public.projectNoteCharacters");

  for (const item of answer.data) {
    const parsed = rowSchema.safeParse(item);

    if (!parsed.success) {
      continue;
    }

    const name = safeText(parsed.data.name, nameLimit);

    if (!name) {
      continue;
    }

    const publicNote = safeText(parsed.data.public_note, noteLimit);
    results.push({
      id: parsed.data.id,
      name,
      publicNote,
    });
  }

  return results;
}
