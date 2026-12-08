/**
 * REC-165 / REC-174 · Carga del reporte mensual (cambio 3: sin API key en el CRM).
 *
 *   node scripts/importar-reporte.mjs --validar <datos.json>
 *   node scripts/importar-reporte.mjs --simular <datos.json> [--prod]
 *   node scripts/importar-reporte.mjs --aplicar <datos.json> --pdf <reporte.pdf> [--prod]
 *
 * Proceso mensual: el usuario le pasa el PDF a Claude Code → Claude lo
 * transcribe a `AAAA-MM.json` (formato `reporte-mensual/v2` —o v1, el de mayo-26—, montos en
 * UNIDADES) → `--validar` → `--simular` → `--aplicar` → el agente revisa y
 * publica en `/agente/reporte-mensual`. Nada se publica solo.
 *
 *   --validar  100% local: no lee `.env`, no resuelve destino, no se conecta.
 *   --simular  UNA llamada a `cargarBorrador` con dryRun: no pide URL de
 *              subida, no sube el PDF y no escribe.
 *   --aplicar  sube el PDF y carga el borrador. Si la carga falla después de
 *              subir, intenta borrar el PDF recién subido; si no puede, el
 *              resultado es INCIERTO y hay que comprobar el mes (ver `ejecutar`).
 *
 * ⚠️ DESTINO: `convex-destino.mjs`, el guard de Cartera/Contactos. Sin `--prod`
 * va al dev de `.env.local`.
 *
 * ⚠️ DATOS SENSIBLES (sueldos, inversiones): el JSON y el PDF viven FUERA del
 * repo (`~/Desktop/Resumen mensual/`). Este script imprime conteos y
 * advertencias, nunca los datos.
 */

