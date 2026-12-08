"use client";

import { createContext, CSSProperties, ReactNode, useContext, useSyncExternalStore } from "react";
import { SectionCard, TablaGrilla, Tendencia, type Columna, type FilaGrilla } from "@/components/ui";
import {
  formatCantidad,
  formatMonto,
  formatPorcentaje,
  formatPuntos,
  parsearNumeroAR,
  SIN_DATO,
} from "@/lib/format";
import {
  normalizarConcepto,
  OPCIONES_ENUM,
  type ReporteDatos,
  type Ruta,
  type Serie,
  type SerieCantidad,
  type TablaActividad,
} from "@convex/reporteMensualModelo";
import type { ControlEdiciones } from "./edicion";

/**
 * Las 7 secciones del "Resumen Mensual BEPS" con el design system del CRM
 * (REC-166 a REC-172). Cada número y cada texto es el IMPRESO en el PDF: acá no
 * se calcula nada, sólo se presenta, y las variaciones que se ven son las
 * impresas.
 *
 * En modo revisión (borrador) TODA hoja es editable (M3 de la auditoría):
 * números, etiquetas, períodos, meses, textos y también moneda/unidad/rol, éstos
 * con un selector de valores cerrados. Cada celda pasa por `ControlEdiciones`
 * (M2): marca sucia al escribir, valida y encola el guardado al salir, y queda
 * inválida si no se pudo interpretar o el servidor la rechazó. Con una celda
 * inválida o sucia no se puede publicar.
 */

// ───────────────────────────── Edición ─────────────────────────────

type Edicion = {
  editable: boolean;
  control: ControlEdiciones | null;
  /** Guarda una celda contra una revisión; devuelve la revisión nueva. */
  corregir: (ruta: Ruta, valor: number | string | null, revision: number) => Promise<number>;
};
const EdicionCtx = createContext<Edicion>({ editable: false, control: null, corregir: async (_r, _v, rev) => rev });
export const EdicionProvider = EdicionCtx.Provider;

const sinControl = () => () => {};
/** ¿Esta celda está marcada inválida? (re-renderiza cuando cambia el control) */
function useInvalida(clave: string): boolean {
  const { control } = useContext(EdicionCtx);
  return useSyncExternalStore(
    control ? (f) => control.suscribir(f) : sinControl,
    () => control?.esInvalida(clave) ?? false,
    () => false,
  );
}

type Formato = "cantidad" | "monto" | "porcentaje" | "puntos";

function mostrar(valor: number | null, formato: Formato, moneda: "ARS" | "USD" = "ARS"): string {
  if (formato === "monto") return formatMonto(valor, moneda);
  if (formato === "porcentaje") return formatPorcentaje(valor);
  if (formato === "puntos") return formatPuntos(valor);
  return formatCantidad(valor);
}

/** Valor para el input de edición: sin símbolo, en unidades (no centavos). */
function paraEditar(valor: number | null, formato: Formato): string {
  if (valor === null) return "";
  const n = formato === "monto" ? valor / 100 : valor;
  return n.toLocaleString("es-AR", { maximumFractionDigits: 2, useGrouping: false });
}

const inputBase = (invalida: boolean): CSSProperties => ({
  width: "100%",
  padding: "4px 6px",
  borderRadius: "var(--radius-sm)",
  border: `1px solid ${invalida ? "var(--danger-500)" : "var(--border)"}`,
  background: invalida ? "var(--danger-50)" : "var(--bg-surface)",
  color: "var(--text-primary)",
  fontSize: 12,
});

/** Una celda numérica: texto mono en lectura, input en revisión. */
export function Num({
  valor,
  ruta,
  formato,
  moneda,
  fuerte,
}: {
  valor: number | null;
  ruta: Ruta;
  formato: Formato;
  moneda?: "ARS" | "USD";
  fuerte?: boolean;
}) {
  const { editable, control, corregir } = useContext(EdicionCtx);
  const clave = ruta.join(".");
  const invalida = useInvalida(clave);
  if (!editable || !control) {
    return (
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: fuerte ? 600 : 400, color: valor === null ? "var(--text-tertiary)" : "var(--text-primary)", whiteSpace: "nowrap" }}>
        {mostrar(valor, formato, moneda)}
      </span>
    );
  }
  return (
    <input
      key={`${valor}`}
      defaultValue={paraEditar(valor, formato)}
      placeholder={SIN_DATO}
      aria-label={clave}
      aria-invalid={invalida}
      title={invalida ? "No se pudo interpretar o guardar este valor" : undefined}
      onChange={() => control.tocar(clave)}
      onBlur={(e) => {
        const n = parsearNumeroAR(e.target.value);
        const nuevo = n === undefined ? undefined : n === null ? null : formato === "monto" ? Math.round(n * 100) : n;
        void control.confirmar(
          clave,
          nuevo === undefined ? { ok: false } : { ok: true, valor: nuevo, cambio: nuevo !== valor },
          (v, rev) => corregir(ruta, v, rev),
        );
      }}
      style={{ ...inputBase(invalida), maxWidth: 150, textAlign: "right", fontFamily: "var(--font-mono)" }}
    />
  );
}

