export function isLasFacility(
  facilityType?: string | null,
  subFacilityType?: string | null
): boolean {
  const combined = `${facilityType || ""} ${subFacilityType || ""}`.toLowerCase();
  return (
    combined.includes("las") ||
    combined.includes("loan against securities") ||
    combined.includes("loan against shares")
  );
}
