"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, ChevronDown, Loader2, Lock, Power, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/Switch";
import { Tabs } from "@/components/ui/Tabs";
import { Mascot } from "@/components/ui/Mascot";
import { useToast } from "@/components/ui/Toast";
import { normalizeA11yConfig, publicA11yConfig, type A11yConfig } from "@/lib/accessibility/config";
import { scopeReachesNobody, scopeSummary } from "@/lib/accessibility/scope";
import { FEATURES } from "@/lib/accessibility/features";
import { saveAccessibilityAction } from "@/app/(app)/accessibility/actions";
import { AppearanceTab, FeaturesTab, LibrasTab, NudgeTab } from "./tabs";
import { ActivationTab } from "./ActivationTab";
import { LivePreview, type PreviewView } from "./LivePreview";
import { ReportsTab } from "./ReportsTab";

type Tab = "activation" | "features" | "appearance" | "libras" | "nudge" | "reports";

const TABS: { value: Tab; label: string }[] = [
  { value: "activation", label: "Ativação" },
  { value: "features", label: "Recursos" },
  { value: "appearance", label: "Aparência" },
  { value: "libras", label: "Libras" },
  { value: "nudge", label: "Convite" },
  { value: "reports", label: "Relatórios" },
];

// a prévia acompanha a aba: em Libras abre o tradutor VLibras; no convite, o modal
const VIEW_FOR_TAB: Record<Tab, PreviewView> = { activation: "launcher", features: "panel", appearance: "launcher", libras: "libras", nudge: "nudge", reports: "launcher" };

