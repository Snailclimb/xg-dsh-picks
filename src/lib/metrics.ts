const hour = 3600000;
const dailyStaleMs = 72 * hour;
const number = new Intl.NumberFormat("zh-CN");
const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
const dateTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function formatCount(value: number) {
  return number.format(value);
}

export function beijingDate(instant: string) {
  return date.format(new Date(instant));
}

export function beijingDateTime(instant: string | Date) {
  return dateTime.format(new Date(instant));
}

export function isStale(instant: string, now: number) {
  return now - Date.parse(instant) >= dailyStaleMs;
}

export function freshnessSnapshot() {
  return Math.floor(Date.now() / 60000) * 60000;
}

export function subscribeToFreshness(update: () => void) {
  const timer = window.setInterval(update, 60000);
  document.addEventListener("visibilitychange", update);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", update);
  };
}
