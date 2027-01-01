import { normalizeDomain } from "@asym/email/mailbox";
import { z } from "zod";

const NOT_A_DOMAIN = "Enter a domain, such as support.example.org.";

export const domainNameSchema = z
  .string(NOT_A_DOMAIN)
  .transform(normalizeDomain)
  .pipe(z.string(NOT_A_DOMAIN));
