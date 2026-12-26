export const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

export const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

export const CLIENT = "https://program.example/oauth/client.json";

export const REDIRECT = "https://program.example/callback";

export const RESOURCE = "https://give.example";

export const CORE = "https://admin.asymmetric.al";

const secret = (prefix: string) => `${prefix}${"a".repeat(42)}A`;

export const CODE = secret("asymc_");

export const ACCESS = secret("asyma_");

export const REFRESH = secret("asymr_");

export type FormFields = Record<string, string | undefined>;

export const codeForm = {
  grant_type: "authorization_code",
  code: CODE,
  client_id: CLIENT,
  redirect_uri: REDIRECT,
  code_verifier: VERIFIER,
  resource: RESOURCE,
} satisfies FormFields;

export const refreshForm = {
  grant_type: "refresh_token",
  refresh_token: REFRESH,
  client_id: CLIENT,
  resource: RESOURCE,
} satisfies FormFields;

export function formText(fields: FormFields): string {
  const form = new URLSearchParams();

  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined) {
      form.set(name, value);
    }
  }

  return form.toString();
}

interface PostOptions {
  origin?: string;
  headers?: Record<string, string>;
}

export function posted(
  path: string,
  fields: FormFields,
  { origin = CORE, headers = {} }: PostOptions = {},
): Request {
  return new Request(`${origin}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: formText(fields),
  });
}
