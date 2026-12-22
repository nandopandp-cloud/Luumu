/*
  Plugin de Acessibilidade — widget no produto do cliente (bundle sob demanda: public/sdk-a11y.js).

  O core (sdk/luumu.ts) só baixa este arquivo quando o /config traz `a11y` (plugin ligado no
  painel da Luumu). Tudo vive num Shadow DOM marcado com data-luumu-ui, então o CSS do site
  não deforma o painel e o painel não vaza estilo para o site. Os efeitos na página estão em
  page-effects.ts; Libras e navegação por rosto em módulos próprios.

  Peças:
   - launcher: botões flutuantes (Acessibilidade, Libras, Navegação por rosto);
   - painel: perfis rápidos + recursos agrupados, com "Restaurar padrão" e "Pronto";
   - convite: modal para os estudantes sinalizados pelo cliente (lib/accessibility/audience.ts);
   - avisos: "Máscara de leitura ativada".

  As escolhas do estudante ficam no localStorage, por projeto e por usuário (computador de
  escola é compartilhado). Nada sobre as escolhas vai para o servidor.

  Acessibilidade do próprio widget: botões nativos, role=switch/radio com aria-checked,
  diálogos com aria-modal e foco preso, Esc fecha, e o foco volta para onde estava.
*/
import {
  activeCount,
  COLOR_BLIND_OPTIONS,
  CONTRAST_OPTIONS,
  DARK_READING_OPTIONS,
  DEFAULT_PREFS,
  FEATURE_GROUPS,
  FEATURES,
  isActionFeature,
  NUDGE_PROFILE_ORDER,
  normalizePrefs,
  profileAvailable,
  profileInfo,
  SATURATION_OPTIONS,
  TEXT_SIZES,
  toggleProfile,
  type A11yPrefs,
  type FeatureId,
  type PrefKey,
  type ProfileId,
} from "../../lib/accessibility/features";
import { accessibleAccent, messageHtml, nudgeImageUrl, readableOn, shade, type PublicA11yConfig } from "../../lib/accessibility/config";
import { matchesAnyGroup } from "../../lib/accessibility/audience";
import { scopeDecision } from "../../lib/accessibility/scope";
import { userKeyFrom } from "../../lib/accessibility/invitees";
import { normalizeExternalState, prefsDiff, type A11yEvent, type A11yEventType, type ExternalUserState, type InviteStatus } from "../../lib/accessibility/integration";
import { externalNudgeMemo, nudgeDue, parseNudgeMemo, type NudgeMemo } from "../../lib/accessibility/nudge";
import { icon } from "./icons";
import { WIDGET_CSS } from "./styles";
import { createPageEffects, readableBlocks, type PageEffects } from "./page-effects";
import { createLibras, type Libras } from "./libras";
import { createFaceNav, type FaceNav } from "./face-nav";
import { createPageTools, type PageTools } from "./page-tools";
import { createDictation, type Dictation } from "./dictation";
import { createVirtualKeyboard, type VirtualKeyboard } from "./virtual-keyboard";
import { createReaderView, type ReaderView } from "./reader-view";
import { createUsageTracker, type UsageTracker } from "./usage-tracker";
import { activations } from "../../lib/accessibility/usage";

export interface A11yBootConfig {
  api: string;
  key: string;
  host: string;
  config: PublicA11yConfig;
  /** traits atuais do identify (com o ano escolar lido da tela, quando houver) */
  identity: () => Record<string, unknown>;
  /** prévia do painel/demonstração: não grava no navegador e pode forçar o convite */
  preview?: { nudge?: boolean };
  /** o servidor respondeu que o plugin está desligado: o core tira o widget e o catálogo guardado */
  onDisabled?: () => void;
  /** cada evento do plugin (mudança de configuração, convite) — o core repassa ao onChange da página */
  onEvent?: (e: A11yEvent) => void;
}

export type A11yView = "panel" | "nudge" | "libras" | "face";

export interface A11yWidget {
  boot(c: A11yBootConfig): void;
  update(config: PublicA11yConfig): void;
  open(view?: A11yView): void;
  close(): void;
  /** o produto chamou Luumu.identify/reset: reavalia estudante, escolhas, escopo e convite */
  identify(): void;
  /** plataforma externa (Luumu.accessibility.setUser): convite e última configuração do estudante */
  setExternal(state: unknown): void;
  /** estado atual do plugin para o estudante (Luumu.accessibility.getState) */
  getState(): { user: { id: string | null; email: string | null }; prefs: A11yPrefs; activeProfiles: ProfileId[] };
  destroy(): void;
}

const UI_ATTR = "data-luumu-ui";
const MATCH_TTL_MS = 12 * 60 * 60 * 1000;
const SIMPLE_CONTENT_TYPE = "text/plain;charset=UTF-8";
const SELECT_FEATURES: Partial<Record<FeatureId, { key: PrefKey; options: { value: string; label: string }[] }>> = {
  contrast: { key: "contrast", options: CONTRAST_OPTIONS },
  saturation: { key: "saturation", options: SATURATION_OPTIONS },
  colorBlind: { key: "colorBlind", options: COLOR_BLIND_OPTIONS },
  darkReading: { key: "darkReading", options: DARK_READING_OPTIONS },
};
const FEMININE: Partial<Record<FeatureId, true>> = { readingMask: true, legibleFont: true, saturation: true, focusRing: true, faceNav: true, libras: true, keyNav: true };
const VERBAL: Partial<Record<FeatureId, [string, string]>> = {
  highlightLinks: ["Links destacados", "Links sem destaque"],
  highlightHeadings: ["Títulos destacados", "Títulos sem destaque"],
  stopAnimations: ["Animações pausadas", "Animações liberadas"],
  highlightHover: ["Conteúdo em destaque", "Conteúdo sem destaque"],
};
/** Ao ligar, o aviso ensina o primeiro passo (recursos que, sem isso, parecem não fazer nada). */
const HOW_TO: Partial<Record<FeatureId, string>> = {
  focusRing: "Digite o número de um item para ir até ele.",
  keyNav: "Aperte H para ir ao próximo título; ? mostra todos os atalhos.",
  virtualKeyboard: "Clique em um campo de texto para digitar.",
  dictation: "Clique em um campo de texto e depois no microfone.",
};
/** Ações (abrem uma janela, não ficam ligadas): o texto do botão da linha no painel. */
const ACTION_LABEL: Partial<Record<FeatureId, string>> = { pageStructure: "Ver estrutura", readerView: "Abrir leitura" };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function toastText(id: FeatureId, on: boolean): string {
  const v = VERBAL[id];
  if (v) return on ? v[0] : v[1];
  const label = FEATURES.find((f) => f.id === id)!.label;
  return `${label} ${on ? "ativad" : "desativad"}${FEMININE[id] ? "a" : "o"}`;
}