/**
 * Una celda de texto impreso (etiquetas, conceptos, períodos, comentarios,
 * celdas del cuadro Logan). `nullable` = la hoja admite "sin dato" (vacío).
 * `heredar` = en lectura toma el estilo del contenedor (p. ej. un encabezado).
 */
export function Txt({
  valor,
  ruta,
  mono,
  nullable,
  heredar,
  multilinea,
}: {
  valor: string | null;
  ruta: Ruta;
  mono?: boolean;
  nullable?: boolean;
  heredar?: boolean;
  multilinea?: boolean;
}) {
  const { editable, control, corregir } = useContext(EdicionCtx);
  const clave = ruta.join(".");
  const invalida = useInvalida(clave);
  if (!editable || !control) {
    if (heredar) return <>{valor ?? SIN_DATO}</>;
    return (
      <span
        className="rm-txt"
        style={{
          fontFamily: mono ? "var(--font-mono)" : undefined,
          fontSize: mono ? 12 : "var(--text-body-sm-size)",
          color: valor === null ? "var(--text-tertiary)" : "var(--text-primary)",
          whiteSpace: multilinea ? "normal" : "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          minWidth: 0,
        }}
      >
        {valor ?? SIN_DATO}
      </span>
    );
  }
  const props = {
    key: `${valor}`,
    defaultValue: valor ?? "",
    "aria-label": clave,
    "aria-invalid": invalida,
    onChange: () => control.tocar(clave),
    onBlur: (e: { target: { value: string } }) => {
      const t = e.target.value.trim();
      const nuevo = t === "" ? (nullable ? null : undefined) : t;
      void control.confirmar(
        clave,
        nuevo === undefined ? { ok: false } : { ok: true, valor: nuevo, cambio: nuevo !== valor },
        (v, rev) => corregir(ruta, v, rev),
      );
    },
    style: { ...inputBase(invalida), fontFamily: mono ? "var(--font-mono)" : "var(--font-sans)", textTransform: "none" as const, letterSpacing: "normal", fontWeight: 400 },
  };
  return multilinea ? <textarea rows={2} {...props} /> : <input {...props} />;
}

/** Un campo de interpretación (moneda / unidad / rol): selector de valores cerrados. */
function Opcion({ valor, ruta, campo }: { valor: string; ruta: Ruta; campo: keyof typeof OPCIONES_ENUM }) {
  const { editable, control, corregir } = useContext(EdicionCtx);
  const clave = ruta.join(".");
  const invalida = useInvalida(clave);
  if (!editable || !control) return null;
  return (
    <select
      key={valor}
      defaultValue={valor}
      aria-label={clave}
      aria-invalid={invalida}
      onChange={(e) => {
        control.tocar(clave);
        void control.confirmar(clave, { ok: true, valor: e.target.value, cambio: e.target.value !== valor }, (v, rev) => corregir(ruta, v, rev));
      }}
      style={{ ...inputBase(invalida), width: "auto", fontSize: 11, fontFamily: "var(--font-mono)" }}
    >
      {OPCIONES_ENUM[campo].map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </select>
  );
}

function Comentarios({ texto, ruta }: { texto: string | null; ruta: Ruta }) {
  const { editable } = useContext(EdicionCtx);
  if (!texto && !editable) return null;
  return (
    <div style={{ padding: "12px 18px", fontSize: "var(--text-body-sm-size)", color: "var(--text-secondary)", borderTop: "1px solid var(--divider)", lineHeight: 1.5 }}>
      {editable ? <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginBottom: 4 }}>Comentarios del reporte</div> : null}
      <Txt valor={texto} ruta={ruta} nullable multilinea />
    </div>
  );
}

function Seccion({ id, title, right, children }: { id: string; title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="rm-seccion" style={{ scrollMarginTop: 16 }}>
      <SectionCard title={title} right={right} pad="0">
        {children}
      </SectionCard>
    </section>
  );
}

/** Conceptos donde que SUBA es malo (gastos, siniestralidad, fuera de norma). */
function sentidoDe(concepto: string): "subir-es-bueno" | "subir-es-malo" {
  const c = normalizarConcepto(concepto);
  return /siniestr|fuera de norma|gasto|fijos/.test(c) ? "subir-es-malo" : "subir-es-bueno";
}

