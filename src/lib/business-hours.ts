// 営業時間の定義。依頼側に未確認の仮置き(docs/api-contract.md 0章)。
// 平日のみに変更する場合もこの1箇所の修正で済むようにまとめている。
export const BUSINESS_HOURS = {
  timeZone: "Asia/Tokyo",
  startHour: 10,
  endHour: 18, // この時刻を含まない([10, 18) )
  // 空配列 = 曜日を区別しない(毎日同じ時間帯)。平日のみにする場合は 1-5 (月-金, 0=日) を指定する。
  daysOfWeek: [] as number[],
} as const;

export function isWithinBusinessHours(now: Date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: BUSINESS_HOURS.timeZone,
    hour: "numeric",
    hour12: false,
    weekday: "short",
  }).formatToParts(now);

  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const weekdayLabel = parts.find((p) => p.type === "weekday")?.value ?? "";
  const weekdayIndex = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(weekdayLabel);

  if (BUSINESS_HOURS.daysOfWeek.length > 0 && !BUSINESS_HOURS.daysOfWeek.includes(weekdayIndex)) {
    return false;
  }

  return hour >= BUSINESS_HOURS.startHour && hour < BUSINESS_HOURS.endHour;
}
