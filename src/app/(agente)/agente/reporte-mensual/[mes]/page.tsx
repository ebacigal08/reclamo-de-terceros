"use client";

import { Component, CSSProperties, ReactNode, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { useAuthToken } from "@convex-dev/auth/react";
import { ConvexError } from "convex/values";
import { ArrowLeft, Download, FileBarChart, Inbox, Printer, Trash2 } from "lucide-react";
import { api } from "@convex/_generated/api";
import { Alert, Badge, Button, EmptyState, Indicador, Select, Skeleton, Tendencia } from "@/components/ui";
import { RUTAS } from "@/lib/constants";
import { formatCantidad, formatFecha, formatHora, formatMonto, SIN_DATO } from "@/lib/format";
import { esMesValido, nombreMes, normalizarConcepto, type ReporteDatos, type Ruta, type Serie } from "@convex/reporteMensualModelo";
import { EdicionProvider, SECCIONES, Secciones, seccionVisible } from "./secciones";
import { ControlEdiciones } from "./edicion";

/**
 * Un mes del reporte (REC-165 / REC-174): el publicado y, si hay, el borrador.
 *
 * El borrador (lo cargó Claude Code con `scripts/importar-reporte.mjs`) se ve
 * en modo revisión: advertencias, celdas editables y "Confirmar y publicar",
 * que publica la revisión de la última corrección persistida (M2).
 *
 * El original se baja por el HTTP action autenticado (`/reporte-mensual/original`),
 * nunca por una URL de storage: ver `descargarOriginal`.
 */
export default function ReporteMesPage() {
  return (
    <ReporteErrorBoundary>
      <MesView />
    </ReporteErrorBoundary>
  );
}

function MesView() {
  const params = useParams<{ mes: string }>();
  const mes = params.mes;
  const router = useRouter();
  const data = useQuery(api.reporteMensual.obtener, esMesValido(mes) ? { mes } : "skip");
  const corregir = useMutation(api.reporteMensual.corregir);
  const publicar = useMutation(api.reporteMensual.publicar);
  const descartar = useMutation(api.reporteMensual.descartarBorrador);
  const token = useAuthToken();
  const meses = useQuery(api.reporteMensual.listar, {});
  const [vista, setVista] = useState<"borrador" | "publicado" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const borrador = data?.borrador ?? null;
  const publicado = data?.publicado ?? null;
  const viendo: "borrador" | "publicado" | null = vista ?? (borrador ? "borrador" : publicado ? "publicado" : null);
  const editable = viendo === "borrador" && !!borrador;

  // M2 · Un control por CARGA del borrador (`carga` sale de la secuencia del mes
  // y nunca se reutiliza): lleva las celdas inválidas o sin confirmar y la cola
  // de guardados. Si se carga otro borrador, el control se rehace y las
  // ediciones locales del anterior se descartan; la revisión se sincroniza aparte.
  const carga = borrador ? borrador.carga : null;
  const control = useMemo(
    () => (carga !== null && borrador ? new ControlEdiciones(borrador.revision) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- la revisión se sincroniza en el efecto de abajo
    [carga],
  );
  useEffect(() => {
    if (control && borrador) control.sincronizar(borrador.revision);
  }, [control, borrador]);
  const estadoEdicion = useSyncExternalStore(
    control ? (f) => control.suscribir(f) : () => () => {},
    () => {
      const e = control?.estado();
      return e ? `${e.invalidas}|${e.sucias}|${e.guardando ? 1 : 0}` : "0|0|0";
    },
    () => "0|0|0",
  );
  const [invalidas] = estadoEdicion.split("|").map(Number);

  const corregirCelda = useCallback(
    async (ruta: Ruta, valor: number | string | null, revision: number) => {
      setError(null);
      try {
        const r = await corregir({ mes, revision, ruta, valor });
        return r.revision;
      } catch (e) {
        setError(mensaje(e, "No se pudo guardar la corrección."));
        throw e;
      }
    },
    [corregir, mes],
  );

  /**
   * M2 · Publicar: primero se saca el foco de la celda en edición (eso dispara su
   * guardado y lo deja en la cola), se espera la cola, y sólo si no quedan
   * celdas inválidas ni sin confirmar se publica con la revisión de la ÚLTIMA
   * corrección persistida. El servidor vuelve a exigir esa revisión.
   */
  async function confirmarYPublicar() {
    if (!control) return;
    (document.activeElement as HTMLElement | null)?.blur?.();
    const listo = await control.prepararPublicacion();
    if (!listo.ok) throw new ConvexError(listo.motivo);
    await publicar({ mes, revision: listo.revision });
    setVista("publicado");
  }

  async function accion(fn: () => Promise<unknown>, fallback: string) {
    setError(null);
    setOcupado(true);
    try {
      await fn();
    } catch (e) {
      setError(mensaje(e, fallback));
    } finally {
      setOcupado(false);
    }
  }

  async function descargarOriginal(cual: "publicado" | "borrador") {
    setError(null);
    const base =
      process.env.NEXT_PUBLIC_CONVEX_SITE_URL ?? process.env.NEXT_PUBLIC_CONVEX_URL!.replace(/\.cloud$/, ".site");
    try {
      // El token va en el header, nunca en la URL. El HTTP action vuelve a
      // autenticar y resuelve el archivo desde la fila del mes.
      const r = await fetch(`${base}/reporte-mensual/original?mes=${encodeURIComponent(mes)}&cual=${cual}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? "Tu sesión no tiene acceso a este archivo." : "No se pudo descargar el PDF.");
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `Resumen-${mes}${cual === "borrador" ? "-borrador" : ""}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo descargar el PDF.");
    }
  }

  if (!esMesValido(mes)) return <NoEncontrado />;
  if (data === undefined) return <Cargando />;
  if (data === null || (!borrador && !publicado)) return <NoEncontrado />;

  const datos: ReporteDatos | undefined =
    viendo === "borrador" ? borrador?.datos : viendo === "publicado" ? publicado?.datos : undefined;

  return (
    <div className="rm-pagina" style={{ padding: "28px 32px", maxWidth: 1160, margin: "0 auto" }}>
      <style>{CSS_IMPRESION}</style>

      <Link href={RUTAS.agente.reporteMensual} className="rm-no-imprimir" style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "var(--text-body-sm-size)", color: "var(--text-link)", textDecoration: "none", marginBottom: 12 }}>
        <ArrowLeft size={14} strokeWidth={1.5} /> Reporte mensual
      </Link>

      {/* Encabezado */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, marginBottom: 16, flexWrap: "wrap" }}>
        <div>
          <h1 className="text-h2" style={{ margin: 0 }}>Reporte mensual · {nombreMes(mes)}</h1>
          <p style={{ margin: "4px 0 0", color: "var(--text-secondary)", fontSize: "var(--text-body-size)" }}>
            {datos ? `${datos.titulo} · ${datos.mesEtiqueta}` : "Resumen Mensual BEPS"}
          </p>
        </div>
        <div className="rm-no-imprimir" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {meses && meses.length > 1 ? (
            <div style={{ width: 180 }}>
              <Select
                aria-label="Ir a otro mes"
                options={meses.map((m) => ({ value: m.mes, label: nombreMes(m.mes) }))}
                value={mes}
                onChange={(e) => router.push(RUTAS.agente.reporteMes(e.target.value))}
              />
            </div>
          ) : null}
          {viendo ? (
            <Button variant="secondary" size="sm" iconLeft={<Download size={15} strokeWidth={1.5} />} onClick={() => descargarOriginal(viendo)}>
              PDF original
            </Button>
          ) : null}
          {/* Sólo la vista PUBLICADA se imprime: en borrador las celdas son controles de edición. */}
          {datos && viendo === "publicado" ? (
            <Button variant="secondary" size="sm" iconLeft={<Printer size={15} strokeWidth={1.5} />} onClick={() => window.print()}>
              Exportar PDF
            </Button>
          ) : null}
        </div>
      </div>

      {/* Borrador / publicado */}
      {borrador && publicado ? (
        <div className="rm-no-imprimir" role="tablist" style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          {(["borrador", "publicado"] as const).map((k) => (
            <button key={k} role="tab" aria-selected={viendo === k} onClick={() => setVista(k)} style={{ ...pillStyle, ...(viendo === k ? pillActivo : {}) }}>
              {k === "borrador" ? "Borrador nuevo" : "Publicado"}
            </button>
          ))}
        </div>
      ) : null}

      <div style={{ marginBottom: 16, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {viendo === "publicado" && publicado ? (
          <span style={pillStyle}>
            <Badge variant="resuelto">Publicado</Badge> el {formatFecha(publicado.publicadoEn)} · {publicado.archivoNombre}
          </span>
        ) : null}
        {viendo === "borrador" && borrador ? (
          <span style={pillStyle}>
            <Badge variant="negociacion">Borrador</Badge>
            cargado el {formatFecha(borrador.cargadoEn)} {formatHora(borrador.cargadoEn)} · {borrador.archivoNombre}
          </span>
        ) : null}
      </div>

      {error ? (
        <div className="rm-no-imprimir" style={{ marginBottom: 16 }}>
          <Alert variant="error">{error}</Alert>
        </div>
      ) : null}

      {/* Estado del borrador */}
      {viendo === "borrador" && borrador ? (
        <div className="rm-no-imprimir" style={{ marginBottom: 18 }}>
          <Alert variant="warning" title="Revisá el borrador contra el PDF original">
              Lo transcribió Claude Code a partir del PDF. Corregí cualquier dato haciendo clic en él (también
              etiquetas, meses, moneda y unidad). Nada se publica hasta que confirmes
              {publicado ? "; el publicado actual sigue vigente hasta entonces." : "."}
              {borrador.advertencias.length ? (
                <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
                  {borrador.advertencias.map((a, i) => (
                    <li key={i} style={{ marginTop: 2 }}>{a}</li>
                  ))}
                </ul>
              ) : null}
              {invalidas > 0 ? (
                <p style={{ margin: "10px 0 0", fontWeight: 600, color: "var(--danger-700)" }}>
                  {invalidas === 1 ? "Hay 1 celda marcada en rojo" : `Hay ${invalidas} celdas marcadas en rojo`}: corregila{invalidas === 1 ? "" : "s"} para poder publicar.
                </p>
              ) : null}
              <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                <Button
                  size="sm"
                  loading={ocupado}
                  // Sólo las celdas INVÁLIDAS deshabilitan. Un guardado en curso no:
                  // al hacer clic, la celda en edición pierde el foco y empieza a
                  // guardar; si eso deshabilitara el botón, el navegador descartaría
                  // el clic (visto en la prueba de navegador). `confirmarYPublicar`
                  // espera la cola igual, así que no se publica nada sin persistir.
                  disabled={invalidas > 0}
                  // El mousedown NO le saca el foco a la celda en edición: así su
                  // blur no vuelve a pintar la página (ni deshabilita el botón, si
                  // el valor es inválido) en la mitad del clic.
                  // `confirmarYPublicar` hace el blur por su cuenta y espera la cola.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    accion(confirmarYPublicar, "No se pudo publicar.")
                  }
                >
                  Confirmar y publicar
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  iconLeft={<Trash2 size={14} strokeWidth={1.5} />}
                  disabled={ocupado}
                  onClick={() =>
                    accion(async () => {
                      await descartar({ mes });
                      setVista(null);
                      if (!publicado) router.push(RUTAS.agente.reporteMensual);
                    }, "No se pudo descartar.")
                  }
                >
                  Descartar borrador
                </Button>
              </div>
          </Alert>
        </div>
      ) : null}

      {viendo === "publicado" && publicado && publicado.advertencias.length ? (
        <div className="rm-no-imprimir" style={{ marginBottom: 18 }}>
          <Alert variant="info" title={`${publicado.advertencias.length} ${publicado.advertencias.length === 1 ? "observación" : "observaciones"} de la carga`}>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {publicado.advertencias.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </Alert>
        </div>
      ) : null}

      {datos ? (
        <>
          <Indicadores d={datos} />
          <nav className="rm-no-imprimir" aria-label="Secciones" style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "18px 0", position: "sticky", top: 0, zIndex: 1, background: "var(--bg-page)", padding: "8px 0" }}>
            {SECCIONES.filter((s) => seccionVisible(s.id, datos)).map((s) => (
              <a key={s.id} href={`#${s.id}`} style={{ ...pillStyle, minHeight: 30, textDecoration: "none" }}>
                {s.titulo}
              </a>
            ))}
          </nav>
          <EdicionProvider value={{ editable, control, corregir: corregirCelda }}>
            <Secciones datos={datos} />
          </EdicionProvider>
          <p className="rm-solo-imprimir" style={{ display: "none", marginTop: 24, fontSize: 11, color: "var(--text-tertiary)", textAlign: "right" }}>
            BEPS · Asesores de seguros · Reporte mensual {nombreMes(mes)}
          </p>
        </>
      ) : null}
    </div>
  );
}

