export const journeySteps = {
  guest:
    "1 and 2. a visitor reads the missionary's page on the organization's own name and gives as a guest",
  webhook:
    "3. the payment notice completes the gift and stages it once, however often it comes",
  approval:
    "4. finance approves the gift; the mail worker is killed in the middle and the giver still gets one receipt",
  claim:
    "5. the giver claims the history by the link in the mail and sees this gift in the portal",
  workspace: "6. the missionary sees the gift and who gave it",
  monthly:
    "monthly and anonymous: a second giver starts a monthly gift on the other Site, and the next month renews it",
  isolation:
    "7. the other organization's staff, missionary and giver see their own gift and none of ours",
  refund:
    "8. a partial refund corrects every view and gives a second receipt beside the first",
  revocation:
    "9. finance's membership is revoked and Mission Control, its API and the data API refuse their next request",
  withdrawal:
    "10. the missionary is restricted and the page and the picture, both warm, are refused at the next request",
  providers: "no surface called a provider in a way the fakes do not know",
} as const;
