export const SKIP_RESUME_DAYS = 14;

export const SKIP_HOLD_DAYS = 4;

export function skipResumesAt(renewalSeconds: number) {
  return renewalSeconds + SKIP_RESUME_DAYS * 24 * 60 * 60;
}

export function skipRenewal(resumesAtSeconds: number) {
  return resumesAtSeconds - SKIP_RESUME_DAYS * 24 * 60 * 60;
}
