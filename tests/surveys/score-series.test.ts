import { test } from "node:test";
import assert from "node:assert/strict";
import { buildScoreSeries, type SeriesRow } from "@/lib/surveys/score-series";

const csat = { surveyId: "csat", methodology: "csat" as const, scale: { min: 1, max: 5 } };
const at = (iso: string) => new Date(`${iso}T12:00:00Z`);

// Semana de 05/10 (segunda): CSAT 1–5 com notas 5, 4 e 2 (2 de 3 satisfeitos) e um NPS 0–10 com nota 3.
const rows: SeriesRow[] = [
  { surveyId: "csat", createdAt: at("2026-10-05"), score: 5, sentiment: "positivo" },
  { surveyId: "csat", createdAt: at("2026-10-06"), score: 4, sentiment: "positivo" },
  { surveyId: "csat", createdAt: at("2026-10-07"), score: 2, sentiment: "negativo" },
  { surveyId: "nps", createdAt: at("2026-10-08"), score: 3, sentiment: "neutro" },
];
const range = { dateFrom: at("2026-10-05"), dateTo: at("2026-10-18") };

test("CSAT por semana usa a escala da pesquisa principal (1–5), não a maior do projeto: não fica 0%", () => {
  const [w1, w2] = buildScoreSeries(rows, csat, "week", range);
  assert.equal(w1.key, "2026-10-05");
  assert.equal(w1.score, 67); // 4 e 5 contam como satisfeitos; a nota 3 do NPS não entra
  assert.equal(w2.score, null); // semana sem resposta fica vazia, não zero
});

test("sentimento e total da série seguem contando todas as pesquisas do recorte", () => {
  const [w1] = buildScoreSeries(rows, csat, "week", range);
  assert.equal(w1.total, 4);
  assert.equal(w1.positivePct, 50);
});

test("série diária: cada dia tem a nota só da pesquisa principal", () => {
  const days = buildScoreSeries(rows, csat, "day", range);
  assert.equal(days[0].score, 100);
  assert.equal(days[2].score, 0);
  assert.equal(days[3].score, null); // só resposta do NPS nesse dia
  assert.equal(days[3].total, 1);
});

test("sem nota principal, a série ainda traz sentimento e total", () => {
  const [w1] = buildScoreSeries(rows, null, "week", range);
  assert.equal(w1.score, null);
  assert.equal(w1.total, 4);
});
