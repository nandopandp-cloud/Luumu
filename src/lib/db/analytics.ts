import "server-only";
import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { db } from "./client";
import { analyticsPageviews, analyticsSessions, analyticsSettings, analyticsUsers, analyticsViews, avatarSvgParts, avatarSvgs } from "@/lib/db/schema";
import { analyticsViewId } from "./ids";
import { sharedCache } from "./shared-cache";
import { rollupPlan, rollupQueries } from "./analytics-rollup";
import { addDays, dayStart } from "@/lib/analytics/rollup-range";
import { JOURNEY_PATHS, summarizeJourney, type JourneyRow } from "@/lib/analytics/journey";
import { periodToRange, startOfTodayBR } from "@/lib/utils/period";
import { hostList } from "@/lib/platform/hosts";
import { getScoresBySurvey } from "./responses";
import { periodCsat } from "@/lib/analytics/north-star";
import { sanitizeSvg, svgHash } from "@/lib/analytics/svg-avatar";
import { joinSvgParts, partHashes, splitSvgParts } from "@/lib/analytics/svg-parts";
import {
  classifyChannel,
  frequencyOf,
  SURVEY_EVENT,
  type AnalyticsPayload,
  type Channel,
  type Frequency,
  type ViewConfig,
  parsePersonKey,
  parseViewConfig,
} from "@/lib/analytics/core";

/*
  Analytics de produto no banco.

  Gravação: um envio do SDK (um carregamento de página, com as telas visitadas nele) faz três
  escritas numa única ida ao banco (batch): o usuário (primeira visita e origem), a sessão
  (contadores somados) e as telas.

  Leitura: cada bloco da tela é um "dataset" calculado no Postgres; a página pede só os
  datasets da aba (ou dos blocos da visão personalizada). Datas em São Paulo.
*/

const TZ = sql.raw(`'America/Sao_Paulo'`);

/* ---------- configuração ---------- */

export type AdherenceBase = "daily" | "weekly";

export interface AnalyticsSettings {
  enabled: boolean;
  northStarEvent: string | null;
  activationEvent: string | null;
  taskStartEvent: string | null;
  taskDoneEvent: string | null;
  /** base antiga da Aderência (não usada: a Aderência é sempre WAU médio ÷ MAU); a coluna fica para não quebrar o banco */
  adherenceBase: AdherenceBase;
}

const settingsCache = new Map<string, { v: AnalyticsSettings; exp: number }>();
const EMPTY: AnalyticsSettings = { enabled: false, northStarEvent: null, activationEvent: null, taskStartEvent: null, taskDoneEvent: null, adherenceBase: "daily" };

export async function getAnalyticsSettings(projectId: string, fresh = false): Promise<AnalyticsSettings> {
  const hit = settingsCache.get(projectId);
  if (!fresh && hit && hit.exp > Date.now()) return hit.v;
  const v: AnalyticsSettings = await readSettingsRow(projectId);
  settingsCache.set(projectId, { v, exp: Date.now() + 60_000 });
  return v;
}

/** Sem a coluna adherence_base (migração 0043 não aplicada), lê o resto e usa DAU/MAU. */
async function readSettingsRow(projectId: string): Promise<AnalyticsSettings> {
  const where = eq(analyticsSettings.projectId, projectId);
  let row: { enabled: boolean; northStarEvent: string | null; activationEvent: string | null; taskStartEvent: string | null; taskDoneEvent: string | null; adherenceBase?: string } | undefined;
  try {
    [row] = await db.select().from(analyticsSettings).where(where).limit(1);
  } catch {
    const t = analyticsSettings;
    [row] = await db
      .select({ enabled: t.enabled, northStarEvent: t.northStarEvent, activationEvent: t.activationEvent, taskStartEvent: t.taskStartEvent, taskDoneEvent: t.taskDoneEvent })
      .from(t)
      .where(where)
      .limit(1);
  }
  return row
    ? {
        enabled: row.enabled,
        northStarEvent: row.northStarEvent,
        activationEvent: row.activationEvent,
        taskStartEvent: row.taskStartEvent,
        taskDoneEvent: row.taskDoneEvent,
        adherenceBase: row.adherenceBase === "weekly" ? "weekly" : "daily",
      }
    : EMPTY;
}

export async function saveAnalyticsSettings(projectId: string, userId: string, patch: Partial<AnalyticsSettings>) {
  const cur = await getAnalyticsSettings(projectId, true);
  const next = { ...cur, ...patch };
  await db
    .insert(analyticsSettings)
    .values({ projectId, ...next, updatedBy: userId })
    .onConflictDoUpdate({ target: analyticsSettings.projectId, set: { ...next, updatedBy: userId, updatedAt: new Date() } });
  settingsCache.delete(projectId);
}

/* ---------- gravação ---------- */

/** De quanto a última visita precisa avançar para regravar o usuário (ver recordAnalytics). */
const LAST_SEEN_STEP = "10 minutes";

/*
  A coluna do avatar chegou na migração 0022. Se o deploy for ao ar antes dela, o upsert do
  usuário (que o Drizzle monta com TODAS as colunas da tabela) falharia e a visita inteira se
  perderia: nesse caso a instância passa a gravar o usuário sem o avatar.
*/
let avatarColumn = true;
const missingColumn = (e: unknown) => {
  for (let x = e as { code?: string; cause?: unknown } | undefined, i = 0; x && i < 4; x = x.cause as typeof x, i++) if (x.code === "42703") return true;
  return /column .* does not exist/i.test(String((e as Error)?.message ?? ""));
};

/** Endereço (no painel) do avatar desenhado guardado. */
export const avatarSvgPath = (projectId: string, hash: string) => `/api/v1/avatars/${projectId}/${hash}.svg`;

/*
  Avatar desenhado em SVG embutido: o desenho chega só no 1º envio de cada navegador. Confere que a
  impressão bate com o conteúdo (ninguém grava um desenho sob a impressão de outro), limpa e guarda
  em peças (lib/analytics/svg-parts.ts): a receita do desenho + os traçados que ainda não existem
  no projeto, no mesmo lote. Sem a migração 0040 (tabela de peças) guarda o desenho inteiro, como
  antes. Falha aqui (ex.: sem a migração 0026) não derruba a visita: fica sem foto.
*/
async function storeAvatarSvg(projectId: string, p: AnalyticsPayload): Promise<string | null> {
  if (!p.avsvgh) return null;
  if (p.avsvg) {
    if (svgHash(p.avsvg) !== p.avsvgh) return null;
    const clean = sanitizeSvg(p.avsvg);
    if (!clean) return null;
    const hash = p.avsvgh;
    const { recipe, parts } = splitSvgParts(clean);
    try {
      await db.batch([
        db.insert(avatarSvgs).values({ projectId, hash, svg: recipe }).onConflictDoNothing(),
        ...(parts.length ? [db.insert(avatarSvgParts).values(parts.map((x) => ({ projectId, ...x }))).onConflictDoNothing()] : []),
      ]);
    } catch {
      try {
        await db.insert(avatarSvgs).values({ projectId, hash, svg: clean }).onConflictDoNothing();
      } catch {
        return null;
      }
    }
  }
  return avatarSvgPath(projectId, p.avsvgh);
}

/** Avatar desenhado pronto para servir (remontado das peças). null se não existe ou falta peça. */
export async function getAvatarSvg(projectId: string, hash: string): Promise<string | null> {
  const [row] = await db
    .select({ svg: avatarSvgs.svg })
    .from(avatarSvgs)
    .where(and(eq(avatarSvgs.projectId, projectId), eq(avatarSvgs.hash, hash)))
    .limit(1);
  if (!row) return null;
  const hashes = partHashes(row.svg);
  if (!hashes.length) return row.svg; // guardado inteiro (antes da migração 0040)
  const parts = await db
    .select({ hash: avatarSvgParts.hash, body: avatarSvgParts.body })
    .from(avatarSvgParts)
    .where(and(eq(avatarSvgParts.projectId, projectId), inArray(avatarSvgParts.hash, hashes)));
  return joinSvgParts(row.svg, new Map(parts.map((x) => [x.hash, x.body])));
}

/**
 * Grava uma visita. `extra`: outras escritas do mesmo envio (as telas de heatmap) que vão no
 * MESMO lote — uma ida ao banco por envio do SDK em vez de duas.
 */
