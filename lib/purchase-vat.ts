type VatPurchase = {
  invoiceDate: string;
  tax: number;
  vat21: number;
  vat105: number;
};

const validMonth = /^(?:19\d{2}|[2-9]\d{3})-(?:0[1-9]|1[0-2])$/;

export function currentVatPeriod(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires", year: "numeric", month: "2-digit",
  }).formatToParts(now);
  return `${parts.find(part => part.type === "year")?.value}-${parts.find(part => part.type === "month")?.value}`;
}

export function vatPeriods(purchases: readonly VatPurchase[], current: string) {
  const months = new Set([current]);
  for (const purchase of purchases) {
    const month = purchase.invoiceDate.slice(0, 7);
    if (validMonth.test(month)) months.add(month);
  }
  return [...months].sort().reverse();
}

export function vatPeriodLabel(period: string) {
  const label = new Intl.DateTimeFormat("es-AR", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${period}-01T12:00:00Z`));
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function purchaseVatForPeriod<T extends VatPurchase>(purchases: readonly T[], period: string) {
  const rows = purchases.filter(row => row.invoiceDate.slice(0, 7) === period && row.tax !== 0)
    .sort((a, b) => b.invoiceDate.localeCompare(a.invoiceDate));
  const cents = (value: number) => Math.round(value * 100);
  let vat21 = 0, vat105 = 0, total = 0;
  for (const row of rows) {
    vat21 += cents(row.vat21);
    vat105 += cents(row.vat105);
    total += cents(row.tax);
  }
  return { rows, vat21: vat21 / 100, vat105: vat105 / 100, total: total / 100 };
}
