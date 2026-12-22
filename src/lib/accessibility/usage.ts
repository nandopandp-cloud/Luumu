/*
  Uso do plugin de acessibilidade (aba Relatórios). Puro: o SDK decide o que contar e a rota
  /api/v1/accessibility/usage confere o que chega com as mesmas regras.

  Privacidade (LGPD): o uso de um recurso pode indicar uma deficiência. Por isso a Luumu só guarda
  contagens: o estudante vira um código embaralhado (sha256 do projeto + identificação), sem
  nome, ID ou e-mail em claro, e nada disso volta para o navegador nem aparece no painel.

  Tipos de evento:
   - seen:    o plugin estava disponível para o estudante (1× por dia e plataforma);
   - open:    o estudante abriu o painel ("acessos ao plugin");
   - feature: ligou um recurso (item = id do recurso);
   - profile: ligou um perfil rápido (item = id do perfil).
*/

import { ACTION_FEATURES, FEATURES, PROFILES, isActionFeature, type A11yPrefs, type FeatureId, type PrefKey, type ProfileId } from "./features";

export const USAGE_KINDS = ["seen", "open", "feature", "profile"] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

export interface UsageEvent {
  k: UsageKind;
  /** recurso ou perfil (só em feature/profile) */
  f?: string;
}

/** Máximo de eventos por envio do SDK (a rota recusa acima disso). */
export const USAGE_BATCH_MAX = 40;

const FEATURE_SET = new Set<string>(FEATURES.map((f) => f.id));
const PROFILE_SET = new Set<string>(PROFILES.map((p) => p.id));

/** O evento é válido? (tipo conhecido; recurso/perfil existente quando o tipo pede um) */
export function isUsageEvent(e: { k: string; f?: string | null }): e is UsageEvent {
  if (!(USAGE_KINDS as readonly string[]).includes(e.k)) return false;
  if (e.k === "feature") return !!e.f && FEATURE_SET.has(e.f);
  if (e.k === "profile") return !!e.f && PROFILE_SET.has(e.f);
  return e.f == null || e.f === "";
}

/** O recurso está ligado nestas preferências? (chave true, modo diferente de "off", texto acima de 100%) */
export function featureOn(prefs: A11yPrefs, id: PrefKey): boolean {
  const v = prefs[id];
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v > 0;
  return v !== "off";
}

/**
 * Recursos e perfis que uma mudança LIGOU (desligar não conta como uso). Um perfil liga vários
 * recursos de uma vez: o perfil conta, e cada recurso que ele ligou também.
 * Recursos de ação (leitura sem distrações, estrutura, rosto) não viram preferência: o widget
 * conta esses na hora em que o estudante os abre.
 */
export function activations(before: A11yPrefs, after: A11yPrefs): UsageEvent[] {
  const out: UsageEvent[] = [];
  for (const f of FEATURES) {
    if (isActionFeature(f.id)) continue;
    const id = f.id as PrefKey;
    if (!featureOn(before, id) && featureOn(after, id)) out.push({ k: "feature", f: id });
  }
  for (const p of after.profiles) if (!before.profiles.includes(p)) out.push({ k: "profile", f: p });
  return out;
}

export type ActionUsage = (typeof ACTION_FEATURES)[number];
export type UsageItem = FeatureId | ProfileId;
