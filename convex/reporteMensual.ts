/**
 * REC-165 / REC-174 · Reporte mensual: cargar el borrador del mes, revisarlo y
 * publicarlo.
 *
 * Flujo (cambio 3, sin API key en el CRM): Claude Code transcribe el PDF a un
 * JSON → `scripts/importar-reporte.mjs` lo valida y convierte a centavos →
 * `generarUploadUrlCarga` + POST del PDF → `cargarBorrador` (crea o reemplaza el
 * BORRADOR, ya con datos) → el agente revisa (`corregir`) → `publicar`.
 *
 * Las reglas (archivo = autoridad, `null` ≠ 0, centavos, borrador/publicado
 * separados, `secuencia` monótona) están explicadas en `reporteMensualModelo.ts`.
 *
 * La carga es SÓLO por funciones internas: se llaman con credenciales de admin
 * del deployment (la CLI), nunca desde el navegador. No hay subida pública.
 *
 * ⚠️ PRIVACIDAD. El reporte trae sueldos con nombre, inversiones y saldos.
 *   - Toda función pública es sólo agente (`exigirAgente`).
 *   - **Ninguna función de este módulo devuelve una URL de storage.** Una URL de
 *     `ctx.storage.getUrl` se puede abrir sin sesión (M1 de la auditoría): el
 *     original se baja SÓLO por el HTTP action `/reporte-mensual/original` de
 *     `http.ts`, que vuelve a autenticar en cada descarga y resuelve el archivo
 *     desde la fila del mes (`archivoParaDescarga`).
 *   - Las queries no devuelven `archivoId`.
 *   - Nada de `console.log` con `datos`.
 */

import { ConvexError, v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { resolveRole } from "./users";
import {
  aplicarCorreccion,
  esMesValido,
  motivoNoPublicable,
  motivoRechazoPdf,
  reporteDatosValidator,
  type Borrador,
  type Publicado,
  type ReporteDatos,
} from "./reporteMensualModelo";

/** Mismo guard que `cartera.ts` / `contactos.ts`. Lanza, no devuelve `null`. */
async function exigirAgente(ctx: QueryCtx) {
  const resolved = await resolveRole(ctx);
  if (!resolved || resolved.rol !== "agente") {
    throw new Error("No autorizado: se requiere una sesión de agente.");
  }
}

function exigirMes(mes: string) {
  if (!esMesValido(mes)) throw new ConvexError("Mes inválido: tiene que ser AAAA-MM.");
}

async function filaDelMes(ctx: QueryCtx, mes: string): Promise<Doc<"reportesMensuales"> | null> {
  return await ctx.db
    .query("reportesMensuales")
    .withIndex("by_mes", (q) => q.eq("mes", mes))
    .unique();
}

/** Todos los `archivoId` que alguna fila referencia (publicado o borrador). */
async function archivosReferenciados(ctx: QueryCtx): Promise<Set<Id<"_storage">>> {
  const filas = await ctx.db.query("reportesMensuales").collect();
  const ids = new Set<Id<"_storage">>();
  for (const f of filas) {
    if (f.publicado) ids.add(f.publicado.archivoId);
    if (f.borrador) ids.add(f.borrador.archivoId);
  }
  return ids;
}

/**
 * Borra un archivo SÓLO si ninguna fila lo referencia (después del patch).
 * Es la única puerta al `storage.delete` de este módulo: así un PDF que todavía
 * usa el publicado —o el borrador de otro mes— nunca se borra por error.
 */
async function borrarSiHuerfano(ctx: MutationCtx, archivoId: Id<"_storage"> | undefined): Promise<boolean> {
  if (!archivoId) return false;
  const enUso = await archivosReferenciados(ctx);
  if (enUso.has(archivoId)) return false;
  if (!(await ctx.db.system.get("_storage", archivoId))) return false;
  await ctx.storage.delete(archivoId);
  return true;
}

/** El total impreso de "Ganancia mensual" en la columna del mes, o `null`. */
function gananciaImpresa(d: ReporteDatos): { valor: number | null; moneda: "ARS" | "USD" } | null {
  const s = d.ganancia;
  const total = s?.filas.find((f) => f.rol === "TOTAL");
  if (!s || !total || s.meses.length === 0) return null;
  return { valor: total.valores[s.meses.length - 1] ?? null, moneda: total.moneda };
}

/** El borrador SIN `archivoId` (el cliente no lo necesita). */
function borradorParaCliente(b: Borrador) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- se descarta a propósito
  const { archivoId: _omit, ...resto } = b;
  return resto;
}
function publicadoParaCliente(p: Publicado) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- se descarta a propósito
  const { archivoId: _omit, ...resto } = p;
  return resto;
}

