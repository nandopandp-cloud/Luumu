import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveTypeScope, surveyTypesOf, surveysOfType } from "@/lib/surveys/type-filter";
import { surveyTypeLabel } from "@/lib/surveys/templates";

const surveys = [
  { id: "a", name: "CSAT checkout", type: "CSAT" },
  { id: "b", name: "SUS app", type: "SUS" },
  { id: "c", name: "CSAT suporte", type: "CSAT" },
];
const typeOf = (id: string) => surveys.find((s) => s.id === id)?.type;

test("tipos do filtro: os do projeto, sem repetir e em ordem", () => {
  assert.deepEqual(surveyTypesOf(surveys), ["CSAT", "SUS"]);
});

test("com um tipo escolhido, a lista de pesquisas mostra só as dele", () => {
  assert.deepEqual(surveysOfType(surveys, "CSAT").map((s) => s.id), ["a", "c"]);
  assert.equal(surveysOfType(surveys, "").length, 3);
});

test("tipo escolhido + todas as pesquisas: recorte por tipo", () => {
  const r = resolveTypeScope({ typeParam: "CSAT", types: ["CSAT", "SUS"], surveyId: undefined, defaultSurveyId: "all", typeOf });
  assert.deepEqual(r, { surveyType: "CSAT", surveyId: undefined, defaultSurveyId: "all" });
});

test("pesquisa de outro tipo vira 'todas do tipo' em vez de um dashboard vazio", () => {
  const r = resolveTypeScope({ typeParam: "CSAT", types: ["CSAT", "SUS"], surveyId: "b", defaultSurveyId: "b", typeOf });
  assert.deepEqual(r, { surveyType: "CSAT", surveyId: undefined, defaultSurveyId: "all" });
});

test("pesquisa do mesmo tipo continua escolhida", () => {
  const r = resolveTypeScope({ typeParam: "CSAT", types: ["CSAT", "SUS"], surveyId: "c", defaultSurveyId: "c", typeOf });
  assert.deepEqual(r, { surveyType: "CSAT", surveyId: "c", defaultSurveyId: "c" });
});

test("?type= desconhecido é ignorado", () => {
  const r = resolveTypeScope({ typeParam: "XYZ", types: ["CSAT", "SUS"], surveyId: "b", defaultSurveyId: "b", typeOf });
  assert.deepEqual(r, { surveyType: undefined, surveyId: "b", defaultSurveyId: "b" });
});

test("rótulo do tipo vem do template", () => {
  assert.equal(surveyTypeLabel("PMF"), "Product-Market Fit");
  assert.equal(surveyTypeLabel("CSAT"), "CSAT");
  assert.equal(surveyTypeLabel("Outro"), "Outro");
});
