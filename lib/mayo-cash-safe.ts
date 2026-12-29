export type SafeClosure = { id: number; opened_at: string; closed_at: string; terminal: string; operator: string; source_message_id: string };
export type SafeDeposit = { id: number; closure_id: number; occurred_at: string; amount: number | string; concept: string };
export type SafeCount = { id: number; counted_at: string; counted_amount: number | string; withdrawn_amount: number | string; notes: string };
export const SAFE_ZONE = "America/Argentina/Buenos_Aires";
const cents = (value: number | string) => Math.round(Number(value) * 100);
const time = (value: string) => Date.parse(value);

export function safeAmount(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const str = String(value).trim();
  if (!/^\d{1,12}(?:[.,]\d{1,2})?$/.test(str)) return null;
  const amount = Number(str.replace(",", "."));
  return Number.isFinite(amount) ? cents(amount) / 100 : null;
}
export function safeLocalNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {timeZone: SAFE_ZONE, year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23"}).formatToParts(now);
  const part = (name: string) => parts.find(p => p.type === name)?.value;
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}:${part("second")}`;
}
export function localCountTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return null;
  const normalized = value.length === 16 ? value + ":00" : value;
  const parsed = new Date(normalized + "-03:00");
  return Number.isFinite(parsed.getTime()) && safeLocalNow(parsed) === normalized ? parsed.toISOString() : null;
}
export function summarizeSafe(deposits: readonly SafeDeposit[], counts: readonly SafeCount[], closures: readonly SafeClosure[]) {
  const orderedCounts = [...counts].sort((a,b) => time(a.counted_at) - time(b.counted_at));
  const orderedDeposits = [...deposits].sort((a,b) => time(a.occurred_at)-time(b.occurred_at) || a.id-b.id);
  const lastClosure = [...closures].sort((a,b) => time(b.closed_at)-time(a.closed_at))[0] ?? null;
  const lastCount = orderedCounts.at(-1) ?? null;
  const entriesBetween = (from: string, to?: string) => orderedDeposits.filter(d => time(d.occurred_at) > time(from) && (!to || time(d.occurred_at) <= time(to)));
  const sum = (rows: readonly SafeDeposit[]) => rows.reduce((total,d) => total+cents(d.amount),0);
  const remaining = (row: SafeCount) => cents(row.counted_amount)-cents(row.withdrawn_amount);
  const history = orderedCounts.map((count,index) => {
    const previous = orderedCounts[index-1];
    const movements = previous ? entriesBetween(previous.counted_at,count.counted_at) : [];
    const expected = previous ? remaining(previous)+sum(movements) : 0;
    return {count, expected:expected/100, difference:(cents(count.counted_amount)-expected)/100, remaining:remaining(count)/100, deposits:sum(movements)/100, pending:!!previous && (!lastClosure || time(lastClosure.closed_at)<time(count.counted_at))};
  });
  const currentDeposits = lastCount ? entriesBetween(lastCount.counted_at) : [];
  const balance = lastCount ? (remaining(lastCount)+sum(currentDeposits))/100 : null;
  return {lastCount,lastClosure,currentDeposits,balance,depositTotal:sum(currentDeposits)/100, history:history.reverse()};
}
