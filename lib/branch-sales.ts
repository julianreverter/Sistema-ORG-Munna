export const SALES_BRANCHES = [
  { area: "Av. de Mayo", kind: "Local propio" },
  { area: "Centenario", kind: "Franquicia" },
  { area: "Rojas", kind: "Franquicia" },
] as const;

type Sale = { area: string; saleDate: string; amount: number };

export function salesByBranch(rows: readonly Sale[], from: string, through: string) {
  return SALES_BRANCHES.map((branch) => {
    const daily = new Map<string, number>();
    for (const row of rows) {
      if (row.area !== branch.area || row.saleDate < from || row.saleDate > through) continue;
      daily.set(row.saleDate, (daily.get(row.saleDate) ?? 0) + Math.round(row.amount * 100));
    }
    const days = [...daily.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([date, cents]) => ({ date, amount: cents / 100 }));
    return { ...branch, days, total: days.length ? [...daily.values()].reduce((sum, cents) => sum + cents, 0) / 100 : null };
  });
}

const MONTH_LABELS = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"] as const;

export function annualSalesByBranch(rows: readonly Sale[], year: number) {
  const from = `${year}-01-01`;
  const through = `${year}-12-31`;
  const branches = salesByBranch(rows, from, through);
  const months = MONTH_LABELS.map((label, index) => {
    const key = `${year}-${String(index + 1).padStart(2, "0")}`;
    const cells = branches.map((branch) => {
      const days = branch.days.filter((day) => day.date.startsWith(key));
      const amount = days.length ? days.reduce((sum, day) => sum + Math.round(day.amount * 100), 0) / 100 : null;
      return { area: branch.area, amount, days: days.length };
    });
    const hasData = cells.some((cell) => cell.amount !== null);
    return { key, label, cells, total: hasData ? cells.reduce((sum, cell) => sum + Math.round((cell.amount ?? 0) * 100), 0) / 100 : null };
  });
  const total = branches.some((branch) => branch.total !== null)
    ? branches.reduce((sum, branch) => sum + Math.round((branch.total ?? 0) * 100), 0) / 100 : null;
  const latestDate = branches.flatMap((branch) => branch.days.slice(0, 1).map((day) => day.date)).sort().at(-1) ?? null;
  return { branches, months, total, latestDate };
}
