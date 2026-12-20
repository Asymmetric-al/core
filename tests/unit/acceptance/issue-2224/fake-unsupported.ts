// oxlint-disable-next-line unicorn/custom-error-definition -- AL-2728: The harness exposes the FakeUnsupported constructor as its failure category and retains the inherited Error name.
export class FakeUnsupported extends Error {
  // oxlint-disable-next-line unicorn/custom-error-definition -- AL-2728: Unsupported Playwright APIs are reported as ordinary errors. Assigning the constructor name changes the observed Error.name.
  constructor(member: string) {
    super(
      `FakeUnsupported: ${member} is not modelled by the #2224 acceptance ` +
        "harness (tests/unit/acceptance/issue-2224/harness.ts lists the surface)",
    );
  }
}