/**
 * La franja de números clave. M4 de la auditoría: acá sólo van números y
 * variaciones IMPRESOS en el reporte. Las tarjetas de Facturación − fijos y
 * Ganancia muestran el valor de la columna del mes, sin restar columnas (el PDF
 * no imprime esa variación). La única cifra derivada —el total de reclamos— está
 * rotulada como calculada.
 */
function Indicadores({ d }: { d: ReporteDatos }) {
  const autos = d.autos?.total;
  const prima = d.carteraFedpat?.general.find((g) => g.unidad === "ARS");
  const neto = filaDelMes(d.gastosFijos, (f) => normalizarConcepto(f.concepto) === "fact fijos");
  const ganancia = filaDelMes(d.ganancia, (f) => f.rol === "TOTAL");
  const reclamos = d.reclamos?.conteos.reduce<number | null>((s, c) => (c.cantidad === null ? s : (s ?? 0) + c.cantidad), null) ?? null;

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12 }}>
      <Indicador
        etiqueta="Autos asegurados"
        valor={formatCantidad(autos?.actual ?? null)}
        detalle={autos ? <><Tendencia valor={autos.diferencia} formato="cantidad" /> vs. mes anterior (impreso)</> : null}
      />
      <Indicador
        etiqueta={prima?.indicador ?? "Prima anualizada"}
        valor={prima ? formatMonto(prima.actual) : SIN_DATO}
        detalle={prima ? <><Tendencia valor={prima.varMesAnterior} formato="porcentaje" /> vs. mes anterior (impreso)</> : null}
      />
      <Indicador
        etiqueta="Facturación − fijos"
        valor={neto ? formatMonto(neto.valor, neto.moneda) : SIN_DATO}
        detalle={neto ? `columna ${neto.mes} del reporte` : null}
      />
      <Indicador
        etiqueta="Ganancia del mes"
        valor={ganancia ? formatMonto(ganancia.valor, ganancia.moneda) : SIN_DATO}
        detalle={ganancia ? `columna ${ganancia.mes} del reporte` : null}
      />
      <Indicador
        etiqueta="Reclamos en curso"
        valor={formatCantidad(reclamos)}
        detalle={d.reclamos ? "calculado: suma de los contadores del reporte" : null}
      />
    </div>
  );
}

