export function lowerProtectionSql(
  party: string,
  level: string,
  clearDoNotPublish: boolean,
  reason = "Returned home",
) {
  const values = [party, level, reason];

  if (values.some((value) => value.includes("'"))) {
    throw new Error("A lowering value holds a quote");
  }

  return `select public.lower_worker_protection(p.id, p.security_level, '${level}', ${String(clearDoNotPublish)}, '2026-12-30', 'Signed letter', '${reason}') as r
            from public.parties p where p.id = '${party}'`;
}
