import { ReactNode } from "react";

/**
 * Tarjeta chica de un número clave (REC-165): etiqueta en mayúsculas, el valor
 * grande en mono y, debajo, un detalle opcional (una `Tendencia` y contra qué).
 * Misma superficie que `SectionCard` para que la franja de indicadores se lea
 * como parte de la página y no como un widget aparte.
 */
export function Indicador({ etiqueta, valor, detalle }: { etiqueta: string; valor: string; detalle?: ReactNode }) {
  return (
    <div
      className="rm-indicador"
      style={{
        background: "var(--bg-surface)",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-lg)",
        boxShadow: "var(--shadow-sm)",
        padding: "14px 16px",
        display: "flex",
        flexDirection: "column",
        gap: 6,
        minWidth: 0,
      }}
    >
      <span
        style={{ fontSize: "var(--text-label-size)", fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--text-tertiary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
      >
        {etiqueta}
      </span>
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 20, fontWeight: 600, color: "var(--text-primary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
        {valor}
      </span>
      {detalle ? <div style={{ fontSize: 11, color: "var(--text-tertiary)", display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>{detalle}</div> : null}
    </div>
  );
}