/** El valor IMPRESO de una fila en la última columna (el mes del reporte). Sin restas. */
function filaDelMes(serie: Serie | null, pred: (f: Serie["filas"][number]) => boolean) {
  const f = serie?.filas.find(pred);
  if (!serie || !f || serie.meses.length === 0) return null;
  const j = serie.meses.length - 1;
  return { valor: f.valores[j] ?? null, mes: serie.meses[j], moneda: f.moneda };
}

function mensaje(e: unknown, fallback: string): string {
  if (e instanceof ConvexError) return String(e.data);
  return fallback;
}

const pillStyle: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  minHeight: 34,
  padding: "0 12px",
  borderRadius: "var(--radius-md)",
  border: "1px solid var(--border)",
  background: "var(--bg-subtle)",
  color: "var(--text-tertiary)",
  fontSize: "var(--text-body-sm-size)",
  fontWeight: 600,
  cursor: "pointer",
};
const pillActivo: CSSProperties = { background: "var(--bg-surface)", borderColor: "var(--border-strong)", color: "var(--text-primary)" };

/**
 * Impresión ("Exportar PDF"): fuera la sidebar y los controles, cada FILA no se
 * parte entre páginas (una sección más larga que una A4 se corta entre filas),
 * sin scroll horizontal, y las tablas anchas (ramos, historia) en una hoja
 * apaisada con letra más chica.
 *
 * Arreglo de impresión (dic-26), por causa:
 *  - C1 la tarjeta recortaba (`overflow: hidden`) y las anchas quedaban del
 *    ancho de la tarjeta → tarjetas planas y `rm-tabla-ancha` a 277 mm.
 *  - C2 las columnas en `fr` se aplastaban y los montos se encimaban → grilla
 *    con `subgrid` y mínimos de contenido (ver `TablaGrilla`), letra de 9 px.
 *  - C3 los textos terminaban en "…" → `rm-txt` se parte en vez de cortarse.
 *  - C4 el subtítulo quedaba antes del salto de la apaisada → va adentro; los
 *    demás subtítulos y el título de cada tarjeta no quedan solos al pie
 *    (`break-after: avoid`), y una tabla que entra en una hoja no se parte.
 *  - C5 filas de 42 px → 26 px en papel (17 ramos en una hoja).
 *  - C6 fondo gris del body → papel blanco.
 */
