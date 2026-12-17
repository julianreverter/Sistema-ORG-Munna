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
