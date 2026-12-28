export type ReportUnit = {
  responsible: string; productCode: string; productName: string; presentation: string
  weightKg: number | null; units: number | null; status: string
  producedAt: string; dispatchedAt: string | null; deletedAt?: string | null
  clientName: string | null
}

const local = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Argentina/Buenos_Aires" })
export function dayAR(value: string) {
  return value.length === 10 ? value : local.format(new Date(value))
}
export function shiftDay(day: string, delta: number) {
  const date = new Date(day + "T12:00:00Z")
  date.setUTCDate(date.getUTCDate() + delta)
  return date.toISOString().slice(0, 10)
}
export const person = (r: ReportUnit) => r.responsible.trim() || "Sin asignar"
const grams = (r: ReportUnit) => Math.round((r.weightKg ?? 0) * 1000)
export function total(rows: ReportUnit[]) {
  return rows.reduce((sum, r) => sum + grams(r), 0) / 1000
}
export function breakdown(rows: ReportUnit[], group: (r: ReportUnit) => string) {
  const groups = new Map<string, { name: string; kg: number; units: number; records: number }>()
  for (const r of rows) {
    const name = group(r)
    const item = groups.get(name) ?? { name, kg: 0, units: 0, records: 0 }
    item.kg += grams(r) / 1000
    item.units += r.units ?? 0
    item.records++
    groups.set(name, item)
  }
  return [...groups.values()].sort((a,b) => b.kg - a.kg || b.units - a.units)
}
export function productionReport(rows: ReportUnit[], from: string, to: string, operator: string) {
  if (!from || !to || from > to || to.length !== 10 || from.length !== 10) return null
  const daily = new Map<string, ReportUnit[]>()
  for (let date = from; date <= to; date = shiftDay(date, 1)) {
    daily.set(date, [])
    if (date === to) break
  }
  const produced: ReportUnit[] = [], shipped: ReportUnit[] = [], opening: ReportUnit[] = [], stock: ReportUnit[] = []
  for (const r of rows) {
    const made = dayAR(r.producedAt)
    const sent = r.dispatchedAt && dayAR(r.dispatchedAt)
    if (made < from && (!sent || sent >= from) && (!r.deletedAt || dayAR(r.deletedAt) >= from)) opening.push(r)
    if (r.status === "stock") stock.push(r)
    if (sent && daily.has(sent)) shipped.push(r)
    if (daily.has(made) && r.status !== "baja" && !r.deletedAt && (!operator || person(r) === operator)) {
      produced.push(r)
      daily.get(made)!.push(r)
    }
  }
  const days = Array.from(daily, ([date, items]) => ({
    date, items, kg: total(items), units: items.reduce((s,r) => s + (r.units ?? 0), 0),
  }))
  const active = days.filter(d => d.kg > 0).sort((a,b) => b.kg - a.kg)
  return { days, produced, shipped, stock, opening, active,
    average: active.length ? total(produced) / active.length : 0,
    empty: days.filter(d => !d.items.length).length }
}

// La reposición se estima por código, sin mezclar presentaciones ni unidades con kilos.
export function replenishment(stock: ReportUnit[], shipped: ReportUnit[], days: number, horizon: number) {
  const map = new Map<string, { name: string; sent: number; available: number; unit: string }>()
  function add(row: ReportUnit, field: "sent" | "available") {
    const unit = grams(row) > 0 ? "kg" : "un."
    const key = [row.productCode || row.productName, row.presentation, unit].join("|")
    const item = map.get(key) ?? { name: [row.productName, row.presentation, row.productCode].filter(Boolean).join(" · "), unit, sent: 0, available: 0 }
    item[field] += unit === "kg" ? grams(row) / 1000 : row.units ?? 0
    map.set(key, item)
  }
  stock.forEach(r => add(r, "available"))
  shipped.forEach(r => add(r, "sent"))
  return [...map.values()].map(r => ({ ...r,
    coverage: r.sent ? r.available * days / r.sent : Infinity,
    need: Math.max(0, Math.ceil((r.sent * horizon / days - r.available) * (r.unit === "kg" ? 10 : 1) - 1e-8) / (r.unit === "kg" ? 10 : 1)),
  })).sort((a,b) => a.coverage - b.coverage)
}
