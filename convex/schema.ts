import { defineSchema, defineTable } from "convex/server";
import { authTables } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { tipoDocumentoValidator } from "./tiposDocumento";
import { tipoSiniestroValidator } from "./tiposSiniestro";
import { borradorValidator, publicadoValidator } from "./reporteMensualModelo";

/**
 * Esquema de la base de datos — Amparo CRM (MVP).
 *
 * Traduce el modelo de datos del PRD (Notion) y de la tarea REC-16 de Linear.
 * Convex agrega automáticamente a cada documento `_id` y `_creationTime`,
 * así que no definimos `id` ni la mayoría de los "creadoEn" manuales.
 *
 * Enums del dominio (ver src/lib/constants.ts para labels legibles):
 *  - tipoSiniestro: ACCIDENTE | ROBO | INCENDIO | INUNDACION | OTRO
 *                   (la lista de verdad es `./tiposSiniestro`, fuente única
 *                    compartida con `casos.ts` y con el front — REC-151)
 *  - etapa:         NUEVO | EXPEDIENTE_EN_ARMADO | EXPEDIENTE_COMPLETO |
 *                   PRESENTADO_A_ASEGURADORA | EN_NEGOCIACION | CERRADO
 *  - prioridad:     ALTA | MEDIA | BAJA
 *  - resultadoCierre: RESUELTO | RECHAZADO | EN_APELACION
 *  - tipoRespuesta: OFERTA | RECHAZO | CONTRAOFERTA | PENDIENTE  (sólo agente)
 *  - tipoGestion:   LLAMADA | CORREO | PRESENTACION | REUNION | OTRO  (sólo agente)
 *  - motivo (notif): CASO_ABIERTO | NUEVO_PEDIDO | AVANCE_ETAPA |
 *                    EXPEDIENTE_VALIDADO | PLAZO_PROXIMO | PEDIDO_RESPONDIDO |
 *                    CASO_CERRADO | AVISO_NO_ENTREGADO | NUEVO_DOCUMENTO
 *                    (la lista de verdad es `motivoNotificacion`, más abajo:
 *                     esta copia se venía quedando atrás en cada motivo nuevo)
 */

// REC-151 · Ciclo de vida de una consulta de la web pública. Lo consume la
// bandeja del agente (REC-156); hasta entonces todo lead nace y se queda en NUEVO.
const leadEstado = v.union(
  v.literal("NUEVO"),
  v.literal("CONTACTADO"),
  v.literal("DESCARTADO"),
);

const etapa = v.union(
  v.literal("NUEVO"),
  v.literal("EXPEDIENTE_EN_ARMADO"),
  v.literal("EXPEDIENTE_COMPLETO"),
  v.literal("PRESENTADO_A_ASEGURADORA"),
  v.literal("EN_NEGOCIACION"),
  v.literal("CERRADO"),
);

// Dirección de un cambio de etapa, para el audit log (REC-82). Semántica
// inequívoca: AVANCE/RETROCESO son movimientos dentro del pipeline; CIERRE es el
// paso terminal a CERRADO (desde `casos.cerrar`), que NO se mezcla con AVANCE.
const direccionCambioEtapa = v.union(
  v.literal("AVANCE"),
  v.literal("RETROCESO"),
  v.literal("CIERRE"),
);

const prioridad = v.union(
  v.literal("ALTA"),
  v.literal("MEDIA"),
  v.literal("BAJA"),
);

const resultadoCierre = v.union(
  v.literal("RESUELTO"),
  v.literal("RECHAZADO"),
  v.literal("EN_APELACION"),
);

// Qué contestó la aseguradora en una instancia de la negociación (REC-31).
const tipoRespuesta = v.union(
  v.literal("OFERTA"),
  v.literal("RECHAZO"),
  v.literal("CONTRAOFERTA"),
  v.literal("PENDIENTE"),
);

// Qué acción hizo el agente sobre el caso (REC-32). Son CATEGORÍAS de canal, no
// estados: por eso en la UI se distinguen por ícono y no por badge de color
// (ver TIPOS_GESTION en src/lib/constants.ts).
const tipoGestion = v.union(
  v.literal("LLAMADA"),
  v.literal("CORREO"),
  v.literal("PRESENTACION"),
  v.literal("REUNION"),
  v.literal("OTRO"),
);

// Quién escribió un mensaje del chat (REC-34). Misma forma que `subidoPor` y
// `destinatario`, pero semántica propia: discrimina AUTOR, y su complemento define
// al ÚNICO lector posible del mensaje (la contraparte).
const autorTipo = v.union(v.literal("AGENTE"), v.literal("DAMNIFICADO"));

// Participante del chat de un caso (REC-34), para `chatEstado`.
const participante = v.union(v.literal("AGENTE"), v.literal("DAMNIFICADO"));

const subidoPor = v.union(v.literal("AGENTE"), v.literal("DAMNIFICADO"));

const destinatario = v.union(v.literal("AGENTE"), v.literal("DAMNIFICADO"));

const motivoNotificacion = v.union(
  v.literal("CASO_ABIERTO"),
  v.literal("NUEVO_PEDIDO"),
  v.literal("AVANCE_ETAPA"),
  v.literal("EXPEDIENTE_VALIDADO"),
  v.literal("PLAZO_PROXIMO"),
  v.literal("PEDIDO_RESPONDIDO"),
  v.literal("CASO_CERRADO"),
  // REC-74 · alerta in-app al agente cuando un aviso por email NO se entregó
  // (rebote/queja/fallo detectado por webhook). Es sólo in-app: se inserta directo
  // (no pasa por `datosNotificacion`/`enviar`, así que no manda email).
  v.literal("AVISO_NO_ENTREGADO"),
  // REC-83 · el damnificado subió documentación y el agente se entera. Cubre los
  // DOS carriles de subida del damnificado —libre y contra un ítem del checklist—,
  // porque ninguno avisaba: lo único que notificaba `itemsDocumentacion` era el
  // aviso al DAMNIFICADO cuando el agente le pide documentos. Queda afuera sólo la
  // subida que responde un pedido, que ya tiene su `PEDIDO_RESPONDIDO`.
  //
  // AGRUPA por caso con la política "avisar una vez, hasta que lea" (la misma de
  // `chatEstado`, ver abajo): mientras haya un `NUEVO_DOCUMENTO` sin ver de este
  // caso, una subida nueva no crea otro. Por eso el payload NO nombra el archivo
  // —mentiría apenas la tanda tenga dos—; el aviso dice que entró documentación y
  // el detalle está en la ficha.
  v.literal("NUEVO_DOCUMENTO"),
);