const CSS_IMPRESION = `
@page { size: A4 portrait; margin: 12mm; }
@page ancha { size: A4 landscape; margin: 10mm; }
@media print {
  aside, .rm-no-imprimir { display: none !important; }
  .rm-solo-imprimir { display: block !important; }
  main { background: #fff !important; }
  .rm-pagina { padding: 0 !important; max-width: none !important; }
  .rm-tabla { overflow: visible !important; }
  .rm-tabla > div { min-width: 0 !important; }
  .rm-fila, .rm-indicador { break-inside: avoid; }
  .rm-seccion { break-before: auto; margin-top: 8px; }
  .rm-tabla-ancha { page: ancha; break-before: page; width: 277mm; font-size: 10px; }
  .rm-tabla-ancha * { font-size: 10px !important; }
  input { border: none !important; }
  /* C1 */
  .rm-seccion > div { overflow: visible !important; box-shadow: none !important; border: none !important; border-radius: 0 !important; }
  /* C2 */
  .rm-grilla-cont { display: grid !important; grid-template-columns: var(--rm-cols-print); column-gap: 8px; padding: 0 8px; }
  .rm-grilla { grid-column: 1 / -1; grid-template-columns: subgrid !important; column-gap: 8px !important; padding: 0 !important; }
  .rm-tabla:not(.rm-tabla-ancha *) * { font-size: 9px !important; }
  /* C3 */
  .rm-txt { white-space: normal !important; overflow: visible !important; text-overflow: clip !important; }
  /* C4 */
  .rm-subtitulo, .rm-seccion > div > div:first-child { break-after: avoid; }
  .rm-grilla-cont, #reclamos.rm-seccion { break-inside: avoid; }
  /* C5 */
  .rm-grilla { min-height: 26px !important; }
  /* C6 */
  html, body { background: #fff !important; }
  div:has(> main) { min-height: auto !important; }
}
`;