/** Una variación IMPRESA: con flecha en lectura, editable en revisión. */
function DifONum({
  valor,
  ruta,
  formato,
  sentido = "subir-es-bueno",
}: {
  valor: number | null;
  ruta: Ruta;
  formato: "cantidad" | "porcentaje" | "puntos";
  sentido?: "subir-es-bueno" | "subir-es-malo" | "neutro";
}) {
  const { editable } = useContext(EdicionCtx);
  if (editable) return <Num valor={valor} ruta={ruta} formato={formato} />;
  return <Tendencia valor={valor} formato={formato} sentido={sentido} />;
}

const Sub = ({ children }: { children: ReactNode }) => (
  <span style={{ fontSize: 12, color: "var(--text-tertiary)" }}>{children}</span>
);

// ───────────────────────────── Secciones ─────────────────────────────

export const SECCIONES = [
  { id: "autos", titulo: "Autos por compañía" },
  { id: "cartera", titulo: "Cartera FedPat" },
  // v2: sólo existe si la carga trae la clave (`seccionVisible`).
  { id: "facturacion", titulo: "Facturación del grupo" },
  { id: "cashflow", titulo: "Cash flow" },
  { id: "gastos", titulo: "Gastos fijos" },
  { id: "ganancia", titulo: "Ganancia mensual" },
  { id: "logan", titulo: "Logan" },
  { id: "reclamos", titulo: "Reclamos" },
] as const;

/**
 * ¿Se pinta esta sección para estos datos? Las de v1 siempre (si faltan, dicen
 * que no vinieron). Facturación (v2) sólo si la carga trae la clave: un mes
 * cargado con v1 se ve igual que antes, sin secciones vacías nuevas.
 */
export function seccionVisible(id: (typeof SECCIONES)[number]["id"], d: ReporteDatos): boolean {
  return id === "facturacion" ? d.facturacionGrupo !== undefined : true;
}

export function Secciones({ datos }: { datos: ReporteDatos }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <DatosDelReporte d={datos} />
      <SeccionAutos d={datos} />
      <SeccionCartera d={datos} />
      {seccionVisible("facturacion", datos) ? (
        <SeccionSerie id="facturacion" titulo="Facturación total grupo Beps" serie={datos.facturacionGrupo ?? null} raiz="facturacionGrupo" />
      ) : null}
      <SeccionSerie id="cashflow" titulo="Cash flow" serie={datos.cashFlow} raiz="cashFlow" />
      <SeccionSerie id="gastos" titulo="Gastos fijos" serie={datos.gastosFijos} raiz="gastosFijos" />
      <SeccionSerie id="ganancia" titulo="Ganancia mensual" serie={datos.ganancia} raiz="ganancia" />
      <SeccionLogan d={datos} />
      <SeccionReclamos d={datos} />
    </div>
  );
}

/** Sólo en revisión: los textos de cabecera del PDF (título, mes impreso, mes detectado). */
function DatosDelReporte({ d }: { d: ReporteDatos }) {
  const { editable } = useContext(EdicionCtx);
  if (!editable) return null;
  const campo = (etiqueta: string, nodo: ReactNode) => (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11, color: "var(--text-tertiary)", minWidth: 0 }}>
      {etiqueta}
      {nodo}
    </label>
  );
  return (
    <Seccion id="datos" title="Datos del reporte">
      <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", gap: 12, padding: "14px 18px" }}>
        {campo("Título", <Txt valor={d.titulo} ruta={["titulo"]} />)}
        {campo("Mes impreso", <Txt valor={d.mesEtiqueta} ruta={["mesEtiqueta"]} />)}
        {campo("Mes detectado (AAAA-MM)", <Txt valor={d.mesDetectado} ruta={["mesDetectado"]} mono nullable />)}
      </div>
    </Seccion>
  );
}

function SinSeccion({ id, titulo }: { id: string; titulo: string }) {
  return (
    <Seccion id={id} title={titulo}>
      <p style={{ margin: 0, padding: "16px 18px", fontSize: "var(--text-body-sm-size)", color: "var(--text-tertiary)" }}>
        Esta sección no vino en el PDF de este mes.
      </p>
    </Seccion>
  );
}

function SeccionAutos({ d }: { d: ReporteDatos }) {
  const a = d.autos;
  const h = d.autosHistoria;
  // La historia (v2) es independiente: se muestra aunque falte la comparativa.
  if (!a && h === undefined) return <SinSeccion id="autos" titulo="Autos por compañía" />;
  return (
    <Seccion id="autos" title="Autos por compañía" right={<Sub>Comparativa ramo automotores intercompañía</Sub>}>
      {a ? <ComparativaAutos a={a} /> : <TablaAusente titulo="Comparativa del mes" />}
      {h === undefined ? null : h ? <HistoriaAutos h={h} /> : <TablaAusente titulo="Historia mensual" />}
    </Seccion>
  );
}