// ───────────────────────────── Núcleos (lógica sin auth) ─────────────────────────────
//
// Cada mutation pública es `exigirAgente` + su núcleo; las internas de carga
// también delegan en un núcleo. Están separados para que
// `scripts/reporte-mensual.test.mjs` los ejecute con un ctx en memoria. Que TODA
// mutation pública llame a `exigirAgente` antes del núcleo lo vigila el test.

type ArgsCarga = {
  mes: string;
  archivoNombre: string;
  datos: ReporteDatos;
  advertencias: string[];
  storageId?: Id<"_storage">;
  dryRun: boolean;
};

/**
 * Carga (o simula cargar) el borrador del mes. Los `datos` llegan YA en
 * centavos: los convirtió el importador, una sola vez.
 *
 * `dryRun`: valida y dice qué haría, sin escribir. No acepta `storageId` (en una
 * simulación no se sube ningún PDF).
 *
 * Real: exige el `storageId` de un PDF recién subido que ningún reporte use.
 * Si algo de lo de abajo rechaza, la mutation entera se revierte (el borrador
 * y el publicado anteriores quedan intactos) y el importador limpia el PDF con
 * `descartarArchivoCarga`.
 */
export async function cargarBorradorNucleo(ctx: MutationCtx, args: ArgsCarga) {
  exigirMes(args.mes);
  const fila = await filaDelMes(ctx, args.mes);
  const plan = {
    mes: args.mes,
    accion: fila?.borrador ? ("reemplazar" as const) : ("crear" as const),
    publicadoActual: fila?.publicado ? { publicadoEn: fila.publicado.publicadoEn } : null,
  };

  if (args.dryRun) {
    if (args.storageId) throw new ConvexError("Una simulación no lleva PDF.");
    return { ...plan, dryRun: true as const };
  }

  const storageId = args.storageId;
  if (!storageId) throw new ConvexError("Falta el PDF de la carga.");
  if ((await archivosReferenciados(ctx)).has(storageId)) {
    throw new ConvexError("Ese archivo ya está registrado en otro reporte.");
  }
  const metadata = await ctx.db.system.get("_storage", storageId);
  if (!metadata) throw new ConvexError("No encontramos el PDF subido.");
  const motivo = motivoRechazoPdf(metadata.size, metadata.contentType ?? "");
  if (motivo) throw new ConvexError(motivo);

  const secuencia = (fila?.secuencia ?? 0) + 1;
  const borrador: Borrador = {
    archivoId: storageId,
    archivoNombre: args.archivoNombre.trim() || "reporte.pdf",
    fuente: "CLAUDE_CODE",
    cargadoEn: Date.now(),
    carga: secuencia,
    revision: secuencia,
    datos: args.datos,
    advertencias: args.advertencias,
  };
  const anterior = fila?.borrador?.archivoId;
  if (fila) await ctx.db.patch(fila._id, { secuencia, borrador });
  else await ctx.db.insert("reportesMensuales", { mes: args.mes, secuencia, borrador });
  await borrarSiHuerfano(ctx, anterior);
  return { ...plan, dryRun: false as const, carga: secuencia, revision: secuencia };
}

