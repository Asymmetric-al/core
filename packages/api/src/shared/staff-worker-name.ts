export type StaffWorkerParty = {
  display_name: string | null;
  public_alias: string | null;
  security_level: string | null;
};

const NAMED_SECURITY_LEVELS = new Set<string | null>(["standard", "sensitive"]);

export function staffWorkerName(
  party: StaffWorkerParty | null | undefined,
): string {
  if (party && NAMED_SECURITY_LEVELS.has(party.security_level)) {
    return party.display_name?.trim() || "Name not set";
  }

  return party?.public_alias?.trim() || "Name withheld";
}
