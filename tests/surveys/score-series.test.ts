import { test } from "node:test";
import assert from "node:assert/strict";
import { buildScoreSeries, type SeriesRow } from "@/lib/surveys/score-series";
import { combineScores, predominantBasis, type ScoreGroup } from "@/lib/surveys/scoring";

const s15 = { min: 1, max: 5 };
const csatBasis = { methodology: "csat" as const, scale: s15 };
const at = (iso: string) => new Date(`${iso}T12:00:00Z`);

// CSAT recorrente: uma pesquisa por semana (w1 na semana de 05/10, w2 na de 12/10), mais um NPS 0–10.
const source = {
  basis: csatBasis,
  sources: [
    { surveyId: "w1", methodology: "csat" as const, scale: s15 },
    { surveyId: "w2", methodology: "csat" as const, scale: s15 },
  ],
};
const rows: SeriesRow[] = [
  { surveyId: "w1", createdAt: at("2026-10-05"), score: 5, sentiment: "positivo" },
  { surveyId: "w1", createdAt: at("2026-10-06"), score: 4, sentiment: "positivo" },
  { surveyId: "w1", createdAt: at("2026-10-07"), score: 2, sentiment: "negativo" },
  { surveyId: "nps", createdAt: at("2026-10-08"), score: 3, sentiment: "neutro" },
  { surveyId: "w2", createdAt: at("2026-10-13"), score: 5, sentiment: "positivo" },
  { surveyId: "w2", createdAt: at("2026-10-14"), score: 1, sentiment: "negativo" },
];
const range = { dateFrom: at("2026-10-05"), dateTo: at("2026-10-25") };

test("CSAT recorrente (uma pesquisa por semana): cada semana tem a sua nota, não um ponto só", () => {
  const [a, b, c] = buildScoreSeries(rows, source, "week", range);
  assert.equal(a.score, 67); // 4 e 5 de 1–5 são satisfeitos; a nota 3 do NPS não entra
  assert.equal(b.score, 50);
  assert.equal(c.score, null); // semana sem resposta fica vazia, não zero
});

test("CSAT na escala de cada pesquisa: 1–5 não vira 0% por causa de um NPS 0–10 ao lado", () => {
  const [a] = buildScoreSeries(rows, source, "week", range);
  assert.notEqual(a.score, 0);
});

test("sentimento e total da série seguem contando todas as pesquisas do recorte", () => {
  const [a] = buildScoreSeries(rows, source, "week", range);
  assert.equal(a.total, 4);
  assert.equal(a.positivePct, 50);
});

test("série diária: só as pesquisas da nota entram no valor", () => {
  const days = buildScoreSeries(rows, source, "day", range);
  assert.equal(days[0].score, 100);
  assert.equal(days[2].score, 0);
  assert.equal(days[3].score, null); // só resposta do NPS nesse dia
  assert.equal(days[3].total, 1);
});

test("sem nota principal, a série ainda traz sentimento e total", () => {
  const [a] = buildScoreSeries(rows, null, "week", range);
  assert.equal(a.score, null);
  assert.equal(a.total, 4);
});

const g = (surveyId: string, methodology: ScoreGroup["methodology"], scale: { min: number; max: number }, scores: number[]): ScoreGroup => ({
  surveyId,
  methodology,
  scale,
  scores,
});

test("nota combinada: CSAT de várias pesquisas, cada uma no seu top-box", () => {
  // 1–5: satisfeito ≥ 4 (2 de 3); 0–10: satisfeito ≥ 8 (1 de 2) → 3 de 5 = 60%
  const r = combineScores([g("a", "csat", s15, [5, 4, 2]), g("b", "csat", { min: 0, max: 10 }, [9, 5])], csatBasis);
  assert.equal(r.value, 60);
  assert.equal(r.label, "CSAT");
  assert.deepEqual(r.range, { min: 0, max: 100 });
});

test("nota combinada deixa de fora outra metodologia e CES de outra escala", () => {
  assert.equal(combineScores([g("a", "csat", s15, [5]), g("n", "nps", { min: 0, max: 10 }, [0, 0])], csatBasis).value, 100);
  const ces = { methodology: "ces" as const, scale: { min: 1, max: 7 } };
  assert.equal(combineScores([g("a", "ces", { min: 1, max: 7 }, [2, 4]), g("b", "ces", s15, [5])], ces).value, 3);
});

test("metodologia predominante soma as respostas das pesquisas recorrentes", () => {
  // um NPS com 30 respostas perde para 4 CSATs semanais de 10
  const groups = [g("n", "nps", { min: 0, max: 10 }, Array(30).fill(9)), ...["a", "b", "c", "d"].map((id) => g(id, "csat", s15, Array(10).fill(5)))];
  assert.equal(predominantBasis(groups)?.methodology, "csat");
  assert.equal(predominantBasis([]), null);
});