/** Limpieza del importador: borra un PDF subido SÓLO si ningún reporte lo usa. */
export async function descartarArchivoCargaNucleo(ctx: MutationCtx, { storageId }: { storageId: Id<"_storage"> }) {
  if ((await archivosReferenciados(ctx)).has(storageId)) return { borrado: false, motivo: "en uso" as const };
  return (await borrarSiHuerfano(ctx, storageId))
    ? { borrado: true, motivo: null }
    : { borrado: false, motivo: "no existe" as const };
}

export async function descartarNucleo(ctx: MutationCtx, { mes }: { mes: string }) {
  exigirMes(mes);
  const fila = await filaDelMes(ctx, mes);
  if (!fila?.borrador) return null;
  const archivo = fila.borrador.archivoId;
  // La secuencia avanza igual: la revisión y la carga de este borrador quedan
  // invalidadas aunque después se cargue otro.
  await ctx.db.patch(fila._id, { secuencia: fila.secuencia + 1, borrador: undefined });
  await borrarSiHuerfano(ctx, archivo);
  return null;
}

export async function corregirNucleo(
  ctx: MutationCtx,
  { mes, revision, ruta, valor }: { mes: string; revision: number; ruta: (string | number)[]; valor: number | string | null },
) {
  exigirMes(mes);
  const fila = await filaDelMes(ctx, mes);
  const b = fila?.borrador;
  if (!fila || !b) throw new ConvexError("No hay un borrador para corregir.");
  if (b.revision !== revision) {
    throw new ConvexError("El borrador cambió desde que lo abriste. Recargá antes de corregir.");
  }
  let datos;
  try {
    datos = aplicarCorreccion(b.datos, ruta, valor);
  } catch (e) {
    throw new ConvexError(e instanceof Error ? e.message : "Corrección inválida.");
  }
  const secuencia = fila.secuencia + 1;
  await ctx.db.patch(fila._id, { secuencia, borrador: { ...b, datos, revision: secuencia } });
  return { revision: secuencia };
}

export async function publicarNucleo(ctx: MutationCtx, { mes, revision }: { mes: string; revision: number }) {
  exigirMes(mes);
  const fila = await filaDelMes(ctx, mes);
  const b = fila?.borrador;
  const motivo = motivoNoPublicable(b, revision);
  if (!fila || !b || motivo) throw new ConvexError(motivo ?? "No hay un borrador para publicar.");

  const publicado: Publicado = {
    archivoId: b.archivoId,
    archivoNombre: b.archivoNombre,
    fuente: b.fuente,
    cargadoEn: b.cargadoEn,
    publicadoEn: Date.now(),
    revision: b.revision,
    datos: b.datos,
    advertencias: b.advertencias,
  };
  const anterior = fila.publicado?.archivoId;
  await ctx.db.patch(fila._id, { secuencia: fila.secuencia + 1, publicado, borrador: undefined });
  if (anterior !== b.archivoId) await borrarSiHuerfano(ctx, anterior);
  return null;
}

// ───────────────────────────── Carga (internas, sólo CLI) ─────────────────────────────

/** URL de subida para el PDF de una carga real. Interna: sólo la CLI de admin. */
export const generarUploadUrlCarga = internalMutation({
  args: {},
  handler: async (ctx) => await ctx.storage.generateUploadUrl(),
});

export const cargarBorrador = internalMutation({
  args: {
    mes: v.string(),
    archivoNombre: v.string(),
    datos: reporteDatosValidator,
    advertencias: v.array(v.string()),
    storageId: v.optional(v.id("_storage")),
    dryRun: v.boolean(),
  },
  handler: async (ctx, args) => await cargarBorradorNucleo(ctx, args),
});

export const descartarArchivoCarga = internalMutation({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, args) => await descartarArchivoCargaNucleo(ctx, args),
});

// ───────────────────────────── Revisión (agente) ─────────────────────────────

/** Descarta el borrador. El publicado (si hay) queda igual. */
export const descartarBorrador = mutation({
  args: { mes: v.string() },
  handler: async (ctx, args) => {
    await exigirAgente(ctx);
    return await descartarNucleo(ctx, args);
  },
});

