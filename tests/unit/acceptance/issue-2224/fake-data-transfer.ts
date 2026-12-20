import { isString } from "../../helpers/workflow-values";

export class FakeDataTransfer {
  files: File[] = [];
  dropEffect = "none";
  effectAllowed = "all";
  types: string[] = [];
  items = {
    add: (f: unknown, type?: string) => {
      if (f instanceof File) {
        this.files.push(f);
        this.types.push("Files");
      } else if (isString(f) && type) {
        this.types.push(type);
      }
    },
    clear: () => {
      this.files.length = 0;
    },
  };
  setData = () => undefined;
  getData() {
    return "";
  }
  clearData = () => undefined;
}
