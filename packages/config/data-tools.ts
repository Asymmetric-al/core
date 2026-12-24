import type { GrantedDestination } from "./granted-destination";

const LABEL = "Data Tools";
const ADDRESS = "/data-tools";
const ICON = "Database";

export const DATA_TOOLS_DESTINATION: GrantedDestination = {
  navigation: {
    id: "data-tools",
    title: LABEL,
    href: ADDRESS,
    icon: ICON,
    section: "system",
    keywords: ["imports", "upload", "spreadsheet", "gift file"],
  },
  tile: {
    id: "data-tools",
    title: LABEL,
    route: ADDRESS,
    icon: ICON,
    purpose: "Bring people and gifts into Asym from your files.",
    inside: "Imports · Switch · Remembered mappings",
    quickActions: [],
  },
};
