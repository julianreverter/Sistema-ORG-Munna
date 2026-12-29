import { parsePackageWeight, presentationQuantityError } from "@/lib/product-inputs";
import { stockRemovalError } from "@/lib/stock-removal";
import { productionPages } from "@/lib/production-pages";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getChatGPTUser } from "@/app/chatgpt-auth";

import { PRODUCTION_TEAM, PRODUCTION_LEAD_EMAIL } from "@/lib/production-team";
import {
  discountKeyForFamily,
  findProductFamily,
  normalizeProductFamilyDiscounts,
  type ProductFamilyDefinition,
} from "@/lib/product-families";

type Row = Record<string, any>;

async function context() {
  const user = await getChatGPTUser();
  if (!user) throw new Error("UNAUTHORIZED");
  const supabase = await createServerSupabaseClient();
  const { data: profile, error } = await supabase.from("profiles").select("*").eq("id", user.id).single();
  if (error || !profile?.active) throw new Error("INACTIVE_USER");
  return { user, profile, supabase };
}

const PAYROLL_PREFIX = "__MUNNA_PAYROLL_V1__:";
const payrollMeta = (notes: unknown) => {
  if (typeof notes !== "string" || !notes.startsWith(PAYROLL_PREFIX)) return null;
  try { return JSON.parse(notes.slice(PAYROLL_PREFIX.length)); } catch { return null; }
};
const expenseView = (r: Row) => {
  const meta = payrollMeta(r.notes);
  const labels: Record<string,string> = {servicios:"Servicios",alquileres:"Alquileres",sueldos:"Sueldos",mantenimiento:"Mantenimiento",administración:"Administración",administracion:"Administración",logística:"Logística",logistica:"Logística",impuestos:"Impuestos",inversiones:"Inversiones",otros:"Otros"};
  return {...r, expenseDate:r.expense_date, amount:Number(r.amount), category:labels[r.category] ?? String(r.category ?? "Otros"), notes:meta ? meta.notes : r.notes, employee:meta?.employee, payrollPeriod:meta?.period, paymentStatus:meta?.status};
};

const one = <T,>(value: T | T[] | null): T | null => Array.isArray(value) ? (value[0] ?? null) : value;
const n = (value: unknown) => Number(value ?? 0);
const today = () => new Date().toISOString().slice(0, 10);
const roundCurrency = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const COST_DESTINATIONS = new Set(["Fábrica", "Av. de Mayo"]);
const parseInvoiceMoney = (value: unknown) => {
  const cleaned = String(value ?? "").replace(/[^0-9,.-]/g, "");
  if (!cleaned) return 0;
  if (cleaned.includes(",")) return Number(cleaned.replaceAll(".", "").replace(",", ".")) || 0;
  const dots = cleaned.match(/\./g)?.length ?? 0;
  if (dots === 1 && /\.\d{1,2}$/.test(cleaned)) return Number(cleaned) || 0;
  return Number(cleaned.replaceAll(".", "")) || 0;
};
const materialNameKey = (value: unknown) => String(value ?? "").trim().toLocaleLowerCase("es-AR");
const PURCHASE_ALLOCATIONS_PREFIX = "__MUNNA_ALLOCATIONS__:";
const COST_CATALOG_PREFIX = "__MUNNA_CATALOG__:";
const catalogDescription = (kind: string, category: string, name: string) => COST_CATALOG_PREFIX + JSON.stringify({
  kind,
  category,
  catalogName: materialNameKey(name),
});
const catalogMeta = (row: Row) => {
  const raw = String(row.supplier_description ?? "");
  if (!raw.startsWith(COST_CATALOG_PREFIX)) return { kind: "material", category: "Materia prima" };
  try {
    const parsed = JSON.parse(raw.slice(COST_CATALOG_PREFIX.length));
    const kind = ["material", "service", "expense"].includes(String(parsed.kind)) ? String(parsed.kind) : "expense";
    return { kind, category: kind === "material" ? "Materia prima" : expenseCategory(parsed.category) };
  } catch {
    return { kind: "material", category: "Materia prima" };
  }
};
const decodePurchaseMeta = (value: unknown): { allocations: Row[]; dueDate: string | null; documentType?: "credit_note" | "invoice" } => {
  const raw = String(value ?? "");
  if (!raw.startsWith(PURCHASE_ALLOCATIONS_PREFIX)) return { allocations: [], dueDate: null };
  try {
    const parsed = JSON.parse(raw.slice(PURCHASE_ALLOCATIONS_PREFIX.length));
    if (Array.isArray(parsed)) return { allocations: parsed, dueDate: null };
    return {
      documentType: parsed?.documentType === "credit_note" ? "credit_note" : "invoice",
      allocations: Array.isArray(parsed?.allocations) ? parsed.allocations : [],
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed?.dueDate ?? "")) ? String(parsed.dueDate) : null,
    };
  } catch {
    return { allocations: [], dueDate: null };
  }
};
const decodePurchaseAllocations = (value: unknown): Row[] => decodePurchaseMeta(value).allocations;
const expenseCategory = (value: unknown) => {
  const normalized = String(value ?? "Otros").trim().toLocaleLowerCase("es-AR");
  const allowed: Record<string, string> = { packaging: "Packaging", servicios: "Servicios", alquileres: "Alquileres", sueldos: "Sueldos", mantenimiento: "Mantenimiento", administración: "Administración", administracion: "Administración", inversiones: "Inversiones", logística: "Logística", logistica: "Logística", impuestos: "Impuestos", otros: "Otros" };
  return allowed[normalized] ?? (String(value ?? "").trim() || "Otros");
};

// Formula links remain live: costs are resolved from current ingredients on each read.
const missingRecipeSchema = (error: Row | null) => ["42P01", "PGRST205"].includes(String(error?.code));
async function recipeLinks(supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>) {
  const result = await supabase.from("recipe_formula_items").select("recipe_id,component_recipe_id,quantity_kg");
  if (result.error && !missingRecipeSchema(result.error)) throw result.error;
  return { links: (result.data ?? []) as Row[], available: !result.error };
}
function recipeCalculator(recipes: Row[], links: Row[], materialByName = new Map<string, Row>()) {
  const byId = new Map(recipes.map((r) => [n(r.id), r]));
  const memo = new Map<number, { items: Row[]; perKg: number }>();
  const visiting = new Set<number>();
  const calculate = (id: number): { items: Row[]; perKg: number } => {
    const cached = memo.get(id);
    if (cached) return cached;
    const recipe = byId.get(id);
    if (!recipe) throw new Error("Una fórmula base ya no está disponible.");
    if (visiting.has(id)) throw new Error("Las fórmulas no pueden incluirse entre sí formando un círculo.");
    visiting.add(id);
    const yieldKg = n(recipe.yield_kg) > 0 ? n(recipe.yield_kg) : 1;
    const items: Row[] = (recipe.recipe_items ?? []).map((item: Row) => {
      const linked = one(item.purchased_products) as Row | null;
      const material = materialByName.get(materialNameKey(linked?.master_name)) ?? linked;
      const quantityKg = n(item.quantity_kg) / yieldKg;
      const unitCost = n(material?.last_final_cost_per_unit);
      return { id: item.id, materialId: material?.id ?? item.purchased_product_id, materialName: material?.master_name ?? "", quantityKg, unitCost, lineCost: quantityKg * unitCost };
    });
    for (const link of links.filter((item) => n(item.recipe_id) === id)) {
      const recipeId = n(link.component_recipe_id);
      const unitCost = calculate(recipeId).perKg;
      const quantityKg = n(link.quantity_kg) / yieldKg;
      items.push({ recipeId, materialId: null, materialName: byId.get(recipeId)?.name ?? "", quantityKg, unitCost, lineCost: quantityKg * unitCost });
    }
    const result = { items, perKg: items.reduce((sum, item) => sum + n(item.lineCost), 0) };
    visiting.delete(id);
    memo.set(id, result);
    return result;
  };
  return calculate;
}

async function refreshMaterialCosts(supabase: any, requestedNames: string[] = []) {
  const [purchaseResult, itemResult, materialResult] = await Promise.all([
    supabase.from("purchases").select("id,invoice_date,cost_center").order("invoice_date", { ascending: false }).order("id", { ascending: false }).limit(5000),
    supabase.from("purchase_items").select("id,purchase_id,purchased_product_id,net_package_price,final_cost_per_unit").order("id", { ascending: true }).limit(20000),
    supabase.from("purchased_products").select("id,master_name").limit(10000),
  ]);
  const firstError = [purchaseResult, itemResult, materialResult].find((result) => result.error)?.error;
  if (firstError) throw firstError;

  const materialNameById = new Map<number, string>((materialResult.data ?? []).map((row: Row) => [n(row.id), String(row.master_name)] as [number, string]));
  const itemsByPurchase = new Map<number, Row[]>();
  for (const item of (itemResult.data ?? []) as Row[]) {
    const purchaseId = n(item.purchase_id);
    itemsByPurchase.set(purchaseId, [...(itemsByPurchase.get(purchaseId) ?? []), item]);
  }

  const requestedKeys = new Set(requestedNames.map(materialNameKey));
  const latestByName = new Map<string, Row>();
  for (const purchase of (purchaseResult.data ?? []) as Row[]) {
    if (decodePurchaseMeta(purchase.cost_center).documentType === "credit_note") continue;
    const items = itemsByPurchase.get(n(purchase.id)) ?? [];
    const allocations = decodePurchaseAllocations(purchase.cost_center);
    items.forEach((item, index) => {
      const name = materialNameById.get(n(item.purchased_product_id)) ?? "";
      const key = materialNameKey(name);
      if (!key || (requestedKeys.size && !requestedKeys.has(key)) || String(name).startsWith("__GASTO__")) return;
      const allocation = allocations[index];
      const kind = allocation?.kind ?? "material";
      if (kind !== "material" || latestByName.has(key)) return;
      latestByName.set(key, { ...item, name, invoiceDate: purchase.invoice_date });
    });
  }

  const namesToRefresh = requestedKeys.size
    ? Array.from(new Set((materialResult.data ?? []).map((row: Row) => String(row.master_name)).filter((name: string) => requestedKeys.has(materialNameKey(name)))))
    : Array.from(new Set((materialResult.data ?? []).map((row: Row) => String(row.master_name)).filter((name: string) => !name.startsWith("__GASTO__"))));
  for (const name of namesToRefresh) {
    const latest = latestByName.get(materialNameKey(name));
    const update = await supabase.from("purchased_products").update({
      last_net_package_cost: latest ? n(latest.net_package_price) : null,
      last_final_cost_per_unit: latest ? n(latest.final_cost_per_unit) : null,
      last_purchase_at: latest ? String(latest.invoiceDate) : null,
    }).eq("master_name", name);
    if (update.error) throw update.error;
  }
}

