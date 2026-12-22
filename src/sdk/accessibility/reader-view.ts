/*
  Leitura sem distrações: abre, sobre a página, só o texto principal — títulos, parágrafos,
  listas, citações e imagens com descrição — numa coluna estreita, sem menus, anúncios nem
  animações. Tema escuro por padrão (também claro e sépia), tamanho da letra ajustável e
  "Ouvir" com a voz do navegador.

  O conteúdo é COPIADO como texto (textContent), nunca como HTML: nada do site (script, estilo,
  evento) entra na janela. A escolha de tema e tamanho vale até fechar a aba.
*/
import { icon } from "./icons";

const UI_ATTR = "data-luumu-ui";
const BLOCKS = "h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,figcaption,dt,dd,img";
// enunciados de atividade costumam estar dentro de <form>: formulário NÃO sai
const SKIP = "nav,aside,button,[role=navigation],[role=banner],[role=contentinfo],[role=complementary],[role=search],[hidden],[aria-hidden=true],script,style,noscript,template";
const MAX_BLOCKS = 500;

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export type ReaderBlock = { tag: string; text: string; src?: string };

/** O texto principal da página, em ordem: começa por <main>/<article> e ignora menus e rodapés. */
export function extractReadable(): { title: string; blocks: ReaderBlock[] } {
  const main = document.querySelector<HTMLElement>("main,[role=main]");
  const articles = document.querySelectorAll("article");
  const root = main ?? (articles.length === 1 ? (articles[0] as HTMLElement) : document.body);
  const blocks: ReaderBlock[] = [];
  if (root) {
    root.querySelectorAll<HTMLElement>(BLOCKS).forEach((el) => {
      if (blocks.length >= MAX_BLOCKS) return;
      if (el.closest(`[${UI_ATTR}]`)) return;
      // um menu/rodapé DENTRO do conteúdo principal também fica de fora (mas não o próprio <main>)
      const skip = el.closest(SKIP);
      if (skip && root.contains(skip) && skip !== root) return;
      // sem <main>, cabeçalho e rodapé do site ficam de fora; dentro do <main> são do conteúdo
      if (root === document.body && el.closest("header,footer")) return;
      const tag = el.tagName.toLowerCase();
      if (tag === "img") {
        const alt = clean(el.getAttribute("alt") || "");
        const src = (el as HTMLImageElement).currentSrc || (el as HTMLImageElement).src;
        if (alt && src && /^(https?:|data:image\/)/.test(src)) blocks.push({ tag, text: alt, src });
        return;
      }
      // bloco dentro de outro bloco (p dentro de li, por exemplo) já entrou pelo de fora
      if (el.parentElement?.closest("p,li,blockquote,pre,figcaption,dt,dd,h1,h2,h3,h4,h5,h6")) return;
      const text = tag === "pre" ? (el.textContent || "").trim() : clean(el.innerText || el.textContent || "");
      if (text.length >= 2) blocks.push({ tag, text });
    });
  }
  const h1 = blocks.find((b) => b.tag === "h1");
  return { title: h1?.text || clean(document.title) || "Leitura", blocks };
}

type Theme = "dark" | "light" | "sepia";
const THEMES: { id: Theme; label: string }[] = [
  { id: "dark", label: "Escuro" },
  { id: "light", label: "Claro" },
  { id: "sepia", label: "Sépia" },
];
const SIZES = [16, 18, 20, 23, 26, 30];

export interface ReaderView {
  open(): void;
  close(): void;
  readonly isOpen: boolean;
  destroy(): void;
}

