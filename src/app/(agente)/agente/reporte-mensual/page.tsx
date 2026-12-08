"use client";

import { Component, CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { useQuery } from "convex/react";
import { ChevronRight, FileBarChart, Inbox } from "lucide-react";
import { api } from "@convex/_generated/api";
import { Badge, EmptyState, SectionCard, Skeleton } from "@/components/ui";
import { RUTAS } from "@/lib/constants";
import { formatFecha, formatMonto } from "@/lib/format";
import { nombreMes } from "@convex/reporteMensualModelo";

/**
 * Reporte mensual (REC-165): la lista de meses.
 *
 * Cambio 3 (sin API key en el CRM): la pantalla NO sube archivos. Cada mes el
 * PDF se le pasa a Claude Code, que lo transcribe y lo carga como BORRADOR con
 * `scripts/importar-reporte.mjs`; acá se revisa y se publica.
 */
const COLS = "1.3fr 1fr 1.3fr 1fr 1.3fr 24px";

export default function ReporteMensualPage() {
  return (
    <ReporteErrorBoundary>
      <ListaView />
    </ReporteErrorBoundary>
  );
}

function ListaView() {
  const meses = useQuery(api.reporteMensual.listar, {});

  return (
    <div style={{ padding: "28px 32px", maxWidth: 1160, margin: "0 auto" }}>
      <div style={{ marginBottom: 20 }}>
        <h1 className="text-h2" style={{ margin: 0 }}>Reporte mensual</h1>
        <p style={{ margin: "4px 0 0", color: "var(--text-secondary)", fontSize: "var(--text-body-size)" }}>
          El Resumen Mensual BEPS de cada mes, leído del PDF y ordenado con el formato del CRM
        </p>
      </div>

      <div style={{ marginBottom: 20 }}>
        <ComoCargar />
      </div>

      {meses === undefined ? (
        <ListaSkeleton />
      ) : meses.length === 0 ? (
        <div style={{ display: "flex", justifyContent: "center", padding: "40px 0" }}>
          <EmptyState
            icon={<FileBarChart size={26} strokeWidth={1.5} />}
            title="Todavía no hay reportes"
            description="Pasale a Claude Code el PDF del Resumen Mensual: lo carga como borrador, vos lo revisás y queda guardado acá con su historial."
          />
        </div>
      ) : (
        <ListCard>
          <div style={{ display: "grid", gridTemplateColumns: COLS, gap: 16, alignItems: "center", padding: "0 18px", height: 42, borderBottom: "1px solid var(--border)", background: "var(--bg-inset)" }}>
            <span style={headCell}>Mes</span>
            <span style={headCell}>Estado</span>
            <span style={{ ...headCell, textAlign: "right" }}>Ganancia del mes</span>
            <span style={headCell}>Publicado</span>
            <span style={headCell}>Archivo</span>
            <span />
          </div>
          {meses.map((m) => (
            <Link
              key={m.mes}
              href={RUTAS.agente.reporteMes(m.mes)}
              style={{ display: "grid", gridTemplateColumns: COLS, gap: 16, alignItems: "center", padding: "0 18px", height: 58, borderBottom: "1px solid var(--divider)", textDecoration: "none", color: "inherit" }}
            >
              <div>
                <div style={{ fontSize: "var(--text-body-size)", fontWeight: 600, color: "var(--text-primary)" }}>{nombreMes(m.mes)}</div>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-tertiary)" }}>{m.mes}</div>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {m.publicado ? <Badge variant="resuelto">Publicado</Badge> : null}
                {m.borrador ? <Badge variant="negociacion">Borrador por revisar</Badge> : null}
              </div>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--text-primary)", textAlign: "right" }}>
                {m.publicado?.ganancia ? formatMonto(m.publicado.ganancia.valor, m.publicado.ganancia.moneda) : "—"}
              </span>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--text-secondary)" }}>
                {m.publicado ? formatFecha(m.publicado.publicadoEn) : "—"}
              </span>
              <span style={{ fontSize: "var(--text-body-sm-size)", color: "var(--text-tertiary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {m.publicado?.archivoNombre ?? m.borrador?.archivoNombre ?? "—"}
              </span>
              <ChevronRight size={16} strokeWidth={1.5} color="var(--text-tertiary)" />
            </Link>
          ))}
        </ListCard>
      )}
    </div>
  );
}

/** Cómo entra un mes: no hay subida desde la pantalla (cambio 3). */
function ComoCargar() {
  const paso = (n: number, texto: ReactNode) => (
    <li style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
      <span style={{ flex: "0 0 auto", width: 22, height: 22, borderRadius: "var(--radius-full)", background: "var(--bg-inset)", border: "1px solid var(--border)", display: "inline-flex", alignItems: "center", justifyContent: "center", fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-secondary)" }}>
        {n}
      </span>
      <span style={{ fontSize: "var(--text-body-sm-size)", color: "var(--text-secondary)", lineHeight: 1.5 }}>{texto}</span>
    </li>
  );
  return (
    <SectionCard title="Cómo cargar un mes">
      <ol style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 10 }}>
        {paso(1, <>Pasale a Claude Code el PDF del <strong>Resumen Mensual BEPS</strong> del mes.</>)}
        {paso(2, "Claude lo transcribe y lo carga como borrador. Nada se publica todavía.")}
        {paso(3, "Entrá al mes acá abajo, revisá los datos contra el PDF original, corregí lo que haga falta y confirmá.")}
      </ol>
    </SectionCard>
  );
}

function ListCard({ children }: { children: ReactNode }) {
  return (
    <div style={{ background: "var(--bg-surface)", border: "1px solid var(--border)", borderRadius: "var(--radius-lg)", boxShadow: "var(--shadow-sm)", overflow: "hidden" }}>
      <div style={{ overflowX: "auto" }}>
        <div style={{ minWidth: 720 }}>{children}</div>
      </div>
    </div>
  );
}

const headCell: CSSProperties = {
  fontSize: "var(--text-label-size)",
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: "var(--text-tertiary)",
};

function ListaSkeleton() {
  return (
    <ListCard>
      {[0, 1, 2].map((i) => (
        <div key={i} style={{ display: "grid", gridTemplateColumns: COLS, gap: 16, alignItems: "center", padding: "0 18px", height: 58, borderBottom: "1px solid var(--divider)" }}>
          <Skeleton width="60%" height={12} />
          <Skeleton width="50%" height={12} />
          <Skeleton width="40%" height={12} />
          <Skeleton width="70%" height={12} />
          <Skeleton width="50%" height={12} />
          <span />
        </div>
      ))}
    </ListCard>
  );
}

/** Fail-closed: si las queries fallan (p. ej. sesión expirada), ofrecemos re-login. */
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
            title="No pudimos cargar el reporte mensual"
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
