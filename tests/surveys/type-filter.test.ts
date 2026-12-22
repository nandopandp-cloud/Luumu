import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultSurveyType, resolveTypeScope, surveyTypesOf, surveysOfType } from "@/lib/surveys/type-filter";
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
  const r = resolveTypeScope({ typeParam: "CSAT", types: ["CSAT", "SUS"], surveyId: undefined, defaultSurveyId: "all", defaultType: "SUS", typeOf });
  assert.deepEqual(r, { surveyType: "CSAT", surveyId: undefined, defaultSurveyId: "all" });
});

test("pesquisa de outro tipo vira 'todas do tipo' em vez de um dashboard vazio", () => {
  const r = resolveTypeScope({ typeParam: "CSAT", types: ["CSAT", "SUS"], surveyId: "b", defaultSurveyId: "b", defaultType: "CSAT", typeOf });
  assert.deepEqual(r, { surveyType: "CSAT", surveyId: undefined, defaultSurveyId: "all" });
});

test("pesquisa do mesmo tipo continua escolhida", () => {
  const r = resolveTypeScope({ typeParam: "CSAT", types: ["CSAT", "SUS"], surveyId: "c", defaultSurveyId: "c", defaultType: "SUS", typeOf });
  assert.deepEqual(r, { surveyType: "CSAT", surveyId: "c", defaultSurveyId: "c" });
});

test("?type= desconhecido é ignorado: vale o tipo da pesquisa escolhida", () => {
  const r = resolveTypeScope({ typeParam: "XYZ", types: ["CSAT", "SUS"], surveyId: "b", defaultSurveyId: "b", defaultType: "CSAT", typeOf });
  assert.deepEqual(r, { surveyType: "SUS", surveyId: "b", defaultSurveyId: "b" });
});

test("sem ?type= e sem pesquisa: abre no tipo padrão, nunca em 'todos os tipos'", () => {
  const r = resolveTypeScope({ typeParam: undefined, types: ["CSAT", "SUS"], surveyId: undefined, defaultSurveyId: "all", defaultType: "CSAT", typeOf });
  assert.deepEqual(r, { surveyType: "CSAT", surveyId: undefined, defaultSurveyId: "all" });
  const semPadrao = resolveTypeScope({ typeParam: "", types: ["CSAT", "SUS"], surveyId: undefined, defaultSurveyId: "all", defaultType: undefined, typeOf });
  assert.equal(semPadrao.surveyType, "CSAT");
});

test("projeto sem pesquisa: sem tipo", () => {
  const r = resolveTypeScope({ typeParam: undefined, types: [], surveyId: undefined, defaultSurveyId: undefined, defaultType: undefined, typeOf });
  assert.equal(r.surveyType, undefined);
});

test("tipo padrão: o de mais respostas; sem respostas, o da pesquisa mexida por último", () => {
  const lista = [
    { type: "NPS" }, // rascunho editado por último
    { type: "CSAT" },
    { type: "PMF" },
  ];
  assert.equal(defaultSurveyType(lista, { CSAT: 2286, PMF: 3 }), "CSAT");
  assert.equal(defaultSurveyType(lista, {}), "NPS");
  assert.equal(defaultSurveyType([], {}), undefined);
});

test("rótulo do tipo vem do template", () => {
  assert.equal(surveyTypeLabel("PMF"), "Product-Market Fit");
  assert.equal(surveyTypeLabel("CSAT"), "CSAT");
  assert.equal(surveyTypeLabel("Outro"), "Outro");
});