export default defineSchema({
  // ── Convex Auth: sesiones, cuentas, tokens, verificación ───────
  // Provee la tabla `users` (identidad). El rol se deriva por email
  // contra `agentes` / `damnificados` (ver convex/users.ts).
  ...authTables,

  // ── El profesional que gestiona los casos ──────────────────────
  agentes: defineTable({
    nombre: v.string(),
    // IDENTIDAD. Es la mitad derecha del match de rol de `resolveRole`
    // (`users.email` ↔ `agentes.email`) y es fail-closed: si se desincronizan,
    // el login sigue andando (depende de `authAccounts`) pero la app entera se
    // le cierra al agente. NO es, necesariamente, dónde recibe los avisos.
    email: v.string(),
    // ENTREGA (REC-73). Dónde recibe los avisos por email, si es distinto de su
    // identidad. Nació porque el agente de producción es la identidad demo
    // `agente@amparo.ar`: una dirección que no existe, que rebotó, y que Resend
    // tiene SUPRIMIDA → durante meses NINGÚN aviso al agente se entregó (plazo
    // por vencer, pedido respondido, chat), en silencio y sin rastro.
    //
    // Separar entrega de identidad evita la cirugía de migrar los tres campos que
    // hoy contienen el email (authAccounts.providerAccountId = login, users.email
    // + agentes.email = rol) en sincronía y a mano.
    //
    // Ausente ⇒ cae en `email` (el comportamiento histórico). Se lee SIEMPRE con
    // `emailDeAvisos()` de `lib.ts`, nunca a mano.
    emailNotificaciones: v.optional(v.string()),
    // PERMISO (REC-91). Hasta acá, ser una fila en esta tabla ERA el permiso: no
    // había grados y la única baja posible era borrar la fila, que se lleva
    // puesto el histórico atribuido.
    //
    // `admin` se diferencia en UNA sola cosa: administra usuarios (alta, rol,
    // activación). No ve más casos ni escribe más cosas que cualquier otro
    // agente — la visibilidad es del estudio entero para todos.
    //
    // ⚠️ Los dos son `v.optional` y lo van a seguir siendo. Convex valida el
    // schema contra los datos existentes al hacer push: requerirlos en una tabla
    // que ya tiene filas en prod y staging FALLA EL PUSH. El default no se
    // rellena por migración, se deriva con `rolDeAgente` / `esAgenteActivo`
    // (lib.ts) y se lee SIEMPRE por ahí.
    //
    // Ausente ⇒ `"agente"`. El rol sin privilegios, para que publicar el campo no
    // reparta la administración del estudio.
    rol: v.optional(v.union(v.literal("admin"), v.literal("agente"))),
    // Ausente ⇒ ACTIVO. Fail-OPEN a propósito, y única excepción de la cultura
    // del repo: el push no puede rellenar las filas viejas, así que un default
    // `false` le cerraría la app al único agente de producción en el instante
    // del deploy. Sólo el `false` explícito —una desactivación real— cierra.
    activo: v.optional(v.boolean()),
    // Las credenciales las gestiona Convex Auth (tabla authAccounts), no acá.
  }).index("by_email", ["email"]),

  // ── La persona afectada. La crea el agente; accede por invitación ─
  damnificados: defineTable({
    nombre: v.string(),
    email: v.string(),
    telefono: v.string(),
    // Credenciales gestionadas por Convex Auth (authAccounts), no acá.
    invitacionToken: v.optional(v.string()),
    // El ciclo de vida de un envío de invitación son TRES hechos distintos, y por
    // eso son tres campos (REC-71). No se pueden colapsar en menos:
    //
    //   invitacionIntentoEn  → se INTENTÓ. Se escribe ANTES de llamar a Resend, en
    //                          la misma mutation que lo chequea → es el claim atómico
    //                          del cooldown (sin él, dos envíos concurrentes pasarían
    //                          los dos el chequeo y llegarían dos emails).
    //   invitacionEnviadaEn  → Resend lo ACEPTÓ. Se escribe después de entregar.
    //   invitacionFalloEn    → Resend lo RECHAZÓ. Se escribe después de fallar.
    //
    // El estado se DERIVA comparando el intento contra sus dos posibles desenlaces
    // (ver `estadoInvitacion` en lib.ts):
    //   sin intento                        → NUNCA se le envió
    //   entregada >= intento               → ENTREGADA
    //   fallo     >= intento               → FALLIDA      ← evidencia persistida
    //   ninguno de los dos                 → EN_CURSO (o una action que murió)
    //
    // Por qué NO alcanzan dos campos: sin `invitacionFalloEn`, "en curso" y "falló"
    // son indistinguibles (los dos son "intento sin entrega"), y hay que tratarlos
    // AL REVÉS — un envío en curso debe bloquear otro (duplicado), y uno fallido
    // NO debe bloquear el reintento. Colapsarlos hacía que, tras un fallo, el sistema
    // rechazara el reintento diciendo "ya se le envió una invitación": exactamente la
    // clase de mentira que REC-71 vino a eliminar.
    invitacionIntentoEn: v.optional(v.number()),
    invitacionEnviadaEn: v.optional(v.number()),
    invitacionFalloEn: v.optional(v.number()),
    // QUIÉN produjo el último intento: el `solicitudId` del alta que lo reclamó, o
    // ausente si lo reclamó un reenvío manual desde la ficha.
    //
    // Sirve para una sola pregunta, en el reintento idempotente del alta: "el envío que
    // veo, ¿lo produjo ESTE alta?". La respuesta tiene que ser CAUSAL, no temporal —
    // comparar `invitacionIntentoEn` contra `caso._creationTime` no sirve: el claim usa
    // el `Date.now()` tomado al empezar la mutation y `_creationTime` lo asigna Convex al
    // insertar el caso, después, así que el claim del propio alta puede quedar ANTERIOR
    // al caso y la atribución fallaría justo hacia el lado que vuelve a mentir.
    invitacionSolicitudId: v.optional(v.string()),
    cuentaActivada: v.boolean(),
    onboardingCompletado: v.boolean(),
  })
    .index("by_email", ["email"])
    .index("by_invitacionToken", ["invitacionToken"]),

  // ── El elemento central del sistema ────────────────────────────
  casos: defineTable({
    numeroCaso: v.string(), // SIN-AAAA-NNNNN, legible
    damnificadoId: v.id("damnificados"),
    agenteId: v.id("agentes"),
    tipoSiniestro: tipoSiniestroValidator,
    aseguradora: v.string(),
    etapa,
    prioridad,
    cerrado: v.boolean(),
    resultadoCierre: v.optional(resultadoCierre),
    cerradoEn: v.optional(v.number()), // timestamp de cierre (REC-66); ausente en casos cerrados antes de REC-66
    // Idempotencia del alta (REC-71). Lo genera el FRONT, uno por intento de alta,
    // y lo reenvía igual si reintenta. Existe porque `casos.crear` es una action (para
    // poder esperar la entrega del email) y las actions —a diferencia de las mutations—
    // no tienen retry ni deduplicación del lado del cliente: si la conexión se corta
    // DESPUÉS de que la transacción commiteó, el agente ve "no pudimos crear el caso"
    // sobre un caso que YA existe, y al reintentar crearía un duplicado.
    // Con esto, el reintento encuentra el caso por este id y devuelve ESE, sin crear
    // nada. Optional: los casos previos a REC-71 (y el seed) no lo tienen.
    solicitudId: v.optional(v.string()),
  })
    .index("by_agente", ["agenteId", "cerrado"])
    .index("by_damnificado", ["damnificadoId"])
    .index("by_numeroCaso", ["numeroCaso"])
    .index("by_solicitudId", ["solicitudId"]),

  // ── Relato guiado (wizard de 7 preguntas) ──────────────────────
  // DOS TEXTOS, UN RELATO (REC-79). `respuestas` es el testimonio del DAMNIFICADO y
  // sólo lo escribe él (`relato.guardar`); el agente NO lo toca nunca. Su corrección
  // vive en `respuestasAgente` y la lee SÓLO `relato.paraAgente` (guard rol=agente),
  // nunca `miRelato` ni `casos.get` —que es dual-rol—.
  //
  // Que sean campos separados no es prolijidad: hace que "el damnificado no ve la
  // versión del agente" sea estructural y no dependa de que cada lectura se acuerde
  // de filtrar. Si algún camino se equivoca, el agente ve el original (molesto y
  // visible); nunca al revés, que sería mostrarle al damnificado un texto que no
  // escribió.
  relatosSiniestro: defineTable({
    casoId: v.id("casos"),
    respuestas: v.array(
      v.object({ pregunta: v.string(), respuesta: v.string() }),
    ),
    completo: v.boolean(),
    completadoEn: v.optional(v.number()),

    // ── Edición del agente (REC-79) ──
    // INVARIANTE: existe ⇔ el texto efectivo DIFIERE del que escribió el damnificado.
    // Si el agente revierte a lo original, el campo se borra (`patch` con `undefined`)
    // en vez de quedar un duplicado que la ficha ofrecería comparar contra sí mismo.
    respuestasAgente: v.optional(
      v.array(v.object({ pregunta: v.string(), respuesta: v.string() })),
    ),
    // Sello de intervención: sobrevive a la reversión a propósito (que el agente haya
    // tocado el relato es información, aunque el texto haya vuelto al original).
    // `editadoPorAgenteId` se DERIVA de la sesión, nunca del cliente.
    editadoPorAgenteEn: v.optional(v.number()),
    editadoPorAgenteId: v.optional(v.id("agentes")),
  }).index("by_caso", ["casoId"]),

  // ── Archivos del expediente ────────────────────────────────────
  documentos: defineTable({
    casoId: v.id("casos"),
    nombreArchivo: v.string(),
    storageId: v.optional(v.id("_storage")), // archivo en Convex File Storage
    url: v.optional(v.string()),
    tipoMime: v.optional(v.string()),
    tamanoBytes: v.optional(v.number()),
    subidoPor,
    // Vínculo opcional a un ítem del checklist (REC-77). Ausente ⇒ documento
    // "general" (subida libre, comportamiento histórico). Presente ⇒ satisface
    // ese ítem (→ "recibido", derivado). Un archivo satisface a lo sumo UN ítem.
    itemId: v.optional(v.id("itemsDocumentacion")),
    // Vínculo opcional al pedido que este archivo RESPONDE (REC-80). Ausente ⇒
    // subida libre o de checklist. Presente ⇒ el damnificado lo mandó para ESE
    // pedido. Un archivo responde a lo sumo UN pedido (lo sostiene un guard en
    // `pedidos.responder`), y lo escribe esa mutation —no `documentos.registrar`—
    // porque los archivos se suben ANTES de confirmar y algunos se descartan.
    //
    // `itemId` y `pedidoId` NO son excluyentes: son dos ejes ortogonales (el
    // checklist tipado de REC-77 y el pedido de texto libre de REC-24). El mismo
    // archivo puede satisfacer el ítem "Denuncia policial" y responder al pedido
    // "mandame la denuncia" → se muestra en las dos cards de la ficha, que es
    // información, no duplicación.
    //
    // Y NO tiene índice propio, a diferencia de `itemId`: `by_item` existe
    // porque `itemsDocumentacion.quitar` lo lee para bloquear el borrado de un
    // ítem ya recibido, y los pedidos no se borran (no hay mutation análoga). El
    // único lector del vínculo —`casos.get`— ya trae TODOS los documentos del
    // caso por `by_caso` y agrupa en memoria. Un índice sin lector sólo cuesta
    // escritura.
    pedidoId: v.optional(v.id("pedidosDocumentacion")),
  })
    .index("by_caso", ["casoId"])
    // Qué documentos satisfacen un ítem (estado "recibido" derivado) y para
    // bloquear el borrado de un ítem ya recibido (REC-77).
    .index("by_item", ["itemId"]),

  // ── Checklist tipado de documentación por caso (REC-77) ────────
  // El agente arma la lista; cada ítem está "pendiente" hasta que hay ≥1
  // `documentos` con este `itemId` ("recibido" es DERIVADO, no se guarda).
  // `etiqueta` sólo para el tipo OTROS (descripción libre).
  itemsDocumentacion: defineTable({
    casoId: v.id("casos"),
    tipoDocumento: tipoDocumentoValidator,
    etiqueta: v.optional(v.string()),
  }).index("by_caso", ["casoId"]),

  // ── Pedidos de documentación del agente al damnificado ─────────
  pedidosDocumentacion: defineTable({
    casoId: v.id("casos"),
    descripcion: v.string(),
    respondido: v.boolean(),
    respondidoEn: v.optional(v.number()),
  }).index("by_caso", ["casoId"]),

  // ── Plazos críticos del reclamo ────────────────────────────────
  plazos: defineTable({
    casoId: v.id("casos"),
    descripcion: v.string(),
    fechaVencimiento: v.string(), // ISO date (YYYY-MM-DD)
    // LEGACY (REC-29): "intento encolado", NO verdad de entrega. Hoy sólo lo usa
    // `reabrirAvisos`. La ENTREGA real vive en `entregasEmail` (REC-74).
    avisadoAlAgente: v.boolean(),
    // REC-74 · "último INTENTO de aviso" (ms). Driver de la cadencia de recordatorio
    // (cada 3 días) del cron. No dice si se entregó — eso lo saben los webhooks.
    ultimoAvisoEn: v.optional(v.number()),
  })
    .index("by_caso", ["casoId"])
    // Permite tomar el plazo más próximo de un caso por orden de índice,
    // sin ordenar en JS (REC-18 · lista del agente).
    .index("by_caso_fecha", ["casoId", "fechaVencimiento"])
    // Job de alertas (REC-29): plazos no avisados con vencimiento próximo, sin
    // escanear toda la tabla —> q.eq("avisadoAlAgente", false).lte("fechaVencimiento", limite).
    .index("by_avisado_fecha", ["avisadoAlAgente", "fechaVencimiento"])
    // REC-74 · el cron ahora recorre por vencimiento (todos los ≤ hoy+3), no por el
    // booleano legacy: así puede REAVISAR los que siguen venciendo (cadencia C2).
    .index("by_fecha", ["fechaVencimiento"]),

  // ── Respuestas de la aseguradora (REC-31) · SÓLO AGENTE ────────
  // Bitácora interna: qué ofreció o resolvió la aseguradora en cada instancia.
  // El damnificado NO la ve → se lee SÓLO por `respuestasAseguradora.listPorCaso`
  // (guard rol=agente), NUNCA desde `casos.get`, que es una query dual-rol.
  respuestasAseguradora: defineTable({
    casoId: v.id("casos"),
    texto: v.string(),
    tipo: tipoRespuesta,
    fecha: v.string(), // ISO date (YYYY-MM-DD): cuándo se RECIBIÓ la respuesta
    // El `registradoAt` del issue = `_creationTime` (convención del módulo: no
    // hay campos "creadoEn" manuales). La query lo proyecta como `registradoEn`.
  })
    // Historial cronológico del caso por orden de índice, sin ordenar en JS
    // (mismo patrón que `plazos.by_caso_fecha`). Sirve además como "todas las de
    // un caso" por prefijo → no hace falta un `by_caso` aparte.
    //
    // DESEMPATE (misma `fecha`): el índice las devuelve en orden de creación, y
    // la UI invierte todo el listado → de dos respuestas recibidas el mismo día,
    // la ÚLTIMA que cargó el agente se muestra ARRIBA. Es deliberado (bitácora
    // operativa: lo último anotado va primero), no un efecto colateral.
    .index("by_caso_fecha", ["casoId", "fecha"]),

  // ── Log de gestiones del agente (REC-32) · SÓLO AGENTE ─────────
  // Bitácora interna: qué hizo el agente y cuándo (llamó, mandó un correo,
  // presentó, se reunió). El damnificado NO la ve → se lee SÓLO por
  // `gestiones.listPorCaso` (guard rol=agente), NUNCA desde `casos.get`, que es
  // una query dual-rol. Mismo criterio que `respuestasAseguradora` (REC-31).
  gestiones: defineTable({
    casoId: v.id("casos"),
    tipo: tipoGestion,
    descripcion: v.string(),
    fechaGestion: v.string(), // ISO date (YYYY-MM-DD): cuándo OCURRIÓ la gestión
    // El `registradoAt` del issue = `_creationTime` (convención del módulo: no
    // hay campos "creadoEn" manuales); la query lo proyecta como `registradoEn`.
    // Al EDITAR una gestión el `_creationTime` NO cambia, que es lo correcto:
    // es cuándo se anotó, no cuándo se corrigió.
  })
    // Historial cronológico por orden de índice, sin ordenar en JS. Sirve además
    // como "todas las de un caso" por prefijo → no hace falta un `by_caso` aparte.
    //
    // DESEMPATE (misma `fechaGestion`): el índice las devuelve en orden de
    // creación y la UI invierte el listado → de dos gestiones del mismo día, la
    // ÚLTIMA que cargó el agente se muestra ARRIBA. Es deliberado (bitácora
    // operativa: lo último anotado, primero), no un efecto colateral.
    //
    // Editar `fechaGestion` REUBICA la fila en la lista (el índice la re-ordena).
    // Es el comportamiento correcto, no un bug.
    .index("by_caso_fecha", ["casoId", "fechaGestion"]),

  // ── Notas internas del agente (REC-33) · SÓLO AGENTE ───────────
  // El espacio PRIVADO del agente dentro del caso: sospechas sobre el reclamo,
  // estrategia legal, datos sensibles de negociación, recordatorios. El criterio
  // de aceptación del issue es absoluto — "el damnificado no puede acceder a
  // ellas bajo ninguna circunstancia" — así que, igual que `gestiones` y
  // `respuestasAseguradora`, se leen SÓLO por `notasInternas.listPorCaso` (guard
  // rol=agente) y NUNCA desde `casos.get`, que es una query dual-rol.
  notasInternas: defineTable({
    casoId: v.id("casos"),
    // Quién la escribió. Se DERIVA de la sesión (`resolveRole`), nunca llega del
    // cliente. Hoy hay un solo agente; el campo es lo que mañana permite saber
    // quién escribió qué.
    agenteId: v.id("agentes"),
    texto: v.string(),
    // `creadaAt` del issue = `_creationTime` (convención del módulo); la query lo
    // proyecta como `creadaEn`. `actualizadaAt`, en cambio, SÍ es un campo real:
    // "cuándo se editó por última vez" no se deriva de nada. Ausente = nunca
    // editada, y sólo se setea si la edición cambió el texto de verdad.
    actualizadaAt: v.optional(v.number()),
  })
    // El orden es por CREACIÓN, no por una fecha editable: una nota es de cuando
    // la escribiste, así que editarla NO la reordena (a diferencia de `gestiones`,
    // donde la fecha es un campo del usuario). La consulta por este índice
    // devuelve en orden de creación ascendente y la UI invierte para mostrar la
    // más reciente arriba.
    .index("by_caso", ["casoId"]),

  // ── Historial de cambios de etapa (REC-82) · SÓLO AGENTE ───────
  // Audit log APPEND-ONLY de los cambios de estado del caso: quién lo movió, de qué
  // etapa a cuál y en qué dirección. Antes no había NINGÚN registro (el único rastro
  // era la notificación AVANCE_ETAPA al damnificado y el timestamp `cerradoEn`).
  //
  // Igual que gestiones/notasInternas: es interno del agente, se lee SÓLO por
  // `historialEtapas.listPorCaso` (guard rol=agente) y NUNCA desde `casos.get`, que
  // es dual-rol. `at` del issue = `_creationTime` (convención del módulo: no hay
  // campo de fecha manual). `agenteId` se DERIVA de la sesión, nunca del cliente.
  historialEtapas: defineTable({
    casoId: v.id("casos"),
    agenteId: v.id("agentes"),
    etapaAnterior: etapa,
    etapaNueva: etapa,
    direccion: direccionCambioEtapa,
  })
    // Todas las de un caso, en orden de creación. La query las lee con `.order("desc")`
    // y una cota dura (`.take`), nunca `.collect()`: un caso puede avanzar/retroceder
    // muchas veces y el historial no debe crecer sin techo en una sola lectura.
    .index("by_caso", ["casoId"]),

  // ── Chat agente ↔ damnificado (REC-34) · DUAL-ROL ──────────────
  // La ÚNICA tabla del módulo que ambos roles leen y escriben. No es una bitácora
  // interna como respuestasAseguradora/gestiones/notasInternas: acá el damnificado
  // es parte. Igual que ellas, NO cuelga de `casos.get`: módulo y query propios
  // (`mensajes.listPorCaso`) con guard de pertenencia DUAL.
  //
  // Las notas internas y este canal son TABLAS DISTINTAS → no hay forma de que una
  // nota aparezca acá (criterio de aceptación del issue).
  mensajes: defineTable({
    casoId: v.id("casos"),
    // Autor real. Se DERIVA de la sesión (`resolveRole`), nunca llega del cliente.
    // Union de ids porque puede ser de cualquiera de las dos tablas de identidad.
    // NO se proyecta al cliente: devolverlo le filtraría el `agenteId` al
    // damnificado, justo lo que la proyección estricta de `casos.miCaso` evita.
    autorId: v.union(v.id("agentes"), v.id("damnificados")),
    autorTipo,
    texto: v.string(),
    // `enviadoAt` del issue = `_creationTime` (convención del módulo).
    //
    // `leidoAt`: cuándo lo leyó su ÚNICO lector posible, la contraparte del autor
    // (mismo truco que `notificaciones.destinatario`: no hace falta guardar quién
    // leyó, lo determina el autor).
    //
    // AUSENTE = sin leer. NUNCA se escribe `null`: el índice `by_caso_autor_leido`
    // se consulta con `q.eq("leidoAt", undefined)`, que matchea el campo ausente
    // pero NO un `null` explícito → un `null` volvería el mensaje invisible para el
    // badge y para el gate del email, en silencio. El insert OMITE el campo; la
    // proyección normaliza a `null` sólo de salida.
    //
    // Gobierna el contador de no leídos y el acuse de "leído". NO gobierna la
    // notificación por email: de eso se ocupa `chatEstado` (ver abajo).
    leidoAt: v.optional(v.number()),
  })
    // (1) Línea de tiempo del caso, en orden de creación ascendente. Hace falta
    //     APARTE del compuesto: dentro de un `casoId`, el compuesto ordena por
    //     (autorTipo, leidoAt, …) e intercala los dos autores → no es una
    //     conversación. Por eso acá SÍ hay un `by_caso` suelto, a diferencia de
    //     `gestiones`/`respuestasAseguradora`, donde el prefijo del compuesto
    //     alcanzaba.
    .index("by_caso", ["casoId"])
    // (2) No leídos de un autor en un caso, sin scan en JS. Lo usan el contador del
    //     badge (ficha, lista de casos y Mi caso) y `marcarLeidos`.
    .index("by_caso_autor_leido", ["casoId", "autorTipo", "leidoAt"]),

  // ── Estado de aviso del chat, POR PARTICIPANTE (REC-34; alcance REC-70) ────────
  // Gate de la política "avisar una vez, hasta que lea" del email del chat, que
  // desde REC-70 va SÓLO al AGENTE (cuando el damnificado responde): el damnificado
  // ya no recibe email por mensajes, se entera por el badge de no leídos in-app. La
  // fila del participante DAMNIFICADO queda siempre en false (nadie le encola aviso).
  //
  // POR QUÉ NO ALCANZA `mensajes.leidoAt`: usar "¿tiene mensajes sin leer?" como
  // proxy de "¿ya fue avisado?" rompe si el email falla (sendEmail es best-effort y
  // no lanza): el gate asumiría que ya avisó y no reintentaría. Por eso es una fuente
  // de verdad separada; `avisoPendiente` se pone en true SÓLO cuando el email se
  // encola de verdad, y vuelve a false cuando el agente lee (`marcarLeidos`) o
  // escribe (`enviar` implica haber leído la conversación).
  //
  // Va en tabla propia y no como campos de `casos` porque `casos.get` hace spread
  // del caso: todo lo que se agregue ahí viaja a los dos roles.
  chatEstado: defineTable({
    casoId: v.id("casos"),
    participante,
    avisoPendiente: v.boolean(),
  })
    // La fila se crea de forma perezosa. SIEMPRE leer por este índice ANTES de
    // insertar, en la misma mutation: así el rango entra en el read-set y dos
    // envíos concurrentes conflictúan en el OCC de Convex (la perdedora reintenta y
    // ve la fila) en vez de crear dos filas para el mismo (casoId, participante),
    // que volvería el gate del email no determinístico.
    .index("by_caso_participante", ["casoId", "participante"]),

  // ── Notificaciones automáticas ─────────────────────────────────
  notificaciones: defineTable({
    destinatario,
    casoId: v.id("casos"),
    motivo: motivoNotificacion,
    visto: v.boolean(),
  }).index("by_caso_destinatario", ["casoId", "destinatario"]),

  // ── Rate-limit de envíos del código de reset, POR EMAIL (REC-69) ─
  // Frena el bombardeo de la casilla de un usuario real y protege la reputación
  // del dominio en Resend (los envíos repetidos a direcciones reales la queman).
  //
  // El enforcement vive en `passwordReset.sendVerificationRequest` —el ÚNICO
  // punto en el camino real del envío—, porque `auth:signIn` es una action
  // PÚBLICA: un guard de cliente o un wrapper serían bypasseables llamándola
  // directo. NO hay IP disponible en el flujo de Convex Auth (sólo el email llega
  // al hook), así que el límite es POR EMAIL: la protección significativa contra
  // el bombardeo de una casilla. El envío sólo ocurre para cuentas existentes.
  //
  // `envios` guarda los timestamps (ms) de los envíos dentro de la ventana de
  // 24h; `registrarEnvio` los poda en cada intento → ventana deslizante exacta
  // sin cron de reseteo, y la lista queda acotada por el límite.
  resetEnvios: defineTable({
    email: v.string(), // normalizado con normalizeEmail
    envios: v.array(v.number()),
  })
    // Leer SIEMPRE por este índice ANTES de escribir, en la misma mutation: el
    // rango entra en el read-set y dos solicitudes concurrentes conflictúan en el
    // OCC serializable (la perdedora reintenta y ve la fila), misma trampa que
    // `chatEstado`. `registrarEnvio` además consolida con `.collect()` como
    // defensa ante duplicados: si por lo que sea hubiera 2+ filas, `.unique()`
    // ROMPERÍA el limiter (lanza), mientras que consolidar la unión de timestamps
    // es correcto igual y se auto-cura.
    .index("by_email", ["email"]),

  // ── REC-74 · Entrega REAL de los emails (webhooks de Resend) ──────
  // La VERDAD de si un aviso llegó vive acá, no en flags "avisado" que sólo saben
  // que se INTENTÓ. Se correlaciona por el `id` que devuelve Resend al enviar
  // (`resendId`), y los eventos del webhook la completan. Upsert bidireccional: la
  // fila la crea el que llegue primero (envío o webhook), porque Resend entrega los
  // eventos at-least-once y sin orden garantizado; por eso el contexto del envío
  // (motivo/destinatario/casoId/to) es opcional (una fila creada por un evento
  // huérfano aún no lo tiene).
  entregasEmail: defineTable({
    resendId: v.string(),
    motivo: v.optional(v.string()),
    destinatario: v.optional(destinatario),
    casoId: v.optional(v.id("casos")),
    to: v.optional(v.string()),
    // REC-84 · ¿Esta fila es la COPIA a la segunda casilla, y no el envío al
    // destinatario real? `destinatario` sigue diciendo qué carril espeja (el aviso
    // original iba al AGENTE o al DAMNIFICADO), así que hace falta este campo aparte
    // para distinguir las dos filas que produce un mismo aviso.
    //
    // Su único lector es `reconciliarAlerta`, que SALTEA las copias: una copia que
    // rebota NUNCA merece alerta in-app. Los tres casos, y por qué:
    //   · primario entregado + copia rebotada → el agente SÍ recibió el aviso; alertar
    //     sería una falsa alarma sobre algo que funcionó;
    //   · primario rebotado + copia entregada → la fila del PRIMARIO ya alerta (y
    //     encima el aviso llegó igual, que es el objetivo de todo esto);
    //   · los dos rebotados → la fila del primario ya alerta.
    // O sea: la copia jamás aporta una alerta que no exista. La fila igual se guarda,
    // para poder diagnosticar la casilla de respaldo si algún día hace falta.
    //
    // Esto CONTRADICE a propósito la corazonada de REC-84 ("probablemente sí" debería
    // alertar): al escribir los tres casos, no queda ninguno en que sirva.
    esCopia: v.optional(v.boolean()),
    aceptadoEn: v.optional(v.number()), // Resend respondió 200 (encolado)
    // Desenlaces reales, con el timestamp de `payload.created_at` del evento.
    entregadoEn: v.optional(v.number()),
    rebotadoEn: v.optional(v.number()),
    quejadoEn: v.optional(v.number()),
    falladoEn: v.optional(v.number()),
    // ¿Ya se creó la alerta in-app al agente por no-entrega? (idempotencia)
    alertaCreada: v.optional(v.boolean()),
  }).index("by_resend_id", ["resendId"]),

  // ── REC-74 · Log de eventos de webhook de Resend (dedup + auditoría) ─
  // Resend puede entregar el MISMO evento más de una vez → se deduplica por `svixId`
  // (el header `svix-id`). Guarda cuándo OCURRIÓ (`createdAtEvento`, de
  // `payload.created_at`) y cuándo lo RECIBIÓ Convex (`recibidoEn`), porque el orden
  // no está garantizado.
  eventosResend: defineTable({
    svixId: v.string(),
    resendId: v.string(),
    tipo: v.string(), // "delivered" | "bounced" | "complained" | "failed"
    createdAtEvento: v.optional(v.number()),
    recibidoEn: v.number(),
  })
    .index("by_svix_id", ["svixId"])
    .index("by_resend_id", ["resendId"]),

  // ── REC-151 · Consultas de la web pública (leads) ─────────────────
  // La primera tabla del sistema que escribe alguien SIN sesión. Todo lo que
  // llega acá lo tipeó un desconocido en un formulario anónimo, así que el
  // validador es la frontera real: `tipoSiniestro` va como unión cerrada —el
  // mismo `v.union` que `casos`, desde `./tiposSiniestro`— y no como `v.string()`,
  // para que la basura la rechace Convex en el borde y no un `if` que alguien se
  // olvide de escribir.
  //
  // Esta fila es el REGISTRO DE VERDAD de una consulta, y el email al estudio es
  // sólo una notificación. La distinción manda sobre el diseño del limiter en
  // `leads.ts`: bajo inundación se deja de mandar mails ANTES que de guardar
  // filas, porque un mail no entregado se puede volver a mandar mirando la tabla
  // y un lead que nunca se guardó no se puede recuperar de ningún lado.
  //
  // ⚠️ Guarda datos personales de gente que NO es cliente —nombre, teléfono y el
  // relato de un siniestro de alguien que quizá nunca vuelva a aparecer— y hoy
  // no hay ninguna purga. Es deuda anotada a conciencia, no un olvido: REC-157.
  leads: defineTable({
    nombre: v.string(),
    email: v.string(), // normalizado con normalizeEmail, igual que el resto
    telefono: v.optional(v.string()),
    tipoSiniestro: tipoSiniestroValidator,
    mensaje: v.optional(v.string()),
    // De dónde entró. Hoy siempre "landing"; existe para que un segundo origen
    // (una campaña, un QR) no pida migrar la tabla.
    origen: v.string(),
    // El consentimiento del formulario (Ley 25.326), NO el de cookies. Se guarda
    // el instante, no un booleano: "aceptó" sin cuándo no prueba nada.
    consentimientoEn: v.number(),
    estado: leadEstado,
    // Espejo reducido del triplete `invitacionIntentoEn/EnviadaEn/FalloEn`:
    // responde "¿el estudio se enteró?" sin tocar `entregasEmail`, que exige un
    // `casoId` que un lead no tiene. La contracara es que un aviso que REBOTA es
    // silencioso — de ahí que el registro de verdad sea la fila.
    avisoEnviadoEn: v.optional(v.number()),
    avisoFalloEn: v.optional(v.number()),
  })
    .index("by_email", ["email"])
    // `estado` y este índice viajan desde el día uno aunque todavía no exista la
    // bandeja del agente (REC-156). Mismo precedente que `esAdmin` en `users.me`:
    // el campo es aditivo hoy y gratis, y el día que exista la pantalla no hay que
    // volver a tocar el schema — que es lo caro. El orden por `_creationTime` viene
    // implícito en todo índice de Convex, así que no hace falta un campo de fecha.
    .index("by_estado", ["estado"]),

  // ── REC-151 · Rate-limit del formulario público ───────────────────
  // Gemela de `resetEnvios` y con exactamente las mismas trampas: leer SIEMPRE por
  // el índice ANTES de escribir y en la MISMA mutation (el rango entra al read-set
  // y dos concurrentes conflictúan en el OCC serializable), y consolidar con
  // `.collect()` en vez de `.unique()` (que ROMPERÍA el limiter si alguna vez
  // hubiera filas duplicadas, en vez de auto-curarse).
  //
  // La diferencia con `resetEnvios` es `clave` en lugar de `email`, y es lo único
  // que hacía falta para meter dos limiters distintos en una tabla: `email:<x>`
  // acota a una persona, `global` acota al formulario entero. **En una mutation de
  // Convex no hay IP disponible** —`GenericMutationCtx` expone db/auth/storage/
  // scheduler/run*, y nada de la request—, así que el límite por email es
  // bypasseable cambiando el email y el techo global es el único freno duro real.
  leadsEnvios: defineTable({
    clave: v.string(), // "email:<normalizado>" | "global"
    envios: v.array(v.number()),
  }).index("by_clave", ["clave"]),

  // ── REC-163 · Cartera de FedPat ───────────────────────────────────
  // Segundo dominio de la app: clientes de SEGUROS, no damnificados de un
  // reclamo. Vive aislado a propósito —tabla propia, sección propia, sin una
  // sola referencia a `casos`— porque son dos negocios distintos del mismo
  // estudio. Vincular un cliente de cartera con un caso es REC-162, y cuando
  // pase va a ser un campo acá, no un merge de tablas.
  //
  // La fuente de HOY es un export CSV; la de mañana es la API (REC-159). El
  // esquema es el mismo para las dos a propósito: el cambio de fuente no
  // debería tocar la tabla ni la pantalla.
  carteraClientes: defineTable({
    // `Matrícula` del export (`M-1234567`). Clave natural y clave del upsert:
    // verificado sobre el archivo real, 1.471 valores distintos en 1.471 filas,
    // ninguno vacío. Es lo que la API llama `codigo`.
    matricula: v.string(),
    nombre: v.string(),

    // Todo lo demás es opcional porque el export REAL tiene huecos (una
    // dirección vacía, 14 filas sin email válido, 30 Personas Jurídicas sin
    // documento). Un `v.string()` acá haría fallar el import por filas que el
    // estudio igual necesita ver.
    tipoPersona: v.optional(v.string()), // "Persona Física" | "Persona Jurídica"
    iva: v.optional(v.string()),
    direccion: v.optional(v.string()),

    // ⚠️ `cp` Y `cpa` son dos campos, y los dos se guardan. No es redundancia:
    // el CPA es el código alfanumérico del Correo Argentino (`C1425DJE`) y el
    // CP es el viejo de 4 dígitos. Medido sobre el export: de 1.467 CPA, 719
    // (49%) tienen el formato alfanumérico real y 748 son el CP repetido — y en
    // 113 filas el número del CPA NO coincide con el CP de al lado, así que no
    // se puede derivar uno del otro ni quedarse con uno solo.
    //
    // Los dos son `string` y nunca números. Un `int32` —que es exactamente lo
    // que declara la API en `codigo_postal`— no puede contener `C1425DJE` ni
    // conservar un cero a la izquierda. Ese es el campo que REC-159 va a
    // PERDER al cambiar de fuente, para la mitad de la cartera.
    cp: v.optional(v.string()),
    cpa: v.optional(v.string()),

    // El export da el NOMBRE de la localidad; la API da `codigo_localidad_p`,
    // un número que hay que traducir con `/cartera/ciudades`. Se guarda el
    // nombre, que es lo que la pantalla muestra, y REC-159 traduce al entrar.
    localidad: v.optional(v.string()),

    // El export los trae pegados en un solo campo (`DNI 12345678`); la API los
    // trae separados. Se guardan separados DESDE EL PRIMER IMPORT para que el
    // cambio de fuente no pida una migración. Tipos vistos en el archivo real:
    // DNI 1427, LE 9, LC 4, CI 1 (30 Personas Jurídicas sin documento).
    tipoDocumento: v.optional(v.string()),
    // `string`, no número: un documento con ceros a la izquierda o un
    // pasaporte alfanumérico no son enteros. La API lo declara `int32`; nosotros
    // no copiamos ese error.
    numeroDocumento: v.optional(v.string()),

    telefono: v.optional(v.string()),
    cuit: v.optional(v.string()),
    // ⚠️ NO es clave de nada. En el export hay 41 emails repetidos (uno 8
    // veces) y 14 filas sin email válido. Importa porque en el resto de Amparo el
    // email SÍ es la identidad (`agentes.by_email`, `damnificados.by_email`):
    // acá no lo es, y nada debe buscar un cliente de cartera por email
    // esperando un único resultado.
    email: v.optional(v.string()),
    cobrador: v.optional(v.string()),

    // De qué corrida salió esta fila. Es lo que permite que la pantalla diga la
    // verdad sobre la procedencia de lo que está mostrando.
    importId: v.id("carteraImports"),
  })
    .index("by_matricula", ["matricula"])
    .index("by_documento", ["numeroDocumento"])
    .index("by_cuit", ["cuit"]),

  // Una fila por corrida de import. No es telemetría: es lo que sostiene el
  // cartel de procedencia de la pantalla, y la razón por la que una corrida a
  // medias no puede presentarse como una cartera completa.
  carteraImports: defineTable({
    fuente: v.union(v.literal("csv"), v.literal("api")),

    // ⚠️ El `modo` almacenado es la AUTORIDAD sobre si se escribe o no, por
    // encima del flag `dryRun` que recibe cada lote. Un flag puede pasarse mal
    // en el llamado 5 de 15; el modo lo fijó `abrirImport` una sola vez.
    modo: v.union(v.literal("REAL"), v.literal("SIMULACION")),

    archivo: v.string(),
    iniciadoEn: v.number(),

    // Contra qué se valida el cierre. Lo fija `abrirImport` con el total de
    // filas ya parseadas y validadas, ANTES de escribir la primera.
    filasEsperadas: v.number(),

    // ⚠️ AUSENTE ⇒ la corrida NO terminó (se interrumpió, falló, o procesó
    // menos filas de las esperadas). Es el mismo problema que el triplete de
    // invitaciones de `damnificados` (REC-71): sin un campo que separe "en
    // curso" de "terminó", los dos estados son indistinguibles y hay que
    // tratarlos AL REVÉS. Lo escribe SÓLO `cerrarImport`, y sólo si los
    // contadores cuadran: su presencia significa terminación VALIDADA, no
    // "alguien llamó a cerrar".
    completadoEn: v.optional(v.number()),

    // Se acumulan en CADA lote, no al cerrar. Si se consolidaran al final, una
    // corrida interrumpida mostraría cero habiendo escrito 400 filas: la
    // mentira exacta que este diseño viene a evitar.
    creadas: v.number(),
    actualizadas: v.number(),

    // Por qué no se pudo completar, cuando no se pudo. Sin esto, un import
    // incompleto no dice si se interrumpió o si le faltaron filas.
    desvioAlCerrar: v.optional(v.string()),

    // Lo que el archivo traía mal y se importó igual. Se cuentan para poder
    // mirarlas, no para frenar el import: que una fila no tenga email no es
    // razón para no cargar las otras 1.470.
    anomalias: v.object({
      sinEmail: v.number(),
      emailDuplicado: v.number(),
      sinDireccion: v.number(),
      sinDocumento: v.number(),
    }),
  }).index("by_modo", ["modo"]),

  // REC-164 · Contactos: PROSPECTOS a contactar, importados del Excel de
  // asegurados de dos productores (`scripts/importar-contactos.mjs`). No son
  // clientes del estudio: cruzados contra `carteraClientes` no coincide ninguno,
  // ni por CUIT ni por documento. Por eso es una tabla propia y no una marca en
  // la cartera.
  //
  // Una fila por PERSONA, no por fila del Excel: la misma persona con dos
  // domicilios es un solo contacto con `alternativos`, para que no se la pueda
  // marcar distinto dos veces ni llamarla dos veces.
  contactos: defineTable({
    // Clave del upsert, calculada por el script (`claveDe` en
    // `scripts/contactos-xlsx.mjs`): `C:<cuit>|<NOMBRE>`, `D:<doc>|<NOMBRE>`
    // o `N:<NOMBRE>`. Es lo que hace que un re-import encuentre a la persona y
    // le conserve el `estado`.
    clave: v.string(),
    nombre: v.string(),
    // Del título de la hoja ("Productor 21533 – Sole Leandro Hugo").
    productor: v.string(),
    productorNombre: v.string(),

    // Todo como viene del Excel, sin interpretar. `condicionIva` queda en
    // código (CF/MO/IN/NC/EA): `NC` y `EA` no son obvios, y traducirlos sería
    // inventar. `codigoPostal` mezcla CP y CPA en la misma columna del archivo.
    cuit: v.optional(v.string()),
    condicionIva: v.optional(v.string()),
    direccion: v.optional(v.string()),
    localidad: v.optional(v.string()),
    codigoPostal: v.optional(v.string()),
    tipoDocumento: v.optional(v.string()),
    numeroDocumento: v.optional(v.string()),
    telefono: v.optional(v.string()),
    email: v.optional(v.string()),
    observacion: v.optional(v.string()),
    faltanDatosObligatorios: v.boolean(),

    // Marcas automáticas del import: SIN_CUIT, SIN_IDENTIFICADOR,
    // CUIT_COMPARTIDO.
    marcas: v.array(v.string()),
    // ⚠️ El OR de TODAS las filas de la persona, alternativos incluidos (C2):
    // una observación que viene sólo en la segunda fila no puede quedar
    // escondida. Lo calcula el script, así el filtro de la pantalla y el
    // conteo del import dicen lo mismo.
    aVerificar: v.boolean(),

    // Las demás filas de la misma persona, enteras. Ausente cuando no hay.
    alternativos: v.optional(
      v.array(
        v.object({
          condicionIva: v.optional(v.string()),
          direccion: v.optional(v.string()),
          localidad: v.optional(v.string()),
          codigoPostal: v.optional(v.string()),
          tipoDocumento: v.optional(v.string()),
          numeroDocumento: v.optional(v.string()),
          telefono: v.optional(v.string()),
          email: v.optional(v.string()),
          observacion: v.optional(v.string()),
          faltanDatosObligatorios: v.boolean(),
        }),
      ),
    ),

    // ⚠️ Lo escribe SÓLO `contactos.cambiarEstado` (el agente). El import lo
    // pone en "pendiente" al crear y NUNCA lo toca al actualizar.
    estado: v.union(
      v.literal("pendiente"),
      v.literal("contactado"),
      v.literal("interesado"),
      v.literal("descartado"),
    ),
    estadoActualizadoEn: v.optional(v.number()),

    importId: v.id("contactosImports"),
  })
    .index("by_clave", ["clave"])
    .index("by_estado", ["estado"])
    .index("by_cuit", ["cuit"]),

  // Una fila por corrida del import de contactos. Copia de `carteraImports`, y
  // separada a propósito: `estadoCartera` lee `carteraImports` por `by_modo`, y
  // una corrida de contactos ahí le cambiaría el cartel a Cartera.
  contactosImports: defineTable({
    fuente: v.literal("xlsx"),
    // La AUTORIDAD sobre si se escribe, igual que en `carteraImports`.
    modo: v.union(v.literal("REAL"), v.literal("SIMULACION")),
    archivo: v.string(),
    iniciadoEn: v.number(),
    // Contactos (no filas del Excel) que el script validó antes del primer lote.
    filasEsperadas: v.number(),
    // AUSENTE ⇒ la corrida no terminó. Lo escribe sólo `cerrarImport`, y sólo
    // si los contadores cuadran.
    completadoEn: v.optional(v.number()),
    creadas: v.number(),
    actualizadas: v.number(),
    desvioAlCerrar: v.optional(v.string()),

    // Las cuenta el script sobre el archivo validado y las fija
    // `abrirImport`. Filas y contactos por separado: ver `contarAnomalias` en
    // `scripts/contactos-xlsx.mjs`.
    anomalias: v.object({
      filas: v.number(),
      filasFaltanDatos: v.number(),
      filasConObservacion: v.number(),
      contactos: v.number(),
      fusionados: v.number(),
      sinCuit: v.number(),
      sinIdentificador: v.number(),
      cuitCompartido: v.number(),
      aVerificar: v.number(),
    }),

    // Contactos de la base cuya clave NO vino en este archivo (C3). Se calcula
    // contra el conjunto COMPLETO de claves del archivo, nunca por `importId`:
    // en una simulación no se actualiza ningún contacto, así que todos
    // tendrían un `importId` viejo. Sólo se escribe cuando la corrida cierra
    // COMPLETA: en una corrida interrumpida no es un número definitivo.
    noVinieron: v.optional(v.number()),
  }).index("by_modo", ["modo"]),

  // REC-165 · Reporte mensual: una fila por mes ("AAAA-MM"). Datos financieros
  // internos (sueldos con nombre, inversiones): SÓLO agente. El borrador y el
  // publicado conviven por separado —subir un PDF nuevo nunca toca el
  // publicado— y `secuencia` es monótona y nunca se reinicia: de ella salen
  // `intento` y `revision` (ver `reporteMensualModelo.ts`). La fila no se borra
  // nunca, para que la secuencia no vuelva a empezar.
  reportesMensuales: defineTable({
    mes: v.string(),
    secuencia: v.number(),
    publicado: v.optional(publicadoValidator),
    borrador: v.optional(borradorValidator),
  }).index("by_mes", ["mes"]),
});
