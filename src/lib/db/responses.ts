import { resolvePeople } from "./people";
import "server-only";
import { hostList } from "@/lib/platform/hosts";
import { and, asc, desc, eq, count, avg, sql, inArray, gte, lte, or, isNull, isNotNull, type SQL } from "drizzle-orm";
import { db } from "./client";
import { responses, answers, surveys, questions } from "@/lib/db/schema";
import { responseId, answerId } from "./ids";
import { buildWordCloud } from "@/lib/surveys/wordcloud";
import {
  methodologyForBlock,
  defaultScaleForBlock,
  computeScore,
  combineScores,
  joinsBasis,
  predominantBasis,
  SCORE_BLOCK_IDS,
  type ScoreBasis,
  type ScoreGroup,
  type ScoreResult,
} from "@/lib/surveys/scoring";

export type ResponseRow = typeof responses.$inferSelect;

export interface Scope {
  projectId: string;
  surveyId?: string; // opcional: restringe a uma pesquisa do projeto
  dateFrom?: Date; // opcional: só respostas a partir desta data (inclusive)
  dateTo?: Date; // opcional: só respostas até esta data (inclusive)
  host?: string; // opcional: só respostas de uma plataforma (hostname)
  surveyType?: string; // opcional: só pesquisas deste tipo (ex.: "CSAT")
  /**
   * Respostas desconsideradas (spam, teste): por padrão ficam FORA — notas, contagens,
   * gráficos, insights, relatórios e exportações não as veem. "only" = só elas (aba do
   * feed); "any" = todas (quando a consulta separa os dois grupos por conta própria).
   */
  excluded?: "only" | "any";
}

/** Filtro combinado: sempre por projeto (via join com surveys), opcionalmente por pesquisa e período. */
export function scopeWhere(scope: Scope): SQL | undefined {
  const parts = [eq(surveys.projectId, scope.projectId)];
  if (scope.excluded === "only") parts.push(isNotNull(responses.excludedAt));
  else if (scope.excluded !== "any") parts.push(isNull(responses.excludedAt));
  if (scope.surveyId) parts.push(eq(responses.surveyId, scope.surveyId));
  if (scope.surveyType) parts.push(eq(surveys.type, scope.surveyType));
  if (scope.dateFrom) parts.push(gte(responses.createdAt, scope.dateFrom));
  if (scope.dateTo) parts.push(lte(responses.createdAt, scope.dateTo));
  /*
    Plataforma: vale o host gravado na resposta. Respostas sem host (anteriores à coluna, ou
    do link público) contam para a plataforma só se a pesquisa for direcionada a ela —
    pesquisa sem alvo não diz de qual produto a resposta veio.
  */
  const hosts = hostList(scope.host);
  if (hosts.length) {
    parts.push(
      or(
        inArray(responses.host, hosts),
        and(isNull(responses.host), sql`(${sql.join(hosts.map((h) => sql`${surveys.targetHosts} @> ${JSON.stringify([h])}::jsonb`), sql` or `)})`)
      )!
    );
  }
  return and(...parts);
}

/**
 * Busca o comentário principal (primeira answer com texto) de várias respostas de uma vez,
 * via um único IN — evita 1 query por resposta (era o maior N+1 do app, cada query é um
 * round-trip HTTP completo ao Neon, então isso importa muito mais do que pareceria em SQL local).
 */
async function commentsByResponseId(responseIds: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (responseIds.length === 0) return map;

  const rows = await db
    .select({ responseId: answers.responseId, value: answers.value })
    .from(answers)
    .where(inArray(answers.responseId, responseIds));

  for (const r of rows) {
    if (map.has(r.responseId)) continue; // mantém a primeira answer com texto, igual ao comportamento anterior
    const comment = extractComment(r.value);
    if (comment) map.set(r.responseId, comment);
  }
  return map;
}

function extractComment(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && value && "text" in value) {
    return String((value as { text: unknown }).text ?? "");
  }
  return "";
}

/**
 * Estatísticas agregadas do workspace (ou de uma pesquisa dele).
 * As 2 queries (totais e por sentimento) rodam em paralelo — antes eram 3 sequenciais,
 * cada uma um round-trip HTTP completo ao Neon (driver neon-http não faz pooling).
 */