import { readFileSync, existsSync } from "node:fs";
import { basename, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import { prepararCarga, ejecutar, ErrorCarga } from "./reporte-mensual-carga.mjs";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const MODOS = ["--validar", "--simular", "--aplicar"];

function uso(m) {
  if (m) console.error(`✗ ${m}\n`);
  console.error("Uso: node scripts/importar-reporte.mjs (--validar | --simular | --aplicar) <datos.json> [--pdf <reporte.pdf>] [--prod]");
  process.exit(2);
}

// ── Argumentos ──────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const modos = argv.filter((a) => MODOS.includes(a));
if (modos.length !== 1) uso(modos.length ? "un solo modo por corrida" : "falta el modo");
const modo = modos[0].slice(2);
const prod = argv.includes("--prod");
const iPdf = argv.indexOf("--pdf");
const pdfPath = iPdf >= 0 ? argv[iPdf + 1] : undefined;
const desconocidos = argv.filter((a, i) => a.startsWith("--") && !MODOS.includes(a) && a !== "--prod" && a !== "--pdf" && i !== iPdf + 1);
if (desconocidos.length) uso(`flag desconocido: ${desconocidos.join(" ")}`);
const posicionales = argv.filter((a, i) => !a.startsWith("--") && i !== iPdf + 1);
if (posicionales.length !== 1) uso("un archivo de datos .json");
const jsonPath = posicionales[0];
if (modo === "validar" && (prod || pdfPath)) uso("--validar es local: no lleva --prod ni --pdf");
if (modo === "simular" && pdfPath) uso("--simular no sube el PDF: sacá --pdf");
if (modo === "aplicar" && !pdfPath) uso("--aplicar necesita --pdf <reporte.pdf>");
if (!existsSync(jsonPath)) uso(`no existe ${jsonPath}`);
if (pdfPath && !existsSync(pdfPath)) uso(`no existe ${pdfPath}`);

// ── 1. Validar (local) ──────────────────────────────────────────────────────
let carga;
try {
  carga = prepararCarga(readFileSync(jsonPath, "utf8"));
} catch (e) {
  if (e instanceof ErrorCarga) {
    console.error(`✗ No es cargable — no se escribió nada.\n  ${e.message}`);
    process.exit(1);
  }
  throw e;
}

const d = carga.datos;
const n = (x) => (x ? x.filas?.length ?? 0 : 0);
console.log(`Datos: ${basename(jsonPath)} · mes ${carga.mes} (${d.mesEtiqueta})`);
console.log(
  `  secciones: autos ${d.autos ? d.autos.companias.length + " compañías" : "—"} · cartera ${d.carteraFedpat ? d.carteraFedpat.ramos.length + " ramos" : "—"} · ` +
    `cash flow ${n(d.cashFlow)} filas · gastos ${n(d.gastosFijos)} · ganancia ${n(d.ganancia)} · logan ${n(d.logan)} · reclamos ${d.reclamos ? d.reclamos.conteos.length + " estados" : "—"}`,
);
if (d.autosHistoria !== undefined) {
  // v2: "—" = la tabla vino en null (el PDF de este mes no la trae).
  console.log(
    `  v2: historia autos ${n(d.autosHistoria)} filas · actividad autos ${n(d.actividadAutos)} · actividad ${n(d.actividadGeneral)} · ` +
      `rendimiento ${n(d.rendimiento)} · facturación grupo ${n(d.facturacionGrupo)}`,
  );
}
console.log(`  advertencias: ${carga.advertencias.length}`);
for (const a of carga.advertencias) console.log(`    · ${a}`);

if (modo === "validar") {
  console.log("\n--validar: no se conectó a ningún deployment. Nada escrito.");
  process.exit(0);
}

// ── 2. Destino (recién acá se leen los .env) ────────────────────────────────
const { resolverDestino, ErrorDestino } = await import("./convex-destino.mjs");
const leer = (rel) => {
  const p = join(RAIZ, rel);
  return existsSync(p) ? readFileSync(p, "utf8") : null;
};
let destino;
try {
  destino = resolverDestino({ prod, entorno: process.env, archivos: { envLocal: leer(".env.local"), env: leer(".env") } });
} catch (e) {
  if (e instanceof ErrorDestino) {
    console.error(`\n✗ Destino inseguro — no se hizo nada.\n  ${e.message}`);
    process.exit(1);
  }
  throw e;
}
console.log(`\nDestino: ${destino.anuncio}`);
console.log(`Modo:    ${modo === "aplicar" ? "REAL — sube el PDF y carga el borrador" : "SIMULACIÓN — no sube ni escribe"}\n`);

function convexRun(fn, args) {
  const out = execFileSync("npx", ["convex", "run", fn, JSON.stringify(args), ...destino.flags], {
    cwd: RAIZ,
    env: destino.entornoHijo,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
  const t = out.trim();
  try {
    return JSON.parse(t);
  } catch {
    // `convex run` imprime strings sin comillas en algunos casos (la URL).
    return t.replace(/^"|"$/g, "");
  }
}

async function subirPdf(url, pdf) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: pdf });
  if (!r.ok) throw new ErrorCarga(`La subida del PDF falló (HTTP ${r.status}). No se escribió nada.`);
  const { storageId } = await r.json();
  return storageId;
}

try {
  const r = await ejecutar({
    modo,
    carga,
    pdf: pdfPath ? readFileSync(pdfPath) : undefined,
    archivoNombre: pdfPath ? basename(pdfPath) : `${carga.mes}.pdf`,
    convexRun,
    subirPdf,
  });
  const res = r.resultado;
  console.log(
    `${modo === "aplicar" ? "✓ Borrador cargado" : "Simulación OK"}: ${res.accion === "reemplazar" ? "reemplaza el borrador anterior" : "crea el borrador"} de ${res.mes}` +
      (res.publicadoActual ? " · el PUBLICADO actual no se toca hasta que confirmes." : "."),
  );
  if (modo === "aplicar") console.log(`\nAhora: revisalo y publicalo en /agente/reporte-mensual/${carga.mes}`);
} catch (e) {
  console.error(`✗ ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
