/*
  Filtro por tipo de pesquisa (CSAT, NPS, SUS...) do Dashboard. Puro: a página (servidor)
  resolve o recorte e o DataFilters (cliente) filtra a lista de pesquisas com as mesmas regras.
*/

/** Tipos com pesquisa no recorte, em ordem alfabética, sem repetir. */
export function surveyTypesOf(surveys: { type: string }[]): string[] {
  return Array.from(new Set(surveys.map((s) => s.type))).sort((a, b) => a.localeCompare(b, "pt-BR"));
}

/** Pesquisas que o seletor mostra com o tipo escolhido ("" = todas). */
export function surveysOfType<T extends { type?: string }>(surveys: T[], type: string): T[] {
  return type ? surveys.filter((s) => !s.type || s.type === type) : surveys;
}

/**
 * Recorte de pesquisa + tipo. `?type=` desconhecido (outro projeto, tipo sem pesquisa) é
 * ignorado. Uma pesquisa de outro tipo (link antigo ou a padrão do projeto) dá lugar a
 * "todas as pesquisas do tipo": cruzar os dois filtros daria um dashboard vazio sem motivo.
 */
export function resolveTypeScope(opts: {
  typeParam: string | undefined;
  types: string[];
  surveyId: string | undefined;
  defaultSurveyId: string | undefined;
  typeOf: (surveyId: string) => string | undefined;
}): { surveyType: string | undefined; surveyId: string | undefined; defaultSurveyId: string | undefined } {
  const surveyType = opts.typeParam && opts.types.includes(opts.typeParam) ? opts.typeParam : undefined;
  if (surveyType && opts.surveyId && opts.typeOf(opts.surveyId) !== surveyType) {
    return { surveyType, surveyId: undefined, defaultSurveyId: "all" };
  }
  return { surveyType, surveyId: opts.surveyId, defaultSurveyId: opts.defaultSurveyId };
}
