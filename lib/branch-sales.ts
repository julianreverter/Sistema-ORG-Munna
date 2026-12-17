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
