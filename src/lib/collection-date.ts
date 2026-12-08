/** Calendar day used by publication and collection dates, independent of host timezone. */
export function shanghaiDay(instant: string) {
  const time = Date.parse(instant);
  if (!Number.isFinite(time)) throw new Error("无效的发布日期");
  return new Date(time + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
