/*
  Teclado virtual: ao focar um campo de texto da página, um teclado em português (com ç e
  acentos) aparece no rodapé da tela. Serve para quem não usa o teclado físico — mouse, toque,
  ou a navegação por rosto, que "clica" parando sobre as teclas.

  As teclas não roubam o foco do campo com o mouse; com a navegação por rosto (que foca o botão
  antes de clicar) o foco volta para o campo a cada tecla. O teclado some quando o foco vai para
  algo que não é campo, ou pelo botão "Esconder".
*/
import { deleteBackward, editableField, insertText, pressEnter, type TextField } from "./fields";

const UI_ATTR = "data-luumu-ui";

type Layer = "abc" | "sym";
const ROWS: Record<Layer, string[][]> = {
  abc: [
    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
    ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
    ["a", "s", "d", "f", "g", "h", "j", "k", "l", "ç"],
    ["z", "x", "c", "v", "b", "n", "m", ",", ".", "-"],
    ["á", "à", "â", "ã", "é", "ê", "í", "ó", "ô", "õ", "ú"],
  ],
  sym: [
    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
    ["@", "#", "$", "%", "&", "*", "(", ")", "_", "+"],
    ["!", "?", ":", ";", "/", "\\", "=", "'", '"', "°"],
    ["<", ">", "[", "]", "{", "}", "|", "~", "^", "`"],
    ["€", "£", "ª", "º", "§", "¹", "²", "³", "¬", "¢"],
  ],
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const NAMES: Record<string, string> = { ",": "vírgula", ".": "ponto", "-": "hífen", " ": "espaço" };

export interface VirtualKeyboard {
  set(on: boolean): void;
  readonly visible: boolean;
  destroy(): void;
}

export function createVirtualKeyboard(root: HTMLElement): VirtualKeyboard {
  let on = false;
  let field: TextField | null = null;
  let layer: Layer = "abc";
  let shift = false;
  let caps = false;
  const kb = document.createElement("div");
  kb.className = "vk";
  kb.hidden = true;
  kb.setAttribute("role", "group");
  kb.setAttribute("aria-label", "Teclado virtual");

  const upper = () => shift || caps;
  function render() {
    const key = (k: string) => {
      const label = layer === "abc" && upper() ? k.toLocaleUpperCase("pt-BR") : k;
      return `<button type="button" class="vk-k" data-vk="char" data-v="${esc(label)}" aria-label="${esc(NAMES[k] ?? label)}">${esc(label)}</button>`;
    };
    const rows = ROWS[layer].map((r) => `<div class="vk-row">${r.map(key).join("")}</div>`).join("");
    kb.innerHTML = `${rows}
<div class="vk-row">
  <button type="button" class="vk-k vk-w${upper() ? " on" : ""}" data-vk="shift" aria-pressed="${upper()}" aria-label="${caps ? "Maiúsculas fixas" : "Maiúscula"}">⇧</button>
  <button type="button" class="vk-k vk-w" data-vk="layer" aria-label="${layer === "abc" ? "Símbolos" : "Letras"}">${layer === "abc" ? "#+=" : "abc"}</button>
  <button type="button" class="vk-k vk-space" data-vk="char" data-v=" " aria-label="Espaço">espaço</button>
  <button type="button" class="vk-k vk-w" data-vk="back" aria-label="Apagar">⌫</button>
  <button type="button" class="vk-k vk-w" data-vk="enter" aria-label="Enter">↵</button>
  <button type="button" class="vk-k vk-w vk-hide" data-vk="hide" aria-label="Esconder o teclado">✕</button>
</div>`;
  }

  /*
    O campo não pode ficar escondido atrás do teclado: enquanto ele está aberto, o fim da página
    ganha um espaço da altura do teclado (padding no <body>, devolvido ao esconder) e a página
    rola até o campo aparecer — também em páginas curtas, que não tinham para onde rolar.
  */
  let padded: { value: string; priority: string } | null = null;
  function reserve(on: boolean) {
    const body = document.body;
    if (!body) return;
    if (on && !padded) {
      padded = { value: body.style.getPropertyValue("padding-bottom"), priority: body.style.getPropertyPriority("padding-bottom") };
      const base = parseFloat(getComputedStyle(body).paddingBottom) || 0;
      body.style.setProperty("padding-bottom", `${Math.round(base + (kb.offsetHeight || 300) + 16)}px`, "important");
    } else if (!on && padded) {
      body.style.setProperty("padding-bottom", padded.value, padded.priority);
      padded = null;
    }
  }
  function show() {
    if (kb.hidden) {
      kb.hidden = false;
      render();
    }
    reserve(true);
    const r = field?.getBoundingClientRect();
    const top = innerHeight - (kb.offsetHeight || 300);
    if (r && r.bottom > top - 8) window.scrollBy?.({ top: r.bottom - top + 24, behavior: "auto" });
  }
  function hide() {
    kb.hidden = true;
    reserve(false);
  }

  const onFocus = (e: Event) => {
    const t = e.target as Element | null;
    if (t?.closest?.(`[${UI_ATTR}]`)) return; // tecla focada pela navegação por rosto: o campo continua
    field = editableField(t, { allowPassword: true });
    if (field) show();
    else hide();
  };

  function press(btn: HTMLElement) {
    const a = btn.dataset.vk;
    if (a === "hide") return hide();
    if (a === "shift") {
      // um toque: só a próxima letra; dois toques seguidos: maiúsculas fixas
      if (caps) caps = shift = false;
      else if (shift) caps = true;
      else shift = true;
      return render();
    }
    if (a === "layer") {
      layer = layer === "abc" ? "sym" : "abc";
      return render();
    }
    if (!field || !field.isConnected) return;
    (field as HTMLElement).focus?.({ preventScroll: true } as FocusOptions);
    if (a === "char") {
      insertText(field, btn.dataset.v ?? "");
      if (shift && !caps) {
        shift = false;
        render();
      }
    }
    if (a === "back") deleteBackward(field);
    if (a === "enter") pressEnter(field);
  }

  // mouse e toque: a tecla não tira o foco do campo
  kb.addEventListener("pointerdown", (e) => {
    if ((e.target as Element).closest?.("[data-vk]")) e.preventDefault();
  });
  kb.addEventListener("mousedown", (e) => e.preventDefault());
  kb.addEventListener("click", (e) => {
    const btn = (e.target as Element).closest?.("[data-vk]") as HTMLElement | null;
    if (!btn) return;
    e.stopPropagation();
    press(btn);
  });
  root.appendChild(kb);

  return {
    set(next) {
      if (next === on) return;
      on = next;
      if (on) {
        document.addEventListener("focusin", onFocus, true);
        field = editableField(document.activeElement, { allowPassword: true });
        if (field) show();
      } else {
        document.removeEventListener("focusin", onFocus, true);
        field = null;
        hide();
      }
    },
    get visible() {
      return !kb.hidden;
    },
    destroy() {
      this.set(false);
      kb.remove();
    },
  };
}
