/**
 * REC-165 / REC-174 · Reporte mensual: lo que tiene que valer aunque nadie mire.
 *
 *  1. Máquina de estados, ejecutando los núcleos REALES de las mutations contra
 *     una base en memoria: carga y reemplazo de borradores, simulación que no
 *     escribe, cargas rechazadas que no tocan nada, `revision` vieja,
 *     carga/revision que no se reutilizan y conservación de archivos.
 *  1b. Importador (cambio 3): `--validar` no toca Convex, `--simular` hace UNA
 *     llamada en dryRun sin subir, la conversión a centavos ocurre una vez, y
 *     cualquier falla después de subir el PDF lo limpia.
 *  2. Descarga (M1): sin sesión → 401; ninguna función devuelve una URL de
 *     storage; el HTTP action no acepta un id de storage.
 *  3. Datos: centavos, `null` ≠ 0, chequeos de totales que sólo ADVIERTEN,
 *     correcciones de una celda, y paridad de claves entre el esquema zod de la
 *     lectura y el validador de Convex.
 *  4. Formato de montos/porcentajes/puntos y el parseo de lo que tipea el agente.
 *
 * ⚠️ FIXTURE SINTÉTICA: ni un número ni un nombre del PDF real.
 * Cada guard estático lleva su control (convención de `rutas.test.mjs`).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { registerHooks } from "node:module";

// Los módulos de `convex/` importan sin extensión (`./users`), como los arma el
// bundler de Convex. Para node: probar `.ts` y después `.js`, sólo en relativos.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (e?.code !== "ERR_MODULE_NOT_FOUND" || !/^\.\.?\//.test(specifier)) throw e;
      for (const ext of [".ts", ".js"]) {
        try {
          return next(specifier + ext, context);
        } catch {}
      }
      throw e;
    }
  },
});

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const fuente = (rel) => readFileSync(join(RAIZ, rel), "utf8");
/** El código sin comentarios: los guards no tienen que tropezar con la prosa que explica la regla. */
const sinComentarios = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const modelo = await import("../convex/reporteMensualModelo.ts");
const rm = await import("../convex/reporteMensual.ts");
const { EsquemaDatosV1, EsquemaDatosV2, EsquemaArchivoCarga } = await import("../convex/reporteMensualEsquema.ts");
const importador = await import("./reporte-mensual-carga.mjs");
const fmt = await import("../src/lib/format.ts");
const { ControlEdiciones } = await import("../src/app/(agente)/agente/reporte-mensual/[mes]/edicion.ts");

// ───────────────────────────── Fixture ─────────────────────────────

function datosValidos() {
  return {
    titulo: "Resumen Mensual BEPS",
    mesEtiqueta: "Mayo-26",
    mesDetectado: "2026-05",
    autos: {
      etiquetaAnterior: "Cant. autos Abril",
      etiquetaActual: "Cant. autos Mayo",
      companias: [
        { nombre: "Compañía A", anterior: 100, actual: 110, diferencia: 10 },
        { nombre: "Compañía B", anterior: 20, actual: 20, diferencia: 0 },
      ],
      total: { anterior: 120, actual: 130, diferencia: 10 },
      interanual: { etiquetaAnterior: "Mayo 2025", etiquetaActual: "Mayo 2026", anterior: 90, actual: 130, diferencia: 40 },
    },
    carteraFedpat: {
      periodos: { actual: "05-2026", mesAnterior: "04-2026", seisMeses: "11-2025", doceMeses: "05-2025" },
      general: [
        { indicador: "Asegurados", unidad: "CANTIDAD", actual: 50, mesAnterior: 49, varMesAnterior: 2.04, seisMeses: 45, varSeisMeses: 11.11, doceMeses: 40, varDoceMeses: 25 },
        { indicador: "Prima anualizada", unidad: "ARS", actual: 1000.5, mesAnterior: 900, varMesAnterior: 11.17, seisMeses: null, varSeisMeses: null, doceMeses: 500, varDoceMeses: 100.1 },
      ],
      autos: [
        { indicador: "Fuera de norma", unidad: "PORCENTAJE", actual: 39.2, mesAnterior: 39.5, varMesAnterior: -0.31, seisMeses: 34.5, varSeisMeses: 4.77, doceMeses: 39, varDoceMeses: 0.26 },
      ],
      ramos: [
        { codigo: "1", descripcion: "RAMO UNO", certificados: 10, varCertificados: 5, primaAnualizada: 600, participacion: 60, varPrimaAnualizada: 1, primaCobrada: 300, pagoSiniestros: 0, siniestralidad: 0, varSiniestralidad: 0 },
        { codigo: "2", descripcion: "RAMO DOS", certificados: 5, varCertificados: -5, primaAnualizada: 400, participacion: 40, varPrimaAnualizada: -1, primaCobrada: 200, pagoSiniestros: 100, siniestralidad: 50, varSiniestralidad: 3 },
      ],
    },
    cashFlow: {
      meses: ["Marzo", "Abril", "Mayo"],
      filas: [
        { concepto: "Mes anterior", moneda: "ARS", rol: "DETALLE", valores: [10, 11, 12] },
        { concepto: "Fact. Uno", moneda: "ARS", rol: "DETALLE", valores: [100.25, 200, null] },
        { concepto: "Fact. Dos", moneda: "ARS", rol: "DETALLE", valores: [50, 0, 30.5] },
        { concepto: "Cartera", moneda: "ARS", rol: "SUBTOTAL", valores: [150.25, 200, 30.5] },
        { concepto: "Fondo USD", moneda: "USD", rol: "DETALLE", valores: [7, 8, 9.99] },
        { concepto: "Total", moneda: "ARS", rol: "TOTAL", valores: [999, 998, 997] },
      ],
      comentarios: "Comentario sintético.",
    },
    gastosFijos: {
      meses: ["Marzo", "Abril", "Mayo"],
      filas: [
        { concepto: "Fact.", moneda: "ARS", rol: "SUBTOTAL", valores: [150.25, 200, 30.5] },
        { concepto: "Gasto A", moneda: "ARS", rol: "DETALLE", valores: [50, 60, 10] },
        { concepto: "Gasto B", moneda: "ARS", rol: "DETALLE", valores: [null, 40, 0] },
        { concepto: "Total Fijos", moneda: "ARS", rol: "TOTAL", valores: [50, 100, 10] },
        { concepto: "Fact-Fijos", moneda: "ARS", rol: "TOTAL", valores: [100.25, 100, 20.5] },
      ],
      comentarios: null,
    },
    ganancia: {
      meses: ["Marzo", "Abril", "Mayo"],
      filas: [
        { concepto: "Flujo Cartera (neto)", moneda: "ARS", rol: "DETALLE", valores: [100.25, 100, 20.5] },
        { concepto: "Inversión X", moneda: "ARS", rol: "DETALLE", valores: [10, null, -5.96] },
        { concepto: "Total", moneda: "ARS", rol: "TOTAL", valores: [110.25, 100, 14.54] },
      ],
      comentarios: null,
    },
    logan: {
      titulo: "Cuadro Resumen 2026",
      encabezados: ["", "", "USD"],
      filas: [
        { etiqueta: "Enero", celdas: ["$1.000", null, "UD$1,00"], esTotal: false },
        { etiqueta: "TOTALES", celdas: ["$1.000", null, "UD$1,00"], esTotal: true },
      ],
      comentarios: null,
    },
    reclamos: {
      conteos: [{ estado: "Esperando respuesta", cantidad: 3 }, { estado: "Esperando pago", cantidad: 0 }],
      tarjetas: [{ columna: "Esperando respuesta", titulo: "Caso sintético", etiquetas: ["Etiqueta"] }],
      comentarios: null,
    },
  };
}
/** El JSON que escribe Claude Code (montos en UNIDADES). */
const archivoCarga = () => ({ formato: "reporte-mensual/v1", mes: "2026-05", montos: "unidades", datos: datosValidos(), advertencias: [] });
/** Lo que se GUARDA (montos en centavos). */
const datosGuardados = () => modelo.aCentavosReporte(datosValidos());

// ───────────────────────────── Base en memoria ─────────────────────────────

/**
 * Un ctx mínimo con la semántica que usan los núcleos: `withIndex(...).unique()`,
 * `patch` con `undefined` = borrar el campo (como Convex), metadata de storage,
 * `storage.delete` y el scheduler.
 */
function crearMundo() {
  const filas = new Map();
  const archivos = new Map();
  const borrados = [];
  const agendados = [];
  let n = 0;
  const db = {
    query() {
      let filtro = null;
      const q = {
        withIndex(_indice, cb) {
          const b = { eq: (campo, valor) => ((filtro = [campo, valor]), b) };
          cb(b);
          return q;
        },
        async unique() {
          const r = [...filas.values()].filter((x) => !filtro || x[filtro[0]] === filtro[1]);
          if (r.length > 1) throw new Error("unique() con más de una fila");
          return r[0] ? structuredClone(r[0]) : null;
        },
        async collect() {
          return [...filas.values()].map((x) => structuredClone(x));
        },
      };
      return q;
    },
    async insert(_t, doc) {
      const id = `fila${++n}`;
      filas.set(id, { _id: id, ...structuredClone(doc) });
      return id;
    },
    async patch(id, parcial) {
      const d = filas.get(id);
      for (const [k, v] of Object.entries(parcial)) {
        if (v === undefined) delete d[k];
        else d[k] = structuredClone(v);
      }
    },
    system: { async get(_t, id) { return archivos.get(id) ?? null; } },
  };
  const ctx = {
    db,
    storage: { async delete(id) { borrados.push(id); archivos.delete(id); } },
    scheduler: { async runAfter(_ms, _fn, args) { agendados.push(args); } },
  };
  return {
    ctx,
    borrados,
    agendados,
    archivo(id, contentType = "application/pdf", size = 2048) {
      archivos.set(id, { size, contentType });
      return id;
    },
    existe: (id) => archivos.has(id),
    fila: (mes) => [...filas.values()].find((f) => f.mes === mes),
  };
}