export async function recordAnalytics(workspaceId: string, projectId: string, host: string, p: AnalyticsPayload, extra: BatchItem<"pg">[] = []) {
  void workspaceId;
  // sem foto com endereço, mas com o desenho do avatar: vira a foto deste usuário
  if (!p.avatar && p.avsvgh) p = { ...p, avatar: await storeAvatarSvg(projectId, p) };
  const channel = classifyChannel({ ref: p.ref, host, utmSource: p.utm.source, utmMedium: p.utm.medium });
  const first = new Date(Math.min(p.st, ...p.pages.map((x) => x.t)));
  const last = new Date(Math.max(...p.pages.map((x) => x.t + x.dur)));
  const sessionId = `${projectId}:${p.sid}`;
  // continuação (aba que voltou) soma tempo/eventos na mesma tela: não é visualização nova
  const pv = p.pages.filter((x) => !x.c).length;
  const dur = p.pages.reduce((a, x) => a + x.dur, 0);
  const exit = p.pages[p.pages.length - 1].path;

  /*
    Reescrever o usuário a cada envio do SDK (uma saída de página) era ~1/3 das escritas da
    ingestão: cada UPDATE cria uma versão nova da linha, gera WAL (histórico cobrado pelo Neon)
    e deixa linha morta para o autovacuum. Só vale atualizar quando a identidade mudou ou a
    última visita avançou mais que LAST_SEEN_STEP; a hora exata da última atividade continua
    vindo das sessões (lista e perfil usam o maior dos dois).
  */
  const changed = (t: string, avatar: boolean) =>
    sql.raw(`excluded.last_seen_at > ${t}.last_seen_at + interval '${LAST_SEEN_STEP}'
      or (excluded.user_id is not null and excluded.user_id is distinct from ${t}.user_id)
      or (excluded.user_email is not null and excluded.user_email is distinct from ${t}.user_email)
      or (excluded.user_name is not null and excluded.user_name is distinct from ${t}.user_name)${
        avatar ? `\n      or (excluded.user_avatar is not null and excluded.user_avatar is distinct from ${t}.user_avatar)` : ""
      }`);

  const user = (withAvatar: boolean) =>
    withAvatar
      ? db
          .insert(analyticsUsers)
          .values({
            projectId,
            anonId: p.aid,
            userId: p.uid,
            userEmail: p.email,
            userName: p.name,
            userAvatar: p.avatar,
            firstSeenAt: first,
            lastSeenAt: last,
            firstChannel: channel,
            firstSource: p.utm.source || p.ref,
            firstCampaign: p.utm.campaign,
            firstLanding: p.landing,
            firstHost: host,
            firstDevice: p.device,
          })
          .onConflictDoUpdate({
            target: [analyticsUsers.projectId, analyticsUsers.anonId],
            set: {
              lastSeenAt: sql`greatest(${analyticsUsers.lastSeenAt}, excluded.last_seen_at)`,
              userId: sql`coalesce(excluded.user_id, ${analyticsUsers.userId})`,
              userEmail: sql`coalesce(excluded.user_email, ${analyticsUsers.userEmail})`,
              userName: sql`coalesce(excluded.user_name, ${analyticsUsers.userName})`,
              userAvatar: sql`coalesce(excluded.user_avatar, ${analyticsUsers.userAvatar})`,
            },
            setWhere: changed("analytics_users", true),
          })
      : db.execute(sql`
          insert into analytics_users (project_id, anon_id, user_id, user_email, user_name, first_seen_at, last_seen_at,
                                       first_channel, first_source, first_campaign, first_landing, first_host, first_device)
          values (${projectId}, ${p.aid}, ${p.uid}, ${p.email}, ${p.name}, ${iso(first)}::timestamptz, ${iso(last)}::timestamptz,
                  ${channel}, ${p.utm.source || p.ref}, ${p.utm.campaign}, ${p.landing}, ${host}, ${p.device})
          on conflict (project_id, anon_id) do update set
            last_seen_at = greatest(analytics_users.last_seen_at, excluded.last_seen_at),
            user_id = coalesce(excluded.user_id, analytics_users.user_id),
            user_email = coalesce(excluded.user_email, analytics_users.user_email),
            user_name = coalesce(excluded.user_name, analytics_users.user_name)
          where ${changed("analytics_users", false)}`);

  const write = (withAvatar: boolean) =>
    db.batch([
      user(withAvatar),
      db
        .insert(analyticsSessions)
        .values({
          id: sessionId,
          projectId,
          anonId: p.aid,
          userId: p.uid,
          host,
          device: p.device,
          os: p.os,
          browser: p.browser,
          viewportW: p.vw,
          startedAt: new Date(p.st),
          lastSeenAt: last,
          pageviews: pv,
          durationMs: dur,
          landingPath: p.landing,
          exitPath: exit,
          channel,
          referrer: p.ref,
          utmSource: p.utm.source,
          utmMedium: p.utm.medium,
          utmCampaign: p.utm.campaign,
        })
        .onConflictDoUpdate({
          target: analyticsSessions.id,
          set: {
            lastSeenAt: sql`greatest(${analyticsSessions.lastSeenAt}, excluded.last_seen_at)`,
            pageviews: sql`${analyticsSessions.pageviews} + excluded.pageviews`,
            durationMs: sql`least(${analyticsSessions.durationMs} + excluded.duration_ms, 86400000)`,
            exitPath: sql`excluded.exit_path`,
            /*
              A sessão é de quem estava nela primeiro: só ganha dono se ainda não tinha. Antes o
              último envio mandava, e num computador compartilhado (SDK antigo, sem troca de ID
              no login) a sessão inteira de um estudante passava para o próximo que entrasse.
            */
            userId: sql`coalesce(${analyticsSessions.userId}, excluded.user_id)`,
          },
        }),
      db.insert(analyticsPageviews).values(
        p.pages.map((x) => ({
          id: `pv_${p.sid}_${x.id}`,
          projectId,
          sessionId,
          anonId: p.aid,
          host,
          path: x.path,
          device: p.device,
          durationMs: x.dur,
          events: x.ev,
          createdAt: new Date(x.t),
        }))
      ).onConflictDoUpdate({
        target: analyticsPageviews.id,
        set: {
          durationMs: sql`least(${analyticsPageviews.durationMs} + excluded.duration_ms, 14400000)`,
          events: sql`array(select distinct unnest(${analyticsPageviews.events} || excluded.events))`,
        },
      }),
      ...extra,
    ]);

  try {
    await write(avatarColumn);
  } catch (e) {
    if (!avatarColumn || !missingColumn(e)) throw e;
    avatarColumn = false;
    console.warn("[analytics] coluna user_avatar ausente: rode drizzle/0022_analytics_users_avatar.sql");
    await write(false);
  }
}

/* ---------- leitura ---------- */

export interface AnalyticsScope {
  projectId: string;
  from: Date;
  to: Date;
  host?: string;
  device?: string;
}

const iso = (d: Date) => d.toISOString();
const n = (v: unknown) => Number(v) || 0;
const rows = <T,>(r: unknown) => ((r as { rows?: T[] }).rows ?? (r as T[])) as T[];

/** Período anterior de mesma duração. */
export function prevScope(s: AnalyticsScope): AnalyticsScope {
  const span = s.to.getTime() - s.from.getTime();
  return { ...s, from: new Date(s.from.getTime() - span), to: new Date(s.from.getTime()) };
}

/** Lista de plataformas ("a,b") como parâmetros de um IN (...). */
const inHosts = (h: string) => sql.join(hostList(h).map((x) => sql`${x}`), sql`, `);

const spanDays = (s: AnalyticsScope) => Math.max(1, Math.round((s.to.getTime() - s.from.getTime()) / 86_400_000));

/** Filtro de sessões (alias s) no intervalo. */
function sf(s: AnalyticsScope, from = s.from, to = s.to): SQL {
  return sql`s.project_id = ${s.projectId} and s.started_at >= ${iso(from)}::timestamptz and s.started_at < ${iso(to)}::timestamptz${
    s.host ? sql` and s.host in (${inHosts(s.host)})` : sql``
  }${s.device ? sql` and s.device = ${s.device}` : sql``}`;
}
/** Filtro de telas (alias p) no intervalo. */
function pf(s: AnalyticsScope, from = s.from, to = s.to): SQL {
  return sql`p.project_id = ${s.projectId} and p.created_at >= ${iso(from)}::timestamptz and p.created_at < ${iso(to)}::timestamptz${
    s.host ? sql` and p.host in (${inHosts(s.host)})` : sql``
  }${s.device ? sql` and p.device = ${s.device}` : sql``}`;
}
/** Filtro de usuários pela PRIMEIRA visita (alias u). */
function uf(s: AnalyticsScope, from = s.from, to = s.to): SQL {
  return sql`u.project_id = ${s.projectId} and u.first_seen_at >= ${iso(from)}::timestamptz and u.first_seen_at < ${iso(to)}::timestamptz${
    s.host ? sql` and u.first_host in (${inHosts(s.host)})` : sql``
  }${s.device ? sql` and u.first_device = ${s.device}` : sql``}`;
}
const day = (col: SQL) => sql`to_char((${col} at time zone ${TZ})::date, 'YYYY-MM-DD')`;
/** Recorte de até 2 dias (ex.: "Hoje") vira série POR HORA ("2026-10-04T09"): por dia seria um ponto só. */
const hourly = (s: AnalyticsScope) => s.to.getTime() - s.from.getTime() <= 2 * 86_400_000;
const bucket = (s: AnalyticsScope, col: SQL) => (hourly(s) ? sql`to_char(${col} at time zone ${TZ}, 'YYYY-MM-DD"T"HH24')` : day(col));
/** Início (ms) do balde: dia às 12h ou a hora cheia, no horário de Brasília. */
const bucketTime = (d: string) => new Date(d.length > 10 ? `${d}:00:00-03:00` : `${d}T12:00:00-03:00`).getTime();
/*
  Nome só vale se for DE UMA PESSOA: o mesmo nome em 2+ pessoas diferentes do projeto é um colega
  visto num ranking ou um rótulo da tela (captura automática da página). Aplicado na leitura,
  então vale na hora, inclusive para o que já foi gravado. A FOTO não passa por isso: avatares
  de catálogo (o mesmo personagem escolhido por vários alunos, no Exploradores) são legítimos.
*/
const personal = (col: "user_name" | "user_avatar") =>
  sql.raw(`case when u.${col} is null then null when exists (
      select 1 from analytics_users x
       where x.project_id = u.project_id and x.${col} = u.${col}
         and coalesce(x.user_id, x.user_email, x.anon_id) <> coalesce(u.user_id, u.user_email, u.anon_id)
    ) then null else u.${col} end`);

