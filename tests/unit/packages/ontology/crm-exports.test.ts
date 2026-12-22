import { describe, expect, expectTypeOf, it } from "vitest";

import * as crm from "@asym/api/crm";
import * as ontology from "../../../../packages/ontology/src/index";

describe("@asym/api/crm after its concepts moved to @asym/ontology", () => {
  it("exports the very same list and lookup, not a copy", () => {
    expect(crm.CRM_IDENTITY_CONCEPTS).toBe(ontology.CRM_IDENTITY_CONCEPTS);
    expect(crm.getCrmIdentityConcept).toBe(ontology.getCrmIdentityConcept);
  });

  it("exports the same types", () => {
    expectTypeOf<crm.CrmIdentityConceptId>().toEqualTypeOf<ontology.CrmIdentityConceptId>();
    expectTypeOf<crm.CrmIdentityConcept>().toEqualTypeOf<ontology.CrmIdentityConcept>();
    expectTypeOf<crm.CrmIdentityLinkPolicy>().toEqualTypeOf<ontology.CrmIdentityLinkPolicy>();
    expectTypeOf<crm.CrmSourceEntityType>().toEqualTypeOf<ontology.CrmIdentityConceptId>();
  });
});
