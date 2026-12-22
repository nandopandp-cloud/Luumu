/*
  Ferramentas de navegação e apoio à leitura que acompanham o mouse e o teclado NA PÁGINA:

   - Navegação por atalhos: uma tecla leva ao próximo título (H), link (K), botão (B), campo (F),
     região (R) ou ao conteúdo principal (M); com Shift, ao anterior; "?" mostra a lista. Só
     funciona fora de campos de texto e quando o próprio site não usou a tecla (defaultPrevented).
   - Estrutura da página: janela com os títulos, regiões e links; escolher um leva até ele.
   - Destacar conteúdo: realça o bloco sob o mouse (ou o elemento em foco).
   - Ampliador de texto: mostra em letras grandes o texto sob o mouse (ou do elemento em foco).
   - Texto alternativo: mostra a descrição (alt) da imagem sob o mouse ou dentro do elemento em foco.

  Os balões e janelas vivem no Shadow DOM do widget; na página só entram classes `lu-a11y-*`
  (CSS em page-effects.ts), removidas ao desligar.
*/
import { accessibleName, readableFrom } from "./page-effects";
import { icon } from "./icons";

const UI_ATTR = "data-luumu-ui";
const HL = "lu-a11y-hl";
const FLASH = "lu-a11y-flash";
const ALT = "lu-a11y-alt";

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const INTERACTIVE = "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[contenteditable=true]";
const LANDMARKS =
  "main,nav,header,footer,aside,form[aria-label],form[aria-labelledby],section[aria-label],section[aria-labelledby],[role=main],[role=navigation],[role=banner],[role=contentinfo],[role=complementary],[role=search],[role=region],[role=form]";
const IMAGES = "img,[role=img],svg[aria-label],input[type=image],area[alt]";
const HINTABLE =
  "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[role=textbox],[role=combobox],[contenteditable=true],[tabindex]:not([tabindex='-1'])";
const MAX_HINTS = 199;

type Kind = "h" | "k" | "b" | "f" | "r";
const KINDS: Record<Kind, { sel: string; one: string; none: string }> = {
  h: { sel: "h1,h2,h3,h4,h5,h6,[role=heading]", one: "Título", none: "Nenhum título nesta página." },
  k: { sel: "a[href],[role=link]", one: "Link", none: "Nenhum link nesta página." },
  b: { sel: "button,[role=button],input[type=button],input[type=submit],input[type=reset]", one: "Botão", none: "Nenhum botão nesta página." },
  f: {
    sel: "input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]),select,textarea,[contenteditable=true],[role=textbox],[role=combobox]",
    one: "Campo",
    none: "Nenhum campo nesta página.",
  },
  r: { sel: LANDMARKS, one: "Região", none: "Nenhuma região marcada nesta página." },
};

export const SHORTCUTS: { keys: string; what: string }[] = [
  { keys: "H", what: "Próximo título" },
  { keys: "K", what: "Próximo link" },
  { keys: "B", what: "Próximo botão" },
  { keys: "F", what: "Próximo campo de formulário" },
  { keys: "R", what: "Próxima região (menu, conteúdo, rodapé…)" },
  { keys: "M", what: "Ir para o conteúdo principal" },
  { keys: "Shift + letra", what: "Volta para o anterior" },
  { keys: "?", what: "Mostra esta lista" },
  { keys: "Número", what: "Com a Navegação por teclado ligada: vai até o item com aquele número" },
];

function visible(el: Element): boolean {
  if (el.closest(`[${UI_ATTR}],[hidden],[aria-hidden="true"],[inert]`)) return false;
  const cs = getComputedStyle(el);
  return cs.display !== "none" && cs.visibility !== "hidden";
}

/** Elementos de um tipo, na ordem do documento, visíveis e fora do widget. */
export function elementsOf(kind: Kind): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(KINDS[kind].sel)).filter(visible);
}

function headingLevel(el: Element): number {
  const m = /^H([1-6])$/.exec(el.tagName);
  if (m) return Number(m[1]);
  const n = Number(el.getAttribute("aria-level"));
  return n >= 1 && n <= 6 ? n : 2;
}

