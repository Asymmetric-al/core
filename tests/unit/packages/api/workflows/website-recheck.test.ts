import { expect, it, vi } from "vitest";
import { recheckPage } from "../../../../../packages/api/src/workflows/functions/website-recheck";
import { registrationExpiry } from "../../../../../packages/api/src/domains/registration-expiry";

it("persists both website generations when one registration is unavailable", async () => {
  const rows = ["1", "2"].map((generation) => ({
    generation,
    host: "ministry" + generation + ".org",
    record_name: null,
    digest: null,
    observed_at: "2026-01-01T00:00:00Z",
  }));

  const rpc = vi.fn(async (name: string) => ({
    data: name === "website_recheck_page" ? rows : true,
    error: null,
  }));

  const inspect = async (row: {
    host: string;
    generation: string;
    observed_at: string;
  }) => {
    const rdap = await registrationExpiry(
      row.host,
      Date.parse(row.observed_at),
      async (url) => {
        if (url.includes("iana.org/rdap")) {
          return Response.json({
            services: [[["org"], ["https://registry.fixture/"]]],
          });
        }

        if (row.generation === "1") {
          return new Response(null, { status: 404 });
        }

        return Response.json({
          objectClassName: "domain",
          ldhName: row.host,
          events: [
            { eventAction: "expiration", eventDate: "2026-01-05T00:00:00Z" },
          ],
        });
      },
    );

    return {
      p_control: true,
      p_https: true,
      p_refusals: true,
      p_registration: rdap.status,
      p_expires_at: rdap.expiresAt,
    };
  };

  await expect(recheckPage("0", { rpc }, inspect)).resolves.toBeNull();
  expect(rpc).toHaveBeenCalledWith(
    "record_website_recheck",
    expect.objectContaining({ p_generation: "1", p_registration: "unknown" }),
  );
  expect(rpc).toHaveBeenCalledWith(
    "record_website_recheck",
    expect.objectContaining({ p_generation: "2", p_registration: "critical" }),
  );
});