function createWidget(): A11yWidget {
  let boot: A11yBootConfig | null = null;
  let cfg: PublicA11yConfig;
  let hostEl: HTMLElement | null = null;
  let rootEl: HTMLElement;
  let launcher: HTMLElement;
  let scrim: HTMLElement;
  let panel: HTMLElement;
  let toastEl: HTMLElement;
  let nudgeEl: HTMLElement | null = null;
  let effects: PageEffects;
  let libras: Libras;
  let face: FaceNav;
  let tools: PageTools;
  let dictation: Dictation;
  let vkb: VirtualKeyboard;
  let reader: ReaderView;
  let prefs: A11yPrefs = { ...DEFAULT_PREFS };
  // quando o estudante mudou as escolhas pela última vez (decide quem vence na sincronização)
  let prefsAt = 0;
  let owner = "anon";
  // o plugin vale para este estudante? (escopo de ativação; null = ainda decidindo)
  let inScope: boolean | null = null;
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  // desfecho do convite (visto/aceito/dispensado): guardado no aparelho E na conta do estudante
  let nudgeMemo: NudgeMemo | null = null;
  // leitura da conta em andamento: o convite espera por ela antes de decidir se aparece
  let pulling: Promise<void> = Promise.resolve();
  // mudança feita neste aparelho que a conta ainda não confirmou (só ela pode sobrescrever a conta)
  let dirty = false;
  /*
    Modo "external" (painel → Ativação → Integração): a outra plataforma informa o estudante por
    Luumu.accessibility.setUser e recebe cada mudança por evento/webhook. A Luumu não lê nem grava
    lista de convidados ou preferências nesse modo.
  */
  const external = () => cfg.integration?.mode === "external";
  let ext: ExternalUserState | null = null;
  let extAdopted = false; // a configuração da plataforma já foi aplicada para este estudante
  let changedSinceExt = false; // o estudante mudou algo depois do último setUser (não desfazer)
  let extResolve: (() => void) | null = null;
  let extReady: Promise<void> = new Promise((r) => (extResolve = r));
  function resetExternal() {
    ext = null;
    extAdopted = false;
    changedSinceExt = false;
    extReady = new Promise((r) => (extResolve = r));
  }
  let changeSeq = 0;
  let remoteBlocked = false;
  let panelOpen = false;
  let releasePanelTrap: ((restore?: boolean) => void) | null = null;
  let releaseNudgeTrap: ((restore?: boolean) => void) | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let darkQuery: MediaQueryList | null = null;
  const memory: Record<string, string> = {};
  // uso do plugin para a aba Relatórios do painel (só contagens; ver usage-tracker.ts)
  let usage: UsageTracker | null = null;
  const timers: ReturnType<typeof setTimeout>[] = [];

  /* ---------------- armazenamento ---------------- */
  const preview = () => !!boot?.preview;
  function get(k: string): string | null {
    if (preview()) return memory[k] ?? null;
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  }
  function set(k: string, v: string) {
    if (preview()) {
      memory[k] = v;
      return;
    }
    try {
      localStorage.setItem(k, v);
    } catch {}
  }
  function sessionFlag(k: string, v?: string): string | null {
    if (preview()) {
      if (v !== undefined) memory[`s:${k}`] = v;
      return memory[`s:${k}`] ?? null;
    }
    try {
      if (v !== undefined) sessionStorage.setItem(k, v);
      return sessionStorage.getItem(k);
    } catch {
      return null;
    }
  }
  const json = (raw: string | null): unknown => {
    try {
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };

  // chave do estudante: ID do identify (ou e-mail); "anon" = não identificado
  const currentOwner = (): string => userKeyFrom(boot?.identity() ?? {}) || "anon";
  const prefsKey = () => `luumu_a11y_${boot!.key}:${owner}`;
  const nudgeKey = () => `luumu_a11y_nudge_${boot!.key}:${owner}`;

  /* ---------------- servidor (dados de UM estudante: o logado) ---------------- */
  /** Identificação que vai nas rotas do plugin: id, e-mail e a assinatura (user_hash), se houver. */
  function who() {
    const i = boot!.identity();
    const id = typeof i.id === "string" || typeof i.id === "number" ? i.id : null;
    const email = typeof i.email === "string" ? i.email : null;
    const h = typeof i.user_hash === "string" ? i.user_hash : typeof i.userHash === "string" ? i.userHash : null;
    return { key: boot!.key, id, email, h };
  }
  async function post(path: string, body: object, keepalive = false): Promise<Record<string, unknown> | null> {
    if (!boot || preview() || remoteBlocked) return null;
    const b0 = boot;
    try {
      const r = await fetch(`${b0.api}/accessibility/${path}`, {
        method: "POST",
        headers: { "Content-Type": SIMPLE_CONTENT_TYPE },
        body: JSON.stringify({ ...who(), ...body }),
        keepalive,
      });
      // projeto exige verificação e o produto não mandou o user_hash: para de tentar nesta página
      if (r.status === 403) remoteBlocked = true;
      // plugin desligado no painel enquanto o catálogo guardado ainda dizia "ligado"
      if (r.status === 404) {
        remoteBlocked = true;
        const off = b0.onDisabled;
        setTimeout(() => off?.(), 0);
      }
      return r.ok ? ((await r.json()) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  /* ---------------- preferências: aparelho + conta do estudante ---------------- */
  /*
    As escolhas valem para o estudante em qualquer aparelho: ficam no servidor, pelo ID. O
    localStorage é só o cache que deixa a página certa já no primeiro desenho. A sincronização
    com o servidor acontece uma vez por sessão do navegador (custa uma request por visita, não
    por página) e a cada mudança; a escolha mais recente vence.
  */
  /*
    Regra de sincronização (a conta guarda sempre a última necessidade aplicada pelo estudante):
     - toda mudança aqui fica "pendente" até a conta confirmar que recebeu;
     - ao ler a conta: sem nada pendente, este aparelho ADOTA a conta (mesmo que os dados locais
       pareçam mais novos — relógio de aparelho não decide nada); com algo pendente, envia;
     - a conta é lida a cada página e ao voltar para a aba (no máximo 1×/min), e a leitura tenta
       de novo se falhar.
  */
  const PULL_EVERY_MS = 60_000;
  function loadPrefs() {
    owner = currentOwner();
    const raw = json(get(prefsKey())) as { p?: unknown; t?: unknown; d?: unknown } | null;
    // formato antigo (só as preferências) ainda é aceito
    const wrapped = raw && typeof raw === "object" && "p" in raw;
    prefs = normalizePrefs(wrapped ? raw!.p : raw);
    prefsAt = wrapped && typeof raw!.t === "number" ? raw!.t : 0;
    dirty = wrapped ? raw!.d === true : false;
    nudgeMemo = parseNudgeMemo(json(get(nudgeKey())));
    pulling = pullPrefs();
  }
  function storeLocal() {
    set(prefsKey(), JSON.stringify({ p: prefs, t: prefsAt, d: dirty }));
  }
  /** Envia preferências + desfecho do convite para a conta (keepalive: sobrevive ao fechar a aba). */
  function pushNow() {
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = null;
    if (owner === "anon" || preview() || external()) return;
    const seq = changeSeq;
    const who0 = owner;
    void post("prefs", { op: "set", prefs, t: prefsAt, nudge: nudgeMemo }, true).then((r) => {
      // confirmado e nada mudou enquanto ia: não há mais pendência (widget pode ter sido desmontado)
      if (r && boot && who0 === owner && seq === changeSeq && dirty) {
        dirty = false;
        storeLocal();
      }
    });
  }
  // junta cliques seguidos numa gravação só; ao sair da página, envia o que estiver pendente
  function schedulePush() {
    if (owner === "anon" || preview()) return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(pushNow, 800);
  }
  const flushPending = () => {
    if (pushTimer) pushNow();
    usage?.flush(true);
  };
  const onHidden = () => {
    if (document.visibilityState === "hidden") flushPending();
    // de volta à aba: pode ter havido mudança em outro aparelho
    else if (document.visibilityState === "visible" && !pushTimer) pulling = pullPrefs();
  };
  function savePrefs() {
    prefsAt = Date.now();
    dirty = true;
    changeSeq++;
    storeLocal();
    schedulePush();
  }
  const pulledKey = () => `luumu_a11y_pulled_${boot!.key}:${owner}`;
  async function pullPrefs(attempt = 0): Promise<void> {
    if (owner === "anon" || preview() || external()) return;
    const last = Number(get(pulledKey()) || 0);
    if (!attempt && Date.now() - last < PULL_EVERY_MS) {
      // leu há pouco: só envia o que estiver pendente
      if (dirty) pushNow();
      return;
    }
    const who0 = owner;
    const r = await post("prefs", { op: "get" });
    // a resposta pode chegar depois de o widget ser desmontado (plugin desligado) ou de trocar o estudante
    if (!boot || who0 !== owner) return;
    if (!r) {
      // falhou (rede, limite, servidor): tenta de novo antes de desistir nesta página
      if (attempt < 2 && !remoteBlocked) {
        await new Promise((res) => timers.push(setTimeout(res, attempt ? 10_000 : 3_000)));
        if (boot && who0 === owner) return pullPrefs(attempt + 1);
      }
      return;
    }
    set(pulledKey(), String(Date.now()));
    const remoteMemo = parseNudgeMemo(r.nudge);
    let push = false;
    if (dirty) push = true; // mudança daqui ainda não confirmada: ela é a mais nova
    else if (r.prefs) {
      // a conta vale: é a última necessidade aplicada, em qualquer aparelho
      const next = normalizePrefs(r.prefs);
      if (JSON.stringify(next) !== JSON.stringify(prefs)) {
        prefs = next;
        prefsAt = typeof r.t === "number" ? r.t : Date.now();
        storeLocal();
        applyAll();
      }
    } else if (prefsAt > 0) push = true; // conta vazia e há escolhas aqui (antes do login): sobem
    // convite: "aceito" vale de qualquer lado; senão, o desfecho mais recente
    const merged = mergeMemo(nudgeMemo, remoteMemo);
    if (merged !== nudgeMemo) {
      nudgeMemo = merged;
      if (nudgeMemo) set(nudgeKey(), JSON.stringify(nudgeMemo));
    }
    if (merged && (!remoteMemo || merged.s !== remoteMemo.s || merged.at !== remoteMemo.at)) push = true;
    if (push) pushNow();
  }
  function mergeMemo(a: NudgeMemo | null, b: NudgeMemo | null): NudgeMemo | null {
    if (!a || !b) return a ?? b;
    if (a.s === "accepted" || b.s === "accepted") return a.s === "accepted" && (b.s !== "accepted" || a.at <= b.at) ? a : b;
    return a.at >= b.at ? a : b;
  }

  /** identify chegou depois do boot (ou trocou o usuário): carrega as escolhas e o escopo dele */
  function syncOwner() {
    if (currentOwner() === owner) return;
    // o estado vindo da plataforma externa era do estudante anterior
    resetExternal();
    loadPrefs();
    applyAll();
    void decideScope();
  }

  /* ---------------- lista de convidados (servidor) ---------------- */
  // st: desfecho do convite que o servidor já registrou para este convidado
  type MatchMemo = { m: boolean; p: string | null; st: string | null; at: number };
  async function inviteeMatch(): Promise<MatchMemo | null> {
    // modo externo: quem está "na lista" é quem a plataforma marcou com invite: true
    if (external()) return ext ? { m: ext.invite, p: ext.profiles[0] ?? null, st: ext.status, at: Date.now() } : null;
    if (!cfg.nudge.hasList || owner === "anon" || preview()) return null;
    const cacheKey = `luumu_a11y_match_${boot!.key}:${owner}`;
    const cached = json(get(cacheKey)) as MatchMemo | null;
    if (cached && typeof cached.at === "number" && Date.now() - cached.at < MATCH_TTL_MS) return cached;
    const r = await post("match", {});
    if (!r) return null;
    const memo: MatchMemo = { m: !!r.match, p: typeof r.profile === "string" ? r.profile : null, st: typeof r.status === "string" ? r.status : null, at: Date.now() };
    set(cacheKey, JSON.stringify(memo));
    return memo;
  }

  /* ---------------- escopo de ativação ---------------- */
  async function decideScope() {
    if (preview()) return setScope(true);
    const d = scopeDecision(cfg.scope, boot!.identity(), external() || cfg.nudge.hasList);
    if (d !== "ask") return setScope(d === "yes");
    const m = await inviteeMatch();
    setScope(!!m?.m);
  }
  function setScope(v: boolean) {
    if (inScope === v) return;
    inScope = v;
    if (v) usage?.seen();
    if (hostEl) hostEl.hidden = !v;
    if (!v) {
      closePanel();
      closeNudge();
      if (face.active) face.stop();
    }
    applyAll();
  }

  /* ---------------- estado efetivo ---------------- */
  const enabled = (f: FeatureId) => cfg.features[f] !== false;
  function effective(p: A11yPrefs): A11yPrefs {
    const out = { ...p };
    for (const f of FEATURES) {
      if (enabled(f.id) || isActionFeature(f.id)) continue;
      (out as unknown as Record<string, unknown>)[f.id] = DEFAULT_PREFS[f.id as PrefKey];
    }
    return out;
  }
  const side = (): "left" | "right" => (cfg.launcher.position.endsWith("left") ? "left" : "right");

  function speak(text: string) {
    const synth = window.speechSynthesis;
    if (!synth || typeof SpeechSynthesisUtterance === "undefined") return toast("Este navegador não tem leitor de voz.");
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text.slice(0, 2000));
    u.lang = "pt-BR";
    const voice = synth.getVoices().find((v) => /^pt(-|_)BR/i.test(v.lang)) || synth.getVoices().find((v) => /^pt/i.test(v.lang));
    if (voice) u.voice = voice;
    synth.speak(u);
  }

  /** Lê os textos da página em sequência (fila do speechSynthesis). */
  function readPage() {
    readTexts(readableBlocks());
  }
  /** Lê os textos em sequência; null para a leitura. */
  function readTexts(blocks: string[] | null) {
    const synth = window.speechSynthesis;
    if (!blocks) {
      synth?.cancel();
      return;
    }
    if (!synth || typeof SpeechSynthesisUtterance === "undefined") return toast("Este navegador não tem leitor de voz.");
    if (!blocks.length) return toast("Não encontrei texto para ler nesta página.");
    synth.cancel();
    const voice = synth.getVoices().find((v) => /^pt(-|_)BR/i.test(v.lang)) || synth.getVoices().find((v) => /^pt/i.test(v.lang));
    for (const text of blocks) {
      const u = new SpeechSynthesisUtterance(text.slice(0, 2000));
      u.lang = "pt-BR";
      if (voice) u.voice = voice;
      synth.speak(u);
    }
    toast("Lendo a página. Para parar, use “Parar leitura”.");
  }

  function applyAll() {
    // fora do escopo de ativação o plugin não existe para este estudante: página intacta
    const eff = inScope ? effective(prefs) : { ...DEFAULT_PREFS };
    effects.apply(eff);
    // Libras: com o VLibras aberto, ele mesmo escuta os cliques nos textos
    effects.setPicker(eff.textReader ? (text) => speak(text) : null);
    effects.setFocusReader(eff.textReader ? (t) => speak(t) : null);
    if (!eff.textReader) window.speechSynthesis?.cancel();
    if (eff.libras && !libras.visible) libras.show();
    if (!eff.libras && libras.visible) libras.hide();
    tools.apply({ keyNav: eff.keyNav, hints: eff.focusRing, highlightHover: eff.highlightHover, magnifier: eff.magnifier, altText: eff.altText });
    dictation.set(eff.dictation);
    vkb.set(eff.virtualKeyboard);
    if (!inScope || !enabled("readerView")) reader.close();
    rootEl.classList.toggle("legible", eff.legibleFont);
    // o próprio painel segue o Espaçamento e o Pausar animações (NBR 17225 5.12.1–5.12.4)
    rootEl.classList.toggle("spacing", eff.spacing);
    rootEl.classList.toggle("still", eff.stopAnimations);
    renderLauncher();
    if (panelOpen) renderPanel(true);
  }

  /* ---------------- tema ---------------- */
  function applyTheme() {
    const dark = cfg.brand.theme === "dark" || (cfg.brand.theme === "auto" && !!darkQuery?.matches);
    // a cor da marca, ajustada só se não tiver 4,5:1 com o fundo do painel (ver accessibleAccent)
    const acc = accessibleAccent(cfg.brand.accent, dark);
    rootEl.classList.toggle("dark", dark);
    rootEl.style.setProperty("--acc", acc);
    rootEl.style.setProperty("--acc-ink", readableOn(acc));
    rootEl.style.setProperty("--acc-soft", dark ? shade(acc, -0.72) : shade(acc, 0.9));
    rootEl.style.setProperty("--acc-line", dark ? shade(acc, -0.4) : shade(acc, 0.65));
    // painel: cabeçalho escuro, blocos de ícone e seção Leitura derivados da cor de destaque
    rootEl.style.setProperty("--head-bg", shade(acc, -0.58));
    rootEl.style.setProperty("--head-bg2", shade(acc, -0.4));
    rootEl.style.setProperty("--acc-tile", dark ? shade(acc, -0.62) : shade(acc, 0.88));
    rootEl.style.setProperty("--sec-lav", dark ? shade(acc, -0.8) : shade(acc, 0.93));
    // convite: fundo levemente tingido pela cor de destaque e tinta navy (layout de referência)
    rootEl.style.setProperty("--n-bg", dark ? "var(--bg)" : shade(acc, 0.975));
    rootEl.style.setProperty("--n-ink", dark ? "#F1F5F9" : "#0E0D35");
    rootEl.style.setProperty("--n-ink2", dark ? "#CBD5E1" : "#22213F");
  }

  /* ---------------- aviso ---------------- */
  function toast(msg: string) {
    toastEl.innerHTML = `${icon("info", 20)}<span>${esc(msg)}</span>`;
    toastEl.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    // tempo para ler: ~60 ms por caractere, entre 2,6 s e 7 s
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), Math.min(7000, Math.max(2600, msg.length * 60)));
  }

  /* ---------------- foco preso nos diálogos ---------------- */
  /** `focusSelf`: o foco inicial vai para o próprio diálogo (o leitor de tela anuncia o título) */
  /*
    Prévia (painel da Luumu): o widget roda num iframe ao lado do formulário. Puxar o foco ali
    roubava o teclado de quem digita no painel — a cada letra o convite era redesenhado e o
    campo de texto perdia o foco. Na prévia nada recebe foco sozinho; no produto, sim.
  */
  function trapFocus(container: HTMLElement, focusSelf = false, initial = true): (restore?: boolean) => void {
    const before = (hostEl?.shadowRoot?.activeElement as HTMLElement | null) ?? (document.activeElement as HTMLElement | null);
    const focusables = () =>
      Array.from(container.querySelectorAll<HTMLElement>("button:not([disabled]),[href],input,select,textarea,[tabindex]:not([tabindex='-1'])")).filter(
        (el) => !el.hidden && el.offsetParent !== null
      );
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const list = focusables();
      if (!list.length) return;
      const active = hostEl!.shadowRoot!.activeElement as HTMLElement | null;
      const i = active ? list.indexOf(active) : -1;
      if (e.shiftKey && i <= 0) {
        e.preventDefault();
        list[list.length - 1].focus();
      } else if (!e.shiftKey && i === list.length - 1) {
        e.preventDefault();
        list[0].focus();
      }
    };
    container.addEventListener("keydown", onKey);
    if (initial && !preview()) setTimeout(() => (focusSelf ? container : focusables()[0] ?? container).focus?.(), 30);
    // o launcher é redesenhado ao abrir/fechar: guarda QUAL botão tinha o foco para achar o novo
    const beforeAction = before?.dataset?.a ?? null;
    return (restore = true) => {
      container.removeEventListener("keydown", onKey);
      if (!restore || preview()) return;
      if (before?.isConnected) return before.focus?.();
      const twin = beforeAction ? (launcher.querySelector(`[data-a="${beforeAction}"]`) as HTMLElement | null) : null;
      twin?.focus();
    };
  }

  /* ---------------- launcher ---------------- */
  /** Cores da cápsula: as quatro escolhidas no painel viram gradientes, anel, brilho e contraste. */
  function launcherVars(): string {
    const c = cfg.launcher.colors;
    const main = c.main || cfg.brand.accent;
    const darkSurface = readableOn(c.surface) === "#FFFFFF";
    const vars: Record<string, string> = {
      "--lb-main": main,
      "--lb-main-hi": shade(main, 0.22),
      "--lb-main-lo": shade(main, -0.22),
      "--lb-main-ring": shade(main, 0.42),
      "--lb-main-glow": `${main}8C`,
      "--lb-main-ink": readableOn(main),
      "--lb-surface": `${c.surface}F0`,
      "--lb-surface-solid": c.surface,
      "--lb-surface-ink": readableOn(c.surface),
      "--lb-btn-hi": shade(c.button, darkSurface ? 0.1 : 0.4),
      "--lb-btn-lo": shade(c.button, darkSurface ? -0.18 : -0.05),
      "--lb-icon": c.icon,
      "--lb-line": darkSurface ? "rgba(255,255,255,.09)" : "rgba(15,23,42,.09)",
      "--lb-shade": darkSurface ? "rgba(6,8,18,.45)" : "rgba(15,23,42,.16)",
    };
    return Object.entries(vars)
      .map(([k, v]) => `${k}:${v}`)
      .join(";");
  }

  /*
    Foco não encoberto (WCAG 2.4.11 / NBR 5.1.3): se um elemento da PÁGINA recebe foco embaixo do
    botão flutuante, o botão fica quase transparente e deixa passar o ponteiro até o foco sair dali.
  */
  let yielding = false;
  function onPageFocus(e: Event) {
    const t = e.target as Element | null;
    const main = launcher?.querySelector(".lb-main") as HTMLElement | null;
    let cover = false;
    if (t && main && t !== hostEl && !t.closest?.(`[${UI_ATTR}]`) && t.getBoundingClientRect) {
      const a = t.getBoundingClientRect();
      const b = main.getBoundingClientRect();
      cover = a.width > 0 && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    }
    if (cover !== yielding) {
      yielding = cover;
      launcher.classList.toggle("yield", cover);
    }
  }

  /* ---------------- posição do botão (arrastável) ---------------- */
  const EDGE = 8;
  const clamp = (n: number, a: number, b: number) => Math.min(Math.max(n, a), Math.max(a, b));
  /** metade do botão principal + o respiro do contêiner (centro → canto do launcher) */
  const mainHalf = () => ((launcher.querySelector(".lb-main") as HTMLElement | null)?.offsetWidth || 60) / 2 + 4;
  const dragAllowed = () => cfg.launcher.draggable !== false;

  /**
   * Posição do launcher: a que o estudante escolheu arrastando (centro em fração da tela) ou o
   * canto configurado no painel. Na metade de cima da tela, os atalhos abrem para baixo; perto
   * da borda esquerda, as dicas de texto aparecem à direita.
   */
  function placeLauncher() {
    const p = dragAllowed() ? prefs.launcherPos : null;
    const labels = cfg.launcher.showLabels ? " labels" : "";
    const drag = `${launcher.classList.contains("dragging") ? " dragging" : ""}${yielding ? " yield" : ""}`;
    if (!p) {
      const pos = cfg.launcher.position;
      const left = pos.endsWith("left");
      const middle = pos.startsWith("middle");
      launcher.className = `launcher${left ? " left" : ""}${middle ? " mid" : ""}${labels}${drag}`;
      launcher.style.left = left ? "20px" : "auto";
      launcher.style.right = left ? "auto" : "20px";
      // no meio da tela o botão principal fica parado e os atalhos abrem para baixo
      launcher.style.top = middle ? "calc(50% - 40px)" : "auto";
      launcher.style.bottom = middle ? "auto" : `${cfg.launcher.offset}px`;
      return;
    }
    const W = innerWidth;
    const H = innerHeight;
    const half = mainHalf();
    const cx = clamp(p.x * W, half + EDGE, W - half - EDGE);
    const cy = clamp(p.y * H, half + EDGE, H - half - EDGE);
    const opensUp = cy > H * 0.45;
    launcher.className = `launcher${cx < W / 2 ? " left" : ""}${opensUp ? "" : " mid"}${labels}${drag}`;
    launcher.style.left = `${cx - half}px`;
    launcher.style.right = "auto";
    launcher.style.top = opensUp ? "auto" : `${cy - half}px`;
    launcher.style.bottom = opensUp ? `${H - cy - half}px` : "auto";
  }

  /** Centro atual do botão principal (para o teclado mover a partir dele). */
  function mainCenter(): { x: number; y: number } {
    const r = (launcher.querySelector(".lb-main") as HTMLElement | null)?.getBoundingClientRect();
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: innerWidth - 50, y: innerHeight - 60 };
  }

  function saveLauncherPos(cx: number, cy: number) {
    const half = mainHalf();
    const x = clamp(cx, half + EDGE, innerWidth - half - EDGE) / innerWidth;
    const y = clamp(cy, half + EDGE, innerHeight - half - EDGE) / innerHeight;
    setPrefs({ ...prefs, launcherPos: { x, y } });
  }

  // arrastar com mouse, caneta ou dedo; um toque/clique sem arrastar continua abrindo o painel
  let drag: { id: number; sx: number; sy: number; ox: number; oy: number; cx: number; cy: number; moved: boolean } | null = null;
  let suppressClick = false;
  function onDragStart(e: PointerEvent) {
    if (!dragAllowed() || e.button !== 0) return;
    const main = (e.target as Element).closest?.(".lb-main") as HTMLElement | null;
    if (!main) return;
    const r = main.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: e.clientX - cx, oy: e.clientY - cy, cx, cy, moved: false };
    try {
      main.setPointerCapture?.(e.pointerId);
    } catch {}
  }
  function onDragMove(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 6) return;
    if (!drag.moved) {
      drag.moved = true;
      launcher.classList.add("dragging");
    }
    e.preventDefault();
    const half = mainHalf();
    drag.cx = clamp(e.clientX - drag.ox, half + EDGE, innerWidth - half - EDGE);
    drag.cy = clamp(e.clientY - drag.oy, half + EDGE, innerHeight - half - EDGE);
    launcher.style.left = `${drag.cx - half}px`;
    launcher.style.top = `${drag.cy - half}px`;
    launcher.style.right = launcher.style.bottom = "auto";
  }
  function onDragEnd(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.moved) return;
    launcher.classList.remove("dragging");
    // o clique que vem logo depois de soltar não abre o painel
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 350);
    saveLauncherPos(d.cx, d.cy);
  }
  /*
    Conteúdo que aparece no foco/mouse (WCAG 1.4.13 / NBR 5.1.9): Esc esconde as dicas e os
    atalhos da cápsula sem tirar o foco nem o mouse do lugar. Voltam quando o mouse sai e entra
    de novo, ou quando o foco sai do botão.
  */
  function onEscape(e: KeyboardEvent) {
    if (e.key !== "Escape" || panelOpen || nudgeEl || !launcher) return;
    const focusIn = !!hostEl?.shadowRoot?.activeElement && launcher.contains(hostEl.shadowRoot.activeElement);
    if (!focusIn && !launcher.matches(":hover")) return;
    launcher.classList.add("calm");
    if (focusIn && (hostEl!.shadowRoot!.activeElement as HTMLElement).classList.contains("lb-x")) (launcher.querySelector(".lb-main") as HTMLElement | null)?.focus();
  }
  const uncalm = () => launcher?.classList.remove("calm");
  function onLauncherFocusOut(e: FocusEvent) {
    if (!launcher.contains(e.relatedTarget as Node | null)) uncalm();
  }

  // teclado: Shift + setas movem o botão principal
  function onLauncherKey(e: KeyboardEvent) {
    if (!dragAllowed() || !e.shiftKey || !(e.target as Element).closest?.(".lb-main")) return;
    const step = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
    if (!step) return;
    e.preventDefault();
    const c = mainCenter();
    saveLauncherPos(c.x + step[0] * Math.max(24, innerWidth * 0.05), c.y + step[1] * Math.max(24, innerHeight * 0.05));
    (launcher.querySelector(".lb-main") as HTMLElement | null)?.focus();
  }

  function renderLauncher() {
    launcher.setAttribute("style", launcherVars());
    const eff = effective(prefs);
    const count = activeCount(eff);
    /*
      Cápsula de atalhos: só o botão de acessibilidade fica à vista; Libras e navegação por rosto
      aparecem quando a cápsula cresce (mouse em cima ou foco pelo teclado — Tab no botão
      principal já revela os atalhos). Em telas de toque (sem hover) eles ficam no painel.
    */
    const extra = (a: string, label: string, ico: string, on: boolean) =>
      `<button type="button" class="lb lb-x${on ? " on" : ""}" data-a="${a}" aria-pressed="${on}" aria-label="${label}">
        ${icon(ico, 28, 2.1)}<span class="lb-label" aria-hidden="true">${label}</span>${on ? `<span class="lb-badge" aria-hidden="true">${icon("check", 12, 3.4)}</span>` : ""}</button>`;
    const extras: string[] = [];
    if (enabled("libras") && cfg.launcher.librasShortcut) extras.push(extra("libras", "Libras", "hands", eff.libras));
    if (enabled("faceNav") && cfg.launcher.faceShortcut) extras.push(extra("face", "Navegação por rosto", "face", face.active));
    launcher.innerHTML = `<div class="lb-pill">
      ${extras.length ? `<div class="lb-more"><div class="lb-more-in">${extras.join("")}</div></div>` : ""}
      <button type="button" class="lb lb-main${panelOpen ? " on" : ""}" data-a="open" aria-haspopup="dialog" aria-expanded="${panelOpen}" aria-label="${esc(cfg.launcher.label)}${dragAllowed() ? ". Arraste para mover" : ""}${count ? `. ${count} ${count === 1 ? "ajuste ativo" : "ajustes ativos"}` : ""}"${dragAllowed() ? ` aria-describedby="lu-lb-hint" aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight"` : ""}>
        ${icon("access", 32, 2.6)}<span class="lb-label" aria-hidden="true">${esc(cfg.launcher.label)}${dragAllowed() ? " <small>Arraste para mover</small>" : ""}</span>${count ? ` <span class="lb-badge" aria-hidden="true">${count}</span>` : ""}</button>
    </div>${dragAllowed() ? `<span class="sr" id="lu-lb-hint">Para mover o botão, arraste ou use Shift e as setas.</span>` : ""}`;
    placeLauncher();
  }

  /* ---------------- painel ---------------- */
  // cartões do convite usam os ícones do layout de referência do convite
  const NUDGE_ICON: Partial<Record<ProfileId, string>> = { foco: "bolt", leitura: "eye", ritmo: "sliders", visao: "zoom", calma: "moon", cores: "palette", ouvir: "speaker", libras: "hands" };

  // Contraste, saturação, daltonismo e modo leitura escuro: a chave liga a variação mais comum; as outras aparecem abaixo
  const SELECT_ON: Partial<Record<FeatureId, string>> = { contrast: "high", saturation: "low", colorBlind: "deutan", darkReading: "dim" };

  /** Contraste e modo leitura escuro são dois temas de cores: ligar um desliga o outro. */
  function exclusiveColors(next: A11yPrefs, changed: PrefKey): A11yPrefs {
    if (changed === "contrast" && next.contrast !== "off") return { ...next, darkReading: "off" };
    if (changed === "darkReading" && next.darkReading !== "off") return { ...next, contrast: "off" };
    return next;
  }

  function rowFor(id: FeatureId, eff: A11yPrefs): string {
    const f = FEATURES.find((x) => x.id === id)!;
    const lab = `lb-${id}`;
    const head = (desc: string, live = false) =>
      `<span class="tile" aria-hidden="true">${icon(f.icon, 24, 2)}</span><span class="row-div" aria-hidden="true"></span>
        <div class="txt"><strong id="${lab}">${esc(f.label)}</strong><span${live ? ' aria-live="polite"' : ""}>${esc(desc)}</span></div>`;
    if (id === "textSize") {
      const i = eff.textSize;
      return `<div class="row${i > 0 ? " on" : ""}">${head(`${f.description} · ${TEXT_SIZES[i]}%`, true)}
        <div class="stepper" role="group" aria-labelledby="${lab}">
          <button type="button" data-a="size" data-d="-1" data-k="size-" aria-label="A− Diminuir texto"${i === 0 ? " disabled" : ""}>A−</button>
          <button type="button" data-a="size" data-d="1" data-k="size+" aria-label="A+ Aumentar texto"${i === TEXT_SIZES.length - 1 ? " disabled" : ""}>A+</button>
        </div></div>`;
    }
    const select = SELECT_FEATURES[id];
    if (select) {
      const v = eff[select.key] as string;
      const on = v !== "off";
      return `<div class="row${on ? " on" : ""}" data-row="${id}">${head(f.description)}
        <button type="button" class="sw" role="switch" aria-checked="${on}" aria-labelledby="${lab}" data-a="toggle" data-id="${id}" data-k="sw:${id}"></button>
        ${on ? `<div class="chips" role="radiogroup" aria-label="${esc(f.label)}: variação">${select.options
          .filter((o) => o.value !== "off")
          .map(
            (o) =>
              `<button type="button" class="chip" role="radio" aria-checked="${o.value === v}" data-a="choose" data-id="${id}" data-v="${o.value}" data-k="${id}:${o.value}">${esc(o.label)}</button>`
          )
          .join("")}</div>` : ""}</div>`;
    }
    const action = ACTION_LABEL[id];
    if (action) {
      return `<div class="row" data-row="${id}">${head(f.description)}
        <button type="button" class="act" aria-haspopup="dialog" aria-describedby="${lab}" data-a="toggle" data-id="${id}" data-k="act:${id}">${esc(action)}</button></div>`;
    }
    const on = id === "faceNav" ? face.active : !!eff[id as PrefKey];
    // leitor ligado: "Ler a página" faz pelo teclado o que o clique em cada texto faz
    const extra =
      id === "textReader" && on
        ? `<div class="chips"><button type="button" class="chip" data-a="readall" data-k="readall">▶ Ler a página</button><button type="button" class="chip" data-a="stopread" data-k="stopread">■ Parar leitura</button></div>`
        : id === "keyNav" && on
          ? `<div class="chips"><button type="button" class="chip" data-a="shortcuts" data-k="shortcuts" aria-haspopup="dialog">Ver os atalhos</button></div>`
          : "";
    return `<div class="row${on ? " on" : ""}" data-row="${id}">${head(f.description)}
      <button type="button" class="sw" role="switch" aria-checked="${on}" aria-labelledby="${lab}" data-a="toggle" data-id="${id}" data-k="sw:${id}"></button>${extra}</div>`;
  }

  /** Mover o botão com um clique (alternativa ao arrastar): os quatro cantos da tela. */
  const CORNERS: { id: string; label: string; short: string }[] = [
    { id: "tl", label: "canto superior esquerdo", short: "↖ Superior esquerdo" },
    { id: "tr", label: "canto superior direito", short: "↗ Superior direito" },
    { id: "bl", label: "canto inferior esquerdo", short: "↙ Inferior esquerdo" },
    { id: "br", label: "canto inferior direito", short: "↘ Inferior direito" },
  ];
  function positionRow(): string {
    return `<div class="row row-static" role="group" aria-labelledby="lb-pos"><span class="tile" aria-hidden="true">${icon("cursor", 24, 2)}</span><span class="row-div" aria-hidden="true"></span>
      <div class="txt"><strong id="lb-pos">Posição do botão</strong><span>Leve o botão de acessibilidade para outro canto da tela</span></div>
      <div class="chips corners">${CORNERS.map((c) => `<button type="button" class="chip" data-a="corner" data-v="${c.id}" data-k="corner:${c.id}" aria-label="Mover o botão para o ${c.label}">${c.short}</button>`).join("")}</div></div>`;
  }
  function moveToCorner(id: string) {
    const half = mainHalf();
    const gap = 20 + half;
    const x = id.endsWith("l") ? gap : innerWidth - gap;
    const y = id.startsWith("t") ? gap : innerHeight - Math.max(gap, cfg.launcher.offset + half);
    saveLauncherPos(x, y);
    toast(`Botão movido para o ${CORNERS.find((c) => c.id === id)!.label}`);
  }

  function renderPanel(keepFocus = false) {
    const shadow = hostEl!.shadowRoot!;
    const focusKey = keepFocus ? ((shadow.activeElement as HTMLElement | null)?.dataset?.k ?? null) : null;
    const body = panel.querySelector(".p-body") as HTMLElement | null;
    const scroll = body?.scrollTop ?? 0;
    const eff = effective(prefs);
    const logo = cfg.brand.logoUrl;
    const profiles = cfg.profiles.filter((p) => profileAvailable(p, cfg.features));
    const profileSec = profiles.length
      ? `<section class="sec sec-perfis" aria-labelledby="lu-sec-perfis"><h3 class="sec-t" id="lu-sec-perfis"><span class="sec-i" aria-hidden="true">${icon("access", 22, 2.2)}</span>Perfis de acessibilidade</h3>
        <p class="sec-sub">Ligue vários recursos de uma vez. Dá para combinar perfis.</p>
        <div class="profiles">${profiles
          .map((id) => {
            const p = profileInfo(id);
            const on = prefs.profiles.includes(id);
            return `<button type="button" class="prof" aria-pressed="${on}" data-a="profile" data-id="${id}" data-k="pf:${id}"><span class="ck" aria-hidden="true">${icon("check", 12, 3.4)}</span><span class="pi" aria-hidden="true">${icon(p.icon, 24, 2)}</span><strong>${esc(p.label)}</strong><span class="pd">${esc(p.description)}</span></button>`;
          })
          .join("")}</div></section>`
      : "";
    const groups = FEATURE_GROUPS.map((g) => {
      const rows = FEATURES.filter((f) => f.group === g.id && enabled(f.id)).map((f) => rowFor(f.id, eff));
      if (g.id === "navegacao" && dragAllowed()) rows.push(positionRow());
      return rows.length
        ? `<section class="sec sec-${g.id}" aria-labelledby="lu-sec-${g.id}"><h3 class="sec-t" id="lu-sec-${g.id}"><span class="sec-i" aria-hidden="true">${icon(g.icon, 22, 2)}</span>${esc(g.label)}</h3>${rows.join("")}</section>`
        : "";
    }).join("");
    panel.className = `panel${side() === "left" ? " left" : ""}${panelOpen ? " open" : ""}`;
    panel.innerHTML = `
<div class="p-head">
  <svg class="p-wave" viewBox="0 0 240 140" preserveAspectRatio="none" aria-hidden="true"><path d="M70 140C112 112 132 52 240 30V140Z" fill="currentColor" opacity=".55"/><path d="M118 140C150 118 175 84 240 74V140Z" fill="currentColor"/></svg>
  <span class="p-logo">${logo ? `<img src="${esc(logo)}" alt="">` : icon("access", 34, 2.4)}</span>
  <div class="p-hd"><h2 class="p-title" id="lu-a11y-title">${esc(cfg.brand.title)}</h2>${cfg.brand.subtitle ? `<p class="p-sub">${esc(cfg.brand.subtitle)}</p>` : ""}</div>
  <button type="button" class="x" data-a="close" data-k="close" aria-label="Fechar">${icon("close", 22, 2.4)}</button>
</div>
<div class="p-body">
  ${profileSec}
  ${groups || `<p class="empty">Nenhum recurso disponível.</p>`}
</div>
<div class="p-foot">
  <button type="button" class="btn ghost" data-a="reset" data-k="reset">${icon("reset", 20, 2.2)}<span>Restaurar padrão</span></button>
  <button type="button" class="btn primary" data-a="close" data-k="done">${icon("checkCircle", 20, 2.2)}<span>Pronto</span></button>
</div>
<div class="powered">Acessibilidade por Luumu</div>`;
    const nb = panel.querySelector(".p-body") as HTMLElement;
    nb.scrollTop = scroll;
    if (focusKey) (panel.querySelector(`[data-k="${focusKey}"]`) as HTMLElement | null)?.focus();
  }

  function openPanel() {
    if (panelOpen) return;
    syncOwner();
    panelOpen = true;
    usage?.track({ k: "open" });
    renderPanel();
    scrim.classList.add("open");
    requestAnimationFrame(() => panel.classList.add("open"));
    releasePanelTrap = trapFocus(panel, true);
    renderLauncher();
  }
  function closePanel() {
    if (!panelOpen) return;
    panelOpen = false;
    panel.classList.remove("open");
    scrim.classList.remove("open");
    // redesenha o launcher ANTES de devolver o foco: o botão que recebe o foco é o novo
    renderLauncher();
    releasePanelTrap?.();
    releasePanelTrap = null;
  }

  function setPrefs(next: A11yPrefs) {
    const before = prefs;
    prefs = next;
    changedSinceExt = true;
    savePrefs();
    applyAll();
    const changes = prefsDiff(before, next);
    if (changes.length) emit("prefs.updated", { changes });
    for (const e of activations(before, next)) usage?.track(e);
  }

  /*
    Saída em tempo real: cada mudança vira um evento —
     - no navegador: window "luumu:accessibility" (detail = evento) e Luumu.accessibility.onChange;
     - webhook (se configurado): POST /api/v1/accessibility/events → a Luumu repassa, assinado.
  */
  function emit(type: A11yEventType, extra: { changes?: A11yEvent["changes"]; invite?: A11yEvent["invite"] } = {}) {
    if (!boot) return;
    const i = boot.identity();
    const user = {
      id: typeof i.id === "string" || typeof i.id === "number" ? String(i.id) : null,
      email: typeof i.email === "string" ? i.email : null,
    };
    const e: A11yEvent = {
      event: type,
      id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`,
      occurredAt: new Date().toISOString(),
      user,
      host: boot.host,
      prefs,
      activeProfiles: prefs.profiles,
      changes: extra.changes ?? [],
      invite: extra.invite ?? null,
    };
    try {
      window.dispatchEvent(new CustomEvent("luumu:accessibility", { detail: e }));
    } catch {}
    try {
      boot.onEvent?.(e);
    } catch {}
    if (cfg.integration?.webhook && owner !== "anon" && !preview()) {
      void post("events", { event: e.event, eventId: e.id, occurredAt: e.occurredAt, host: e.host, prefs: e.prefs, changes: e.changes, invite: e.invite }, true);
    }
  }

  function onAction(e: Event) {
    const t = e.target as HTMLElement;
    if (t === scrim) return closePanel();
    const btn = t.closest("[data-a]") as HTMLElement | null;
    const row = t.closest("[data-row]") as HTMLElement | null;
    if (btn?.dataset.a === "corner") return moveToCorner(btn.dataset.v!);
    if (btn?.dataset.a === "readall") return readPage();
    if (btn?.dataset.a === "shortcuts") return tools.openShortcuts();
    if (btn?.dataset.a === "stopread") {
      window.speechSynthesis?.cancel();
      return toast("Leitura interrompida");
    }
    // clicar no texto da linha também liga/desliga (a chave continua sendo o controle)
    const a = btn?.dataset.a ?? (row ? "toggle" : null);
    const id = (btn?.dataset.id ?? row?.dataset.row) as FeatureId | ProfileId | undefined;
    if (!a) return;
    switch (a) {
      case "open":
        if (suppressClick) {
          suppressClick = false;
          return;
        }
        return panelOpen ? closePanel() : openPanel();
      case "close":
        return closePanel();
      case "libras": {
        const on = !effective(prefs).libras;
        setPrefs({ ...prefs, libras: on });
        return toast(toastText("libras", on));
      }
      case "face":
        if (face.active) return face.stop();
        usage?.track({ k: "feature", f: "faceNav" });
        return face.openIntro();
      case "size": {
        const d = Number(btn!.dataset.d);
        const size = Math.min(TEXT_SIZES.length - 1, Math.max(0, prefs.textSize + d));
        if (size !== prefs.textSize) {
          setPrefs({ ...prefs, textSize: size });
          toast(`Tamanho do texto: ${TEXT_SIZES[size]}%`);
        }
        return;
      }
      case "choose": {
        const sel = SELECT_FEATURES[id as FeatureId]!;
        const v = btn!.dataset.v!;
        setPrefs(exclusiveColors({ ...prefs, [sel.key]: v } as A11yPrefs, sel.key));
        const label = sel.options.find((o) => o.value === v)!.label;
        return toast(`${FEATURES.find((f) => f.id === id)!.label}: ${label}`);
      }
      case "toggle": {
        const fid = id as FeatureId;
        if (fid === "faceNav") {
          if (face.active) face.stop();
          else {
            usage?.track({ k: "feature", f: "faceNav" });
            closePanel();
            face.openIntro();
          }
          return;
        }
        if (fid === "pageStructure" || fid === "readerView") usage?.track({ k: "feature", f: fid });
        if (fid === "pageStructure") return tools.openStructure();
        if (fid === "readerView") return reader.open();
        const sel = SELECT_FEATURES[fid];
        if (sel) {
          const on = effective(prefs)[sel.key] === "off";
          setPrefs(exclusiveColors({ ...prefs, [sel.key]: on ? SELECT_ON[fid] : "off" } as A11yPrefs, sel.key));
          return toast(toastText(fid, on));
        }
        const on = !effective(prefs)[fid as PrefKey];
        setPrefs({ ...prefs, [fid]: on } as A11yPrefs);
        return toast(on && HOW_TO[fid] ? `${toastText(fid, on)}. ${HOW_TO[fid]}` : toastText(fid, on));
      }
      case "profile": {
        const pid = id as ProfileId;
        const was = prefs.profiles.includes(pid);
        setPrefs(toggleProfile(prefs, pid, cfg.features));
        return toast(`${profileInfo(pid).label}: ${was ? "desativado" : "ativado"}`);
      }
      case "reset":
        if (face.active) face.stop();
        reader.close();
        setPrefs({ ...DEFAULT_PREFS });
        return toast("Configurações restauradas");
    }
  }

  /* ---------------- convite ---------------- */
  /** `restore`: devolver o foco para onde estava (não quando o convite só é redesenhado) */
  function closeNudge(restore = true) {
    releaseNudgeTrap?.(restore);
    releaseNudgeTrap = null;
    nudgeEl?.remove();
    nudgeEl = null;
  }

  // perfil sugerido só para este estudante (lista de convidados), quando houver
  let inviteeProfile: ProfileId | null = null;
  let invited = false;

  function remember(s: NudgeMemo["s"]) {
    nudgeMemo = { s, at: Date.now() };
    set(nudgeKey(), JSON.stringify(nudgeMemo));
    // na conta do estudante: aceitar vale em qualquer aparelho e depois de limpar o navegador
    schedulePush();
    // o painel da Luumu mostra quem viu, aceitou ou dispensou (só para convidados da lista)
    if (invited && !external()) void post("match", { event: s }, true);
    emit(`invite.${s}` as A11yEventType, { invite: { status: s as InviteStatus, profiles: nudgeCards } });
  }

  /** Caminho relativo (ex.: a ilustração padrão) é da Luumu, não do site do cliente. */
  function asset(url: string): string {
    if (!url.startsWith("/")) return url;
    try {
      return new URL(url, boot!.api).href;
    } catch {
      return url;
    }
  }

  /** `redraw`: só redesenha um convite já aberto (configuração mudou) — sem foco e sem registrar "visto" */
  function showNudge(redraw = false) {
    if (nudgeEl) return;
    const n = cfg.nudge;
    const pid = inviteeProfile ?? n.profile;
    const suggested = pid && profileAvailable(pid, cfg.features) ? pid : null;
    // até três perfis no convite (os primeiros do painel); o sugerido entra e já vem marcado
    const available = NUDGE_PROFILE_ORDER.filter((p) => cfg.profiles.includes(p) && profileAvailable(p, cfg.features));
    // modo externo: os perfis que a plataforma mandou, na ordem dela
    const extCards = external() && ext?.profiles.length ? ext.profiles.filter((p) => profileAvailable(p, cfg.features)) : [];
    const cards = (extCards.length ? extCards : suggested ? [suggested, ...available.filter((p) => p !== suggested)] : available).slice(0, 3);
    nudgeCards = cards;
    // todos os perfis mostrados vêm marcados e não se desmarcam: o estudante só aceita ou dispensa
    const picked = new Set<ProfileId>(cards);
    const img = nudgeImageUrl(n);
    nudgeEl = document.createElement("div");
    nudgeEl.className = "mwrap";
    nudgeEl.innerHTML = `
<div class="nudge${img ? "" : " no-art"}" role="dialog" aria-modal="true" aria-labelledby="lu-n-t" aria-describedby="lu-n-d" tabindex="-1">
  <button type="button" class="n-x" data-n="dismiss" aria-label="Fechar">${icon("close", 26, 2.4)}</button>
  ${img ? `<div class="n-art"><img src="${esc(asset(img))}" alt="" decoding="async"></div>` : ""}
  <div class="n-body">
    <h2 class="n-title" id="lu-n-t">${esc(n.title)}</h2>
    <span class="n-bar" aria-hidden="true"></span>
    <p class="n-text" id="lu-n-d">${messageHtml(n.message)}</p>
    ${cards.length ? `<ul class="n-cards" aria-label="Recursos que serão ativados">${cards
      .map((id) => {
        const p = profileInfo(id);
        return `<li class="n-card on" data-id="${id}" title="${esc(p.description)}"><span class="n-ck" aria-hidden="true">${icon("check", 12, 3.4)}</span><span aria-hidden="true">${icon(NUDGE_ICON[id] ?? p.icon, 30, 2.2)}</span><strong>${esc(p.nudgeLabel)}</strong></li>`;
      })
      .join("")}</ul>` : ""}
  </div>
  <div class="n-actions">
    <button type="button" class="n-btn ghost" data-n="dismiss">${esc(n.dismiss)}</button>
    <button type="button" class="n-btn primary" data-n="accept">${esc(n.cta)}</button>
  </div>
</div>`;
    nudgeEl.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      const btn = t.closest("[data-n]") as HTMLElement | null;
      const a = t === nudgeEl ? "dismiss" : btn?.dataset.n;
      if (a === "dismiss") {
        remember("dismissed");
        closeNudge();
        toast(`Quando quiser, é só abrir o botão ${cfg.launcher.label}`);
      }
      if (a === "accept") {
        remember("accepted");
        closeNudge();
        // nenhum perfil disponível para mostrar: abre o painel para o estudante escolher
        if (!picked.size) return openPanel();
        let next = prefs;
        for (const id of picked) if (!next.profiles.includes(id)) next = toggleProfile(next, id, cfg.features);
        setPrefs(next);
        const names = [...picked].map((id) => profileInfo(id).nudgeLabel);
        toast(`${names.length === 1 ? names[0] : `${names.length} perfis`}: ativado${names.length === 1 ? "" : "s"}. Ajuste quando quiser no botão ${cfg.launcher.label}.`);
      }
    });
    nudgeEl.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        remember("dismissed");
        closeNudge();
      }
    });
    rootEl.appendChild(nudgeEl);
    if (redraw) {
      releaseNudgeTrap = trapFocus(nudgeEl.querySelector(".nudge") as HTMLElement, true, false);
      return;
    }
    releaseNudgeTrap = trapFocus(nudgeEl.querySelector(".nudge") as HTMLElement, true);
    remember("shown");
    sessionFlag("luumu_a11y_nudged", "1");
  }

  let inviteeStatus: string | null = null;
  // perfis mostrados no convite aberto (vão nos eventos invite.*)
  let nudgeCards: ProfileId[] = [];
  async function inAudience(): Promise<boolean> {
    const n = cfg.nudge;
    const m = await inviteeMatch();
    invited = !!m?.m;
    inviteeStatus = m?.m ? m.st : null;
    inviteeProfile = m?.m && m.p && profileAvailable(m.p as ProfileId, cfg.features) ? (m.p as ProfileId) : null;
    if (n.audience === "all" || invited) return true;
    return matchesAnyGroup(n.groups, boot!.identity());
  }

  async function maybeNudge(retry = true) {
    const n = cfg.nudge;
    if (!n.enabled || nudgeEl) return;
    syncOwner();
    if (external()) return maybeNudgeExternal();
    if (inScope === null) await decideScope();
    if (!inScope) return;
    // espera a conta: quem já aceitou (ou já tem recursos ligados) em outro aparelho não vê de novo
    await pulling;
    if (nudgeEl) return;
    const memo = nudgeMemo;
    const due = nudgeDue(n.frequency, memo, {
      now: Date.now(),
      shownThisSession: sessionFlag("luumu_a11y_nudged") === "1",
      activeAdjustments: activeCount(effective(prefs)),
    });
    if (!due) return;
    // o produto pode chamar o identify alguns segundos depois do carregamento
    const t = boot!.identity();
    if (n.audience === "targeted" && !t.id && !t.email && retry) {
      timers.push(setTimeout(() => void maybeNudge(false), 6000));
      return;
    }
    if (!(await inAudience())) return;
    // convidado que já aceitou: o painel da Luumu registrou, mesmo sem nada guardado aqui
    if (inviteeStatus === "accepted") return;
    showNudge();
  }

  /**
   * Convite no modo externo: aparece para quem a plataforma marcou com invite: true, seguindo a
   * frequência do painel sobre o desfecho que ela informa (status). "accepted" nunca volta;
   * "dismissed" volta conforme a frequência. Espera o setUser por até 10 s depois do carregamento.
   */
  async function maybeNudgeExternal() {
    await Promise.race([extReady, new Promise((r) => timers.push(setTimeout(r, 10_000)))]);
    if (!boot || nudgeEl || !ext?.invite) return;
    if (inScope === null) await decideScope();
    if (!inScope || nudgeEl) return;
    const due = nudgeDue(cfg.nudge.frequency, externalNudgeMemo(ext.status, nudgeMemo), {
      now: Date.now(),
      shownThisSession: sessionFlag("luumu_a11y_nudged") === "1",
      activeAdjustments: activeCount(effective(prefs)),
    });
    if (!due) return;
    invited = true;
    inviteeProfile = null;
    showNudge();
  }

  /* ---------------- ciclo de vida ---------------- */
  function mount() {
    hostEl = document.createElement("div");
    hostEl.setAttribute(UI_ATTR, "a11y");
    const shadow = hostEl.attachShadow({ mode: "open" });
    shadow.innerHTML = `<style>${WIDGET_CSS}</style>`;
    rootEl = document.createElement("div");
    rootEl.className = "root";
    // o widget fala português mesmo num site em outro idioma (WCAG 3.1.2 / NBR 5.13.3)
    rootEl.setAttribute("lang", "pt-BR");
    shadow.appendChild(rootEl);
    launcher = document.createElement("div");
    launcher.setAttribute("role", "region");
    launcher.setAttribute("aria-label", "Recursos de acessibilidade");
    scrim = document.createElement("div");
    scrim.className = "scrim";
    panel = document.createElement("div");
    panel.className = "panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-labelledby", "lu-a11y-title");
    panel.tabIndex = -1;
    panel.addEventListener("keydown", (e) => {
      if (e.key === "Escape") return closePanel();
      // grupo de opções (radiogroup): setas escolhem a anterior/próxima, como no padrão ARIA
      const t = hostEl?.shadowRoot?.activeElement as HTMLElement | null;
      const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!dir || t?.getAttribute("role") !== "radio") return;
      const radios = Array.from(t.parentElement!.querySelectorAll<HTMLElement>('[role="radio"]'));
      const next = radios[(radios.indexOf(t) + dir + radios.length) % radios.length];
      e.preventDefault();
      next.click();
      (panel.querySelector(`[data-k="${next.dataset.k}"]`) as HTMLElement | null)?.focus();
    });
    toastEl = document.createElement("div");
    toastEl.className = "toast";
    toastEl.setAttribute("role", "status");
    toastEl.setAttribute("aria-live", "polite");
    rootEl.append(launcher, scrim, panel, toastEl);
    rootEl.addEventListener("click", onAction);
    launcher.addEventListener("pointerdown", onDragStart);
    launcher.addEventListener("pointermove", onDragMove);
    launcher.addEventListener("pointerup", onDragEnd);
    launcher.addEventListener("pointercancel", onDragEnd);
    launcher.addEventListener("keydown", onLauncherKey);
    launcher.addEventListener("pointerleave", uncalm);
    launcher.addEventListener("focusout", onLauncherFocusOut);
    document.addEventListener("keydown", onEscape, true);
    document.addEventListener("focusin", onPageFocus, true);
    window.addEventListener("resize", placeLauncher);
    (document.body || document.documentElement).appendChild(hostEl);

    effects = createPageEffects(rootEl, accessibleAccent(cfg.brand.accent, false));
    libras = createLibras(cfg, side(), {
      // o estudante fechou pelo próprio VLibras
      onClosed: () => setPrefs({ ...prefs, libras: false }),
      onUnavailable: () => {
        setPrefs({ ...prefs, libras: false });
        toast("Não foi possível abrir o tradutor de Libras agora.");
      },
    }, { api: boot!.api, preview: preview() });
    face = createFaceNav(rootEl, {
      side: side(),
      toast,
      trapFocus,
      onChange: () => {
        renderLauncher();
        if (panelOpen) renderPanel(true);
      },
    });
    tools = createPageTools(rootEl, { announce: toast, trapFocus, beforeDialog: closePanel });
    dictation = createDictation(rootEl, { toast });
    vkb = createVirtualKeyboard(rootEl, {
      // tecla sem campo em foco: os números da Navegação por teclado, ou um aviso
      onNoField: (k) => {
        if (tools.hintKey(k)) return;
        toast(effective(prefs).focusRing ? "Clique em um campo de texto para digitar, ou digite o número de um item para ir até ele." : "Clique em um campo de texto para digitar.");
      },
    });
    reader = createReaderView(rootEl, { trapFocus, beforeOpen: closePanel, read: readTexts, announce: toast });
    window.addEventListener("pagehide", flushPending);
    document.addEventListener("visibilitychange", onHidden);
    try {
      darkQuery = matchMedia("(prefers-color-scheme: dark)");
      darkQuery.addEventListener?.("change", applyTheme);
    } catch {}
  }

  return {
    boot(c) {
      if (boot) return this.update(c.config);
      boot = c;
      cfg = c.config;
      usage = createUsageTracker({
        api: c.api,
        key: c.key,
        host: c.host,
        owner: () => {
          const o = currentOwner();
          return o === "anon" ? null : o;
        },
        // prévia do painel não conta; fora do escopo o estudante nem vê o plugin
        active: () => !preview() && inScope === true,
        get,
        set,
      });
      mount();
      applyTheme();
      loadPrefs();
      // nada aparece nem muda na página antes de saber se o plugin vale para este estudante
      hostEl!.hidden = true;
      applyAll();
      void decideScope();
      timers.push(setTimeout(syncOwner, 1500));
      // o identify pode chegar segundos depois: escopo por grupo/lista é decidido de novo
      timers.push(setTimeout(() => (inScope ? undefined : void decideScope()), 6000));
      const delay = Math.max(0, cfg.nudge.delay) * 1000;
      // prévia: o convite só aparece quando pedido (nunca consulta a API com a key de prévia)
      if (c.preview) {
        if (c.preview.nudge) timers.push(setTimeout(showNudge, Math.max(400, delay)));
      } else timers.push(setTimeout(() => void maybeNudge(), delay));
    },
    update(config) {
      if (!boot) return;
      cfg = config;
      void decideScope();
      applyTheme();
      effects.setAccent(accessibleAccent(cfg.brand.accent, false));
      libras.update(cfg, side());
      face.setSide(side());
      if (nudgeEl) {
        // configuração nova com o convite aberto: redesenha no lugar, sem mexer no foco
        const keep = nudgeEl.querySelector(".nudge")?.scrollTop ?? 0;
        closeNudge(false);
        showNudge(true);
        const n2 = nudgeEl as HTMLElement | null;
        if (n2) (n2.querySelector(".nudge") as HTMLElement).scrollTop = keep;
      }
      applyAll();
    },
    open(view = "panel") {
      if (!boot) return;
      if (view === "panel") openPanel();
      if (view === "nudge") {
        closePanel();
        showNudge();
      }
      if (view === "libras" && enabled("libras")) {
        closePanel();
        closeNudge();
        if (!prefs.libras) setPrefs({ ...prefs, libras: true });
        libras.show();
      }
      if (view === "face" && enabled("faceNav")) {
        closePanel();
        closeNudge();
        face.openIntro();
      }
    },
    close() {
      closePanel();
      closeNudge();
    },
    setExternal(input) {
      if (!boot) return;
      syncOwner();
      ext = normalizeExternalState(input);
      // aplica a última configuração salva na plataforma — mas um reenvio antigo, chegado depois
      // de o estudante já ter mudado algo nesta página, não desfaz a mudança dele
      if (external() && ext.prefs && (!extAdopted || !changedSinceExt)) {
        if (JSON.stringify(ext.prefs) !== JSON.stringify(prefs)) {
          prefs = ext.prefs;
          prefsAt = Date.now();
          dirty = false;
          storeLocal();
          applyAll();
        }
      }
      extAdopted = true;
      changedSinceExt = false;
      extResolve?.();
      if (external()) {
        void decideScope();
        if (!nudgeEl) void maybeNudge(false);
      }
    },
    getState() {
      const i = boot?.identity() ?? {};
      return {
        user: { id: i.id == null ? null : String(i.id), email: typeof i.email === "string" ? i.email : null },
        prefs: { ...prefs },
        activeProfiles: [...prefs.profiles],
      };
    },
    identify() {
      if (!boot || preview()) return;
      const before = owner;
      syncOwner();
      if (owner === before) return;
      // outro estudante: o convite pendente era do anterior
      closeNudge();
      invited = false;
      inviteeProfile = null;
      if (owner !== "anon") timers.push(setTimeout(() => void maybeNudge(false), Math.max(0, cfg.nudge.delay) * 1000));
    },
    destroy() {
      timers.forEach(clearTimeout);
      flushPending();
      usage?.destroy();
      usage = null;
      window.removeEventListener("pagehide", flushPending);
      window.removeEventListener("resize", placeLauncher);
      document.removeEventListener("keydown", onEscape, true);
      document.removeEventListener("focusin", onPageFocus, true);
      document.removeEventListener("visibilitychange", onHidden);
      closePanel();
      closeNudge();
      face?.destroy();
      libras?.destroy();
      tools?.destroy();
      dictation?.destroy();
      vkb?.destroy();
      reader?.destroy();
      effects?.destroy();
      window.speechSynthesis?.cancel();
      for (const k of Object.keys(memory)) delete memory[k];
      if (pushTimer) clearTimeout(pushTimer);
      prefs = { ...DEFAULT_PREFS };
      prefsAt = 0;
      dirty = false;
      resetExternal();
      nudgeMemo = null;
      pulling = Promise.resolve();
      inScope = null;
      remoteBlocked = false;
      invited = false;
      inviteeProfile = null;
      hostEl?.remove();
      hostEl = null;
      boot = null;
    },
  };
}

(window as unknown as { __luumuA11y?: A11yWidget }).__luumuA11y = createWidget();
