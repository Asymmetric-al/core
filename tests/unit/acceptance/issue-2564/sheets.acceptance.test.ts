import { memoryWorld } from "../issue-2557/memory-world";
import { describeSheets } from "./sheet-scenarios";

describeSheets("#2564 the sheet of an Excel file", () => memoryWorld());
