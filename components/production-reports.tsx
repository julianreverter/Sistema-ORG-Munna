"use client"

import { useMemo, useState } from "react"
import { breakdown, dayAR, person, productionReport, replenishment, shiftDay, total, type ReportUnit } from "@/lib/production-report"

const fmt = (n: number) => n.toLocaleString("es-AR", { maximumFractionDigits: 2 })
const short = (date: string) => date.slice(5).split("-").reverse().join("/")
const card = "min-w-0 rounded-3xl border bg-white p-5 shadow-sm"
const input = "mt-1 block h-10 max-w-full rounded-xl border bg-white px-3 text-sm font-medium"
const button = "rounded-xl border px-3 py-2 text-sm font-bold hover:bg-pink-50"
const title = "text-xl font-black"
const note = "text-sm text-muted-foreground"
const flavor = (r: ReportUnit) => r.productName || r.productCode
type Data = NonNullable<ReturnType<typeof productionReport>>

function Summary({ label, rows, group, detail = true }: {
  label: string; rows: ReportUnit[]; group: (r: ReportUnit) => string; detail?: boolean
}) {
  const groups = breakdown(rows, group)
  return <div className="min-w-0">
    <h3 className="mb-3 font-black">{label}</h3>
    <div className="max-h-80 overflow-auto">
      <table className="w-full text-right text-sm tabular-nums">
        <thead className="sticky top-0 bg-white text-xs text-stone-500"><tr>
          <th className="py-2 text-left">Nombre</th><th>Kg</th><th className="px-3">Unidades</th>{detail && <th>Registros</th>}
        </tr></thead>
        <tbody>{groups.map(g => <tr key={g.name} className="border-t">
          <td className="py-2 pr-2 text-left font-semibold">{g.name}</td><td>{fmt(g.kg)}</td>
          <td className="px-3">{fmt(g.units)}</td>{detail && <td>{g.records}</td>}
        </tr>)}</tbody>
      </table>
      {!groups.length && <p className={note}>Sin registros en el período.</p>}
    </div>
  </div>
}

function Daily({ data }: { data: Data }) {
  const [selected, select] = useState("")
  const { days, active, average, empty } = data
  const high = active[0], low = active[active.length - 1]
  const max = high?.kg || 1
  const chosen = days.find(d => d.date === selected)
  const unitDays = days.length - active.length - empty
  return <section className={card}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className={title}>Kilos producidos por día</h3>
      <div className="flex flex-wrap gap-4 text-xs font-semibold">
        <span><span className="text-[#96375d]">●</span> Desde el promedio</span>
        <span><span className="text-[#d58fac]">●</span> Bajo el promedio</span>
        <span>— Sin registros</span><span>U · Solo unidades</span>
      </div>
    </div>
    <div className="my-4 grid grid-cols-2 gap-4 rounded-2xl bg-[#faf3f6] p-4 text-xs sm:grid-cols-4">
      {[
        ["Promedio con kg", active.length ? fmt(average) + " kg" : "—", active.length + " días con peso"],
        ["Mayor producción", high ? fmt(high.kg) + " kg" : "—", high ? short(high.date) : ""],
        ["Menor con peso", low ? fmt(low.kg) + " kg" : "—", low ? short(low.date) : ""],
        ["Diferencia máxima", high ? fmt(high.kg - low.kg) + " kg" : "—", empty + " sin registros · " + unitDays + " sin peso"],
      ].map(([k,v,n]) => <div key={k}>{k}<strong className="my-1 block text-xl">{v}</strong>{n}</div>)}
    </div>
    <div className="overflow-x-auto pb-2">
      <div className="relative flex h-64 gap-1" style={{ minWidth: days.length * 36 }}>
        {days.map(d => {
          const description = d.date + " · " + fmt(d.kg) + " kg · " + d.units + " unidades · " + d.items.length + " registros"
          return <button key={d.date} title={description} aria-label={description} aria-pressed={chosen === d}
            className="flex min-w-0 flex-1 flex-col items-center rounded-lg hover:bg-pink-50 aria-pressed:bg-pink-100"
            onClick={() => select(chosen === d ? "" : d.date)}>
            <span className="flex h-56 w-full flex-col items-center justify-end border-b">
              <span className="text-[10px] font-bold">{d.kg ? Math.round(d.kg) || "<1" : d.items.length ? "U" : "—"}</span>
              <span className="w-3/4 max-w-14 rounded-t-md" style={{ height: d.kg ? Math.max(3, d.kg / max * 196) : 0, background: d.kg >= average ? "#96375d" : "#e3aac2" }}/>
            </span>
            <span className="mt-2 text-[10px]">{short(d.date)}</span>
          </button>
        })}
        {average > 0 && <div aria-hidden className="pointer-events-none absolute inset-x-0 border-t border-dashed border-stone-600" style={{ bottom: 33 + average / max * 196 }}/>}
      </div>
    </div>
    <p className={note}>Seleccioná un día para ver el detalle. Las barras muestran kg redondeados. El promedio excluye días sin peso. Los kilos dependen también de las horas, los pedidos y el tipo de producto.</p>
    {chosen && <div className="mt-4 rounded-2xl border p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <strong>{chosen.date.split("-").reverse().join("/")} · {fmt(chosen.kg)} kg · {chosen.units} unidades · {chosen.items.length} registros</strong>
        <button className={button} onClick={() => select("")}>Cerrar detalle</button>
      </div>
      {chosen.items.length ? <div className="grid gap-5 lg:grid-cols-2"><Summary label="Operarios del día" rows={chosen.items} group={person}/><Summary label="Productos del día" rows={chosen.items} group={flavor}/></div> : <p>Sin registros para esta selección.</p>}
    </div>}
  </section>
}