/** Una tabla v2 que este PDF no trajo (la clave vino en `null`). */
function TablaAusente({ titulo }: { titulo: string }) {
  return (
    <>
      <SubTitulo>{titulo}</SubTitulo>
      <p className="rm-fila" style={{ margin: 0, padding: "0 18px 14px", fontSize: "var(--text-body-sm-size)", color: "var(--text-tertiary)" }}>
        Esta tabla no vino en el PDF de este mes.
      </p>
    </>
  );
}

function ComparativaAutos({ a }: { a: NonNullable<ReporteDatos["autos"]> }) {
  const cols: Columna[] = [
    { titulo: "Compañía", ancho: "1.4fr" },
    { titulo: <Txt valor={a.etiquetaAnterior} ruta={["autos", "etiquetaAnterior"]} heredar />, ancho: "1fr", alinear: "der" },
    { titulo: <Txt valor={a.etiquetaActual} ruta={["autos", "etiquetaActual"]} heredar />, ancho: "1fr", alinear: "der" },
    { titulo: "Diferencia", ancho: "1fr", alinear: "der" },
  ];
  const filas: FilaGrilla[] = a.companias.map((c, i) => ({
    key: `c${i}`,
    celdas: [
      <Txt key="n" valor={c.nombre} ruta={["autos", "companias", i, "nombre"]} />,
      <Num key="a" valor={c.anterior} ruta={["autos", "companias", i, "anterior"]} formato="cantidad" />,
      <Num key="b" valor={c.actual} ruta={["autos", "companias", i, "actual"]} formato="cantidad" />,
      <DifONum key="d" valor={c.diferencia} ruta={["autos", "companias", i, "diferencia"]} formato="cantidad" />,
    ],
  }));
  filas.push({
    key: "total",
    enfasis: "total",
    celdas: [
      <span key="n" style={{ fontSize: "var(--text-body-sm-size)" }}>Total</span>,
      <Num key="a" valor={a.total.anterior} ruta={["autos", "total", "anterior"]} formato="cantidad" fuerte />,
      <Num key="b" valor={a.total.actual} ruta={["autos", "total", "actual"]} formato="cantidad" fuerte />,
      <DifONum key="d" valor={a.total.diferencia} ruta={["autos", "total", "diferencia"]} formato="cantidad" />,
    ],
  });
  const ia = a.interanual;
  return (
    <>
      <TablaGrilla columnas={cols} filas={filas} />
      {ia ? (
        <div className="rm-fila" style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", padding: "12px 18px", borderTop: "1px solid var(--divider)" }}>
          <span style={{ fontSize: "var(--text-label-size)", fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--text-tertiary)" }}>Interanual</span>
          <span style={{ minWidth: 90 }}><Txt valor={ia.etiquetaAnterior} ruta={["autos", "interanual", "etiquetaAnterior"]} /></span>
          <Num valor={ia.anterior} ruta={["autos", "interanual", "anterior"]} formato="cantidad" />
          <span style={{ color: "var(--text-tertiary)" }}>→</span>
          <span style={{ minWidth: 90 }}><Txt valor={ia.etiquetaActual} ruta={["autos", "interanual", "etiquetaActual"]} /></span>
          <Num valor={ia.actual} ruta={["autos", "interanual", "actual"]} formato="cantidad" fuerte />
          <DifONum valor={ia.diferencia} ruta={["autos", "interanual", "diferencia"]} formato="cantidad" />
        </div>
      ) : null}
    </>
  );
}

/** v2 · Historia mensual de autos por compañía: CANTIDADES tal como se imprimen. */
function HistoriaAutos({ h }: { h: SerieCantidad }) {
  const { editable } = useContext(EdicionCtx);
  const cols: Columna[] = [
    { titulo: "Concepto", ancho: editable ? "1.8fr" : "1.2fr" },
    ...h.meses.map((m, j) => ({ titulo: <Txt valor={m} ruta={["autosHistoria", "meses", j]} heredar />, ancho: "0.8fr", alinear: "der" as const })),
  ];
  const filas: FilaGrilla[] = h.filas.map((f, i) => ({
    key: `h${i}`,
    enfasis: f.rol === "TOTAL" ? "total" : f.rol === "SUBTOTAL" ? "subtotal" : undefined,
    celdas: [
      <span key="c" style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0, width: "100%" }}>
        <Txt valor={f.concepto} ruta={["autosHistoria", "filas", i, "concepto"]} />
        {editable ? <Opcion valor={f.rol} ruta={["autosHistoria", "filas", i, "rol"]} campo="rol" /> : null}
      </span>,
      ...f.valores.map((v, j) => (
        <Num key={j} valor={v} ruta={["autosHistoria", "filas", i, "valores", j]} formato="cantidad" fuerte={f.rol !== "DETALLE"} />
      )),
    ],
  }));
  return (
    <>
      {/* El subtítulo va ADENTRO: viaja con la tabla a la hoja apaisada. */}
      <div className="rm-tabla-ancha">
        <SubTitulo>Historia mensual</SubTitulo>
        <TablaGrilla columnas={cols} filas={filas} minWidth={editable ? 1500 : 1180} />
      </div>
      <Comentarios texto={h.comentarios} ruta={["autosHistoria", "comentarios"]} />
    </>
  );
}

