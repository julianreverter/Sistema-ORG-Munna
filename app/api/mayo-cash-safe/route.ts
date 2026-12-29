import { createServerSupabaseClient } from "@/lib/supabase/server";
import { productionPages } from "@/lib/production-pages";
import { localCountTimestamp, safeAmount } from "@/lib/mayo-cash-safe";

async function adminContext() {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { response: Response.json({error:"Ingresá al sistema."},{status:401}) };
  const { data: profile, error } = await supabase.from("profiles").select("role,active").eq("id",user.id).single();
  if (error || !profile?.active || profile.role !== "administracion") return {response:Response.json({error:"Solo Administración puede ver la caja."},{status:403})};
  return {supabase,user};
}
export async function GET() {
  try {
    const ctx = await adminContext();
    if (ctx.response) return ctx.response;
    const read = (table:string) => productionPages((before) => {
      const page = ctx.supabase.from(table).select("*").order("id",{ascending:false}).limit(500);
      return before === undefined ? page : page.lt("id",before);
    }, table);
    const [c,d,a] = await Promise.all([read("mayo_safe_closures"),read("mayo_safe_deposits"),read("mayo_safe_counts")]);
    if (c.error || d.error || a.error || !a.data?.length) throw new Error("No se pudo cargar el historial completo.");
    return Response.json({closures:c.data,deposits:d.data,counts:a.data},{headers:{"Cache-Control":"no-store"}});
  } catch {
    return Response.json({error:"No se pudo cargar la caja. Volvé a intentar."},{status:500});
  }
}
export async function POST(request:Request) {
  try {
    const ctx = await adminContext();
    if (ctx.response) return ctx.response;
    const input = await request.json();
    if (!input || typeof input !== "object") return Response.json({error:"Datos inválidos."},{status:400});
    const counted_at = localCountTimestamp(input.countedAt);
    const counted_amount = safeAmount(input.countedAmount);
    const withdrawn_amount = safeAmount(input.withdrawnAmount);
    const notes = typeof input.notes === "string" ? input.notes.trim() : "";
    if (!counted_at || Date.parse(counted_at)>Date.now() || counted_amount === null || withdrawn_amount === null || withdrawn_amount>counted_amount || notes.length>1000)
      return Response.json({error:"Revisá fecha, efectivo contado e importe retirado."},{status:400});
    const {data:last,error:readError} = await ctx.supabase.from("mayo_safe_counts").select("counted_at").order("counted_at",{ascending:false}).limit(1).single();
    if (readError || !last) throw readError ?? new Error("Sin saldo inicial");
    if (Date.parse(counted_at)<=Date.parse(last.counted_at)) return Response.json({error:"El arqueo debe ser posterior al último registrado."},{status:409});
    const {data,error} = await ctx.supabase.from("mayo_safe_counts").insert({counted_at,counted_amount,withdrawn_amount,notes,created_by:ctx.user.id}).select().single();
    if (error?.code === "23505" || error?.code === "P0001") return Response.json({error:"El arqueo ya existe o se registró uno más reciente. Actualizá la pantalla."},{status:409});
    if (error) throw error;
    return Response.json({count:data},{status:201});
  } catch {
    return Response.json({error:"No se pudo registrar el arqueo; revisá el historial antes de reintentar."},{status:500});
  }
}
