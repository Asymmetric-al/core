import { createHash, createHmac } from "node:crypto";

export interface S3Settings {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const ALGORITHM = "AWS4-HMAC-SHA256";
const VALID_FOR_SECONDS = 900;

const encode = (text: string) =>
  encodeURIComponent(text).replaceAll(
    /[!'()*]/g,
    (character) => `%${Buffer.from(character).toString("hex").toUpperCase()}`,
  );

const hmac = (key: string | Uint8Array, text: string) =>
  createHmac("sha256", key).update(text).digest();

export function signedAddress(
  settings: S3Settings,
  {
    method,
    path,
    query = {},
    seconds = VALID_FOR_SECONDS,
    now = new Date(),
  }: {
    method: string;
    path: string;
    query?: Record<string, string>;
    seconds?: number;
    now?: Date;
  },
) {
  const { host, origin, pathname } = new URL(settings.endpoint);
  const time = now.toISOString().replaceAll(/[-:]|\.\d+/g, "");
  const day = time.slice(0, 8);
  const scope = `${day}/${settings.region}/s3/aws4_request`;
  const address = `${pathname.replace(/\/+$/, "")}/${path.split("/").map(encode).join("/")}`;

  const parameters = Object.entries({
    ...query,
    "X-Amz-Algorithm": ALGORITHM,
    "X-Amz-Credential": `${settings.accessKeyId}/${scope}`,
    "X-Amz-Date": time,
    "X-Amz-Expires": String(seconds),
    "X-Amz-SignedHeaders": "host",
  })
    .map(([name, value]) => `${encode(name)}=${encode(value)}`)
    .toSorted()
    .join("&");

  const request = [
    method,
    address,
    parameters,
    `host:${host}`,
    "",
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const digest = createHash("sha256").update(request).digest("hex");

  let key = hmac(`AWS4${settings.secretAccessKey}`, day);

  for (const part of [settings.region, "s3", "aws4_request"]) {
    key = hmac(key, part);
  }

  const signature = hmac(
    key,
    [ALGORITHM, time, scope, digest].join("\n"),
  ).toString("hex");

  return `${origin}${address}?${parameters}&X-Amz-Signature=${signature}`;
}
