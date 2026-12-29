"use client";

import { useMemo } from "react";
import { annualSalesByBranch } from "@/lib/branch-sales";

type Sale = { area: string; saleDate: string; amount: number };
const fmt = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const colors = ["#3b2931", "#c45c82", "#397b78"];
const money = (value: number | null) => value === null ? "—" : fmt.format(value);
const dateLabel = (date: string) => date.split("-").reverse().join("/");

export function BranchSalesAnnual({ sales, year, onYearChange, today }: {
  sales: readonly Sale[];
  year: number;
  onYearChange: (year: number) => void;
  today: string;
}) {
  const annual = useMemo(() => annualSalesByBranch(sales, year), [sales, year]);
  const currentYear = Number(today.slice(0, 4));
  const availableYears = [...new Set([currentYear - 1, currentYear, currentYear + 1, year, ...sales.map((sale) => Number(sale.saleDate.slice(0, 4)))])].filter(Number.isFinite).sort((a, b) => b - a);
  const peak = Math.max(0, ...annual.months.flatMap((month) => month.cells.map((cell) => cell.amount ?? 0)));
  const step = peak > 0 ? 10 ** Math.floor(Math.log10(peak)) : 1;
  const scale = peak > 0 ? Math.ceil(peak / step) * step : 1;
  const axis = (v: number) => v === 0 ? "$0" : scale >= 1_000_000 ? "$ " + new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 }).format(v / 1_000_000) + " M" : money(v);
  return <section className="space-y-4 rounded-3xl border bg-white p-5 shadow-sm" aria-label="Ventas anuales por sucursal">
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h3 className="text-xl font-black">Comparativo anual · {year}</h3>
        <p className="text-sm text-muted-foreground">Ventas al público por mes, en pesos. {annual.latestDate ? `Última jornada registrada: ${dateLabel(annual.latestDate)}.` : "Sin cierres registrados para este año."}</p>
      </div>
      <label className="flex items-center gap-2 text-sm font-bold">Año
        <select aria-label="Año del comparativo de sucursales" value={year} onChange={(event) => onYearChange(Number(event.target.value))} className="h-10 rounded-md border bg-white px-3 font-bold">
          {availableYears.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
      </label>
    </div>
    <div className="grid gap-4 sm:grid-cols-3">
      {annual.branches.map((branch, index) => <div key={branch.area} className="rounded-xl border px-4 py-3" style={{ borderLeft: `4px solid ${colors[index]}` }}>
        <p className="text-sm font-bold">{branch.area}</p>
        <p className="mt-1 text-xl font-black tabular-nums">{money(branch.total)}</p>
        <p className="text-xs text-muted-foreground">{branch.days.length ? `${branch.days.length} jornadas con datos` : "Sin cierres cargados"}</p>
      </div>)}
    </div>
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="min-w-0 rounded-xl border p-4">
        <h4 className="font-black">Evolución mensual</h4>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {annual.branches.map((branch, i) => <span key={branch.area} className="flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm" style={{ background: colors[i] }} />{branch.area}</span>)}
        </div>
        {peak > 0 ? <div className="mt-4 overflow-x-auto pb-1">
          <div className="grid min-w-[460px] grid-cols-[55px_minmax(0,1fr)] items-stretch gap-2" aria-label="Gráfico de barras agrupadas por sucursal y mes; importes exactos en la tabla contigua" role="img">
            <div className="flex h-64 flex-col justify-between text-right text-xs text-muted-foreground"><span>{axis(scale)}</span><span>{axis(scale / 2)}</span><span>{axis(0)}</span></div>
            <div className="min-w-0">
              <div className="relative grid h-64 grid-cols-12 items-end gap-1 border-b border-l bg-[#fbf8fa] px-1">
                <div aria-hidden="true" className="absolute inset-x-0 top-1/2 border-t border-dashed border-[#e4d8de]" />
                <div aria-hidden="true" className="absolute inset-x-0 top-0 border-t border-dashed border-[#e4d8de]" />
                {annual.months.map((month) => <div key={month.key} className="relative flex h-full items-end justify-center gap-[2px]">
                  {month.cells.map((cell, index) => <div key={cell.area} className="w-full max-w-4 rounded-t-sm" title={`${month.label} · ${cell.area}: ${cell.amount === null ? "Sin datos" : money(cell.amount)}`} style={{ height: `${Math.max(0, (cell.amount ?? 0) / scale * 100)}%`, background: colors[index] }} />)}
                </div>)}
              </div>
              <div className="grid grid-cols-12 gap-1 px-1 pt-2 text-center text-[10px] font-medium text-muted-foreground">{annual.months.map((month) => <span key={month.key}>{month.label}</span>)}</div>
            </div>
          </div>
        </div> : <p className="py-16 text-center text-sm text-muted-foreground">No hay importes para graficar.</p>}
        <p className="mt-4 text-xs text-muted-foreground">Total de sucursales: <b className="font-bold text-foreground">{money(annual.total)}</b></p>
      </div>
      <div className="min-w-0 overflow-hidden rounded-xl border">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-xs tabular-nums sm:text-sm">
            <thead>
              <tr className="bg-[#f3e6ec]">
                <th scope="col" className="border-b px-3 py-2 text-left font-black">Mes</th>
                {annual.branches.map((branch, index) => <th scope="col" key={branch.area} className="whitespace-nowrap border-b px-2 py-2 text-right font-black" style={{ color: colors[index] }}>{branch.area}</th>)}
                <th scope="col" className="whitespace-nowrap border-b px-3 py-2 text-right font-black">Total</th>
              </tr>
            </thead>
            <tbody>{annual.months.map((month, index) => <tr key={month.key} className={index % 2 ? "bg-[#fcfafb]" : "bg-white"}>
              <th scope="row" className="border-b px-3 py-1.5 text-left font-bold">{month.label}</th>
              {month.cells.map((cell) => <td key={cell.area} className={`whitespace-nowrap border-b px-2 py-1.5 text-right ${cell.amount === null ? "text-muted-foreground" : ""}`} title={cell.amount === null ? "Sin cierres cargados" : `${cell.days} jornadas cargadas`}>{money(cell.amount)}</td>)}
              <td className="whitespace-nowrap border-b px-3 py-1.5 text-right font-bold">{money(month.total)}</td>
            </tr>)}</tbody>
            <tfoot><tr className="bg-[#3b2931] font-black text-white">
              <th scope="row" className="px-3 py-3 text-left">TOTAL</th>
              {annual.branches.map((branch) => <td key={branch.area} className="whitespace-nowrap px-2 py-3 text-right">{money(branch.total)}</td>)}
              <td className="whitespace-nowrap px-3 py-3 text-right">{money(annual.total)}</td>
            </tr></tfoot>
          </table>
        </div>
      </div>
    </div>
    <p className="text-xs text-muted-foreground">— = sin cierres registrados; no equivale a $0. Los meses en curso muestran únicamente jornadas cargadas. {year === 2026 && "Centenario: gestión propia hasta el 26/11/2026; franquicia desde el 27/11/2026."}</p>
  </section>;
}
