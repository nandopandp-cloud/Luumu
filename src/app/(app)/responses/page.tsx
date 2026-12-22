import { PageHeader } from "@/components/ui/PageHeader";
import { selectedPlatform } from "@/lib/platform/selected";
import { ExportMenu } from "@/components/responses/ExportMenu";
import { ResponsesWorkspace } from "@/components/responses/feed/ResponsesWorkspace";
import { countResponsesByType, listSurveyOptions, resolveSurveyScope } from "@/lib/db/surveys";
import { defaultSurveyType, resolveTypeScope, surveyTypesOf } from "@/lib/surveys/type-filter";
import { listHosts } from "@/lib/db/hosts";
import { getCurrentProjectId } from "@/lib/auth/current";
import { periodToRange } from "@/lib/utils/period";

export const dynamic = "force-dynamic";

export default async function ResponsesPage({
  searchParams,
}: {
  searchParams: Promise<{
    surveyId?: string;
    type?: string;
    period?: string;
    from?: string;
    to?: string;
    host?: string;
    view?: string;
    display?: string;
    sort?: string;
    limit?: string;
  }>;
}) {
  const sp = await searchParams;
  const projectId = await getCurrentProjectId();
  const host = await selectedPlatform(projectId, sp.host);
  // sem filtro na URL, abre em "Todas as pesquisas" e "Todo o período"
  const [resolved, surveyOptions, hosts, responsesByType] = await Promise.all([
    resolveSurveyScope(projectId, sp.surveyId ?? "all", host),
    listSurveyOptions(projectId, host),
    listHosts(projectId),
    countResponsesByType(projectId, host),
  ]);
  // sempre UM tipo (CSAT, NPS...): o da URL, o da pesquisa escolhida ou o de mais respostas
  const surveyTypes = surveyTypesOf(surveyOptions);
  const { surveyType, surveyId, defaultSurveyId } = resolveTypeScope({
    typeParam: sp.type,
    types: surveyTypes,
    surveyId: resolved.surveyId,
    defaultSurveyId: resolved.defaultSurveyId,
    defaultType: defaultSurveyType(surveyOptions, responsesByType),
    typeOf: (id) => surveyOptions.find((s) => s.id === id)?.type,
  });
  // com uma pesquisa escolhida o período sai de cena (o seletor some): vale ela inteira
  const { from: dateFrom, to: dateTo } = surveyId ? {} : periodToRange(sp.period ?? "all", sp.from, sp.to);

  return (
    <div>
      <PageHeader
        eyebrow="Respostas"
        title="Respostas recebidas"
        description="A voz dos seus clientes, com sentimento, temas e comentários em um só lugar."
        actions={<ExportMenu surveyId={surveyId} surveyType={surveyType} host={host} />}
      />
      <ResponsesWorkspace
        scope={{ projectId, surveyId, surveyType, dateFrom, dateTo, host }}
        params={{
          view: sp.view,
          display: sp.display,
          sort: sp.sort,
          limit: sp.limit,
          surveyId: sp.surveyId,
          type: sp.type,
          period: sp.period,
          from: sp.from,
          to: sp.to,
          host: sp.host,
        }}
        hosts={hosts}
        surveyFilter={{ options: surveyOptions, defaultSurveyId, types: surveyTypes, type: surveyType }}
        hrefBase="/responses"
      />
    </div>
  );
}