const REGION_NAMES: Record<string, string> = {
  main: "Conteúdo principal",
  navigation: "Navegação",
  banner: "Cabeçalho",
  contentinfo: "Rodapé",
  complementary: "Conteúdo complementar",
  search: "Busca",
  form: "Formulário",
  region: "Região",
};
function regionRole(el: Element): string {
  const role = el.getAttribute("role");
  if (role && REGION_NAMES[role]) return role;
  const tag = el.tagName.toLowerCase();
  if (tag === "main") return "main";
  if (tag === "nav") return "navigation";
  if (tag === "aside") return "complementary";
  if (tag === "form") return "form";
  if (tag === "section") return "region";
  // header/footer só são cabeçalho/rodapé da página quando não estão dentro de um artigo/seção
  if (tag === "header") return el.parentElement?.closest("article,section,main,aside,nav") ? "region" : "banner";
  if (tag === "footer") return el.parentElement?.closest("article,section,main,aside,nav") ? "region" : "contentinfo";
  return "region";
}
function regionLabel(el: Element): string {
  const kind = REGION_NAMES[regionRole(el)];
  const own = el.getAttribute("aria-label") || (el.getAttribute("aria-labelledby") ? accessibleName(el) : "");
  return own ? `${kind}: ${clean(own)}` : kind;
}

/** Descrição de uma imagem para o balão do texto alternativo. */
export function altDescription(el: Element): string {
  const alt = el.getAttribute("alt");
  const label = el.getAttribute("aria-label") || (el.tagName.toLowerCase() === "svg" ? el.querySelector("title")?.textContent : null);
  const text = clean(label ?? alt ?? "");
  if (text) return `Imagem: ${text}`;
  if (alt === "" || el.getAttribute("role") === "presentation") return "Imagem decorativa (sem descrição)";
  return "Imagem sem texto alternativo";
}

export interface PageToolsState {
  keyNav: boolean;
  /** números nos links, botões e campos visíveis (Navegação por teclado) */
  hints: boolean;
  highlightHover: boolean;
  magnifier: boolean;
  altText: boolean;
}

export interface PageTools {
  apply(s: PageToolsState): void;
  /** janela "Estrutura da página" */
  openStructure(): void;
  /** janela com a lista de atalhos */
  openShortcuts(): void;
  /** tecla vinda do teclado virtual sem campo em foco (números); true = usada */
  hintKey(key: string): boolean;
  destroy(): void;
}

