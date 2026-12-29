import { test } from "node:test";
import assert from "node:assert/strict";
import { currentVatPeriod, vatPeriods, vatPeriodLabel, purchaseVatForPeriod } from "../lib/purchase-vat.ts";

const purchases = [
  { id: 1, invoiceDate: "2026-10-08", tax: 21, vat21: 21, vat105: 0 },
  { id: 2, invoiceDate: "2026-11-30", tax: 31.50, vat21: 21, vat105: 10.50 },
  { id: 3, invoiceDate: "2026-12-01", tax: 10.50, vat21: 0, vat105: 10.50 },
  { id: 4, invoiceDate: "2026-12-29", tax: 21.03, vat21: 21.03, vat105: 0 },
  { id: 5, invoiceDate: "2026-12-30", tax: -2.10, vat21: -2.10, vat105: 0 },
  { id: 6, invoiceDate: "2026-12-31", tax: 0, vat21: 0, vat105: 0 },
  { id: 7, invoiceDate: "0026-10-01", tax: 0, vat21: 0, vat105: 0 },
  { id: 8, invoiceDate: "2027-01-01", tax: 42, vat21: 42, vat105: 0 },
];

test("el período actual usa la fecha argentina en el cambio de mes", () => {
  assert.equal(currentVatPeriod(new Date("2027-01-01T02:00:00Z")), "2026-12");
  assert.equal(currentVatPeriod(new Date("2027-01-01T03:00:00Z")), "2027-01");
});

test("selector dinámico incluye diciembre, noviembre y el mes actual sin comprobantes", () => {
  assert.deepEqual(vatPeriods(purchases, "2027-02"), ["2027-02","2027-01","2026-12","2026-11","2026-10"]);
  assert.equal(vatPeriodLabel("2026-12"), "Diciembre de 2026");
  assert.deepEqual(vatPeriods([], "2026-12"), ["2026-12"]);
});

test("detalle y sumas corresponden al mismo mes, incluyendo notas de crédito", () => {
  const dec = purchaseVatForPeriod(purchases, "2026-12");
  assert.deepEqual(dec.rows.map(row => row.id), [5,4,3]);
  assert.equal(dec.vat21, 18.93);
  assert.equal(dec.vat105, 10.50);
  assert.equal(dec.total, 29.43);
  const nov = purchaseVatForPeriod(purchases, "2026-11");
  assert.deepEqual(nov.rows.map(row => row.id), [2]);
  assert.equal(nov.total, 31.50);
  const empty = purchaseVatForPeriod(purchases, "2027-02");
  assert.deepEqual(empty, { rows: [], vat21: 0, vat105: 0, total: 0 });
});

test("incluye comprobantes completos aunque el servidor limite las páginas", async () => {
  const { productionPages } = await import("../lib/production-pages.ts");
  const rows = Array.from({ length: 1022 }, (_, i) => ({id: 1022-i, invoiceDate: "2026-12-01", tax: 1.01, vat21: 1.01, vat105: 0}));
  const result = await productionPages(async (before = Infinity) => ({data: rows.filter(row => row.id < before).slice(0, 1000), error: null}), "comprobantes");
  assert.equal(result.data.length, 1022);
  assert.equal(purchaseVatForPeriod(result.data, "2026-12").total, 1032.22);
});
