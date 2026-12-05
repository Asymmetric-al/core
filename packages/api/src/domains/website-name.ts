export function isWebsiteName(record: {
  surfaces?: readonly string[] | null;
  expected_project?: string | null;
}): boolean {
  return (
    record.surfaces?.length === 1 &&
    record.surfaces[0] === "website" &&
    record.expected_project === "donor"
  );
}
