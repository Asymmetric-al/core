import { describe, expect, it } from "vitest";

import { ADMIN_URL } from "../issue-2678/harness";
import { migrated } from "../issue-570/harness";
import { anchor, candidates, due, filed, organization, scan } from "./harness";

describe.skipIf(!ADMIN_URL)("AL-513 nightly search", () => {
  const { db, rollback } = migrated();

  it(
    "files one pair among 20,000 people in under five seconds with another 20,000 in a second organization",
    () =>
      rollback(async () => {
        const a = await organization(db);
        const b = await organization(db);
        await db.query("set local session_replication_role=replica");
        await db.query(
          `with people as (
      insert into public.parties(tenant_id,display_name,party_kind,party_kind_source)
      select t.id,'Person '||i,'person','staff' from (values($1::uuid),($2::uuid)) as t(id) cross join generate_series(1,20000) as i
      returning id,tenant_id,display_name
    )
    insert into public.donors(tenant_id,party_id,name,type,phone,address,email)
    select tenant_id,id,case when display_name='Person 2' then 'Person 1' else display_name end,
      'individual','555'||lpad(split_part(display_name,' ',2),7,'0'),
      jsonb_build_object('street',case when display_name='Person 2' then 'Person 1' else display_name end,'zip','00000'),
      replace(display_name,' ','')||'@example.org' from people`,
          [a, b],
        );
        await db.query("set local session_replication_role=origin");
        await db.query("analyze public.donors; analyze public.parties");
        await due(db);
        const id = await anchor(db, a);
        const start = performance.now();
        const result = await scan(db, id);
        const elapsed = performance.now() - start;
        expect(result).toEqual(filed(0, 0, 1));
        expect(elapsed).toBeLessThan(5000);
        await expect(candidates(db, b)).resolves.toEqual([]);
      }),
    90_000,
  );
});
