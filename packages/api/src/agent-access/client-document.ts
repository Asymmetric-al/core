import { z } from "zod";

import { parseClientAddress } from "./client-address";
import { isUsableRedirect } from "./redirects";

const documentSchema = z.object({
  client_id: z.string(),
  client_name: z
    .string()
    .trim()
    .regex(/^.{1,120}$/su)
    .regex(/(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{N}]/u)
    .regex(/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]*$/u),
  redirect_uris: z.array(z.string()),
  grant_types: z.array(z.string()).default(["authorization_code"]),
  response_types: z.array(z.string()).default(["code"]),
  token_endpoint_auth_method: z.string().default("none"),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
  client_secret: z.never().optional(),
  client_secret_expires_at: z.never().optional(),
});

export interface AgentClient {
  clientId: string;
  host: string;
  name: string;
  redirectUris: string[];
}

function readDocument(bytes: Uint8Array) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);

    return documentSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

export function parseClientDocument(
  clientId: string,
  bytes: Uint8Array,
): AgentClient | null {
  const address = parseClientAddress(clientId);
  const data = readDocument(bytes);

  if (!address || data?.client_id !== clientId) {
    return null;
  }

  const methods = data.token_endpoint_auth_methods_supported ?? [
    data.token_endpoint_auth_method,
  ];

  const redirectUris = data.redirect_uris.filter(isUsableRedirect);

  if (
    !methods.includes("none") ||
    [...methods, data.token_endpoint_auth_method].some((method) =>
      method.startsWith("client_secret"),
    ) ||
    !data.grant_types.includes("authorization_code") ||
    !data.response_types.includes("code") ||
    redirectUris.length === 0
  ) {
    return null;
  }

  return { clientId, host: address.host, name: data.client_name, redirectUris };
}