/** Las tablas v2 de la cartera, en el orden del PDF. */
const TABLAS_ACTIVIDAD = [
  { raiz: "actividadAutos", titulo: "Actividad · autos" },
  { raiz: "actividadGeneral", titulo: "Actividad" },
  { raiz: "rendimiento", titulo: "Rendimiento" },
] as const;

function SeccionCartera({ d }: { d: ReporteDatos }) {
  const c = d.carteraFedpat;
  const hayV2 = TABLAS_ACTIVIDAD.some((t) => d[t.raiz] !== undefined);
  // Las tablas de actividad (v2) son independientes: se muestran aunque falte la vigente.
  if (!c && !hayV2) return <SinSeccion id="cartera" titulo="Cartera FedPat" />;
  const actividad = TABLAS_ACTIVIDAD.map(({ raiz, titulo }) => {
    const t = d[raiz];
    if (t === undefined) return null;
    return t ? <TablaActividadFedpat key={raiz} t={t} raiz={raiz} titulo={titulo} /> : <TablaAusente key={raiz} titulo={titulo} />;
  });
  if (!c) {
    return (
      <Seccion id="cartera" title="Cartera FedPat" right={<Sub>Crecimiento de pólizas y matrículas: último mes, semestre y año</Sub>}>
        <TablaAusente titulo="Cartera vigente" />
        {actividad}
      </Seccion>
    );
  }
  const p = c.periodos;
  const per = (k: "actual" | "mesAnterior" | "seisMeses" | "doceMeses", prefijo: string) => (
    <span style={{ display: "inline-flex", gap: 4, alignItems: "center", justifyContent: "flex-end", minWidth: 0 }}>
      {prefijo} <Txt valor={p[k]} ruta={["carteraFedpat", "periodos", k]} heredar />
    </span>
  );
  const cols: Columna[] = [
    { titulo: "Indicador", ancho: "1.4fr" },
    { titulo: per("actual", "Actual"), ancho: "1.1fr", alinear: "der" },
    { titulo: per("mesAnterior", "Mes ant."), ancho: "1.1fr", alinear: "der" },
    { titulo: "Var.", ancho: "0.8fr", alinear: "der" },
    { titulo: per("seisMeses", "6 m"), ancho: "1.1fr", alinear: "der" },
    { titulo: "Var.", ancho: "0.8fr", alinear: "der" },
    { titulo: per("doceMeses", "12 m"), ancho: "1.1fr", alinear: "der" },
    { titulo: "Var.", ancho: "0.8fr", alinear: "der" },
  ];
  const tabla = (grupo: "general" | "autos") =>
    c[grupo].map((ind, i) => {
      const f: Formato = ind.unidad === "ARS" ? "monto" : ind.unidad === "PORCENTAJE" ? "porcentaje" : "cantidad";
      const fv = ind.unidad === "PORCENTAJE" ? "puntos" : "porcentaje";
      const sentido = sentidoDe(ind.indicador);
      const r = (k: string): Ruta => ["carteraFedpat", grupo, i, k];
      return {
        key: `${grupo}${i}`,
        celdas: [
          <span key="n" style={{ display: "flex", gap: 6, alignItems: "center", minWidth: 0 }}>
            <Txt valor={ind.indicador} ruta={r("indicador")} />
            <Opcion valor={ind.unidad} ruta={r("unidad")} campo="unidad" />
          </span>,
          <Num key="1" valor={ind.actual} ruta={r("actual")} formato={f} fuerte />,
          <Num key="2" valor={ind.mesAnterior} ruta={r("mesAnterior")} formato={f} />,
          <DifONum key="3" valor={ind.varMesAnterior} ruta={r("varMesAnterior")} formato={fv} sentido={sentido} />,
          <Num key="4" valor={ind.seisMeses} ruta={r("seisMeses")} formato={f} />,
          <DifONum key="5" valor={ind.varSeisMeses} ruta={r("varSeisMeses")} formato={fv} sentido={sentido} />,
          <Num key="6" valor={ind.doceMeses} ruta={r("doceMeses")} formato={f} />,
          <DifONum key="7" valor={ind.varDoceMeses} ruta={r("varDoceMeses")} formato={fv} sentido={sentido} />,
        ],
      };
    });

  const colsRamo: Columna[] = [
    { titulo: "Ramo", ancho: "0.5fr" },
    { titulo: "Descripción", ancho: "1.6fr" },
    { titulo: "Certif.", ancho: "0.7fr", alinear: "der" },
    { titulo: "Var. anual", ancho: "0.8fr", alinear: "der" },
    { titulo: "Prima anualizada", ancho: "1.3fr", alinear: "der" },
    { titulo: "Part.", ancho: "0.7fr", alinear: "der" },
    { titulo: "Var. anual", ancho: "0.8fr", alinear: "der" },
    { titulo: "Prima cobrada", ancho: "1.3fr", alinear: "der" },
    { titulo: "Pago siniestros", ancho: "1.3fr", alinear: "der" },
    { titulo: "Siniestr.", ancho: "0.8fr", alinear: "der" },
    { titulo: "Var. anual", ancho: "0.8fr", alinear: "der" },
  ];
  const filasRamo: FilaGrilla[] = c.ramos.map((r, i) => {
    const ru = (k: string): Ruta => ["carteraFedpat", "ramos", i, k];
    return {
      key: `r${i}`,
      celdas: [
        <Txt key="c" valor={r.codigo} ruta={ru("codigo")} mono />,
        <Txt key="d" valor={r.descripcion} ruta={ru("descripcion")} />,
        <Num key="1" valor={r.certificados} ruta={ru("certificados")} formato="cantidad" />,
        <DifONum key="2" valor={r.varCertificados} ruta={ru("varCertificados")} formato="porcentaje" />,
        <Num key="3" valor={r.primaAnualizada} ruta={ru("primaAnualizada")} formato="monto" />,
        <Num key="4" valor={r.participacion} ruta={ru("participacion")} formato="porcentaje" />,
        <DifONum key="5" valor={r.varPrimaAnualizada} ruta={ru("varPrimaAnualizada")} formato="porcentaje" />,
        <Num key="6" valor={r.primaCobrada} ruta={ru("primaCobrada")} formato="monto" />,
        <Num key="7" valor={r.pagoSiniestros} ruta={ru("pagoSiniestros")} formato="monto" />,
        <Num key="8" valor={r.siniestralidad} ruta={ru("siniestralidad")} formato="porcentaje" />,
        <DifONum key="9" valor={r.varSiniestralidad} ruta={ru("varSiniestralidad")} formato="puntos" sentido="subir-es-malo" />,
      ],
    };
  });

  return (
    <Seccion id="cartera" title="Cartera FedPat" right={<Sub>Crecimiento de pólizas y matrículas: último mes, semestre y año</Sub>}>
      <SubTitulo>Cartera vigente</SubTitulo>
      <TablaGrilla columnas={cols} filas={tabla("general")} minWidth={1000} />
      <SubTitulo>Cartera vigente · autos</SubTitulo>
      <TablaGrilla columnas={cols} filas={tabla("autos")} minWidth={1000} />
      {actividad}
      <div className="rm-tabla-ancha">
        <SubTitulo>Seguros generales · indicadores por ramo</SubTitulo>
        <TablaGrilla columnas={colsRamo} filas={filasRamo} minWidth={1240} />
      </div>
    </Seccion>
  );
}