function Plan({ data }: { data: Data }) {
  const [target, setTarget] = useState(7)
  const [search, setSearch] = useState("")
  const [only, setOnly] = useState(true)
  const plan = replenishment(data.stock, data.shipped, data.days.length, target)
  const items = plan.filter(r => (!only || r.need > 0) && r.name.toLowerCase().includes(search.toLowerCase().trim()))
  return <section className={card}>
    <h3 className={title}>Reposición por producto</h3>
    <p className={note}>Estimación según el despacho promedio por día calendario del período, menos el stock actual. No incluye pedidos pendientes ni stock de seguridad.</p>
    <div className="my-4 flex flex-wrap items-end gap-3 text-sm font-semibold">
      <label>Cobertura deseada<select className={input} value={target} onChange={e => setTarget(Number(e.target.value))}>
        {[1,3,7,14,30].map(n => <option key={n} value={n}>{n} {n === 1 ? "día" : "días"}</option>)}
      </select></label>
      <label>Producto<input type="search" className={input} placeholder="Nombre o código" value={search} onChange={e => setSearch(e.target.value)}/></label>
      <label className="py-2"><input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)}/> Solo faltantes</label>
    </div>
    <div className="max-h-96 overflow-auto">
      <table className="w-full min-w-[550px] text-right text-sm tabular-nums">
        <thead className="sticky top-0 bg-white"><tr><th className="py-2 text-left">Producto</th><th>Enviado</th><th>Stock actual</th><th>Cobertura</th><th>A producir</th></tr></thead>
        <tbody>{items.map(r => <tr className="border-t" key={r.name + r.unit}>
          <td className="py-2 pr-3 text-left">{r.name}</td>
          <td>{fmt(r.sent)} {r.unit}</td><td>{fmt(r.available)} {r.unit}</td>
          <td>{Number.isFinite(r.coverage) ? fmt(r.coverage) + " días" : "Sin envíos"}</td>
          <td className="font-bold text-[#96375d]">{fmt(r.need)} {r.unit}</td>
        </tr>)}</tbody>
      </table>
      {!items.length && <p className={note}>Sin productos para estos filtros.</p>}
    </div>
  </section>
}

export function Reports({ rows }: { rows: ReportUnit[] }) {
  const today = dayAR(new Date().toISOString())
  const [from,setFrom] = useState(today.slice(0,8) + "01")
  const [to,setTo] = useState(today)
  const [operator,setOperator] = useState("")
  const people = useMemo(() => [...new Set(rows.map(person))].sort((a,b) => a.localeCompare(b,"es")), [rows])
  const data = useMemo(() => productionReport(rows,from,to,operator), [rows,from,to,operator])
  return <section className="min-w-0 space-y-5">
    <div className={card}>
      <h2 className="text-3xl font-black">Reportes de producción</h2>
      <div className="mt-4 flex flex-wrap items-end gap-3 text-sm font-semibold">
        <label>Desde<input className={input} type="date" value={from} max={today} onChange={e => setFrom(e.target.value)}/></label>
        <label>Hasta<input className={input} type="date" value={to} max={today} onChange={e => setTo(e.target.value)}/></label>
        <label>Operario<select className={input} value={operator} onChange={e => setOperator(e.target.value)}>
          <option value="">Todo el equipo</option>{people.map(p => <option key={p}>{p}</option>)}
        </select></label>
        {[7,14,30].map(n => <button className={button} key={n} onClick={() => {setTo(today); setFrom(shiftDay(today,1-n))}}>{n} días</button>)}
        <button className={button} onClick={() => {setFrom(today.slice(0,8)+"01"); setTo(today)}}>Este mes</button>
      </div>
      <p className="mt-3 text-sm text-stone-600">El filtro por operario se aplica a producción. Se excluyen registros eliminados. Stock y despachos corresponden a toda la fábrica.{to === today && " El día de hoy sigue en curso."}</p>
    </div>
    {!data || to > today ? <p role="alert">Elegí un período válido hasta hoy.</p> : <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          ["Producción total",fmt(total(data.produced))+" kg",operator || "Todo el equipo"],
          ["Unidades",fmt(data.produced.reduce((s,r) => s + (r.units ?? 0),0)),data.produced.length+" registros"],
          ["Días con actividad", (data.days.length-data.empty)+" de "+data.days.length,"Incluye producción sin peso"],
          ["Promedio diario",fmt(total(data.produced)/data.days.length)+" kg","Todos los días del período"],
        ].map(([label,value,n]) => <div className={card} key={label}><p className={note}>{label}</p><strong className="my-1 block text-2xl">{value}</strong><p className={note}>{n}</p></div>)}
      </div>
      <Daily data={data}/>
      <div className="grid gap-5 xl:grid-cols-2">
        <div className={card}><Summary label="Producción por persona" rows={data.produced} group={person}/></div>
        <div className={card}><Summary label="Producción por sabor o producto" rows={data.produced} group={flavor}/></div>
      </div>
      <h2 className={title}>Toda la fábrica · Stock y despachos</h2>
      <div className="grid gap-4 sm:grid-cols-3">
        {([["Stock inicial",data.opening],["Stock actual",data.stock],["Despachado en el período",data.shipped]] as const).map(([label,list]) =>
          <div className={card} key={label}><p className={note}>{label}</p><strong className="text-2xl">{fmt(total(list))} kg</strong><p className={note}>{list.length} registros · {fmt(list.reduce((s,r) => s + (r.units ?? 0),0))} unidades</p></div>)}
      </div>
      <Plan data={data}/>
      <div className={card}><Summary label="Kg enviados por cliente" rows={data.shipped} group={r => r.clientName || "Sin destino"} detail={false}/></div>
    </>}
  </section>
}
