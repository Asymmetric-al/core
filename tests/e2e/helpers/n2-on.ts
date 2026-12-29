export const P_EMAIL = "demo-owner@givehope.test";

export function proofReady(): boolean {
  return Boolean(process.env.N2_ON_BASE_URL && process.env.N2_ON_PASSWORD);
}
