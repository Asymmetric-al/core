import { normalizeDomainHost } from "../domains/host-validator";

const RESOURCE =
  /^[Hh][Tt][Tt][Pp][Ss]:\/\/(?<host>[A-Za-z0-9.-]+)(?:\/|\/api\/mcp|\/api\/v1)?$/;

export function resourceHost(resource: string): string | null {
  const host = RESOURCE.exec(resource)?.groups?.host?.toLowerCase();

  if (!host) {
    return null;
  }

  const checked = normalizeDomainHost(host);

  return checked.ok && checked.host === host ? host : null;
}
