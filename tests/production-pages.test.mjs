import { test } from "node:test";
import assert from "node:assert/strict";
import { productionPages } from "../lib/production-pages.ts";

test("incluye despachos de unidades antiguas aunque el servidor recorte cada página", async () => {
  const units = Array.from({ length: 3087 }, (_, i) => ({
    id: 8000 - 2 * i, grams: i === 0 ? 1342956 : i === 2000 ? 1094621 : 0,
  }));
  for (const size of [1000, 500]) {
    const result = await productionPages(async (before = Infinity) => ({
      data: units.filter(row => row.id < before).slice(0, size), error: null,
    }));
    assert.deepEqual(result.data, units);
    assert.equal(result.data.reduce((sum, row) => sum + row.grams, 0), 2437577);
  }
});

test("no devuelve totales parciales si falla una página", async () => {
  const result = await productionPages(async before => before === undefined
    ? { data: [{ id: 5 }], error: null }
    : { data: null, error: "falló la consulta" });
  assert.deepEqual(result, { data: null, error: "falló la consulta" });
});
