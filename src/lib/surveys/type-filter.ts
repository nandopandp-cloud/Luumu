/*
  Filtro por tipo de pesquisa (CSAT, NPS, SUS...) do Dashboard e de Respostas. Puro: a página
  (servidor) resolve o recorte e o DataFilters (cliente) filtra a lista de pesquisas com as
  mesmas regras. Não existe "todos os tipos": cada tipo tem propósito e escala próprios, e
  juntá-los daria nota, gráfico e distribuição sem sentido.
*/

/** Tipos com pesquisa no recorte, em ordem alfabética, sem repetir. */
export function surveyTypesOf(surveys: { type: string }[]): string[] {
  return Array.from(new Set(surveys.map((s) => s.type))).sort((a, b) => a.localeCompare(b, "pt-BR"));
}

/** Pesquisas que o seletor mostra com o tipo escolhido ("" = todas: páginas sem filtro de tipo). */
export function surveysOfType<T extends { type?: string }>(surveys: T[], type: string): T[] {
  return type ? surveys.filter((s) => !s.type || s.type === type) : surveys;
}

/**
 * Tipo que a tela abre sem `?type=`: o de mais respostas (onde está o dado). Sem resposta
 * nenhuma, o da pesquisa mexida por último (`surveys` vem por `updatedAt` desc).
 */
export function defaultSurveyType(surveys: { type: string }[], responsesByType: Record<string, number>): string | undefined {
  let best: string | undefined;
  for (const t of surveyTypesOf(surveys)) {
    if ((responsesByType[t] ?? 0) > (best ? responsesByType[best] : 0)) best = t;
  }
  return best ?? surveys[0]?.type;
}

/**
 * Recorte de pesquisa + tipo. O tipo sempre existe quando o projeto tem pesquisa:
 * `?type=` válido > tipo da pesquisa escolhida na URL > `defaultType`. Uma pesquisa de outro
 * tipo (link antigo ou a padrão do projeto) dá lugar a "todas as pesquisas do tipo": cruzar os
 * dois filtros daria uma tela vazia sem motivo.
 */
export function resolveTypeScope(opts: {
  typeParam: string | undefined;
  types: string[];
  surveyId: string | undefined;
  defaultSurveyId: string | undefined;
  defaultType: string | undefined;
  typeOf: (surveyId: string) => string | undefined;
}): { surveyType: string | undefined; surveyId: string | undefined; defaultSurveyId: string | undefined } {
  const valid = (t: string | undefined) => (t && opts.types.includes(t) ? t : undefined);
  const surveyType =
    valid(opts.typeParam) ?? (opts.surveyId ? valid(opts.typeOf(opts.surveyId)) : undefined) ?? valid(opts.defaultType) ?? opts.types[0];
  if (surveyType && opts.surveyId && opts.typeOf(opts.surveyId) !== surveyType) {
    return { surveyType, surveyId: undefined, defaultSurveyId: "all" };
  }
  return { surveyType, surveyId: opts.surveyId, defaultSurveyId: opts.defaultSurveyId };
}
