import { NextResponse } from "next/server";
import { normalizeHosts } from "@/lib/platform/hosts";
import { getSession } from "@/lib/auth/session";
import { getCurrentProject } from "@/lib/auth/current";
import { listResponsesForExport, getStats } from "@/lib/db/responses";
import { getSurvey } from "@/lib/db/surveys";
import { getAnswerColumns, getQuestionBreakdown } from "@/lib/db/question-breakdown";
import { toCsv } from "@/lib/export/csv";
import { toXlsx } from "@/lib/export/xlsx";
import { toPdf } from "@/lib/export/pdf";
import { periodToRange } from "@/lib/utils/period";
import { surveyTypeLabel } from "@/lib/surveys/templates";

export const dynamic = "force-dynamic";
// pdfkit/exceljs precisam do runtime Node (não Edge)
export const runtime = "nodejs";

function slugify(s: string) {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "relatorio";
}

/**
 * GET /api/reports/export?format=csv|xlsx|pdf&surveyId=svy_...
 * Exporta as respostas reais do workspace (ou de uma pesquisa dele) no formato pedido.
 * Autenticado por sessão do painel.
 */
export async function GET(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  const project = await getCurrentProject();
  if (!project) return NextResponse.json({ error: "Nenhum projeto ativo." }, { status: 400 });

  const { searchParams } = new URL(req.url);
  const format = (searchParams.get("format") || "csv").toLowerCase();
  const surveyId = searchParams.get("surveyId") || undefined;
  // "todas as pesquisas" de um tipo (CSAT, NPS...), como na tela de respostas
  const surveyType = searchParams.get("type") || undefined;
  const period = searchParams.get("period") || undefined;
  const from = searchParams.get("from") || undefined;
  const to = searchParams.get("to") || undefined;
  const host = normalizeHosts(searchParams.get("host")) || undefined;
  const { from: dateFrom, to: dateTo } = periodToRange(period ?? "all", from, to);

  // se filtrou por pesquisa, precisa pertencer ao projeto ativo
  let scopeName = surveyType ? `Todas as pesquisas ${surveyTypeLabel(surveyType)}` : "Todas as pesquisas";
  if (surveyId) {
    const survey = await getSurvey(surveyId, { projectId: project.id });
    if (!survey) return NextResponse.json({ error: "Pesquisa não encontrada." }, { status: 404 });
    scopeName = survey.name;
  }

  // pesquisa específica: todas as respostas dela (sem período) e o detalhe pergunta a pergunta
  const scope = surveyId ? { projectId: project.id, surveyId, host } : { projectId: project.id, surveyType, dateFrom, dateTo, host };
  const rows = await listResponsesForExport(scope);
  const [answerCols, stats] = surveyId
    ? await Promise.all([
        getAnswerColumns(project.id, surveyId, rows.map((r) => r.id)),
        getQuestionBreakdown({ ...scope, surveyId }),
      ])
    : [null, []];
  if (answerCols) for (const r of rows) r.answers = answerCols.values.get(r.id) ?? [];
  const questionCols = answerCols?.columns ?? [];

  const dateTag = new Date().toISOString().slice(0, 10);
  const base = `luumu-${slugify(scopeName)}-${dateTag}`;

  if (format === "csv") {
    const buf = toCsv(rows, questionCols);
    return fileResponse(buf, `${base}.csv`, "text/csv; charset=utf-8");
  }

  if (format === "xlsx") {
    const buf = await toXlsx(rows, scopeName, answerCols ? { columns: questionCols, stats } : undefined);
    return fileResponse(
      buf,
      `${base}.xlsx`,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
  }

  if (format === "pdf") {
    const summary = await getStats(scope);
    const buf = await toPdf(rows, {
      title: `Relatório de respostas: ${scopeName}`,
      summary: { total: summary.total, avgScore: summary.avgScore, positivePct: summary.positivePct },
      byQuestion: stats,
    });
    return fileResponse(buf, `${base}.pdf`, "application/pdf");
  }

  return NextResponse.json({ error: "Formato inválido. Use csv, xlsx ou pdf." }, { status: 400 });
}

function fileResponse(buf: Buffer, filename: string, contentType: string) {
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