function productionRow(row: Row) {
  const product = one(row.products) as Row | null;
  const dispatchItems = Array.isArray(row.dispatch_items) ? row.dispatch_items : row.dispatch_items ? [row.dispatch_items] : [];
  const item = dispatchItems.filter((entry: Row) => !entry.returned_at).sort((a: Row, b: Row) => n(b.id) - n(a.id))[0] as Row | undefined;
  const dispatch = item ? one(item.dispatches) as Row | null : null;
  const client = dispatch ? one(dispatch.clients) as Row | null : null;
  return {
    id: row.id,
    uniqueCode: row.unique_code,
    productCode: product?.code ?? "",
    productName: product?.name ?? "",
    presentation: product?.presentation ?? "",
    container: product?.container ?? "",
    weightKg: row.weight_kg == null ? null : n(row.weight_kg),
    units: row.units,
    responsible: row.elaborated_by || row.responsible?.display_name || "",
    family: product?.family ?? "",
    basePriceSnapshot: n(row.base_price_snapshot),
    costPerKgSnapshot: row.cost_per_kg_snapshot == null ? null : n(row.cost_per_kg_snapshot),
    deletedAt: row.deleted_at,
    deletedByName: row.deleted_by_name,
    deletionReason: row.deletion_reason,
    deletionComment: row.deletion_comment,
    status: row.status,
    lot: row.lot,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    producedAt: row.created_at,
    dispatchedAt: row.dispatched_at,
    remittanceNumber: dispatch?.remittance_number ?? null,
    clientName: client?.name ?? null,
  };
}

function dispatchRow(row: Row) {
  const client = one(row.clients) as Row | null;
  const items = Array.isArray(row.dispatch_items) ? row.dispatch_items : [];
  return {
    id: row.id, remittanceNumber: row.remittance_number, clientId: row.client_id,
    clientName: client?.name ?? "", totalKg: n(row.total_kg), subtotal: n(row.subtotal),
    discountTotal: n(row.discount_total), total: n(row.total), status: row.status,
    createdAt: row.created_at,
    items: items.map((item: Row) => {
      const unit = one(item.production_units) as Row | null;
      const product = unit ? one(unit.products) as Row | null : null;
      return {
        returnedAt: item.returned_at ?? null,
        returnReceipt: one(item.customer_returns),
        uniqueCode: unit?.unique_code ?? "",
        productCode: product?.code ?? "",
        productName: product?.name ?? "",
        presentation: product?.presentation ?? "",
        container: product?.container ?? "",
        family: product?.family ?? "",
        weightKg: item.weight_kg == null ? null : n(item.weight_kg),
        units: item.units == null ? null : n(item.units),
        unitPrice: n(item.unit_price),
        discountPct: n(item.discount_pct),
        lineTotal: n(item.line_total),
      };
    }),
  };
}

function productFamilyRow(row: Row): ProductFamilyDefinition {
  return {
    id: n(row.id),
    value: String(row.name ?? ""),
    label: String(row.label ?? row.name ?? ""),
    discountKey: String(row.discount_key ?? ""),
    requiresPackageWeight: row.requires_package_weight === true,
    unitType: String(row.unit_type ?? "unidad") === "kg" ? "kg" : "unidad",
  };
}

async function loadProductFamilies(supabase: Row, activeOnly = true): Promise<ProductFamilyDefinition[]> {
  let query = supabase.from("product_families").select("id,name,label,discount_key,requires_package_weight,unit_type,active").order("id");
  if (activeOnly) query = query.eq("active", true);
  const result = await query;
  if (result.error) throw result.error;
  return (result.data ?? []).map(productFamilyRow);
}

const normalizedFamilyName = (value: unknown) => String(value ?? "")
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .trim()
  .toLocaleLowerCase("es-AR");

const familyDiscountKey = (value: unknown) => {
  const slug = normalizedFamilyName(value)
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug && /^[a-z]/.test(slug) ? slug : slug ? `familia_${slug}` : "";
};

function clientRow(row: Row, families: ProductFamilyDefinition[]) {
  return {
    id: n(row.id),
    name: String(row.name ?? ""),
    kind: String(row.kind ?? "Cliente"),
    discounts: normalizeProductFamilyDiscounts(row.discounts, families),
    returnable: row.returnable !== false,
    billingWeight: String(row.billing_weight ?? "Neto") === "Bruto" ? "Bruto" : "Neto",
    active: row.active !== false,
  };
}

