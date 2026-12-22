"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Eye, Hand, LayoutTemplate, Lock, Megaphone, Monitor, MousePointer2, ScanFace, Smartphone } from "lucide-react";
import { cn } from "@/lib/utils";
import type { PublicA11yConfig } from "@/lib/accessibility/config";

export type PreviewView = "launcher" | "panel" | "nudge" | "libras" | "face";

const VIEWS: { value: PreviewView; label: string; hint: string; icon: React.ElementType }[] = [
  { value: "launcher", label: "Botões", hint: "O botão flutuante que abre o plugin", icon: MousePointer2 },
  { value: "panel", label: "Painel", hint: "Os recursos que o estudante liga e desliga", icon: LayoutTemplate },
  { value: "nudge", label: "Convite", hint: "O convite para conhecer o plugin", icon: Megaphone },
  { value: "libras", label: "Libras", hint: "O tradutor de Libras na página", icon: Hand },
  { value: "face", label: "Rosto", hint: "A navegação pelo rosto (pede a câmera)", icon: ScanFace },
];

const SIZES = { desktop: { w: 1280, h: 800 }, mobile: { w: 390, h: 780 } };

/**
 * Prévia fiel: um iframe com a plataforma de demonstração (/demo/accessibility?embed=1)
 * rodando o MESMO sdk-a11y.js do produto do cliente. A configuração em edição (ainda não
 * salva) vai por postMessage; o iframe é da mesma origem, e os dois lados conferem a origem.
 *
 * Fica num cartão com moldura de navegador; as vistas (botões, painel, convite, Libras, rosto)
 * passam pelas setas e pelos pontos abaixo, como um carrossel. `host` só enfeita a barra de endereço.
 */
