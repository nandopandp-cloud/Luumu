import { combineScores, type ScoreBasis, type ScoreGroup } from "./scoring";

/*
  Série "Evolução da nota" (Dashboard e Insights), em código puro para poder ser testada.
  A nota de cada balde é calculada como a nota principal do cartão: com as pesquisas da
  metodologia predominante, cada resposta lida na escala da SUA pesquisa.
  - Antes usava a maior escala do projeto: num CSAT 1–5 com um NPS 0–10 ao lado, "satisfeito"
    virava nota ≥ 8 e o gráfico ficava em 0%.
  - Depois usou só a pesquisa com mais respostas: num CSAT recorrente (uma pesquisa por
    semana) o gráfico tinha um ponto só.
*/

export type Granularity = "week" | "day";

export interface ScorePoint {
  key: string; // início do balde (YYYY-MM-DD)
  label: string; // "28/09"
  score: number | null; // na metodologia da nota principal (CSAT %, NPS, CES...)
  positivePct: number | null;
  total: number;
}

export interface SeriesRow {
  surveyId: string;
  createdAt: Date;
  score: number | null;
  sentiment: string | null;
}

/** De quais pesquisas sai a nota da série (com metodologia e escala de cada uma) e a base comum. */
export interface SeriesScoreSource {
  basis: ScoreBasis;
  sources: Pick<ScoreGroup, "surveyId" | "methodology" | "scale">[];
}

export function bucketOf(d: Date, g: Granularity): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  if (g === "week") t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); // segunda-feira
  return t.toISOString().slice(0, 10);
}

/**
 * Baldes contínuos (os sem resposta entram vazios) do início do recorte até o fim: os últimos
 * 26 na semana, 90 no dia. Sentimento e total contam todas as pesquisas do recorte; a nota,
 * só as pesquisas de `source`.
 */
export function buildScoreSeries(
  rows: SeriesRow[],
  source: SeriesScoreSource | null,
  g: Granularity,
  range: { dateFrom?: Date; dateTo?: Date; now?: Date }
): ScorePoint[] {
  const bySurvey = new Map((source?.sources ?? []).map((s) => [s.surveyId, s]));
  const buckets = new Map<string, { scores: Map<string, number[]>; positive: number; total: number }>();
  for (const r of rows) {
    const k = bucketOf(r.createdAt, g);
    const b = buckets.get(k) ?? { scores: new Map(), positive: 0, total: 0 };
    b.total++;
    if (r.score != null && bySurvey.has(r.surveyId)) {
      const list = b.scores.get(r.surveyId);
      if (list) list.push(r.score);
      else b.scores.set(r.surveyId, [r.score]);
    }
    if (r.sentiment === "positivo") b.positive++;
    buckets.set(k, b);
  }
  const keys = Array.from(buckets.keys()).sort();
  const end = range.dateTo ?? range.now ?? new Date();
  const startKey = range.dateFrom ? bucketOf(range.dateFrom, g) : keys[0];
  if (!startKey) return [];
  const out: ScorePoint[] = [];
  const step = g === "week" ? 7 : 1;
  for (let t = new Date(`${startKey}T00:00:00Z`); t <= end; t = new Date(t.getTime() + step * 86_400_000)) {
    const k = t.toISOString().slice(0, 10);
    const b = buckets.get(k);
    const groups: ScoreGroup[] = b ? Array.from(b.scores, ([surveyId, scores]) => ({ ...bySurvey.get(surveyId)!, scores })) : [];
    const score = groups.length && source ? combineScores(groups, source.basis).value : null;
    out.push({
      key: k,
      label: `${k.slice(8, 10)}/${k.slice(5, 7)}`,
      score: score ?? null,
      positivePct: b?.total ? Math.round((b.positive / b.total) * 100) : null,
      total: b?.total ?? 0,
    });
  }
  return out.slice(g === "week" ? -26 : -90);
}