/** timestamp → ISO 8601 em UTC ("…T…Z"): o formato texto do Postgres ("2026-10-02 01:54:25+00") não é lido pelo Safari */
const isoTs = (col: SQL) => sql`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** Há algum dado coletado no projeto? */
export async function hasAnalyticsData(projectId: string) {
  const [r] = await db.select({ id: analyticsSessions.id }).from(analyticsSessions).where(eq(analyticsSessions.projectId, projectId)).limit(1);
  return !!r;
}

/** Desde quando há dados (para explicar "novos usuários" no começo da coleta). */
export async function collectingSince(projectId: string): Promise<string | null> {
  const r = rows<{ d: string | null }>(await db.execute(sql`select ${isoTs(sql`min(first_seen_at)`)} d from analytics_users where project_id = ${projectId}`));
  return r[0]?.d ?? null;
}

/** Nomes de eventos vistos no projeto (para configurar métricas). */
export async function listAnalyticsEvents(projectId: string): Promise<string[]> {
  const r = rows<{ e: string }>(
    await db.execute(sql`
      select e from (select unnest(events) e from analytics_pageviews where project_id = ${projectId} and created_at > now() - interval '14 days') t
      group by e order by count(*) desc limit 200`)
  );
  return r.map((x) => x.e);
}

/* ---- datasets ---- */

/*
  Duas medidas de tempo por sessão:
   - duration_ms: tempo ATIVO (aba visível e com interação recente; ver o coletor do SDK);
   - SPAN_MS: duração de relógio, do início da sessão ao último sinal de atividade, com pausas e
     aba em segundo plano. É o critério de BIs que medem "primeiro ao último evento da sessão".
  Sessão de relógio acima de 24h é dado quebrado (no PreparaSP, em nov/2026: dias de relógio com
  poucos minutos ativos) e fica FORA da média (null): travar em 24h ainda somava ~2 min a ela.
  Negativos são diferença de relógio do navegador (~1s) e viram 0.
*/
const SPAN_MS = sql`case when s.last_seen_at - s.started_at <= interval '24 hours'
                    then greatest(extract(epoch from s.last_seen_at - s.started_at) * 1000, 0) end`;

async function dailySessions(s: AnalyticsScope, p: AnalyticsScope) {
  const r = rows<{ d: string; users: number; sessions: number; ms: number; span: number; pv: number }>(
    await db.execute(sql`
      select ${bucket(s, sql`s.started_at`)} d, count(distinct s.anon_id)::int users, count(*)::int sessions,
             coalesce(avg(s.duration_ms), 0)::int ms, coalesce(avg(${SPAN_MS}), 0)::int span, coalesce(sum(s.pageviews), 0)::int pv
        from analytics_sessions s where ${sf(s, p.from, s.to)} group by 1 order by 1`)
  );
  const curFrom = s.from.getTime();
  const split = (x: { d: string }) => bucketTime(x.d) >= curFrom;
  const num = (x: (typeof r)[number]) => ({ ...x, users: n(x.users), sessions: n(x.sessions), ms: n(x.ms), span: n(x.span), pv: n(x.pv) });
  return { cur: r.filter(split).map(num), prev: r.filter((x) => !split(x)).map(num) };
}

async function totals(s: AnalyticsScope, p: AnalyticsScope) {
  const [r] = rows<Record<string, number>>(
    await db.execute(sql`
      select count(distinct s.anon_id) filter (where s.started_at >= ${iso(s.from)}::timestamptz)::int users,
             count(distinct s.anon_id) filter (where s.started_at < ${iso(s.from)}::timestamptz)::int users_prev,
             count(*) filter (where s.started_at >= ${iso(s.from)}::timestamptz)::int sessions,
             count(*) filter (where s.started_at < ${iso(s.from)}::timestamptz)::int sessions_prev,
             coalesce(avg(s.duration_ms) filter (where s.started_at >= ${iso(s.from)}::timestamptz), 0)::int ms,
             coalesce(avg(s.duration_ms) filter (where s.started_at < ${iso(s.from)}::timestamptz), 0)::int ms_prev,
             coalesce(avg(${SPAN_MS}) filter (where s.started_at >= ${iso(s.from)}::timestamptz), 0)::int span,
             coalesce(avg(${SPAN_MS}) filter (where s.started_at < ${iso(s.from)}::timestamptz), 0)::int span_prev,
             coalesce(sum(s.pageviews) filter (where s.started_at >= ${iso(s.from)}::timestamptz), 0)::int pv,
             coalesce(sum(s.pageviews) filter (where s.started_at < ${iso(s.from)}::timestamptz), 0)::int pv_prev,
             count(distinct s.anon_id) filter (where s.user_id is not null and s.started_at >= ${iso(s.from)}::timestamptz)::int identified
        from analytics_sessions s where ${sf(s, p.from, s.to)}`)
  );
  // MAU: 30 dias que terminam no fim do período (e no fim do período anterior)
  const d30 = 30 * 86_400_000;
  const [m] = rows<Record<string, number>>(
    await db.execute(sql`
      select count(distinct s.anon_id) filter (where s.started_at >= ${iso(new Date(s.to.getTime() - d30))}::timestamptz)::int mau,
             count(distinct s.anon_id) filter (where s.started_at < ${iso(p.to)}::timestamptz and s.started_at >= ${iso(new Date(p.to.getTime() - d30))}::timestamptz)::int mau_prev
        from analytics_sessions s where ${sf(s, new Date(p.to.getTime() - d30), s.to)}`)
  );
  const o = Object.fromEntries(Object.entries({ ...r, ...m }).map(([k, v]) => [k, n(v)]));
  return o as Record<"users" | "users_prev" | "sessions" | "sessions_prev" | "ms" | "ms_prev" | "span" | "span_prev" | "pv" | "pv_prev" | "identified" | "mau" | "mau_prev", number>;
}

/*
  MAU móvel por dia (semanal em períodos longos, para não pesar).

  Um dia de uso d deixa a pessoa "ativa no mês" de d a d+29. Contar, para cada dia, quem tinha
  uso nos 29 dias anteriores refazia a leitura das sessões uma vez POR DIA da série (12 s em 30
  dias no maior projeto). Aqui cada dia de uso vira um intervalo [d, próximo dia de uso ou d+30):
  os intervalos da mesma pessoa não se sobrepõem, então somar +1 no início e −1 no fim e acumular
  dá o número de pessoas distintas ativas em cada dia, numa passada só.
*/
async function mauSeries(s: AnalyticsScope) {
  const step = spanDays(s) > 45 ? 7 : 1;
  const r = rows<{ d: string; mau: number }>(
    await db.execute(sql`
      with du as (
        select distinct (s.started_at at time zone ${TZ})::date d, s.anon_id
          from analytics_sessions s where ${sf(s, new Date(s.from.getTime() - 29 * 86_400_000), s.to)}
      ), iv as (
        select d s, least(d + 30, lead(d) over (partition by anon_id order by d)) e from du
      ), cum as (
        select d, sum(sum(c)) over (order by d) mau from (select s d, 1 c from iv union all select e, -1 from iv) x group by d
      ), days as (
        select generate_series((${iso(s.from)}::timestamptz at time zone ${TZ})::date, ((${iso(s.to)}::timestamptz - interval '1 second') at time zone ${TZ})::date, ${`${step} days`}::interval)::date d
      )
      select to_char(days.d, 'YYYY-MM-DD') d, coalesce((select cum.mau from cum where cum.d <= days.d order by cum.d desc limit 1), 0)::int mau
        from days order by 1`)
  );
  return r.map((x) => ({ d: x.d, mau: n(x.mau) }));
}

/*
  WAU médio do período (e do anterior): para cada dia, quantas pessoas tiveram uso nos 7 dias que
  terminam nele; a média desses números. Como no MAU, cada dia de uso vira um intervalo
  [d, próximo dia de uso ou d+7) que não se sobrepõe a outro da mesma pessoa, então a soma das
  sobreposições de todos os intervalos com o período = soma do WAU de cada dia, numa passada só.
  Dias sem 7 dias de histórico (início da coleta) ficam de fora: o WAU deles sai baixo por falta
  de dado, não de uso. Se o período inteiro é assim, entram todos.
*/
async function wauAvg(s: AnalyticsScope, p: AnalyticsScope) {
  const [r] = rows<{ wau: number | null; wau_prev: number | null }>(
    await db.execute(sql`
      with du as (
        select distinct (s.started_at at time zone ${TZ})::date d, s.anon_id
          from analytics_sessions s where ${sf(s, new Date(p.from.getTime() - 6 * 86_400_000), s.to)}
      ), iv as (
        select d a, least(d + 7, lead(d) over (partition by anon_id order by d)) b from du
      ), k as (
        select (${iso(s.from)}::timestamptz at time zone ${TZ})::date f,
               (((${iso(s.to)}::timestamptz - interval '1 second') at time zone ${TZ})::date + 1) t1,
               (${iso(p.from)}::timestamptz at time zone ${TZ})::date pf,
               (select min(d) from du) + 6 full_from
      ), w as (
        select f, t1, case when full_from < t1 then greatest(f, full_from) else f end cf, greatest(pf, full_from) cpf from k
      )
      select coalesce(sum(greatest(0, least(iv.b, w.t1) - greatest(iv.a, w.cf))) filter (where iv.a is not null), 0)::float8 / nullif(w.t1 - w.cf, 0) wau,
             case when w.cpf < w.f then coalesce(sum(greatest(0, least(iv.b, w.f) - greatest(iv.a, w.cpf))) filter (where iv.a is not null), 0)::float8 / (w.f - w.cpf) end wau_prev
        from w left join iv on true group by w.f, w.t1, w.cf, w.cpf`)
  );
  return { wau: r?.wau == null ? 0 : Number(r.wau), wau_prev: r?.wau_prev == null ? null : Number(r.wau_prev) };
}

/*
  CSAT do período (e do anterior) para a North Star: média das notas (% top-box) das pesquisas
  CSAT do projeto, cada uma só com as respostas do período e da plataforma filtrada — a mesma nota
  do painel de respostas. O fim do período é exclusivo aqui e inclusivo no escopo de respostas.
*/
async function csatPeriod(s: AnalyticsScope, p: AnalyticsScope) {
  const scope = (x: AnalyticsScope) => ({ projectId: x.projectId, dateFrom: x.from, dateTo: new Date(x.to.getTime() - 1), host: x.host, surveyType: "CSAT" });
  const [cur, prev] = await Promise.all([getScoresBySurvey(scope(s)), getScoresBySurvey(scope(p))]);
  const answered = cur.reduce((a, x) => a + x.answered, 0);
  const days = (x: AnalyticsScope) => (x.to.getTime() - x.from.getTime()) / 86_400_000;
  return { csat: periodCsat(cur, days(s)), csat_prev: periodCsat(prev, days(p)), surveys: cur.filter((x) => x.value !== null).length, answered };
}

/** Usuários que fizeram cada evento configurado (período e anterior). */
async function configured(s: AnalyticsScope, p: AnalyticsScope, st: AnalyticsSettings) {
  const ev = (name: string | null, col: string) =>
    name
      ? sql`, count(distinct p.anon_id) filter (where ${name} = any(p.events) and p.created_at >= ${iso(s.from)}::timestamptz)::int ${sql.raw(col)},
             count(distinct p.anon_id) filter (where ${name} = any(p.events) and p.created_at < ${iso(s.from)}::timestamptz)::int ${sql.raw(col + "_prev")}`
      : sql``;
  // dias prontos do resumo diário (exato e ~12× menor); sem eles, as telas
  const [cur, prev] = await Promise.all([rollupPlan(s.from, s.to), rollupPlan(p.from, p.to)]);
  const [r] = rows<Record<string, number>>(
    await db.execute(cur && prev ? rollupQueries.configured(s, cur, p, prev, st) : sql`
      select count(distinct p.anon_id) filter (where p.created_at >= ${iso(s.from)}::timestamptz)::int active,
             count(distinct p.anon_id) filter (where p.created_at < ${iso(s.from)}::timestamptz)::int active_prev,
             count(distinct p.anon_id) filter (where cardinality(p.events) > 0 and p.created_at >= ${iso(s.from)}::timestamptz)::int any_event,
             count(distinct p.anon_id) filter (where ${SURVEY_EVENT} = any(p.events) and p.created_at >= ${iso(s.from)}::timestamptz)::int surveyed
             ${ev(st.northStarEvent, "ns")} ${ev(st.taskStartEvent, "ts")} ${ev(st.taskDoneEvent, "td")} ${ev(st.activationEvent, "act")}
        from analytics_pageviews p where ${pf(s, p.from, s.to)}`)
  );
  return Object.fromEntries(Object.entries(r ?? {}).map(([k, v]) => [k, n(v)])) as Record<string, number>;
}

/** Funil de engajamento: acessaram → (início de tarefa | 2+ telas) → (conclusão | alguma ação) → voltaram em 7 dias. */
async function engagementFunnel(s: AnalyticsScope, st: AnalyticsSettings) {
  const step2 = st.taskStartEvent ? sql`bool_or(${st.taskStartEvent} = any(p.events))` : sql`count(*) >= 2`;
  const step3 = st.taskDoneEvent ? sql`bool_or(${st.taskDoneEvent} = any(p.events))` : sql`bool_or(cardinality(p.events) > 0)`;
  const plan = await rollupPlan(s.from, s.to);
  const [r] = rows<Record<string, number>>(
    await db.execute(plan ? rollupQueries.funnel(s, plan, st) : sql`
      with u as (
        select p.anon_id, ${step2} s2, ${step3} s3, min((p.created_at at time zone ${TZ})::date) d0
          from analytics_pageviews p where ${pf(s)} group by p.anon_id
      )
      select count(*)::int a, count(*) filter (where s2)::int b, count(*) filter (where s2 and s3)::int c,
             count(*) filter (where exists (
               select 1 from analytics_sessions s2x where s2x.project_id = ${s.projectId} and s2x.anon_id = u.anon_id
                  and (s2x.started_at at time zone ${TZ})::date > u.d0 and (s2x.started_at at time zone ${TZ})::date <= u.d0 + 7
             ))::int d
        from u`)
  );
  return {
    steps: [
      { label: "Acessaram o produto", n: n(r?.a) },
      { label: st.taskStartEvent ? "Iniciaram uma tarefa" : "Navegaram 2+ telas", n: n(r?.b) },
      { label: st.taskDoneEvent ? "Concluíram a tarefa" : "Realizaram uma ação", n: n(r?.c) },
      { label: "Voltaram em até 7 dias", n: n(r?.d) },
    ],
    configured: !!(st.taskStartEvent && st.taskDoneEvent),
  };
}

async function topPages(s: AnalyticsScope, limit = 10) {
  const plan = await rollupPlan(s.from, s.to);
  const r = rows<{ host: string; path: string; pv: number; users: number; ms: number }>(
    await db.execute(plan ? rollupQueries.pages(s, plan, limit) : sql`
      select p.host, p.path, count(*)::int pv, count(distinct p.anon_id)::int users, coalesce(avg(p.duration_ms), 0)::int ms
        from analytics_pageviews p where ${pf(s)} group by 1, 2 order by 3 desc limit ${limit}`)
  );
  return r.map((x) => ({ host: x.host, path: x.path, pv: n(x.pv), users: n(x.users), ms: n(x.ms) }));
}

async function devices(s: AnalyticsScope) {
  const r = rows<{ device: string; users: number; sessions: number; ms: number }>(
    await db.execute(sql`
      select s.device, count(distinct s.anon_id)::int users, count(*)::int sessions, coalesce(avg(s.duration_ms), 0)::int ms
        from analytics_sessions s where ${sf(s)} group by 1 order by 2 desc`)
  );
  return r.map((x) => ({ device: x.device, users: n(x.users), sessions: n(x.sessions), ms: n(x.ms) }));
}

/** Cohorts semanais (8 semanas até o fim do período) + D1/D7/D30. */
async function retention(s: AnalyticsScope) {
  const start = new Date(s.to.getTime() - 8 * 7 * 86_400_000);
  const w = (col: SQL) => sql`date_trunc('week', ${col} at time zone ${TZ})::date`;
  const r = rows<{ cohort: string; k: number; users: number }>(
    await db.execute(sql`
      with c as (select u.anon_id, ${w(sql`u.first_seen_at`)} cw from analytics_users u where ${uf(s, start, s.to)}),
      a as (select distinct s.anon_id, ${w(sql`s.started_at`)} aw from analytics_sessions s where ${sf({ ...s, device: undefined }, start, s.to)})
      select to_char(c.cw, 'YYYY-MM-DD') cohort, ((a.aw - c.cw) / 7)::int k, count(distinct c.anon_id)::int users
        from c join a on a.anon_id = c.anon_id and a.aw >= c.cw group by 1, 2 order by 1, 2`)
  );
  const cohorts = new Map<string, number[]>();
  for (const x of r) {
    const arr = cohorts.get(x.cohort) ?? [];
    arr[n(x.k)] = n(x.users);
    cohorts.set(x.cohort, arr);
  }
  const list = [...cohorts.entries()].map(([cohort, arr]) => ({ cohort, size: arr[0] ?? 0, weeks: Array.from({ length: arr.length }, (_, i) => arr[i] ?? 0) }));

  // D1/D7/D30: dos usuários que já tinham N dias de casa, quantos voltaram depois de N dias
  const [d] = rows<Record<string, number>>(
    await db.execute(sql`
      with u as (select u.anon_id, u.first_seen_at f from analytics_users u where ${uf(s, new Date(s.to.getTime() - 90 * 86_400_000), s.to)})
      select ${sql.join(
        [1, 7, 30].map(
          (k) => sql`count(*) filter (where u.f <= ${iso(s.to)}::timestamptz - ${`${k} days`}::interval)::int ${sql.raw(`e${k}`)},
            count(*) filter (where u.f <= ${iso(s.to)}::timestamptz - ${`${k} days`}::interval and exists (
              select 1 from analytics_sessions sx where sx.project_id = ${s.projectId} and sx.anon_id = u.anon_id and sx.started_at >= u.f + ${`${k} days`}::interval
            ))::int ${sql.raw(`r${k}`)}`
        ),
        sql`, `
      )} from u`)
  );
  const rate = (k: number) => (n(d?.[`e${k}`]) ? n(d?.[`r${k}`]) / n(d?.[`e${k}`]) : null);
  return { cohorts: list, d1: rate(1), d7: rate(7), d30: rate(30) };
}

async function topEvents(s: AnalyticsScope, limit = 10) {
  const plan = await rollupPlan(s.from, s.to);
  const r = rows<{ e: string; total: number; users: number; sessions: number }>(
    await db.execute(plan ? rollupQueries.events(s, plan, limit) : sql`
      select e, count(*)::int total, count(distinct p.anon_id)::int users, count(distinct p.session_id)::int sessions
        from analytics_pageviews p, unnest(p.events) e where ${pf(s)} group by e order by users desc, total desc limit ${limit}`)
  );
  return r.map((x) => ({ name: x.e, total: n(x.total), users: n(x.users), sessions: n(x.sessions) }));
}

async function eventTrend(s: AnalyticsScope, names: string[]) {
  if (!names.length) return [];
  // série por hora (recortes de até 2 dias) não existe no resumo diário
  const plan = hourly(s) ? null : await rollupPlan(s.from, s.to);
  const r = rows<{ e: string; d: string; users: number }>(
    await db.execute(plan ? rollupQueries.eventTrend(s, plan, names) : sql`
      select e, ${bucket(s, sql`p.created_at`)} d, count(distinct p.anon_id)::int users
        from analytics_pageviews p, unnest(p.events) e where ${pf(s)} and e in (${sql.join(names.map((x) => sql`${x}`), sql`, `)})
       group by 1, 2 order by 2`)
  );
  return r.map((x) => ({ name: x.e, d: x.d, users: n(x.users) }));
}

/** Novos usuários: por dia e canal, e os totais (período e anterior). */
async function newUsers(s: AnalyticsScope, p: AnalyticsScope) {
  const r = rows<{ d: string; ch: string; users: number }>(
    await db.execute(sql`select ${bucket(s, sql`u.first_seen_at`)} d, u.first_channel ch, count(*)::int users from analytics_users u where ${uf(s)} group by 1, 2 order by 1`)
  );
  const [t] = rows<{ cur: number; prev: number }>(
    await db.execute(sql`
      select count(*) filter (where u.first_seen_at >= ${iso(s.from)}::timestamptz)::int cur,
             count(*) filter (where u.first_seen_at < ${iso(s.from)}::timestamptz)::int prev
        from analytics_users u where ${uf(s, p.from, s.to)}`)
  );
  return { byDay: r.map((x) => ({ d: x.d, channel: x.ch as Channel, users: n(x.users) })), cur: n(t?.cur), prev: n(t?.prev) };
}

/** Ativação e pesquisa dos NOVOS usuários do período (por canal, entrada e campanha). */
async function newUserOutcomes(s: AnalyticsScope, st: AnalyticsSettings) {
  // ativação: o evento configurado; sem configuração, qualquer ação (evento) nos primeiros 7 dias
  const act = st.activationEvent ? sql`${st.activationEvent} = any(p.events)` : sql`cardinality(p.events) > 0`;
  const r = rows<{ ch: string; landing: string; campaign: string; users: number; activated: number; surveyed: number }>(
    await db.execute(sql`
      with nu as (select u.anon_id, u.first_seen_at f, u.first_channel ch, u.first_landing landing, u.first_campaign campaign from analytics_users u where ${uf(s)}),
      ev as (
        select p.anon_id, bool_or(${act}) act, bool_or(${SURVEY_EVENT} = any(p.events)) sv
          from analytics_pageviews p join nu on nu.anon_id = p.anon_id
         where p.project_id = ${s.projectId} and p.created_at >= nu.f and p.created_at < nu.f + interval '7 days'
           -- mesmo recorte, só que constante: deixa o Postgres usar o índice (project_id, created_at)
           -- em vez de ler todas as telas do projeto para cruzar com os novos usuários
           and p.created_at >= ${iso(s.from)}::timestamptz and p.created_at < ${iso(s.to)}::timestamptz + interval '7 days'
         group by p.anon_id
      )
      select nu.ch, nu.landing, nu.campaign, count(*)::int users, count(*) filter (where ev.act)::int activated, count(*) filter (where ev.sv)::int surveyed
        from nu left join ev on ev.anon_id = nu.anon_id group by 1, 2, 3`)
  );
  return r.map((x) => ({ channel: x.ch as Channel, landing: x.landing, campaign: x.campaign, users: n(x.users), activated: n(x.activated), surveyed: n(x.surveyed) }));
}

async function channelSessions(s: AnalyticsScope) {
  const r = rows<{ ch: string; users: number; sessions: number; ms: number }>(
    await db.execute(sql`
      select s.channel ch, count(distinct s.anon_id)::int users, count(*)::int sessions, coalesce(avg(s.duration_ms), 0)::int ms
        from analytics_sessions s where ${sf(s)} group by 1`)
  );
  return r.map((x) => ({ channel: x.ch as Channel, users: n(x.users), sessions: n(x.sessions), ms: n(x.ms) }));
}

async function entryPages(s: AnalyticsScope) {
  const r = rows<{ path: string; sessions: number; users: number }>(
    await db.execute(sql`
      select s.landing_path path, count(*)::int sessions, count(distinct s.anon_id)::int users
        from analytics_sessions s where ${sf(s)} group by 1 order by 2 desc limit 15`)
  );
  return r.map((x) => ({ path: x.path, sessions: n(x.sessions), users: n(x.users) }));
}

async function exitPages(s: AnalyticsScope) {
  const r = rows<{ path: string; exits: number }>(
    await db.execute(sql`select s.exit_path path, count(*)::int exits from analytics_sessions s where ${sf(s)} group by 1 order by 2 desc limit 15`)
  );
  return r.map((x) => ({ path: x.path, exits: n(x.exits) }));
}

async function campaigns(s: AnalyticsScope) {
  const r = rows<{ campaign: string; ch: string; source: string; sessions: number; users: number }>(
    await db.execute(sql`
      select s.utm_campaign campaign, s.channel ch, max(s.utm_source) source, count(*)::int sessions, count(distinct s.anon_id)::int users
        from analytics_sessions s where ${sf(s)} and s.utm_campaign <> '' group by 1, 2 order by 5 desc limit 15`)
  );
  return r.map((x) => ({ campaign: x.campaign, channel: x.ch as Channel, source: x.source, sessions: n(x.sessions), users: n(x.users) }));
}

/** Recorrentes: ativos nos últimos 30 dias do período que usaram em 2+ dias. */
async function recurrent(s: AnalyticsScope, p: AnalyticsScope) {
  const q = async (to: Date) => {
    const [r] = rows<{ all: number; rec: number }>(
      await db.execute(sql`
        select count(*)::int "all", count(*) filter (where days >= 2)::int rec from (
          select s.anon_id, count(distinct (s.started_at at time zone ${TZ})::date) days
            from analytics_sessions s where ${sf(s, new Date(to.getTime() - 30 * 86_400_000), to)} group by 1) t`)
    );
    return n(r?.all) ? n(r?.rec) / n(r?.all) : null;
  };
  const [cur, prev] = await Promise.all([q(s.to), q(p.to)]);
  return { cur, prev };
}

async function frequency(s: AnalyticsScope) {
  const r = rows<{ days: number; users: number }>(
    await db.execute(sql`
      select days, count(*)::int users from (
        select s.anon_id, count(distinct (s.started_at at time zone ${TZ})::date)::int days from analytics_sessions s where ${sf(s)} group by 1
      ) t group by 1`)
  );
  const out: Record<Frequency, number> = { daily: 0, weekly: 0, monthly: 0, sporadic: 0 };
  for (const x of r) out[frequencyOf(n(x.days), spanDays(s))] += n(x.users);
  return out;
}

async function hours(s: AnalyticsScope) {
  const r = rows<{ dow: number; h: number; users: number }>(
    await db.execute(sql`
      select extract(isodow from s.started_at at time zone ${TZ})::int dow, extract(hour from s.started_at at time zone ${TZ})::int h, count(distinct s.anon_id)::int users
        from analytics_sessions s where ${sf(s)} group by 1, 2`)
  );
  return r.map((x) => ({ dow: n(x.dow), h: n(x.h), users: n(x.users) }));
}

async function techs(s: AnalyticsScope) {
  const q = async (col: "os" | "browser") =>
    rows<{ k: string; users: number }>(
      await db.execute(sql`select s.${sql.raw(col)} k, count(distinct s.anon_id)::int users from analytics_sessions s where ${sf(s)} group by 1 order by 2 desc limit 8`)
    ).map((x) => ({ name: x.k, users: n(x.users) }));
  const vw = rows<{ k: string; users: number }>(
    await db.execute(sql`
      select case when s.viewport_w < 480 then '< 480px' when s.viewport_w < 768 then '480–767px' when s.viewport_w < 1024 then '768–1023px'
                  when s.viewport_w < 1440 then '1024–1439px' else '≥ 1440px' end k, count(distinct s.anon_id)::int users
        from analytics_sessions s where ${sf(s)} and s.viewport_w > 0 group by 1 order by 2 desc`)
  ).map((x) => ({ name: x.k, users: n(x.users) }));
  const [os, browser] = await Promise.all([q("os"), q("browser")]);
  return { os, browser, viewport: vw };
}

async function deviceTrend(s: AnalyticsScope) {
  const r = rows<{ d: string; device: string; users: number }>(
    await db.execute(sql`select ${bucket(s, sql`s.started_at`)} d, s.device, count(distinct s.anon_id)::int users from analytics_sessions s where ${sf(s)} group by 1, 2 order by 1`)
  );
  return r.map((x) => ({ d: x.d, device: x.device, users: n(x.users) }));
}

/* ---- orquestração ---- */

export const DATASETS = [
  "daily",
  "totals",
  "mau",
  "wau",
  "configured",
  "csat",
  "funnel",
  "pages",
  "devices",
  "retention",
  "events",
  "eventTrend",
  "newUsers",
  "outcomes",
  "outcomesPrev",
  "channels",
  "entry",
  "exit",
  "campaigns",
  "recurrent",
  "frequency",
  "hours",
  "techs",
  "deviceTrend",
] as const;
export type Dataset = (typeof DATASETS)[number];

export interface AnalyticsData {
  daily?: Awaited<ReturnType<typeof dailySessions>>;
  totals?: Awaited<ReturnType<typeof totals>>;
  mau?: Awaited<ReturnType<typeof mauSeries>>;
  wau?: Awaited<ReturnType<typeof wauAvg>>;
  configured?: Awaited<ReturnType<typeof configured>>;
  csat?: Awaited<ReturnType<typeof csatPeriod>>;
  funnel?: Awaited<ReturnType<typeof engagementFunnel>>;
  pages?: Awaited<ReturnType<typeof topPages>>;
  devices?: Awaited<ReturnType<typeof devices>>;
  retention?: Awaited<ReturnType<typeof retention>>;
  events?: Awaited<ReturnType<typeof topEvents>>;
  eventTrend?: Awaited<ReturnType<typeof eventTrend>>;
  newUsers?: Awaited<ReturnType<typeof newUsers>>;
  outcomes?: Awaited<ReturnType<typeof newUserOutcomes>>;
  outcomesPrev?: Awaited<ReturnType<typeof newUserOutcomes>>;
  channels?: Awaited<ReturnType<typeof channelSessions>>;
  entry?: Awaited<ReturnType<typeof entryPages>>;
  exit?: Awaited<ReturnType<typeof exitPages>>;
  campaigns?: Awaited<ReturnType<typeof campaigns>>;
  recurrent?: Awaited<ReturnType<typeof recurrent>>;
  frequency?: Awaited<ReturnType<typeof frequency>>;
  hours?: Awaited<ReturnType<typeof hours>>;
  techs?: Awaited<ReturnType<typeof techs>>;
  deviceTrend?: Awaited<ReturnType<typeof deviceTrend>>;
}

export interface DatasetOpts {
  pagesLimit?: number;
  eventsLimit?: number;
  /** eventos da tendência (os principais da lista de eventos) */
  trendEvents?: string[];
}

/** Calcula um dataset (eventTrend recebe a lista de eventos pronta em opts.trendEvents). */
export function runDataset(k: Dataset, s: AnalyticsScope, st: AnalyticsSettings, opts: DatasetOpts): Promise<unknown> {
  const p = prevScope(s);
  switch (k) {
    case "daily": return dailySessions(s, p);
    case "totals": return totals(s, p);
    case "mau": return mauSeries(s);
    case "wau": return wauAvg(s, p);
    case "configured": return configured(s, p, st);
    case "csat": return csatPeriod(s, p);
    case "funnel": return engagementFunnel(s, st);
    case "pages": return topPages(s, opts.pagesLimit ?? 10);
    case "devices": return devices(s);
    case "retention": return retention(s);
    case "events": return topEvents(s, opts.eventsLimit ?? 10);
    case "eventTrend": return eventTrend(s, opts.trendEvents ?? []);
    case "newUsers": return newUsers(s, p);
    case "outcomes": return newUserOutcomes(s, st);
    case "outcomesPrev": return newUserOutcomes(p, st);
    case "channels": return channelSessions(s);
    case "entry": return entryPages(s);
    case "exit": return exitPages(s);
    case "campaigns": return campaigns(s);
    case "recurrent": return recurrent(s, p);
    case "frequency": return frequency(s);
    case "hours": return hours(s);
    case "techs": return techs(s);
    case "deviceTrend": return deviceTrend(s);
  }
}

/** Quantos eventos entram na tendência (os primeiros da lista de eventos). */
export const TREND_EVENTS = 6;

/**
 * Busca os datasets pedidos em paralelo. `fetch` calcula um dataset; a tendência de eventos
 * depende da lista de eventos, então espera por ela.
 */
async function collect(want: Set<Dataset>, opts: DatasetOpts, fetch: (k: Dataset, opts: DatasetOpts) => Promise<unknown>): Promise<AnalyticsData> {
  const tasks: Partial<Record<Dataset, Promise<unknown>>> = {};
  for (const k of want) if (k !== "events" && k !== "eventTrend") tasks[k] = fetch(k, opts);
  if (want.has("events") || want.has("eventTrend")) {
    const ev = fetch("events", opts) as Promise<Awaited<ReturnType<typeof topEvents>>>;
    if (want.has("events")) tasks.events = ev;
    if (want.has("eventTrend")) tasks.eventTrend = ev.then((list) => fetch("eventTrend", { ...opts, trendEvents: list.slice(0, TREND_EVENTS).map((e) => e.name) }));
  }
  const out: AnalyticsData = {};
  const keys = Object.keys(tasks) as Dataset[];
  const vals = await Promise.all(keys.map((k) => tasks[k]));
  keys.forEach((k, i) => ((out as Record<string, unknown>)[k] = vals[i]));
  return out;
}

/** Busca só os datasets pedidos, em paralelo, direto no banco (exportação, relatórios). */
export async function getAnalytics(s: AnalyticsScope, st: AnalyticsSettings, want: Set<Dataset>, opts: { pagesLimit?: number; eventsLimit?: number } = {}) {
  return collect(want, opts, (k, o) => runDataset(k, s, st, o));
}

/* ---- leitura do painel, com cache ---- */

/** Recorte como a URL do painel o descreve: período relativo ("30d") ou datas do "custom". */
export interface PeriodScope {
  projectId: string;
  period: string;
  from?: string;
  to?: string;
  host?: string;
  device?: string;
}

/** Datas do recorte agora (sem início = 12 meses até o fim). */
export function resolvePeriod(p: PeriodScope): AnalyticsScope {
  const range = periodToRange(p.period, p.from, p.to);
  const to = range.to ?? new Date();
  const from = range.from ?? new Date(to.getTime() - 365 * 86_400_000);
  return { projectId: p.projectId, from, to, host: p.host, device: p.device };
}

/** Quanto tempo um dataset do painel vale antes de ser recalculado (em segundo plano). */
export const ANALYTICS_CACHE_SECONDS = 600;

/*
  No maior projeto (4 mi de telas em 30 dias) as consultas de telas e eventos leem ~2 GB e levam
  de 5 a 30 s; a aba Visão geral pede várias delas a cada clique. O cache é por dataset (abas
  diferentes reaproveitam o que têm em comum) e compartilhado entre instâncias (sharedCache).

  A chave usa o período como a URL o descreve ("30d"), não as datas: com o instante atual na
  chave, todo acesso seria um dado novo e o cache nunca acertaria. Para os períodos relativos
  entra também o dia de hoje (em Brasília), para "Hoje" não atravessar a meia-noite. Passado o
  prazo, quem abre recebe o valor guardado e o recálculo roda em segundo plano.

  `extra` leva só o que muda o resultado daquele dataset (eventos configurados, limite da lista),
  para as abas compartilharem o que é igual.
*/
const cachedDataset = sharedCache(
  async (k: string, projectId: string, period: string, from: string | undefined, to: string | undefined, host: string | undefined, device: string | undefined, _day: string, extra: string) => {
    void _day;
    const { st, opts } = JSON.parse(extra) as { st: AnalyticsSettings; opts: DatasetOpts };
    return runDataset(k as Dataset, resolvePeriod({ projectId, period, from, to, host, device }), { ...EMPTY, ...st }, opts);
  },
  "analytics-dataset-v1",
  ANALYTICS_CACHE_SECONDS
);

/** Só o que cada dataset usa das configurações e das opções (o resto não entra na chave). */
function datasetKey(k: Dataset, st: AnalyticsSettings, opts: DatasetOpts): string {
  const pick = (...keys: (keyof AnalyticsSettings)[]) => Object.fromEntries(keys.map((x) => [x, st[x]]));
  const extra =
    k === "configured" ? { st: pick("northStarEvent", "activationEvent", "taskStartEvent", "taskDoneEvent") }
    : k === "funnel" ? { st: pick("taskStartEvent", "taskDoneEvent") }
    : k === "outcomes" || k === "outcomesPrev" ? { st: pick("activationEvent") }
    : k === "pages" ? { opts: { pagesLimit: opts.pagesLimit ?? 10 } }
    : k === "events" ? { opts: { eventsLimit: opts.eventsLimit ?? 10 } }
    : k === "eventTrend" ? { opts: { trendEvents: opts.trendEvents ?? [] } }
    : {};
  return JSON.stringify({ st: {}, opts: {}, ...extra });
}

/**
 * O mesmo que getAnalytics, com o cache do Next (ver cachedDataset). É o caminho do painel quando
 * a tabela de resultados prontos (migração 0042) não existe: ver lib/db/analytics-panel.ts.
 */
export async function getAnalyticsSharedCached(p: PeriodScope, st: AnalyticsSettings, want: Set<Dataset>, opts: { pagesLimit?: number; eventsLimit?: number } = {}) {
  const custom = p.period === "custom";
  const day = custom ? "" : startOfTodayBR().toISOString();
  return collect(want, opts, (k, o) =>
    cachedDataset(k, p.projectId, p.period, custom ? p.from : undefined, custom ? p.to : undefined, p.host, p.device, day, datasetKey(k, st, o))
  );
}

/* ---------- visões salvas ---------- */

export interface SavedView {
  id: string;
  name: string;
  goal: string;
  shared: boolean;
  mine: boolean;
  config: ViewConfig;
  updatedAt: string;
}

export async function listViews(projectId: string, userId: string): Promise<SavedView[]> {
  const r = await db
    .select()
    .from(analyticsViews)
    .where(and(eq(analyticsViews.projectId, projectId), eq(analyticsViews.userId, userId)))
    .orderBy(desc(analyticsViews.updatedAt));
  return r.map((v) => ({
    id: v.id,
    name: v.name,
    goal: v.goal,
    shared: v.shared,
    mine: v.userId === userId,
    config: parseViewConfig(v.config),
    updatedAt: v.updatedAt.toISOString(),
  }));
}

export async function createView(projectId: string, userId: string, input: { name: string; goal: string; shared: boolean; config: ViewConfig }) {
  const id = analyticsViewId();
  await db.insert(analyticsViews).values({ id, projectId, userId, ...input });
  return id;
}

export async function updateView(projectId: string, userId: string, id: string, input: { name: string; goal: string; shared: boolean; config: ViewConfig }) {
  await db
    .update(analyticsViews)
    .set({ ...input, updatedAt: new Date() })
    .where(and(eq(analyticsViews.id, id), eq(analyticsViews.projectId, projectId), eq(analyticsViews.userId, userId)));
}

export async function deleteView(projectId: string, userId: string, id: string) {
  await db.delete(analyticsViews).where(and(eq(analyticsViews.id, id), eq(analyticsViews.projectId, projectId), eq(analyticsViews.userId, userId)));
}

/* ---------- usuários ---------- */

export const USER_SEGMENTS = ["all", "identified", "anonymous", "new", "returning"] as const;
export type UserSegment = (typeof USER_SEGMENTS)[number];
export const USER_SORTS = ["recent", "sessions", "time", "pages", "days", "first", "name"] as const;
export type UserSort = (typeof USER_SORTS)[number];

export interface UserRow {
  /** quem é a pessoa: "u:<id do produto>", "e:<e-mail>" ou "a:<id anônimo>" (abre o perfil) */
  key: string;
  /** navegador mais recente da pessoa */
  anonId: string;
  /** em quantos navegadores ela apareceu */
  browsers: number;
  userId: string | null;
  email: string | null;
  name: string | null;
  avatar: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  channel: Channel;
  landing: string;
  device: string;
  os: string;
  browser: string;
  sessions: number;
  pageviews: number;
  ms: number;
  days: number;
  events: number;
}

const PAGE_SIZE = 25;

/*
  PESSOA, não navegador. Cada sessão pertence a uma pessoa:
    1. o estudante gravado NA SESSÃO (Luumu.identify durante ela);
    2. sessão anônima: quem está identificado no navegador;
    3. sem id do produto: o e-mail do navegador; sem nada: o próprio navegador.
  Assim o estudante que usa a casa e o laboratório da escola aparece uma vez, com tudo; e a sessão
  de um colega num computador compartilhado não entra no perfil de quem usou o computador por
  último. Chave: "u:<id>", "e:<e-mail>", "a:<id anônimo>".
*/
const personKey = sql`case when s.user_id is not null then 'u:' || s.user_id
                           when u.user_id is not null then 'u:' || u.user_id
                           when u.user_email is not null then 'e:' || lower(u.user_email)
                           else 'a:' || s.anon_id end`;

/**
 * Pessoas ativas no período (com sessão no recorte), com o que fizeram NELE. Busca por
 * nome, e-mail, ID do produto ou ID anônimo; segmentos e ordenação no banco; 25 por página.
 */
export async function listAnalyticsUsers(
  s: AnalyticsScope,
  opts: { q?: string; segment?: UserSegment; sort?: UserSort; dir?: "asc" | "desc"; page?: number; pageSize?: number }
): Promise<{ rows: UserRow[]; total: number; page: number; pages: number }> {
  const page = Math.max(1, opts.page ?? 1);
  // exportação pede tudo de uma vez (com teto)
  const size = Math.min(10_000, Math.max(1, opts.pageSize ?? PAGE_SIZE));
  const q = (opts.q ?? "").trim().slice(0, 80).toLowerCase();
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const seg = opts.segment ?? "all";
  // coluna escolhida no sentido pedido; desempate pela atividade mais recente
  const dir = sql.raw(opts.dir === "asc" ? "asc" : "desc");
  const col = {
    recent: sql`p.last`,
    sessions: sql`p.sessions`,
    time: sql`p.ms`,
    pages: sql`p.pv`,
    days: sql`p.days`,
    first: sql`p.first_seen`,
    name: sql`lower(coalesce(p.user_name, p.user_email, p.user_id))`,
  }[opts.sort ?? "recent"];
  const order = sql`${col} ${dir} nulls last, p.last desc`;
  const P = s.projectId;

  const r = rows<Record<string, unknown>>(
    await db.execute(sql`
      with ses as (
        select s.id, s.anon_id, s.started_at, s.last_seen_at, s.pageviews, s.duration_ms, s.device, s.os, s.browser, ${personKey} pk
          from analytics_sessions s left join analytics_users u on u.project_id = s.project_id and u.anon_id = s.anon_id
         where ${sf(s)}
      ), act as (
        select pk, count(*)::int sessions, coalesce(sum(pageviews), 0)::int pv, coalesce(sum(duration_ms), 0)::bigint ms,
               count(distinct (started_at at time zone ${TZ})::date)::int days, max(last_seen_at) last, min(started_at) first_act,
               array_agg(distinct anon_id) anons, array_agg(id) sids,
               (array_agg(device order by started_at desc))[1] device, (array_agg(os order by started_at desc))[1] os,
               (array_agg(browser order by started_at desc))[1] browser
          from ses group by pk
      ), cand as (
        select a.pk, u.project_id, u.anon_id, u.user_id, u.user_email, u.user_name, u.user_avatar, u.first_seen_at, u.last_seen_at, u.first_channel, u.first_landing
          from act a join analytics_users u on u.project_id = ${P} and u.user_id = substr(a.pk, 3) where a.pk like 'u:%'
        union all
        select a.pk, u.project_id, u.anon_id, u.user_id, u.user_email, u.user_name, u.user_avatar, u.first_seen_at, u.last_seen_at, u.first_channel, u.first_landing
          from act a join analytics_users u on u.project_id = ${P} and u.user_id is null and lower(u.user_email) = substr(a.pk, 3) where a.pk like 'e:%'
        union all
        select a.pk, u.project_id, u.anon_id, u.user_id, u.user_email, u.user_name, u.user_avatar, u.first_seen_at, u.last_seen_at, u.first_channel, u.first_landing
          from act a join analytics_users u on u.project_id = ${P} and u.anon_id = substr(a.pk, 3) where a.pk like 'a:%'
      ), who as (
        -- o navegador mais recente representa a pessoa (nome, foto, e-mail); a 1ª visita é a mais antiga de todos
        select distinct on (pk) pk, project_id, anon_id, user_id, user_email, user_name, user_avatar, first_channel, first_landing,
               min(first_seen_at) over (partition by pk) first_seen, max(last_seen_at) over (partition by pk) u_last, count(*) over (partition by pk)::int n
          from cand order by pk, last_seen_at desc
      ), p as (
        select a.*, u.anon_id rep_anon,
               coalesce(u.user_id, case when a.pk like 'u:%' then substr(a.pk, 3) end) user_id,
               coalesce(u.user_email, case when a.pk like 'e:%' then substr(a.pk, 3) end) user_email,
               ${personal("user_name")} user_name, u.user_avatar, least(u.first_seen, a.first_act) first_seen, greatest(u.u_last, a.last) last_all,
               coalesce(u.first_channel, 'direct') first_channel, coalesce(u.first_landing, '') first_landing,
               greatest(coalesce(u.n, 0), cardinality(a.anons))::int browsers
          from act a left join who u on u.pk = a.pk
      )
      select p.pk, coalesce(p.rep_anon, p.anons[1]) anon_id, p.anons, p.sids, p.browsers, p.user_id, p.user_email, p.user_name, p.user_avatar,
             ${isoTs(sql`p.first_seen`)} first_seen, ${isoTs(sql`p.last_all`)} last_seen,
             p.first_channel, p.first_landing, p.device, p.os, p.browser, p.sessions, p.pv, p.ms, p.days,
             count(*) over ()::int total
        from p
       where true
         ${q ? sql`and (lower(coalesce(p.user_name, '')) like ${like} escape '\\' or lower(coalesce(p.user_email, '')) like ${like} escape '\\'
                    or lower(coalesce(p.user_id, '')) like ${like} escape '\\'
                    or exists (select 1 from unnest(p.anons) x where lower(x) like ${like} escape '\\'))` : sql``}
         ${seg === "identified" ? sql`and p.user_id is not null` : seg === "anonymous" ? sql`and p.user_id is null` : sql``}
         ${seg === "new" ? sql`and p.first_seen >= ${iso(s.from)}::timestamptz` : seg === "returning" ? sql`and p.first_seen < ${iso(s.from)}::timestamptz` : sql``}
       order by ${order}
       limit ${size} offset ${(page - 1) * size}`)
  );

  /*
    Eventos no período só para as pessoas desta página (barato), pelas SESSÕES de cada uma: por
    navegador, as ações de um colega no computador compartilhado entrariam na conta.
  */
  const sessionsOf = new Map(r.map((x) => [String(x.pk), (x.sids as string[] | null) ?? []]));
  const ids = [...sessionsOf.values()].flat();
  const plan = ids.length ? await rollupPlan(s.from, s.to) : null;
  const ev = ids.length
    ? rows<{ session_id: string; n: number }>(
        await db.execute(plan ? rollupQueries.sessionEvents(s, plan, ids) : sql`
          select p.session_id, coalesce(sum(cardinality(p.events)), 0)::int n from analytics_pageviews p
           where ${pf(s)} and p.session_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) group by 1`)
      )
    : [];
  const evBy = new Map(ev.map((x) => [x.session_id, n(x.n)]));
  const total = n(r[0]?.total);
  return {
    rows: r.map((x) => ({
      key: String(x.pk),
      anonId: String(x.anon_id),
      browsers: n(x.browsers),
      userId: (x.user_id as string) ?? null,
      email: (x.user_email as string) ?? null,
      name: (x.user_name as string) ?? null,
      avatar: (x.user_avatar as string) ?? null,
      firstSeenAt: String(x.first_seen),
      lastSeenAt: String(x.last_seen),
      channel: x.first_channel as Channel,
      landing: String(x.first_landing ?? ""),
      device: String(x.device ?? "desktop"),
      os: String(x.os ?? ""),
      browser: String(x.browser ?? ""),
      sessions: n(x.sessions),
      pageviews: n(x.pv),
      ms: n(x.ms),
      days: n(x.days),
      events: (sessionsOf.get(String(x.pk)) ?? []).reduce((a, id) => a + (evBy.get(id) ?? 0), 0),
    })),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / size)),
  };
}

/**
 * Quem é a pessoa de uma chave da lista e o filtro das sessões dela (alias s). Mesma regra da
 * lista (ver personKey): as sessões com o id dela gravado (em qualquer navegador) e as anônimas
 * dos navegadores dela. Sessão de OUTRO estudante num navegador com a etiqueta dela (computador
 * compartilhado) fica de fora.
 */
async function personScope(projectId: string, key: string) {
  const who = parsePersonKey(key);
  if (!who) return null;

  // navegador anônimo que já tem estudante: abre o perfil do estudante
  let person = who;
  if (who.kind === "a") {
    const [b] = await db
      .select({ userId: analyticsUsers.userId, email: analyticsUsers.userEmail })
      .from(analyticsUsers)
      .where(and(eq(analyticsUsers.projectId, projectId), eq(analyticsUsers.anonId, who.value)))
      .limit(1);
    if (b?.userId) person = { kind: "u", value: b.userId };
    else if (b?.email) person = { kind: "e", value: b.email.toLowerCase() };
  }

  // os navegadores com a etiqueta desta pessoa, do mais recente ao mais antigo
  const browsers = await db
    .select()
    .from(analyticsUsers)
    .where(
      and(
        eq(analyticsUsers.projectId, projectId),
        person.kind === "u"
          ? eq(analyticsUsers.userId, person.value)
          : person.kind === "e"
            ? and(isNull(analyticsUsers.userId), sql`lower(${analyticsUsers.userEmail}) = ${person.value}`)
            : eq(analyticsUsers.anonId, person.value)
      )
    )
    .orderBy(desc(analyticsUsers.lastSeenAt))
    .limit(50);
  if (!browsers.length && person.kind !== "u") return null;
  const anons = browsers.map((b) => b.anonId);
  const anonIn = anons.length ? sql`s.anon_id in (${sql.join(anons.map((x) => sql`${x}`), sql`, `)})` : sql`false`;
  const mine =
    person.kind === "u"
      ? sql`s.project_id = ${projectId} and (s.user_id = ${person.value} or (s.user_id is null and ${anonIn}))`
      : sql`s.project_id = ${projectId} and ${anonIn} and s.user_id is null`;
  return { person, browsers, mine };
}

/** Sessões por página na linha do tempo do perfil. */
export const PROFILE_SESSIONS = 20;
const WINDOW_MARGIN = 10 * 60_000;

/*
  Telas de algumas sessões: cada sessão só na janela de tempo dela (índice por data). Uma janela
  única, da primeira à última sessão, lia semanas de telas do projeto inteiro para um estudante
  que usa pouco; por navegador, lia todas.
*/
async function pagesOf(projectId: string, ses: { id: string; started: string; last: string }[], filter: SQL = sql``) {
  if (!ses.length) return [];
  const windows = ses.map(
    (x) => sql`(p.session_id = ${x.id} and p.created_at >= ${iso(new Date(Date.parse(x.started) - WINDOW_MARGIN))}::timestamptz
                and p.created_at <= ${iso(new Date(Date.parse(x.last) + WINDOW_MARGIN))}::timestamptz)`
  );
  return rows<{ session_id: string; path: string; at: string; duration_ms: number; events: string[] }>(
    await db.execute(sql`
      select p.session_id, p.path, ${isoTs(sql`p.created_at`)} at, p.duration_ms, p.events
        from analytics_pageviews p
       where p.project_id = ${projectId} and (${sql.join(windows, sql` or `)})${filter}
       order by p.created_at desc limit ${ses.length * 40}`)
  );
}

/** Uma página da linha do tempo (as sessões mais recentes antes de `before`), com as telas. */
async function timeline(projectId: string, mine: SQL, before?: string) {
  const ses = rows<Record<string, unknown>>(
    await db.execute(sql`
      select s.id, s.anon_id, ${isoTs(sql`s.started_at`)} started, ${isoTs(sql`s.last_seen_at`)} last, s.device, s.os, s.browser, s.channel, s.referrer, s.utm_campaign,
             s.landing_path, s.exit_path, s.pageviews, s.duration_ms, s.host
        from analytics_sessions s where ${mine}${before ? sql` and s.started_at < ${before}::timestamptz` : sql``}
       order by s.started_at desc limit ${PROFILE_SESSIONS}`)
  );
  const pv = await pagesOf(projectId, ses.map((x) => ({ id: String(x.id), started: String(x.started), last: String(x.last) })));
  const bySession = new Map<string, { path: string; at: string; ms: number; events: string[] }[]>();
  for (const p of pv) {
    const list = bySession.get(p.session_id) ?? [];
    list.push({ path: p.path, at: p.at, ms: n(p.duration_ms), events: p.events ?? [] });
    bySession.set(p.session_id, list);
  }
  return {
    pv,
    anonId: ses[0]?.anon_id ? String(ses[0].anon_id) : null,
    sessions: ses.map((x) => ({
      id: String(x.id),
      startedAt: String(x.started),
      lastSeenAt: String(x.last),
      device: String(x.device),
      os: String(x.os),
      browser: String(x.browser),
      channel: x.channel as Channel,
      referrer: String(x.referrer ?? ""),
      campaign: String(x.utm_campaign ?? ""),
      host: String(x.host ?? ""),
      pageviews: n(x.pageviews),
      ms: n(x.duration_ms),
      pages: (bySession.get(String(x.id)) ?? []).slice().reverse(),
    })),
  };
}

export type ProfileSession = Awaited<ReturnType<typeof timeline>>["sessions"][number];

/** Mais sessões da linha do tempo do perfil (botão "Carregar mais"). */
export async function getAnalyticsUserSessions(projectId: string, key: string, before: string): Promise<ProfileSession[]> {
  const scope = await personScope(projectId, key);
  if (!scope || !Number.isFinite(Date.parse(before))) return [];
  return (await timeline(projectId, scope.mine, new Date(before).toISOString())).sessions;
}

/*
  Provas, tarefas e estudos de TODO o histórico guardado da pessoa (lib/analytics/journey.ts):
    - dias já fechados: do resumo diário (analytics_session_days), pelas sessões dela — índice
      (project_id, session_id), migração 0050; poucas linhas mesmo com anos de uso;
    - dias que o cron ainda não resumiu (hoje, às vezes ontem): das telas, na janela de cada
      sessão desses dias.
  Só as telas que são etapa de alguma atividade saem do banco.
*/
async function personJourney(projectId: string, mine: SQL): Promise<JourneyRow[]> {
  const paths = sql.join(JOURNEY_PATHS.map((x) => sql`${x}`), sql`, `);
  let lastDone: string | null = null;
  try {
    lastDone = rows<{ d: string | null }>(await db.execute(sql`select to_char(max(day), 'YYYY-MM-DD') d from analytics_rollup_days`))[0]?.d ?? null;
  } catch {
    // sem o resumo diário (migração 0041): só as telas, abaixo
  }
  const cut = lastDone ? dayStart(addDays(lastDone, 1)) : null;

  const rolled = lastDone
    ? rows<{ session_id: string; started: string; path: string; c: number }>(
        await db.execute(sql`
          select s.id session_id, ${isoTs(sql`s.started_at`)} started, u.path, sum(u.c)::int c
            from analytics_sessions s
            join analytics_session_days r on r.project_id = s.project_id and r.session_id = s.id and r.day <= ${lastDone}::date
            cross join lateral unnest(r.paths, r.path_counts) u(path, c)
           where ${mine} and u.path in (${paths})
           group by 1, 2, 3`)
      )
    : [];

  // sessões com telas depois do último dia resumido (sem resumo: as mais recentes)
  const tail = rows<{ id: string; started: string; last: string }>(
    await db.execute(sql`
      select s.id, ${isoTs(sql`s.started_at`)} started, ${isoTs(sql`s.last_seen_at`)} last
        from analytics_sessions s where ${mine}${cut ? sql` and s.last_seen_at >= ${iso(cut)}::timestamptz` : sql``}
       order by s.started_at desc limit 100`)
  );
  const raw = await pagesOf(projectId, tail, sql` and p.path in (${paths})${cut ? sql` and p.created_at >= ${iso(cut)}::timestamptz` : sql``}`);
  const startedOf = new Map(tail.map((x) => [x.id, x.started]));

  return [
    ...rolled.map((r) => ({ sessionId: r.session_id, at: r.started, path: r.path, count: n(r.c) })),
    ...raw.map((p) => ({ sessionId: p.session_id, at: startedOf.get(p.session_id) ?? p.at, path: p.path, count: 1 })),
  ];
}

/**
 * Perfil de uma PESSOA (mesma regra da lista, ver personKey): quem é, provas/tarefas/estudos de
 * todo o histórico, linha do tempo de sessões em todos os navegadores dela, telas, ações e
 * respostas de pesquisa.
 */
export async function getAnalyticsUserProfile(projectId: string, key: string) {
  const scope = await personScope(projectId, key);
  if (!scope) return null;
  const { person, browsers, mine } = scope;

  const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
  const [tl, totals, activity, surveys, journey] = await Promise.all([
    timeline(projectId, mine),
    db.execute(sql`
      select count(*)::int sessions, coalesce(sum(s.pageviews), 0)::int pv, coalesce(sum(s.duration_ms), 0)::bigint ms,
             count(distinct (s.started_at at time zone ${TZ})::date)::int days, ${isoTs(sql`max(s.last_seen_at)`)} last,
             ${isoTs(sql`min(s.started_at)`)} first, count(distinct s.anon_id)::int browsers
        from analytics_sessions s where ${mine}`),
    db.execute(sql`
      select ${day(sql`s.started_at`)} d, count(*)::int sessions, coalesce(sum(s.duration_ms), 0)::bigint ms
        from analytics_sessions s where ${mine} and s.started_at >= ${since}::timestamptz
       group by 1 order by 1`),
    // respostas de pesquisa da mesma pessoa (pelo ID do Luumu.identify)
    person.kind === "u"
      ? db.execute(sql`
          select r.id, r.score, r.sentiment, ${isoTs(sql`r.created_at`)} at, sv.name survey, sv.id survey_id
            from responses r join surveys sv on sv.id = r.survey_id
           where sv.project_id = ${projectId} and r.respondent = ${person.value}
           order by r.created_at desc limit 10`)
      : Promise.resolve({ rows: [] }),
    personJourney(projectId, mine),
  ]);
  const t = rows<Record<string, unknown>>(totals)[0] ?? {};
  if (!browsers.length && !tl.sessions.length) return null;

  const pageCount = new Map<string, number>();
  const eventCount = new Map<string, number>();
  for (const p of tl.pv) {
    pageCount.set(p.path, (pageCount.get(p.path) ?? 0) + 1);
    for (const e of p.events ?? []) eventCount.set(e, (eventCount.get(e) ?? 0) + 1);
  }

  // o navegador mais recente representa a pessoa; a 1ª visita é a mais antiga de todos
  const rep = browsers[0];
  const firstSeen = [...browsers.map((b) => b.firstSeenAt.getTime()), ...(t.first ? [Date.parse(String(t.first))] : [])];
  const lastSession = t.last ? String(t.last) : null;
  const lastSeenAt = lastSession && (!rep || Date.parse(lastSession) > rep.lastSeenAt.getTime()) ? lastSession : (rep?.lastSeenAt.toISOString() ?? lastSession ?? "");

  // mesma regra da lista: valor compartilhado por outras pessoas não é deste usuário
  const [own] = rep
    ? rows<{ name: string | null; avatar: string | null }>(
        await db.execute(sql`select ${personal("user_name")} "name", u.user_avatar avatar from analytics_users u where u.project_id = ${projectId} and u.anon_id = ${rep.anonId}`)
      )
    : [];
  return {
    key: `${person.kind}:${person.value}`,
    anonId: rep?.anonId ?? tl.anonId ?? "",
    /** navegadores em que a pessoa apareceu */
    browsers: Math.max(browsers.length, n(t.browsers)),
    userId: person.kind === "u" ? person.value : null,
    email: rep?.userEmail ?? (person.kind === "e" ? person.value : null),
    name: own?.name ?? null,
    avatar: own?.avatar ?? null,
    firstSeenAt: new Date(Math.min(...firstSeen)).toISOString(),
    lastSeenAt,
    channel: (rep?.firstChannel ?? "direct") as Channel,
    source: rep?.firstSource ?? "",
    campaign: rep?.firstCampaign ?? "",
    landing: rep?.firstLanding ?? "",
    totals: { sessions: n(t.sessions), pageviews: n(t.pv), ms: n(t.ms), days: n(t.days) },
    /** provas, tarefas e estudos de todo o histórico guardado, desde `since` */
    journey: { activities: summarizeJourney(journey), since: t.first ? String(t.first) : null },
    activity: rows<{ d: string; sessions: number; ms: number }>(activity).map((a) => ({ d: a.d, sessions: n(a.sessions), ms: n(a.ms) })),
    sessions: tl.sessions,
    topEvents: [...eventCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([name, c]) => ({ name, n: c })),
    topPages: [...pageCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([path, c]) => ({ path, n: c })),
    responses: rows<{ id: string; score: number | null; sentiment: string | null; at: string; survey: string; survey_id: string }>(surveys).map((x) => ({
      id: x.id,
      score: x.score === null ? null : Number(x.score),
      sentiment: x.sentiment,
      at: x.at,
      survey: x.survey,
      surveyId: x.survey_id,
    })),
  };
}

export type AnalyticsUserProfile = NonNullable<Awaited<ReturnType<typeof getAnalyticsUserProfile>>>;
