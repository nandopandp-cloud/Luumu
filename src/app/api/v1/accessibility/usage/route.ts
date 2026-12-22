import { z } from "zod";
import { resolveKey } from "@/lib/api/keys";
import { sdkSendAllowed } from "@/lib/api/ratelimit";
import { allowedOrigin, jsonCors, preflight } from "@/lib/api/cors";
import { getAccessibilityAuth } from "@/lib/db/accessibility";
import { insertUsage, isUsageTableMissing } from "@/lib/db/accessibility-usage";
import { USAGE_BATCH_MAX, isUsageEvent } from "@/lib/accessibility/usage";
import { normalizeHost } from "@/lib/platform/hosts";

export const dynamic = "force-dynamic";

export function OPTIONS(req: Request) {
  return preflight(req.headers.get("origin"));
}

const schema = z.object({
  key: z.string().max(100),
  host: z.string().max(253).nullish(),
  // identificação do estudante (ID/e-mail do identify) ou o código anônimo do aparelho: vira sha256 antes de gravar
  v: z.string().min(6).max(200),
  events: z.array(z.object({ k: z.string().max(16), f: z.string().max(40).nullish() })).min(1).max(USAGE_BATCH_MAX),
});

/**
 * POST /api/v1/accessibility/usage
 * Uso do plugin para a aba Relatórios (lib/accessibility/usage.ts): o SDK junta os eventos e
 * envia em lote. Só contagens; o estudante vira um código embaralhado. Não exige identificação
 * (estudantes anônimos também contam) e nunca devolve dados. Sem a migração 0052, aceita e
 * descarta — a coleta não pode atrapalhar a página do cliente.
 */
export async function POST(req: Request) {
  const origin = req.headers.get("origin");
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonCors({ error: "JSON inválido." }, { status: 400, origin });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return jsonCors({ error: "Payload inválido." }, { status: 422, origin });
  const d = parsed.data;

  const resolved = await resolveKey(d.key);
  if (!resolved) return jsonCors({ error: "SDK key inválida." }, { status: 401, origin });
  const allowOrigin = allowedOrigin(origin, resolved.domains);
  if (origin && allowOrigin === null) return jsonCors({ error: "Origem não autorizada." }, { status: 403, origin: null });

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "0.0.0.0";
  // escolas saem por um IP só: o limite principal é por estudante
  if (!(await sdkSendAllowed("a11y-usage", ip, d.key, d.v, 30))) {
    return jsonCors({ error: "Muitas requisições." }, { status: 429, origin: allowOrigin });
  }

  const auth = await getAccessibilityAuth(resolved.projectId).catch(() => null);
  if (!auth?.enabled) return jsonCors({ ok: true, stored: 0 }, { status: 202, origin: allowOrigin });

  const events = d.events.filter((e) => isUsageEvent({ k: e.k, f: e.f ?? undefined })).map((e) => ({ k: e.k, f: e.f ?? undefined }) as Parameters<typeof insertUsage>[3][number]);
  try {
    await insertUsage(resolved.projectId, normalizeHost(d.host), d.v, events);
  } catch (err) {
    if (!isUsageTableMissing(err)) console.error("[accessibility/usage] falha ao gravar:", err);
    return jsonCors({ ok: true, stored: 0 }, { status: 202, origin: allowOrigin });
  }
  return jsonCors({ ok: true, stored: events.length }, { status: 202, origin: allowOrigin });
}