export async function GET() {
  try {
    const { profile, supabase } = await context();
    const productionSelect = "*, products(code,name,family,presentation,container), responsible:profiles!production_units_responsible_id_fkey(display_name), dispatch_items(id,returned_at,dispatches(remittance_number,clients(name)))";
    const [unitsResult, dispatchResult, customerPaymentsResult, adjustmentsResult, expensesResult, salesResult, purchasesResult, staffResult, materialsResult, suppliersResult, supplierPaymentsResult, supplierAdjustmentsResult, recipesResult, productsResult, clientsResult, productFamiliesResult] = await Promise.all([
      productionPages((before) => {
        const page = supabase.from("production_units").select(productionSelect).order("id", { ascending: false }).limit(1000);
        return before === undefined ? page : page.lt("id", before);
      }),
      supabase.from("dispatches").select("*, clients(name), dispatch_items(*, customer_returns(id,amount,reason,comment,received_by,created_at), production_units(unique_code,weight_kg,units,products(code,name,family,presentation,container)))").order("id", { ascending: false }).limit(5000),
      supabase.from("customer_payments").select("*, clients(name)").order("id", { ascending: false }).limit(500),
      supabase.from("customer_account_adjustments").select("*, clients(name)").order("id", { ascending: false }).limit(500),
      supabase.from("operating_expenses").select("*").order("id", { ascending: false }).limit(5000),
      productionPages((before) => {
        const page = supabase.from("local_sales").select("*").order("id", { ascending: false }).limit(1000);
        return before === undefined ? page : page.lt("id", before);
      }, "ventas por sucursal"),
      productionPages((before) => {
        const page = supabase.from("purchases").select("*, suppliers(name), purchase_items(id,quantity,net_package_price,vat_rate,vat_amount,line_total,final_cost_per_unit,purchased_product_id,purchased_products(master_name,supplier_description))").order("id", { ascending: false }).limit(1000);
        return before === undefined ? page : page.lt("id", before);
      }, "comprobantes"),
      supabase.from("profiles").select("*").order("display_name"),
      supabase.from("purchased_products").select("*, suppliers(id,name)").eq("active", true).order("master_name"),
      supabase.from("suppliers").select("id,name,tax_mode,category,active").eq("active", true).neq("name", "Catálogo interno").order("name"),
      supabase.from("supplier_payments").select("*, suppliers(name)").order("id", { ascending: false }).limit(5000),
      supabase.from("supplier_account_adjustments").select("id,supplier_id,movement_date,concept,signed_amount").order("movement_date").order("created_at"),
      supabase.from("recipes").select("*, products(code,name,family,presentation,container,unit_type,tare_kg), recipe_items(id,purchased_product_id,quantity_kg,purchased_products(master_name,last_final_cost_per_unit,cost_unit))").eq("active", true).order("name"),
      supabase.from("products").select("code,name,family,presentation,container,unit_type,tare_kg,base_price,ingredients,expiry_days,active").order("name"),
      supabase.from("clients").select("id,name,kind,discounts,returnable,billing_weight,active").eq("active", true).order("name"),
      supabase.from("product_families").select("id,name,label,discount_key,requires_package_weight,unit_type,active").eq("active", true).order("id"),
    ]);
    const firstError = [unitsResult, dispatchResult, customerPaymentsResult, adjustmentsResult, expensesResult, salesResult, purchasesResult, staffResult, materialsResult, suppliersResult, supplierPaymentsResult, supplierAdjustmentsResult, recipesResult, productsResult, clientsResult, productFamiliesResult].find((r) => r.error)?.error;
    if (firstError) throw firstError;

    const categoriesResult = await supabase.from("expense_categories").select("key,name").order("name");
    if (categoriesResult.error) throw categoriesResult.error;
    const allUnits = (unitsResult.data ?? []).map(productionRow);
    const allDispatches = (dispatchResult.data ?? []).map(dispatchRow);
    const productFamilyRows = (productFamiliesResult.data ?? []).map(productFamilyRow);
    const canSeeFinancials = profile.role === "administracion";
    const canSeeCosts = canSeeFinancials;
    const lastNumeric = allUnits.map((u) => Number(u.uniqueCode)).filter(Number.isFinite).reduce((max, code) => Math.max(max, code), 4529);
    const role = profile.role === "maestro_heladero" ? "produccion" : profile.role === "jefe_produccion" ? "encargado" : "administracion";

    const normalizeMaterialName = (value: unknown) => String(value ?? "").trim().toLocaleLowerCase("es-AR");
    const materialByName = new Map<string, Row>();
    for (const material of (materialsResult.data ?? []) as Row[]) {
      if (String(material.master_name ?? "").startsWith("__GASTO__")) continue;
      const key = normalizeMaterialName(material.master_name);
      const current = materialByName.get(key);
      const currentDate = String(current?.last_purchase_at ?? "");
      const candidateDate = String(material.last_purchase_at ?? "");
      if (!current || candidateDate > currentDate || (candidateDate === currentDate && n(material.id) < n(current.id))) {
        materialByName.set(key, material);
      }
    }

    // Resolve historical purchases too: older cached costs excluded branch purchases.
    const latestMaterialNames = new Set<string>();
    const datedPurchases = [...(purchasesResult.data ?? [])].sort((a: Row, b: Row) =>
      String(b.invoice_date).localeCompare(String(a.invoice_date)) || n(b.id) - n(a.id));
    for (const purchase of datedPurchases) {
      if (decodePurchaseMeta(purchase.cost_center).documentType === "credit_note") continue;
      const allocations = decodePurchaseAllocations(purchase.cost_center);
      const items = [...(purchase.purchase_items ?? [])].sort((a: Row, b: Row) => n(a.id) - n(b.id));
      items.forEach((item: Row, index: number) => {
        if ((allocations[index]?.kind ?? "material") !== "material") return;
        const linked = one(item.purchased_products) as Row | null;
        const key = materialNameKey(linked?.master_name);
        const material = materialByName.get(key);
        if (!material || latestMaterialNames.has(key)) return;
        latestMaterialNames.add(key);
        material.last_purchase_at = purchase.invoice_date;
        material.last_net_package_cost = n(item.net_package_price);
        material.last_final_cost_per_unit = n(item.final_cost_per_unit);
      });
    }
    const materialRows = Array.from(materialByName.values()).sort((a, b) => String(a.master_name).localeCompare(String(b.master_name), "es"));

    const purchaseRows = (purchasesResult.data ?? []).map((r: Row) => {
      const items = Array.isArray(r.purchase_items) ? r.purchase_items : [];
      const vat21 = items.filter((item: Row) => n(item.vat_rate) === 21).reduce((sum: number, item: Row) => sum + n(item.vat_amount), 0);
      const vat105 = items.filter((item: Row) => n(item.vat_rate) === 10.5).reduce((sum: number, item: Row) => sum + n(item.vat_amount), 0);
      const purchaseMeta = decodePurchaseMeta(r.cost_center);
      const allocations = purchaseMeta.allocations.map((allocation) => ({
        kind: ["material", "service", "expense"].includes(String(allocation.kind)) ? String(allocation.kind) : "expense",
        category: String(allocation.category ?? "Otros"),
        center: String(allocation.center ?? "Fábrica"),
        description: String(allocation.description ?? "Sin detalle"),
        gross: n(allocation.gross),
      }));
      const orderedItems = [...items].sort((a: Row, b: Row) => n(a.id) - n(b.id));
      const lines = orderedItems.map((item: Row, index: number) => {
        const allocation = allocations[index];
        const purchasedProduct = one(item.purchased_products) as Row | null;
        const vatRate = n(item.vat_rate);
        return {
          id: n(item.id),
          product: allocation?.description ?? purchasedProduct?.master_name ?? purchasedProduct?.supplier_description ?? "Sin detalle",
          quantity: n(item.quantity),
          unitNet: n(item.net_package_price),
          vatRate,
          vatAmount: n(item.vat_amount),
          total: n(item.line_total),
          finalCostPerUnit: n(item.final_cost_per_unit),
          kind: allocation?.kind ?? "material",
          category: allocation?.category ?? "Materia prima",
          center: allocation?.center ?? String(r.cost_center ?? "Fábrica"),
          priceMode: vatRate > 0 ? "excluded" : "black",
        };
      });
      const centers = Array.from(new Set(allocations.map((allocation) => allocation.center)));
      const displayCenter = allocations.length ? centers.length === 1 ? centers[0] : "Mixto" : String(r.cost_center ?? "Fábrica");
      return {
        id: r.id,
        supplierId: r.supplier_id,
        supplierName: one(r.suppliers)?.name ?? "",
        supplier: one(r.suppliers)?.name ?? "",
        invoiceNumber: r.invoice_number,
        invoice: r.invoice_number,
        invoiceDate: r.invoice_date,
        documentType: purchaseMeta.documentType ?? "invoice",
        dueDate: purchaseMeta.dueDate,
        dueDateDisplay: purchaseMeta.dueDate ? new Date(`${purchaseMeta.dueDate}T12:00:00`).toLocaleDateString("es-AR") : "Sin vencimiento",
        date: new Date(`${r.invoice_date}T12:00:00`).toLocaleDateString("es-AR"),
        costCenter: displayCenter,
        center: displayCenter,
        allocations,
        lines,
        paymentStatus: r.payment_status,
        status: purchaseMeta.documentType === "credit_note" ? "Nota de crédito" : r.payment_status === "cuenta_corriente" ? "Cuenta corriente" : "Pagado",
        netTotal: n(r.net_total),
        net: n(r.net_total),
        vatTotal: n(r.vat_total),
        vat21,
        vat105,
        tax: n(r.vat_total),
        grossTotal: n(r.gross_total),
        total: n(r.gross_total),
        detail: allocations.length ? `${allocations.length} ${allocations.length === 1 ? "renglón" : "renglones"}` : `${items.length} ${items.length === 1 ? "producto" : "productos"}`,
        createdAt: r.created_at,
      };
    });
    const supplierPaymentRows = (supplierPaymentsResult.data ?? []).map((r: Row) => ({
      id: r.id,
      supplierId: r.supplier_id,
      supplier: one(r.suppliers)?.name ?? "",
      paymentDate: r.payment_date,
      date: new Date(`${r.payment_date}T12:00:00`).toLocaleDateString("es-AR"),
      amount: n(r.amount),
      method: r.method,
      reference: r.reference ?? "Sin referencia",
      note: r.notes ?? "Pago a cuenta",
      createdAt: r.created_at,
    }));
    const supplierAdjustments = (supplierAdjustmentsResult.data ?? []).map((row: Row) => ({
      id: row.id, supplierId: row.supplier_id, movementDate: row.movement_date,
      concept: row.concept, amount: n(row.signed_amount),
    }));
    const supplierRows = (suppliersResult.data ?? []).map((r: Row) => {
      const supplierPurchases = purchaseRows.filter((purchase: Row) => n(purchase.supplierId) === n(r.id));
      const supplierPayments = supplierPaymentRows.filter((payment: Row) => n(payment.supplierId) === n(r.id));
      const invoiced = supplierPurchases.filter((purchase: Row) => purchase.paymentStatus === "cuenta_corriente").reduce((sum: number, purchase: Row) => sum + n(purchase.grossTotal), 0);
      const paid = supplierPayments.reduce((sum: number, payment: Row) => sum + n(payment.amount), 0);
      const lastPurchase = supplierPurchases[0];
      return {
        id: r.id,
        name: r.name,
        taxMode: r.tax_mode === "con_iva" ? "Con IVA" : r.tax_mode === "sin_iva" ? "Sin IVA" : "Revisar",
        category: r.category ?? "",
        active: r.active,
        debt: roundCurrency(invoiced - paid + supplierAdjustments.filter((row) => n(row.supplierId) === n(r.id)).reduce((sum, row) => sum + row.amount, 0)),
        invoices: `${supplierPurchases.filter((purchase: Row) => purchase.documentType !== "credit_note").length} facturas · ${supplierPurchases.filter((purchase: Row) => purchase.documentType === "credit_note").length} notas de crédito`,
        date: lastPurchase?.date ?? "Sin compras",
      };
    });
    const formulaLinks = await recipeLinks(supabase);
    const calculateRecipe = recipeCalculator(recipesResult.data ?? [], formulaLinks.links, materialByName);
    const formulaRows = (recipesResult.data ?? []).map((r: Row) => {
      const product = one(r.products) as Row | null;
      const { items: normalizedItems, perKg: costPerKg } = calculateRecipe(n(r.id));
      const inputQuantityKg = normalizedItems.reduce((sum: number, item: Row) => sum + n(item.quantityKg), 0);
      const wasteKg = Math.max(0, inputQuantityKg - 1);
      return {
        id: r.id,
        productCode: product?.code ?? "",
        productName: product?.name ?? r.name,
        name: r.name,
        yieldKg: 1,
        batch: "1 kg",
        ingredients: normalizedItems.length,
        recipe: costPerKg,
        perKg: costPerKg,
        inputQuantityKg,
        wasteKg,
        yieldPercent: inputQuantityKg > 0 ? 100 / inputQuantityKg : 0,
        hasWaste: Math.round(inputQuantityKg * 10000) > 10000,
        packageWeightKg: n(product?.tare_kg),
        presentationCost: n(product?.tare_kg) > 0 ? costPerKg * n(product?.tare_kg) : null,
        updated: new Date(r.updated_at ?? r.created_at).toLocaleDateString("es-AR"),
        items: normalizedItems,
      };
    });

    const visibleUnits = canSeeCosts
      ? allUnits
      : allUnits.map((unit) => {
          const visible = { ...unit } as Row;
          delete visible.costPerKgSnapshot;
          return visible;
        });

    return Response.json({
      stock: visibleUnits.filter((u) => u.status === "stock"),
      productionHistory: visibleUnits,
      recentDispatches: profile.role === "maestro_heladero" ? [] : allDispatches.slice(0, 50),
      remittances: profile.role === "maestro_heladero" ? [] : allDispatches.slice(0, 500),
      customerPayments: canSeeFinancials ? (customerPaymentsResult.data ?? []).map((r: Row) => ({ ...r, clientId: r.client_id, clientName: one(r.clients)?.name, paymentDate: r.payment_date, createdAt: r.created_at })) : [],
      customerAdjustments: canSeeFinancials ? (adjustmentsResult.data ?? []).map((r: Row) => ({ ...r, clientId: r.client_id, clientName: one(r.clients)?.name, movementDate: r.movement_date, movementType: r.movement_type, signedAmount: n(r.signed_amount), createdAt: r.created_at })) : [],
      expenseCategories: canSeeFinancials ? categoriesResult.data : [],
      operatingExpenses: canSeeFinancials ? (expensesResult.data ?? []).map((r: Row) => {
        const labels: Record<string, string> = { servicios: "Servicios", alquileres: "Alquileres", sueldos: "Sueldos", mantenimiento: "Mantenimiento", inversiones: "Inversiones", otros: "Otros" };
        return { ...expenseView(r), createdAt: r.created_at };
      }) : [],
      localSales: canSeeFinancials ? (salesResult.data ?? []).map((r: Row) => ({ ...r, saleDate: r.sale_date, createdAt: r.created_at, amount: n(r.amount) })) : [],
      purchases: canSeeFinancials ? purchaseRows : [],
      supplierAdjustments: canSeeFinancials ? supplierAdjustments : [],
      supplierPayments: canSeeFinancials ? supplierPaymentRows : [],
      rawMaterials: canSeeCosts ? materialRows.map((r: Row) => {
        const unit = String(r.cost_unit ?? "kg");
        const content = n(r.content_per_package);
        const cost = n(r.last_final_cost_per_unit);
        const meta = catalogMeta(r);
        return {
          id: r.id,
          name: r.master_name,
          kind: meta.kind,
          category: meta.category,
          unit,
          contentPerPackage: content,
          pack: `${content.toLocaleString("es-AR", { maximumFractionDigits: 3 })} ${unit}`,
          vat: n(r.vat_rate),
          cost,
          previous: cost,
          date: r.last_purchase_at ? new Date(`${r.last_purchase_at}T12:00:00`).toLocaleDateString("es-AR") : "Sin compras",
          active: r.active,
        };
      }) : [],
      suppliers: canSeeFinancials ? supplierRows : [],
      formulas: canSeeCosts ? formulaRows : [],
      formulaReferencesAvailable: formulaLinks.available,
      clients: (clientsResult.data ?? []).map((row: Row) => clientRow(row, productFamilyRows)),
      productFamilies: productFamilyRows,
      productProfiles: (productsResult.data ?? []).map((r: Row) => ({
        code: String(r.code),
        name: String(r.name),
        family: String(r.family),
        presentation: String(r.presentation),
        container: String(r.container),
        unitType: String(r.unit_type),
        packageWeightKg: n(r.tare_kg),
        price: n(r.base_price),
        ingredients: String(r.ingredients ?? ""),
        expiryDays: n(r.expiry_days),
        active: r.active !== false,
      })),
      financialDispatches: canSeeFinancials ? allDispatches : [],
      staff: (staffResult.data ?? []).map((r: Row) => ({ id: r.id, email: r.email, displayName: r.display_name, role: r.role === "maestro_heladero" ? "produccion" : r.role === "jefe_produccion" ? "encargado" : "administracion", active: r.active })),
      currentUser: { id: profile.id, email: profile.email, displayName: profile.display_name, role, active: profile.active },
      nextUniqueCode: String(lastNumeric + 1).padStart(6, "0"), mode: "supabase",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : typeof (error as Row)?.message === "string" ? String((error as Row).message) : "Error inesperado";
    const unauthorized = message === "UNAUTHORIZED" || message === "INACTIVE_USER";
    return Response.json({ error: unauthorized ? "Iniciá sesión para usar el sistema." : message }, { status: unauthorized ? 401 : 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { user, profile, supabase } = await context();
    const payload = await request.json() as Row;
    const financial = ["save-expense-category","register-customer-return","register-credit-note", "register-purchase", "update-purchase", "delete-purchase", "mark-purchase-paid", "register-raw-material", "update-raw-material", "archive-raw-material", "save-supplier", "update-supplier", "archive-supplier", "register-supplier-adjustment", "register-supplier-payment", "save-recipe", "save-product-profile", "archive-product", "save-client", "save-product-family", "archive-product-family", "register-customer-payment", "register-customer-adjustment", "register-expense", "pay-expense", "register-local-sale", "save-staff"];
    if (financial.includes(String(payload.action)) && profile.role !== "administracion") return Response.json({ error: "No tenés permiso para esta operación." }, { status: 403 });

    if (payload.action === "save-expense-category") {
      const name = String(payload.name ?? "").trim().replace(/\s+/g, " ");
      const key = payload.key ? String(payload.key).trim() : expenseCategory(name);
      if (!name || name.length > 80 || !key || key.length > 80 || ["material", "Materia prima"].includes(key) || name.toLocaleLowerCase("es-AR") === "materia prima") return Response.json({error:"Ingresá un nombre de hasta 80 caracteres distinto de Materia prima."},{status:400});
      const result = payload.key
        ? await supabase.from("expense_categories").update({name}).eq("key",key).select().maybeSingle()
        : await supabase.from("expense_categories").insert({key,name}).select().single();
      if (result.error) throw result.error;
      if (!result.data) return Response.json({error:"La categoría ya no existe."},{status:404});
      return Response.json({category:result.data});
    }

    if (payload.action === "remove-stock") {
      const code = String(payload.uniqueCode ?? "").trim();
      const comment = typeof payload.comment === "string" ? payload.comment.trim() : "";
      const validation = stockRemovalError(payload.reason, payload.comment);
      if (!code || validation) return Response.json({ error: validation ?? "Falta el código de la unidad." }, { status: 400 });
      const saved = await supabase.from("production_units").update({ status: "baja", deletion_reason: payload.reason, deletion_comment: comment })
        .eq("unique_code", code).eq("status", "stock")
        .select("*, products(code,name,family,presentation,container), responsible:profiles!production_units_responsible_id_fkey(display_name)").maybeSingle();
      if (saved.error) return Response.json({ error: saved.error.message }, { status: 409 });
      if (!saved.data) return Response.json({ error: "La unidad ya fue eliminada, despachada o no está disponible. Actualizá el stock." }, { status: 409 });
      const unit = productionRow(saved.data);
      if (profile.role !== "administracion") delete (unit as Row).costPerKgSnapshot;
      return Response.json({ unit });
    }

    if (payload.action === "register-customer-return") {
      const dispatchId = Number(payload.dispatchId);
      const code = String(payload.uniqueCode ?? "").trim();
      if (!Number.isSafeInteger(dispatchId) || dispatchId <= 0 || !code || payload.receivedComplete !== true) return Response.json({ error: "Seleccioná el remito y confirmá que recibiste la unidad completa y apta para volver a cámara." }, { status: 400 });
      const result = await supabase.rpc("register_customer_return", { p_dispatch_id: dispatchId, p_code: code, p_reason: String(payload.reason ?? ""), p_comment: String(payload.comment ?? "") });
      if (result.error) return Response.json({ error: result.error.message }, { status: 409 });
      return Response.json({ receipt: result.data }, { status: 201 });
    }

    if (payload.action === "register-production") {
      const record = payload.record as Row;
      if (payload.labelProtocol !== 2) return Response.json({ error: "Actualizá esta pantalla con Ctrl + F5 antes de registrar e imprimir. Cambió la asignación de códigos para evitar etiquetas duplicadas." }, { status: 409 });
      if (!record?.productCode || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(record.registrationId ?? ""))) return Response.json({ error: "Faltan datos de producción. Recargá la página." }, { status: 400 });
      const elaboratedBy = String(record.responsible ?? "").trim();
      const teamMember = PRODUCTION_TEAM.some((name) => name === elaboratedBy);
      const profilesResult = await supabase.from("profiles").select("id,email,display_name").eq("active", true);
      if (profilesResult.error) throw profilesResult.error;
      const activeProfiles = profilesResult.data ?? [];
      if (!elaboratedBy || (!teamMember && !activeProfiles.some((person: Row) => person.display_name === elaboratedBy))) {
        return Response.json({ error: "Seleccioná quién elaboró la unidad." }, { status: 400 });
      }
      const productionLead = teamMember ? activeProfiles.find((person: Row) => person.email?.toLowerCase() === PRODUCTION_LEAD_EMAIL) : null;
      if (teamMember && !productionLead) return Response.json({ error: "La responsable de producción no está activa." }, { status: 409 });
      const productResult = await supabase.from("products").select("id,active").eq("code", String(record.productCode)).maybeSingle();
      if (productResult.error) throw productResult.error;
      const product = productResult.data;
      if (!product || product.active === false) {
        return Response.json({ error: "El producto no está habilitado en el maestro. Pedile a Administración que lo revise y actualizá la página antes de registrar la producción." }, { status: 409 });
      }

      const [recipeResult, linksResult, materialResult] = await Promise.all([
        supabase.from("recipes").select("id,product_id,yield_kg,recipe_items(purchased_product_id,quantity_kg,purchased_products(master_name,last_final_cost_per_unit))").eq("active", true),
        recipeLinks(supabase),
        supabase.from("purchased_products").select("id,master_name,last_final_cost_per_unit,last_purchase_at").eq("active", true),
      ]);
      if (recipeResult.error) throw recipeResult.error;
      if (materialResult.error) throw materialResult.error;
      const currentMaterials = new Map<string, Row>();
      for (const material of (materialResult.data ?? []) as Row[]) {
        const key = materialNameKey(material.master_name);
        const current = currentMaterials.get(key);
        if (!current || String(material.last_purchase_at ?? "") > String(current.last_purchase_at ?? "") || (String(material.last_purchase_at ?? "") === String(current.last_purchase_at ?? "") && n(material.id) < n(current.id))) currentMaterials.set(key, material);
      }
      const recipe = (recipeResult.data ?? []).find((row: Row) => n(row.product_id) === n(product.id));
      const costPerKgSnapshot = recipe ? recipeCalculator(recipeResult.data ?? [], linksResult.links, currentMaterials)(n(recipe.id)).perKg : null;

      let saved = await supabase.from("production_units").insert({
        registration_id: record.registrationId, product_id: product.id, weight_kg: record.weight == null ? null : n(record.weight),
        units: record.units == null ? null : n(record.units), responsible_id: productionLead?.id ?? user.id, elaborated_by: elaboratedBy, created_by: user.id,
        base_price_snapshot: n(record.price), cost_per_kg_snapshot: costPerKgSnapshot, lot: record.lot || null, expires_at: record.expiresAt || null,
      }).select("id,status,created_at,unique_code,product_id,weight_kg,units,elaborated_by,created_by").single();
      if (saved.error?.code === "23505") {
        const existing = await supabase.from("production_units").select("id,status,created_at,unique_code,product_id,weight_kg,units,elaborated_by,created_by").eq("registration_id", String(record.registrationId)).maybeSingle();
        if (existing.error) throw existing.error;
        if (existing.data && existing.data.status !== "stock") return Response.json({ error: "Esta producción ya está registrada como #" + existing.data.unique_code + " y ya no está en stock. Revisá el histórico; no vuelvas a registrarla." }, { status: 409 });
        if (existing.data && existing.data.created_by === user.id && n(existing.data.product_id) === n(product.id) && existing.data.elaborated_by === elaboratedBy && (existing.data.weight_kg == null ? null : n(existing.data.weight_kg)) === (record.weight == null ? null : n(record.weight)) && (existing.data.units == null ? null : n(existing.data.units)) === (record.units == null ? null : n(record.units))) saved = { data: existing.data, error: null } as typeof saved;
        else return Response.json({ error: "Este intento ya corresponde a otra unidad o a otros datos. Recargá la pantalla antes de continuar." }, { status: 409 });
      }
      if (saved.error) throw saved.error;
      return Response.json({
        unit: {
          id: saved.data.id,
          unique_code: saved.data.unique_code,
          status: saved.data.status,
          created_at: saved.data.created_at,
        },
        ...(profile.role === "administracion" ? { costPerKgSnapshot } : {}),
      }, { status: 201 });
    }

    if (payload.action === "save-product-family") {
      const name = String((payload.productFamily as Row)?.name ?? "").trim();
      if (!name) return Response.json({ error: "Ingresá el nombre de la familia." }, { status: 400 });
      if (name.length > 60) return Response.json({ error: "El nombre puede tener hasta 60 caracteres." }, { status: 400 });
      const families = await loadProductFamilies(supabase, false);
      const matching = families.find((family) => normalizedFamilyName(family.value) === normalizedFamilyName(name));
      if (matching) {
        const current = await supabase.from("product_families").select("active").eq("id", matching.id).single();
        if (current.error) throw current.error;
        if (current.data.active !== false) return Response.json({ error: "Esa familia ya existe." }, { status: 409 });
        const restored = await supabase.from("product_families").update({ name, label: name, active: true }).eq("id", matching.id).select().single();
        if (restored.error) throw restored.error;
        return Response.json({ productFamily: productFamilyRow(restored.data) });
      }
      const discountKey = familyDiscountKey(name);
      if (!discountKey) return Response.json({ error: "Usá al menos una letra o un número en el nombre." }, { status: 400 });
      const saved = await supabase.from("product_families").insert({
        name,
        label: name,
        discount_key: discountKey,
        requires_package_weight: false,
        unit_type: "unidad",
      }).select().single();
      if (saved.error?.code === "23505") return Response.json({ error: "Esa familia ya existe." }, { status: 409 });
      if (saved.error) throw saved.error;
      return Response.json({ productFamily: productFamilyRow(saved.data) }, { status: 201 });
    }

    if (payload.action === "archive-product-family") {
      const familyId = n(payload.productFamilyId);
      const familyResult = await supabase.from("product_families").select("id,name,active").eq("id", familyId).maybeSingle();
      if (familyResult.error) throw familyResult.error;
      if (!familyResult.data || familyResult.data.active === false) return Response.json({ error: "La familia ya no está disponible." }, { status: 404 });
      const productsResult = await supabase.from("products").select("id").eq("family", familyResult.data.name).eq("active", true).limit(1);
      if (productsResult.error) throw productsResult.error;
      if ((productsResult.data ?? []).length > 0) return Response.json({ error: "No se puede eliminar porque todavía tiene productos activos. Reasignalos primero a otra familia." }, { status: 409 });
      const archived = await supabase.from("product_families").update({ active: false }).eq("id", familyId).select("id").single();
      if (archived.error) throw archived.error;
      return Response.json({ archived: true });
    }

    if (payload.action === "save-client") {
      const client = payload.client as Row;
      const clientId = n(client?.id);
      const name = String(client?.name ?? "").trim();
      if (!name) return Response.json({ error: "Ingresá el nombre o razón social." }, { status: 400 });
      const families = await loadProductFamilies(supabase);
      const values = {
        name,
        kind: String(client.kind ?? "Cliente").trim() || "Cliente",
        discounts: normalizeProductFamilyDiscounts(client.discounts, families),
        returnable: client.returnable !== false,
        billing_weight: String(client.billingWeight ?? "Neto") === "Bruto" ? "Bruto" : "Neto",
        active: client.active !== false,
      };
      const saved = clientId > 0
        ? await supabase.from("clients").update(values).eq("id", clientId).select().single()
        : await supabase.from("clients").insert(values).select().single();
      if (saved.error?.code === "23505") return Response.json({ error: "Ya existe un cliente con ese nombre." }, { status: 409 });
      if (saved.error) throw saved.error;
      return Response.json({ client: clientRow(saved.data, families) }, { status: clientId > 0 ? 200 : 201 });
    }

    if (payload.action === "create-dispatch") {
      const codes = Array.isArray(payload.codes) ? payload.codes.map(String) : [];
      const incomingClient = payload.client as Row;
      if (!codes.length || !incomingClient?.name) return Response.json({ error: "Faltan cliente o productos." }, { status: 400 });
      let { data: client } = await supabase.from("clients").select("*").eq("name", String(incomingClient.name)).maybeSingle();
      if (!client) {
        const families = await loadProductFamilies(supabase);
        const created = await supabase.from("clients").insert({ name: String(incomingClient.name), kind: String(incomingClient.kind ?? "Cliente"), discounts: normalizeProductFamilyDiscounts(incomingClient.discounts, families), returnable: incomingClient.returnable !== false, billing_weight: String(incomingClient.billingWeight ?? "Neto") }).select().single();
        if (created.error) throw created.error;
        client = created.data;
      }
      const unitsResult = await supabase.from("production_units").select("*, products(family)").in("unique_code", codes).eq("status", "stock");
      if (unitsResult.error) throw unitsResult.error;
      const units = unitsResult.data ?? [];
      if (units.length !== codes.length) return Response.json({ error: "Uno o más códigos ya no están disponibles en stock." }, { status: 409 });
      const families = await loadProductFamilies(supabase);
      const discounts = normalizeProductFamilyDiscounts(incomingClient.discounts ?? client.discounts, families);
      const lines = units.map((unit: Row) => {
        const family = String(one(unit.products)?.family ?? "Helado");
        const discountKey = discountKeyForFamily(family, families) ?? "helado";
        const discount = n(discounts[discountKey]);
        const quantity = n(unit.weight_kg ?? unit.units);
        const subtotal = quantity * n(unit.base_price_snapshot);
        return { unit, discount, subtotal, total: subtotal * (1 - discount / 100) };
      });
      const subtotal = lines.reduce((sum, line) => sum + line.subtotal, 0);
      const total = lines.reduce((sum, line) => sum + line.total, 0);
      const dispatchResult = await supabase.from("dispatches").insert({ remittance_number: `R-${new Date().getFullYear()}-${Date.now().toString().slice(-7)}`, client_id: client.id, total_kg: units.reduce((sum: number, unit: Row) => sum + n(unit.weight_kg), 0), subtotal, discount_total: subtotal - total, total, created_by: user.id }).select().single();
      if (dispatchResult.error) throw dispatchResult.error;
      const itemsResult = await supabase.from("dispatch_items").insert(lines.map((line) => ({ dispatch_id: dispatchResult.data.id, production_unit_id: line.unit.id, weight_kg: line.unit.weight_kg, units: line.unit.units, unit_price: line.unit.base_price_snapshot, discount_pct: line.discount, line_total: line.total })));
      if (itemsResult.error) throw itemsResult.error;
      const updateResult = await supabase.from("production_units").update({ status: "despachado", dispatched_at: new Date().toISOString() }).in("unique_code", codes);
      if (updateResult.error) throw updateResult.error;
      return Response.json({ dispatch: dispatchRow({ ...dispatchResult.data, clients: client }) }, { status: 201 });
    }

    if (payload.action === "update-supplier") {
      const supplierId = n(payload.supplierId);
      const supplier = payload.supplier as Row;
      const name = String(supplier?.name ?? "").trim();
      const taxMode = ["con_iva", "sin_iva", "revisar"].includes(String(supplier?.taxMode)) ? String(supplier.taxMode) : "revisar";
      const category = String(supplier?.category ?? "").trim() || null;
      if (!supplierId || !name) return Response.json({ error: "Ingresá el nombre del proveedor." }, { status: 400 });

      const suppliersResult = await supabase.from("suppliers").select("id,name,active");
      if (suppliersResult.error) throw suppliersResult.error;
      const current = (suppliersResult.data ?? []).find((row: Row) => n(row.id) === supplierId && row.active !== false);
      if (!current) return Response.json({ error: "El proveedor ya no existe o fue archivado." }, { status: 404 });
      const duplicate = (suppliersResult.data ?? []).some((row: Row) => n(row.id) !== supplierId && row.active !== false && materialNameKey(row.name) === materialNameKey(name));
      if (duplicate) return Response.json({ error: "Ya existe otro proveedor con ese nombre." }, { status: 409 });

      const updated = await supabase.from("suppliers").update({ name, tax_mode: taxMode, category }).eq("id", supplierId).select("*").single();
      if (updated.error) throw updated.error;
      return Response.json({ supplier: updated.data });
    }

    if (payload.action === "archive-supplier") {
      const supplierId = n(payload.supplierId);
      if (!supplierId) return Response.json({ error: "Falta el proveedor a archivar." }, { status: 400 });

      const archived = await supabase.from("suppliers").update({ active: false }).eq("id", supplierId).eq("active", true).select("id,name,active").maybeSingle();
      if (archived.error) throw archived.error;
      if (!archived.data) return Response.json({ error: "El proveedor ya no existe o ya fue archivado." }, { status: 404 });
      return Response.json({ supplier: archived.data });
    }

    if (payload.action === "save-supplier") {
      const supplier = payload.supplier as Row;
      const name = String(supplier?.name ?? "").trim();
      const taxMode = ["con_iva", "sin_iva", "revisar"].includes(String(supplier?.taxMode)) ? String(supplier.taxMode) : "revisar";
      if (!name) return Response.json({ error: "Ingresá el nombre del proveedor." }, { status: 400 });
      const saved = await supabase.from("suppliers").insert({ name, tax_mode: taxMode, category: String(supplier?.category ?? "").trim() || null, active: true }).select("*").single();
      if (saved.error) throw saved.error;
      return Response.json({ supplier: saved.data }, { status: 201 });
    }

    if (payload.action === "register-supplier-adjustment") {
      const adjustment = payload.adjustment as Row | undefined;
      const id = String(adjustment?.id ?? "");
      const supplierId = Number(adjustment?.supplierId);
      const movementDate = String(adjustment?.movementDate ?? "");
      const concept = String(adjustment?.concept ?? "").trim();
      const amount = roundCurrency(Number(adjustment?.amount));
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
        || !Number.isSafeInteger(supplierId) || supplierId <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(movementDate)
        || !concept || concept.length > 250 || !Number.isFinite(amount) || !amount || Math.abs(amount) >= 1e12) {
        return Response.json({ error: "Completá la fecha, el concepto y un importe válido para el ajuste." }, { status: 400 });
      }
      const supplier = await supabase.from("suppliers").select("id").eq("id", supplierId).eq("active", true).maybeSingle();
      if (supplier.error) throw supplier.error;
      if (!supplier.data) return Response.json({ error: "El proveedor ya no está activo." }, { status: 404 });
      const saved = await supabase.from("supplier_account_adjustments").upsert({
        id, supplier_id: supplierId, movement_date: movementDate, concept, signed_amount: amount, created_by: user.id,
      }, { onConflict: "id", ignoreDuplicates: true });
      if (saved.error) throw saved.error;
      return Response.json({ ok: true }, { status: 201 });
    }

    if (payload.action === "register-supplier-payment") {
      const payment = payload.payment as Row;
      const supplierName = String(payment?.supplier ?? "").trim();
      const amount = Math.abs(n(payment?.amount));
      if (!supplierName || amount <= 0) return Response.json({ error: "Seleccioná un proveedor e ingresá un monto mayor a cero." }, { status: 400 });
      const supplierResult = await supabase.from("suppliers").select("id").eq("name", supplierName).maybeSingle();
      if (supplierResult.error) throw supplierResult.error;
      if (!supplierResult.data) return Response.json({ error: "El proveedor seleccionado no existe." }, { status: 404 });
      const saved = await supabase.from("supplier_payments").insert({
        supplier_id: supplierResult.data.id,
        payment_date: payment.paymentDate || today(),
        amount,
        method: ({ Transferencia: "transferencia", Efectivo: "efectivo", Echeq: "echeq", "Cheque de tercero": "cheque_tercero", Mercadería: "mercaderia" } as Record<string, string>)[String(payment.method)] ?? String(payment.method ?? "transferencia").toLowerCase(),
        reference: String(payment.reference ?? "").trim() || null,
        notes: String(payment.note ?? "").trim() || null,
        created_by: user.id,
      }).select("*").single();
      if (saved.error) throw saved.error;
      return Response.json({ payment: saved.data }, { status: 201 });
    }

    if (payload.action === "archive-product") {
      const product = payload.product as Row;
      const code = String(product?.code ?? "").trim();
      if (!code) return Response.json({ error: "Falta el código del producto." }, { status: 400 });

      const existing = await supabase.from("products").select("id").eq("code", code).maybeSingle();
      if (existing.error) throw existing.error;
      if (existing.data) {
        const archived = await supabase.from("products").update({ active: false }).eq("id", existing.data.id).select("id,code,active").single();
        if (archived.error) throw archived.error;
        return Response.json({ product: archived.data });
      }

      const created = await supabase.from("products").insert({
        code,
        name: String(product.name ?? code),
        family: String(product.family ?? "Sin categoría"),
        presentation: String(product.presentation ?? ""),
        container: String(product.container ?? ""),
        unit_type: String(product.family ?? "") === "Helado" ? "kg" : "unidad",
        tare_kg: Math.max(0, n(product.packageWeightKg)),
        base_price: Math.max(0, n(product.price)),
        ingredients: String(product.ingredients ?? ""),
        expiry_days: Math.max(1, n(product.expiryDays) || 365),
        active: false,
      }).select("id,code,active").single();
      if (created.error) throw created.error;
      return Response.json({ product: created.data }, { status: 201 });
    }

    if (payload.action === "save-product-profile") {
      const product = payload.product as Row;
      const code = String(product?.code ?? "").trim();
      const name = String(product?.name ?? "").trim();
      const requestedFamily = String(product?.family ?? "").trim();
      const families = await loadProductFamilies(supabase);
      const familyDefinition = findProductFamily(requestedFamily, families);
      const packageWeightKg = parsePackageWeight(product?.packageWeightKg ?? 0);
      if (!code || !name || !familyDefinition) return Response.json({ error: "Completá código, nombre y familia." }, { status: 400 });
      const family = familyDefinition.value;
      if (packageWeightKg === null) return Response.json({ error: "El peso neto debe ser un número con hasta 3 decimales; podés usar coma o punto." }, { status: 400 });
      const quantityError = presentationQuantityError(String(product?.presentation ?? ""));
      if (quantityError) return Response.json({ error: quantityError }, { status: 400 });
      if (familyDefinition.requiresPackageWeight && packageWeightKg <= 0) return Response.json({ error: "Indicá cuántos kg netos trae la presentación para poder costearla." }, { status: 400 });
      if (payload.creating === true) {
        const existing = await supabase.from("products").select("id").eq("code", code).maybeSingle();
        if (existing.error) throw existing.error;
        if (existing.data) return Response.json({ error: "Ya existe un producto con ese código." }, { status: 409 });
      }

      const saved = await supabase.from("products").upsert({
        code,
        name,
        family,
        presentation: String(product.presentation ?? ""),
        container: String(product.container ?? ""),
        unit_type: familyDefinition.unitType,
        tare_kg: Math.max(0, packageWeightKg),
        base_price: Math.max(0, n(product.price)),
        ingredients: String(product.ingredients ?? ""),
        expiry_days: Math.max(1, n(product.expiryDays) || 365),
        active: true,
      }, { onConflict: "code" }).select("*").single();
      if (saved.error) throw saved.error;
      return Response.json({ product: { ...saved.data, packageWeightKg: n(saved.data.tare_kg) } });
    }

    if (payload.action === "save-recipe") {
      const recipe = payload.recipe as Row;
      const productData = recipe?.product as Row;
      const productCode = String(productData?.code ?? recipe?.productCode ?? "").trim();
      const name = String(recipe?.name ?? productData?.name ?? "").trim();
      const items = Array.isArray(recipe?.items) ? recipe.items as Row[] : [];
      const totalQuantityKg = items.reduce((sum, item) => sum + n(item.quantityKg), 0);
      const totalInTenThousandths = Math.round(totalQuantityKg * 10000);
      const hasWaste = recipe?.hasWaste === true;
      if (!name || !items.length) return Response.json({ error: "Completá el nombre y agregá al menos un ingrediente." }, { status: 400 });
      if (items.some((item) => !Number.isFinite(n(item.quantityKg)) || n(item.quantityKg) <= 0 || (n(item.materialId) > 0) === (n(item.recipeId) > 0))) return Response.json({ error: "Elegí una materia prima o una fórmula por renglón, con una cantidad mayor a cero." }, { status: 400 });
      if (new Set(items.map((item) => n(item.recipeId) > 0 ? "recipe:" + n(item.recipeId) : "material:" + n(item.materialId))).size !== items.length) return Response.json({ error: "No repitas el mismo ingrediente en una fórmula." }, { status: 400 });
      if (!hasWaste && totalInTenThousandths !== 10000) return Response.json({ error: `La fórmula debe sumar exactamente 1,0000 kg. Actualmente suma ${totalQuantityKg.toLocaleString("es-AR", { minimumFractionDigits: 4, maximumFractionDigits: 4 })} kg.` }, { status: 400 });
      if (hasWaste && totalInTenThousandths <= 10000) return Response.json({ error: "Una fórmula con desperdicio debe usar más de 1,0000 kg de ingredientes para obtener 1 kg final." }, { status: 400 });

      let product: Row | null = null;
      if (productCode) {
        const productResult = await supabase.from("products").select("id").eq("code", productCode).maybeSingle();
        if (productResult.error) throw productResult.error;
        product = productResult.data;
        if (!product) {
          const createdProduct = await supabase.from("products").insert({
            code: productCode,
            name: String(productData?.name ?? name),
            family: String(productData?.family ?? "Helado"),
            presentation: String(productData?.presentation ?? "Producción"),
            container: String(productData?.container ?? ""),
            unit_type: "kg",
            base_price: n(productData?.price),
            ingredients: String(productData?.ingredients ?? ""),
            expiry_days: Math.max(1, n(productData?.expiryDays) || 365),
          }).select("id").single();
          if (createdProduct.error) throw createdProduct.error;
          product = createdProduct.data;
        }

      }
      const saved = await supabase.rpc("save_named_recipe", { p_recipe_id: recipe.id == null ? null : n(recipe.id), p_product_id: product?.id ?? null, p_name: name, p_items: items });
      if (saved.error) return Response.json({ error: saved.error.message }, { status: 400 });
      return Response.json({ recipe: saved.data }, { status: 201 });
    }

    if (payload.action === "update-raw-material") {
      const material = payload.material as Row;
      const originalName = String(payload.originalName ?? "").trim();
      const name = String(material?.name ?? "").trim();
      const kind = ["material", "service", "expense"].includes(String(material?.kind)) ? String(material.kind) : "material";
      const category = kind === "material" ? "Materia prima" : expenseCategory(material?.category);
      const unit = kind === "material" && String(material?.unit ?? "kg") !== "unidad" ? "kg" : "unidad";
      const contentPerPackage = kind === "material" ? n(material?.contentPerPackage) : 1;
      const vatRate = [0, 10.5, 21].includes(n(material?.vat)) ? n(material?.vat) : 21;
      if (!originalName || !name || contentPerPackage <= 0) return Response.json({ error: "Completá el nombre y un contenido por envase mayor a cero." }, { status: 400 });

      const catalogResult = await supabase.from("purchased_products").select("id,master_name,active");
      if (catalogResult.error) throw catalogResult.error;
      const currentRows = (catalogResult.data ?? []).filter((row: Row) => materialNameKey(row.master_name) === materialNameKey(originalName));
      if (!currentRows.length) return Response.json({ error: "La materia prima ya no existe o fue archivada." }, { status: 404 });
      const currentIds = new Set(currentRows.map((row: Row) => n(row.id)));
      const duplicate = (catalogResult.data ?? []).some((row: Row) => !currentIds.has(n(row.id)) && row.active !== false && materialNameKey(row.master_name) === materialNameKey(name));
      if (duplicate) return Response.json({ error: "Ya existe otra materia prima con ese nombre." }, { status: 409 });

      const ids = currentRows.map((row: Row) => n(row.id));
      const updated = await supabase.from("purchased_products").update({
        master_name: name,
        cost_unit: unit,
        content_per_package: contentPerPackage,
        vat_rate: vatRate,
        supplier_description: catalogDescription(kind, category, name),
      }).in("id", ids).select("id,master_name,cost_unit,content_per_package,vat_rate,active");
      if (updated.error) throw updated.error;
      return Response.json({ material: updated.data?.[0], updatedRows: updated.data?.length ?? 0 });
    }

    if (payload.action === "archive-raw-material") {
      const name = String(payload.name ?? "").trim();
      if (!name) return Response.json({ error: "Falta la materia prima a archivar." }, { status: 400 });

      const catalogResult = await supabase.from("purchased_products").select("id,master_name,active");
      if (catalogResult.error) throw catalogResult.error;
      const ids = (catalogResult.data ?? [])
        .filter((row: Row) => row.active !== false && materialNameKey(row.master_name) === materialNameKey(name))
        .map((row: Row) => n(row.id));
      if (!ids.length) return Response.json({ error: "La materia prima ya no existe o ya fue archivada." }, { status: 404 });

      const archived = await supabase.from("purchased_products").update({ active: false }).in("id", ids).select("id,master_name,active");
      if (archived.error) throw archived.error;
      return Response.json({ archivedRows: archived.data?.length ?? 0 });
    }

    if (payload.action === "register-raw-material") {
      const material = payload.material as Row;
      const name = String(material?.name ?? "").trim();
      const kind = ["material", "service", "expense"].includes(String(material?.kind)) ? String(material.kind) : "material";
      const category = kind === "material" ? "Materia prima" : expenseCategory(material?.category);
      const unit = kind === "material" && String(material?.unit ?? "kg") !== "unidad" ? "kg" : "unidad";
      const contentPerPackage = kind === "material" ? n(material?.contentPerPackage) : 1;
      const vatRate = [0, 10.5, 21].includes(n(material?.vat)) ? n(material?.vat) : 21;
      if (!name || contentPerPackage <= 0) return Response.json({ error: "Completá el nombre y un contenido por envase mayor a cero." }, { status: 400 });

      const existing = await supabase.from("purchased_products").select("id,active").ilike("master_name", name).order("active", { ascending: false }).limit(1).maybeSingle();
      if (existing.error) throw existing.error;
      if (existing.data && existing.data.active !== false) return Response.json({ error: "Ya existe un insumo o servicio con ese nombre. Podés encontrarlo con el buscador." }, { status: 409 });

      if (existing.data) {
        const reactivated = await supabase.from("purchased_products").update({
          master_name: name,
          supplier_description: catalogDescription(kind, category, name),
          cost_unit: unit,
          content_per_package: contentPerPackage,
          vat_rate: vatRate,
          active: true,
        }).eq("id", existing.data.id).select("*").single();
        if (reactivated.error) throw reactivated.error;
        return Response.json({ material: reactivated.data, reactivated: true }, { status: 201 });
      }

      let { data: catalogSupplier, error: supplierError } = await supabase.from("suppliers").select("id").eq("name", "Catálogo interno").maybeSingle();
      if (supplierError) throw supplierError;
      if (!catalogSupplier) {
        const createdSupplier = await supabase.from("suppliers").insert({ name: "Catálogo interno", tax_mode: "revisar", category: "Sistema", active: true }).select("id").single();
        if (createdSupplier.error) throw createdSupplier.error;
        catalogSupplier = createdSupplier.data;
      }

      const created = await supabase.from("purchased_products").insert({
        master_name: name,
        supplier_id: catalogSupplier.id,
        supplier_description: catalogDescription(kind, category, name),
        cost_unit: unit,
        content_per_package: contentPerPackage,
        vat_rate: vatRate,
        active: true,
      }).select("*").single();
      if (created.error) throw created.error;
      return Response.json({
        material: {
          id: created.data.id,
          name: created.data.master_name,
          kind,
          category,
          unit: created.data.cost_unit,
          contentPerPackage: n(created.data.content_per_package),
          pack: `${n(created.data.content_per_package).toLocaleString("es-AR", { maximumFractionDigits: 3 })} ${created.data.cost_unit}`,
          vat: n(created.data.vat_rate),
          cost: 0,
          previous: 0,
          date: "Sin compras",
          active: created.data.active,
        },
      }, { status: 201 });
    }

    if (payload.action === "delete-purchase") {
      const purchaseId = n(payload.purchaseId);
      if (!purchaseId) return Response.json({ error: "Falta la factura a eliminar." }, { status: 400 });
      const oldItems = await supabase.from("purchase_items").select("purchased_products(master_name)").eq("purchase_id", purchaseId);
      if (oldItems.error) throw oldItems.error;
      const affectedNames = (oldItems.data ?? []).map((item: Row) => String(one(item.purchased_products)?.master_name ?? "")).filter(Boolean);
      const deleteItems = await supabase.from("purchase_items").delete().eq("purchase_id", purchaseId);
      if (deleteItems.error) throw deleteItems.error;
      const deleted = await supabase.from("purchases").delete().eq("id", purchaseId).select("id").maybeSingle();
      if (deleted.error) throw deleted.error;
      if (!deleted.data) return Response.json({ error: "La factura ya no existe." }, { status: 404 });
      await refreshMaterialCosts(supabase, affectedNames);
      return Response.json({ deleted: true });
    }

    if (payload.action === "mark-purchase-paid") {
      const purchaseId = n(payload.purchaseId);
      if (!purchaseId) return Response.json({ error: "Falta la factura a marcar como pagada." }, { status: 400 });
      const existing = await supabase.from("purchases").select("cost_center").eq("id", purchaseId).maybeSingle();
      if (existing.error) throw existing.error;
      if (decodePurchaseMeta(existing.data?.cost_center).documentType === "credit_note") return Response.json({ error: "La nota de crédito ya descuenta el saldo del proveedor; no se marca como pagada." }, { status: 400 });
      const result = await supabase.from("purchases").update({ payment_status: "pagada" }).eq("id", purchaseId).select("id,payment_status").maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) return Response.json({ error: "La factura ya no existe." }, { status: 404 });
      return Response.json({ purchase: result.data });
    }

    if (payload.action === "register-credit-note" || payload.action === "register-purchase" || payload.action === "update-purchase") {
      let isCreditNote = payload.action === "register-credit-note";
      const purchase = payload.purchase as Row;
      const purchaseId = payload.action === "update-purchase" ? n(payload.purchaseId) : 0;
      const lines = Array.isArray(payload.lines) ? payload.lines as Row[] : [];
      let previouslyAffectedNames: string[] = [];
      if (payload.action === "update-purchase" && !purchaseId) return Response.json({ error: "Falta el comprobante a editar." }, { status: 400 });
      if (purchaseId) {
        const existing = await supabase.from("purchases").select("cost_center").eq("id", purchaseId).maybeSingle();
        if (existing.error) throw existing.error;
        if (!existing.data) return Response.json({ error: "El comprobante ya no existe." }, { status: 404 });
        isCreditNote = decodePurchaseMeta(existing.data.cost_center).documentType === "credit_note";
        const previousItems = await supabase.from("purchase_items").select("purchased_products(master_name)").eq("purchase_id", purchaseId);
        if (previousItems.error) throw previousItems.error;
        previouslyAffectedNames = (previousItems.data ?? []).map((item: Row) => String(one(item.purchased_products)?.master_name ?? "")).filter(Boolean);
      }
      if (!purchase?.supplier || !purchase.invoice || !lines.length) return Response.json({ error: "Faltan proveedor, factura o renglones." }, { status: 400 });

      const supplierTaxMode = String(payload.supplierTaxMode).toLowerCase();
      const taxMode = supplierTaxMode.includes("sin") ? "sin_iva" : supplierTaxMode.includes("con") ? "con_iva" : "revisar";
      const supplierResult = await supabase.from("suppliers").upsert({ name: String(purchase.supplier), tax_mode: taxMode, active: true }, { onConflict: "name" }).select().single();
      if (supplierResult.error) throw supplierResult.error;

      const preparedLines: Row[] = [];
      for (const line of lines) {
        const productName = String(line.product ?? "").trim();
        const kind = ["material", "service", "expense"].includes(String(line.kind)) ? String(line.kind) : "material";
        const category = kind === "material" ? "Materia prima" : expenseCategory(line.category);
        const center = String(line.center ?? "Fábrica").trim() || "Fábrica";
        if (!productName) return Response.json({ error: "Todos los renglones deben tener un producto o concepto." }, { status: 400 });
        if (!COST_DESTINATIONS.has(center)) return Response.json({ error: "El destino debe ser Fábrica o Av. de Mayo. Administración y Logística son categorías, no destinos." }, { status: 400 });

        // Reuse the selected catalog profile for materials, services and expenses.
        const profileResult = await supabase.from("purchased_products").select("*").eq("master_name", productName).eq("active", true).order("last_purchase_at", { ascending: false, nullsFirst: false }).order("id", { ascending: true }).limit(1);
        if (profileResult.error) throw new Error(profileResult.error.message);
        const materialProfile: Row | null = profileResult.data?.[0] ?? null;
        if (!materialProfile) return Response.json({ error: `El insumo o servicio "${productName}" no existe en el catálogo. Crealo antes de cargar la factura.` }, { status: 400 });

        const quantity = n(String(line.quantity ?? 0).replace(",", "."));
        const enteredUnitPrice = parseInvoiceMoney(line.price);
        if (!Number.isFinite(quantity) || !Number.isFinite(enteredUnitPrice) || quantity <= 0 || enteredUnitPrice <= 0) return Response.json({ error: `Revisá la cantidad y el precio de "${productName}".` }, { status: 400 });

        const requestedMode = String(line.priceMode ?? "");
        const priceMode = ["included", "excluded", "black"].includes(requestedMode) ? requestedMode : taxMode === "con_iva" ? "excluded" : "black";
        const profileVatRate = kind === "material"
          ? ([0, 10.5, 21].includes(n(materialProfile.vat_rate)) ? n(materialProfile.vat_rate) : 21)
          : ([0, 10.5, 21].includes(n(line.vatRate)) ? n(line.vatRate) : 21);
        const vatRate = priceMode === "black" ? 0 : profileVatRate;
        const unitNet = priceMode === "included" && vatRate > 0 ? enteredUnitPrice / (1 + vatRate / 100) : enteredUnitPrice;
        const unitGross = priceMode === "excluded" ? enteredUnitPrice * (1 + vatRate / 100) : enteredUnitPrice;
        const netLine = roundCurrency(quantity * unitNet);
        const grossLine = roundCurrency(quantity * unitGross);
        const vatAmount = roundCurrency(grossLine - netLine);
        const content = Math.max(0.001, n(line.contentPerPackage) || n(materialProfile.content_per_package) || 1);

        preparedLines.push({
          productName,
          materialProfile,
          kind,
          category,
          center,
          quantity,
          unitNet,
          unitGross,
          vatRate,
          vatAmount,
          netLine,
          grossLine,
          finalUnit: unitGross / content,
        });
      }

      const sign = isCreditNote ? -1 : 1;
      const netTotal = sign * roundCurrency(preparedLines.reduce((sum, line) => sum + n(line.netLine), 0));
      const vatTotal = sign * roundCurrency(preparedLines.reduce((sum, line) => sum + n(line.vatAmount), 0));
      const grossTotal = sign * roundCurrency(preparedLines.reduce((sum, line) => sum + n(line.grossLine), 0));
      const allocations = preparedLines.map((line) => ({ kind: line.kind, category: line.category, center: line.center, description: line.productName, gross: sign * line.grossLine }));
      const dueDate = !isCreditNote && /^\d{4}-\d{2}-\d{2}$/.test(String(purchase.dueDate ?? "")) ? String(purchase.dueDate) : null;
      const encodedCostCenter = PURCHASE_ALLOCATIONS_PREFIX + JSON.stringify({ allocations, dueDate, documentType: isCreditNote ? "credit_note" : "invoice" });
      const paymentStatus = isCreditNote || String(purchase.payment).toLowerCase().includes("cuenta") ? "cuenta_corriente" : "pagada";
      const purchaseValues = {
        supplier_id: supplierResult.data.id,
        invoice_number: String(purchase.invoice).trim(),
        invoice_date: purchase.invoiceDate || today(),
        cost_center: encodedCostCenter,
        payment_status: paymentStatus,
        net_total: netTotal,
        vat_total: vatTotal,
        gross_total: grossTotal,
        created_by: user.id,
      };
      const savedPurchase = purchaseId
        ? await supabase.from("purchases").update(purchaseValues).eq("id", purchaseId).select().single()
        : await supabase.from("purchases").insert(purchaseValues).select().single();
      if (savedPurchase.error) throw savedPurchase.error;
      if (purchaseId) {
        const clearedItems = await supabase.from("purchase_items").delete().eq("purchase_id", purchaseId);
        if (clearedItems.error) throw clearedItems.error;
      }

      const itemResult = await supabase.from("purchase_items").insert(preparedLines.map((line) => ({
        purchase_id: savedPurchase.data.id,
        purchased_product_id: line.materialProfile.id,
        quantity: line.quantity,
        net_package_price: line.unitNet,
        vat_rate: line.vatRate,
        vat_amount: sign * line.vatAmount,
        line_total: sign * line.grossLine,
        final_cost_per_unit: line.finalUnit,
      })));
      if (itemResult.error) {
        // A failed new document must not leave a header that changes expenses and balances.
        if (!purchaseId) {
          const rollback = await supabase.from("purchases").delete().eq("id", savedPurchase.data.id);
          if (rollback.error) throw new Error("No se pudo completar ni revertir el comprobante. Revisá el registro antes de reintentar.");
        }
        throw itemResult.error;
      }

      const affectedNames = Array.from(new Set([...previouslyAffectedNames, ...preparedLines.filter((line) => line.kind === "material").map((line) => String(line.productName))]));
      if (!isCreditNote) await refreshMaterialCosts(supabase, affectedNames);
      return Response.json({ purchase: savedPurchase.data }, { status: purchaseId ? 200 : 201 });
    }

    if (payload.action === "register-customer-payment" || payload.action === "register-customer-adjustment") {
      const entry = (payload.payment ?? payload.movement) as Row;
      let { data: client } = await supabase.from("clients").select("id").eq("name", String(entry.clientName)).maybeSingle();
      if (!client) { const created = await supabase.from("clients").insert({ name: String(entry.clientName), kind: "Cliente" }).select("id").single(); if (created.error) throw created.error; client = created.data; }
      if (payload.action === "register-customer-payment") {
        const result = await supabase.from("customer_payments").insert({ client_id: client.id, payment_date: entry.paymentDate || today(), amount: n(entry.amount), method: String(entry.method ?? "Transferencia"), reference: entry.reference || null, notes: entry.notes || null, created_by: user.id }).select().single();
        if (result.error) throw result.error; return Response.json({ payment: result.data }, { status: 201 });
      }
      const amount = Math.abs(n(entry.amount));
      const result = await supabase.from("customer_account_adjustments").insert({ client_id: client.id, movement_date: entry.movementDate || today(), movement_type: String(entry.movementType).toLowerCase().includes("venta") ? "venta" : "ajuste", concept: String(entry.concept), signed_amount: entry.effect === "decrease" ? -amount : amount, notes: entry.notes || null, created_by: user.id }).select().single();
      if (result.error) throw result.error; return Response.json({ movement: result.data }, { status: 201 });
    }

    if (payload.action === "pay-expense") {
      const id = Number(payload.id);
      if (!Number.isSafeInteger(id) || id <= 0) return Response.json({error:"Gasto inválido."},{status:400});
      const existing = await supabase.from("operating_expenses").select("*").eq("id",id).single();
      if (existing.error) throw existing.error;
      const meta = payrollMeta(existing.data?.notes);
      if (!meta || meta.status !== "Pendiente") return Response.json({error:"El sueldo no está pendiente."},{status:409});
      const result = await supabase.from("operating_expenses").update({notes:PAYROLL_PREFIX+JSON.stringify({...meta,status:"Pagado"})}).eq("id",id).eq("notes",existing.data.notes).select().maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) return Response.json({error:"El registro cambió. Actualizá la pantalla."},{status:409});
      return Response.json({expense:expenseView(result.data)});
    }

    if (payload.action === "register-expense" || payload.action === "register-local-sale") {
      const entry = (payload.expense ?? payload.sale) as Row;
      if (payload.action === "register-expense") {
        const allowed = ["servicios","alquileres","sueldos","mantenimiento","administración","administracion","logística","logistica","impuestos","inversiones","otros"];
        const category = String(entry.category ?? "otros").toLowerCase();
        if (!COST_DESTINATIONS.has(String(entry.area)) || !String(entry.concept ?? "").trim() || !Number.isFinite(Number(entry.amount)) || Number(entry.amount) <= 0) return Response.json({error:"Elegí Fábrica o Av. de Mayo y completá concepto e importe positivo."},{status:400});
        let notes = entry.notes || null;
        let date = entry.expenseDate || today();
        if (category === "sueldos") {
          if (!String(entry.employee ?? "").trim() || !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(entry.payrollPeriod)) || !["Pendiente","Pagado"].includes(entry.paymentStatus)) return Response.json({error:"Completá empleado o equipo, período y estado de pago."},{status:400});
          date = `${entry.payrollPeriod}-01`;
          notes = PAYROLL_PREFIX+JSON.stringify({employee:String(entry.employee).trim(),period:entry.payrollPeriod,status:entry.paymentStatus,notes:entry.notes || ""});
        } else if (String(notes ?? "").startsWith(PAYROLL_PREFIX)) return Response.json({error:"Observaciones inválidas."},{status:400});
        const result = await supabase.from("operating_expenses").insert({ expense_date: date, area: String(entry.area), category: allowed.includes(category) ? category : expenseCategory(entry.category), concept: String(entry.concept), amount: Number(entry.amount), notes, created_by: user.id }).select().single();
        if (result.error) throw result.error; return Response.json({ expense: expenseView(result.data) }, { status: 201 });
      }
      if (!COST_DESTINATIONS.has(String(entry.area))) return Response.json({ error: "El destino debe ser Fábrica o Av. de Mayo." }, { status: 400 });
      const result = await supabase.from("local_sales").insert({ sale_date: entry.saleDate || today(), area: String(entry.area), concept: String(entry.concept), amount: Math.abs(n(entry.amount)), notes: entry.notes || null, created_by: user.id }).select().single();
      if (result.error) throw result.error; return Response.json({ sale: result.data }, { status: 201 });
    }

    if (payload.action === "save-staff") {
      const staff = payload.staff as Row;
      const role = staff.role === "produccion" ? "maestro_heladero" : staff.role === "encargado" ? "jefe_produccion" : "administracion";
      const result = await supabase.from("profiles").update({ display_name: String(staff.displayName), role, active: staff.active !== false }).eq("email", String(staff.email).toLowerCase()).select().maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) return Response.json({ error: "Primero creá o invitá este usuario desde Supabase Authentication." }, { status: 409 });
      return Response.json({ staff: result.data });
    }

    return Response.json({ error: "Operación desconocida." }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : typeof (error as Row)?.message === "string" ? String((error as Row).message) : "Error inesperado";
    const unauthorized = message === "UNAUTHORIZED" || message === "INACTIVE_USER";
    const duplicate = message.toLowerCase().includes("duplicate") || message.toLowerCase().includes("unique");
    return Response.json({ error: unauthorized ? "Iniciá sesión para continuar." : duplicate ? "Ese registro ya existe." : message }, { status: unauthorized ? 401 : duplicate ? 409 : 500 });
  }
}