const MES = "2026-05";
/** Carga real de un borrador (lo que hace `cargarBorrador` con el PDF ya subido). */
const cargar = (m, storageId, { mes = MES, datos = datosGuardados(), advertencias = [] } = {}) =>
  rm.cargarBorradorNucleo(m.ctx, { mes, archivoNombre: `${storageId}.pdf`, datos, advertencias, storageId, dryRun: false });
const simular = (m, mes = MES, extra = {}) =>
  rm.cargarBorradorNucleo(m.ctx, { mes, archivoNombre: "x.pdf", datos: datosGuardados(), advertencias: [], dryRun: true, ...extra });
const revisionDe = (m, mes = MES) => m.fila(mes).borrador.revision;

// ───────────────────────────── 1. Máquina de estados ─────────────────────────────

test("cargar crea el borrador con datos, carga y revision de la secuencia", async () => {
  const m = crearMundo();
  const r = await cargar(m, m.archivo("A"));
  const b = m.fila(MES).borrador;
  assert.equal(r.accion, "crear");
  assert.equal(b.carga, r.carga);
  assert.equal(b.revision, r.revision);
  assert.equal(b.fuente, "CLAUDE_CODE");
  assert.deepEqual(b.datos, datosGuardados());
});

test("una segunda carga reemplaza el borrador, borra su PDF y cambia carga y revision", async () => {
  const m = crearMundo();
  const a = await cargar(m, m.archivo("A"));
  const b = await cargar(m, m.archivo("B"));
  assert.equal(b.accion, "reemplazar");
  assert.ok(b.carga > a.carga && b.revision > a.revision);
  assert.equal(m.existe("A"), false);
  assert.equal(m.fila(MES).borrador.archivoId, "B");
  await assert.rejects(rm.publicarNucleo(m.ctx, { mes: MES, revision: a.revision }), /cambió/, "la revisión del borrador reemplazado no vale");
});

test("simular (dryRun) no escribe, no toca storage y no acepta PDF", async () => {
  const m = crearMundo();
  await cargar(m, m.archivo("A"));
  const antes = structuredClone(m.fila(MES));
  const r = await simular(m);
  assert.equal(r.dryRun, true);
  assert.equal(r.accion, "reemplazar");
  assert.deepEqual(m.fila(MES), antes);
  assert.deepEqual(m.borrados, []);
  await assert.rejects(simular(m, MES, { storageId: m.archivo("X") }), /simulación no lleva PDF/);
  const otro = crearMundo();
  assert.equal((await simular(otro, "2026-07")).accion, "crear");
  assert.equal(otro.fila("2026-07"), undefined, "simular un mes nuevo no crea la fila");
});

test("una carga RECHAZADA no toca el borrador ni el publicado anteriores", async () => {
  const m = crearMundo();
  const p = await cargar(m, m.archivo("P"));
  await rm.publicarNucleo(m.ctx, { mes: MES, revision: p.revision });
  await cargar(m, m.archivo("B"));
  const antes = structuredClone(m.fila(MES));
  await assert.rejects(cargar(m, m.archivo("IMG", "image/png")), /PDF/);
  await assert.rejects(cargar(m, "NO_EXISTE"), /No encontramos/);
  await assert.rejects(cargar(m, "P"), /ya está registrado/);
  await assert.rejects(rm.cargarBorradorNucleo(m.ctx, { mes: MES, archivoNombre: "x", datos: datosGuardados(), advertencias: [], dryRun: false }), /Falta el PDF/);
  assert.deepEqual(m.fila(MES), antes);
  assert.equal(m.existe("P"), true);
  assert.equal(m.existe("B"), true);
});

test("publicar exige la revisión vista; una revisión vieja se rechaza", async () => {
  const m = crearMundo();
  await cargar(m, m.archivo("A"));
  const rev = revisionDe(m);
  await assert.rejects(rm.publicarNucleo(m.ctx, { mes: MES, revision: rev - 1 }), /cambió/);
  assert.equal(m.fila(MES).publicado, undefined);
  await rm.publicarNucleo(m.ctx, { mes: MES, revision: rev });
  const f = m.fila(MES);
  assert.equal(f.publicado.archivoId, "A");
  assert.equal(f.publicado.fuente, "CLAUDE_CODE");
  assert.equal(f.borrador, undefined);
  assert.equal(m.existe("A"), true, "el PDF publicado se conserva");
});

test("un borrador nuevo sobre un mes publicado NO toca el publicado ni su archivo hasta confirmar", async () => {
  const m = crearMundo();
  const p = await cargar(m, m.archivo("P"));
  await rm.publicarNucleo(m.ctx, { mes: MES, revision: p.revision });
  const publicadoAntes = structuredClone(m.fila(MES).publicado);

  await cargar(m, m.archivo("N"));
  assert.deepEqual(m.fila(MES).publicado, publicadoAntes);
  assert.equal(m.existe("P"), true);
  await rm.corregirNucleo(m.ctx, { mes: MES, revision: revisionDe(m), ruta: ["autos", "total", "actual"], valor: 999 });
  assert.deepEqual(m.fila(MES).publicado, publicadoAntes);

  await rm.publicarNucleo(m.ctx, { mes: MES, revision: revisionDe(m) });
  assert.equal(m.fila(MES).publicado.archivoId, "N");
  assert.equal(m.fila(MES).publicado.datos.autos.total.actual, 999, "se publica la versión revisada");
  assert.equal(m.existe("P"), false);
  assert.equal(m.existe("N"), true);
});

test("descartar el borrador conserva el publicado, su archivo y la secuencia sigue de largo", async () => {
  const m = crearMundo();
  const p = await cargar(m, m.archivo("P"));
  await rm.publicarNucleo(m.ctx, { mes: MES, revision: p.revision });
  await cargar(m, m.archivo("N"));
  const sec = m.fila(MES).secuencia;
  await rm.descartarNucleo(m.ctx, { mes: MES });
  assert.equal(m.fila(MES).borrador, undefined);
  assert.equal(m.fila(MES).publicado.archivoId, "P");
  assert.equal(m.fila(MES).secuencia, sec + 1, "la fila queda y la secuencia no vuelve a empezar");
  assert.equal(m.existe("P"), true);
  assert.equal(m.existe("N"), false);
});

test("carga y revision NO se reutilizan después de descartar", async () => {
  const m = crearMundo();
  const a = await cargar(m, m.archivo("A"));
  await rm.descartarNucleo(m.ctx, { mes: MES });
  const b = await cargar(m, m.archivo("B"));
  assert.ok(b.carga > a.carga && b.revision > a.revision);
  await assert.rejects(rm.publicarNucleo(m.ctx, { mes: MES, revision: a.revision }), /cambió/);
  await assert.rejects(rm.corregirNucleo(m.ctx, { mes: MES, revision: a.revision, ruta: ["autos", "total", "actual"], valor: 1 }), /cambió/);
});

test("una corrección sube la revisión: confirmar la anterior se rechaza", async () => {
  const m = crearMundo();
  await cargar(m, m.archivo("A"));
  const r0 = revisionDe(m);
  const { revision: r1 } = await rm.corregirNucleo(m.ctx, { mes: MES, revision: r0, ruta: ["cashFlow", "filas", 1, "valores", 2], valor: 12345 });
  assert.ok(r1 > r0);
  assert.equal(m.fila(MES).borrador.datos.cashFlow.filas[1].valores[2], 12345);
  assert.equal(m.fila(MES).borrador.carga, r0, "corregir no cambia la identidad de la carga");
  await assert.rejects(rm.publicarNucleo(m.ctx, { mes: MES, revision: r0 }), /cambió/);
  await rm.publicarNucleo(m.ctx, { mes: MES, revision: r1 });
});

test("borrar sólo huérfanos: el borrador de OTRO mes no se toca", async () => {
  const m = crearMundo();
  await cargar(m, m.archivo("JUN"), { mes: "2026-06" });
  await cargar(m, m.archivo("A"));
  await cargar(m, m.archivo("B"));
  assert.equal(m.existe("JUN"), true);
  assert.deepEqual(m.borrados, ["A"]);
});

test("defensa en profundidad: aunque dos meses compartan el PDF, descartar en uno no lo borra", async () => {
  const m = crearMundo();
  m.archivo("X");
  const pub = { archivoId: "X", archivoNombre: "x.pdf", fuente: "CLAUDE_CODE", cargadoEn: 1, publicadoEn: 1, revision: 1, datos: datosGuardados(), advertencias: [] };
  const bor = { archivoId: "X", archivoNombre: "x.pdf", fuente: "CLAUDE_CODE", cargadoEn: 1, carga: 1, revision: 1, datos: datosGuardados(), advertencias: [] };
  await m.ctx.db.insert("reportesMensuales", { mes: "2026-04", secuencia: 1, publicado: pub });
  await m.ctx.db.insert("reportesMensuales", { mes: MES, secuencia: 1, borrador: bor });
  await rm.descartarNucleo(m.ctx, { mes: MES });
  assert.equal(m.existe("X"), true);
  assert.deepEqual(m.borrados, []);
});

test("descartarArchivoCarga: borra un PDF huérfano, nunca uno en uso", async () => {
  const m = crearMundo();
  const p = await cargar(m, m.archivo("P"));
  await rm.publicarNucleo(m.ctx, { mes: MES, revision: p.revision });
  m.archivo("SUELTO");
  assert.deepEqual(await rm.descartarArchivoCargaNucleo(m.ctx, { storageId: "P" }), { borrado: false, motivo: "en uso" });
  assert.equal(m.existe("P"), true);
  assert.deepEqual(await rm.descartarArchivoCargaNucleo(m.ctx, { storageId: "SUELTO" }), { borrado: true, motivo: null });
  assert.equal(m.existe("SUELTO"), false);
  assert.deepEqual(await rm.descartarArchivoCargaNucleo(m.ctx, { storageId: "SUELTO" }), { borrado: false, motivo: "no existe" });
});

test("mes inválido → rechazo sin escribir", async () => {
  const m = crearMundo();
  await assert.rejects(cargar(m, m.archivo("A"), { mes: "2026-13" }), /Mes inválido/);
  assert.equal(m.fila("2026-13"), undefined);
});

// ───────────────────────────── 2. Descarga (M1) y guards ─────────────────────────────

