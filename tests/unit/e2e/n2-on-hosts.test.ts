import { describe, expect, it } from "vitest";

import { requestsOffName } from "../../e2e/helpers/n2-on-hosts";

const SUPABASE = "http://127.0.0.1:34201";
const PROFILE_READ = "127.0.0.1:34201 fetch GET /rest/v1/profiles false";

describe("AL-2671 N4 2c fix round R8: the change of e-mail journey allows one request off the organization's name", () => {
  it("allows exactly the settings page's profile read through the Data API on the configured Supabase host", () => {
    expect(requestsOffName([PROFILE_READ], SUPABASE)).toEqual([]);
  });

  it("keeps every other request off the name: another host, another Data API path, another method, a navigation or another kind of request", () => {
    const others = [
      "unexpected.example fetch GET /rest/v1/anything false",
      "unexpected.example fetch GET /rest/v1/profiles false",
      "127.0.0.1:34201 fetch GET /rest/v1/donations false",
      "127.0.0.1:34201 fetch POST /rest/v1/profiles false",
      "127.0.0.1:34201 fetch GET /auth/v1/user false",
      "127.0.0.1:34201 document GET /rest/v1/profiles true",
      "127.0.0.1:34201 xhr GET /rest/v1/profiles false",
    ];

    expect(requestsOffName([...others, PROFILE_READ], SUPABASE)).toEqual(
      others,
    );
  });

  it("allows nothing without a configured Supabase address", () => {
    expect(() => requestsOffName([PROFILE_READ], undefined)).toThrow(
      /^Invalid URL$/,
    );
    expect(() => requestsOffName([PROFILE_READ], "")).toThrow(/^Invalid URL$/);
  });
});
