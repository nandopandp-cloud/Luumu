"use client";

import { useState, useTransition } from "react";
import { AlertTriangle, Check, CheckCircle2, ChevronRight, Copy, ExternalLink, Eye, Globe, KeyRound, ListChecks, Loader2, Plug, RefreshCw, Send, ShieldCheck, Users } from "lucide-react";
import Link from "@/components/ui/Link";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Tabs } from "@/components/ui/Tabs";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { HostPicker } from "@/components/ui/HostPicker";
import { useToast } from "@/components/ui/Toast";
import type { A11yConfig } from "@/lib/accessibility/config";
import { scopeReachesNobody } from "@/lib/accessibility/scope";
import { revealIdentitySecretAction, setRequireVerifiedAction, testWebhookAction } from "@/app/(app)/accessibility/actions";
import { Input } from "@/components/ui/Input";
import { safeWebhookUrl } from "@/lib/accessibility/integration";
import { ToggleRow } from "./controls";
import { GroupsEditor, IdentifyHint } from "./GroupsEditor";

type Patch = (fn: (c: A11yConfig) => A11yConfig) => void;

type Step = "platforms" | "audience" | "integration" | "identity";

/**
 * Onde o plugin aparece (lib/accessibility/scope.ts), para quem, a integração e a verificação de
 * identidade, em quatro passos numerados. Cada passo mostra o resumo à direita e abre um por vez:
 * a tela fica curta e o que está configurado se lê sem abrir nada.
 */
