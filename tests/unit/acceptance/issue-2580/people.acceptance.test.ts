import { memoryWorld } from "../issue-2557/memory-world";
import { describeImportPeople } from "./people-scenarios";

describeImportPeople("#2580 the people of an import", () => memoryWorld());