/**
 * v2 · Actividad (autos / general) y Rendimiento. Sin columna mensual cuando
 * el PDF no la trae (`periodos.mensual === null`, p. ej. Rendimiento).
 */
function TablaActividadFedpat({ t, raiz, titulo }: { t: TablaActividad; raiz: (typeof TABLAS_ACTIVIDAD)[number]["raiz"]; titulo: string }) {
  const conMensual = t.periodos.mensual !== null;
  const per = (k: "mensual" | "anual" | "seisMeses" | "doceMeses", prefijo: string) => (
    <span style={{ display: "inline-flex", gap: 4, alignItems: "center", justifyContent: "flex-end", minWidth: 0 }}>
      {prefijo} <Txt valor={t.periodos[k]} ruta={[raiz, "periodos", k]} heredar />
    </span>
  );
  const cols: Columna[] = [
    { titulo: "Indicador", ancho: "1.4fr" },
    ...(conMensual ? [{ titulo: per("mensual", "Mensual"), ancho: "1.1fr", alinear: "der" as const }] : []),
    { titulo: per("anual", "Anual"), ancho: "1.3fr", alinear: "der" },
    { titulo: per("seisMeses", "A 6 m"), ancho: "1.3fr", alinear: "der" },
    { titulo: "Var.", ancho: "0.8fr", alinear: "der" },
    { titulo: per("doceMeses", "A 12 m"), ancho: "1.3fr", alinear: "der" },
    { titulo: "Var.", ancho: "0.8fr", alinear: "der" },
  ];
  const filas: FilaGrilla[] = t.filas.map((ind, i) => {
    const f: Formato = ind.unidad === "ARS" ? "monto" : ind.unidad === "PORCENTAJE" ? "porcentaje" : "cantidad";
    const fv = ind.unidad === "PORCENTAJE" ? "puntos" : "porcentaje";
    const sentido = sentidoDe(ind.indicador);
    const r = (k: string): Ruta => [raiz, "filas", i, k];
    return {
      key: `${raiz}${i}`,
      celdas: [
        <span key="n" style={{ display: "flex", gap: 6, alignItems: "center", minWidth: 0 }}>
          <Txt valor={ind.indicador} ruta={r("indicador")} />
          <Opcion valor={ind.unidad} ruta={r("unidad")} campo="unidad" />
        </span>,
        ...(conMensual ? [<Num key="m" valor={ind.mensual} ruta={r("mensual")} formato={f} fuerte />] : []),
        <Num key="a" valor={ind.anual} ruta={r("anual")} formato={f} fuerte={!conMensual} />,
        <Num key="6" valor={ind.seisMeses} ruta={r("seisMeses")} formato={f} />,
        <DifONum key="v6" valor={ind.varSeisMeses} ruta={r("varSeisMeses")} formato={fv} sentido={sentido} />,
        <Num key="12" valor={ind.doceMeses} ruta={r("doceMeses")} formato={f} />,
        <DifONum key="v12" valor={ind.varDoceMeses} ruta={r("varDoceMeses")} formato={fv} sentido={sentido} />,
      ],
    };
  });
  return (
    <>
      <SubTitulo>{titulo}</SubTitulo>
      <TablaGrilla columnas={cols} filas={filas} minWidth={1000} />
    </>
  );
}

