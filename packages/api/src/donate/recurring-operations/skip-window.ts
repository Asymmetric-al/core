export const SKIP_RESUME_DAYS = 14;

export function skipResumesAt(renewalSeconds: number) {
  return renewalSeconds + SKIP_RESUME_DAYS * 24 * 60 * 60;
}
