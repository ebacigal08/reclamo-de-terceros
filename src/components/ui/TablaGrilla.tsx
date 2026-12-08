import { CSSProperties, ReactNode } from "react";

/**
 * Tabla en grilla CSS (REC-165), el mismo lenguaje visual que las listas de
 * Cartera/Contactos: encabezado en `--bg-inset` con etiquetas en mayúsculas,
 * filas separadas por `--divider`, números a la derecha. Las filas de total van
 * en `--bg-subtle` y en negrita.
 *
 * Cartera y Contactos todavía tienen su copia propia; unificarlas es deuda
 * aparte (no se tocan acá).
 *
 * Impresión: cada fila lleva `rm-fila` (no se parte entre páginas) y el
 * contenedor `rm-tabla` saca el scroll horizontal. En pantalla el encabezado y
 * cada fila son grillas propias con la misma plantilla (`--rm-cols`, en `fr`).
 * Al imprimir, el contenedor `rm-grilla-cont` pasa a ser LA grilla
 * (`--rm-cols-print`) y el encabezado y las filas son `subgrid`: todas
 * comparten los mismos anchos, que no bajan del contenido —`max-content` en
 * las columnas numéricas (nunca se parten), `min-content` en las de texto (se
 * pueden partir en dos líneas)—. Las reglas están en el CSS de impresión del
 * reporte mensual.
 */
export type Columna = { titulo: ReactNode; ancho: string; alinear?: "izq" | "der" };
export type FilaGrilla = { key: string; celdas: ReactNode[]; enfasis?: "total" | "subtotal" };

const headCell: CSSProperties = {
  fontSize: "var(--text-label-size)",
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: "var(--text-tertiary)",
};

export function TablaGrilla({
  columnas,
  filas,
  minWidth,
  vacio = "Sin filas.",
}: {
  columnas: Columna[];
  filas: FilaGrilla[];
  minWidth?: number;
  vacio?: string;
}) {
  const cols = columnas.map((c) => c.ancho).join(" ");
  const colsPrint = columnas.map((c) => `minmax(${c.alinear === "der" ? "max-content" : "min-content"}, ${c.ancho})`).join(" ");
  const alinear = (i: number): CSSProperties =>
    columnas[i]?.alinear === "der" ? { textAlign: "right", justifyContent: "flex-end" } : {};
  return (
    <div className="rm-tabla" style={{ overflowX: "auto" }}>
      <div className="rm-grilla-cont" style={{ minWidth, ["--rm-cols" as string]: cols, ["--rm-cols-print" as string]: colsPrint }}>
        <div
          className="rm-grilla"
          style={{ display: "grid", gridTemplateColumns: "var(--rm-cols)", gap: 14, alignItems: "center", padding: "0 18px", minHeight: 38, background: "var(--bg-inset)", borderBottom: "1px solid var(--border)" }}
        >
          {columnas.map((c, i) => (
            <span key={i} style={{ ...headCell, ...alinear(i) }}>
              {c.titulo}
            </span>
          ))}
        </div>
        {filas.length === 0 ? (
          <div style={{ gridColumn: "1 / -1", padding: "18px", textAlign: "center", color: "var(--text-tertiary)", fontSize: "var(--text-body-sm-size)" }}>{vacio}</div>
        ) : (
          filas.map((f) => (
            <div
              key={f.key}
              className="rm-fila rm-grilla"
              style={{
                display: "grid",
                gridTemplateColumns: "var(--rm-cols)",
                gap: 14,
                alignItems: "center",
                padding: "0 18px",
                minHeight: 42,
                borderBottom: "1px solid var(--divider)",
                background: f.enfasis === "total" ? "var(--bg-subtle)" : undefined,
                fontWeight: f.enfasis ? 600 : undefined,
              }}
            >
              {f.celdas.map((c, i) => (
                <div key={i} style={{ display: "flex", alignItems: "center", minWidth: 0, fontSize: "var(--text-body-sm-size)", color: "var(--text-primary)", ...alinear(i) }}>
                  {c}
                </div>
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