export function AccessibilityAdmin({
  projectName,
  projectLogo,
  canManage,
  sdkKey,
  hosts,
  initial,
  verification,
  inviteeCount,
  updatedAt,
}: {
  hosts: string[];
  verification: { requireVerified: boolean; hasSecret: boolean };
  inviteeCount: number;
  projectName: string;
  projectLogo: string;
  canManage: boolean;
  sdkKey: string | null;
  initial: { enabled: boolean; config: A11yConfig };
  updatedAt: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  /*
    Dois estados, sempre separados na tela:
     - `live`: o que está NO AR (a última versão salva) — é o que o cartão do topo descreve e o
       que o botão Ligado/Desligado liga e desliga;
     - `config`: o rascunho em edição nas abas. Só vai ao ar com "Publicar alterações".
    Antes o botão do topo publicava o rascunho junto, e mudanças de escopo não salvas pareciam
    ignoradas pelo produto.
  */
  const [live, setLive] = useState(initial);
  const [config, setConfig] = useState<A11yConfig>(initial.config);
  const [tab, setTab] = useState<Tab>("activation");
  const [view, setView] = useState<PreviewView>("launcher");
  // plataforma em edição no intérprete Luumu (null = padrão); a prévia mostra o visual dela
  const [librasHost, setLibrasHost] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  // detalhes do que está no ar: abertos quando o plugin está desligado (é dali que se liga)
  const [details, setDetails] = useState(!initial.enabled);

  const patch = (fn: (c: A11yConfig) => A11yConfig) => setConfig((c) => fn(c));

  // a prévia recebe o que o SDK receberia (normalizado, sem plataformas nem lista de convidados)
  const previewConfig = useMemo(() => publicA11yConfig(normalizeA11yConfig(config), inviteeCount > 0, librasHost), [config, inviteeCount, librasHost]);
  const dirty = JSON.stringify(normalizeA11yConfig(config)) !== JSON.stringify(live.config);
  const liveScope = scopeSummary(live.config.scope, { invitees: inviteeCount, projectHosts: hosts.length });
  const draftNobody = scopeReachesNobody(normalizeA11yConfig(config).scope, inviteeCount);

  function changeTab(t: Tab) {
    setTab(t);
    setView(VIEW_FOR_TAB[t]);
  }

  function persist(next: { enabled: boolean; config: A11yConfig }, message: string) {
    if (!canManage) return toast("error", "Só donos e administradores podem alterar o plugin.");
    startSaving(async () => {
      const r = await saveAccessibilityAction(next);
      if (!r.ok) return toast("error", r.error);
      const wasDirty = dirty;
      setLive({ enabled: next.enabled, config: r.config });
      // publicar substitui o rascunho pela versão gravada; ligar/desligar não mexe no rascunho
      if (next.config === config || !wasDirty) setConfig(r.config);
      toast("success", message);
      router.refresh();
    });
  }

  /** Liga/desliga o que está no ar, sem publicar o rascunho. */
  const toggleLive = (on: boolean) =>
    persist({ enabled: on, config: live.config }, on ? "Plugin ligado. Ele aparece no produto em até 5 minutos." : "Plugin desligado. Ele some do produto em até 5 minutos.");
  const publish = () => persist({ enabled: live.enabled, config }, live.enabled ? "Alterações publicadas. Elas chegam ao produto em até 5 minutos." : "Alterações salvas. Ligue o plugin para ele aparecer no produto.");
  const discard = () => setConfig(live.config);

  const featureCount = FEATURES.filter((f) => live.config.features[f.id]).length;

  return (
    <div className="flex flex-col gap-6">

      {/* cabeçalho */}
      <header className="relative flex items-center gap-6">
        <div className="min-w-0 flex-1">
          <span className="inline-flex rounded-full bg-surface-brand px-3 py-1 font-mono text-[11px] font-bold uppercase tracking-[0.16em] text-accent">Acessibilidade</span>
          <h1 className="mt-3 font-display text-3xl font-extrabold tracking-tight md:text-[40px] md:leading-[1.1]">Plugin de acessibilidade</h1>
          <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-fg-mut">
            Configure os recursos, acompanhe o uso e veja o impacto da acessibilidade pelos estudantes.
          </p>
        </div>
        <div className="relative hidden shrink-0 md:block" aria-hidden>
          <span className="absolute -left-6 top-6 h-1.5 w-5 -rotate-[25deg] rounded-full bg-accent/50" />
          <span className="absolute -left-3 top-14 h-1.5 w-4 rounded-full bg-accent/35" />
          <span className="absolute -right-2 top-2 h-1.5 w-5 rotate-[55deg] rounded-full bg-accent/50" />
          <span className="absolute -right-5 top-10 h-1.5 w-4 rotate-[20deg] rounded-full bg-accent/35" />
          <span className="absolute inset-x-4 bottom-0 h-4 rounded-[50%] bg-accent/10 blur-md" />
          <Mascot name="Trabalhando" size={150} float />
        </div>
      </header>

      {/* o que está no ar */}
      <section
        aria-label="Situação do plugin"
        className={cn(
          "overflow-hidden rounded-2xl border transition",
          live.enabled ? "border-sucesso/40 bg-[#F0FDF4] dark:bg-sucesso/10" : "border-line bg-bg-elev"
        )}
      >
        <div className="flex flex-wrap items-center gap-4 p-4 md:px-5">
          <span className={cn("grid size-12 shrink-0 place-items-center rounded-2xl", live.enabled ? "bg-sucesso text-white shadow-[0_6px_16px_rgba(22,163,74,.28)]" : "bg-bg-sunken text-fg-mut")}>
            <Power className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-display text-lg font-bold tracking-tight">
              {live.enabled ? "No ar" : "Desligado"} em {projectName}
            </p>
            <p className="text-sm text-fg-soft">
              {live.enabled
                ? `${liveScope.where} · ${featureCount} de ${FEATURES.length} recursos ligados${live.config.nudge.enabled ? " · convite ligado" : ""}`
                : "O botão não aparece em nenhuma plataforma. Configure abaixo, confira na prévia e ligue quando estiver pronto."}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {!canManage && (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-fg-mut">
                <Lock className="size-3.5" /> Só leitura
              </span>
            )}
            {live.enabled ? (
              <span className="inline-flex items-center gap-2 rounded-full bg-[#DCFCE7] px-3.5 py-1.5 text-sm font-semibold text-[#15803d] dark:bg-sucesso/20 dark:text-[#4ade80]">
                <span className="size-2 rounded-full bg-sucesso" /> Ativo
              </span>
            ) : (
              <button
                type="button"
                onClick={() => toggleLive(true)}
                disabled={saving || !canManage}
                className="inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold text-white shadow-[var(--shadow-glow)] transition hover:-translate-y-0.5 disabled:opacity-50 [background:var(--grad-roxo)]"
              >
                {saving ? <Loader2 className="size-4 animate-spin" /> : <Power className="size-4" />} Ligar plugin
              </button>
            )}
            <button
              type="button"
              onClick={() => setDetails((v) => !v)}
              aria-expanded={details}
              aria-controls="a11y-live-details"
              aria-label={details ? "Esconder detalhes do que está no ar" : "Ver detalhes do que está no ar"}
              className="grid size-9 place-items-center rounded-full text-fg-mut transition hover:bg-bg-elev hover:text-fg"
            >
              <ChevronDown className={cn("size-5 transition-transform", details && "rotate-180")} />
            </button>
          </div>
        </div>
        {details && (
          <div id="a11y-live-details" className="grid gap-4 border-t border-line/70 px-4 py-4 md:grid-cols-[1fr_auto] md:items-center md:px-5">
            <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
              <dt className="text-fg-mut">Onde</dt>
              <dd className="min-w-0 truncate font-medium" title={live.config.scope.hosts.join(", ")}>{liveScope.where}</dd>
              <dt className="text-fg-mut">Para quem</dt>
              <dd className="font-medium">{liveScope.who}</dd>
              <dt className="text-fg-mut">Recursos</dt>
              <dd className="font-medium">
                {featureCount} de {FEATURES.length}
                {live.config.nudge.enabled ? " · convite ligado" : " · convite desligado"}
              </dd>
              <dt className="text-fg-mut">Atualização</dt>
              <dd className="text-fg-soft">
                Ligar, desligar e publicar chegam ao produto em até 5 minutos.
                {updatedAt && ` Última alteração em ${new Date(updatedAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}.`}
                {!sdkKey && " Este projeto ainda não tem o SDK instalado."}
              </dd>
            </dl>
            <label className={cn("flex items-center gap-2.5 rounded-xl border border-line bg-bg-elev px-3.5 py-2.5 text-sm font-semibold", !canManage && "pointer-events-none opacity-50")}>
              {saving ? <Loader2 className="size-4 animate-spin text-fg-mut" /> : null}
              {live.enabled ? "Plugin ligado" : "Plugin desligado"}
              <Switch checked={live.enabled} onChange={toggleLive} label="Plugin de acessibilidade no ar" />
            </label>
          </div>
        )}
      </section>

      {/* abas */}
      <Tabs tabs={TABS} value={tab} onChange={(v) => changeTab(v as Tab)} />

      {/* relatórios: largura toda, sem prévia */}
      {tab === "reports" && <ReportsTab hosts={hosts} />}

      {/* editor + prévia */}
      <div className={cn("grid gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]", tab === "reports" && "hidden")}>
        <div className="min-w-0">
          {tab === "activation" && (
            <ActivationTab config={config} patch={patch} hosts={hosts} canManage={canManage} verification={verification} inviteeCount={inviteeCount} />
          )}
          {tab === "features" && <FeaturesTab config={config} patch={patch} />}
          {tab === "appearance" && <AppearanceTab config={config} patch={patch} projectLogo={projectLogo} />}
          {tab === "libras" && (
            <LibrasTab
              config={config}
              patch={patch}
              projectName={projectName}
              hosts={hosts}
              librasHost={librasHost}
              onLibrasHost={(h) => {
                setLibrasHost(h);
                setView("libras");
              }}
            />
          )}
          {tab === "nudge" && (
            <NudgeTab config={config} patch={patch} canManage={canManage} inviteeCount={inviteeCount} />
          )}
        </div>

        <aside className="min-w-0">
          <div className="sticky top-4">
            <LivePreview config={previewConfig} view={view} onView={setView} host={config.scope.hosts[0] ?? hosts[0]} />
          </div>
        </aside>
      </div>

      {/* barra de salvar: presa ao pé da área de conteúdo enquanto houver alteração */}
      {dirty && (
        <div className="sticky bottom-4 z-30 mx-auto w-full max-w-3xl animate-[luumuFade_.2s_ease-out]">
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-bg-elev/95 px-4 py-3 shadow-[var(--shadow-lg)] backdrop-blur">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <span className="size-2 rounded-full bg-aviso" /> Alterações ainda não publicadas
              </p>
              <p className="mt-0.5 text-xs text-fg-mut">
                {draftNobody ? (
                  <span className="inline-flex items-center gap-1 font-semibold text-[#92400e] dark:text-[#fde047]">
                    <AlertTriangle className="size-3.5" /> Do jeito que está, nenhum estudante veria o plugin.
                  </span>
                ) : live.enabled ? (
                  "O produto continua com a versão no ar até você publicar."
                ) : (
                  "Elas ficam salvas e entram no ar quando o plugin for ligado."
                )}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={discard} disabled={saving} className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold text-fg-mut hover:text-fg">
                <RotateCcw className="size-4" /> Descartar
              </button>
              <button
                type="button"
                onClick={publish}
                disabled={saving || !canManage}
                className="inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold text-white shadow-[var(--shadow-glow)] transition hover:-translate-y-0.5 disabled:opacity-50 [background:var(--grad-roxo)]"
              >
                {saving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
                {live.enabled ? "Publicar alterações" : "Salvar alterações"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