export async function getStats(scope: Scope) {
  const where = scopeWhere(scope);

  const [[{ total, avgScore } = { total: 0, avgScore: null }], sentiments] = await Promise.all([
    db
      .select({ total: count(), avgScore: avg(responses.score) })
      .from(responses)
      .innerJoin(surveys, eq(responses.surveyId, surveys.id))
      .where(where),
    db
      .select({ sentiment: responses.sentiment, n: count() })
      .from(responses)
      .innerJoin(surveys, eq(responses.surveyId, surveys.id))
      .where(where)
      .groupBy(responses.sentiment),
  ]);

  const pos = sentiments.find((s) => s.sentiment === "positivo")?.n ?? 0;
  const totalN = Number(total) || 0;

  return {
    total: totalN,
    avgScore: avgScore != null ? Math.round(Number(avgScore) * 10) / 10 : null,
    positivePct: totalN ? Math.round((Number(pos) / totalN) * 100) : 0,
    sentiments,
  };
}

/**
 * Score principal do escopo, calculado na metodologia correta de cada tipo de pesquisa
 * (NPS = %promotores−%detratores, CSAT = % top-box, CES = média com direção invertida —
 * ver lib/surveys/scoring.ts) em vez de uma média simples aplicada indiscriminadamente.
 *
 * Quando o escopo mistura pesquisas de metodologias diferentes (ex: workspace inteiro
 * com uma pesquisa NPS e outra CSAT), não há como combinar os números em um só sem
 * quebrar a metodologia de ambas — então o card mostra a metodologia PREDOMINANTE
 * (a que soma mais respostas no escopo atual), juntando TODAS as pesquisas dela: um CSAT
 * recorrente (uma pesquisa por semana) dá uma nota do período, não a de uma campanha só.
 */
export interface SurveyScore extends ScoreResult {
  surveyId: string;
  surveyName: string;
  /** respostas com nota no escopo */
  answered: number;
  /** resposta mais recente no escopo (ms) */
  lastAt: number;
  /** escala de ENTRADA da pergunta de nota (ex.: 1–5); `range` é a faixa do resultado (ex.: 0–100%) */
  scale: { min: number; max: number };
}

/**
 * Nota principal do escopo: todas as pesquisas da metodologia predominante, combinadas.
 * `sources` diz de quais pesquisas ela sai e a escala de cada uma (o gráfico de evolução
 * calcula cada semana com as mesmas pesquisas e escalas).
 */
export type MainScore = ScoreResult & {
  /** nome da pesquisa quando a nota sai de uma só; null quando junta várias ou o recorte já é uma pesquisa */
  surveyName: string | null;
  basis: ScoreBasis;
  sources: Pick<ScoreGroup, "surveyId" | "methodology" | "scale">[];
  answered: number;
};

/**
 * Nota de cada pesquisa do escopo, calculada só com as respostas do escopo e com a metodologia da
 * própria pesquisa (primeira pergunta de nota, na ordem do builder: a mesma regra do widget/SDK).
 */
export async function getScoresBySurvey(scope: Scope): Promise<SurveyScore[]> {
  return (await scoreGroups(scope)).map((g) => {
    const result = computeScore(g.scores, g.methodology, g.scale);
    return { ...result, surveyId: g.surveyId, surveyName: g.name, answered: g.scores.length, lastAt: g.lastAt, scale: g.scale };
  });
}

/** Notas cruas de cada pesquisa do escopo, com a metodologia e a escala da pergunta de nota dela. */
async function scoreGroups(scope: Scope): Promise<(ScoreGroup & { name: string; lastAt: number })[]> {
  const surveyIds = scope.surveyId
    ? [scope.surveyId]
    : (
        await db
          .select({ id: surveys.id })
          .from(surveys)
          .where(and(eq(surveys.projectId, scope.projectId), scope.surveyType ? eq(surveys.type, scope.surveyType) : undefined))
      ).map((s) => s.id);
  if (surveyIds.length === 0) return [];

  const [scoreQuestions, rows] = await Promise.all([
    db
      .select({ surveyId: questions.surveyId, blockId: questions.blockId, config: questions.config, order: questions.order })
      .from(questions)
      .where(and(inArray(questions.surveyId, surveyIds), inArray(questions.blockId, SCORE_BLOCK_IDS)))
      .orderBy(asc(questions.order)),
    db
      .select({ surveyId: responses.surveyId, surveyName: surveys.name, score: responses.score, createdAt: responses.createdAt })
      .from(responses)
      .innerJoin(surveys, eq(responses.surveyId, surveys.id))
      .where(and(scopeWhere(scope), sql`${responses.score} is not null`)),
  ]);

  const scoreQuestionBySurvey = new Map<string, { blockId: string; config: unknown }>();
  for (const q of scoreQuestions) {
    if (!scoreQuestionBySurvey.has(q.surveyId)) scoreQuestionBySurvey.set(q.surveyId, q);
  }

  const bySurvey = new Map<string, { name: string; scores: number[]; lastAt: number }>();
  for (const r of rows) {
    if (r.score == null) continue;
    const entry = bySurvey.get(r.surveyId) ?? { name: r.surveyName, scores: [], lastAt: 0 };
    entry.scores.push(r.score);
    entry.lastAt = Math.max(entry.lastAt, r.createdAt.getTime());
    bySurvey.set(r.surveyId, entry);
  }

  return Array.from(bySurvey.entries()).map(([surveyId, e]) => {
    const q = scoreQuestionBySurvey.get(surveyId);
    const cfg = (q?.config as { min?: number; max?: number }) ?? {};
    const defaults = defaultScaleForBlock(q?.blockId);
    const scale = { min: cfg.min ?? defaults.min, max: cfg.max ?? defaults.max };
    return { surveyId, name: e.name, lastAt: e.lastAt, methodology: methodologyForBlock(q?.blockId), scale, scores: e.scores };
  });
}

