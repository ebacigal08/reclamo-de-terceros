/**
 * REC-165 / REC-174 · Lógica del importador del reporte mensual (cambio 3).
 *
 * Pura y con dependencias inyectadas (`convexRun`, `subirPdf`) para que
 * `scripts/reporte-mensual.test.mjs` pruebe los modos y la limpieza sin tocar
 * ningún deployment. La CLI es `scripts/importar-reporte.mjs`.
 *
 *   prepararCarga(json)  → valida el archivo (zod estricto), exige
 *                          `montos: "unidades"`, convierte a centavos UNA vez y
 *                          suma las advertencias de `chequearTotales`.
 *   validarPdf(buffer)   → firma `%PDF-` y tope de 10 MB, antes de subir nada.
 *   ejecutar(...)        → simular: UNA llamada (`cargarBorrador` en dryRun),
 *                          sin URL de subida ni PDF.
 *                          aplicar: URL → POST del PDF → `cargarBorrador`; si
 *                          algo falla DESPUÉS de subir (rechazo del handler,
 *                          validación de args antes del handler, transporte),
 *                          llama a `descartarArchivoCarga`. Si pudo borrar el
 *                          PDF, la carga seguro no quedó; si no, el resultado
 *                          se informa como INCIERTO (la respuesta pudo perderse
 *                          después del commit) y se pide comprobar el mes.
 */

import { aCentavosReporte, chequearTotales, PDF_MAX_BYTES } from "../convex/reporteMensualModelo.ts";
import { EsquemaArchivoCarga } from "../convex/reporteMensualEsquema.ts";

export class ErrorCarga extends Error {}

/** El texto del JSON → lo que se manda a Convex (centavos) + advertencias. */
export function prepararCarga(texto) {
  let crudo;
  try {
    crudo = JSON.parse(texto);
  } catch {
    throw new ErrorCarga("El archivo no es JSON válido.");
  }
  // Mensaje explícito para el caso que más importa: datos ya convertidos.
  if (crudo && typeof crudo === "object" && crudo.montos !== "unidades") {
    throw new ErrorCarga('El archivo tiene que declarar "montos": "unidades" (los centavos los calcula el importador).');
  }
  const r = EsquemaArchivoCarga.safeParse(crudo);
  if (!r.success) {
    const p = r.error.issues[0];
    throw new ErrorCarga(`El archivo no cumple el formato: ${p.path.join(".") || "(raíz)"} — ${p.message}`);
  }
  const datos = aCentavosReporte(r.data.datos);
  return {
    mes: r.data.mes,
    datos,
    advertencias: [...r.data.advertencias, ...chequearTotales(datos, r.data.mes)],
  };
}

export function validarPdf(buf) {
  if (!buf || buf.length === 0) throw new ErrorCarga("El PDF está vacío.");
  if (buf.length > PDF_MAX_BYTES) throw new ErrorCarga("El PDF supera los 10 MB.");
  if (buf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new ErrorCarga("El archivo no es un PDF.");
}

/**
 * @param {{ modo: "simular" | "aplicar", carga: ReturnType<typeof prepararCarga>,
 *           pdf?: Buffer, archivoNombre: string,
 *           convexRun: (fn: string, args: object) => any | Promise<any>,
 *           subirPdf: (url: string, pdf: Buffer) => Promise<string> }} p
 */
export async function ejecutar({ modo, carga, pdf, archivoNombre, convexRun, subirPdf }) {
  const base = { mes: carga.mes, archivoNombre, datos: carga.datos, advertencias: carga.advertencias };

  if (modo === "simular") {
    return { modo, resultado: await convexRun("reporteMensual:cargarBorrador", { ...base, dryRun: true }) };
  }
  if (modo !== "aplicar") throw new ErrorCarga(`Modo desconocido: ${modo}`);
  validarPdf(pdf);

  const url = await convexRun("reporteMensual:generarUploadUrlCarga", {});
  // Si el POST falla no hay storageId que limpiar: Convex no devolvió ninguno.
  const storageId = await subirPdf(url, pdf);

  try {
    const resultado = await convexRun("reporteMensual:cargarBorrador", { ...base, storageId, dryRun: false });
    return { modo, storageId, resultado };
  } catch (e) {
    let limpieza;
    try {
      limpieza = await convexRun("reporteMensual:descartarArchivoCarga", { storageId });
    } catch (e2) {
      limpieza = { borrado: false, motivo: `no se pudo limpiar: ${e2 instanceof Error ? e2.message.slice(0, 200) : e2}` };
    }
    // El PDF borrado prueba que NINGÚN reporte lo usa: la carga no quedó.
    // Si no se pudo borrar (en uso, o la limpieza falló), el resultado es
    // INCIERTO: la respuesta pudo perderse DESPUÉS del commit.
    const cierto = limpieza.borrado === true;
    const err = new ErrorCarga(
      (cierto
        ? `La carga falló y no quedó nada cargado: el PDF subido (${storageId}) se borró.`
        : `La carga falló o su resultado es INCIERTO. El PDF subido (${storageId}) NO se borró (${limpieza.motivo}). ` +
          "Comprobá el mes en /agente/reporte-mensual (o corré --simular: dice si ya hay borrador) antes de reintentar.") +
        `\n  Motivo: ${e instanceof Error ? e.message.slice(0, 400) : e}`,
    );
    err.incierto = !cierto;
    err.limpieza = limpieza;
    err.storageId = storageId;
    throw err;
  }
}
