export const EXPECTED_PROJECT_IDS = Object.freeze({
  admin: "prj_SB9DucsrJOT0wF1v43SWMFsSNdn8",
  donor: "prj_dZG3XkklLVZyqm85FW5Vvv7ph3kL",
  missionary: "prj_6tXSJKsdv2JpK70GKkg9HIg5hiYN",
} as const);

export type ExpectedProjectKey = keyof typeof EXPECTED_PROJECT_IDS;
