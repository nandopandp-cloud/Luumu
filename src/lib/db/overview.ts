import "server-only";
import { eq } from "drizzle-orm";
import { db } from "./client";
import { responses, surveys } from "@/lib/db/schema";
import { getMainScore, scopeWhere, type MainScore, type Scope } from "./responses";
import { getDailySeries, getViewCounts, type DailyPoint, type ViewCounts } from "./response-feed";
import type { ScoreResult } from "@/lib/surveys/scoring";
import { buildScoreSeries, type Granularity, type ScorePoint } from "@/lib/surveys/score-series";
import { fillDays } from "@/lib/utils/period";

/*
  Números dos cards de visão geral (Dashboard e Respostas): valores do recorte, os mesmos
  valores no período anterior de mesmo tamanho (para o comparativo) e as séries diárias já
  completas com zero (para o minigráfico ter linha mesmo em dias sem resposta).
*/

/** Recorte imediatamente anterior, do mesmo tamanho. null = sem início (todo o período). */
export function previousScope(scope: Scope): Scope | null {
  if (!scope.dateFrom) return null;
  const end = scope.dateTo ?? new Date();
  const span = end.getTime() - scope.dateFrom.getTime();
  return { ...scope, dateFrom: new Date(scope.dateFrom.getTime() - span), dateTo: new Date(scope.dateFrom.getTime() - 1) };
}

export interface Overview {
  counts: ViewCounts;
  prevCounts: ViewCounts | null;
  mainScore: MainScore | null;
  prevScore: ScoreResult | null;
  positivePct: number;
  prevPositivePct: number | null;
  daily: DailyPoint[];
}

export async function getOverview(scope: Scope): Promise<Overview> {
  const prev = previousScope(scope);
  const [counts, series, mainScore, prevCounts, prevScore] = await Promise.all([
    getViewCounts(scope),
    getDailySeries(scope),
    getMainScore(scope),
    prev ? getViewCounts(prev) : Promise.resolve(null),
    prev ? getMainScore(prev) : Promise.resolve(null),
  ]);
  const pct = (c: ViewCounts) => (c.all ? Math.round((c.positive / c.all) * 100) : 0);
  return {
    counts,
    prevCounts,
    mainScore,
    prevScore,
    positivePct: pct(counts),
    prevPositivePct: prevCounts?.all ? pct(prevCounts) : null,
    daily: fillDays(series, (date) => ({ date, total: 0, positive: 0, comments: 0, avgScore: null }), scope.dateFrom, scope.dateTo, 60),
  };
}

export type { Granularity, ScorePoint };

const MAX_ROWS = 20000;

/**
 * Evolução no tempo: a nota principal calculada POR BALDE na metodologia certa (CSAT = % de
 * notas altas, NPS = promotores - detratores...), não uma média crua, com a pesquisa e a escala
 * da nota principal (ver buildScoreSeries). Uma consulta, as duas granularidades.
 */
export async function getScoreSeries(scope: Scope, mainScore: MainScore | null): Promise<Record<Granularity, ScorePoint[]>> {
  const rows = await db
    .select({ surveyId: responses.surveyId, createdAt: responses.createdAt, score: responses.score, sentiment: responses.sentiment })
    .from(responses)
    .innerJoin(surveys, eq(responses.surveyId, surveys.id))
    .where(scopeWhere(scope))
    .limit(MAX_ROWS);
  const source = mainScore ? { surveyId: mainScore.surveyId, methodology: mainScore.methodology, scale: mainScore.scale } : null;
  const range = { dateFrom: scope.dateFrom, dateTo: scope.dateTo };
  return { week: buildScoreSeries(rows, source, "week", range), day: buildScoreSeries(rows, source, "day", range) };
}
