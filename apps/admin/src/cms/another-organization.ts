const ANOTHER_ORGANIZATION = "belongs to another organization";

export type AnotherOrganizationRefusal = Error & {
  readonly message: `${string}${typeof ANOTHER_ORGANIZATION}${string}`;
};

export function isAnotherOrganizationRefusal(
  error: unknown,
): error is AnotherOrganizationRefusal {
  return error instanceof Error && error.message.includes(ANOTHER_ORGANIZATION);
}