const SubTitulo = ({ children }: { children: ReactNode }) => (
  <div className="rm-fila rm-subtitulo" style={{ padding: "14px 18px 8px", fontSize: "var(--text-body-sm-size)", fontWeight: 700, color: "var(--text-secondary)" }}>
    {children}
  </div>
);

function SeccionSerie({ id, titulo, serie, raiz }: { id: string; titulo: string; serie: Serie | null; raiz: "cashFlow" | "gastosFijos" | "ganancia" | "facturacionGrupo" }) {
  const { editable } = useContext(EdicionCtx);
  if (!serie) return <SinSeccion id={id} titulo={titulo} />;
  const cols: Columna[] = [
    { titulo: "Concepto", ancho: editable ? "2.2fr" : "1.6fr" },
    ...serie.meses.map((m, j) => ({ titulo: <Txt valor={m} ruta={[raiz, "meses", j]} heredar />, ancho: "1.2fr", alinear: "der" as const })),
  ];
  const filas: FilaGrilla[] = serie.filas.map((f, i) => ({
    key: `f${i}`,
    enfasis: f.rol === "TOTAL" ? "total" : f.rol === "SUBTOTAL" ? "subtotal" : undefined,
    celdas: [
      <span key="c" style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0, width: "100%" }}>
        <Txt valor={f.concepto} ruta={[raiz, "filas", i, "concepto"]} />
        {editable ? (
          <>
            <Opcion valor={f.moneda} ruta={[raiz, "filas", i, "moneda"]} campo="moneda" />
            <Opcion valor={f.rol} ruta={[raiz, "filas", i, "rol"]} campo="rol" />
          </>
        ) : f.moneda === "USD" ? (
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, fontWeight: 700, color: "var(--text-tertiary)", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", padding: "0 4px" }}>USD</span>
        ) : null}
      </span>,
      ...f.valores.map((v, j) => (
        <Num key={j} valor={v} ruta={[raiz, "filas", i, "valores", j]} formato="monto" moneda={f.moneda} fuerte={f.rol !== "DETALLE"} />
      )),
    ],
  }));
  return (
    <Seccion id={id} title={titulo}>
      <TablaGrilla columnas={cols} filas={filas} minWidth={editable ? 860 : 680} />
      <Comentarios texto={serie.comentarios} ruta={[raiz, "comentarios"]} />
    </Seccion>
  );
}

