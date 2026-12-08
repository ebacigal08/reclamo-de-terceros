"use client";

import { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuthActions } from "@convex-dev/auth/react";
import { useQuery } from "convex/react";
import { Archive, Bell, BriefcaseBusiness, FileBarChart, FolderKanban, LogOut, UserPlus, Users } from "lucide-react";
import { api } from "@convex/_generated/api";
import { RUTAS } from "@/lib/constants";
import { iniciales } from "@/lib/format";

/**
 * Botonera / navegación del Agente (design system Amparo · registro denso).
 * Los casos activos los provee el layout server desde `me`.
 *
 * El pie NO muestra el nombre de quien entró: hoy la plataforma la usa una sola
 * persona, así que un nombre propio identifica a alguien en un sistema donde no
 * hay a quién distinguir. Es deliberadamente una constante y no un dato de `me`
 * —sirve igual en local, staging y prod, sin depender de qué diga la base—, y se
 * revierte a `me.nombre` el día que exista la sección Usuarios (REC-94).
 */
const ETIQUETA_USUARIO = "Administrador";

export function Sidebar({ casosActivos }: { casosActivos: number }) {
  const pathname = usePathname();
  const { signOut } = useAuthActions();
  // "Histórico" es un sub-path de "/agente/casos", así que se resuelve primero y
  // se excluye de "Casos" para no marcar ambas entradas. "Casos" cubre lista +
  // ficha + nuevo; "Histórico" sólo /agente/casos/historico.
  const enHistorico = pathname?.startsWith("/agente/casos/historico") ?? false;
  const enCasos = (pathname?.startsWith("/agente/casos") ?? false) && !enHistorico;
  const enNovedades = pathname?.startsWith("/agente/novedades") ?? false;
  // "Clientes" cuelga de su propia raíz, no de /agente/casos, así que no entra en
  // la exclusión de arriba: cubre la lista y la ficha de cliente.
  const enClientes = pathname?.startsWith("/agente/clientes") ?? false;
  // REC-163 · "Cartera" son los clientes de SEGUROS del estudio, otro dominio que
  // los damnificados de "Clientes". Raíz propia, así que no necesita exclusión:
  // `/agente/cartera` y `/agente/clientes` no son prefijo uno del otro.
  const enCartera = pathname?.startsWith("/agente/cartera") ?? false;
  // REC-164 · "Contactos" son prospectos: ni damnificados ni cartera. Raíz propia.
  const enContactos = pathname?.startsWith("/agente/contactos") ?? false;
  // REC-165 · "Reporte mensual": raíz propia, lista + página de cada mes.
  const enReporte = pathname?.startsWith("/agente/reporte-mensual") ?? false;

  // El contador vive acá, y no en el header de la lista de casos, porque el sidebar
  // es lo único GLOBAL del shell del agente: así se ve mientras trabaja en una ficha,
  // que es donde pasa el tiempo. Es reactivo (live query), a diferencia de
  // `casosActivos`, que llega como prop del server y sólo se refresca al navegar.
  const novedades = useQuery(api.notificaciones.listAgente, {});
  const noVistas = novedades?.noVistas ?? 0;

  async function cerrarSesion() {
    // Cerrar sesión no debe poder "fallar" hacia el usuario. Navegación DURA
    // (window.location, NO router.replace): la soft-nav rebotaba porque durante
    // la transición cliente la sesión todavía se lee autenticada; un document
    // load re-evalúa el middleware con la cookie httpOnly ya borrada por
    // signOut. Va en finally: si signOut rechaza, salimos igual.
    //
    // REC-153 · El destino es /login DIRECTO. Antes era `/` y se llegaba a
    // /login por rebote del resolver; con la landing pública en la raíz
    // (REC-154) ese rebote desaparece y el que cierra sesión caería en la
    // página de venta. Además la audiencia es la equivocada: quien acaba de
    // desloguearse ya es cliente, no prospecto.
    try {
      await signOut();
    } catch {
      // best-effort: se traga el fallo; el redirect del finally corre igual.
    } finally {
      window.location.replace(RUTAS.login);
    }
  }

  return (
    <aside
      style={{
        width: 240,
        flexShrink: 0,
        background: "var(--sidebar-bg)",
        color: "var(--sidebar-text-strong)",
        borderRight: "1px solid var(--sidebar-border)",
        display: "flex",
        flexDirection: "column",
        padding: "24px 16px",
      }}
    >
      <div style={{ padding: "0 8px" }}>
        <div style={{ fontSize: 18, fontWeight: 800, letterSpacing: "-0.02em", color: "#FFFFFF" }}>
          Amparo
        </div>
        <div style={{ marginTop: 2, fontSize: 12, color: "var(--sidebar-text)" }}>
          Panel del agente
        </div>
      </div>

      <nav style={{ marginTop: 28, display: "flex", flexDirection: "column", gap: 4, flex: 1 }}>
        <NavItem
          href={RUTAS.agente.casos}
          icon={<FolderKanban size={18} strokeWidth={1.5} />}
          label="Casos"
          active={enCasos}
          count={casosActivos}
        />
        <NavItem
          href={RUTAS.agente.clientes}
          icon={<Users size={18} strokeWidth={1.5} />}
          label="Clientes"
          active={enClientes}
          // Sin `count`: el de Casos sale de `casosActivos`, que ya viene como prop
          // del server. Un contador de clientes pediría una query nueva en el shell
          // para un número que nadie pidió, y no es ni un dato que el agente
          // persiga ni algo que reclame atención.
        />
        <NavItem
          href={RUTAS.agente.cartera}
          icon={<BriefcaseBusiness size={18} strokeWidth={1.5} />}
          label="Cartera"
          active={enCartera}
          // Sin `count` por el mismo motivo que Clientes, más uno propio: el
          // número de la cartera no es trabajo pendiente, es el tamaño de un
          // padrón. Un contador ahí sugeriría que hay algo que atender.
        />
        <NavItem
          href={RUTAS.agente.contactos}
          icon={<UserPlus size={18} strokeWidth={1.5} />}
          label="Contactos"
          active={enContactos}
          // Sin `count`: los pendientes se ven filtrando en la propia pantalla, y
          // una query más en el shell para un número que nadie pidió no paga.
        />
        <NavItem
          href={RUTAS.agente.reporteMensual}
          icon={<FileBarChart size={18} strokeWidth={1.5} />}
          label="Reporte mensual"
          active={enReporte}
        />
        <NavItem
          href={RUTAS.agente.novedades}
          icon={<Bell size={18} strokeWidth={1.5} />}
          label="Novedades"
          active={enNovedades}
          // Sólo cuando hay algo sin ver: un "0" permanente es ruido, y un badge que
          // nunca se apaga deja de significar nada.
          badge={noVistas > 0 ? noVistas : undefined}
        />
        <NavItem
          href={RUTAS.agente.historico}
          icon={<Archive size={18} strokeWidth={1.5} />}
          label="Histórico"
          active={enHistorico}
        />
      </nav>

      <div
        style={{
          borderTop: "1px solid var(--sidebar-border)",
          paddingTop: 14,
          display: "flex",
          alignItems: "center",
          gap: 10,
        }}
      >
        <div
          aria-hidden
          style={{
            width: 34,
            height: 34,
            flexShrink: 0,
            borderRadius: "var(--radius-full)",
            background: "rgba(255,255,255,0.12)",
            color: "#FFFFFF",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 12,
            fontWeight: 700,
          }}
        >
          {iniciales(ETIQUETA_USUARIO)}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontSize: 13,
              fontWeight: 600,
              color: "#FFFFFF",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {ETIQUETA_USUARIO}
          </div>
        </div>
        <button
          onClick={cerrarSesion}
          aria-label="Cerrar sesión"
          title="Cerrar sesión"
          style={{ display: "flex", background: "none", border: "none", cursor: "pointer", color: "var(--sidebar-text)", padding: 6 }}
        >
          <LogOut size={18} strokeWidth={1.5} />
        </button>
      </div>
    </aside>
  );
}

