/**
 * REC-174 · Control de las ediciones de la revisión (M2 de la auditoría).
 *
 * El problema que resuelve: una celda guarda al perder el foco. Sin este
 * control, "Confirmar y publicar" podía publicar la revisión GUARDADA mientras
 * en pantalla quedaba un valor inválido o un guardado en vuelo, o sea, publicar
 * algo distinto de lo que el agente estaba viendo.
 *
 * Reglas:
 *  - Una celda tocada y todavía no confirmada está SUCIA. Una que no se pudo
 *    interpretar, o que el servidor rechazó, está INVÁLIDA.
 *  - Los guardados van EN SERIE (una cola) y cada uno manda la revisión que
 *    devolvió el anterior: dos celdas editadas seguidas no chocan entre sí.
 *  - `prepararPublicacion` espera a que se vacíe la cola y sólo devuelve una
 *    revisión si NO quedan celdas inválidas ni sucias. Esa revisión es la de la
 *    última corrección persistida: lo publicado es lo que se ve.
 *
 * Puro (sin React): lo testea `scripts/reporte-mensual.test.mjs`.
 */

export type Lectura = { ok: true; valor: number | string | null; cambio: boolean } | { ok: false };
export type Guardar = (valor: number | string | null, revision: number) => Promise<number>;

export class ControlEdiciones {
  private invalidas = new Set<string>();
  private sucias = new Set<string>();
  private cola: Promise<void> = Promise.resolve();
  private enVuelo = 0;
  private oyentes = new Set<() => void>();
  revision: number;

  constructor(revision: number) {
    this.revision = revision;
  }

  /** Avisos para que la UI se re-renderice (useSyncExternalStore). */
  suscribir(f: () => void): () => void {
    this.oyentes.add(f);
    return () => this.oyentes.delete(f);
  }
  private avisar() {
    for (const f of this.oyentes) f();
  }

  /** Estado agregado, para habilitar o no "Confirmar y publicar". */
  estado(): { invalidas: number; sucias: number; guardando: boolean } {
    return { invalidas: this.invalidas.size, sucias: this.sucias.size, guardando: this.enVuelo > 0 };
  }
  esInvalida(clave: string): boolean {
    return this.invalidas.has(clave);
  }

  /** El agente escribió en la celda (todavía sin salir de ella). */
  tocar(clave: string) {
    if (!this.sucias.has(clave)) {
      this.sucias.add(clave);
      this.avisar();
    }
  }

  /**
   * El agente salió de la celda. SÍNCRONO hasta encolar el guardado: así un
   * `blur()` justo antes de publicar ya dejó su guardado en la cola cuando
   * `prepararPublicacion` empieza a esperar.
   */
  confirmar(clave: string, lectura: Lectura, guardar: Guardar): Promise<void> {
    if (!lectura.ok) {
      this.invalidas.add(clave);
      this.avisar();
      return Promise.resolve();
    }
    if (!lectura.cambio) {
      this.invalidas.delete(clave);
      this.sucias.delete(clave);
      this.avisar();
      return Promise.resolve();
    }
    this.enVuelo++;
    this.avisar();
    const paso = this.cola.then(async () => {
      try {
        this.revision = await guardar(lectura.valor, this.revision);
        this.invalidas.delete(clave);
        this.sucias.delete(clave);
      } catch {
        // El servidor rechazó (tipo inválido, revisión cambiada…): la celda
        // queda inválida y bloquea la publicación hasta que se corrija.
        this.invalidas.add(clave);
      } finally {
        this.enVuelo--;
        this.avisar();
      }
    });
    this.cola = paso;
    return paso;
  }

  /**
   * Revisión vigente del servidor (después de una relectura, por ejemplo). Sólo
   * se adopta en reposo: con guardados en vuelo, la última palabra la tiene la
   * cola.
   */
  sincronizar(revisionServidor: number) {
    if (this.enVuelo === 0 && this.sucias.size === 0) this.revision = revisionServidor;
  }

  /** Espera la cola y decide si se puede publicar, y con qué revisión. */
  async prepararPublicacion(): Promise<{ ok: true; revision: number } | { ok: false; motivo: string }> {
    await this.cola;
    if (this.invalidas.size > 0) {
      const n = this.invalidas.size;
      return { ok: false, motivo: `Hay ${n} ${n === 1 ? "celda con un valor que no se pudo guardar" : "celdas con valores que no se pudieron guardar"}. Corregilas antes de publicar.` };
    }
    if (this.sucias.size > 0) {
      return { ok: false, motivo: "Hay cambios sin confirmar. Salí de la celda que estás editando y volvé a intentar." };
    }
    return { ok: true, revision: this.revision };
  }
}
