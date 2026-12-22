"use client";

import { useEffect, useState, useTransition } from "react";
import { Area, AreaChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, BarChart3, Calendar, Download, Info, Layers, Loader2, Monitor, MousePointerClick, ShieldCheck, TrendingDown, TrendingUp, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { Select } from "@/components/ui/Input";
import { getUsageReportAction, type UsagePeriod } from "@/app/(app)/accessibility/actions";
import { usageReportCsv, type UsageReport } from "@/lib/accessibility/usage-report";

const PERIODS: { value: UsagePeriod; label: string }[] = [
  { value: "7d", label: "Últimos 7 dias" },
  { value: "30d", label: "Últimos 30 dias" },
  { value: "90d", label: "Últimos 90 dias" },
];

const fmt = (n: number) => n.toLocaleString("pt-BR");
const fmtDec = (n: number) => n.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
const axis = { fontSize: 11, fill: "var(--text-mut)", fontFamily: "var(--font-mono)" };

/**
 * Aba Relatórios do plugin: quantos estudantes usam, quantas vezes abrem, quais recursos e em que
 * plataforma (lib/accessibility/usage-report.ts). Só contagens anônimas — ver lib/accessibility/usage.ts.
 */
export function ReportsTab({
  hosts,
  load = getUsageReportAction,
}: {
  hosts: string[];
  /** de onde vem o relatório (padrão: a server action; testes e demonstração passam outro) */
  load?: typeof getUsageReportAction;
}) {
  const [period, setPeriod] = useState<UsagePeriod>("30d");
  const [host, setHost] = useState("");
  const [state, setState] = useState<{ report: UsageReport } | { error: string; missing?: boolean } | null>(null);
  const [loading, start] = useTransition();

  useEffect(() => {
    start(async () => {
      const r = await load({ period, host: host || undefined });
      setState(r.ok ? { report: r.report } : { error: r.error, missing: r.missing });
    });
  }, [period, host, load]);

  const report = state && "report" in state ? state.report : null;
  const periodLabel = PERIODS.find((p) => p.value === period)!.label;

  function exportCsv() {
    if (!report) return;
    const csv = usageReportCsv(report, { period: periodLabel, host: host || "Todas as plataformas" });
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `relatorio-acessibilidade-${period}${host ? `-${host}` : ""}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="flex flex-col gap-4">
      {/* título + filtros */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-brand text-accent">
            <BarChart3 className="size-5" />
          </span>
          <div className="min-w-0">
            <h2 className="font-display text-xl font-bold tracking-tight">Relatórios de acessibilidade</h2>
            <p className="mt-0.5 text-sm text-fg-mut">Acompanhe o uso dos recursos de acessibilidade e a adoção entre os estudantes.</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={period} onChange={(e) => setPeriod(e.target.value as UsagePeriod)} aria-label="Período" icon={<Calendar />} className="w-auto min-w-[180px] py-2 text-sm">
            {PERIODS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </Select>
          {hosts.length > 1 && (
            <Select value={host} onChange={(e) => setHost(e.target.value)} aria-label="Plataforma" icon={<Layers />} className="w-auto min-w-[210px] py-2 text-sm">
              <option value="">Todas as plataformas</option>
              {hosts.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </Select>
          )}
          <button
            type="button"
            onClick={exportCsv}
            disabled={!report || report.empty}
            className="inline-flex items-center gap-2 rounded-xl border border-line-strong bg-bg-elev px-3.5 py-2 text-sm font-semibold text-accent transition hover:border-accent disabled:opacity-40"
          >
            <Download className="size-4" /> Exportar relatório
          </button>
        </div>
      </div>

      {!state ? (
        <Skeleton />
      ) : "error" in state ? (
        <Notice tone="warn" title={state.missing ? "Relatórios ainda indisponíveis" : "Não foi possível carregar"} text={state.error} />
      ) : (
        <div className={cn("flex flex-col gap-4 transition-opacity", loading && "opacity-60")} aria-busy={loading}>
          {state.report.empty && (
            <Notice
              tone="info"
              title="Ainda não há uso registrado neste período"
              text="Os números aparecem assim que os estudantes tiverem o plugin disponível e começarem a usá-lo. A contagem começou com a versão do plugin publicada em dezembro de 2026."
            />
          )}
          <Kpis r={state.report} />
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            <FeatureUsage r={state.report} />
            <Adoption r={state.report} />
          </div>
          <Platforms r={state.report} />
          <p className="flex items-start gap-2 text-xs leading-relaxed text-fg-mut">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-sucesso" />
            Contagens anônimas: cada estudante vira um código embaralhado. Nomes, IDs e e-mails não são guardados, e nada aqui identifica quem usou cada recurso.
          </p>
        </div>
      )}
      {loading && !state && <span className="sr-only">Carregando o relatório…</span>}
    </div>
  );
}

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <section className={cn("rounded-2xl border border-line bg-bg-elev p-5 shadow-[var(--shadow-sm)]", className)}>{children}</section>;
}

/** Variação contra o período anterior: seta + número (a cor nunca vem sozinha). */
function Delta({ value, unit = "%" }: { value: number | null; unit?: string }) {
  if (value == null) return <span className="text-xs font-medium text-fg-mut">sem base anterior</span>;
  const up = value > 0;
  const flat = value === 0;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold",
        flat ? "bg-bg-sunken text-fg-soft" : up ? "bg-[#DCFCE7] text-[#15803d] dark:bg-sucesso/20 dark:text-[#4ade80]" : "bg-[#FEE2E2] text-[#b91c1c] dark:bg-erro/20 dark:text-[#fca5a5]"
      )}
      title="Em relação ao período anterior de mesmo tamanho"
    >
      {!flat && <Icon className="size-3.5" aria-hidden />}
      {up ? "+" : ""}
      {fmtDec(value)}
      {unit}
    </span>
  );
}

function Kpis({ r }: { r: UsageReport }) {
  const items = [
    {
      icon: Users,
      label: "Estudantes com uso",
      value: fmt(r.students.value),
      delta: r.students.delta,
      sub: r.students.reachedPct != null ? `${r.students.reachedPct}% dos estudantes alcançados (de ${fmt(r.students.reached)})` : "Nenhum estudante alcançado no período",
    },
    {
      icon: MousePointerClick,
      label: "Acessos ao plugin",
      value: fmt(r.opens.value),
      delta: r.opens.delta,
      sub: r.opens.perStudent != null ? `Média de ${fmtDec(r.opens.perStudent)} acessos por estudante` : "Vezes que o painel foi aberto",
    },
    {
      icon: Layers,
      label: "Recursos utilizados",
      value: fmt(r.features.value),
      delta: undefined,
      sub: r.features.allUsed ? "Todos os recursos ativos tiveram uso" : `de ${fmt(r.features.active)} recursos ativos no plugin`,
    },
  ];
  return (
    <div className="grid gap-4 md:grid-cols-3">
      {items.map((k) => (
        <Card key={k.label} className="flex items-start gap-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-surface-brand text-accent">
            <k.icon className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-fg-soft">{k.label}</p>
            <p className="mt-1 flex flex-wrap items-center gap-2">
              <span className="font-display text-3xl font-extrabold tracking-tight tabular-nums">{k.value}</span>
              {k.delta !== undefined && <Delta value={k.delta} />}
            </p>
            <p className="mt-1 text-xs text-fg-mut">{k.sub}</p>
          </div>
        </Card>
      ))}
    </div>
  );
}

/** Ativações por recurso: total em destaque + lista ranqueada com barras numa cor só. */
function FeatureUsage({ r }: { r: UsageReport }) {
  const [all, setAll] = useState(false);
  const rows = all ? r.breakdown : r.breakdown.slice(0, 9);
  const max = r.breakdown[0]?.n ?? 0;
  return (
    <Card>
      <h3 className="font-display text-lg font-bold tracking-tight">Uso dos recursos</h3>
      <p className="mt-0.5 text-sm text-fg-mut">Quantas vezes cada recurso foi ligado pelos estudantes.</p>
      {r.breakdown.length === 0 ? (
        <p className="mt-6 text-sm text-fg-mut">Nenhum recurso foi ligado no período.</p>
      ) : (
        <div className="mt-4 grid gap-5 sm:grid-cols-[140px_minmax(0,1fr)] sm:items-center">
          <div className="flex flex-col items-center justify-center rounded-2xl bg-surface-brand/50 px-4 py-6 text-center">
            <span className="font-display text-4xl font-extrabold tracking-tight tabular-nums">{fmt(r.breakdownTotal)}</span>
            <span className="mt-1 text-sm text-fg-soft">ativações</span>
            <span className="mt-2 text-xs text-fg-mut">{r.breakdown.length} {r.breakdown.length === 1 ? "recurso" : "recursos"}</span>
          </div>
          <div className="min-w-0">
            <table className="w-full text-sm">
              <caption className="sr-only">Ativações por recurso no período</caption>
              <thead>
                <tr className="border-b border-line text-left text-xs text-fg-mut">
                  <th scope="col" className="py-2 pr-2 font-semibold">Recurso</th>
                  <th scope="col" className="w-px whitespace-nowrap px-2 py-2 text-right font-semibold">Ativações</th>
                  <th scope="col" className="w-px whitespace-nowrap px-2 py-2 text-right font-semibold">% do total</th>
                  <th scope="col" className="hidden w-[22%] py-2 pl-2 md:table-cell">
                    <span className="sr-only">Proporção</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((b) => (
                  <tr key={b.id} className="border-b border-line/60 last:border-0">
                    <th scope="row" className="py-2 pr-2 text-left font-medium leading-snug">
                      {b.label}
                    </th>
                    <td className="px-2 py-2 text-right tabular-nums">{fmt(b.n)}</td>
                    <td className="px-2 py-2 text-right tabular-nums text-fg-soft">{fmtDec(b.pct)}%</td>
                    <td className="hidden py-2 pl-2 md:table-cell" aria-hidden>
                      <span className="block h-2 overflow-hidden rounded-full bg-bg-sunken">
                        <span className="block h-full rounded-full bg-accent" style={{ width: `${max ? Math.max(3, (b.n / max) * 100) : 0}%` }} />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {r.breakdown.length > 9 && (
              <button type="button" onClick={() => setAll((v) => !v)} className="mt-2 text-xs font-semibold text-accent hover:underline">
                {all ? "Mostrar menos" : `Ver todos os ${r.breakdown.length} recursos`}
              </button>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

/** Adoção semana a semana (% dos estudantes alcançados que usaram), com o último valor rotulado. */
function Adoption({ r }: { r: UsageReport }) {
  // o cartão acompanha a altura do vizinho (Uso dos recursos): o gráfico ocupa o espaço que sobra
  const data = r.adoption.map((a) => ({ label: a.label, pct: a.pct, users: a.users, reached: a.reached }));
  const lastIdx = data.reduce((acc, d, i) => (d.pct != null ? i : acc), -1);
  const hasData = lastIdx >= 0;
  return (
    <Card className="flex flex-col">
      <h3 className="font-display text-lg font-bold tracking-tight">Adoção do plugin</h3>
      <p className="mt-0.5 text-sm text-fg-mut">% dos estudantes com o plugin disponível que usaram, por semana.</p>
      {hasData ? (
        <div className="mt-4 h-[240px] min-h-[240px] xl:h-auto xl:flex-1">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 26, right: 18, left: -6, bottom: 0 }}>
              <defs>
                <linearGradient id="a11y-adoption-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--luumu-roxo)" stopOpacity={0.22} />
                  <stop offset="100%" stopColor="var(--luumu-roxo)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} dy={8} interval="preserveStartEnd" minTickGap={16} padding={{ left: 8, right: 8 }} />
              <YAxis tick={axis} axisLine={false} tickLine={false} width={48} domain={[0, 100]} ticks={[0, 20, 40, 60, 80, 100]} tickFormatter={(v) => `${v}%`} />
              <Tooltip
                cursor={{ stroke: "var(--text-mut)", strokeDasharray: "4 4" }}
                content={({ active, payload, label }) => {
                  const p = payload?.[0]?.payload as (typeof data)[number] | undefined;
                  if (!active || !p) return null;
                  return (
                    <div className="rounded-xl border border-line bg-bg-elev px-3 py-2 text-xs shadow-[var(--shadow-lg)]">
                      <div className="font-semibold text-fg">Semana de {label}</div>
                      {p.pct == null ? (
                        <div className="mt-1 text-fg-mut">Sem dados nesta semana</div>
                      ) : (
                        <>
                          <div className="mt-1 text-fg-soft">
                            Adoção: <span className="font-bold text-fg">{p.pct}%</span>
                          </div>
                          <div className="text-fg-mut">
                            {fmt(p.users)} de {fmt(p.reached)} estudantes
                          </div>
                        </>
                      )}
                    </div>
                  );
                }}
              />
              <Area
                type="monotone"
                dataKey="pct"
                stroke="var(--luumu-roxo)"
                strokeWidth={2}
                fill="url(#a11y-adoption-fill)"
                connectNulls
                dot={false}
                activeDot={{ r: 5, fill: "var(--luumu-roxo)", stroke: "var(--bg-elev)", strokeWidth: 2 }}
                isAnimationActive={false}
              >
                <LabelList
                  dataKey="pct"
                  content={({ x, y, value, index }) =>
                    index === lastIdx && value != null ? (
                      <g>
                        <circle cx={Number(x)} cy={Number(y)} r={5} fill="var(--bg-elev)" stroke="var(--luumu-roxo)" strokeWidth={2.5} />
                        <rect x={Number(x) - 22} y={Number(y) - 30} width={44} height={20} rx={6} fill="var(--luumu-roxo)" />
                        <text x={Number(x)} y={Number(y) - 16} textAnchor="middle" fontSize={11} fontWeight={700} fill="#fff">
                          {value}%
                        </text>
                      </g>
                    ) : null
                  }
                />
              </Area>
            </AreaChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <p className="mt-6 text-sm text-fg-mut">A adoção aparece quando houver estudantes com o plugin disponível no período.</p>
      )}
    </Card>
  );
}

function Platforms({ r }: { r: UsageReport }) {
  return (
    <Card>
      <h3 className="font-display text-lg font-bold tracking-tight">Uso por plataforma</h3>
      <p className="mt-0.5 text-sm text-fg-mut">Desempenho do plugin em cada plataforma integrada.</p>
      {r.hosts.length === 0 ? (
        <p className="mt-6 text-sm text-fg-mut">Nenhuma plataforma com uso no período.</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <caption className="sr-only">Uso do plugin por plataforma no período</caption>
            <thead>
              <tr className="rounded-lg bg-bg-sunken text-left text-xs text-fg-soft">
                <th scope="col" className="rounded-l-lg px-3 py-2.5 font-semibold">Plataforma</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">Estudantes com uso</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">Acessos</th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold">Recursos utilizados</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">Adoção</th>
                <th scope="col" className="rounded-r-lg px-3 py-2.5 text-right font-semibold">Variação</th>
              </tr>
            </thead>
            <tbody>
              {r.hosts.map((h) => (
                <tr key={h.host} className="border-b border-line/60 last:border-0">
                  <th scope="row" className="px-3 py-3 text-left font-medium">
                    <span className="flex items-center gap-2.5">
                      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-brand text-accent">
                        <Monitor className="size-4" aria-hidden />
                      </span>
                      <span className="truncate">{h.host}</span>
                    </span>
                  </th>
                  <td className="px-3 py-3 text-right tabular-nums">{fmt(h.users)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{fmt(h.opens)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{fmt(h.features)}</td>
                  <td className="px-3 py-3">
                    {h.adoption == null ? (
                      <span className="text-fg-mut">—</span>
                    ) : (
                      <span className="flex items-center gap-3">
                        <span className="block h-2 w-28 overflow-hidden rounded-full bg-bg-sunken" aria-hidden>
                          <span className="block h-full rounded-full bg-accent" style={{ width: `${h.adoption}%` }} />
                        </span>
                        <span className="tabular-nums font-semibold">{h.adoption}%</span>
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-right">
                    <Delta value={h.deltaPp} unit=" p.p." />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Notice({ tone, title, text }: { tone: "warn" | "info"; title: string; text: string }) {
  return (
    <div
      role={tone === "warn" ? "alert" : "status"}
      className={cn(
        "flex gap-3 rounded-2xl border px-4 py-3.5 text-sm",
        tone === "warn" ? "border-aviso/40 bg-[#FFFBEB] dark:bg-aviso/10" : "border-accent/20 bg-surface-brand/50"
      )}
    >
      {tone === "warn" ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[#b45309]" aria-hidden /> : <Info className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />}
      <div>
        <p className="font-semibold">{title}</p>
        <p className="mt-0.5 text-fg-soft">{text}</p>
      </div>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy>
      <span className="inline-flex items-center gap-2 text-sm text-fg-mut">
        <Loader2 className="size-4 animate-spin" /> Carregando o relatório…
      </span>
      <div className="grid gap-4 md:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-28 animate-pulse rounded-2xl bg-bg-sunken" />
        ))}
      </div>
      <div className="h-72 animate-pulse rounded-2xl bg-bg-sunken" />
    </div>
  );
}
