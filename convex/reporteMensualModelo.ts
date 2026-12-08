/**
 * REC-165 / REC-174 · Reporte mensual: el MODELO, sin servidor.
 *
 * Un PDF "Resumen Mensual BEPS" por mes → Claude Code lo transcribe a un JSON →
 * `scripts/importar-reporte.mjs` lo carga como BORRADOR → el agente lo revisa →
 * se publica. (Cambio 3, 14-oct: sin API key en el CRM, la lectura la hace
 * Claude Code fuera del servidor.) Este archivo tiene sólo lo que no depende de
 * Convex en runtime: los validadores, el pasaje a centavos, los chequeos de
 * totales y las reglas de la máquina de estados. Lo testea
 * `scripts/reporte-mensual.test.mjs`.
 *
 * ── Reglas que no se negocian ─────────────────────────────────────────────────
 *
 *  1. **El archivo es la autoridad.** Se guarda lo que el PDF IMPRIME, incluidas
 *     las diferencias y variaciones. Nunca se reemplaza un número impreso por uno
 *     calculado: si un total no cierra, se agrega una ADVERTENCIA y el número
 *     queda como vino.
 *  2. **`null` ≠ 0.** Una celda con "-" o vacía es `null` ("sin dato"); un 0
 *     impreso es 0.
 *  3. **Montos en centavos enteros** (ARS y USD), para que las sumas de control
 *     sean exactas. El JSON de entrada los trae en UNIDADES y declarado así
 *     (`montos: "unidades"`); la conversión ocurre UNA vez, en el importador.
 *  4. **Borrador y publicado separados.** Cargar un mes ya publicado crea un
 *     borrador; el publicado y su original siguen intactos hasta que se confirma
 *     el reemplazo.
 *  5. **`secuencia` monótona por mes.** De ella salen `carga` (cada carga de un
 *     borrador) y `revision` (cada cambio del borrador). Nunca se reinicia —ni
 *     al descartar ni al publicar—, así que un valor viejo nunca vuelve a valer:
 *     una confirmación sobre un borrador anterior se rechaza aunque el borrador
 *     se haya reemplazado o borrado en el medio, y la pantalla descarta las
 *     ediciones locales de una carga que ya no está.
 */

import { v, type Infer } from "convex/values";

// ───────────────────────────── Validadores ─────────────────────────────

/** Número impreso, o `null` si la celda dice "-" o está vacía. */
const num = v.union(v.number(), v.null());
const texto = v.union(v.string(), v.null());

export const monedaValidator = v.union(v.literal("ARS"), v.literal("USD"));

/** Pág. 1 — Comparativa ramo automotores intercompañía. Cantidades de autos. */
const autosValidator = v.object({
  etiquetaAnterior: v.string(), // "Cant. autos Abril"
  etiquetaActual: v.string(), // "Cant. autos Mayo"
  companias: v.array(
    v.object({ nombre: v.string(), anterior: num, actual: num, diferencia: num }),
  ),
  total: v.object({ anterior: num, actual: num, diferencia: num }),
  interanual: v.union(
    v.null(),
    v.object({
      etiquetaAnterior: v.string(), // tal como está impreso ("Junio 2025")
      etiquetaActual: v.string(),
      anterior: num,
      actual: num,
      diferencia: num,
    }),
  ),
});

/**
 * Una fila de "Cartera Vigente". `unidad` decide cómo se leen los valores:
 * CANTIDAD (asegurados, pólizas), ARS (prima, en centavos) o PORCENTAJE (fuera
 * de norma, RC ampliada: 39.2 = 39,2%). Las variaciones son las IMPRESAS: en %
 * para CANTIDAD/ARS y en puntos para PORCENTAJE.
 */
const indicadorValidator = v.object({
  indicador: v.string(),
  unidad: v.union(v.literal("CANTIDAD"), v.literal("ARS"), v.literal("PORCENTAJE")),
  actual: num,
  mesAnterior: num,
  varMesAnterior: num,
  seisMeses: num,
  varSeisMeses: num,
  doceMeses: num,
  varDoceMeses: num,
});

