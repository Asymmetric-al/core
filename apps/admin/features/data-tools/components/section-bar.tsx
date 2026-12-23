import { isPermitted, readDataTools } from "../gate";
import { readHideValues } from "../hide-values";
import { DATA_TOOLS_TABS } from "../tabs";
import { HideValuesSwitch } from "./hide-values-switch";
import { SectionTabs } from "./section-tabs";

export async function SectionBar() {
  const opened = await readDataTools();

  if (!isPermitted(opened)) {
    return null;
  }

  const added = (opened.binding.addedTabs ?? []).map(({ href, label }) => ({
    href,
    label,
  }));

  return (
    <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
      <SectionTabs tabs={[...DATA_TOOLS_TABS, ...added]} />
      <div className="md:max-w-xs md:shrink-0">
        <HideValuesSwitch hidden={await readHideValues(opened.subject)} />
      </div>
    </div>
  );
}
