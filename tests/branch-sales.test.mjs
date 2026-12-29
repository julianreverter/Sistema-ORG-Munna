import { test } from "node:test";
import assert from "node:assert/strict";
import { salesByBranch } from "../lib/branch-sales.ts";

test("retail compares matching dates and locations without including factory proceeds", () => {
  const actual = salesByBranch([
    { area: "Fábrica", saleDate: "2026-12-01", amount: 200 },
    { area: "Av. de Mayo", saleDate: "2026-12-01", amount: 10.28 },
    { area: "Av. de Mayo", saleDate: "2026-12-01", amount: 1.04 },
    { area: "Av. de Mayo", saleDate: "2026-12-02", amount: 100 },
    { area: "Centenario", saleDate: "2026-12-01", amount: 0 },
  ], "2026-12-01", "2026-12-01");
  assert.equal(actual[0].total, 11.32);
  assert.deepEqual(actual[0].days, [{ date: "2026-12-01", amount: 11.32 }]);
  assert.equal(actual[1].total, 0);
  assert.equal(actual[2].total, null);
});

test("compara los 12 meses, mantiene ausencia distinta de cero y suma en centavos", async () => {
  const { annualSalesByBranch } = await import("../lib/branch-sales.ts");
  const actual = annualSalesByBranch([
    { area: "Av. de Mayo", saleDate: "2026-01-01", amount: 10.28 },
    { area: "Av. de Mayo", saleDate: "2026-01-01", amount: 1.04 },
    { area: "Rojas", saleDate: "2026-12-28", amount: 500 },
    { area: "Centenario", saleDate: "2026-01-02", amount: 0 },
    { area: "Centenario", saleDate: "2026-09-23", amount: 100 },
    { area: "Centenario", saleDate: "2026-11-27", amount: 200 },
    { area: "Fábrica", saleDate: "2026-01-01", amount: 999 },
    { area: "Rojas", saleDate: "2025-12-31", amount: 999 },
    { area: "Rojas", saleDate: "2027-01-01", amount: 999 },
  ], 2026);
  assert.equal(actual.months.length, 12);
  assert.deepEqual(actual.months[0].cells.map(c => [c.amount, c.days]), [[11.32, 1], [0, 1], [null, 0]]);
  assert.equal(actual.months[9].total, null);
  assert.equal(actual.months[11].total, 500);
  assert.equal(actual.branches[1].total, 300);
  assert.equal(actual.total, 811.32);
  assert.equal(actual.latestDate, "2026-12-28");
  const empty = annualSalesByBranch([], 2026);
  assert.equal(empty.total, null);
  assert.equal(empty.latestDate, null);
});

test("incluye las 1.022 jornadas en un comparativo anual con paginación por ID", async () => {
  const { productionPages } = await import("../lib/production-pages.ts");
  const { annualSalesByBranch } = await import("../lib/branch-sales.ts");
  const areas = ["Av. de Mayo", "Centenario", "Rojas"];
  const sales = Array.from({ length: 1022 }, (_, i) => ({
    id: 1022 - i, area: areas[i % 3], saleDate: "2026-01-01", amount: 1.25,
  }));
  const result = await productionPages(async (before = Infinity) => ({
    data: sales.filter(sale => sale.id < before).slice(0, 1000), error: null,
  }), "ventas por sucursal");
  const actual = annualSalesByBranch(result.data, 2026);
  assert.equal(result.data.length, 1022);
  assert.equal(actual.total, 1277.5);
});
