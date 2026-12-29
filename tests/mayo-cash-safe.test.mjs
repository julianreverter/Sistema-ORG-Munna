import {test} from "node:test";
import assert from "node:assert/strict";
import {safeAmount, safeLocalNow, localCountTimestamp, summarizeSafe} from "../lib/mayo-cash-safe.ts";
const initial={id:1,counted_at:"2026-11-10T13:00:00-03:00",counted_amount:0,withdrawn_amount:0,notes:"Inicio"};
const closure={id:2,opened_at:"2026-11-10T19:00:00-03:00",closed_at:"2026-11-11T01:10:00-03:00",operator:"Prueba",terminal:"terminal-fixture",source_message_id:"example"};
const deposits=[
  {id:1,closure_id:1,occurred_at:"2026-11-10T12:40:00-03:00",amount:250000,concept:"anterior"},
  {id:2,closure_id:2,occurred_at:"2026-11-10T23:20:00-03:00",amount:40000,concept:"RETIRO POR CIERRE - retiro a caja fuerte"},
  {id:3,closure_id:2,occurred_at:"2026-11-11T01:03:00-03:00",amount:13000,concept:"RETIRO POR CIERRE - retiro a caja"},
];
test("respeta el saldo inicial y cruza medianoche por hora de movimiento",()=>{
  const s=summarizeSafe(deposits,[initial],[closure]);assert.equal(s.balance,53000);assert.equal(s.currentDeposits.length,2);
});
test("retiro total, diferencias y ajuste tardío no vuelven a sumar al saldo actual",()=>{
  const count={id:2,counted_at:"2026-11-11T14:00:00-03:00",counted_amount:53000,withdrawn_amount:53000,notes:""};
  const s=summarizeSafe(deposits,[initial,count],[closure]);assert.equal(s.balance,0);assert.equal(s.history[0].difference,0);assert.equal(s.history[0].pending,true);
  const late={id:4,closure_id:3,occurred_at:"2026-11-11T13:30:00-03:00",amount:10000,concept:"retiro a caja"};
  const newDeposit={id:5,closure_id:3,occurred_at:"2026-11-11T14:30:00-03:00",amount:50000,concept:"retiro a caja"};
  const nextClosure={...closure,id:3,closed_at:"2026-11-11T19:00:00-03:00"};
  const updated=summarizeSafe([...deposits,late,newDeposit],[initial,count],[closure,nextClosure]);
  assert.equal(updated.balance,50000);assert.equal(updated.history[0].difference,-10000);assert.equal(updated.history[0].pending,false);
});
test("retiro parcial mantiene efectivo contado remanente",()=>{
  const count={id:2,counted_at:"2026-11-11T14:00:00-03:00",counted_amount:52900,withdrawn_amount:40000,notes:""};
  const s=summarizeSafe(deposits,[initial,count],[closure]);assert.equal(s.balance,12900);assert.equal(s.history[0].difference,-100);
});
test("validación de fecha y centavos en Argentina",()=>{
  assert.equal(safeLocalNow(new Date("2026-11-11T16:00:00Z")),"2026-11-11T13:00:00");
  assert.equal(localCountTimestamp("2026-11-10T13:00"),"2026-11-10T16:00:00.000Z");
  assert.equal(localCountTimestamp("2026-02-30T13:00"),null);
  assert.equal(safeAmount("53000,25"),53000.25);assert.equal(safeAmount(""),null);assert.equal(safeAmount("-1"),null);
});
