/** Helpers de formato — Amparo CRM. */

/** Formatea una fecha a DD/MM/AAAA (convención del design system). */
export function formatFecha(input: string | number | Date): string {
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return "";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

/**
 * Fecha LOCAL de hoy en formato YYYY-MM-DD (usa getters locales, no toISOString
 * —que es UTC—). Fuente de "hoy" para reglas de calendario local (ej. el corte
 * de "plazo inminente" que se envía a `casos.listMine`). Coherente con
 * `diasHasta`/`estadoPlazo`, que trabajan en medianoche local.
 */
export function hoyLocalISO(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** Hora local en HH:MM (24h). Para los mensajes del chat (REC-34). */
export function formatHora(input: string | number | Date): string {
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** ¿Los dos instantes caen el mismo día local? Separadores de día del chat. */
export function mismoDia(a: string | number | Date, b: string | number | Date): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return (
    x.getFullYear() === y.getFullYear() &&
    x.getMonth() === y.getMonth() &&
    x.getDate() === y.getDate()
  );
}

/** Días entre hoy y una fecha (positivo = futuro). Útil para plazos. */
export function diasHasta(fecha: string | number | Date): number {
  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  const objetivo = new Date(fecha);
  objetivo.setHours(0, 0, 0, 0);
  return Math.round((objetivo.getTime() - hoy.getTime()) / 86_400_000);
}

/** Estado visual de un plazo: "vencido" | "proximo" | "ok". */
export function estadoPlazo(fechaVencimiento: string | number | Date): "vencido" | "proximo" | "ok" {
  const dias = diasHasta(fechaVencimiento);
  if (dias < 0) return "vencido";
  if (dias <= 3) return "proximo";
  return "ok";
}

/**
 * Tamaño de archivo legible (ej: 348_500 → "340 KB"; 2_100_000 → "2 MB").
 * Tolera `null`/`undefined` porque `tamanoBytes` es opcional en `documentos`
 * (docs viejos podrían no tenerlo) → devuelve "" en ese caso. Base 1024,
 * separador decimal local (coma en es-AR) y sin decimales para bytes/KB enteros.
 */
export function formatTamano(bytes: number | null | undefined): string {
  if (bytes == null || Number.isNaN(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  // Hasta 1 decimal para MB; sin ".0" si es entero.
  const redondeado = Math.round(mb * 10) / 10;
  return `${redondeado.toLocaleString("es-AR")} MB`;
}

/**
 * ¿El documento es una imagen? (por MIME o por extensión, para docs cuyo
 * `tipoMime` quedó `null`). Se usa sólo para elegir el ícono/miniatura, no para
 * decidir si el navegador la puede pintar (para eso, `esPreviewableEnNavegador`).
 */
export function esImagen(tipoMime: string | null, nombre: string): boolean {
  if (tipoMime && tipoMime.startsWith("image/")) return true;
  return /\.(jpe?g|png|heic)$/i.test(nombre);
}

/**
 * ¿El navegador puede previsualizar este archivo inline? Sólo JPG/PNG (que
 * `<img>` pinta) y PDF (via `<iframe>`). **HEIC/HEIF quedan afuera**: los
 * navegadores no los renderizan, y su `tipoMime` puede venir `null` (se aceptó
 * por extensión) → por eso se descartan también por extensión. Cualquier otro
 * formato → sólo descarga. El `tipoMime` puede faltar, así que hay fallback por
 * extensión del nombre.
 */
export function esPreviewableEnNavegador(tipoMime: string | null, nombre: string): boolean {
  const n = nombre.toLowerCase();
  if (/\.(heic|heif)$/.test(n) || tipoMime === "image/heic" || tipoMime === "image/heif") {
    return false;
  }
  if (tipoMime === "image/jpeg" || tipoMime === "image/png" || tipoMime === "application/pdf") {
    return true;
  }
  return /\.(jpe?g|png|pdf)$/.test(n);
}

/** Iniciales para avatares (ej: "Lucía Fernández" → "LF"). */
export function iniciales(nombre: string): string {
  return nombre
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

// ── REC-165 · Reporte mensual: montos, porcentajes y puntos ────────────────

const FMT_MONTO = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const FMT_ENTERO = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 });
const FMT_DOS = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Guion largo para "sin dato" (`null`). Distinto de "0". */
export const SIN_DATO = "—";

/**
 * Centavos → "$ 12.280.429,00" / "US$ 8.302,00". `null` → "—" (sin dato).
 * Los negativos llevan el signo adelante: "−$ 5.960,00".
 */
export function formatMonto(centavos: number | null, moneda: "ARS" | "USD" = "ARS"): string {
  if (centavos === null) return SIN_DATO;
  const signo = centavos < 0 ? "−" : "";
  const simbolo = moneda === "USD" ? "US$" : "$";
  return `${signo}${simbolo} ${FMT_MONTO.format(Math.abs(centavos) / 100)}`;
}

/** Cantidad entera con separador de miles. `null` → "—". */
export function formatCantidad(n: number | null): string {
  return n === null ? SIN_DATO : FMT_ENTERO.format(n);
}

/** 3.08 → "3,08%". `null` → "—". */
export function formatPorcentaje(n: number | null): string {
  return n === null ? SIN_DATO : `${FMT_DOS.format(n)}%`;
}

/** −0.31 → "−0,31 pp" (puntos porcentuales). `null` → "—". */
export function formatPuntos(n: number | null): string {
  if (n === null) return SIN_DATO;
  return `${n < 0 ? "−" : n > 0 ? "+" : ""}${FMT_DOS.format(Math.abs(n))} pp`;
}

/**
 * Texto que escribe el agente al corregir una celda → número, o `null` si lo
 * dejó vacío o con "-". Acepta formato argentino ("12.280.429,50") y también
 * punto decimal sin miles ("8302.5"). `undefined` = no se entiende.
 */
export function parsearNumeroAR(texto: string): number | null | undefined {
  const t = texto.trim().replace(/^(US\$|UD\$|\$)/i, "").replace(/%$/, "").replace(/−/g, "-").trim();
  if (t === "" || t === "-" || t === "—") return null;
  let normal: string;
  if (t.includes(",")) normal = t.replace(/\./g, "").replace(",", ".");
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) normal = t.replace(/\./g, "");
  else normal = t;
  if (!/^-?\d+(\.\d+)?$/.test(normal)) return undefined;
  return Number(normal);
}
