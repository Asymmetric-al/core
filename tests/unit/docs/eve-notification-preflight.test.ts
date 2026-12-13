import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const section =
  readFileSync("docs/ops/release-job.md", "utf-8")
    .split("### Eve answers only a verified operator")[1]
    ?.split("\n### ")[0] ?? "";

const commands = section.match(/^ *psql .* -f eve-channels\.sql$/gm) ?? [];
const query = section.split("```sql\n")[1]?.split("```")[0] ?? "";
const laterOnly = /^ *\\if :release11 *$([\s\S]*?)^ *\\endif *$/gm;

describe("Eve release evidence", () => {
  it("selects the schema explicitly before dispatch and after promotion", () => {
    expect(commands).toHaveLength(2);
    expect(commands[0]).toContain("-v release11=false");
    expect(commands[1]).toContain("-v release11=true");

    for (const command of commands) {
      expect(command).toContain("-v ON_ERROR_STOP=1");
    }

    expect(query).toContain(":'release11'::boolean as release11 \\gset");
  });

  it("keeps both snapshots complete without resolving a later function on Release 10", () => {
    const common = query.replaceAll(laterOnly, "").replaceAll(/\s+/g, " ");
    expect(common).not.toMatch(/mail_suppression_key|email_suppressions/i);
    expect(common).toMatch(/rc\.enabled and not rc\.opted_out/);
    expect(common).toContain("p.email is not null");
    expect(common).toContain("rc.tenant_id = c.tenant_id");
    expect(common).toContain("m.tenant_id = rc.tenant_id");
    expect(common).toContain(
      "m.is_tenant_admin and m.is_active and m.revoked_at is null",
    );
    expect(common).toContain(
      "c.enabled and not c.paused and c.policy_version = g.state_version",
    );
    expect(common).toContain("rcpt.recipients > 0 and sender.ready");
    expect(common).toContain("s.tenant_id = c.tenant_id");
    expect(common).toContain("as last_delivered");
    expect(common).toContain("order by c.tenant_id, c.channel");
  });

  it("filters only the later recipient count by the same tenant's hard suppressions", () => {
    const filter = [...query.matchAll(laterOnly)]
      .map((match) => match[1])
      .join(" ")
      .replaceAll(/\s+/g, " ");

    expect(filter).toContain(
      "public.mail_suppression_key(p.email) is not null",
    );
    expect(filter).toMatch(
      /not exists\s*\(\s*select 1 from public\.email_suppressions es/,
    );
    expect(filter).toContain("es.tenant_id = rc.tenant_id");
    expect(filter).toContain("es.email = public.mail_suppression_key(p.email)");
    expect(filter).toContain(
      "es.suppression_type in ('bounce', 'spam', 'manual')",
    );
  });

  it("checks each worker's own scope and sender key, and takes the later record before the restore", () => {
    const text = section.replaceAll(/\s+/g, " ");
    expect(text).toContain("`claim_due_eve_notification_records`");
    expect(text).toMatch(/(?<!claim_)due_eve_notification_records/);
    expect(text).toContain("`discord_channel_of_another_organization`");
    expect(text).toContain("`RESEND_ENCRYPTION_KEY`");
    expect(text).toContain("`20261218020150`");
    const later = text.indexOf("**Release 11 record**");
    expect(later).toBeGreaterThan(-1);
    expect(later).toBeLessThan(text.indexOf("restore the recorded state"));
    expect(text).toContain("must match the expected set");
  });
});
