export type DateRangePreset = "auto" | "weekly" | "monthly" | "quarterly" | "custom";

export function toIsoDateLocal(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function resolvePresetDateRange(
  preset: Exclude<DateRangePreset, "auto" | "custom">
): { startDate: string; endDate: string } {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (preset === "weekly") {
    const end = new Date(today);
    end.setDate(end.getDate() - 1);
    const start = new Date(today);
    start.setDate(start.getDate() - 7);
    return { startDate: toIsoDateLocal(start), endDate: toIsoDateLocal(end) };
  }

  if (preset === "monthly") {
    const start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const end = new Date(today.getFullYear(), today.getMonth(), 0);
    return { startDate: toIsoDateLocal(start), endDate: toIsoDateLocal(end) };
  }

  const currentQuarter = Math.floor(today.getMonth() / 3);
  const prevQuarterYear =
    currentQuarter === 0 ? today.getFullYear() - 1 : today.getFullYear();
  const prevQuarterStartMonth =
    currentQuarter === 0 ? 9 : (currentQuarter - 1) * 3;
  const start = new Date(prevQuarterYear, prevQuarterStartMonth, 1);
  const end = new Date(prevQuarterYear, prevQuarterStartMonth + 3, 0);
  return { startDate: toIsoDateLocal(start), endDate: toIsoDateLocal(end) };
}

export function isWithinLastThreeDays(isoDate: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return false;
  const [y, m, d] = isoDate.split("-").map(Number);
  const target = new Date(y, m - 1, d);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((today.getTime() - target.getTime()) / 86_400_000);
  return diffDays >= 0 && diffDays <= 3;
}