export function createReaderView(
  root: HTMLElement,
  deps: {
    trapFocus: (container: HTMLElement, focusSelf?: boolean) => (restore?: boolean) => void;
    beforeOpen: () => void;
    /** lê os textos em voz alta; null = parar */
    read: (texts: string[] | null) => void;
    announce: (msg: string) => void;
  }
): ReaderView {
  let el: HTMLElement | null = null;
  let release: ((restore?: boolean) => void) | null = null;
  let theme: Theme = "dark";
  let size = 2;
  let content: { title: string; blocks: ReaderBlock[] } = { title: "", blocks: [] };

  function blockHtml(b: ReaderBlock): string {
    if (b.tag === "img") return `<figure><img src="${esc(b.src!)}" alt="${esc(b.text)}" loading="lazy"><figcaption>${esc(b.text)}</figcaption></figure>`;
    // a página já tem um h1 (o título da janela é h2): os títulos do conteúdo descem um nível
    const h = /^h([1-6])$/.exec(b.tag);
    if (h) {
      const n = Math.min(6, Number(h[1]) + 1);
      return `<h${n}>${esc(b.text)}</h${n}>`;
    }
    if (b.tag === "li") return `<p class="rv-li">${esc(b.text)}</p>`;
    if (b.tag === "blockquote") return `<blockquote>${esc(b.text)}</blockquote>`;
    if (b.tag === "pre") return `<pre>${esc(b.text)}</pre>`;
    return `<p>${esc(b.text)}</p>`;
  }

  function render() {
    if (!el) return;
    const body = content.blocks.filter((b, i) => !(i === 0 && b.tag === "h1" && b.text === content.title));
    el.className = `rv rv-${theme}`;
    el.style.setProperty("--rv-size", `${SIZES[size]}px`);
    el.innerHTML = `<div class="rv-bar">
  <strong class="rv-name">${icon("reader", 20, 2.2)}<span>Leitura sem distrações</span></strong>
  <div class="rv-tools">
    <div class="chips rv-themes" role="radiogroup" aria-label="Cores da leitura">${THEMES.map(
      (t) => `<button type="button" class="chip" role="radio" aria-checked="${t.id === theme}" data-r="theme" data-v="${t.id}">${t.label}</button>`
    ).join("")}</div>
    <div class="stepper" role="group" aria-label="Tamanho da letra">
      <button type="button" data-r="size" data-d="-1" aria-label="A− Diminuir a letra"${size === 0 ? " disabled" : ""}>A−</button>
      <button type="button" data-r="size" data-d="1" aria-label="A+ Aumentar a letra"${size === SIZES.length - 1 ? " disabled" : ""}>A+</button>
    </div>
    <button type="button" class="chip" data-r="listen">▶ Ouvir</button>
    <button type="button" class="chip" data-r="stop">■ Parar</button>
    <button type="button" class="x rv-x" data-r="close" aria-label="Fechar a leitura">${icon("close", 22, 2.4)}</button>
  </div>
</div>
<article class="rv-doc">
  <h2 class="rv-title" id="lu-rv-t">${esc(content.title)}</h2>
  ${body.length ? body.map(blockHtml).join("") : `<p class="rv-empty">Não encontrei um texto principal nesta página.</p>`}
</article>`;
  }

  function onClick(e: Event) {
    e.stopPropagation();
    const b = (e.target as Element).closest("[data-r]") as HTMLElement | null;
    if (!b) return;
    const a = b.dataset.r;
    const focusKey = `[data-r="${a}"]${b.dataset.v ? `[data-v="${b.dataset.v}"]` : ""}${b.dataset.d ? `[data-d="${b.dataset.d}"]` : ""}`;
    if (a === "close") return close();
    if (a === "theme") theme = b.dataset.v as Theme;
    if (a === "size") size = Math.min(SIZES.length - 1, Math.max(0, size + Number(b.dataset.d)));
    if (a === "listen") return deps.read([content.title, ...content.blocks.map((x) => x.text)]);
    if (a === "stop") return deps.read(null);
    const scroll = el!.scrollTop;
    render();
    el!.scrollTop = scroll;
    (el!.querySelector(focusKey) as HTMLElement | null)?.focus();
  }

  function open() {
    if (el) return;
    content = extractReadable();
    deps.beforeOpen();
    el = document.createElement("div");
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-labelledby", "lu-rv-t");
    el.tabIndex = -1;
    render();
    el.addEventListener("click", onClick);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    });
    root.appendChild(el);
    release = deps.trapFocus(el, true);
    if (!content.blocks.length) deps.announce("Não encontrei um texto principal nesta página.");
  }
  function close() {
    if (!el) return;
    deps.read(null);
    release?.();
    release = null;
    el.remove();
    el = null;
  }

  return {
    open,
    close,
    get isOpen() {
      return !!el;
    },
    destroy() {
      if (el) {
        release?.(false);
        release = null;
        el.remove();
        el = null;
      }
    },
  };
}
