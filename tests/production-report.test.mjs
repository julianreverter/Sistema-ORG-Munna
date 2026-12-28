import { test } from "node:test"
import assert from "node:assert/strict"
import { productionReport, replenishment, shiftDay, total } from "../lib/production-report.ts"

const base = { responsible: "Ana", productName: "Crema", productCode: "01", presentation: "Caja",
  producedAt: "2026-12-01T03:00:00Z", status: "stock", units: null, weightKg: 10 }
const rows = [base, { ...base, responsible: "Luis", weightKg: 20 },
  { ...base, producedAt: "2026-12-02T02:59:59Z", weightKg: 2.125 },
  { ...base, producedAt: "2026-12-04", weightKg: null, units: 50 },
  { ...base, producedAt: "2026-12-30", weightKg: 4 },
  { ...base, status: "baja", deletedAt: "2026-12-01" },
  { ...base, responsible: "Luis", status: "despachado", producedAt: "2026-11-01", dispatchedAt: "2026-12-15" }]

test("30 días inclusivos en Argentina, días vacíos, sin peso y bajas", () => {
  const from = shiftDay("2026-12-30", -29)
  const r = productionReport(rows,from,"2026-12-30","Ana")
  assert.equal(r.days.length,30)
  assert.equal(r.empty,27)
  assert.equal(r.active.length,2)
  assert.equal(r.days[0].kg,12.125)
  assert.equal(r.days[3].units,50)
  assert.equal(r.average,8.0625)
  assert.equal(total(r.produced),16.125)
  assert.equal(total(r.shipped),10)
  assert.equal(total(r.opening),10)
  const all = productionReport(rows,from,"2026-12-30","")
  assert.equal(total(all.produced),36.125)
  assert.deepEqual(all.stock,r.stock)
  assert.equal(productionReport(rows,"2026-12-30",from,""),null)
})

test("reposición separa kg y unidades y descuenta existencias", () => {
  const result = replenishment([base],[{...base,weightKg:60},{...base,weightKg:null,units:31}],30,7)
  assert.deepEqual(result.map(r=>[r.unit,r.need]),[["un.",8],["kg",4]])
  assert.equal(replenishment([base],[],30,7)[0].need,0)
})