export async function getMainScore(scope: Scope): Promise<MainScore | null> {
  const groups = await scoreGroups(scope);
  const basis = predominantBasis(groups);
  if (!basis) return null;
  const joined = groups.filter((g) => joinsBasis(g, basis));
  return {
    ...combineScores(joined, basis),
    surveyName: !scope.surveyId && joined.length === 1 ? joined[0].name : null,
    basis,
    sources: joined.map((g) => ({ surveyId: g.surveyId, methodology: g.methodology, scale: g.scale })),
    answered: joined.reduce((n, g) => n + g.scores.length, 0),
  };
}

/**
 * Nuvem de palavras real, extraída dos comentários (texto curto/longo) mais recentes do
 * escopo. Limitado às últimas 2000 respostas: a nuvem não perde utilidade amostrando as
 * mais recentes, e sem teto essa query cresceria sem limite conforme o workspace acumula
 * respostas (é a única leitura de responses.ts sem LIMIT).
 */
export async function getWordCloud(scope: Scope) {
  const rows = await db
    .select({ value: answers.value })
    .from(answers)
    .innerJoin(responses, eq(answers.responseId, responses.id))
    .innerJoin(surveys, eq(responses.surveyId, surveys.id))
    .where(scopeWhere(scope))
    .orderBy(desc(responses.createdAt))
    .limit(2000);

  const comments = rows.map((r) => extractComment(r.value)).filter(Boolean);
  return buildWordCloud(comments);
}

/**
 * Descobre a escala real de notas do escopo (min/max). Usa só a PRIMEIRA pergunta de nota de
 * cada pesquisa — é dela que sai `responses.score` (mesma regra de listSurveys/getMainScore).
 * Antes olhava todas: uma pesquisa CSAT (1–5) com uma pergunta NPS extra (0–10) mais abaixo
 * ganhava escala 0–10, com metade das barras sempre vazias. Quando o escopo mistura pesquisas
 * de escalas diferentes (ex.: NPS 0–10 e CSAT 1–5), usa a maior faixa, que cobre todas.
 */
export async function detectScoreScale(scope: Scope): Promise<{ min: number; max: number }> {
  const qs = await db
    .select({ surveyId: questions.surveyId, blockId: questions.blockId, config: questions.config })
    .from(questions)
    .innerJoin(surveys, eq(questions.surveyId, surveys.id))
    .where(
      and(
        eq(surveys.projectId, scope.projectId),
        scope.surveyId ? eq(questions.surveyId, scope.surveyId) : undefined,
        scope.surveyType ? eq(surveys.type, scope.surveyType) : undefined,
        inArray(questions.blockId, SCORE_BLOCK_IDS)
      )
    )
    .orderBy(asc(questions.order));

  const firstBySurvey = new Map<string, (typeof qs)[number]>();
  for (const q of qs) if (!firstBySurvey.has(q.surveyId)) firstBySurvey.set(q.surveyId, q);

  let min = 0;
  let max = 0;
  for (const q of firstBySurvey.values()) {
    const defaults = defaultScaleForBlock(q.blockId);
    const cfg = (q.config as { min?: number; max?: number }) ?? {};
    const qMin = cfg.min ?? defaults.min;
    const qMax = cfg.max ?? defaults.max;
    if (qMax - qMin > max - min) {
      min = qMin;
      max = qMax;
    }
  }
  if (max === min) return { min: 0, max: 10 }; // sem pergunta de nota no escopo: assume NPS (mais comum)
  return { min, max };
}