/** Pág. 2 — Datos cartera FedPat. */
const carteraFedpatValidator = v.object({
  periodos: v.object({
    actual: v.string(), // "05-2026"
    mesAnterior: v.string(),
    seisMeses: v.string(),
    doceMeses: v.string(),
  }),
  general: v.array(indicadorValidator),
  autos: v.array(indicadorValidator),
  ramos: v.array(
    v.object({
      codigo: v.string(),
      descripcion: v.string(),
      certificados: num,
      varCertificados: num, // % impreso
      primaAnualizada: num, // centavos ARS
      participacion: num, // % impreso
      varPrimaAnualizada: num, // % impreso
      primaCobrada: num, // centavos ARS
      pagoSiniestros: num, // centavos ARS
      siniestralidad: num, // % impreso
      varSiniestralidad: num, // impreso
    }),
  ),
});

/**
 * Una tabla "por meses" (cash flow, gastos fijos, ganancia): las columnas de
 * meses que trae el PDF y una fila por concepto. `rol` es sólo de
 * presentación: DETALLE (fila común), SUBTOTAL (Cartera, Fact.) o TOTAL.
 */
const serieValidator = v.object({
  meses: v.array(v.string()),
  filas: v.array(
    v.object({
      concepto: v.string(),
      moneda: monedaValidator,
      rol: v.union(v.literal("DETALLE"), v.literal("SUBTOTAL"), v.literal("TOTAL")),
      valores: v.array(num), // centavos, uno por mes
    }),
  ),
  comentarios: texto,
});

/**
 * Pág. 6 — Cuadro Logan. Sus columnas no tienen encabezado en el PDF, así que
 * se guardan como TEXTO impreso, sin interpretar (no se sabe qué es cada una).
 */
const loganValidator = v.object({
  titulo: v.string(),
  encabezados: v.array(v.string()),
  filas: v.array(
    v.object({ etiqueta: v.string(), celdas: v.array(texto), esTotal: v.boolean() }),
  ),
  comentarios: texto,
});

/** Pág. 6 — Reclamos: los contadores y las tarjetas del tablero, tal cual. */
const reclamosValidator = v.object({
  conteos: v.array(v.object({ estado: v.string(), cantidad: num })),
  tarjetas: v.array(
    v.object({ columna: v.string(), titulo: v.string(), etiquetas: v.array(v.string()) }),
  ),
  comentarios: texto,
});

/**
 * Formato v2 (oct-26) — Pág. 1, historia mensual de autos por compañía
 * (dic. del año anterior → dic.): CANTIDADES, sin moneda y sin centavos.
 * "Acumulado anual" es una columna más de `meses` (`null` donde está vacía).
 */
const serieCantidadValidator = v.object({
  meses: v.array(v.string()),
  filas: v.array(
    v.object({
      concepto: v.string(),
      rol: v.union(v.literal("DETALLE"), v.literal("SUBTOTAL"), v.literal("TOTAL")),
      valores: v.array(num),
    }),
  ),
  comentarios: texto,
});

/**
 * Formato v2 — Actividad (autos y general) y Rendimiento de la cartera FedPat.
 * Columnas: valor mensual, valor anual, anual a 6 m (+ var.) y anual a 12 m
 * (+ var.). Rendimiento no tiene columna mensual: `periodos.mensual` y cada
 * `mensual` van `null`. `unidad` y variaciones como en `indicadorValidator`.
 */
const tablaActividadValidator = v.object({
  periodos: v.object({
    mensual: texto, // "10-2026"; null si la tabla no trae columna mensual
    anual: v.string(), // "11-2025 a 10-2026"
    seisMeses: v.string(),
    doceMeses: v.string(),
  }),
  filas: v.array(
    v.object({
      indicador: v.string(),
      unidad: v.union(v.literal("CANTIDAD"), v.literal("ARS"), v.literal("PORCENTAJE")),
      mensual: num,
      anual: num,
      seisMeses: num,
      varSeisMeses: num,
      doceMeses: num,
      varDoceMeses: num,
    }),
  ),
});

