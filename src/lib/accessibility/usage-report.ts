/*
  Relatório de uso do plugin (aba Relatórios do módulo Acessibilidade). Puro: lib/db/accessibility-usage.ts
  traz as contagens do banco e esta função monta o que a tela mostra — variações, médias, adoção
  semana a semana e por plataforma. Definições:
   - estudantes alcançados: tiveram o plugin disponível (qualquer evento) no período;
   - estudantes com uso: abriram o painel ou ligaram um recurso;
   - adoção: estudantes com uso ÷ estudantes alcançados;
   - acessos: aberturas do painel.
*/

import { FEATURES } from "./features";

export interface UsageTotals {
  reached: number;
  users: number;
  opens: number;
  /** recursos diferentes ligados */
  features: number;
}

export interface UsageRaw {
  current: UsageTotals;
  /** período anterior de mesmo tamanho (null = sem comparação) */
  previous: UsageTotals | null;
  byFeature: { item: string; n: number }[];
  /** semanas (segunda-feira, YYYY-MM-DD) com alcance e uso */
  weeks: { week: string; reached: number; users: number }[];
  byHost: { host: string; cur: UsageTotals; prev: UsageTotals | null }[];
}

export interface UsageReport {
  empty: boolean;
  students: { value: number; delta: number | null; reached: number; reachedPct: number | null };
  opens: { value: number; delta: number | null; perStudent: number | null };
  features: { value: number; active: number; allUsed: boolean };
  breakdown: { id: string; label: string; n: number; pct: number }[];
  breakdownTotal: number;
  adoption: { key: string; label: string; pct: number | null; users: number; reached: number }[];
  adoptionPct: number | null;
  hosts: { host: string; users: number; opens: number; features: number; adoption: number | null; deltaPp: number | null }[];
}

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const LABEL = new Map(FEATURES.map((f) => [f.id as string, f.label]));

/** Variação % em relação ao período anterior; null sem base (anterior zerado ou ausente). */
export function pctChange(cur: number, prev: number | null | undefined): number | null {
  if (prev == null || prev === 0) return null;
  return Math.round(((cur - prev) / prev) * 100);
}

const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : null);

/** Segunda-feira (UTC) da semana de `d`, como YYYY-MM-DD. */
export function weekKey(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}

/** "2026-10-19" → "19 out" */
export function weekLabel(key: string): string {
  return `${Number(key.slice(8, 10))} ${MONTHS[Number(key.slice(5, 7)) - 1]}`;
}

export function buildUsageReport(raw: UsageRaw, opts: { from: Date; to: Date; activeFeatures: string[] }): UsageReport {
  const { current: c, previous: p } = raw;

  // recurso que saiu do catálogo não entra nem na lista nem no total (o % fecharia abaixo de 100)
  const known = raw.byFeature.filter((r) => LABEL.has(r.item) && r.n > 0);
  const breakdownTotal = known.reduce((n, r) => n + r.n, 0);
  const breakdown = known
    .map((r) => ({ id: r.item, label: LABEL.get(r.item)!, n: r.n, pct: breakdownTotal ? Math.round((r.n / breakdownTotal) * 1000) / 10 : 0 }))
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, "pt-BR"));

  // semanas contínuas do início ao fim do período (semana sem dado fica vazia, não 0%)
  const byWeek = new Map(raw.weeks.map((w) => [w.week, w]));
  const adoption: UsageReport["adoption"] = [];
  for (let t = new Date(`${weekKey(opts.from)}T00:00:00Z`); t <= opts.to; t = new Date(t.getTime() + 7 * 86_400_000)) {
    const key = t.toISOString().slice(0, 10);
    const w = byWeek.get(key);
    adoption.push({ key, label: weekLabel(key), pct: w ? ratio(w.users, w.reached) : null, users: w?.users ?? 0, reached: w?.reached ?? 0 });
  }

  const usedIds = new Set(breakdown.map((b) => b.id));
  const active = opts.activeFeatures.length;

  return {
    empty: c.reached === 0 && c.opens === 0 && breakdownTotal === 0,
    students: { value: c.users, delta: pctChange(c.users, p?.users), reached: c.reached, reachedPct: ratio(c.users, c.reached) },
    opens: { value: c.opens, delta: pctChange(c.opens, p?.opens), perStudent: c.users ? Math.round((c.opens / c.users) * 10) / 10 : null },
    features: { value: c.features, active, allUsed: active > 0 && opts.activeFeatures.every((id) => usedIds.has(id)) },
    breakdown,
    breakdownTotal,
    adoption,
    adoptionPct: ratio(c.users, c.reached),
    hosts: raw.byHost
      .map((h) => {
        const adoptionNow = ratio(h.cur.users, h.cur.reached);
        const adoptionBefore = h.prev ? ratio(h.prev.users, h.prev.reached) : null;
        return {
          host: h.host || "Sem plataforma identificada",
          users: h.cur.users,
          opens: h.cur.opens,
          features: h.cur.features,
          adoption: adoptionNow,
          deltaPp: adoptionNow != null && adoptionBefore != null ? adoptionNow - adoptionBefore : null,
        };
      })
      .sort((a, b) => b.users - a.users || b.opens - a.opens),
  };
}

/** CSV do relatório (Excel em pt-BR: separador ";" e BOM). */
export function usageReportCsv(r: UsageReport, meta: { period: string; host: string }): string {
  // número com vírgula decimal: o Excel em português lê "4.6" como texto (ou data)
  const q = (v: string | number | null) => {
    const s = v == null ? "" : typeof v === "number" ? String(v).replace(".", ",") : v;
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows: (string | number | null)[][] = [
    ["Relatório de acessibilidade"],
    ["Período", meta.period],
    ["Plataforma", meta.host],
    [],
    ["Indicador", "Valor"],
    ["Estudantes com uso", r.students.value],
    ["Estudantes alcançados", r.students.reached],
    ["Adoção (%)", r.adoptionPct],
    ["Acessos ao plugin", r.opens.value],
    ["Acessos por estudante", r.opens.perStudent],
    ["Recursos utilizados", r.features.value],
    [],
    ["Recurso", "Ativações", "% do total"],
    ...r.breakdown.map((b) => [b.label, b.n, b.pct]),
    [],
    ["Semana", "Estudantes com uso", "Estudantes alcançados", "Adoção (%)"],
    ...r.adoption.map((a) => [a.key, a.users, a.reached, a.pct]),
    [],
    ["Plataforma", "Estudantes com uso", "Acessos", "Recursos utilizados", "Adoção (%)", "Variação (p.p.)"],
    ...r.hosts.map((h) => [h.host, h.users, h.opens, h.features, h.adoption, h.deltaPp]),
  ];
  return "﻿" + rows.map((row) => row.map(q).join(";")).join("\n");
}