export function ActivationTab({
  config,
  patch,
  hosts,
  canManage,
  verification,
  inviteeCount,
}: {
  config: A11yConfig;
  patch: Patch;
  hosts: string[];
  canManage: boolean;
  verification: { requireVerified: boolean; hasSecret: boolean };
  inviteeCount: number;
}) {
  const sc = config.scope;
  const scope = (p: Partial<A11yConfig["scope"]>) => patch((c) => ({ ...c, scope: { ...c.scope, ...p } }));
  const targeted = sc.audience === "targeted";
  const external = config.integration.mode === "external";
  // no modo externo, "convidados" são os estudantes que a plataforma marcou com invite: true
  const nobody = !external && scopeReachesNobody(sc, inviteeCount);
  const [open, setOpen] = useState<Step | null>("platforms");
  const [required, setRequired] = useState(verification.requireVerified);
  const toggle = (s: Step) => setOpen((cur) => (cur === s ? null : s));

  const audienceBadge = !targeted
    ? { tone: "brand" as const, text: "Todos os estudantes" }
    : nobody
      ? { tone: "warn" as const, text: "Ninguém vê" }
      : { tone: "brand" as const, text: "Só alguns estudantes" };

  return (
    <Card padded={false} className="p-5 md:p-6">
      <h2 className="font-display text-xl font-bold tracking-tight">Configuração de ativação</h2>
      <p className="mt-1 text-sm text-fg-mut">Defina onde o plugin será exibido, para quem e como ele se integra ao seu produto.</p>

      <ol className="mt-5 flex flex-col gap-3">
        <StepRow
          n={1}
          id="platforms"
          open={open === "platforms"}
          onToggle={toggle}
          icon={<Globe className="size-5" />}
          title="Plataformas"
          description="Escolha onde o plugin será disponibilizado."
          badge={<Badge tone="brand" dot={false}>{sc.hosts.length ? `${sc.hosts.length} ${sc.hosts.length === 1 ? "selecionada" : "selecionadas"}` : "Todas"}</Badge>}
        >
          <PlatformsBody hosts={hosts} selected={sc.hosts} onChange={(h) => scope({ hosts: h })} />
        </StepRow>

        <StepRow
          n={2}
          id="audience"
          open={open === "audience"}
          onToggle={toggle}
          icon={<Users className="size-5" />}
          title="Público"
          description="Defina quem poderá utilizar o recurso."
          badge={<Badge tone={audienceBadge.tone} dot={false}>{audienceBadge.text}</Badge>}
        >
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Estudantes que veem o plugin">
            {[
              { v: "all" as const, t: "Todos os estudantes", d: "Qualquer pessoa que acessar as plataformas escolhidas." },
              { v: "targeted" as const, t: "Só alguns estudantes", d: "Redes, escolas, turmas, anos ou convidados da lista." },
            ].map((o) => (
              <button
                key={o.v}
                type="button"
                role="radio"
                aria-checked={sc.audience === o.v}
                onClick={() => scope({ audience: o.v })}
                className={cn("rounded-xl border bg-bg-elev p-3.5 text-left transition", sc.audience === o.v ? "border-accent ring-[3px] ring-accent/10" : "border-line hover:border-line-strong")}
              >
                <span className="block text-sm font-semibold">{o.t}</span>
                <span className="mt-0.5 block text-xs text-fg-mut">{o.d}</span>
              </button>
            ))}
          </div>
          {targeted && (
            <div className="mt-5 flex flex-col gap-5">
              {nobody && (
                <p role="alert" className="flex gap-2 rounded-xl bg-[#FEF3C7] px-3 py-2.5 text-xs font-semibold text-[#92400e] dark:bg-aviso/15 dark:text-[#fde047]">
                  <AlertTriangle className="size-4 shrink-0" />
                  Do jeito que está, ninguém vê o plugin. Adicione um grupo abaixo ou convidados na aba Convite.
                </p>
              )}
              <GroupsEditor groups={sc.groups} onChange={(groups) => scope({ groups })} />
              <ToggleRow
                title={external ? "Convidados da plataforma externa" : "Convidados da lista"}
                description={
                  external
                    ? "Estudantes que a plataforma externa marcar com invite: true (Luumu.accessibility.setUser) também veem o plugin."
                    : inviteeCount
                    ? `Os ${inviteeCount.toLocaleString("pt-BR")} estudantes da lista (aba Convite) também veem o plugin.`
                    : "A lista da aba Convite está vazia. Quem for adicionado lá passa a ver o plugin."
                }
                checked={sc.includeInvitees}
                onChange={(includeInvitees) => scope({ includeInvitees })}
              />
              <IdentifyHint />
            </div>
          )}
        </StepRow>

        <StepRow
          n={3}
          id="integration"
          open={open === "integration"}
          onToggle={toggle}
          icon={<Plug className="size-5" />}
          title="Integração"
          description="Como as preferências serão sincronizadas."
          badge={
            <Badge tone="success" dot={false}>
              {external ? "Plataforma externa" : "Luumu"}
              {config.integration.webhookUrl ? " · com webhook" : " · Configurada"}
            </Badge>
          }
        >
          <IntegrationBody config={config} patch={patch} canManage={canManage} />
        </StepRow>

        <StepRow
          n={4}
          id="identity"
          open={open === "identity"}
          onToggle={toggle}
          icon={<ShieldCheck className="size-5" />}
          title="Verificação de identidade"
          description="Garanta que cada estudante acesse apenas as suas próprias preferências."
          badge={required ? <Badge tone="success" dot={false}>Exigida</Badge> : <Badge tone="warn" dot={false}>Recomendada</Badge>}
        >
          <IdentityBody canManage={canManage} hasSecret={verification.hasSecret} required={required} onRequired={setRequired} />
        </StepRow>
      </ol>
    </Card>
  );
}

/**
 * Um passo da ativação: número, ícone, título e resumo sempre visíveis; o conteúdo abre abaixo.
 * O cabeçalho é um botão com aria-expanded, e o conteúdo é a região que ele controla.
 */