export function createPageTools(
  root: HTMLElement,
  deps: {
    announce: (msg: string) => void;
    trapFocus: (container: HTMLElement, focusSelf?: boolean) => (restore?: boolean) => void;
    /** antes de abrir uma janela (fecha o painel do plugin) */
    beforeDialog: () => void;
  }
): PageTools {
  let state: PageToolsState = { keyNav: false, hints: false, highlightHover: false, magnifier: false, altText: false };
  const html = document.documentElement;

  /* ------------------------------------------------ ir até um elemento */
  let anchor: HTMLElement | null = null;
  function goTo(el: HTMLElement, label: string) {
    const focusable = el.matches("a[href],button,input,select,textarea,summary,[tabindex],[contenteditable=true]");
    if (!focusable) {
      // títulos e regiões recebem foco só enquanto o estudante está neles
      el.setAttribute("tabindex", "-1");
      el.addEventListener("blur", () => el.getAttribute("tabindex") === "-1" && el.removeAttribute("tabindex"), { once: true });
    }
    anchor = el;
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus?.();
    }
    el.scrollIntoView?.({ block: "center", behavior: "auto" });
    el.classList.add(FLASH);
    setTimeout(() => el.classList.remove(FLASH), 1600);
    deps.announce(label);
  }

  function labelFor(kind: Kind, el: HTMLElement, i: number, n: number): string {
    const name = kind === "r" ? regionLabel(el) : clean(accessibleName(el)).slice(0, 120) || "sem nome";
    const what = kind === "h" ? `Título nível ${headingLevel(el)}` : KINDS[kind].one;
    return kind === "r" ? `${name} (${i + 1} de ${n})` : `${what} ${i + 1} de ${n}: ${name}`;
  }

  function step(kind: Kind, back: boolean) {
    const list = elementsOf(kind);
    if (!list.length) return deps.announce(KINDS[kind].none);
    const active = document.activeElement as HTMLElement | null;
    const from = anchor?.isConnected && (active === anchor || anchor.contains(active)) ? anchor : active && active !== document.body ? active : null;
    let i: number;
    if (!from) i = back ? list.length - 1 : 0;
    else if (back) {
      i = -1;
      for (let j = list.length - 1; j >= 0; j--) {
        if (list[j] !== from && from.compareDocumentPosition(list[j]) & Node.DOCUMENT_POSITION_PRECEDING && !list[j].contains(from)) {
          i = j;
          break;
        }
      }
      if (i < 0) i = list.length - 1; // volta para o último
    } else {
      i = list.findIndex((el) => el !== from && !!(from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) && !from.contains(el));
      if (i < 0) i = 0; // recomeça do primeiro
    }
    goTo(list[i], labelFor(kind, list[i], i, list.length));
  }

  function goMain() {
    const main = (document.querySelector("main,[role=main]") as HTMLElement | null) ?? elementsOf("h").find((h) => h.tagName === "H1") ?? null;
    if (!main) return deps.announce("Esta página não marca o conteúdo principal.");
    goTo(main, "Conteúdo principal");
  }

  const typing = (el: Element | null) =>
    !!el && (el.matches?.("input,textarea,select,[contenteditable=''],[contenteditable=true],[role=textbox],[role=combobox]") || (el as HTMLElement).isContentEditable);

  /*
    A tecla é da página? Não quando se digita num campo, nem dentro de uma janela do plugin
    (painel, convite, estrutura, leitura, teclado virtual). O botão de acessibilidade conta como
    página: é nele que o foco fica ao fechar o painel, logo depois de ligar o recurso.
  */
  function pageKey(e: KeyboardEvent): boolean {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return false;
    const inner = (e.composedPath?.()[0] as Element | undefined) ?? (e.target as Element | null);
    if (inner && root.contains(inner)) return !!inner.closest?.(".launcher");
    if ((e.target as Element | null)?.closest?.(`[${UI_ATTR}]`)) return !root.querySelector(".mwrap,.rv") && !root.querySelector(".panel.open");
    return !typing(inner ?? null) && !typing(document.activeElement);
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.repeat || !pageKey(e)) return;
    if (state.hints && hintKey(e.key)) {
      e.preventDefault();
      return;
    }
    if (!state.keyNav) return;
    if (e.key === "?") {
      e.preventDefault();
      return openShortcuts();
    }
    const k = e.key.toLowerCase();
    if (k === "m" && !e.shiftKey) {
      e.preventDefault();
      return goMain();
    }
    if (k in KINDS) {
      e.preventDefault();
      step(k as Kind, e.shiftKey);
    }
  };

  /* ------------------------------------------------ números nos itens (navegação por teclado) */
  /*
    Cada link, botão e campo VISÍVEL ganha um número. Digitar o número leva até o item: links e
    botões são acionados, campos recebem o foco. Se nenhum outro número começa com o que foi
    digitado (ex.: "7" com 12 itens), vai na hora; senão espera Enter ou 1 s ("1" pode ser 1, 10,
    11…). Backspace apaga, Esc cancela. Os números acompanham a rolagem e mudanças da página.
  */
  const hintLayer = document.createElement("div");
  hintLayer.className = "hints";
  hintLayer.hidden = true;
  hintLayer.setAttribute("aria-hidden", "true"); // apoio visual: o leitor de tela tem a própria navegação
  const hintBar = document.createElement("div");
  hintBar.className = "hint-bar";
  hintBar.hidden = true;
  hintBar.setAttribute("aria-hidden", "true");
  root.append(hintLayer, hintBar);
  let hinted: HTMLElement[] = [];
  let typed = "";
  let typedTimer: ReturnType<typeof setTimeout> | null = null;
  let hintRaf = 0;
  let hintObserver: MutationObserver | null = null;
  let hintDebounce: ReturnType<typeof setTimeout> | null = null;

  function hintTargets(): HTMLElement[] {
    const W = innerWidth;
    const H = innerHeight;
    const out: HTMLElement[] = [];
    const seen = new Set<Element>();
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(HINTABLE))) {
      if (out.length >= MAX_HINTS) break;
      if ((el as HTMLButtonElement).disabled || el.closest(`[${UI_ATTR}],[hidden],[aria-hidden="true"],[inert]`)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.right < 0 || r.top > H || r.left > W) continue;
      // item dentro de outro item numerado (ícone dentro de um link): fica só o de fora
      let up = el.parentElement;
      while (up && !seen.has(up)) up = up.parentElement;
      if (up) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || parseFloat(cs.opacity) === 0) continue;
      // coberto por outra coisa (menu fechado atrás de um modal, por exemplo): sem número
      const cx = Math.min(W - 1, Math.max(0, r.left + Math.min(r.width / 2, 12)));
      const cy = Math.min(H - 1, Math.max(0, r.top + r.height / 2));
      const top = document.elementFromPoint?.(cx, cy);
      if (top && top !== el && !el.contains(top) && !top.contains(el) && !top.closest?.(`[${UI_ATTR}]`)) continue;
      seen.add(el);
      out.push(el);
    }
    return out;
  }
  function drawHints() {
    hintRaf = 0;
    if (!state.hints) return;
    hinted = hintTargets();
    hintLayer.innerHTML = hinted
      .map((el, i) => {
        const r = el.getBoundingClientRect();
        const n = String(i + 1);
        const match = typed && n.startsWith(typed) ? (n === typed ? " exact" : " match") : typed ? " dim" : "";
        // acima e à esquerda do item, cobrindo o mínimo do texto dele
        return `<span class="hint${match}" style="left:${Math.max(2, Math.round(r.left) - 10)}px;top:${Math.max(2, Math.round(r.top) - 12)}px">${n}</span>`;
      })
      .join("");
    hintLayer.hidden = false;
  }
  const redrawHints = () => {
    if (state.hints && !hintRaf) hintRaf = requestAnimationFrame(drawHints);
  };
  const laterHints = () => {
    if (hintDebounce) clearTimeout(hintDebounce);
    hintDebounce = setTimeout(redrawHints, 250);
  };
  function setTyped(v: string) {
    typed = v;
    if (typedTimer) clearTimeout(typedTimer);
    typedTimer = null;
    hintBar.hidden = !typed;
    if (typed) hintBar.innerHTML = `Ir para o item <strong>${esc(typed)}</strong> · Enter confirma · Esc cancela`;
    drawHints();
  }
  function activate(n: number) {
    const el = hinted[n - 1];
    setTyped("");
    if (!el || !el.isConnected) return deps.announce(`Não há item ${n} na tela.`);
    const name = clean(accessibleName(el)).slice(0, 100) || "sem nome";
    const field = el.matches("input:not([type=button]):not([type=submit]):not([type=reset]):not([type=checkbox]):not([type=radio]):not([type=image]),textarea,select,[contenteditable=true],[role=textbox],[role=combobox]");
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus?.();
    }
    el.classList.add(FLASH);
    setTimeout(() => el.classList.remove(FLASH), 1200);
    if (field) return deps.announce(`${n}: campo ${name}. Pode digitar.`);
    deps.announce(`${n}: ${name}`);
    el.click();
  }
  /** Uma tecla para os números (teclado físico ou virtual). true = a tecla foi usada. */
  function hintKey(key: string): boolean {
    if (!state.hints) return false;
    if (/^[0-9]$/.test(key)) {
      const next = typed + key;
      if (Number(next) < 1 || Number(next) > hinted.length) {
        setTyped("");
        deps.announce(`Não há item ${Number(next)} na tela.`);
        return true;
      }
      setTyped(next);
      // nenhum número maior começa com o digitado: vai direto
      if (Number(next) * 10 > hinted.length) activate(Number(next));
      else typedTimer = setTimeout(() => activate(Number(typed)), 1000);
      return true;
    }
    if (!typed) return false;
    if (key === "Enter") activate(Number(typed));
    else if (key === "Escape") setTyped("");
    else if (key === "Backspace") setTyped(typed.slice(0, -1));
    else return false;
    return true;
  }
  function hintsOn(on: boolean) {
    if (on) {
      window.addEventListener("scroll", redrawHints, { capture: true, passive: true });
      window.addEventListener("resize", redrawHints);
      if (typeof MutationObserver !== "undefined" && document.body) {
        hintObserver = new MutationObserver((list) => {
          if (list.some((m) => !(m.target as Element).closest?.(`[${UI_ATTR}]`))) laterHints();
        });
        hintObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open", "aria-expanded"] });
      }
      drawHints();
    } else {
      window.removeEventListener("scroll", redrawHints, true);
      window.removeEventListener("resize", redrawHints);
      hintObserver?.disconnect();
      hintObserver = null;
      if (hintDebounce) clearTimeout(hintDebounce);
      if (hintRaf) cancelAnimationFrame(hintRaf);
      hintRaf = 0;
      typed = "";
      if (typedTimer) clearTimeout(typedTimer);
      hinted = [];
      hintLayer.innerHTML = "";
      hintLayer.hidden = hintBar.hidden = true;
    }
  }

  /* ------------------------------------------------ janelas (atalhos e estrutura) */
  let dlg: HTMLElement | null = null;
  let release: ((restore?: boolean) => void) | null = null;
  function closeDialog(restore = true) {
    release?.(restore);
    release = null;
    dlg?.remove();
    dlg = null;
  }
  function dialog(title: string, body: string, onPick?: (btn: HTMLElement) => void) {
    closeDialog(false);
    deps.beforeDialog();
    dlg = document.createElement("div");
    dlg.className = "mwrap";
    dlg.innerHTML = `<div class="modal tool" role="dialog" aria-modal="true" aria-labelledby="lu-tool-t" tabindex="-1">
  <button type="button" class="x tool-x" data-t="close" aria-label="Fechar">${icon("close", 22, 2.4)}</button>
  <h2 class="m-title" id="lu-tool-t">${esc(title)}</h2>${body}</div>`;
    dlg.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      e.stopPropagation();
      if (t === dlg || t.closest('[data-t="close"]')) return closeDialog();
      const b = t.closest("[data-t]") as HTMLElement | null;
      if (b && onPick) onPick(b);
    });
    dlg.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeDialog();
      }
    });
    root.appendChild(dlg);
    release = deps.trapFocus(dlg.querySelector(".modal") as HTMLElement, true);
  }

  function openShortcuts() {
    const rows = SHORTCUTS.map((s) => `<li><kbd>${esc(s.keys)}</kbd><span>${esc(s.what)}</span></li>`).join("");
    dialog(
      "Atalhos de navegação",
      `<p class="m-text">Funcionam quando o cursor não está num campo de texto. Cada tecla leva ao próximo item e diz onde você chegou.</p><ul class="keys">${rows}</ul>
       <div class="m-actions"><button type="button" class="btn primary" data-t="close">Entendi</button></div>`
    );
  }

  type Entry = { el: HTMLElement; label: string; badge: string; indent: number };
  function structure(): Record<"h" | "r" | "k", Entry[]> {
    return {
      h: elementsOf("h")
        .map((el) => ({ el, label: clean(accessibleName(el)).slice(0, 140), badge: `H${headingLevel(el)}`, indent: headingLevel(el) - 1 }))
        .filter((x) => x.label),
      r: elementsOf("r").map((el) => ({ el, label: regionLabel(el), badge: "", indent: 0 })),
      k: elementsOf("k")
        .map((el) => ({ el, label: clean(accessibleName(el)).slice(0, 140), badge: "", indent: 0 }))
        .filter((x) => x.label)
        .slice(0, 300),
    };
  }

  function openStructure() {
    const data = structure();
    let tab: "h" | "r" | "k" = data.h.length ? "h" : data.r.length ? "r" : "k";
    const TABS: { id: "h" | "r" | "k"; label: string; none: string }[] = [
      { id: "h", label: "Títulos", none: "Esta página não tem títulos marcados." },
      { id: "r", label: "Regiões", none: "Esta página não marca regiões (menu, conteúdo, rodapé)." },
      { id: "k", label: "Links", none: "Esta página não tem links." },
    ];
    const body = () => {
      const t = TABS.find((x) => x.id === tab)!;
      const list = data[tab];
      return `<div class="chips st-tabs" role="group" aria-label="O que listar">${TABS.map(
        (x) => `<button type="button" class="chip" data-t="tab" data-v="${x.id}" aria-pressed="${x.id === tab}">${x.label} (${data[x.id].length})</button>`
      ).join("")}</div>
      ${list.length
        ? `<ol class="st-list" aria-label="${t.label}">${list
            .map(
              (x, i) =>
                `<li style="padding-left:${x.indent * 14}px"><button type="button" data-t="go" data-i="${i}">${x.badge ? `<span class="st-b" aria-hidden="true">${x.badge}</span>` : ""}<span>${esc(x.label)}</span></button></li>`
            )
            .join("")}</ol>`
        : `<p class="m-text">${t.none}</p>`}`;
    };
    const draw = () => {
      const holder = dlg?.querySelector(".st-body");
      if (holder) holder.innerHTML = body();
    };
    dialog("Estrutura da página", `<div class="st-body">${body()}</div>`, (b) => {
      if (b.dataset.t === "tab") {
        tab = b.dataset.v as typeof tab;
        draw();
        (dlg?.querySelector(`[data-t="tab"][data-v="${tab}"]`) as HTMLElement | null)?.focus();
        return;
      }
      if (b.dataset.t === "go") {
        const x = data[tab][Number(b.dataset.i)];
        closeDialog(false);
        if (x?.el.isConnected) goTo(x.el, tab === "h" ? `Título nível ${headingLevel(x.el)}: ${x.label}` : x.label);
      }
    });
  }

  /* ------------------------------------------------ destaque, ampliador e texto alternativo */
  const mag = document.createElement("div");
  mag.className = "mag";
  mag.hidden = true;
  mag.setAttribute("aria-hidden", "true"); // repete o texto da página: o leitor de tela já lê o original
  const tip = document.createElement("div");
  tip.className = "alt-tip";
  tip.hidden = true;
  tip.setAttribute("aria-hidden", "true"); // o leitor de tela já lê o alt da própria imagem
  root.append(mag, tip);

  let hl: HTMLElement | null = null;
  let magEl: Element | null = null;
  let altEl: Element | null = null;

  function setHighlight(el: HTMLElement | null) {
    if (el === hl) return;
    hl?.classList.remove(HL);
    hl = el;
    hl?.classList.add(HL);
  }
  /** Balão logo abaixo do elemento (ou acima, se não couber), sem cobrir o que está sendo lido. */
  function place(box: HTMLElement, x: number, anchor: Element) {
    const r = anchor.getBoundingClientRect();
    const w = box.offsetWidth || 320;
    const h = box.offsetHeight || 60;
    const left = Math.min(Math.max(8, x - w / 2), innerWidth - w - 8);
    const top = r.bottom + 10 + h <= innerHeight - 8 ? r.bottom + 10 : r.top - h - 10 >= 8 ? r.top - h - 10 : Math.max(8, innerHeight - h - 8);
    box.style.left = `${Math.round(left)}px`;
    box.style.top = `${Math.round(top)}px`;
  }
  function smallestText(t: Element): HTMLElement | null {
    for (let el = t as HTMLElement | null; el && el !== document.body; el = el.parentElement) {
      if (el.closest?.(`[${UI_ATTR}]`)) return null;
      for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && (n.nodeValue || "").trim()) return el;
    }
    return null;
  }
  function showMag(el: Element, text: string, x: number) {
    const s = clean(text).slice(0, 360);
    if (!s) return hideMag();
    magEl = el;
    if (mag.textContent !== s) mag.textContent = s;
    mag.hidden = false;
    place(mag, x, el);
  }
  function hideMag() {
    mag.hidden = true;
    magEl = null;
  }
  function showAlt(img: Element, x?: number) {
    if (altEl !== img) {
      altEl?.classList.remove(ALT);
      altEl = img;
      img.classList.add(ALT);
      tip.textContent = altDescription(img);
    }
    tip.hidden = false;
    const r = img.getBoundingClientRect();
    place(tip, x ?? r.left + r.width / 2, img);
  }
  function hideAlt() {
    altEl?.classList.remove(ALT);
    altEl = null;
    tip.hidden = true;
  }

  const onOver = (e: MouseEvent) => {
    const t = e.target as Element | null;
    if (!t || t.closest?.(`[${UI_ATTR}]`)) return;
    if (state.highlightHover) setHighlight((t.closest(INTERACTIVE) as HTMLElement | null) ?? readableFrom(t) ?? (t.closest(IMAGES) as HTMLElement | null));
    if (state.magnifier) {
      const el = smallestText(t);
      if (el !== magEl) {
        if (el) showMag(el, el.innerText || el.textContent || "", e.clientX);
        else hideMag();
      }
    }
    if (state.altText) {
      const img = t.closest(IMAGES);
      if (img) showAlt(img, e.clientX);
      else hideAlt();
    }
  };
  let raf = 0;
  const onMove = (e: MouseEvent) => {
    if (raf || (mag.hidden && tip.hidden)) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!mag.hidden && magEl) place(mag, e.clientX, magEl);
      if (!tip.hidden && altEl) place(tip, e.clientX, altEl);
    });
  };
  const onFocus = (e: Event) => {
    const t = e.target as HTMLElement | null;
    if (!t || t.closest?.(`[${UI_ATTR}]`) || t === document.body) return;
    if (state.highlightHover) setHighlight(t);
    const r = t.getBoundingClientRect?.();
    const x = r ? r.left + r.width / 2 : innerWidth / 2;
    if (state.magnifier) showMag(t, accessibleName(t), x);
    if (state.altText) {
      const img = t.matches(IMAGES) ? t : t.querySelector(IMAGES);
      if (img) showAlt(img);
      else hideAlt();
    }
  };
  const onLeaveDoc = () => {
    hideMag();
    hideAlt();
  };
  // Esc fecha o balão sem mexer o mouse nem o foco (WCAG 1.4.13); a tecla segue para o site
  const onEsc = (e: KeyboardEvent) => {
    if (e.key === "Escape" && (!mag.hidden || !tip.hidden)) onLeaveDoc();
  };

  let listening = false;
  function listen(on: boolean) {
    if (on === listening) return;
    listening = on;
    if (on) {
      document.addEventListener("mouseover", onOver, true);
      document.addEventListener("mousemove", onMove, { capture: true, passive: true });
      document.addEventListener("focusin", onFocus, true);
      document.documentElement.addEventListener("mouseleave", onLeaveDoc);
      document.addEventListener("keydown", onEsc, true);
    } else {
      document.removeEventListener("mouseover", onOver, true);
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("focusin", onFocus, true);
      document.documentElement.removeEventListener("mouseleave", onLeaveDoc);
      document.removeEventListener("keydown", onEsc, true);
    }
  }

  let keys = false;
  return {
    apply(s) {
      const hintsWere = state.hints;
      state = { ...s };
      if (s.hints !== hintsWere) hintsOn(s.hints);
      html.classList.toggle("lu-a11y-hover", s.highlightHover);
      if (!s.highlightHover) setHighlight(null);
      if (!s.magnifier) hideMag();
      if (!s.altText) hideAlt();
      listen(s.highlightHover || s.magnifier || s.altText);
      const wantKeys = s.keyNav || s.hints;
      if (wantKeys !== keys) {
        keys = wantKeys;
        // fase de "bolha" na janela: se o site já usa a tecla (preventDefault), o atalho não age
        if (keys) window.addEventListener("keydown", onKey);
        else window.removeEventListener("keydown", onKey);
      }
    },
    openStructure,
    openShortcuts,
    hintKey: (key) => hintKey(key),
    destroy() {
      this.apply({ keyNav: false, hints: false, highlightHover: false, magnifier: false, altText: false });
      hintLayer.remove();
      hintBar.remove();
      if (raf) cancelAnimationFrame(raf);
      closeDialog(false);
      html.classList.remove("lu-a11y-hover");
      document.querySelectorAll(`.${FLASH}`).forEach((el) => el.classList.remove(FLASH));
      mag.remove();
      tip.remove();
    },
  };
}
