import { test } from "node:test";
import assert from "node:assert/strict";
import { mayoRemittancesByMonth } from "../lib/account-summary.ts";

test("Av. de Mayo suma sólo sus remitos por mes argentino, en pesos con centavos", () => {
  const totals = mayoRemittancesByMonth([
    { clientId: 3, createdAt: "2026-10-31T15:00:00Z", total: 2297700 },
    { clientId: 3, createdAt: "2026-12-01T02:59:59Z", total: 34111002.50 },
    { clientId: 3, createdAt: "2026-12-01T03:00:00Z", total: 37729539.10 },
    { clientId: 3, createdAt: "2026-12-27", total: 0.40 },
    { clientId: 4, createdAt: "2026-12-27", total: 50000 },
  ]);
  assert.equal(totals.get("2026-10"), 2297700);
  assert.equal(totals.get("2026-11"), 34111002.50);
  assert.equal(totals.get("2026-12"), 37729539.50);
  assert.equal(totals.get("2026-12") + 969321.44, 38698860.94);
});
