import "server-only";

// 営業時間の定義。依頼側に未確認の仮置き(docs/api-contract.md 0章)。
// 平日のみに変更する場合もこの1箇所の修正で済むようにまとめている。
export const BUSINESS_HOURS = {
  timeZone: "Asia/Tokyo",
  startHour: 10,
  endHour: 18, // この時刻を含まない([10, 18) )
  // 空配列 = 曜日を区別しない(毎日同じ時間帯)。平日のみにする場合は 1-5 (月-金, 0=日) を指定する。
  daysOfWeek: [] as number[],
} as const;

// 開発・テスト専用: BUSINESS_HOURS_OVERRIDE_NOW(ISO文字列)で「現在時刻」を上書きできる。
// NODE_ENV='production'では無視する(本番では無効、docs/api-contract.md 0章)。
// 呼び出し側がnowを明示的に渡した場合はそちらが優先され、このオーバーライドは参照されない。
function resolveNow(): Date {
  if (process.env.NODE_ENV !== "production") {
    const override = process.env.BUSINESS_HOURS_OVERRIDE_NOW;
    if (override) {
      const parsed = new Date(override);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
  }
  return new Date();
}

export function isWithinBusinessHours(now: Date = resolveNow()): boolean {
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
