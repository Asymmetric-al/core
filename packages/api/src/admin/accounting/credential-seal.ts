import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";

import { z } from "zod";

import type { AccountingProvider, ProviderCredentials } from "./provider";

const CONTEXT = "asym-accounting-credentials:v1";
const KEY_ID_LABEL = "asym:accounting-credential-key-id:v1:";
const LOGIN_LABEL = "asym:accounting-provider-login:v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface CredentialContext {
  provider: string;
  clientId: string;
  environment: string;
  tenantId: string;
  grantId: string;
  generation: number;
  companyId: string | null;
}

export interface CredentialKeys {
  current: string;
  previous?: string;
}

const tokensSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
});

export const loginDigest = (
  { provider, clientId }: Pick<AccountingProvider, "provider" | "clientId">,
  loginId: string,
) =>
  createHash("sha256")
    .update(JSON.stringify([LOGIN_LABEL, provider, clientId, loginId]))
    .digest("hex");

const keyIdOf = (secret: string) =>
  createHash("sha256")
    .update(KEY_ID_LABEL)
    .update(secret)
    .digest()
    .subarray(0, 12)
    .toString("base64url");

const keyOf = (secret: string) =>
  Buffer.from(hkdfSync("sha256", secret, "", CONTEXT, 32));

const associatedData = (context: CredentialContext) =>
  Buffer.from(
    JSON.stringify([
      CONTEXT,
      context.provider,
      context.clientId,
      context.environment,
      context.tenantId,
      context.grantId,
      context.generation,
      context.companyId,
    ]),
    "utf-8",
  );

export function sealCredentials(
  { accessToken, refreshToken }: ProviderCredentials,
  context: CredentialContext,
  { current }: CredentialKeys,
) {
  const iv = randomBytes(IV_BYTES);

  const cipher = createCipheriv("aes-256-gcm", keyOf(current), iv, {
    authTagLength: TAG_BYTES,
  });

  cipher.setAAD(associatedData(context));

  const body = Buffer.concat([
    cipher.update(JSON.stringify({ accessToken, refreshToken }), "utf-8"),
    cipher.final(),
  ]);

  return {
    sealed: Buffer.concat([iv, cipher.getAuthTag(), body]).toString(
      "base64url",
    ),
    keyId: keyIdOf(current),
  };
}

export function openCredentials(
  { sealed, keyId }: { sealed: string; keyId: string },
  context: CredentialContext,
  { current, previous }: CredentialKeys,
) {
  const secret = [current, previous].find(
    (held) => held !== undefined && keyIdOf(held) === keyId,
  );

  const bytes = Buffer.from(sealed, "base64url");

  if (secret === undefined || bytes.length <= IV_BYTES + TAG_BYTES) {
    return null;
  }

  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      keyOf(secret),
      bytes.subarray(0, IV_BYTES),
      { authTagLength: TAG_BYTES },
    );

    decipher.setAAD(associatedData(context));
    decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));

    return tokensSchema.parse(
      JSON.parse(
        Buffer.concat([
          decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)),
          decipher.final(),
        ]).toString("utf-8"),
      ),
    );
  } catch {
    return null;
  }
}