test("M1: archivoParaDescarga sin sesión devuelve 401 sin mirar la base", async () => {
  const ctx = {
    auth: { async getUserIdentity() { return null; } },
    db: { query() { throw new Error("no debería consultar la base"); } },
  };
  assert.deepEqual(await rm.archivoParaDescarga._handler(ctx, { mes: MES, cual: "publicado" }), { estado: 401 });
});

test("M1: ningún módulo del reporte usa ctx.storage.getUrl", () => {
  for (const f of ["convex/reporteMensual.ts", "convex/reporteMensualModelo.ts"]) {
    assert.doesNotMatch(sinComentarios(fuente(f)), /storage\.getUrl/, f);
  }
  const http = fuente("convex/http.ts");
  const ruta = sinComentarios(http.slice(http.indexOf("function corsHeaders"), http.indexOf("auth.addHttpRoutes")));
  assert.doesNotMatch(ruta, /getUrl/);
});

test("CONTROL: el guard de getUrl detecta el patrón (documentos.ts sí lo usa)", () => {
  assert.match(sinComentarios(fuente("convex/documentos.ts")), /storage\.getUrl/);
});

test("M1: el HTTP action sólo lee `mes` y `cual`; no acepta un id de storage", () => {
  const http = fuente("convex/http.ts");
  const ruta = http.slice(http.indexOf("const descargarOriginalReporte"), http.indexOf("const preflightReporte"));
  const params = [...ruta.matchAll(/searchParams\.get\("([^"]+)"\)/g)].map((x) => x[1]).sort();
  assert.deepEqual(params, ["cual", "mes"]);
  assert.doesNotMatch(ruta, /storageId/);
  assert.match(ruta, /archivoParaDescarga/);
  assert.match(ruta, /Cache-Control": "private, no-store"/);
});

test("las queries públicas no devuelven archivoId", () => {
  const src = fuente("convex/reporteMensual.ts");
  assert.match(src, /archivoId: _omit/);
  const obtener = src.slice(src.indexOf("export const obtener"), src.indexOf("// ───", src.indexOf("export const obtener")));
  assert.match(obtener, /publicadoParaCliente/);
  assert.match(obtener, /borradorParaCliente/);
});

test("TODA query/mutation pública llama a exigirAgente como primera línea", () => {
  const src = fuente("convex/reporteMensual.ts");
  const bloques = [...src.matchAll(/export const (\w+) = (mutation|query)\(\{([\s\S]*?)\n\}\);/g)];
  const nombres = bloques.map((b) => b[1]).sort();
  assert.deepEqual(nombres, ["corregir", "descartarBorrador", "listar", "obtener", "publicar"]);
  for (const [, nombre, , cuerpo] of bloques) {
    assert.match(cuerpo, /handler: async \(ctx[^)]*\)(: [^=]+)? => \{\n    await exigirAgente\(ctx\);/, nombre);
  }
});

test("CONTROL: el regex de bloques sí encuentra funciones (no pasa por vacío)", () => {
  const src = fuente("convex/reporteMensual.ts");
  assert.ok([...src.matchAll(/export const (\w+) = (mutation|query)\(\{/g)].length >= 5);
});

test("storage.delete sólo dentro de borrarSiHuerfano", () => {
  const src = sinComentarios(fuente("convex/reporteMensual.ts"));
  assert.equal([...src.matchAll(/ctx\.storage\.delete\(/g)].length, 1);
  const f = src.slice(src.indexOf("async function borrarSiHuerfano"), src.indexOf("function gananciaImpresa"));
  assert.match(f, /ctx\.storage\.delete\(/);
});

test("la carga es sólo interna: no hay subida pública ni funciones de la IA", () => {
  const src = sinComentarios(fuente("convex/reporteMensual.ts"));
  for (const f of ["generarUploadUrlCarga", "cargarBorrador", "descartarArchivoCarga"]) {
    assert.match(src, new RegExp(`export const ${f} = internalMutation\\(`), f);
  }
  assert.doesNotMatch(src, /export const (subir|releer|generarUploadUrl|guardarLectura|leerParaExtraccion) =/);
  assert.equal(existsSync(join(RAIZ, "convex/reporteMensualIA.ts")), false);
  assert.doesNotMatch(fuente("package.json"), /@anthropic-ai\/sdk/);
});

test("el módulo no loguea", () => {
  assert.doesNotMatch(sinComentarios(fuente("convex/reporteMensual.ts")), /console\.(log|info|warn|error)/);
});

// ───────────────────────────── 3. Datos ─────────────────────────────

test("aCentavosReporte: montos a centavos; cantidades, porcentajes y null intactos", () => {
  const g = datosGuardados();
  assert.equal(g.cashFlow.filas[1].valores[0], 10025);
  assert.equal(g.cashFlow.filas[1].valores[2], null, "null sigue siendo null");
  assert.equal(g.cashFlow.filas[2].valores[1], 0, "0 sigue siendo 0");
  assert.equal(g.cashFlow.filas[4].valores[2], 999, "USD también en centavos");
  assert.equal(g.ganancia.filas[1].valores[2], -596, "negativos");
  assert.equal(g.carteraFedpat.general[1].actual, 100050, "indicador ARS en centavos");
  assert.equal(g.carteraFedpat.general[1].varMesAnterior, 11.17, "la variación % no se toca");
  assert.equal(g.carteraFedpat.general[0].actual, 50, "CANTIDAD no se toca");
  assert.equal(g.carteraFedpat.autos[0].actual, 39.2, "PORCENTAJE no se toca");
  assert.equal(g.carteraFedpat.ramos[0].primaAnualizada, 60000);
  assert.equal(g.carteraFedpat.ramos[0].participacion, 60);
  assert.equal(g.autos.total.actual, 130);
  assert.deepEqual(g.logan, datosValidos().logan, "Logan es texto impreso");
});

test("chequearTotales: un reporte consistente no da advertencias", () => {
  assert.deepEqual(modelo.chequearTotales(datosGuardados(), MES), []);
});

test("chequearTotales ADVIERTE y no corrige: total de autos, diferencia, Cartera, Fijos, Fact-Fijos, Ganancia, participación y mes", () => {
  const d = datosGuardados();
  d.autos.total.actual = 131;
  d.autos.companias[0].diferencia = 11;
  d.cashFlow.filas[3].valores[0] = 1;
  d.gastosFijos.filas[3].valores[1] = 1;
  d.gastosFijos.filas[4].valores[2] = 1;
  d.ganancia.filas[2].valores[0] = 1;
  d.carteraFedpat.ramos[0].participacion = 10;
  const copia = structuredClone(d);
  const adv = modelo.chequearTotales(d, "2026-06");
  assert.deepEqual(d, copia, "no modifica los datos");
  for (const re of [/^Autos: el TOTAL actual/, /Autos \(Compañía A\)/, /Cash flow \(Marzo\)/, /Total fijos/, /Fact-Fijos/, /Ganancia \(Marzo\)/, /participación/, /parece ser de Mayo 2026/]) {
    assert.ok(adv.some((a) => re.test(a)), `falta advertencia ${re}`);
  }
});

test("aplicarCorreccion: cambia sólo esa celda y no muta el original", () => {
  const d = datosGuardados();
  const n = modelo.aplicarCorreccion(d, ["cashFlow", "filas", 1, "valores", 2], 500);
  assert.equal(n.cashFlow.filas[1].valores[2], 500);
  assert.equal(d.cashFlow.filas[1].valores[2], null);
  assert.equal(modelo.aplicarCorreccion(d, ["cashFlow", "comentarios"], null).cashFlow.comentarios, null);
  assert.equal(modelo.aplicarCorreccion(d, ["logan", "filas", 0, "celdas", 1], "$5").logan.filas[0].celdas[1], "$5");
});

test("aplicarCorreccion rechaza rutas inexistentes, campos de forma y tipos cruzados", () => {
  const d = datosGuardados();
  assert.throws(() => modelo.aplicarCorreccion(d, ["cashFlow", "filas", 99, "valores", 0], 1), /inexistente/);
  assert.throws(() => modelo.aplicarCorreccion(d, ["noExiste"], 1), /inexistente/);
  assert.throws(() => modelo.aplicarCorreccion(d, ["cashFlow", "filas", 0, "moneda"], "EUR"), /Valor inválido para moneda/);
  assert.throws(() => modelo.aplicarCorreccion(d, ["cashFlow", "filas", 0, "rol"], "OTRO"), /Valor inválido para rol/);
  assert.throws(() => modelo.aplicarCorreccion(d, ["logan", "filas", 0, "esTotal"], "true"), /no se corrige/);
  assert.throws(() => modelo.aplicarCorreccion(d, ["cashFlow", "filas", 0, "concepto"], null), /tipo/, "un concepto no puede quedar sin dato");
  assert.throws(() => modelo.aplicarCorreccion(d, ["autos", "total", "actual"], "texto"), /tipo/);
  assert.throws(() => modelo.aplicarCorreccion(d, ["titulo"], 5), /tipo/);
  assert.throws(() => modelo.aplicarCorreccion(d, ["logan", "filas", 0, "celdas", 1], 5), /tipo/);
  assert.throws(() => modelo.aplicarCorreccion(d, ["autos", "total", "actual"], Number.NaN), /inválido/);
  assert.throws(() => modelo.aplicarCorreccion(d, [], 1), /vacía/);
});

test("motivoNoPublicable", () => {
  assert.equal(modelo.motivoNoPublicable({ revision: 5 }, 5), null);
  assert.match(modelo.motivoNoPublicable({ revision: 5 }, 4), /cambió/);
  assert.match(modelo.motivoNoPublicable(undefined, 5), /No hay/);
});

/** Árbol de claves de un validador de Convex / un esquema zod, para compararlos. */
function clavesConvex(val, ruta = "") {
  if (val.kind === "object") return Object.entries(val.fields).flatMap(([k, f]) => [`${ruta}.${k}`, ...clavesConvex(f, `${ruta}.${k}`)]);
  if (val.kind === "array") return clavesConvex(val.element, `${ruta}[]`);
  if (val.kind === "union") return val.members.flatMap((m) => clavesConvex(m, ruta));
  return [];
}
function clavesZod(s, ruta = "") {
  const def = s._zod?.def ?? s.def;
  if (def.type === "nullable" || def.type === "optional") return clavesZod(def.innerType, ruta);
  if (def.type === "object") return Object.entries(def.shape).flatMap(([k, f]) => [`${ruta}.${k}`, ...clavesZod(f, `${ruta}.${k}`)]);
  if (def.type === "array") return clavesZod(def.element, `${ruta}[]`);
  return [];
}

test("el esquema zod de los datos tiene EXACTAMENTE las claves del validador", () => {
  const conv = new Set(clavesConvex(modelo.reporteDatosValidator));
  const zod = new Set(clavesZod(EsquemaDatosV2));
  assert.deepEqual([...zod].sort(), [...conv].sort());
});

test("CONTROL: la comparación de claves no pasa por vacío", () => {
  assert.ok(clavesConvex(modelo.reporteDatosValidator).length > 60);
  assert.ok(clavesConvex(modelo.reporteDatosValidator).includes(".carteraFedpat.ramos[].siniestralidad"));
});

test("la fixture pasa el esquema zod del archivo de carga; una clave de más o mal escrita no", () => {
  assert.equal(EsquemaArchivoCarga.safeParse(archivoCarga()).success, true);
  const extra = archivoCarga();
  extra.datos.autos.companias[0].compania = "x";
  assert.equal(EsquemaArchivoCarga.safeParse(extra).success, false);
  const arriba = { ...archivoCarga(), otra: 1 };
  assert.equal(EsquemaArchivoCarga.safeParse(arriba).success, false);
});

test("motivoRechazoPdf y nombreMes", () => {
  assert.equal(modelo.motivoRechazoPdf(100, "application/pdf"), null);
  assert.match(modelo.motivoRechazoPdf(100, "image/png"), /PDF/);
  assert.match(modelo.motivoRechazoPdf(0, "application/pdf"), /vacío/);
  assert.match(modelo.motivoRechazoPdf(11 * 1024 * 1024, "application/pdf"), /10 MB/);
  assert.equal(modelo.nombreMes("2026-05"), "Mayo 2026");
  assert.equal(modelo.esMesValido("2026-00"), false);
});

// ───────────────────────────── 4. Formato ─────────────────────────────

test("formatMonto / formatPuntos / formatPorcentaje: null es '—', no 0", () => {
  assert.equal(fmt.formatMonto(1228042900), "$ 12.280.429,00");
  assert.equal(fmt.formatMonto(830200, "USD"), "US$ 8.302,00");
  assert.equal(fmt.formatMonto(-596000), "−$ 5.960,00");
  assert.equal(fmt.formatMonto(0), "$ 0,00");
  assert.equal(fmt.formatMonto(null), "—");
  assert.equal(fmt.formatPuntos(-0.31), "−0,31 pp");
  assert.equal(fmt.formatPuntos(0.26), "+0,26 pp");
  assert.equal(fmt.formatPorcentaje(3.08), "3,08%");
  assert.equal(fmt.formatCantidad(1240), "1.240");
});

test("parsearNumeroAR: formato argentino, punto decimal, vacío y basura", () => {
  assert.equal(fmt.parsearNumeroAR("12.280.429,50"), 12280429.5);
  assert.equal(fmt.parsearNumeroAR("$ 1.000"), 1000);
  assert.equal(fmt.parsearNumeroAR("8302.5"), 8302.5);
  assert.equal(fmt.parsearNumeroAR("-5.960,00"), -5960);
  assert.equal(fmt.parsearNumeroAR("−0,31"), -0.31);
  assert.equal(fmt.parsearNumeroAR(""), null);
  assert.equal(fmt.parsearNumeroAR("-"), null);
  assert.equal(fmt.parsearNumeroAR("abc"), undefined);
});

// ───────────────────────────── M3: todo dato extraído se corrige ─────────────────────────────

test("M3: moneda, unidad y rol se corrigen, sólo a valores conocidos", () => {
  const d = datosGuardados();
  assert.equal(modelo.aplicarCorreccion(d, ["cashFlow", "filas", 4, "moneda"], "ARS").cashFlow.filas[4].moneda, "ARS");
  assert.equal(modelo.aplicarCorreccion(d, ["cashFlow", "filas", 0, "rol"], "TOTAL").cashFlow.filas[0].rol, "TOTAL");
  assert.equal(modelo.aplicarCorreccion(d, ["carteraFedpat", "general", 0, "unidad"], "PORCENTAJE").carteraFedpat.general[0].unidad, "PORCENTAJE");
  assert.throws(() => modelo.aplicarCorreccion(d, ["carteraFedpat", "general", 0, "unidad"], "USD"), /Valor inválido para unidad/);
  assert.throws(() => modelo.aplicarCorreccion(d, ["cashFlow", "filas", 0, "moneda"], 1), /Valor inválido/);
});

test("M3: cambiar moneda ARS↔USD NO reescala (las dos van en centavos)", () => {
  const d = datosGuardados();
  const n = modelo.aplicarCorreccion(d, ["cashFlow", "filas", 1, "moneda"], "USD");
  assert.deepEqual(n.cashFlow.filas[1].valores, d.cashFlow.filas[1].valores);
});

test("M3: cambiar unidad a ARS reescala a centavos, y de ARS a otra vuelve a unidades", () => {
  const d = datosGuardados();
  // La IA marcó "Asegurados" como CANTIDAD (50): si en realidad era un monto, pasa a 5000 centavos.
  const aArs = modelo.aplicarCorreccion(d, ["carteraFedpat", "general", 0, "unidad"], "ARS");
  assert.deepEqual(
    ["actual", "mesAnterior", "seisMeses", "doceMeses"].map((k) => aArs.carteraFedpat.general[0][k]),
    [5000, 4900, 4500, 4000],
  );
  assert.equal(aArs.carteraFedpat.general[0].varMesAnterior, 2.04, "las variaciones (%) no se tocan");
  // La prima (ARS, 100050 centavos) corregida a CANTIDAD vuelve a 1000.5; null sigue null.
  const aCant = modelo.aplicarCorreccion(d, ["carteraFedpat", "general", 1, "unidad"], "CANTIDAD");
  assert.equal(aCant.carteraFedpat.general[1].actual, 1000.5);
  assert.equal(aCant.carteraFedpat.general[1].seisMeses, null);
  // Ida y vuelta: queda igual.
  const ida = modelo.aplicarCorreccion(aCant, ["carteraFedpat", "general", 1, "unidad"], "ARS");
  assert.equal(ida.carteraFedpat.general[1].actual, 100050);
  // CANTIDAD↔PORCENTAJE no reescala.
  const pct = modelo.aplicarCorreccion(d, ["carteraFedpat", "general", 0, "unidad"], "PORCENTAJE");
  assert.equal(pct.carteraFedpat.general[0].actual, 50);
});

test("M3: etiquetas, períodos, meses y textos se corrigen", () => {
  const d = datosGuardados();
  const casos = [
    [["autos", "companias", 0, "nombre"], "Otra compañía"],
    [["autos", "etiquetaActual"], "Cant. autos Junio"],
    [["autos", "interanual", "etiquetaAnterior"], "Mayo 2025"],
    [["carteraFedpat", "periodos", "doceMeses"], "06-2025"],
    [["carteraFedpat", "general", 0, "indicador"], "Asegurados totales"],
    [["carteraFedpat", "ramos", 1, "descripcion"], "OTRO RAMO"],
    [["cashFlow", "meses", 2], "Junio"],
    [["cashFlow", "filas", 0, "concepto"], "Saldo anterior"],
    [["logan", "encabezados", 0], "Pesos"],
    [["reclamos", "tarjetas", 0, "columna"], "Esperando pago"],
    [["reclamos", "tarjetas", 0, "etiquetas", 0], "Otra"],
    [["reclamos", "conteos", 1, "estado"], "Gestión nuestra"],
    [["mesEtiqueta"], "Junio-26"],
    [["mesDetectado"], null],
  ];
  for (const [ruta, valor] of casos) {
    const n = modelo.aplicarCorreccion(d, ruta, valor);
    assert.equal(ruta.reduce((o, k) => o[k], n), valor, ruta.join("."));
  }
});

/** Las claves HOJA del validador (los nombres de campo que guardan un valor). */
function hojasConvex(val, nombre = null, out = new Set()) {
  if (val.kind === "object") for (const [k, f] of Object.entries(val.fields)) hojasConvex(f, k, out);
  else if (val.kind === "array") hojasConvex(val.element, nombre, out);
  else if (val.kind === "union") {
    const compuestos = val.members.filter((m) => m.kind === "object" || m.kind === "array");
    if (compuestos.length) compuestos.forEach((m) => hojasConvex(m, nombre, out));
    else if (nombre) out.add(nombre);
  } else if (nombre) out.add(nombre);
  return out;
}

test("M3: cada hoja del modelo tiene su editor en la revisión (secciones.tsx la nombra en una ruta)", () => {
  const ui = fuente("src/app/(agente)/agente/reporte-mensual/[mes]/secciones.tsx");
  const hojas = [...hojasConvex(modelo.reporteDatosValidator)];
  // `esTotal` es sólo presentación (negrita) y no se corrige; lo documenta aplicarCorreccion.
  const faltan = hojas.filter((h) => h !== "esTotal" && !ui.includes(`"${h}"`));
  assert.deepEqual(faltan, []);
});

test("CONTROL: la lista de hojas no pasa por vacío y detecta una que falte", () => {
  const hojas = hojasConvex(modelo.reporteDatosValidator);
  for (const h of ["nombre", "concepto", "moneda", "unidad", "rol", "meses", "etiquetas", "mesDetectado", "varSiniestralidad"]) {
    assert.ok(hojas.has(h), h);
  }
  assert.equal("const x = 1;".includes('"concepto"'), false);
});

// ───────────────────────────── M2: no se publica lo que no se ve ─────────────────────────────

const demora = (ms) => new Promise((r) => setTimeout(r, ms));

test("M2: una celda inválida bloquea la publicación", async () => {
  const c = new ControlEdiciones(5);
  c.tocar("a");
  await c.confirmar("a", { ok: false }, async () => assert.fail("no debe guardar"));
  const r = await c.prepararPublicacion();
  assert.equal(r.ok, false);
  assert.match(r.motivo, /1 celda/);
  assert.equal(c.estado().invalidas, 1);
});

test("M2: una celda tocada y sin confirmar bloquea la publicación", async () => {
  const c = new ControlEdiciones(5);
  c.tocar("a");
  const r = await c.prepararPublicacion();
  assert.equal(r.ok, false);
  assert.match(r.motivo, /sin confirmar/);
});

test("M2: con un guardado en vuelo, publicar ESPERA y usa la revisión resultante", async () => {
  const c = new ControlEdiciones(5);
  c.tocar("a");
  void c.confirmar("a", { ok: true, valor: 1, cambio: true }, async (_v, rev) => {
    await demora(20);
    return rev + 1;
  });
  assert.equal(c.estado().guardando, true);
  const r = await c.prepararPublicacion();
  assert.deepEqual(r, { ok: true, revision: 6 });
});

test("M2: dos ediciones seguidas se guardan en serie, cada una con la revisión de la anterior", async () => {
  const c = new ControlEdiciones(10);
  const enviadas = [];
  const guardar = async (_v, rev) => {
    enviadas.push(rev);
    await demora(5);
    return rev + 1;
  };
  void c.confirmar("a", { ok: true, valor: 1, cambio: true }, guardar);
  void c.confirmar("b", { ok: true, valor: 2, cambio: true }, guardar);
  const r = await c.prepararPublicacion();
  assert.deepEqual(enviadas, [10, 11]);
  assert.deepEqual(r, { ok: true, revision: 12 });
});

test("M2: si el servidor rechaza el guardado, la celda queda inválida; corregirla desbloquea", async () => {
  const c = new ControlEdiciones(5);
  await c.confirmar("a", { ok: true, valor: "x", cambio: true }, async () => {
    throw new Error("rechazo");
  });
  assert.equal((await c.prepararPublicacion()).ok, false);
  await c.confirmar("a", { ok: true, valor: 3, cambio: true }, async (_v, rev) => rev + 1);
  assert.deepEqual(await c.prepararPublicacion(), { ok: true, revision: 6 });
});

test("M2: volver al valor original (sin cambio) limpia la celda sin guardar", async () => {
  const c = new ControlEdiciones(5);
  c.tocar("a");
  await c.confirmar("a", { ok: false }, async () => 0);
  await c.confirmar("a", { ok: true, valor: 7, cambio: false }, async () => assert.fail("no debe guardar"));
  assert.deepEqual(await c.prepararPublicacion(), { ok: true, revision: 5 });
});

test("M2: sincronizar no pisa la revisión con guardados pendientes", async () => {
  const c = new ControlEdiciones(5);
  c.tocar("a");
  c.sincronizar(9);
  assert.equal(c.revision, 5);
  await c.confirmar("a", { ok: true, valor: 1, cambio: false }, async () => 0);
  c.sincronizar(9);
  assert.equal(c.revision, 9);
});

test("M2 de punta a punta: lo publicado es lo editado; con una celda inválida no se publica nada", async () => {
  const m = crearMundo();
  await cargar(m, m.archivo("A"));
  const c = new ControlEdiciones(revisionDe(m));
  const guardar = (ruta) => async (valor, revision) => (await rm.corregirNucleo(m.ctx, { mes: MES, revision, ruta, valor })).revision;

  // Una edición válida y una inválida: no se publica.
  void c.confirmar("t", { ok: true, valor: 777, cambio: true }, guardar(["autos", "total", "actual"]));
  void c.confirmar("x", { ok: false }, guardar(["autos", "total", "anterior"]));
  const bloqueo = await c.prepararPublicacion();
  assert.equal(bloqueo.ok, false);
  assert.equal(m.fila(MES).publicado, undefined);

  // Corregida la inválida: se publica exactamente lo editado.
  void c.confirmar("x", { ok: true, valor: 700, cambio: true }, guardar(["autos", "total", "anterior"]));
  const listo = await c.prepararPublicacion();
  assert.equal(listo.ok, true);
  await rm.publicarNucleo(m.ctx, { mes: MES, revision: listo.revision });
  assert.equal(m.fila(MES).publicado.datos.autos.total.actual, 777);
  assert.equal(m.fila(MES).publicado.datos.autos.total.anterior, 700);
});

test("CONTROL M2: publicar con la revisión de ANTES de una edición en vuelo se rechaza en el servidor", async () => {
  const m = crearMundo();
  await cargar(m, m.archivo("A"));
  const revVista = revisionDe(m);
  await rm.corregirNucleo(m.ctx, { mes: MES, revision: revVista, ruta: ["autos", "total", "actual"], valor: 1 });
  await assert.rejects(rm.publicarNucleo(m.ctx, { mes: MES, revision: revVista }), /cambió/);
});

test("M2: la página publica con la revisión del control, después del blur y la espera, y deshabilita con inválidas", () => {
  const src = sinComentarios(fuente("src/app/(agente)/agente/reporte-mensual/[mes]/page.tsx"));
  const f = src.slice(src.indexOf("async function confirmarYPublicar"), src.indexOf("async function accion"));
  const iBlur = f.indexOf(".blur");
  const iPrep = f.indexOf("prepararPublicacion()");
  const iPub = f.indexOf("publicar({ mes, revision: listo.revision })");
  assert.ok(iBlur >= 0 && iPrep > iBlur && iPub > iPrep, "orden: blur → esperar → publicar");
  assert.doesNotMatch(src, /publicar\(\{ mes, revision: borrador\.revision \}\)/);
  assert.match(src, /disabled=\{invalidas > 0\}/);
  // Un guardado en curso NO deshabilita: el blur del clic lo dispara y el
  // navegador descartaría el clic (prueba de navegador, 14-oct).
  assert.doesNotMatch(src, /disabled=\{[^}]*guardando/);
  // El botón de publicar (y sólo ese) no le saca el foco a la celda en el
  // mousedown: el blur lo hace confirmarYPublicar (prueba de navegador, dic-26).
  const fin = src.indexOf("Confirmar y publicar\n");
  const boton = src.slice(src.lastIndexOf("<Button", fin), fin);
  assert.match(boton, /disabled=\{invalidas > 0\}/, "el recorte es el botón de publicar");
  assert.match(boton, /onMouseDown=\{\(e\) => e\.preventDefault\(\)\}/);
});

// ───────────────────────────── M4: sólo variaciones impresas ─────────────────────────────

test("M4: las tarjetas no restan columnas; 'vs. mes anterior' sólo junto a variaciones impresas", () => {
  const src = sinComentarios(fuente("src/app/(agente)/agente/reporte-mensual/[mes]/page.tsx"));
  const ind = src.slice(src.indexOf("function Indicadores"), src.indexOf("function mensaje("));
  assert.doesNotMatch(ind, /vsAnt|\.anterior\b(?!\s*[,}])/);
  const vs = [...ind.matchAll(/vs\. mes anterior([^<]*)/g)].map((x) => x[1].trim());
  assert.deepEqual(vs, ["(impreso)", "(impreso)"]);
  assert.match(ind, /valor=\{autos\.diferencia\}/);
  assert.match(ind, /valor=\{prima\.varMesAnterior\}/);
  assert.match(ind, /calculado: suma de los contadores/);
});

test("CONTROL M4: el guard detecta una resta de columnas si vuelve", () => {
  const malo = "function Indicadores(){ const vsAnt = (a,b)=>a-b; }";
  assert.match(malo, /vsAnt/);
});

// ───────────────────────────── 1b. Importador (cambio 3) ─────────────────────────────

test("prepararCarga: valida, convierte a centavos UNA vez y suma las advertencias", () => {
  const c = importador.prepararCarga(JSON.stringify(archivoCarga()));
  assert.equal(c.mes, "2026-05");
  assert.deepEqual(c.datos, datosGuardados());
  assert.deepEqual(c.advertencias, []);
  const conAdv = archivoCarga();
  conAdv.advertencias = ["celda borrosa"];
  conAdv.datos.autos.total.actual = 131;
  const c2 = importador.prepararCarga(JSON.stringify(conAdv));
  assert.equal(c2.advertencias[0], "celda borrosa");
  assert.ok(c2.advertencias.some((a) => /TOTAL actual/.test(a)), "suma chequearTotales");
});

test("prepararCarga rechaza un archivo sin `montos: \"unidades\"` (p. ej. ya convertido): nunca convierte dos veces", () => {
  const ya = { ...archivoCarga(), montos: "centavos", datos: datosGuardados() };
  assert.throws(() => importador.prepararCarga(JSON.stringify(ya)), /montos.*unidades/);
  const sin = archivoCarga();
  delete sin.montos;
  assert.throws(() => importador.prepararCarga(JSON.stringify(sin)), /montos.*unidades/);
});

test("prepararCarga rechaza JSON roto, formato, mes y claves desconocidas", () => {
  assert.throws(() => importador.prepararCarga("{"), /JSON válido/);
  assert.throws(() => importador.prepararCarga(JSON.stringify({ ...archivoCarga(), formato: "otro" })), /formato/);
  assert.throws(() => importador.prepararCarga(JSON.stringify({ ...archivoCarga(), mes: "2026-13" })), /mes/);
  const typo = archivoCarga();
  typo.datos.cashFlow.filas[0].monedas = "ARS";
  assert.throws(() => importador.prepararCarga(JSON.stringify(typo)), /cashFlow\.filas\.0/);
});

test("validarPdf: firma %PDF- y tope de 10 MB", () => {
  assert.doesNotThrow(() => importador.validarPdf(Buffer.from("%PDF-1.7 ...")));
  assert.throws(() => importador.validarPdf(Buffer.from("PNG...")), /no es un PDF/);
  assert.throws(() => importador.validarPdf(Buffer.alloc(0)), /vacío/);
  assert.throws(() => importador.validarPdf(Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(10 * 1024 * 1024)])), /10 MB/);
});

/**
 * ejecutar() contra un mundo en memoria: el `convexRun` de test resuelve cada
 * función con su núcleo real y registra el orden de las llamadas.
 * `fallarCarga`: "args" (rechazo ANTES del handler) o "transporte".
 */
async function ejecutarSobre(m, modo, { fallarCarga, fallarSubida } = {}) {
  const llamadas = [];
  const subidas = [];
  const convexRun = async (fn, args) => {
    llamadas.push(fn);
    if (fn === "reporteMensual:generarUploadUrlCarga") return "https://subida.invalid/x";
    if (fn === "reporteMensual:cargarBorrador") {
      if (fallarCarga === "args") throw new Error("ArgumentValidationError: Value does not match validator");
      if (fallarCarga === "transporte") throw new Error("ECONNRESET");
      return await rm.cargarBorradorNucleo(m.ctx, args);
    }
    if (fn === "reporteMensual:descartarArchivoCarga") return await rm.descartarArchivoCargaNucleo(m.ctx, args);
    throw new Error(`llamada inesperada: ${fn}`);
  };
  const subirPdf = async (url, buf) => {
    subidas.push(url);
    if (fallarSubida) throw new Error("HTTP 500");
    return m.archivo("SUBIDO", "application/pdf", buf.length);
  };
  const carga = importador.prepararCarga(JSON.stringify(archivoCarga()));
  let error = null;
  let resultado = null;
  try {
    resultado = await importador.ejecutar({ modo, carga, pdf: Buffer.from("%PDF-1.7 sintético"), archivoNombre: "r.pdf", convexRun, subirPdf });
  } catch (e) {
    error = e;
  }
  return { llamadas, subidas, error, resultado };
}

test("--simular: UNA llamada (cargarBorrador en dryRun), sin URL de subida, sin PDF, sin escribir", async () => {
  const m = crearMundo();
  const { llamadas, subidas, error, resultado } = await ejecutarSobre(m, "simular");
  assert.equal(error, null);
  assert.deepEqual(llamadas, ["reporteMensual:cargarBorrador"]);
  assert.deepEqual(subidas, []);
  assert.equal(resultado.resultado.dryRun, true);
  assert.equal(m.fila(MES), undefined);
});

test("--aplicar: URL → subida → carga; el borrador queda con los datos en centavos", async () => {
  const m = crearMundo();
  const { llamadas, subidas, error } = await ejecutarSobre(m, "aplicar");
  assert.equal(error, null);
  assert.deepEqual(llamadas, ["reporteMensual:generarUploadUrlCarga", "reporteMensual:cargarBorrador"]);
  assert.equal(subidas.length, 1);
  assert.equal(m.fila(MES).borrador.archivoId, "SUBIDO");
  assert.deepEqual(m.fila(MES).borrador.datos, datosGuardados());
});

for (const [caso, opcion] of [
  ["el handler rechaza (PDF ya usado)", "handler"],
  ["los args no validan (falla ANTES del handler)", "args"],
  ["falla el transporte", "transporte"],
]) {
  test(`--aplicar: si ${caso}, el PDF recién subido se borra y no se escribe nada`, async () => {
    const m = crearMundo();
    let fallarCarga = opcion;
    if (opcion === "handler") {
      // El PDF que se va a subir ya lo usa otro reporte → el núcleo rechaza.
      // (Se simula con un borrador de otro mes apuntando a "SUBIDO".)
      fallarCarga = undefined;
      await m.ctx.db.insert("reportesMensuales", {
        mes: "2026-01",
        secuencia: 1,
        borrador: { archivoId: "SUBIDO", archivoNombre: "x", fuente: "CLAUDE_CODE", cargadoEn: 1, carga: 1, revision: 1, datos: datosGuardados(), advertencias: [] },
      });
    }
    const { llamadas, error } = await ejecutarSobre(m, "aplicar", { fallarCarga });
    assert.ok(error instanceof importador.ErrorCarga);
    assert.equal(m.fila(MES), undefined, "no se escribió el mes");
    assert.ok(llamadas.includes("reporteMensual:descartarArchivoCarga"), "intentó limpiar");
    if (opcion === "handler") {
      assert.equal(m.existe("SUBIDO"), true, "en uso por otro reporte: NO se borra");
      assert.match(error.message, /INCIERTO/);
      assert.equal(error.incierto, true);
    } else {
      assert.equal(m.existe("SUBIDO"), false, "huérfano: se borra");
      assert.match(error.message, /no quedó nada cargado/);
      assert.equal(error.incierto, false);
    }
  });
}

test("--aplicar: si la limpieza también falla, el error lo dice con el storageId", async () => {
  const m = crearMundo();
  const carga = importador.prepararCarga(JSON.stringify(archivoCarga()));
  const convexRun = (fn) => {
    if (fn === "reporteMensual:generarUploadUrlCarga") return "u";
    throw new Error("sin red");
  };
  await assert.rejects(
    importador.ejecutar({ modo: "aplicar", carga, pdf: Buffer.from("%PDF-1"), archivoNombre: "r.pdf", convexRun, subirPdf: async () => "ST123" }),
    (e) => /ST123/.test(e.message) && /INCIERTO/.test(e.message) && /no se pudo limpiar/.test(e.message) && e.incierto === true,
  );
  assert.equal(m.fila(MES), undefined);
});

test("--aplicar: si la SUBIDA falla no hay nada que limpiar ni cargar", async () => {
  const m = crearMundo();
  const { llamadas, error } = await ejecutarSobre(m, "aplicar", { fallarSubida: true });
  assert.ok(error);
  assert.deepEqual(llamadas, ["reporteMensual:generarUploadUrlCarga"]);
});

test("--aplicar con un no-PDF corta ANTES de pedir la URL", async () => {
  const carga = importador.prepararCarga(JSON.stringify(archivoCarga()));
  const llamadas = [];
  await assert.rejects(
    importador.ejecutar({ modo: "aplicar", carga, pdf: Buffer.from("hola"), archivoNombre: "r.pdf", convexRun: (fn) => llamadas.push(fn), subirPdf: async () => "x" }),
    /no es un PDF/,
  );
  assert.deepEqual(llamadas, []);
});

test("--validar NO accede a Convex: corre con un entorno que haría fallar cualquier conexión", () => {
  const dir = mkdtempSync(join(tmpdir(), "rec165-"));
  const json = join(dir, "2026-05.json");
  writeFileSync(json, JSON.stringify(archivoCarga()));
  const r = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", join(RAIZ, "scripts/importar-reporte.mjs"), "--validar", json], {
    encoding: "utf8",
    // Sin PATH no hay `npx`; con una deploy key basura, el guard de destino abortaría.
    env: { PATH: "", CONVEX_DEPLOY_KEY: "prod:basura", HOME: dir },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no se conectó a ningún deployment/);
  assert.doesNotMatch(r.stdout + r.stderr, /Destino|convex run/);
});

test("CONTROL: el mismo entorno SÍ frena --simular en el guard de destino", () => {
  const dir = mkdtempSync(join(tmpdir(), "rec165-"));
  const json = join(dir, "2026-05.json");
  writeFileSync(json, JSON.stringify(archivoCarga()));
  const r = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", join(RAIZ, "scripts/importar-reporte.mjs"), "--simular", json], {
    encoding: "utf8",
    env: { PATH: "", CONVEX_DEPLOY_KEY: "prod:basura", HOME: dir },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Destino inseguro/);
});

test("--validar: el import del guard de destino y execFileSync van DESPUÉS de la salida de validar", () => {
  const src = sinComentarios(fuente("scripts/importar-reporte.mjs"));
  const iSalida = src.indexOf('if (modo === "validar")');
  assert.ok(iSalida > 0);
  assert.ok(src.indexOf('await import("./convex-destino.mjs")') > iSalida);
  assert.ok(src.indexOf("execFileSync(") > iSalida);
  assert.doesNotMatch(src.slice(0, iSalida), /convex-destino|readFileSync\(join\(RAIZ/);
});

// ───────────────────────────── M2 sin intento: identidad por carga ─────────────────────────────

test("M2: la página rehace el control por `carga` (no arrastra ediciones de un borrador reemplazado)", () => {
  const src = sinComentarios(fuente("src/app/(agente)/agente/reporte-mensual/[mes]/page.tsx"));
  assert.match(src, /const carga = borrador \? borrador\.carga : null;/);
  assert.match(src, /new ControlEdiciones\(borrador\.revision\)[\s\S]{0,200}\[carga\]/);
  assert.doesNotMatch(src, /intento|lectura|releer/);
});

test("M2: una carga nueva invalida en el servidor las revisiones de la anterior, aunque el control viejo siga vivo", async () => {
  const m = crearMundo();
  await cargar(m, m.archivo("A"));
  const viejo = new ControlEdiciones(revisionDe(m));
  await cargar(m, m.archivo("B")); // otra carga mientras la pantalla seguía abierta
  const guardar = async (valor, revision) => (await rm.corregirNucleo(m.ctx, { mes: MES, revision, ruta: ["autos", "total", "actual"], valor })).revision;
  await viejo.confirmar("t", { ok: true, valor: 5, cambio: true }, guardar);
  assert.equal(viejo.estado().invalidas, 1, "el servidor rechazó la edición del borrador viejo");
  assert.equal((await viejo.prepararPublicacion()).ok, false);
  assert.notEqual(m.fila(MES).borrador.datos.autos.total.actual, 5);
});

test("transporte perdido DESPUÉS del commit: la carga quedó, el PDF no se borra y el error dice INCIERTO", async () => {
  const m = crearMundo();
  const carga = importador.prepararCarga(JSON.stringify(archivoCarga()));
  const convexRun = async (fn, args) => {
    if (fn === "reporteMensual:generarUploadUrlCarga") return "u";
    if (fn === "reporteMensual:cargarBorrador") {
      await rm.cargarBorradorNucleo(m.ctx, args); // se aplicó…
      throw new Error("ECONNRESET"); // …pero la respuesta se perdió
    }
    if (fn === "reporteMensual:descartarArchivoCarga") return await rm.descartarArchivoCargaNucleo(m.ctx, args);
  };
  await assert.rejects(
    importador.ejecutar({ modo: "aplicar", carga, pdf: Buffer.from("%PDF-1"), archivoNombre: "r.pdf", convexRun, subirPdf: async () => m.archivo("S") }),
    (e) => e.incierto === true && /INCIERTO/.test(e.message) && /--simular/.test(e.message),
  );
  assert.equal(m.fila(MES).borrador.archivoId, "S", "la carga sí quedó");
  assert.equal(m.existe("S"), true, "y su PDF no se borró");
});

test("zod: TODOS los objetos del esquema son estrictos (incluidas las capas anidadas)", () => {
  const src = sinComentarios(fuente("convex/reporteMensualEsquema.ts"));
  assert.doesNotMatch(src, /(^|[^t])\.?\bobject\(/m, "queda un z.object() / .object() no estricto");
  for (const ruta of [["autos", "interanual"], ["carteraFedpat"], ["logan"], ["reclamos"], ["autos"]]) {
    const x = archivoCarga();
    let nodo = x.datos;
    for (const k of ruta) nodo = nodo[k];
    nodo.claveDeMas = 1;
    assert.equal(EsquemaArchivoCarga.safeParse(x).success, false, ruta.join("."));
  }
});

// ───────────────────────────── Formato v2 (oct-26): las cinco tablas nuevas ─────────────────────────────

const CLAVES_V2 = ["autosHistoria", "actividadAutos", "actividadGeneral", "rendimiento", "facturacionGrupo"];

/** Las tablas v2 en UNIDADES (como las escribe Claude Code). Mes del reporte: octubre. */
function tablasV2() {
  return {
    autosHistoria: {
      meses: ["Dic. 2025", "Septiembre", "Octubre", "Noviembre", "Acumulado anual"],
      filas: [
        { concepto: "Compañía A", rol: "DETALLE", valores: [100, 105, 110, 0, null] },
        { concepto: "Compañía B", rol: "DETALLE", valores: [20, 20, 20, 0, null] },
        { concepto: "Totales", rol: "TOTAL", valores: [120, 125, 130, 0, null] },
        // Noviembre es FUTURO: un 0 de fórmula ahí no se chequea.
        { concepto: "Netos mensuales", rol: "SUBTOTAL", valores: [null, 5, 5, 0, 10] },
      ],
      comentarios: null,
    },
    actividadAutos: {
      periodos: { mensual: "10-2026", anual: "11-2025 a 10-2026", seisMeses: "05-2025 a 04-2026", doceMeses: "11-2024 a 10-2025" },
      filas: [
        { indicador: "Certificados Nuevos", unidad: "CANTIDAD", mensual: 35, anual: 441, seisMeses: 375, varSeisMeses: 17.6, doceMeses: 258, varDoceMeses: 70.93 },
        { indicador: "Fuera de Norma", unidad: "PORCENTAJE", mensual: 22.9, anual: 33.8, seisMeses: 28, varSeisMeses: 5.79, doceMeses: 16.3, varDoceMeses: 17.51 },
      ],
    },
    actividadGeneral: {
      periodos: { mensual: "10-2026", anual: "11-2025 a 10-2026", seisMeses: "05-2025 a 04-2026", doceMeses: "11-2024 a 10-2025" },
      filas: [
        { indicador: "Prima Emitida", unidad: "ARS", mensual: 61.5, anual: 775.25, seisMeses: 635, varSeisMeses: 22.08, doceMeses: null, varDoceMeses: null },
      ],
    },
    rendimiento: {
      periodos: { mensual: null, anual: "11-2025 a 10-2026", seisMeses: "05-2025 a 04-2026", doceMeses: "11-2024 a 10-2025" },
      filas: [
        { indicador: "Siniestralidad", unidad: "PORCENTAJE", mensual: null, anual: 68.98, seisMeses: 46.64, varSeisMeses: 22.34, doceMeses: 58.79, varDoceMeses: 10.19 },
      ],
    },
    facturacionGrupo: {
      meses: ["agosto", "Septiembre", "Octubre"],
      filas: [{ concepto: "Facturación Cartera + UN", moneda: "ARS", rol: "TOTAL", valores: [160.8, 174.9, null] }],
      comentarios: null,
    },
  };
}
const datosV2 = () => ({ ...datosValidos(), ...tablasV2() });
const archivoV2 = (datos = datosV2()) => ({ formato: "reporte-mensual/v2", mes: "2026-10", montos: "unidades", datos, advertencias: [] });

test("v2: el archivo con las cinco tablas pasa; con las cinco en null también", () => {
  assert.equal(EsquemaArchivoCarga.safeParse(archivoV2()).success, true);
  const nulas = datosV2();
  for (const k of CLAVES_V2) nulas[k] = null;
  assert.equal(EsquemaArchivoCarga.safeParse(archivoV2(nulas)).success, true);
});

test("v2: falta UNA de las tablas nuevas ⇒ se rechaza (nunca se omite en silencio)", () => {
  for (const k of CLAVES_V2) {
    const d = datosV2();
    delete d[k];
    assert.equal(EsquemaArchivoCarga.safeParse(archivoV2(d)).success, false, k);
  }
});

test("v1: sigue pasando tal cual, y con una clave de v2 se rechaza", () => {
  assert.equal(EsquemaArchivoCarga.safeParse(archivoCarga()).success, true);
  for (const k of CLAVES_V2) {
    const x = archivoCarga();
    x.datos[k] = null;
    assert.equal(EsquemaArchivoCarga.safeParse(x).success, false, k);
  }
  // Y una v2 declarada como v1, también.
  assert.equal(EsquemaArchivoCarga.safeParse({ ...archivoV2(), formato: "reporte-mensual/v1" }).success, false);
  assert.equal(EsquemaArchivoCarga.safeParse({ ...archivoV2(), formato: "reporte-mensual/v3" }).success, false);
});

test("v2: los objetos de las tablas nuevas también son estrictos", () => {
  const rutas = [
    ["autosHistoria"], ["autosHistoria", "filas", 0],
    ["actividadAutos"], ["actividadAutos", "periodos"], ["actividadAutos", "filas", 0],
    ["rendimiento", "periodos"], ["facturacionGrupo", "filas", 0],
  ];
  for (const ruta of rutas) {
    const x = archivoV2();
    let nodo = x.datos;
    for (const k of ruta) nodo = nodo[k];
    nodo.claveDeMas = 1;
    assert.equal(EsquemaArchivoCarga.safeParse(x).success, false, ruta.join("."));
  }
});

test("v2 · centavos: facturación y filas ARS de actividad ×100; cantidades, % y variaciones NO", () => {
  const g = modelo.aCentavosReporte(datosV2());
  assert.deepEqual(g.facturacionGrupo.filas[0].valores, [16080, 17490, null]);
  const pe = g.actividadGeneral.filas[0];
  assert.deepEqual([pe.mensual, pe.anual, pe.seisMeses, pe.doceMeses], [6150, 77525, 63500, null]);
  assert.equal(pe.varSeisMeses, 22.08, "la variación es %: no se toca");
  assert.deepEqual(g.actividadAutos, tablasV2().actividadAutos, "CANTIDAD y PORCENTAJE no se tocan");
  assert.deepEqual(g.rendimiento, tablasV2().rendimiento);
  assert.deepEqual(g.autosHistoria, tablasV2().autosHistoria, "la historia son cantidades");
});

test("v2 · centavos: una carga v1 sale SIN claves nuevas; un null de v2 queda null", () => {
  const g = modelo.aCentavosReporte(datosValidos());
  for (const k of CLAVES_V2) assert.equal(k in g, false, k);
  const nulas = datosV2();
  for (const k of CLAVES_V2) nulas[k] = null;
  const gn = modelo.aCentavosReporte(nulas);
  for (const k of CLAVES_V2) assert.equal(gn[k], null, k);
});

const historiaAdv = (d, mes = "2026-10") => modelo.chequearTotales(modelo.aCentavosReporte(d), mes).filter((a) => a.startsWith("Historia"));

test("v2 · historia: si cierra no hay advertencias (el 0 de Noviembre, futuro, no se chequea)", () => {
  assert.deepEqual(historiaAdv(datosV2()), []);
  // Una columna FUTURA que no cierra (dato parcial + total de fórmula en 0) tampoco avisa.
  const d = datosV2();
  d.autosHistoria.filas[0].valores[3] = 5;
  assert.deepEqual(historiaAdv(d), []);
});

test("v2 · historia: cada regla avisa cuando no cierra", () => {
  const casos = [
    [(h) => { h.filas[2].valores[1] = 126; }, /Septiembre\): el total impreso es 126/],
    [(h) => { h.filas[3].valores[2] = 6; }, /Octubre\): el neto impreso es 6/],
    [(h) => { h.filas[3].valores[4] = 11; }, /acumulado anual impreso es 11, pero la suma de los netos hasta Octubre da 10/],
    [(h) => { h.filas[0].valores[2] = 111; h.filas[2].valores[2] = 131; h.filas[3].valores[2] = 6; h.filas[3].valores[4] = 11; }, /Octubre\): el total es 131, pero la comparativa del mes dice 130/],
  ];
  for (const [mutar, re] of casos) {
    const d = datosV2();
    mutar(d.autosHistoria);
    const adv = historiaAdv(d);
    assert.ok(adv.some((a) => re.test(a)), `${re} en ${JSON.stringify(adv)}`);
  }
});

test("v2 · historia: el acumulado suma desde la base sin contar las celdas vacías como 0", () => {
  const d = datosV2();
  d.autosHistoria.filas[3].valores[0] = 999; // la BASE (dic.) no tiene neto: no entra en la suma
  d.autosHistoria.filas[3].valores[3] = 50; // Noviembre es futuro: no entra
  assert.deepEqual(historiaAdv(d), []);
  const vacio = datosV2();
  vacio.autosHistoria.filas[3].valores[1] = null; // neto de septiembre vacío ⇒ no es 0
  vacio.autosHistoria.filas[3].valores[4] = 5;
  assert.deepEqual(historiaAdv(vacio), []);
});

test("v2 · historia: captura RECORTADA sin la base (empieza en Enero): el neto de Enero sí entra en el acumulado", () => {
  const d = datosV2();
  d.autosHistoria = {
    meses: ["Enero", "Febrero", "Octubre", "Acumulado anual"],
    filas: [
      { concepto: "Compañía A", rol: "DETALLE", valores: [100, 105, 110, null] },
      { concepto: "Compañía B", rol: "DETALLE", valores: [20, 20, 20, null] },
      { concepto: "Totales", rol: "TOTAL", valores: [120, 125, 130, null] },
      { concepto: "Netos mensuales", rol: "SUBTOTAL", valores: [6, 5, 5, 16] },
    ],
    comentarios: null,
  };
  assert.deepEqual(historiaAdv(d), []);
  d.autosHistoria.filas[3].valores[3] = 10; // = suma SIN Enero: ahora tiene que avisar
  assert.ok(historiaAdv(d).some((a) => /acumulado anual impreso es 10, pero la suma de los netos hasta Octubre da 16/.test(a)));
});

test("v2 · historia: sin columna del mes del reporte, no se chequean netos ni el cruce", () => {
  assert.deepEqual(historiaAdv(datosV2(), "2026-03"), []);
  // La columna "Acumulado anual" nunca se lee como un mes más.
  const acum = datosV2();
  acum.autosHistoria.filas[0].valores[4] = 1;
  acum.autosHistoria.filas[2].valores[4] = 999;
  assert.deepEqual(historiaAdv(acum, "2026-03"), []);
  // y el total por columna se sigue chequeando
  const d = datosV2();
  d.autosHistoria.filas[2].valores[1] = 126;
  assert.ok(historiaAdv(d, "2026-03").some((a) => /Septiembre/.test(a)));
});

test("v2 · corrección: celdas de cada tabla nueva; reescalado de unidad en actividad", () => {
  const g = modelo.aCentavosReporte(datosV2());
  assert.equal(modelo.aplicarCorreccion(g, ["autosHistoria", "filas", 0, "valores", 2], 111).autosHistoria.filas[0].valores[2], 111);
  assert.equal(modelo.aplicarCorreccion(g, ["facturacionGrupo", "filas", 0, "valores", 2], 1).facturacionGrupo.filas[0].valores[2], 1);
  assert.equal(modelo.aplicarCorreccion(g, ["rendimiento", "periodos", "mensual"], null).rendimiento.periodos.mensual, null);
  assert.equal(modelo.aplicarCorreccion(g, ["actividadAutos", "periodos", "mensual"], "09-2026").actividadAutos.periodos.mensual, "09-2026");
  // Cruzados: texto donde había null y null donde había texto (sólo valen por ser hoja de texto).
  assert.equal(modelo.aplicarCorreccion(g, ["rendimiento", "periodos", "mensual"], "10-2026").rendimiento.periodos.mensual, "10-2026");
  assert.equal(modelo.aplicarCorreccion(g, ["actividadAutos", "periodos", "mensual"], null).actividadAutos.periodos.mensual, null);
  assert.throws(() => modelo.aplicarCorreccion(g, ["rendimiento", "filas", 0, "mensual"], "texto"), /tipo/);
  assert.equal(modelo.aplicarCorreccion(g, ["rendimiento", "filas", 0, "mensual"], 1.5).rendimiento.filas[0].mensual, 1.5);
  // ARS → CANTIDAD: los cuatro valores (mensual y anual incluidos) vuelven a unidades.
  const aCant = modelo.aplicarCorreccion(g, ["actividadGeneral", "filas", 0, "unidad"], "CANTIDAD").actividadGeneral.filas[0];
  assert.deepEqual([aCant.mensual, aCant.anual, aCant.seisMeses, aCant.doceMeses, aCant.varSeisMeses], [61.5, 775.25, 635, null, 22.08]);
  // CANTIDAD → ARS: ×100, enteros.
  const aArs = modelo.aplicarCorreccion(g, ["actividadAutos", "filas", 0, "unidad"], "ARS").actividadAutos.filas[0];
  assert.deepEqual([aArs.mensual, aArs.anual, aArs.seisMeses, aArs.doceMeses], [3500, 44100, 37500, 25800]);
  // Un indicador de la cartera vigente no gana claves nuevas al reescalar.
  const vig = modelo.aplicarCorreccion(g, ["carteraFedpat", "general", 0, "unidad"], "ARS").carteraFedpat.general[0];
  assert.equal("mensual" in vig || "anual" in vig, false);
});

test("v2 · las hojas nuevas están en el validador (el control M3 las cubre)", () => {
  const hojas = hojasConvex(modelo.reporteDatosValidator);
  for (const h of ["mensual", "anual", "varSeisMeses", "valores"]) assert.ok(hojas.has(h), h);
  const claves = clavesConvex(modelo.reporteDatosValidator);
  for (const k of CLAVES_V2) assert.ok(claves.includes(`.${k}`), k);
});

test("v2 · pantalla: las tablas nuevas no dependen de la vigente/comparativa, y la nav filtra Facturación", () => {
  const ui = sinComentarios(fuente("src/app/(agente)/agente/reporte-mensual/[mes]/secciones.tsx"));
  assert.match(ui, /if \(!a && h === undefined\) return <SinSeccion id="autos"/);
  assert.match(ui, /if \(!c && !hayV2\) return <SinSeccion id="cartera"/);
  assert.doesNotMatch(ui, /if \(!a\) return/);
  assert.doesNotMatch(ui, /if \(!c\) return <SinSeccion/);
  assert.match(ui, /id === "facturacion" \? d\.facturacionGrupo !== undefined/);
  assert.match(ui, /const conMensual = t\.periodos\.mensual !== null/);
  const page = sinComentarios(fuente("src/app/(agente)/agente/reporte-mensual/[mes]/page.tsx"));
  assert.match(page, /SECCIONES\.filter\(\(s\) => seccionVisible\(s\.id, datos\)\)/);
});

// ───────────────────────────── Impresión A4 (dic-26): C1–C6 ─────────────────────────────

const PAGINA_MES = "src/app/(agente)/agente/reporte-mensual/[mes]/page.tsx";
/** El bloque `@media print { … }` de CSS_IMPRESION (las reglas se buscan SÓLO ahí). */
function bloquePrint() {
  const src = fuente(PAGINA_MES);
  const css = src.slice(src.indexOf("const CSS_IMPRESION = `"), src.indexOf("`;", src.indexOf("const CSS_IMPRESION = `")));
  const i = css.indexOf("@media print {");
  assert.ok(i >= 0, "hay bloque @media print");
  return css.slice(i);
}

test("impresión: cada causa tiene su regla dentro de @media print", () => {
  const p = bloquePrint();
  // C1 · la tarjeta no recorta y la apaisada usa el ancho de la hoja
  assert.match(p, /\.rm-seccion > div \{[^}]*overflow: visible !important/);
  assert.match(p, /\.rm-tabla-ancha \{[^}]*width: 277mm/);
  // C2 · una sola grilla por tabla (subgrid) con mínimos de contenido
  assert.match(p, /\.rm-grilla-cont \{[^}]*display: grid !important;[^}]*grid-template-columns: var\(--rm-cols-print\)/);
  assert.match(p, /\.rm-grilla \{[^}]*grid-template-columns: subgrid !important;[^}]*column-gap: 8px !important/);
  // C3 · textos que se parten en vez de cortarse
  assert.match(p, /\.rm-txt \{[^}]*white-space: normal !important;[^}]*overflow: visible !important;[^}]*text-overflow: clip !important/);
  // C4 · títulos que no quedan solos y tablas/reclamos que no se parten
  assert.match(p, /\.rm-subtitulo, \.rm-seccion > div > div:first-child \{ break-after: avoid; \}/);
  assert.match(p, /\.rm-grilla-cont, #reclamos\.rm-seccion \{ break-inside: avoid; \}/);
  // C5 · filas bajas en papel
  assert.match(p, /\.rm-grilla \{ min-height: 26px !important; \}/);
  // C6 · papel blanco
  assert.match(p, /html, body \{ background: #fff !important; \}/);
});

test("impresión: TablaGrilla — encabezado y filas comparten la plantilla; mínimos por tipo de columna", () => {
  const src = sinComentarios(fuente("src/components/ui/TablaGrilla.tsx"));
  assert.equal((src.match(/gridTemplateColumns: "var\(--rm-cols\)"/g) ?? []).length, 2, "encabezado y filas usan la variable");
  assert.doesNotMatch(src, /gridTemplateColumns: cols\b/);
  assert.match(src, /minmax\(\$\{c\.alinear === "der" \? "max-content" : "min-content"\}, \$\{c\.ancho\}\)/);
  assert.match(src, /className="rm-grilla-cont"[^>]*"--rm-cols" as string\]: cols, \["--rm-cols-print" as string\]: colsPrint/);
  assert.match(src, /className="rm-grilla"/);
  assert.match(src, /className="rm-fila rm-grilla"/);
});