export function LivePreview({
  config,
  view,
  onView,
  host,
}: {
  config: PublicA11yConfig;
  view: PreviewView;
  onView: (v: PreviewView) => void;
  host?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [width, setWidth] = useState(640);
  const latest = useRef({ config, view });
  useEffect(() => {
    latest.current = { config, view };
  });

  const post = (msg: object) => frame.current?.contentWindow?.postMessage({ source: "luumu-a11y-admin", ...msg }, location.origin);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.source !== frame.current?.contentWindow) return;
      if ((e.data as { source?: string; ready?: boolean })?.source === "luumu-a11y-demo" && e.data.ready) {
        setReady(true);
        post({ config: latest.current.config, view: latest.current.view });
      }
    };
    addEventListener("message", onMsg);
    return () => removeEventListener("message", onMsg);
  }, []);

  useEffect(() => {
    if (ready) post({ config });
  }, [config, ready]);

  useEffect(() => {
    if (ready) post({ view });
  }, [view, ready]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const size = SIZES[device];
  const scale = Math.min(1, width / size.w);
  const index = Math.max(0, VIEWS.findIndex((v) => v.value === view));
  const current = VIEWS[index];

  const go = (v: PreviewView) => {
    onView(v);
    // escolher de novo a mesma vista reabre (ex.: depois de fechar o painel na prévia)
    if (view === v) post({ view: v });
  };
  const step = (d: number) => go(VIEWS[(index + d + VIEWS.length) % VIEWS.length].value);

  return (
    <section aria-labelledby="a11y-preview-title" className="rounded-2xl border border-line bg-bg-elev p-5 shadow-[var(--shadow-sm)] md:p-6">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-brand text-accent">
          <Eye className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="a11y-preview-title" className="font-display text-lg font-bold tracking-tight">
            Prévia no produto do cliente
          </h2>
          <p className="mt-0.5 text-sm text-fg-mut">Veja como o plugin de acessibilidade aparece para o estudante.</p>
        </div>
        <div className="flex shrink-0 items-center gap-1 rounded-xl border border-line bg-bg-sunken p-1" role="group" aria-label="Tamanho da tela">
          <button
            type="button"
            onClick={() => setDevice("desktop")}
            className={cn("grid size-9 place-items-center rounded-lg transition", device === "desktop" ? "bg-bg-elev text-accent shadow-sm ring-1 ring-accent/30" : "text-fg-mut hover:text-fg-soft")}
            aria-label="Computador"
            aria-pressed={device === "desktop"}
          >
            <Monitor className="size-4" />
          </button>
          <button
            type="button"
            onClick={() => setDevice("mobile")}
            className={cn("grid size-9 place-items-center rounded-lg transition", device === "mobile" ? "bg-bg-elev text-accent shadow-sm ring-1 ring-accent/30" : "text-fg-mut hover:text-fg-soft")}
            aria-label="Celular"
            aria-pressed={device === "mobile"}
          >
            <Smartphone className="size-4" />
          </button>
        </div>
      </div>

      {/* moldura de navegador */}
      <div className="mt-5 overflow-hidden rounded-xl border border-line bg-bg-sunken shadow-[0_10px_30px_rgba(31,20,66,.08)]">
        <div className="flex items-center gap-3 border-b border-line bg-bg-elev px-3 py-2">
          <span className="flex gap-1.5" aria-hidden>
            <span className="size-2.5 rounded-full bg-[#FF5F57]" />
            <span className="size-2.5 rounded-full bg-[#FEBC2E]" />
            <span className="size-2.5 rounded-full bg-[#28C840]" />
          </span>
          <span className="flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md bg-bg-sunken px-3 py-1 text-[11px] text-fg-mut" aria-hidden>
            <Lock className="size-3 shrink-0" />
            <span className="truncate">{host || "plataforma-do-cliente.com.br"}</span>
          </span>
          <a
            href="/demo/accessibility"
            target="_blank"
            rel="noreferrer"
            className="text-fg-mut hover:text-accent"
            title="Abrir a demonstração em tela cheia (configuração salva)"
            aria-label="Abrir a demonstração em tela cheia"
          >
            <ExternalLink className="size-3.5" />
          </a>
        </div>
        <div ref={box} className="relative" style={{ height: size.h * scale }}>
          <iframe
            ref={frame}
            src="/demo/accessibility?embed=1"
            title="Prévia do plugin de acessibilidade no produto do cliente"
            className={cn("absolute left-1/2 top-0 origin-top border-0 bg-white transition-opacity", ready ? "opacity-100" : "opacity-0")}
            style={{ width: size.w, height: size.h, transform: `translateX(-50%) scale(${scale})` }}
            allow="camera; autoplay"
          />
          {!ready && <div className="absolute inset-0 grid place-items-center text-sm text-fg-mut">Carregando a prévia…</div>}
        </div>
      </div>

      {/* carrossel das vistas */}
      <div className="mt-4 flex items-center justify-center gap-4">
        <button
          type="button"
          onClick={() => step(-1)}
          aria-label={`Vista anterior: ${VIEWS[(index - 1 + VIEWS.length) % VIEWS.length].label}`}
          className="grid size-9 place-items-center rounded-full border border-line bg-bg-elev text-fg-soft transition hover:border-accent hover:text-accent"
        >
          <ChevronLeft className="size-4" />
        </button>
        <div className="flex items-center gap-1.5" role="tablist" aria-label="O que mostrar na prévia">
          {VIEWS.map((v) => (
            <button
              key={v.value}
              type="button"
              role="tab"
              aria-selected={view === v.value}
              aria-label={v.label}
              title={v.label}
              onClick={() => go(v.value)}
              className="grid h-6 place-items-center px-0.5"
            >
              <span className={cn("block h-2 rounded-full transition-all", view === v.value ? "w-5 bg-accent" : "w-2 bg-line-strong hover:bg-fg-mut")} />
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => step(1)}
          aria-label={`Próxima vista: ${VIEWS[(index + 1) % VIEWS.length].label}`}
          className="grid size-9 place-items-center rounded-full border border-line bg-bg-elev text-fg-soft transition hover:border-accent hover:text-accent"
        >
          <ChevronRight className="size-4" />
        </button>
      </div>
      <p className="mt-2 text-center text-xs text-fg-mut" aria-live="polite">
        <span className="inline-flex items-center gap-1.5 font-semibold text-fg-soft">
          <current.icon className="size-3.5 text-accent" aria-hidden /> {current.label}
        </span>{" "}
        · {current.hint}
      </p>
      <p className="mt-3 border-t border-line pt-3 text-[11px] leading-relaxed text-fg-mut">
        A prévia roda o mesmo código do produto, como um estudante do público escolhido, e já mostra o rascunho antes de publicar. As escolhas feitas nela não são salvas.
      </p>
    </section>
  );
}
