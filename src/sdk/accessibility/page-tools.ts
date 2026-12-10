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
  let state: PageToolsState = { keyNav: false, highlightHover: false, magnifier: false, altText: false };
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

  const onKey = (e: KeyboardEvent) => {
    if (!state.keyNav || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const t = e.target as Element | null;
    if (t?.closest?.(`[${UI_ATTR}]`) || typing(t) || typing(document.activeElement)) return;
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

  let listening = false;
  function listen(on: boolean) {
    if (on === listening) return;
    listening = on;
    if (on) {
      document.addEventListener("mouseover", onOver, true);
      document.addEventListener("mousemove", onMove, { capture: true, passive: true });
      document.addEventListener("focusin", onFocus, true);
      document.documentElement.addEventListener("mouseleave", onLeaveDoc);
    } else {
      document.removeEventListener("mouseover", onOver, true);
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("focusin", onFocus, true);
      document.documentElement.removeEventListener("mouseleave", onLeaveDoc);
    }
  }

  let keys = false;
  return {
    apply(s) {
      state = { ...s };
      html.classList.toggle("lu-a11y-hover", s.highlightHover);
      if (!s.highlightHover) setHighlight(null);
      if (!s.magnifier) hideMag();
      if (!s.altText) hideAlt();
      listen(s.highlightHover || s.magnifier || s.altText);
      if (s.keyNav !== keys) {
        keys = s.keyNav;
        // fase de "bolha" na janela: se o site já usa a tecla (preventDefault), o atalho não age
        if (keys) window.addEventListener("keydown", onKey);
        else window.removeEventListener("keydown", onKey);
      }
    },
    openStructure,
    openShortcuts,
    destroy() {
      this.apply({ keyNav: false, highlightHover: false, magnifier: false, altText: false });
      if (raf) cancelAnimationFrame(raf);
      closeDialog(false);
      html.classList.remove("lu-a11y-hover");
      document.querySelectorAll(`.${FLASH}`).forEach((el) => el.classList.remove(FLASH));
      mag.remove();
      tip.remove();
    },
  };
}