function SeccionLogan({ d }: { d: ReporteDatos }) {
  const { editable } = useContext(EdicionCtx);
  const l = d.logan;
  if (!l) return <SinSeccion id="logan" titulo="Logan" />;
  const n = Math.max(l.encabezados.length, ...l.filas.map((f) => f.celdas.length), 0);
  const cols: Columna[] = [
    { titulo: "Mes", ancho: "1fr" },
    ...Array.from({ length: n }, (_, i) => ({
      titulo: i < l.encabezados.length ? <Txt valor={l.encabezados[i]} ruta={["logan", "encabezados", i]} heredar /> : "",
      ancho: "1fr",
      alinear: "der" as const,
    })),
  ];
  const filas: FilaGrilla[] = l.filas.map((f, i) => ({
    key: `l${i}`,
    enfasis: f.esTotal ? "total" : undefined,
    celdas: [
      <Txt key="e" valor={f.etiqueta} ruta={["logan", "filas", i, "etiqueta"]} />,
      ...Array.from({ length: n }, (_, j) =>
        j < f.celdas.length ? <Txt key={j} valor={f.celdas[j]} ruta={["logan", "filas", i, "celdas", j]} mono nullable /> : <span key={j} />,
      ),
    ],
  }));
  return (
    <Seccion
      id="logan"
      title={editable ? "Logan" : l.titulo || "Logan"}
      right={editable ? <span style={{ minWidth: 200 }}><Txt valor={l.titulo} ruta={["logan", "titulo"]} /></span> : <Sub>Compras de USD del año, tal como figuran en el reporte</Sub>}
    >
      <TablaGrilla columnas={cols} filas={filas} minWidth={760} />
      <Comentarios texto={l.comentarios} ruta={["logan", "comentarios"]} />
    </Seccion>
  );
}

function SeccionReclamos({ d }: { d: ReporteDatos }) {
  const r = d.reclamos;
  if (!r) return <SinSeccion id="reclamos" titulo="Reclamos" />;
  const columnas = Array.from(new Set(r.tarjetas.map((t) => t.columna)));
  return (
    <Seccion id="reclamos" title="Reclamos">
      <div className="rm-fila" style={{ display: "grid", gridTemplateColumns: `repeat(${Math.max(r.conteos.length, 1)}, minmax(0, 1fr))`, gap: 12, padding: "16px 18px" }}>
        {r.conteos.map((c, i) => (
          <div key={i} style={{ border: "1px solid var(--border)", borderRadius: "var(--radius-md)", padding: "12px 14px", background: "var(--bg-subtle)", minWidth: 0 }}>
            <div style={{ fontSize: "var(--text-label-size)", fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--text-tertiary)" }}>
              <Txt valor={c.estado} ruta={["reclamos", "conteos", i, "estado"]} heredar />
            </div>
            <div style={{ marginTop: 4, fontSize: 22 }}>
              <Num valor={c.cantidad} ruta={["reclamos", "conteos", i, "cantidad"]} formato="cantidad" fuerte />
            </div>
          </div>
        ))}
      </div>
      {columnas.length ? (
        <div style={{ display: "grid", gridTemplateColumns: `repeat(${columnas.length}, minmax(0, 1fr))`, gap: 12, padding: "0 18px 16px" }}>
          {columnas.map((col) => (
            <div key={col} style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text-secondary)", marginBottom: 8 }}>{col}</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {r.tarjetas.map((t, i) =>
                  t.columna !== col ? null : (
                    <div key={i} className="rm-fila" style={{ border: "1px solid var(--border)", borderRadius: "var(--radius-md)", padding: "8px 10px", background: "var(--bg-surface)", display: "flex", flexDirection: "column", gap: 4 }}>
                      <Txt valor={t.titulo} ruta={["reclamos", "tarjetas", i, "titulo"]} multilinea />
                      <TarjetaColumna valor={t.columna} ruta={["reclamos", "tarjetas", i, "columna"]} />
                      {t.etiquetas.length ? (
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          {t.etiquetas.map((e, k) => (
                            <span key={k} style={{ fontSize: 10, fontWeight: 600, color: "var(--text-tertiary)", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", padding: "0 5px" }}>
                              <Txt valor={e} ruta={["reclamos", "tarjetas", i, "etiquetas", k]} heredar />
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ),
                )}
              </div>
            </div>
          ))}
        </div>
      ) : null}
      <Comentarios texto={r.comentarios} ruta={["reclamos", "comentarios"]} />
    </Seccion>
  );
}

/** En revisión, la columna del tablero de cada tarjeta también se corrige. */
function TarjetaColumna({ valor, ruta }: { valor: string; ruta: Ruta }) {
  const { editable } = useContext(EdicionCtx);
  if (!editable) return null;
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 10, color: "var(--text-tertiary)" }}>
      Columna <Txt valor={valor} ruta={ruta} />
    </label>
  );
}
