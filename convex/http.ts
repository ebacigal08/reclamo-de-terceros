import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { auth } from "./auth";
import { mapearTipo, verificarFirmaResend } from "./resendWebhook";

/** Rutas HTTP de Convex (se sirven en el dominio `.convex.site`, NO `.convex.cloud`). */
const http = httpRouter();

/** Parsea un timestamp ISO a ms. Fallback `Date.now()`: no descartamos el evento
 *  por un timestamp ilegible (el `recibidoEn` de `eventosResend` igual queda fiable). */
function parseFecha(iso: unknown): number {
  if (typeof iso === "string") {
    const t = Date.parse(iso);
    if (!Number.isNaN(t)) return t;
  }
  return Date.now();
}

/**
 * REC-74 · Webhook de Resend: refleja la ENTREGA REAL de los emails.
 * Verifica la firma Svix; ante firma inválida responde 401. Los eventos válidos
 * (incluye `email.failed`) se aplican en `entregas.registrarEvento` (dedup por
 * svix-id + correlación por el id de Resend). Siempre 200 en lo válido/irrelevante
 * para que Resend no reintente.
 */
const resendWebhook = httpAction(async (ctx, request) => {
  const raw = await request.text();
  const svixId = request.headers.get("svix-id");
  const svixTimestamp = request.headers.get("svix-timestamp");
  const svixSignature = request.headers.get("svix-signature");
  if (!svixId || !svixTimestamp || !svixSignature) {
    return new Response("faltan headers de firma", { status: 401 });
  }

  const firmaOk = await verificarFirmaResend({
    raw,
    svixId,
    svixTimestamp,
    svixSignature,
  });
  if (!firmaOk) return new Response("firma inválida", { status: 401 });

  let evento: {
    type?: unknown;
    // Hora del EVENTO: va en `created_at` TOP-LEVEL del payload de Resend. OJO:
    // `data.created_at` es otra cosa (cuándo se creó el email), no la hora del evento.
    created_at?: unknown;
    data?: { email_id?: unknown };
  };
  try {
    evento = JSON.parse(raw);
  } catch {
    return new Response("json inválido", { status: 400 });
  }

  const tipo = mapearTipo(evento.type);
  const resendId = evento.data?.email_id;
  // Tipo irrelevante o sin id correlacionable → 200 (no reintentar).
  if (!tipo || typeof resendId !== "string") {
    return new Response("ok", { status: 200 });
  }

  await ctx.runMutation(internal.entregas.registrarEvento, {
    svixId,
    resendId,
    tipo,
    createdAtEvento: parseFecha(evento.created_at),
  });
  return new Response("ok", { status: 200 });
});

http.route({ path: "/resend-webhook", method: "POST", handler: resendWebhook });

/**
 * REC-165 · Descarga AUTENTICADA del PDF original del reporte mensual (M1 de la
 * auditoría). Reemplaza a `ctx.storage.getUrl`, cuya URL se puede abrir sin
 * sesión: acá cada descarga vuelve a autenticar.
 *
 *   GET /reporte-mensual/original?mes=AAAA-MM&cual=publicado|borrador
 *   Authorization: Bearer <token de Convex Auth>
 *
 * - La identidad viaja en el bearer y Convex la propaga a la `runQuery`;
 *   `archivoParaDescarga` decide 401 / 403 / 404 / 200.
 * - El archivo se resuelve DESDE LA FILA DEL MES: no hay ningún parámetro que
 *   acepte un id de storage.
 * - Un token inválido o vencido hace fallar la verificación antes del handler o
 *   dentro de la query: los dos casos terminan en 401.
 * - CORS sólo para el origen del front (`SITE_URL`), y nunca en caché.
 */
function corsHeaders(request: Request): Record<string, string> {
  const origen = request.headers.get("Origin");
  const permitido = process.env.SITE_URL?.replace(/\/$/, "");
  const h: Record<string, string> = { Vary: "Origin" };
  if (origen && permitido && origen === permitido) {
    h["Access-Control-Allow-Origin"] = origen;
    h["Access-Control-Allow-Headers"] = "Authorization";
    h["Access-Control-Allow-Methods"] = "GET, OPTIONS";
    h["Access-Control-Expose-Headers"] = "Content-Disposition";
    h["Access-Control-Max-Age"] = "600";
  }
  return h;
}

const descargarOriginalReporte = httpAction(async (ctx, request) => {
  const cors = corsHeaders(request);
  const sinCuerpo = (status: number) =>
    new Response(null, { status, headers: { ...cors, "Cache-Control": "no-store" } });

  const url = new URL(request.url);
  const mes = url.searchParams.get("mes") ?? "";
  const cual = url.searchParams.get("cual") ?? "publicado";
  if (cual !== "publicado" && cual !== "borrador") return sinCuerpo(400);

  let r;
  try {
    r = await ctx.runQuery(internal.reporteMensual.archivoParaDescarga, { mes, cual });
  } catch {
    // Token inválido o vencido: Convex rechaza la identidad al usarla.
    return sinCuerpo(401);
  }
  if (r.estado !== 200) return sinCuerpo(r.estado);

  const blob = await ctx.storage.get(r.archivoId);
  if (!blob) return sinCuerpo(404);
  return new Response(blob, {
    status: 200,
    headers: {
      ...cors,
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="Resumen-${r.mes}${cual === "borrador" ? "-borrador" : ""}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
});

const preflightReporte = httpAction(async (_ctx, request) => {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
});

http.route({ path: "/reporte-mensual/original", method: "GET", handler: descargarOriginalReporte });
http.route({ path: "/reporte-mensual/original", method: "OPTIONS", handler: preflightReporte });

/** Rutas de Convex Auth (callbacks de login, etc.). */
auth.addHttpRoutes(http);

export default http;