/**
 * Corrige UNA celda del borrador. Exige la `revision` que el agente está viendo:
 * si el borrador cambió (otra corrección, otra carga), rechaza.
 */
export const corregir = mutation({
  args: {
    mes: v.string(),
    revision: v.number(),
    ruta: v.array(v.union(v.string(), v.number())),
    valor: v.union(v.number(), v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    await exigirAgente(ctx);
    return await corregirNucleo(ctx, args);
  },
});

/**
 * Publica el borrador EXACTAMENTE en la revisión que el agente vio. El publicado
 * anterior se reemplaza y su PDF se borra recién después, si nadie lo usa.
 */
export const publicar = mutation({
  args: { mes: v.string(), revision: v.number() },
  handler: async (ctx, args) => {
    await exigirAgente(ctx);
    return await publicarNucleo(ctx, args);
  },
});

// ───────────────────────────── Lectura (pantalla) ─────────────────────────────

/** Lista de meses, del más nuevo al más viejo. Sin datos completos. */
export const listar = query({
  args: {},
  handler: async (ctx) => {
    await exigirAgente(ctx);
    const filas = await ctx.db.query("reportesMensuales").collect();
    return filas
      .filter((f) => f.publicado || f.borrador)
      .sort((a, b) => (a.mes < b.mes ? 1 : -1))
      .map((f) => ({
        mes: f.mes,
        publicado: f.publicado
          ? {
              publicadoEn: f.publicado.publicadoEn,
              archivoNombre: f.publicado.archivoNombre,
              mesEtiqueta: f.publicado.datos.mesEtiqueta,
              advertencias: f.publicado.advertencias.length,
              // La fila TOTAL de "Ganancia mensual" en la última columna, tal
              // como está impresa (no se calcula nada).
              ganancia: gananciaImpresa(f.publicado.datos),
            }
          : null,
        borrador: f.borrador ? { cargadoEn: f.borrador.cargadoEn, archivoNombre: f.borrador.archivoNombre } : null,
      }));
  },
});

/** Un mes: el publicado y/o el borrador, sin `archivoId` ni URLs. */
export const obtener = query({
  args: { mes: v.string() },
  handler: async (ctx, { mes }) => {
    await exigirAgente(ctx);
    if (!esMesValido(mes)) return null;
    const fila = await filaDelMes(ctx, mes);
    if (!fila) return null;
    return {
      mes: fila.mes,
      publicado: fila.publicado ? publicadoParaCliente(fila.publicado) : null,
      borrador: fila.borrador ? borradorParaCliente(fila.borrador) : null,
    };
  },
});

// ───────────────────────────── Interna: descarga autenticada ─────────────────────────────

/**
 * La usa SÓLO el HTTP action de descarga (`http.ts`). La identidad viaja en el
 * bearer token del request y Convex la propaga a esta query.
 *
 * Devuelve un estado HTTP en vez de lanzar, para que el action responda 401
 * (sin sesión), 403 (con sesión pero no agente activo) o 404 (no hay ese
 * archivo). El `archivoId` se resuelve desde la fila del mes: el cliente NUNCA
 * manda un id de storage, así que sólo se puede bajar el PDF de ese reporte.
 */
export const archivoParaDescarga = internalQuery({
  args: { mes: v.string(), cual: v.union(v.literal("publicado"), v.literal("borrador")) },
  handler: async (ctx, { mes, cual }) => {
    const identidad = await ctx.auth.getUserIdentity();
    if (!identidad) return { estado: 401 as const };
    const resolved = await resolveRole(ctx);
    if (!resolved || resolved.rol !== "agente") return { estado: 403 as const };
    if (!esMesValido(mes)) return { estado: 404 as const };
    const fila = await filaDelMes(ctx, mes);
    const version = cual === "publicado" ? fila?.publicado : fila?.borrador;
    if (!version) return { estado: 404 as const };
    return { estado: 200 as const, archivoId: version.archivoId, mes };
  },
});
