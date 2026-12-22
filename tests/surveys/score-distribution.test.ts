import { test } from "node:test";
import assert from "node:assert/strict";
import { predominantBasis, scoreDistribution, type ScoreGroup } from "@/lib/surveys/scoring";

const s15 = { min: 1, max: 5 };
const s010 = { min: 0, max: 10 };
const g = (surveyId: string, methodology: ScoreGroup["methodology"], scale: ScoreGroup["scale"], scores: number[]): ScoreGroup => ({
  surveyId,
  methodology,
  scale,
  scores,
});

test("distribuição na escala da metodologia: CSAT 1–5 tem 5 barras, mesmo com NPS 0–10 sem resposta no projeto", () => {
  // o NPS em rascunho não tem respostas, então nem vira grupo: a base é o CSAT
  const groups = [g("c1", "csat", s15, [5, 5, 4, 3, 1]), g("c2", "csat", s15, [5, 4, 4])];
  const basis = predominantBasis(groups)!;
  const { buckets, total } = scoreDistribution(groups, basis);
  assert.deepEqual(buckets.map((b) => b.label), ["5", "4", "3", "2", "1"]);
  assert.equal(total, 8);
  assert.deepEqual(buckets.map((b) => b.value), [38, 38, 13, 0, 13]);
});

test("NPS 0–10: 11 barras e só as respostas do NPS", () => {
  const groups = [g("n1", "nps", s010, [10, 9, 0, 7, 10]), g("c1", "csat", s15, [5])];
  const basis = predominantBasis(groups)!;
  assert.equal(basis.methodology, "nps");
  const { buckets, total } = scoreDistribution(groups, basis);
  assert.equal(buckets.length, 11);
  assert.equal(total, 5);
  assert.equal(buckets[0].label, "10");
  assert.equal(buckets[0].value, 40);
});

test("CSAT com escalas diferentes: base na escala de mais respostas; a outra fica fora das barras", () => {
  const s17 = { min: 1, max: 7 };
  const groups = [g("x", "csat", s17, [7, 6]), g("y", "csat", s15, [5, 4, 3]), g("z", "csat", s15, [5])];
  const basis = predominantBasis(groups)!;
  assert.deepEqual(basis.scale, s15);
  const { buckets, total } = scoreDistribution(groups, basis);
  assert.equal(buckets.length, 5);
  assert.equal(total, 4);
});

test("sem resposta: barras vazias na escala informada", () => {
  const { buckets, total } = scoreDistribution([], { methodology: "generic", scale: s15 });
  assert.equal(total, 0);
  assert.deepEqual(buckets.map((b) => b.value), [0, 0, 0, 0, 0]);
});
