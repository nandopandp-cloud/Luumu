/*
  "Falar e preencher": ao focar um campo de texto da página aparece um botão de microfone junto
  dele; o estudante fala e o texto entra no campo, na posição do cursor.

  Usa o reconhecimento de voz do PRÓPRIO navegador (Web Speech API: Chrome, Edge e Safari). A
  Luumu não recebe o áudio nem o texto — mas o navegador pode usar o serviço de voz do fabricante
  (no Chrome, o do Google), e por isso o painel da Luumu marca o recurso com "usa o microfone".
  Campos de senha ficam de fora.

  Teclado: Alt+Shift+F começa/para de ouvir no campo em foco.
*/
import { icon } from "./icons";
import { editableField, insertText, textBeforeCaret, type TextField } from "./fields";

const UI_ATTR = "data-luumu-ui";
const SIZE = 38;

/** Pontuação falada → sinal ("vírgula" → ","), para ditar frases completas. */
export function spokenPunctuation(text: string): string {
  const map: [RegExp, string][] = [
    [/\s*\bponto de interrogação\b/gi, "?"],
    [/\s*\bponto de exclamação\b/gi, "!"],
    [/\s*\bponto e vírgula\b/gi, ";"],
    [/\s*\bponto final\b/gi, "."],
    [/\s*\bdois pontos\b/gi, ":"],
    [/\s*\bvírgula\b/gi, ","],
    [/\s*\b(nova linha|próxima linha)\b\s*/gi, "\n"],
  ];
  let s = text.trim();
  for (const [re, sign] of map) s = s.replace(re, sign);
  return s.replace(/([,;:.!?])(?=[^\s\n])/g, "$1 ").replace(/[ \t]+\n/g, "\n").trim();
}

/** Junta o trecho falado ao que já está no campo: espaço entre palavras e maiúscula no começo da frase. */
export function joinSpoken(before: string, spoken: string): string {
  let s = spoken;
  if (!s) return "";
  const sentenceStart = !before.trim() || /[.!?]\s*$/.test(before) || /\n\s*$/.test(before);
  if (sentenceStart) s = s.charAt(0).toLocaleUpperCase("pt-BR") + s.slice(1);
  if (before && !/\s$/.test(before) && !/^[,;:.!?\n]/.test(s)) s = ` ${s}`;
  return s;
}

type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

export interface Dictation {
  set(on: boolean): void;
  destroy(): void;
}

export function createDictation(root: HTMLElement, deps: { toast: (msg: string) => void }): Dictation {
  let on = false;
  let field: TextField | null = null;
  let rec: Recognition | null = null;
  let listening = false;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "dic";
  btn.hidden = true;
  // fora da ordem do Tab (o teclado usa Alt+Shift+F); mouse, toque e navegação por rosto clicam
  btn.tabIndex = -1;
  btn.setAttribute("aria-keyshortcuts", "Alt+Shift+F");

  function render() {
    btn.classList.toggle("rec", listening);
    btn.setAttribute("aria-pressed", String(listening));
    btn.setAttribute("aria-label", listening ? "Parar de ouvir" : "Falar para preencher este campo (Alt+Shift+F)");
    btn.innerHTML = `${icon("mic", 20, 2.2)}${listening ? '<span class="dic-dot" aria-hidden="true"></span>' : ""}`;
  }

  function place() {
    if (!field || !field.isConnected) return hide();
    const r = field.getBoundingClientRect();
    if (!r.width && !r.height) return hide();
    // dentro do campo, no canto direito; campo estreito: logo depois dele
    const inside = r.width > 140;
    const left = inside ? r.right - SIZE - 4 : r.right + 6;
    const top = r.top + Math.max(0, (Math.min(r.height, 48) - SIZE) / 2);
    btn.style.left = `${Math.round(Math.min(left, innerWidth - SIZE - 4))}px`;
    btn.style.top = `${Math.round(Math.max(4, top))}px`;
    btn.hidden = false;
  }
  function hide() {
    btn.hidden = true;
  }

  const onFocus = (e: Event) => {
    const t = e.target as Element | null;
    if (t?.closest?.(`[${UI_ATTR}]`)) return; // foco no próprio widget (o botão): mantém o campo
    const f = editableField(t);
    if (f !== field) stop();
    field = f;
    if (field) place();
    else hide();
  };
  const onScroll = () => {
    if (!btn.hidden) place();
  };

  function stop() {
    if (!rec) return;
    try {
      rec.abort();
    } catch {}
    rec = null;
    listening = false;
    render();
  }

  function listen() {
    if (listening) return stop();
    if (!field) return deps.toast("Clique em um campo de texto e depois no microfone.");
    const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) return deps.toast("Este navegador não tem reconhecimento de voz. Use o Chrome, o Edge ou o Safari.");
    const target = field;
    let r: Recognition;
    try {
      r = new SR();
    } catch {
      return deps.toast("Não foi possível usar o microfone agora.");
    }
    r.lang = "pt-BR";
    r.interimResults = false;
    r.continuous = false;
    r.maxAlternatives = 1;
    r.onresult = (e) => {
      const said = Array.from(e.results)
        .filter((x) => x.isFinal)
        .map((x) => x[0].transcript)
        .join(" ");
      const text = joinSpoken(textBeforeCaret(target), spokenPunctuation(said));
      if (!text) return;
      (target as HTMLElement).focus?.();
      insertText(target, text);
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") deps.toast("Permita o uso do microfone para preencher falando.");
      else if (e.error === "no-speech") deps.toast("Não ouvi nada. Clique no microfone e fale de novo.");
      else if (e.error === "network") deps.toast("Sem conexão com o reconhecimento de voz.");
      else if (e.error !== "aborted") deps.toast("Não foi possível entender. Tente de novo.");
    };
    r.onend = () => {
      if (rec !== r) return;
      rec = null;
      listening = false;
      render();
    };
    rec = r;
    listening = true;
    render();
    try {
      r.start();
      deps.toast("Pode falar. Diga “vírgula” ou “ponto final” para pontuar.");
    } catch {
      stop();
    }
  }

  const onKey = (e: KeyboardEvent) => {
    if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== "KeyF" || !field) return;
    e.preventDefault();
    listen();
  };
  // o clique no microfone não tira o foco (nem o cursor) do campo
  btn.addEventListener("pointerdown", (e) => e.preventDefault());
  btn.addEventListener("mousedown", (e) => e.preventDefault());
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    listen();
  });
  render();
  root.appendChild(btn);

  return {
    set(next) {
      if (next === on) return;
      on = next;
      if (on) {
        document.addEventListener("focusin", onFocus, true);
        document.addEventListener("keydown", onKey, true);
        window.addEventListener("scroll", onScroll, { capture: true, passive: true });
        window.addEventListener("resize", onScroll);
        // o campo já estava em foco quando o recurso foi ligado
        const f = editableField(document.activeElement);
        if (f) {
          field = f;
          place();
        }
      } else {
        stop();
        field = null;
        hide();
        document.removeEventListener("focusin", onFocus, true);
        document.removeEventListener("keydown", onKey, true);
        window.removeEventListener("scroll", onScroll, true);
        window.removeEventListener("resize", onScroll);
      }
    },
    destroy() {
      this.set(false);
      btn.remove();
    },
  };
}
