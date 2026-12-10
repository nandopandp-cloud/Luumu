/*
  Campos de texto da página: reconhecer onde dá para escrever e escrever lá como se fosse o
  estudante digitando. Usado por "Falar e preencher" e pelo teclado virtual.

  O valor é trocado pelo setter NATIVO do elemento e seguido de um evento `input` — é assim que
  React, Vue e Angular percebem a mudança (atribuir `el.value` direto é ignorado pelo React).
*/
const UI_ATTR = "data-luumu-ui";
// tipos de <input> em que se escreve texto livre (email/number não expõem a posição do cursor)
const TEXT_TYPES = new Set(["text", "search", "email", "url", "tel", "password", "number", ""]);
const SELECTABLE = new Set(["text", "search", "url", "tel", "password", ""]);

export type TextField = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

/** O elemento aceita texto digitado? (fora do widget, habilitado e editável) */
export function editableField(el: Element | null, opts: { allowPassword?: boolean } = {}): TextField | null {
  if (!el || el.closest?.(`[${UI_ATTR}]`)) return null;
  const tag = el.tagName;
  if (tag === "TEXTAREA") {
    const t = el as HTMLTextAreaElement;
    return t.disabled || t.readOnly ? null : t;
  }
  if (tag === "INPUT") {
    const i = el as HTMLInputElement;
    const type = (i.getAttribute("type") || "").toLowerCase();
    if (!TEXT_TYPES.has(type) || i.disabled || i.readOnly) return null;
    if (type === "password" && !opts.allowPassword) return null;
    return i;
  }
  const h = el as HTMLElement;
  return h.isContentEditable || h.getAttribute?.("contenteditable") === "true" ? h : null;
}

const isInput = (el: TextField): el is HTMLInputElement | HTMLTextAreaElement => el.tagName === "INPUT" || el.tagName === "TEXTAREA";

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  // o setter do protótipo (não o do próprio elemento, que o React substitui para rastrear o valor);
  // achado pela cadeia do elemento, vale também para campos dentro de iframes
  let proto: object | null = Object.getPrototypeOf(el);
  while (proto && !Object.getOwnPropertyDescriptor(proto, "value")) proto = Object.getPrototypeOf(proto);
  const setter = proto ? Object.getOwnPropertyDescriptor(proto, "value")?.set : undefined;
  if (setter) setter.call(el, value);
  else el.value = value;
}

function selection(el: HTMLInputElement | HTMLTextAreaElement): [number, number] | null {
  const type = el.tagName === "INPUT" ? ((el as HTMLInputElement).getAttribute("type") || "").toLowerCase() : "";
  if (el.tagName === "INPUT" && !SELECTABLE.has(type)) return null;
  try {
    const s = el.selectionStart;
    const e = el.selectionEnd;
    return typeof s === "number" && typeof e === "number" ? [s, e] : null;
  } catch {
    return null;
  }
}

function fire(el: HTMLElement, inputType: string, data: string | null) {
  let ev: Event;
  try {
    ev = new InputEvent("input", { bubbles: true, composed: true, inputType, data });
  } catch {
    ev = new Event("input", { bubbles: true });
  }
  el.dispatchEvent(ev);
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Texto antes do cursor (para decidir se a fala começa com espaço ou maiúscula). */
export function textBeforeCaret(el: TextField): string {
  if (isInput(el)) {
    const sel = selection(el);
    return el.value.slice(0, sel ? sel[0] : el.value.length);
  }
  return el.textContent || "";
}

/** Escreve `text` na posição do cursor (substitui o que estiver selecionado). */
export function insertText(el: TextField, text: string) {
  if (!text) return;
  if (isInput(el)) {
    const sel = selection(el);
    const [s, e] = sel ?? [el.value.length, el.value.length];
    const max = el.maxLength > 0 ? el.maxLength : Infinity;
    const room = Math.max(0, max - (el.value.length - (e - s)));
    const piece = text.slice(0, room);
    if (!piece) return;
    setNativeValue(el, el.value.slice(0, s) + piece + el.value.slice(e));
    if (sel) {
      try {
        el.setSelectionRange(s + piece.length, s + piece.length);
      } catch {}
    }
    fire(el, "insertText", piece);
    return;
  }
  // contenteditable: o comando do navegador respeita o cursor e o desfazer (Ctrl+Z)
  let done = false;
  try {
    done = document.execCommand?.("insertText", false, text) ?? false;
  } catch {}
  if (!done) {
    el.append(document.createTextNode(text));
    fire(el, "insertText", text);
  }
}

/** Apaga o caractere antes do cursor (ou o trecho selecionado). */
export function deleteBackward(el: TextField) {
  if (isInput(el)) {
    const sel = selection(el);
    const e = sel ? sel[1] : el.value.length;
    let s = sel ? sel[0] : e;
    if (s === e) s = Math.max(0, s - 1);
    if (s === e) return;
    setNativeValue(el, el.value.slice(0, s) + el.value.slice(e));
    if (sel) {
      try {
        el.setSelectionRange(s, s);
      } catch {}
    }
    fire(el, "deleteContentBackward", null);
    return;
  }
  let done = false;
  try {
    done = document.execCommand?.("delete", false) ?? false;
  } catch {}
  if (!done && el.lastChild?.nodeType === 3) {
    const t = el.lastChild as Text;
    t.data = t.data.slice(0, -1);
    fire(el, "deleteContentBackward", null);
  }
}

/** Enter: nova linha em áreas de texto; num campo de uma linha, envia o formulário. */
export function pressEnter(el: TextField) {
  if (el.tagName === "TEXTAREA" || (!isInput(el) && el.isContentEditable)) return insertText(el, "\n");
  const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true } as KeyboardEventInit;
  const down = new KeyboardEvent("keydown", opts);
  el.dispatchEvent(down);
  el.dispatchEvent(new KeyboardEvent("keyup", opts));
  const form = (el as HTMLInputElement).form;
  if (!down.defaultPrevented && form) {
    try {
      if (form.requestSubmit) form.requestSubmit();
      else form.submit();
    } catch {}
  }
}
