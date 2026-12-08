/**
 * REC-174 · Esquema zod del ARCHIVO DE CARGA del reporte mensual (cambio 3).
 *
 * Claude Code transcribe el PDF a un JSON con esta forma y
 * `scripts/importar-reporte.mjs` lo valida contra este esquema ANTES de tocar
 * ningún deployment. `EsquemaDatosV2` es espejo de `reporteDatosValidator`
 * (reporteMensualModelo.ts): mismas claves (lo vigila el test), con una sola
 * diferencia de unidad: acá los montos van en pesos/dólares con decimales.
 * `EsquemaDatosV1` es el formato de mayo-26 y se sigue aceptando tal cual.
 *
 * El archivo DECLARA esa unidad (`montos: "unidades"`). Lo que se guarda en
 * Convex va en centavos, y la conversión la hace el importador una sola vez: un
 * JSON sin esa marca —por ejemplo, datos ya convertidos— se rechaza, así una
 * segunda ejecución nunca multiplica por 100 dos veces.
 */

import { z } from "zod";

const num = z.number().nullable();
const texto = z.string().nullable();
const moneda = z.enum(["ARS", "USD"]);

const indicador = z.strictObject({
  indicador: z.string(),
  unidad: z.enum(["CANTIDAD", "ARS", "PORCENTAJE"]),
  actual: num,
  mesAnterior: num,
  varMesAnterior: num,
  seisMeses: num,
  varSeisMeses: num,
  doceMeses: num,
  varDoceMeses: num,
});

const serie = z.strictObject({
  meses: z.array(z.string()),
  filas: z.array(
    z.strictObject({
      concepto: z.string(),
      moneda,
      rol: z.enum(["DETALLE", "SUBTOTAL", "TOTAL"]),
      valores: z.array(num),
    }),
  ),
  comentarios: texto,
});

/** v2: historia de autos (cantidades, sin moneda ni centavos). */
const serieCantidad = z.strictObject({
  meses: z.array(z.string()),
  filas: z.array(
    z.strictObject({
      concepto: z.string(),
      rol: z.enum(["DETALLE", "SUBTOTAL", "TOTAL"]),
      valores: z.array(num),
    }),
  ),
  comentarios: texto,
});

/** v2: Actividad (autos / general) y Rendimiento. */
const tablaActividad = z.strictObject({
  periodos: z.strictObject({
    mensual: texto,
    anual: z.string(),
    seisMeses: z.string(),
    doceMeses: z.string(),
  }),
  filas: z.array(
    z.strictObject({
      indicador: z.string(),
      unidad: z.enum(["CANTIDAD", "ARS", "PORCENTAJE"]),
      mensual: num,
      anual: num,
      seisMeses: num,
      varSeisMeses: num,
      doceMeses: num,
      varDoceMeses: num,
    }),
  ),
});

/** v1: las tablas de mayo-26. Sin las claves de v2 (strict las rechaza). */
export const EsquemaDatosV1 = z.strictObject({
  titulo: z.string(),
  mesEtiqueta: z.string(),
  mesDetectado: texto,
  autos: z
    .strictObject({
      etiquetaAnterior: z.string(),
      etiquetaActual: z.string(),
      companias: z.array(
        z.strictObject({ nombre: z.string(), anterior: num, actual: num, diferencia: num }),
      ),
      total: z.strictObject({ anterior: num, actual: num, diferencia: num }),
      interanual: z
        .strictObject({
          etiquetaAnterior: z.string(),
          etiquetaActual: z.string(),
          anterior: num,
          actual: num,
          diferencia: num,
        })
        .nullable(),
    })
    .nullable(),
  carteraFedpat: z
    .strictObject({
      periodos: z.strictObject({
        actual: z.string(),
        mesAnterior: z.string(),
        seisMeses: z.string(),
        doceMeses: z.string(),
      }),
      general: z.array(indicador),
      autos: z.array(indicador),
      ramos: z.array(
        z.strictObject({
          codigo: z.string(),
          descripcion: z.string(),
          certificados: num,
          varCertificados: num,
          primaAnualizada: num,
          participacion: num,
          varPrimaAnualizada: num,
          primaCobrada: num,
          pagoSiniestros: num,
          siniestralidad: num,
          varSiniestralidad: num,
        }),
      ),
    })
    .nullable(),
  cashFlow: serie.nullable(),
  gastosFijos: serie.nullable(),
  ganancia: serie.nullable(),
  logan: z
    .strictObject({
      titulo: z.string(),
      encabezados: z.array(z.string()),
      filas: z.array(
        z.strictObject({ etiqueta: z.string(), celdas: z.array(texto), esTotal: z.boolean() }),
      ),
      comentarios: texto,
    })
    .nullable(),
  reclamos: z
    .strictObject({
      conteos: z.array(z.strictObject({ estado: z.string(), cantidad: num })),
      tarjetas: z.array(
        z.strictObject({ columna: z.string(), titulo: z.string(), etiquetas: z.array(z.string()) }),
      ),
      comentarios: texto,
    })
    .nullable(),
});

/**
 * v2 (oct-26): v1 + las cinco tablas nuevas, OBLIGATORIAS y nullable. Un v2
 * nunca omite una tabla en silencio: si el PDF del mes no la trae, va `null`.
 * Es el espejo de `reporteDatosValidator` (donde son opcionales, por las filas
 * v1 ya guardadas).
 */
export const EsquemaDatosV2 = z.strictObject({
  ...EsquemaDatosV1.shape,
  autosHistoria: serieCantidad.nullable(),
  actividadAutos: tablaActividad.nullable(),
  actividadGeneral: tablaActividad.nullable(),
  rendimiento: tablaActividad.nullable(),
  facturacionGrupo: serie.nullable(),
});

export const FORMATO_V1 = "reporte-mensual/v1";
export const FORMATO_V2 = "reporte-mensual/v2";

const cabecera = {
  mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "mes tiene que ser AAAA-MM"),
  montos: z.literal("unidades"),
  advertencias: z.array(z.string()),
};

export const EsquemaArchivoCarga = z.discriminatedUnion("formato", [
  z.strictObject({ formato: z.literal(FORMATO_V1), ...cabecera, datos: EsquemaDatosV1 }),
  z.strictObject({ formato: z.literal(FORMATO_V2), ...cabecera, datos: EsquemaDatosV2 }),
]);

export type ArchivoCarga = z.infer<typeof EsquemaArchivoCarga>;