export const reporteDatosValidator = v.object({
  titulo: v.string(), // "Resumen Mensual BEPS"
  mesEtiqueta: v.string(), // "Mayo-26", como está impreso
  mesDetectado: texto, // "2026-05", lo que la IA entiende que es el mes
  autos: v.union(autosValidator, v.null()),
  carteraFedpat: v.union(carteraFedpatValidator, v.null()),
  cashFlow: v.union(serieValidator, v.null()),
  gastosFijos: v.union(serieValidator, v.null()),
  ganancia: v.union(serieValidator, v.null()),
  logan: v.union(loganValidator, v.null()),
  reclamos: v.union(reclamosValidator, v.null()),
  // Formato v2. AUSENTE (`undefined`) = carga v1, donde la tabla no existía;
  // `null` = carga v2 cuyo PDF no la trae ese mes.
  autosHistoria: v.optional(v.union(serieCantidadValidator, v.null())),
  actividadAutos: v.optional(v.union(tablaActividadValidator, v.null())),
  actividadGeneral: v.optional(v.union(tablaActividadValidator, v.null())),
  rendimiento: v.optional(v.union(tablaActividadValidator, v.null())),
  facturacionGrupo: v.optional(v.union(serieValidator, v.null())),
});

export type ReporteDatos = Infer<typeof reporteDatosValidator>;
export type Serie = Infer<typeof serieValidator>;
export type SerieCantidad = Infer<typeof serieCantidadValidator>;
export type TablaActividad = Infer<typeof tablaActividadValidator>;
export type Indicador = Infer<typeof indicadorValidator>;

/** Quién transcribió el PDF. Hoy, sólo Claude Code (cambio 3). */
export const fuenteValidator = v.literal("CLAUDE_CODE");

export const borradorValidator = v.object({
  archivoId: v.id("_storage"),
  archivoNombre: v.string(),
  fuente: fuenteValidator,
  cargadoEn: v.number(),
  /** Identidad de ESTA carga (un valor de `secuencia`): nunca se reutiliza. */
  carga: v.number(),
  revision: v.number(),
  datos: reporteDatosValidator,
  advertencias: v.array(v.string()),
});

export const publicadoValidator = v.object({
  archivoId: v.id("_storage"),
  archivoNombre: v.string(),
  fuente: fuenteValidator,
  cargadoEn: v.number(),
  publicadoEn: v.number(),
  revision: v.number(),
  datos: reporteDatosValidator,
  advertencias: v.array(v.string()),
});

export type Borrador = Infer<typeof borradorValidator>;
export type Publicado = Infer<typeof publicadoValidator>;

// ───────────────────────────── Mes ─────────────────────────────

export const MES_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function esMesValido(mes: string): boolean {
  return MES_RE.test(mes);
}

const NOMBRES_MES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

/** "2026-05" → "Mayo 2026". */
export function nombreMes(mes: string): string {
  if (!esMesValido(mes)) return mes;
  const [a, m] = mes.split("-");
  const n = NOMBRES_MES[Number(m) - 1];
  return `${n[0].toUpperCase()}${n.slice(1)} ${a}`;
}

// ───────────────────────────── Archivo ─────────────────────────────

export const PDF_MAX_BYTES = 10 * 1024 * 1024;

/** Motivo de rechazo del archivo subido, o `null`. Contra la metadata REAL. */
export function motivoRechazoPdf(size: number, contentType: string): string | null {
  if (contentType !== "application/pdf") return "El archivo tiene que ser un PDF.";
  if (size <= 0) return "El archivo está vacío.";
  if (size > PDF_MAX_BYTES) return "El PDF supera los 10 MB.";
  return null;
}

// ───────────────────────────── Centavos ─────────────────────────────

/** Unidades → centavos enteros. `null` sigue siendo `null`. */
export function aCentavos(n: number | null): number | null {
  if (n === null) return null;
  return Math.round(n * 100);
}

/**
 * Lo que devuelve la IA (montos en unidades, con decimales) → lo que se guarda
 * (montos en centavos). Cantidades y porcentajes NO se tocan. Es la única
 * transformación entre la lectura y la base: no recalcula nada.
 */
