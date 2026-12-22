import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "./client";
import { accessibilityUsage } from "@/lib/db/schema";
import type { UsageEvent } from "@/lib/accessibility/usage";
import type { UsageRaw, UsageTotals } from "@/lib/accessibility/usage-report";

/*
  Uso do plugin de acessibilidade (tabela accessibility_usage, migração 0052). Regras do que se
  conta em lib/accessibility/usage.ts; montagem do relatório em lib/accessibility/usage-report.ts.
*/

/** Código do estudante na tabela: sha256 do projeto + identificação. Não dá para voltar ao ID. */
export function visitorCode(projectId: string, raw: string): string {
  return createHash("sha256").update(`${projectId}:${raw.trim().toLowerCase()}`).digest("hex").slice(0, 32);
}

/** Erro de banco sem a tabela (migração 0052 não aplicada). O Drizzle embrulha o erro do driver em `cause`. */
export function isUsageTableMissing(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && depth < 5; depth++) {
    const code = (e as { code?: unknown }).code;
    const msg = e instanceof Error ? e.message : String(e);
    if (code === "42P01" || /relation "?accessibility_usage"? does not exist/i.test(msg)) return true;
    e = e instanceof Error ? (e as { cause?: unknown }).cause : undefined;
  }
  return false;
}

export async function insertUsage(projectId: string, host: string, visitorRaw: string, events: UsageEvent[]) {
  if (!events.length) return;
  const visitor = visitorCode(projectId, visitorRaw);
  await db.insert(accessibilityUsage).values(events.map((e) => ({ projectId, host, visitor, kind: e.k, item: e.f ?? null })));
}

type Row = Record<string, unknown>;
const rowsOf = (r: unknown) => (r as { rows: Row[] }).rows;
const num = (v: unknown) => Number(v ?? 0);
const totals = (r: Row): UsageTotals => ({ reached: num(r.reached), users: num(r.users), opens: num(r.opens), features: num(r.features) });

/**
 * Contagens do período [from, to] e do período anterior de mesmo tamanho, opcionalmente de uma
 * plataforma. Três consultas: totais (geral e por plataforma, nos dois períodos), recursos e semanas.
 */
export async function getUsageRaw(projectId: string, opts: { from: Date; to: Date; host?: string }): Promise<UsageRaw> {
  const { from, to } = opts;
  const prevFrom = new Date(from.getTime() - (to.getTime() - from.getTime()));
  const hostWhere = opts.host ? sql` and host = ${opts.host}` : sql``;
  const base = sql`project_id = ${projectId}${hostWhere}`;

  const [tot, feats, weeks] = await Promise.all([
    db.execute(sql`
      with u as (
        select case when created_at >= ${from} then 'cur' else 'prev' end as period, host, visitor, kind, item
        from accessibility_usage
        where ${base} and created_at >= ${prevFrom} and created_at <= ${to}
      )
      select period, host, grouping(host) as all_hosts,
        count(distinct visitor) as reached,
        count(distinct visitor) filter (where kind <> 'seen') as users,
        count(*) filter (where kind = 'open') as opens,
        count(distinct item) filter (where kind = 'feature') as features
      from u
      group by grouping sets ((period, host), (period))`),
    db.execute(sql`
      select item, count(*) as n from accessibility_usage
      where ${base} and kind = 'feature' and created_at >= ${from} and created_at <= ${to}
      group by item`),
    db.execute(sql`
      select to_char(date_trunc('week', created_at at time zone 'UTC'), 'YYYY-MM-DD') as week,
        count(distinct visitor) as reached,
        count(distinct visitor) filter (where kind <> 'seen') as users
      from accessibility_usage
      where ${base} and created_at >= ${from} and created_at <= ${to}
      group by 1`),
  ]);

  const t = rowsOf(tot);
  const overall = (period: string) => t.find((r) => r.period === period && num(r.all_hosts) === 1);
  const cur = overall("cur");
  const prev = overall("prev");
  const hostRows = t.filter((r) => num(r.all_hosts) === 0);
  const hosts = [...new Set(hostRows.filter((r) => r.period === "cur").map((r) => String(r.host ?? "")))];

  return {
    current: cur ? totals(cur) : { reached: 0, users: 0, opens: 0, features: 0 },
    previous: prev ? totals(prev) : null,
    byFeature: rowsOf(feats).map((r) => ({ item: String(r.item), n: num(r.n) })),
    weeks: rowsOf(weeks).map((r) => ({ week: String(r.week), reached: num(r.reached), users: num(r.users) })),
    byHost: hosts.map((host) => {
      const c = hostRows.find((r) => r.period === "cur" && String(r.host ?? "") === host)!;
      const p = hostRows.find((r) => r.period === "prev" && String(r.host ?? "") === host);
      return { host, cur: totals(c), prev: p ? totals(p) : null };
    }),
  };
}
