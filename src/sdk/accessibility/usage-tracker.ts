/*
  Coleta de uso do plugin (aba Relatórios do painel). Junta os eventos e envia em lote para
  /accessibility/usage: no máximo a cada 15 s, e ao sair da página (keepalive). Regras do que
  conta em lib/accessibility/usage.ts.

  Quem é o estudante: a identificação do identify (ID/e-mail), ou um código aleatório do aparelho
  para quem não está identificado. O servidor embaralha (sha256) antes de gravar.
*/
import { USAGE_BATCH_MAX, type UsageEvent } from "../../lib/accessibility/usage";

const SIMPLE_CONTENT_TYPE = "text/plain;charset=UTF-8";
const FLUSH_MS = 15_000;

export interface UsageTracker {
  track(e: UsageEvent): void;
  /** o plugin estava disponível: conta 1× por dia, por estudante e plataforma */
  seen(): void;
  flush(keepalive?: boolean): void;
  destroy(): void;
}

export function createUsageTracker(o: {
  api: string;
  key: string;
  host: string;
  /** identificação do estudante (minúscula) ou null para anônimo */
  owner: () => string | null;
  /** false = não coleta (prévia do painel) */
  active: () => boolean;
  get: (k: string) => string | null;
  set: (k: string, v: string) => void;
}): UsageTracker {
  let queue: UsageEvent[] = [];
  let queueOwner: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function visitor(): string {
    const owner = o.owner();
    if (owner) return `u:${owner}`;
    const k = `luumu_a11y_vid_${o.key}`;
    let id = o.get(k);
    if (!id) {
      id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
      o.set(k, id);
    }
    return `a:${id}`;
  }

  function flush(keepalive = false) {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!queue.length || !queueOwner) return;
    const v = queueOwner;
    const events = queue.slice(0, USAGE_BATCH_MAX);
    queue = queue.slice(USAGE_BATCH_MAX);
    queueOwner = queue.length ? queueOwner : null;
    try {
      void fetch(`${o.api}/accessibility/usage`, {
        method: "POST",
        headers: { "Content-Type": SIMPLE_CONTENT_TYPE },
        body: JSON.stringify({ key: o.key, host: o.host, v, events }),
        keepalive,
      }).catch(() => {});
    } catch {}
    if (queue.length) timer = setTimeout(() => flush(), FLUSH_MS);
  }

  function track(e: UsageEvent) {
    if (!o.active()) return;
    const v = visitor();
    // trocou de estudante (identify/reset): o lote anterior sai antes, com o código dele
    if (queueOwner && queueOwner !== v) flush();
    queueOwner = v;
    queue.push(e);
    if (queue.length >= USAGE_BATCH_MAX) return flush();
    if (!timer) timer = setTimeout(() => flush(), FLUSH_MS);
  }

  function seen() {
    if (!o.active()) return;
    const day = new Date().toISOString().slice(0, 10);
    const k = `luumu_a11y_seen_${o.key}:${visitor()}`;
    if (o.get(k) === day) return;
    o.set(k, day);
    track({ k: "seen" });
  }

  return {
    track,
    seen,
    flush,
    destroy() {
      flush(true);
    },
  };
}
