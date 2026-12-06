export const PUBLIC_RELEASES_ENABLED = "PUBLIC_RELEASES_ENABLED";

export function publicReleasesEnabledProblem(rawValue) {
  if (rawValue === undefined || rawValue === "true" || rawValue === "false")
    return null;
  const problem = `${PUBLIC_RELEASES_ENABLED} must be true or false, or unset.`;
  return rawValue === "" ? `${problem} An empty value is not unset.` : problem;
}
