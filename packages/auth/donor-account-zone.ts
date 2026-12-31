import { coreHostText, donorAccountZone } from "./core-names";

type Env = Record<string, string | undefined>;

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export type DonorAccountAddress =
  | { readonly kind: "outside" }
  | { readonly kind: "invalid" }
  | { readonly kind: "label"; readonly label: string };

export function isDonorAccountLabel(value: string): boolean {
  return LABEL.test(value);
}

export function isDonorAccountZoneSet(env: Env = process.env): boolean {
  return donorAccountZone(env) !== null;
}

export function donorAccountAddress(
  rawHost: string,
  env: Env = process.env,
): DonorAccountAddress {
  const zone = donorAccountZone(env);
  const host = coreHostText(rawHost);

  if (!zone || !host.endsWith(`.${zone.host}`)) {
    return { kind: "outside" };
  }

  const label = host.slice(0, -(zone.host.length + 1));

  return LABEL.test(label) ? { kind: "label", label } : { kind: "invalid" };
}

export function donorAccountOrigin(
  label: string,
  env: Env = process.env,
): string | null {
  const zone = donorAccountZone(env);

  if (!zone || !LABEL.test(label)) {
    return null;
  }

  if (!zone.host.endsWith(".localhost")) {
    return `https://${label}.${zone.host}`;
  }

  return `http://${label}.${zone.host}${zone.port === null ? "" : `:${zone.port}`}`;
}