test("impresión: Txt de lectura lleva rm-txt; los subtítulos de las apaisadas viajan DENTRO de su rm-tabla-ancha", () => {
  const src = sinComentarios(fuente("src/app/(agente)/agente/reporte-mensual/[mes]/secciones.tsx"));
  const txt = src.slice(src.indexOf("export function Txt("), src.indexOf("const props = {"));
  assert.match(txt, /<span\s+className="rm-txt"/);
  assert.match(src, /className="rm-fila rm-subtitulo"/);
  const anchas = [...src.matchAll(/<div className="rm-tabla-ancha">\s*<SubTitulo>([^<]+)<\/SubTitulo>/g)].map((m) => m[1]);
  assert.deepEqual(anchas.sort(), ["Historia mensual", "Seguros generales · indicadores por ramo"]);
  assert.equal((src.match(/className="rm-tabla-ancha"/g) ?? []).length, 2, "no hay otra apaisada sin su subtítulo adentro");
});

test("impresión: 'Exportar PDF' sólo en la vista publicada (en borrador se imprimirían los controles)", () => {
  const src = sinComentarios(fuente(PAGINA_MES));
  const fin = src.indexOf("Exportar PDF");
  const boton = src.slice(src.lastIndexOf("{datos", fin), fin);
  assert.match(boton, /\{datos && viendo === "publicado" \? \(/);
});