export function aCentavosReporte(d: ReporteDatos): ReporteDatos {
  const serie = (s: Serie | null): Serie | null =>
    s && { ...s, filas: s.filas.map((f) => ({ ...f, valores: f.valores.map(aCentavos) })) };
  const indicador = (i: Indicador): Indicador =>
    i.unidad !== "ARS"
      ? i
      : {
          ...i,
          actual: aCentavos(i.actual),
          mesAnterior: aCentavos(i.mesAnterior),
          seisMeses: aCentavos(i.seisMeses),
          doceMeses: aCentavos(i.doceMeses),
        };
  const actividad = (t: TablaActividad | null): TablaActividad | null =>
    t && {
      ...t,
      filas: t.filas.map((f) =>
        f.unidad !== "ARS"
          ? f
          : {
              ...f,
              mensual: aCentavos(f.mensual),
              anual: aCentavos(f.anual),
              seisMeses: aCentavos(f.seisMeses),
              doceMeses: aCentavos(f.doceMeses),
            },
      ),
    };
  // Las claves v2 sólo se tocan si están: una carga v1 sale sin ellas.
  const v2: Partial<ReporteDatos> = {};
  if (d.actividadAutos !== undefined) v2.actividadAutos = actividad(d.actividadAutos);
  if (d.actividadGeneral !== undefined) v2.actividadGeneral = actividad(d.actividadGeneral);
  if (d.rendimiento !== undefined) v2.rendimiento = actividad(d.rendimiento);
  if (d.facturacionGrupo !== undefined) v2.facturacionGrupo = serie(d.facturacionGrupo);
  return {
    ...d,
    ...v2,
    carteraFedpat: d.carteraFedpat && {
      ...d.carteraFedpat,
      general: d.carteraFedpat.general.map(indicador),
      autos: d.carteraFedpat.autos.map(indicador),
      ramos: d.carteraFedpat.ramos.map((r) => ({
        ...r,
        primaAnualizada: aCentavos(r.primaAnualizada),
        primaCobrada: aCentavos(r.primaCobrada),
        pagoSiniestros: aCentavos(r.pagoSiniestros),
      })),
    },
    cashFlow: serie(d.cashFlow),
    gastosFijos: serie(d.gastosFijos),
    ganancia: serie(d.ganancia),
  };
}

// ───────────────────────────── Chequeos (advertencias) ─────────────────────────────

