// El servidor puede devolver menos filas que las pedidas. Continuar por ID
// evita que nuevas altas desplacen las páginas mientras se lee el historial.
export async function productionPages<T extends { id: number }, E>(
  read: (before?: number) => PromiseLike<{ data: T[] | null; error: E | null }>,
  label = "producción",
) {
  const rows: T[] = [];
  let before: number | undefined;
  while (true) {
    const { data, error } = await read(before);
    if (error) return { data: null, error };
    if (!data?.length) return { data: rows, error: null };
    const last = Number(data[data.length - 1].id);
    if (!Number.isSafeInteger(last) || (before !== undefined && last >= before))
      throw new Error(`No se pudo completar el historial de ${label}.`);
    rows.push(...data);
    before = last;
  }
}