function Cargando({ sinEncabezado }: { sinEncabezado?: boolean }) {
  return (
    <div style={{ padding: sinEncabezado ? 0 : "28px 32px", maxWidth: 1160, margin: "0 auto" }}>
      {!sinEncabezado ? <Skeleton width={320} height={26} /> : null}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12, marginTop: 18 }}>
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} height={84} />
        ))}
      </div>
      <div style={{ marginTop: 18 }}>
        <Skeleton height={220} />
      </div>
    </div>
  );
}

function NoEncontrado() {
  return (
    <div style={{ display: "flex", justifyContent: "center", padding: "56px 32px" }}>
      <EmptyState
        icon={<FileBarChart size={26} strokeWidth={1.5} />}
        title="No hay reporte para este mes"
        description="Subí el PDF del mes desde la lista de reportes."
        action={
          <Link href={RUTAS.agente.reporteMensual} style={{ color: "var(--text-link)", fontWeight: 600, fontSize: "var(--text-body-size)" }}>
            Ir a Reporte mensual
          </Link>
        }
      />
    </div>
  );
}

class ReporteErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{ display: "flex", justifyContent: "center", padding: "56px 32px" }}>
          <EmptyState
            icon={<Inbox size={26} strokeWidth={1.5} />}
            title="No pudimos cargar el reporte"
            description="Puede que tu sesión haya expirado. Volvé a ingresar para continuar."
            action={
              <a href={RUTAS.login} style={{ color: "var(--text-link)", fontWeight: 600, fontSize: "var(--text-body-size)" }}>
                Volver a ingresar
              </a>
            }
          />
        </div>
      );
    }
    return this.props.children;
  }
}
