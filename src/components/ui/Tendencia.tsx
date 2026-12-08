import { Minus, TrendingDown, TrendingUp } from "lucide-react";
import { formatCantidad, formatMonto, formatPorcentaje, formatPuntos, SIN_DATO } from "@/lib/format";

/**
 * Una variación con flecha y color (REC-165).
 *
 * `sentido` dice si que el número SUBA es bueno o malo: en asegurados o prima,
 * subir es bueno (verde); en siniestralidad, gastos o "fuera de norma", subir es
 * malo (rojo). `neutro` no colorea. El color nunca es la única señal: siempre
 * va la flecha y el signo.
 *
 * El valor es el IMPRESO en el reporte; este componente sólo lo presenta.
 */
export function Tendencia({
  valor,
  formato,
  moneda = "ARS",
  sentido = "subir-es-bueno",
  tamano = 12,
}: {
  valor: number | null;
  formato: "porcentaje" | "puntos" | "cantidad" | "monto";
  moneda?: "ARS" | "USD";
  sentido?: "subir-es-bueno" | "subir-es-malo" | "neutro";
  tamano?: number;
}) {
  if (valor === null) {
    return <span style={{ fontFamily: "var(--font-mono)", fontSize: tamano, color: "var(--text-tertiary)" }}>{SIN_DATO}</span>;
  }
  const dir = valor > 0 ? 1 : valor < 0 ? -1 : 0;
  const bueno = sentido === "neutro" || dir === 0 ? null : sentido === "subir-es-bueno" ? dir > 0 : dir < 0;
  const color = bueno === null ? "var(--text-tertiary)" : bueno ? "var(--success-700)" : "var(--danger-700)";
  const Icono = dir > 0 ? TrendingUp : dir < 0 ? TrendingDown : Minus;

  let texto: string;
  if (formato === "puntos") texto = formatPuntos(valor);
  else {
    const abs = Math.abs(valor);
    const cuerpo =
      formato === "porcentaje" ? formatPorcentaje(abs) : formato === "monto" ? formatMonto(abs, moneda) : formatCantidad(abs);
    texto = `${dir > 0 ? "+" : dir < 0 ? "−" : ""}${cuerpo}`;
  }

  return (
    <span
      style={{ display: "inline-flex", alignItems: "center", gap: 4, color, fontFamily: "var(--font-mono)", fontSize: tamano, fontWeight: 600, whiteSpace: "nowrap" }}
    >
      <Icono size={tamano + 2} strokeWidth={1.5} aria-hidden />
      {texto}
    </span>
  );
}
