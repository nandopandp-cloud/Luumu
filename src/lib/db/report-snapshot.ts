import "server-only";
import { getStats, getMainScore, getScoreDistribution, getWordCloud, type Scope } from "./responses";
import { formatScore } from "@/lib/surveys/scoring";
import { periodToDateFrom, PERIOD_OPTIONS } from "@/lib/utils/period";
import type { WordCloudItem } from "@/lib/surveys/wordcloud";
import type { DistributionBucket } from "@/lib/surveys/scoring";

export type { DistributionBucket };

export interface ReportSnapshot {
  scopeName: string;
  periodLabel: string;
  total: number;
  positivePct: number;
  scoreLabel: string;
  scoreValue: string;
  scoreFormula: string | null;
  distribution: DistributionBucket[];
  wordCloud: WordCloudItem[];
}

/**
 * Monta o conjunto de indicadores de um relatório (mesmos números do painel), reaproveitado
 * pela página pública, pelo e-mail agendado e pelo cron. Uma única fonte de verdade.
 */
export async function buildReportSnapshot(opts: {
  projectId: string;
  surveyId?: string | null;
  surveyName?: string | null;
  period: string;
  /** Recorte explícito; quando informado, prevalece sobre `period` (usado pelos envios por tipo,
   *  em que a janela é a vigência da campanha e não "últimos N dias"). */
  dateFrom?: Date;
  dateTo?: Date;
  /** Rótulo do período já formatado; sem ele o rótulo vem de PERIOD_OPTIONS. */
  periodLabel?: string;
}): Promise<ReportSnapshot> {
  const explicitRange = opts.dateFrom !== undefined || opts.dateTo !== undefined;
  const scope: Scope = {
    projectId: opts.projectId,
    surveyId: opts.surveyId || undefined,
    dateFrom: explicitRange ? opts.dateFrom : periodToDateFrom(opts.period),
    dateTo: opts.dateTo,
  };

  const [stats, mainScore, distribution, wordCloud] = await Promise.all([
    getStats(scope),
    getMainScore(scope),
    getScoreDistribution(scope),
    getWordCloud(scope),
  ]);

  const periodLabel =
    opts.periodLabel ?? PERIOD_OPTIONS.find((p) => p.value === opts.period)?.label ?? "Todo o período";

  return {
    scopeName: opts.surveyName || (opts.surveyId ? "Pesquisa" : "Todas as pesquisas"),
    periodLabel,
    total: stats.total,
    positivePct: stats.positivePct,
    scoreLabel: mainScore?.label ?? "Score",
    scoreValue: mainScore ? formatScore(mainScore) : "—",
    scoreFormula: mainScore?.formula ?? null,
    distribution: distribution.buckets,
    wordCloud,
  };
}