/**
 * Distribuição de notas normalizada em % (para as barras), na escala real da(s) pesquisa(s) do escopo.
 * detectScoreScale e a query de contagem por nota rodam em paralelo — a segunda não
 * depende do resultado da primeira (só precisa dela depois, para desenhar os buckets).
 */
export async function getScoreDistribution(scope: Scope) {
  const [{ min, max }, rows] = await Promise.all([
    detectScoreScale(scope),
    db
      .select({
        bucket: sql<number>`round(${responses.score})`.mapWith(Number).as("bucket"),
        n: count(),
      })
      .from(responses)
      .innerJoin(surveys, eq(responses.surveyId, surveys.id))
      .where(and(scopeWhere(scope), sql`${responses.score} is not null`))
      .groupBy(sql`round(${responses.score})`),
  ]);

  const byBucket = new Map(rows.map((r) => [r.bucket, Number(r.n)]));
  const total = rows.reduce((s, r) => s + Number(r.n), 0) || 1;

  const buckets: number[] = [];
  for (let b = max; b >= min; b--) buckets.push(b);

  return buckets.map((b) => {
    const pct = (b - min) / (max - min);
    const tone =
      pct >= 0.8 ? "var(--luumu-verde)" : pct >= 0.5 ? "var(--sec-amarelo)" : "var(--erro)";
    return {
      label: String(b),
      value: Math.round(((byBucket.get(b) ?? 0) / total) * 100),
      tone,
    };
  });
}

export interface ExportRow {
  id: string;
  surveyName: string;
  /** nome da pessoa (de Analytics › Usuários); "" quando não se sabe */
  name: string;
  respondent: string;
  channel: string;
  sentiment: string;
  score: number | null;
  comment: string;
  createdAt: Date;
  /** exportação de uma pesquisa: a resposta de cada pergunta, na ordem das colunas de pergunta */
  answers?: (string | number | null)[];
}

/**
 * Todas as respostas do escopo (sem limite), achatadas para exportação.
 * Inclui o comentário principal de cada resposta. Ordenado do mais recente ao mais antigo.
 */
export async function listResponsesForExport(scope: Scope): Promise<ExportRow[]> {
  const rows = await db
    .select({
      id: responses.id,
      surveyId: responses.surveyId,
      respondent: responses.respondent,
      respondentEmail: responses.respondentEmail,
      channel: responses.channel,
      sentiment: responses.sentiment,
      score: responses.score,
      createdAt: responses.createdAt,
      surveyName: surveys.name,
    })
    .from(responses)
    .innerJoin(surveys, eq(responses.surveyId, surveys.id))
    .where(scopeWhere(scope))
    .orderBy(desc(responses.createdAt));

  const [commentByResponse, personOf] = await Promise.all([commentsByResponseId(rows.map((r) => r.id)), resolvePeople(scope.projectId, rows)]);
  return rows.map((r) => ({
    id: r.id,
    surveyName: r.surveyName,
    name: personOf(r).name ?? "",
    respondent: r.respondentEmail ?? r.respondent ?? "Anônimo",
    channel: r.channel,
    sentiment: r.sentiment ?? "—",
    comment: commentByResponse.get(r.id) ?? "",
    score: r.score,
    createdAt: r.createdAt,
  }));
}

/** Grava uma resposta com suas answers (a validação de tenant é feita antes, na API). */
export async function submitResponse(input: {
  surveyId: string;
  channel?: string;
  answers: { questionId: string; value: unknown }[];
  score: number | null;
  sentiment: "positivo" | "neutro" | "negativo" | null;
  respondent?: string | null;
  respondentEmail?: string | null;
  host?: string | null;
  device?: string | null;
}) {
  const rid = responseId();
  await db.insert(responses).values({
    id: rid,
    surveyId: input.surveyId,
    channel: input.channel ?? "Link",
    score: input.score ?? undefined,
    sentiment: input.sentiment ?? undefined,
    respondent: input.respondent ?? undefined,
    respondentEmail: input.respondentEmail ?? undefined,
    host: input.host ?? undefined,
    device: input.device ?? undefined,
  });
  if (input.answers.length) {
    await db.insert(answers).values(
      input.answers.map((a) => ({
        id: answerId(),
        responseId: rid,
        questionId: a.questionId,
        value: (a.value ?? {}) as object,
      }))
    );
  }
  return rid;
}