function StepRow({
  n,
  id,
  open,
  onToggle,
  icon,
  title,
  description,
  badge,
  children,
}: {
  n: number;
  id: Step;
  open: boolean;
  onToggle: (s: Step) => void;
  icon: React.ReactNode;
  title: string;
  description: string;
  badge: React.ReactNode;
  children: React.ReactNode;
}) {
  const bodyId = `a11y-step-${id}`;
  return (
    <li className={cn("overflow-hidden rounded-2xl border transition", open ? "border-accent/25 shadow-[var(--shadow-sm)]" : "border-line hover:border-line-strong")}>
      <button
        type="button"
        onClick={() => onToggle(id)}
        aria-expanded={open}
        aria-controls={bodyId}
        className="flex w-full items-center gap-3.5 px-4 py-3.5 text-left md:gap-4 md:px-5"
      >
        <span className={cn("grid size-11 shrink-0 place-items-center rounded-full transition", open ? "bg-accent text-white" : "bg-surface-brand text-accent")}>{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-display text-[15px] font-bold tracking-tight">
            {String(n).padStart(2, "0")}. {title}
          </span>
          <span className="mt-0.5 block text-[13px] leading-snug text-fg-mut">{description}</span>
        </span>
        <span className="hidden shrink-0 sm:block">{badge}</span>
        <ChevronRight aria-hidden className={cn("size-5 shrink-0 text-fg-mut transition-transform", open && "rotate-90 text-accent")} />
      </button>
      {open && (
        <div id={bodyId} className="border-t border-line bg-surface-brand/30 px-4 py-4 md:px-5">
          <div className="mb-3 sm:hidden">{badge}</div>
          {children}
        </div>
      )}
    </li>
  );
}

/** Passo 1: as plataformas escolhidas em destaque; a lista completa abre em "Escolher plataformas". */
function PlatformsBody({ hosts, selected, onChange }: { hosts: string[]; selected: string[]; onChange: (h: string[]) => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 rounded-xl bg-bg-elev/70 p-3 sm:flex-row sm:items-center">
        <ul className="flex min-w-0 flex-1 flex-col items-start gap-2" aria-label="Plataformas escolhidas">
          {selected.length === 0 ? (
            <li className="inline-flex items-center gap-2 rounded-lg border border-line bg-bg-elev px-2.5 py-1.5 text-[13px] font-medium">
              <CheckCircle2 aria-hidden className="size-4 text-sucesso" /> Todas as plataformas do projeto{hosts.length ? ` (${hosts.length})` : ""}
            </li>
          ) : (
            selected.map((h) => (
              <li key={h} className="inline-flex max-w-full items-center gap-2 rounded-lg border border-line bg-bg-elev px-2.5 py-1.5 text-[13px] font-medium" title={h}>
                <CheckCircle2 aria-hidden className="size-4 shrink-0 text-sucesso" />
                <span className="truncate">{h}</span>
              </li>
            ))
          )}
        </ul>
        <div className="flex shrink-0 flex-wrap gap-2 sm:flex-col sm:items-stretch">
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            aria-expanded={editing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-line-strong bg-bg-elev px-3 py-2 text-sm font-semibold text-fg-soft transition hover:border-accent hover:text-accent"
          >
            <ListChecks className="size-4" /> {editing ? "Fechar lista" : "Escolher plataformas"}
          </button>
          <Link
            href="/settings/sdk"
            className="inline-flex items-center gap-1.5 rounded-xl border border-line-strong bg-bg-elev px-3 py-2 text-sm font-semibold text-accent transition hover:border-accent"
          >
            <ExternalLink className="size-4" /> Gerenciar plataformas
          </Link>
        </div>
      </div>
      {editing && <HostPicker hosts={hosts} selected={selected} onChange={onChange} />}
      <p className="text-xs text-fg-mut">Nas plataformas fora da lista, o plugin nem é carregado.</p>
    </div>
  );
}

/** Quem controla convidados e preferências: a Luumu ou uma plataforma externa (lib/accessibility/integration.ts). */
function IntegrationBody({ config, patch, canManage }: { config: A11yConfig; patch: Patch; canManage: boolean }) {
  const toast = useToast();
  const it = config.integration;
  const set = (p: Partial<A11yConfig["integration"]>) => patch((c) => ({ ...c, integration: { ...c.integration, ...p } }));
  const [url, setUrl] = useState(it.webhookUrl);
  const [busy, start] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const typed = url.trim();
  const valid = !typed || !!safeWebhookUrl(typed);

  const commit = (v: string) => {
    const clean = safeWebhookUrl(v);
    if (v.trim() && !clean) return;
    set({ webhookUrl: clean });
  };

  return (
    <div>
      <p className="mb-3 text-xs text-fg-mut">Quem decide quais estudantes recebem o convite e onde ficam salvas as escolhas de cada um.</p>
      <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Quem controla convidados e preferências">
        {[
          { v: "luumu" as const, t: "Luumu", d: "Lista de convidados na aba Convite; escolhas salvas na conta do estudante pela Luumu." },
          { v: "external" as const, t: "Plataforma externa", d: "A outra plataforma informa convite e escolhas (setUser) e recebe cada mudança na hora." },
        ].map((o) => (
          <button
            key={o.v}
            type="button"
            role="radio"
            aria-checked={it.mode === o.v}
            onClick={() => set({ mode: o.v })}
            className={cn("rounded-xl border bg-bg-elev p-3.5 text-left transition", it.mode === o.v ? "border-accent ring-[3px] ring-accent/10" : "border-line hover:border-line-strong")}
          >
            <span className="block text-sm font-semibold">{o.t}</span>
            <span className="mt-0.5 block text-xs text-fg-mut">{o.d}</span>
          </button>
        ))}
      </div>

      {it.mode === "external" && (
        <p className="mt-4 rounded-xl bg-bg-sunken px-3 py-2.5 text-xs leading-relaxed text-fg-mut">
          Nesse modo a Luumu não guarda convidados nem preferências. A página da plataforma chama <code>Luumu.accessibility.setUser({"{ id, invite, profiles, status, prefs }"})</code> para
          cada estudante logado e recebe as mudanças pelo evento <code>luumu:accessibility</code> no navegador e/ou pelo webhook abaixo. A documentação completa está em
          docs/accessibility/integracao-plataforma-externa.pdf.
        </p>
      )}

      <div className={cn("mt-5 flex flex-col gap-2", !canManage && "pointer-events-none opacity-60")}>
        <label htmlFor="a11y-webhook" className="text-sm font-semibold">
          Webhook <span className="font-normal text-fg-mut">(opcional)</span>
        </label>
        <p className="text-xs text-fg-mut">
          Cada mudança no plugin (escolhas do estudante e desfecho do convite) é enviada na hora, assinada com o segredo do projeto (passo 4), para esta URL. Vale nos dois modos.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="a11y-webhook"
            value={url}
            placeholder="https://plataforma.com.br/webhooks/luumu-acessibilidade"
            onChange={(e) => {
              setUrl(e.target.value);
              setResult(null);
            }}
            onBlur={() => commit(url)}
            aria-invalid={!valid}
            className="min-w-0 flex-1 bg-bg-elev font-mono text-xs"
            spellCheck={false}
          />
          <button
            type="button"
            disabled={!typed || !valid || busy}
            onClick={() =>
              start(async () => {
                const r = await testWebhookAction(typed);
                setResult(r.ok ? { ok: true, text: `Entregue: a plataforma respondeu ${r.status}.` } : { ok: false, text: r.error });
                if (r.ok) commit(typed);
                else toast("error", r.error);
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-line-strong px-3 py-2 text-xs font-semibold text-fg-soft hover:border-accent hover:text-accent disabled:opacity-40"
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />} Testar webhook
          </button>
        </div>
        {!valid && <p className="text-xs font-semibold text-erro">Use uma URL https pública (sem localhost, IP interno ou usuário e senha).</p>}
        {result && (
          <p role="status" className={cn("text-xs font-semibold", result.ok ? "text-sucesso" : "text-erro")}>
            {result.text}
          </p>
        )}
        {it.webhookUrl && typed === it.webhookUrl && <p className="text-xs text-fg-mut">Publique as alterações para o webhook passar a valer.</p>}
      </div>
    </div>
  );
}

const SNIPPETS = (secret: string) => ({
  node: `import { createHmac } from "node:crypto";

const userHash = createHmac("sha256", process.env.LUUMU_A11Y_SECRET) // ${secret.slice(0, 10)}…
  .update(String(estudante.id).trim().toLowerCase())
  .digest("hex");
// envie para a página e chame: Luumu.identify({ id: estudante.id, user_hash: userHash })`,
  php: `$userHash = hash_hmac('sha256', strtolower(trim((string) $estudante->id)), getenv('LUUMU_A11Y_SECRET'));
// na página: Luumu.identify({ id: "<?= $estudante->id ?>", user_hash: "<?= $userHash ?>" })`,
  python: `import hmac, hashlib, os

user_hash = hmac.new(os.environ["LUUMU_A11Y_SECRET"].encode(),
                     str(estudante.id).strip().lower().encode(), hashlib.sha256).hexdigest()
# na página: Luumu.identify({ id: estudante.id, user_hash: user_hash })`,
});

/** Passo 4. A exigência fica no pai: o resumo do passo (Exigida/Recomendada) acompanha a chave. */
function IdentityBody({
  canManage,
  hasSecret,
  required,
  onRequired: setRequired,
}: {
  canManage: boolean;
  hasSecret: boolean;
  required: boolean;
  onRequired: (on: boolean) => void;
}) {
  const toast = useToast();
  const [secret, setSecret] = useState<string | null>(null);
  const [lang, setLang] = useState<"node" | "php" | "python">("node");
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, start] = useTransition();

  const reveal = (rotate = false) =>
    start(async () => {
      const r = await revealIdentitySecretAction(rotate);
      if (!r.ok) return toast("error", r.error);
      setSecret(r.secret);
      setConfirmRotate(false);
      if (rotate) toast("success", "Novo segredo gerado. Atualize o backend do produto.");
    });

  return (
    <div>
      <div className="flex flex-col gap-4">
        <p className="text-xs leading-relaxed text-fg-mut">
          As escolhas de cada estudante ficam salvas na conta dele e valem em qualquer aparelho. Sem verificação, quem souber o ID de um estudante consegue ver as preferências dele, que podem indicar uma deficiência. Com ela, o backend do
          produto assina o ID com o segredo abaixo e manda a assinatura no <code>Luumu.identify</code> como <code>user_hash</code>. Ligue a exigência
          depois que o produto já estiver enviando a assinatura: antes disso, as escolhas ficam só no aparelho do estudante.
        </p>
        <div className={cn(!canManage && "pointer-events-none opacity-60")}>
          <ToggleRow
            icon={<KeyRound className="size-4.5" />}
            title="Exigir verificação"
            description={
              required
                ? "Ligada: só chamadas com user_hash válido leem e gravam as escolhas. Se o produto ainda não envia o user_hash, as escolhas e o aceite do convite NÃO ficam salvos na conta — o estudante perde tudo ao limpar o navegador."
                : "Desligada: o ID do identify basta para salvar as escolhas na conta."
            }
            checked={required}
            onChange={(on) =>
              start(async () => {
                const r = await setRequireVerifiedAction(on);
                if (!r.ok) return toast("error", r.error);
                setRequired(on);
                toast("success", on ? "Verificação exigida." : "Verificação não é mais exigida.");
              })
            }
          />
        </div>

        {canManage && (
          <div className="flex flex-col gap-3 rounded-2xl border border-line bg-bg-elev p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold">Segredo do projeto</span>
              {secret ? (
                <span className="flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-bg-sunken px-3 py-1.5">
                  <code className="min-w-0 flex-1 truncate text-xs">{secret}</code>
                  <button
                    type="button"
                    onClick={() =>
                      void navigator.clipboard?.writeText(secret).then(() => {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1400);
                      })
                    }
                    className="text-fg-mut hover:text-accent"
                    aria-label="Copiar segredo"
                  >
                    {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                  </button>
                </span>
              ) : (
                <button type="button" disabled={busy} onClick={() => reveal()} className="inline-flex items-center gap-1.5 rounded-lg border border-line-strong px-3 py-1.5 text-xs font-semibold text-fg-soft hover:border-accent hover:text-accent">
                  {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Eye className="size-3.5" />} {hasSecret ? "Mostrar" : "Gerar segredo"}
                </button>
              )}
              {secret && !confirmRotate && (
                <button type="button" onClick={() => setConfirmRotate(true)} className="inline-flex items-center gap-1 text-xs font-semibold text-fg-mut hover:text-erro">
                  <RefreshCw className="size-3.5" /> Trocar
                </button>
              )}
              {confirmRotate && (
                <span className="flex items-center gap-2 text-xs font-semibold">
                  As assinaturas atuais deixam de valer.
                  <button type="button" disabled={busy} onClick={() => reveal(true)} className="rounded-lg bg-erro px-2.5 py-1 text-white">
                    Trocar
                  </button>
                  <button type="button" onClick={() => setConfirmRotate(false)} className="text-fg-mut">
                    Cancelar
                  </button>
                </span>
              )}
            </div>
            <p className="text-xs text-fg-mut">Guarde no backend do produto (variável de ambiente). Nunca coloque o segredo no código da página.</p>
            <Tabs
              tabs={[
                { value: "node", label: "Node.js" },
                { value: "php", label: "PHP" },
                { value: "python", label: "Python" },
              ]}
              value={lang}
              onChange={(v) => setLang(v as typeof lang)}
            />
            <CodeBlock code={SNIPPETS(secret ?? "a11y_…")[lang]} lang={lang === "node" ? "js" : lang} />
          </div>
        )}
      </div>
    </div>
  );
}