/**
 * Entrada de navegación de la Sidebar (activa = fondo + color de acento).
 *
 * `count` = dato neutro (cuántos casos tenés), en mono y apagado.
 * `badge`  = algo que RECLAMA atención (novedades sin ver), en color de acento.
 * Son cosas distintas y por eso no comparten estilo: si el contador de casos y el de
 * novedades sin ver se vieran igual, el badge dejaría de gritar.
 */
function NavItem({
  href,
  icon,
  label,
  active,
  count,
  badge,
}: {
  href: string;
  icon: ReactNode;
  label: string;
  active: boolean;
  count?: number;
  badge?: number;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "9px 10px",
        borderRadius: "var(--radius-md)",
        fontSize: 14,
        fontWeight: 600,
        color: active ? "var(--sidebar-active)" : "var(--sidebar-text-strong)",
        background: active ? "var(--sidebar-active-bg)" : "transparent",
      }}
    >
      {icon}
      <span style={{ flex: 1 }}>{label}</span>
      {count !== undefined && (
        <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--sidebar-text)" }}>
          {count}
        </span>
      )}
      {badge !== undefined && (
        <span
          aria-label={`${badge} novedades sin ver`}
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            minWidth: 20,
            height: 20,
            padding: "0 6px",
            borderRadius: "var(--radius-full)",
            background: "var(--primary-500)",
            color: "#FFFFFF",
            fontSize: 11,
            fontWeight: 700,
          }}
        >
          {badge > 9 ? "9+" : badge}
        </span>
      )}
    </Link>
  );
}