/** Para encontrar filas por su concepto impreso sin depender de mayúsculas ni tildes. */
export function normalizarConcepto(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function suma(xs: (number | null)[]): number | null {
  const presentes = xs.filter((x): x is number => x !== null);
  return presentes.length ? presentes.reduce((a, b) => a + b, 0) : null;
}

const fmt = (n: number) => n.toLocaleString("es-AR");

/**
 * Sumas de control sobre lo que el PDF trae impreso. Devuelve ADVERTENCIAS:
 * nunca corrige. Si una fila no aparece con el nombre esperado, el chequeo se
 * saltea (no es un error que el PDF cambie).
 *
 * Tolerancia: 0 en cantidades; en montos, 1 centavo por sumando (redondeos de
 * la planilla original).
 */
export function chequearTotales(d: ReporteDatos, mesElegido: string): string[] {
  const out: string[] = [];

  if (d.mesDetectado && d.mesDetectado !== mesElegido) {
    out.push(
      `El PDF parece ser de ${nombreMes(d.mesDetectado)}, pero se subió como ${nombreMes(mesElegido)}.`,
    );
  }

  // Autos: total = suma por compañía; diferencia = actual − anterior.
  if (d.autos) {
    const a = d.autos;
    for (const k of ["anterior", "actual"] as const) {
      const s = suma(a.companias.map((c) => c[k]));
      if (s !== null && a.total[k] !== null && s !== a.total[k]) {
        out.push(`Autos: el TOTAL ${k} impreso es ${fmt(a.total[k]!)}, pero la suma por compañía da ${fmt(s)}.`);
      }
    }
    const filas = [...a.companias, { nombre: "TOTAL", ...a.total }];
    if (a.interanual) filas.push({ nombre: "Interanual", ...a.interanual });
    for (const f of filas) {
      if (f.anterior !== null && f.actual !== null && f.diferencia !== null && f.actual - f.anterior !== f.diferencia) {
        out.push(`Autos (${f.nombre}): la diferencia impresa es ${fmt(f.diferencia)}, pero ${fmt(f.actual)} − ${fmt(f.anterior)} = ${fmt(f.actual - f.anterior)}.`);
      }
    }
  }

  const fila = (s: Serie, pred: (c: string) => boolean) =>
    s.filas.find((f) => pred(normalizarConcepto(f.concepto)));
  const cerca = (a: number, b: number, sumandos: number) => Math.abs(a - b) <= Math.max(1, sumandos);

  // Cash flow: "Cartera" = suma de las filas "Fact. …".
  if (d.cashFlow) {
    const s = d.cashFlow;
    const cartera = fila(s, (c) => c === "cartera");
    const facts = s.filas.filter((f) => normalizarConcepto(f.concepto).startsWith("fact"));
    if (cartera && facts.length) {
      s.meses.forEach((mes, i) => {
        const tot = suma(facts.map((f) => f.valores[i] ?? null));
        const imp = cartera.valores[i] ?? null;
        if (tot !== null && imp !== null && !cerca(tot, imp, facts.length)) {
          out.push(`Cash flow (${mes}): "Cartera" impresa ${fmtMonto(imp)} ≠ suma de facturación ${fmtMonto(tot)}.`);
        }
      });
    }
  }

  // Gastos fijos: Total fijos = suma de gastos; Fact-Fijos = Fact − Total fijos.
  if (d.gastosFijos) {
    const s = d.gastosFijos;
    const fact = fila(s, (c) => c === "fact");
    const total = fila(s, (c) => c === "total fijos");
    const neto = fila(s, (c) => c === "fact fijos");
    const gastos = s.filas.filter((f) => f.rol === "DETALLE" && f !== fact);
    s.meses.forEach((mes, i) => {
      if (total) {
        const sum = suma(gastos.map((g) => g.valores[i] ?? null));
        const imp = total.valores[i] ?? null;
        if (sum !== null && imp !== null && !cerca(sum, imp, gastos.length)) {
          out.push(`Gastos fijos (${mes}): "Total fijos" impreso ${fmtMonto(imp)} ≠ suma de gastos ${fmtMonto(sum)}.`);
        }
      }
      if (fact && total && neto) {
        const [f, t, n] = [fact.valores[i], total.valores[i], neto.valores[i]];
        if (f != null && t != null && n != null && !cerca(f - t, n, 2)) {
          out.push(`Gastos fijos (${mes}): "Fact-Fijos" impreso ${fmtMonto(n)} ≠ Fact. − Total fijos ${fmtMonto(f - t)}.`);
        }
      }
    });
  }

  // Ganancia: Total = suma de las demás filas.
  if (d.ganancia) {
    const s = d.ganancia;
    const total = s.filas.find((f) => f.rol === "TOTAL");
    const resto = s.filas.filter((f) => f.rol !== "TOTAL");
    if (total) {
      s.meses.forEach((mes, i) => {
        const sum = suma(resto.map((r) => r.valores[i] ?? null));
        const imp = total.valores[i] ?? null;
        if (sum !== null && imp !== null && !cerca(sum, imp, resto.length)) {
          out.push(`Ganancia (${mes}): el Total impreso ${fmtMonto(imp)} ≠ suma ${fmtMonto(sum)}.`);
        }
      });
    }
  }

  // Historia de autos (v2). Las columnas DESPUÉS del mes del reporte son
  // futuras: lo que traigan (vacío o un 0 de fórmula) no se chequea. La BASE
  // (dic. del año anterior, "Dic. 2025") no tiene neto y no entra en el
  // acumulado. Se reconoce por el RÓTULO, no por la posición: hay capturas
  // recortadas que empiezan directo en Enero (sep-26).
  if (d.autosHistoria) {
    const h = d.autosHistoria;
    const norm = h.meses.map(normalizarConcepto);
    const inicio = norm[0] !== undefined && norm[0].startsWith("dic") && norm[0] !== "diciembre" ? 1 : 0;
    const jAcum = norm.findIndex((m) => m.startsWith("acumulado"));
    const nombre = NOMBRES_MES[Number(mesElegido.slice(5, 7)) - 1];
    // El mes del reporte: la ÚLTIMA columna con ese nombre (en diciembre, la
    // base "Dic. 2025" no se confunde porque no se llama "diciembre").
    const jMes = nombre ? norm.lastIndexOf(nombre) : -1;
    const total = h.filas.find((f) => f.rol === "TOTAL" && normalizarConcepto(f.concepto).startsWith("total"));
    const netos = h.filas.find((f) => normalizarConcepto(f.concepto).startsWith("netos"));
    const companias = h.filas.filter((f) => f.rol === "DETALLE" && f !== netos);
    const hasta = jMes >= 0 ? jMes : h.meses.length - 1;
    for (let j = 0; j <= hasta; j++) {
      if (j === jAcum) continue;
      if (total) {
        const s = suma(companias.map((c) => c.valores[j] ?? null));
        const imp = total.valores[j] ?? null;
        if (s !== null && imp !== null && s !== imp) {
          out.push(`Historia de autos (${h.meses[j]}): el total impreso es ${fmt(imp)}, pero la suma por compañía da ${fmt(s)}.`);
        }
      }
    }
    if (jMes >= 0 && total && netos) {
      for (let j = 1; j <= jMes; j++) {
        const [t, t0, n] = [total.valores[j] ?? null, total.valores[j - 1] ?? null, netos.valores[j] ?? null];
        if (t !== null && t0 !== null && n !== null && t - t0 !== n) {
          out.push(`Historia de autos (${h.meses[j]}): el neto impreso es ${fmt(n)}, pero ${fmt(t)} − ${fmt(t0)} = ${fmt(t - t0)}.`);
        }
      }
      const acum = jAcum >= 0 ? (netos.valores[jAcum] ?? null) : null;
      const s = suma(netos.valores.slice(inicio, jMes + 1));
      if (acum !== null && s !== null && acum !== s) {
        out.push(`Historia de autos: el acumulado anual impreso es ${fmt(acum)}, pero la suma de los netos hasta ${h.meses[jMes]} da ${fmt(s)}.`);
      }
    }
    if (jMes >= 0 && total && d.autos) {
      const t = total.valores[jMes] ?? null;
      const a = d.autos.total.actual;
      if (t !== null && a !== null && t !== a) {
        out.push(`Historia de autos (${h.meses[jMes]}): el total es ${fmt(t)}, pero la comparativa del mes dice ${fmt(a)}.`);
      }
    }
  }

  // Cartera por ramo: la participación tiene que sumar ~100%.
  if (d.carteraFedpat && d.carteraFedpat.ramos.length) {
    const p = suma(d.carteraFedpat.ramos.map((r) => r.participacion));
    if (p !== null && Math.abs(p - 100) > 0.5) {
      out.push(`Cartera por ramo: la participación suma ${p.toFixed(2)}%, no 100%.`);
    }
  }

  return out;
}

function fmtMonto(centavos: number): string {
  return (centavos / 100).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// ───────────────────────────── Máquina de estados ─────────────────────────────

/** Por qué NO se puede publicar, o `null` si se puede. */
export function motivoNoPublicable(borrador: Pick<Borrador, "revision"> | undefined, revisionVista: number): string | null {
  if (!borrador) return "No hay un borrador para publicar.";
  if (borrador.revision !== revisionVista) {
    return "El borrador cambió desde que lo revisaste. Recargá y revisalo de nuevo.";
  }
  return null;
}

export type Ruta = (string | number)[];

/**
 * Valores posibles de los campos "de interpretación". Se pueden corregir (la IA
 * puede leer mal una moneda o una unidad: M3 de la auditoría), pero SÓLO a uno
 * de estos valores: un texto libre ahí rompería cómo se leen los números.
 */
export const OPCIONES_ENUM = {
  moneda: ["ARS", "USD"],
  unidad: ["CANTIDAD", "ARS", "PORCENTAJE"],
  rol: ["DETALLE", "SUBTOTAL", "TOTAL"],
} as const;

/**
 * Los valores de un indicador que dependen de su `unidad` (ARS = centavos).
 * `mensual`/`anual` son de las tablas de actividad (v2); en cada fila se
 * reescalan sólo las claves que tiene.
 */
const VALORES_INDICADOR = ["actual", "mesAnterior", "mensual", "anual", "seisMeses", "doceMeses"] as const;

/**
 * Corrección de UNA celda del borrador. Devuelve una copia; no muta.
 *
 * Toda hoja del modelo se puede corregir —números, etiquetas, períodos, textos
 * y también `moneda`/`unidad`/`rol`— pero nunca la FORMA: no agrega ni borra
 * claves ni filas, y cada valor tiene que ser del tipo de esa hoja:
 *   - número/`null` en las hojas numéricas;
 *   - texto en las de texto (`null` sólo en las que lo admiten: comentarios,
 *     mes detectado y las celdas del cuadro Logan);
 *   - `moneda`/`unidad`/`rol`: sólo un valor de `OPCIONES_ENUM`.
 *
 * Cambiar la `unidad` de un indicador entre ARS y otra REESCALA sus cuatro
 * valores, porque ARS se guarda en centavos: si la IA marcó la prima como
 * CANTIDAD (123456789) y se corrige a ARS, el monto pasa a 12345678900 centavos
 * y se sigue leyendo $ 123.456.789,00. `moneda` (ARS↔USD) no reescala: las dos
 * van en centavos. El patch de Convex vuelve a validar contra el schema igual.
 */
export function aplicarCorreccion(datos: ReporteDatos, ruta: Ruta, valor: number | string | null): ReporteDatos {
  if (ruta.length === 0) throw new Error("Ruta vacía.");
  const ultima = ruta[ruta.length - 1];
  if (ultima === "esTotal") throw new Error("Ese campo no se corrige desde la revisión.");
  if (typeof valor === "number" && !Number.isFinite(valor)) throw new Error("Número inválido.");

  const copia = structuredClone(datos) as unknown as Record<string | number, unknown>;
  let nodo: unknown = copia;
  for (const paso of ruta.slice(0, -1)) {
    if (nodo === null || typeof nodo !== "object" || !(paso in (nodo as object))) {
      throw new Error("Ruta inexistente.");
    }
    nodo = (nodo as Record<string | number, unknown>)[paso];
  }
  if (nodo === null || typeof nodo !== "object" || !(ultima in (nodo as object))) {
    throw new Error("Ruta inexistente.");
  }
  const obj = nodo as Record<string | number, unknown>;
  const actual = obj[ultima];

  // Campos de interpretación: sólo valores conocidos.
  if (typeof ultima === "string" && ultima in OPCIONES_ENUM) {
    const opciones = OPCIONES_ENUM[ultima as keyof typeof OPCIONES_ENUM] as readonly string[];
    if (typeof valor !== "string" || !opciones.includes(valor)) {
      throw new Error(`Valor inválido para ${ultima}: tiene que ser ${opciones.join(", ")}.`);
    }
    if (ultima === "unidad" && valor !== actual && (valor === "ARS" || actual === "ARS")) {
      const factor = valor === "ARS" ? 100 : 1 / 100;
      for (const k of VALORES_INDICADOR) {
        const x = obj[k];
        if (typeof x === "number") obj[k] = valor === "ARS" ? Math.round(x * factor) : x * factor;
      }
    }
    obj[ultima] = valor;
    return copia as unknown as ReporteDatos;
  }

  const esNumerico = typeof actual === "number" || (actual === null && !esCampoTexto(ruta));
  const esTexto = typeof actual === "string" || (actual === null && esCampoTexto(ruta));
  const okTipo =
    valor === null
      ? esNumerico || esCampoTexto(ruta)
      : typeof valor === "number"
        ? esNumerico
        : esTexto;
  if (!okTipo) throw new Error("El valor no es del tipo de esa celda.");
  obj[ultima] = valor;
  return copia as unknown as ReporteDatos;
}

/** Las únicas hojas `string | null` del modelo (para desempatar un `null`). */
function esCampoTexto(ruta: Ruta): boolean {
  const ult = ruta[ruta.length - 1];
  if (ult === "comentarios" || ult === "mesDetectado") return true;
  // actividad*.periodos.mensual (v2): la filas[i].mensual es NUMÉRICA.
  if (ult === "mensual" && ruta[ruta.length - 2] === "periodos") return true;
  // logan.filas[i].celdas[j]
  return ruta[0] === "logan" && ruta[2] !== undefined && ruta[3] === "celdas";
}
