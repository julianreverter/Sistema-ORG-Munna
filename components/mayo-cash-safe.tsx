"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { localCountTimestamp, safeAmount, safeLocalNow, summarizeSafe, SAFE_ZONE, type SafeClosure, type SafeDeposit, type SafeCount } from "@/lib/mayo-cash-safe";

type SafeData = { closures: SafeClosure[]; deposits: SafeDeposit[]; counts: SafeCount[] };
const money = (value: number | string) => new Intl.NumberFormat("es-AR",{style:"currency",currency:"ARS",minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(value));
const date = (value: string) => new Intl.DateTimeFormat("es-AR",{timeZone:SAFE_ZONE,dateStyle:"short",timeStyle:"medium"}).format(new Date(value));
const diff = (value:number) => value > 0 ? "+"+money(value) : money(value);

export function MayoCashSafe() {
  const [data,setData] = useState<SafeData|null>(null);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState("");
  const [open,setOpen] = useState(false);
  const [saving,setSaving] = useState(false);
  const [formError,setFormError] = useState("");
  const [countedAt,setCountedAt] = useState("");
  const [counted,setCounted] = useState("");
  const [withdrawn,setWithdrawn] = useState("");
  const [partial,setPartial] = useState(false);
  const [notes,setNotes] = useState("");
  async function refresh() {
    setLoading(true); setError("");
    try {
      const res = await fetch("/api/mayo-cash-safe",{cache:"no-store"});
      const value = await res.json();
      if (!res.ok) throw new Error(value.error);
      setData(value);
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : "No se pudo cargar la caja.");
    } finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); },[]);
  const summary = data ? summarizeSafe(data.deposits,data.counts,data.closures) : null;
  const actual = safeAmount(counted);
  const outgoing = partial ? safeAmount(withdrawn) : actual;
  const timestamp = localCountTimestamp(countedAt);
  const preview = data && timestamp && summary?.lastCount && Date.parse(timestamp)>Date.parse(summary.lastCount.counted_at)
    ? summarizeSafe(data.deposits,[...data.counts,{id:-1,counted_at:timestamp,counted_amount:actual??0,withdrawn_amount:outgoing??0,notes:""}],data.closures).history[0]
    : null;
  function begin() { setCountedAt(safeLocalNow());setCounted("");setWithdrawn("");setPartial(false);setNotes("");setFormError("");setOpen(true); }
  async function save() {
    if (saving || !preview || actual === null || outgoing === null || outgoing > actual) return;
    setSaving(true);setFormError("");
    try {
      const res = await fetch("/api/mayo-cash-safe",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({countedAt,countedAmount:counted,withdrawnAmount:partial?withdrawn:counted,notes})});
      const value = await res.json();
      if (!res.ok) throw new Error(value.error);
      setOpen(false);await refresh();
    } catch(err) {setFormError(err instanceof Error ? err.message : "No se pudo guardar.");}
    finally {setSaving(false);}
  }
  return <section className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-4 rounded-3xl border bg-white p-6 shadow-sm">
      <div><Badge className="bg-[#f4d5e1] text-[#983f62]">Administración · Local propio</Badge><h2 className="mt-3 text-3xl font-black">CAJA Av. de Mayo</h2><p className="mt-1 text-sm text-muted-foreground">Sobres de efectivo en caja fuerte, arqueos y retiros. No modifica las ventas ni los gastos.</p></div>
      <div className="flex gap-2"><Button variant="outline" disabled={loading} onClick={refresh}>Actualizar</Button><Button className="bg-[#3b2931] text-white" disabled={!summary || loading} onClick={begin}>Registrar arqueo y retiro</Button></div>
    </div>
    {loading && <div className="rounded-2xl border bg-white p-5">Cargando caja fuerte…</div>}
    {error && <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-800">{error}</div>}
    {summary && <>
      <div className="grid gap-4 md:grid-cols-3">
        <div className="rounded-3xl bg-[#3b2931] p-6 text-white shadow-sm"><p className="text-sm font-bold text-white/80">Saldo esperado según cierres</p><p className="mt-2 text-3xl font-black">{summary.balance===null?"—":money(summary.balance)}</p><p className="mt-2 text-xs text-white/70">Saldo contado restante + sobres posteriores.</p></div>
        <div className="rounded-3xl border bg-white p-6 shadow-sm"><p className="text-sm font-bold text-muted-foreground">Ingresos desde último arqueo</p><p className="mt-2 text-3xl font-black text-emerald-700">{money(summary.depositTotal)}</p><p className="mt-2 text-xs text-muted-foreground">{summary.currentDeposits.length} sobres registrados</p></div>
        <div className="rounded-3xl border bg-white p-6 shadow-sm"><p className="text-sm font-bold text-muted-foreground">Último arqueo</p><p className="mt-2 text-xl font-black">{summary.lastCount?date(summary.lastCount.counted_at):"—"}</p><p className="mt-2 text-xs text-muted-foreground">Retiro: {summary.lastCount?money(summary.lastCount.withdrawn_amount):"—"}</p></div>
      </div>
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Último cierre recibido: <b>{summary.lastClosure?date(summary.lastClosure.closed_at):"aún sin cierres"}</b>. Puede haber sobres del turno abierto o cierres aún no recibidos. Un arqueo se puede registrar igual y su diferencia se recalcula cuando lleguen los movimientos pendientes.</div>
      <div className="overflow-hidden rounded-3xl border bg-white shadow-sm">
        <div className="border-b p-5"><h3 className="text-xl font-black">Sobres desde el último arqueo</h3><p className="text-sm text-muted-foreground">Retiros de caja de Bistrosoft destinados a la caja fuerte.</p></div>
        <div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>Fecha / hora</TableHead><TableHead>Operador del cierre</TableHead><TableHead>Concepto</TableHead><TableHead className="text-right">Ingreso</TableHead></TableRow></TableHeader><TableBody>
          {summary.currentDeposits.length===0&&<TableRow><TableCell colSpan={4} className="py-10 text-center text-muted-foreground">No hay sobres registrados después del último arqueo.</TableCell></TableRow>}
          {[...summary.currentDeposits].reverse().map(d=><TableRow key={d.id}><TableCell>{date(d.occurred_at)}</TableCell><TableCell>{data?.closures.find(c=>c.id===d.closure_id)?.operator??"—"}</TableCell><TableCell>{d.concept}</TableCell><TableCell className="text-right font-bold text-emerald-700">{money(d.amount)}</TableCell></TableRow>)}
        </TableBody></Table></div>
      </div>
      <div className="overflow-hidden rounded-3xl border bg-white shadow-sm"><div className="border-b p-5"><h3 className="text-xl font-black">Historial de arqueos y retiros</h3><p className="text-sm text-muted-foreground">La diferencia compara el efectivo contado con los ingresos del período de cada arqueo.</p></div>
        <div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>Fecha / hora</TableHead><TableHead>Ingresos</TableHead><TableHead>Esperado</TableHead><TableHead>Contado</TableHead><TableHead>Retirado</TableHead><TableHead>Diferencia</TableHead><TableHead>Quedó</TableHead><TableHead>Nota / estado</TableHead></TableRow></TableHeader><TableBody>
          {summary.history.map(h=><TableRow key={h.count.id}><TableCell className="whitespace-nowrap">{date(h.count.counted_at)}</TableCell><TableCell>{money(h.deposits)}</TableCell><TableCell>{money(h.expected)}</TableCell><TableCell>{money(h.count.counted_amount)}</TableCell><TableCell>{money(h.count.withdrawn_amount)}</TableCell><TableCell className={h.pending?"text-amber-700":h.difference===0?"text-emerald-700":"font-bold text-rose-700"}>{diff(h.difference)}</TableCell><TableCell>{money(h.remaining)}</TableCell><TableCell>{h.pending&&<Badge variant="outline" className="mr-1 text-amber-700">Pendiente de cierres</Badge>}{h.count.notes}</TableCell></TableRow>)}
        </TableBody></Table></div>
      </div>
      <details className="rounded-3xl border bg-white p-5 shadow-sm"><summary className="cursor-pointer font-bold">Historial completo de sobres ({data?.deposits.length??0})</summary><div className="mt-4 overflow-x-auto"><Table><TableHeader><TableRow><TableHead>Fecha / hora</TableHead><TableHead>Operador del cierre</TableHead><TableHead>Concepto</TableHead><TableHead className="text-right">Ingreso</TableHead></TableRow></TableHeader><TableBody>{[...(data?.deposits??[])].sort((a,b)=>Date.parse(b.occurred_at)-Date.parse(a.occurred_at)).map(d=><TableRow key={d.id}><TableCell>{date(d.occurred_at)}</TableCell><TableCell>{data?.closures.find(c=>c.id===d.closure_id)?.operator??"—"}</TableCell><TableCell>{d.concept}</TableCell><TableCell className="text-right font-bold">{money(d.amount)}</TableCell></TableRow>)}</TableBody></Table></div></details>
    </>}
    <Dialog open={open} onOpenChange={value=>{if(!saving)setOpen(value);}}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[520px]"><DialogHeader><DialogTitle>Registrar arqueo y retiro</DialogTitle><DialogDescription>Indicá cuándo contaste la caja y cuánto efectivo había. Si retirás todo, el saldo físico queda en cero.</DialogDescription></DialogHeader>
      <div className="space-y-4">
        <label className="block space-y-1 text-sm font-bold">Fecha y hora (Argentina)<Input type="datetime-local" step="1" value={countedAt} onChange={e=>setCountedAt(e.target.value)}/></label>
        <label className="block space-y-1 text-sm font-bold">Efectivo contado ($)<Input inputMode="decimal" placeholder="Ej. 530000" value={counted} onChange={e=>setCounted(e.target.value)}/></label>
        <label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={partial} onChange={e=>setPartial(e.target.checked)}/> Retiro parcial (dejar efectivo en la caja fuerte)</label>
        {partial&&<label className="block space-y-1 text-sm font-bold">Efectivo retirado ($)<Input inputMode="decimal" value={withdrawn} onChange={e=>setWithdrawn(e.target.value)}/></label>}
        <label className="block space-y-1 text-sm font-bold">Observaciones (opcional)<Input maxLength={1000} value={notes} onChange={e=>setNotes(e.target.value)}/></label>
        {preview&&<div className="space-y-1 rounded-2xl border bg-[#faf7f8] p-4 text-sm"><p>Esperado según cierres: <b>{money(preview.expected)}</b></p>{actual!==null&&<p>Diferencia: <b className={preview.pending?"text-amber-700":preview.difference===0?"text-emerald-700":"text-rose-700"}>{diff(preview.difference)}</b></p>}{actual!==null&&outgoing!==null&&outgoing<=actual&&<p>Queda en caja: <b>{money(preview.remaining)}</b></p>}{preview.pending&&<p className="text-xs text-amber-800">Todavía pueden faltar sobres. La diferencia es provisoria.</p>}</div>}
        {formError&&<p role="alert" className="text-sm text-rose-700">{formError}</p>}
      </div><DialogFooter><Button variant="outline" disabled={saving} onClick={()=>setOpen(false)}>Cancelar</Button><Button disabled={saving||!preview||actual===null||outgoing===null||outgoing>actual||!timestamp||Date.parse(timestamp)>Date.now()} onClick={save} className="bg-[#3b2931] text-white">{saving?"Guardando…":"Confirmar arqueo y retiro"}</Button></DialogFooter>
    </DialogContent></Dialog>
  </section>;
}
