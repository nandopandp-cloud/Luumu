import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PREFS } from "@/lib/accessibility/features";
import { activations, isUsageEvent } from "@/lib/accessibility/usage";
import { buildUsageReport, pctChange, usageReportCsv, weekKey, weekLabel, type UsageRaw } from "@/lib/accessibility/usage-report";

test("ativações: só o que foi LIGADO conta (chave, modo e tamanho do texto), e o perfil conta junto", () => {
  const before = { ...DEFAULT_PREFS, spacing: true };
  const after = { ...DEFAULT_PREFS, spacing: false, contrast: "high" as const, textSize: 2, legibleFont: true, profiles: ["leitura" as const] };
  assert.deepEqual(activations(before, after), [
    { k: "feature", f: "legibleFont" },
    { k: "feature", f: "textSize" },
    { k: "feature", f: "contrast" },
    { k: "profile", f: "leitura" },
  ]);
  // aumentar de 125% para 150% não é uma nova ativação
  assert.deepEqual(activations({ ...DEFAULT_PREFS, textSize: 1 }, { ...DEFAULT_PREFS, textSize: 2 }), []);
});

test("evento válido: tipo conhecido e recurso/perfil existente", () => {
  assert.ok(isUsageEvent({ k: "open" }));
  assert.ok(isUsageEvent({ k: "feature", f: "spacing" }));
  assert.ok(isUsageEvent({ k: "profile", f: "foco" }));
  assert.ok(!isUsageEvent({ k: "feature", f: "inventado" }));
  assert.ok(!isUsageEvent({ k: "feature" }));
  assert.ok(!isUsageEvent({ k: "open", f: "spacing" }));
  assert.ok(!isUsageEvent({ k: "drop table" }));
});

test("semana e rótulo", () => {
  assert.equal(weekKey(new Date("2026-10-22T15:00:00Z")), "2026-10-19");
  assert.equal(weekLabel("2026-10-19"), "19 out");
  assert.equal(pctChange(112, 100), 12);
  assert.equal(pctChange(5, 0), null);
  assert.equal(pctChange(5, null), null);
});

const raw: UsageRaw = {
  current: { reached: 200, users: 128, opens: 590, features: 3 },
  previous: { reached: 180, users: 100, opens: 500, features: 2 },
  byFeature: [
    { item: "spacing", n: 30 },
    { item: "textReader", n: 60 },
    { item: "contrast", n: 10 },
    { item: "removido", n: 99 }, // recurso que não existe mais: fica de fora
  ],
  weeks: [
    { week: "2026-10-05", reached: 100, users: 40 },
    { week: "2026-10-19", reached: 120, users: 90 },
  ],
  byHost: [
    { host: "b.escola.com", cur: { reached: 50, users: 20, opens: 90, features: 2 }, prev: null },
    { host: "a.escola.com", cur: { reached: 150, users: 108, opens: 500, features: 3 }, prev: { reached: 150, users: 90, opens: 400, features: 2 } },
  ],
};

test("relatório: indicadores, variações, recursos ordenados e adoção semana a semana", () => {
  const r = buildUsageReport(raw, { from: new Date("2026-10-05T00:00:00Z"), to: new Date("2026-10-25T23:59:59Z"), activeFeatures: ["spacing", "textReader", "contrast"] });
  assert.equal(r.empty, false);
  assert.deepEqual(r.students, { value: 128, delta: 28, reached: 200, reachedPct: 64 });
  assert.deepEqual(r.opens, { value: 590, delta: 18, perStudent: 4.6 });
  assert.deepEqual(r.features, { value: 3, active: 3, allUsed: true });
  assert.deepEqual(r.breakdown.map((b) => [b.id, b.n]), [["textReader", 60], ["spacing", 30], ["contrast", 10]]);
  assert.equal(r.breakdown[0].label, "Leitor de texto");
  // semanas contínuas: a do meio, sem dado, fica vazia (não 0%)
  assert.deepEqual(r.adoption.map((a) => [a.label, a.pct]), [["5 out", 40], ["12 out", null], ["19 out", 75]]);
  assert.equal(r.adoptionPct, 64);
  // plataformas: mais estudantes com uso primeiro; variação da adoção em pontos percentuais
  assert.deepEqual(r.hosts.map((h) => [h.host, h.adoption, h.deltaPp]), [["a.escola.com", 72, 12], ["b.escola.com", 40, null]]);
});

test("relatório sem dados e CSV para Excel", () => {
  const empty = buildUsageReport(
    { current: { reached: 0, users: 0, opens: 0, features: 0 }, previous: null, byFeature: [], weeks: [], byHost: [] },
    { from: new Date("2026-10-05T00:00:00Z"), to: new Date("2026-10-11T00:00:00Z"), activeFeatures: ["spacing"] }
  );
  assert.equal(empty.empty, true);
  assert.equal(empty.students.reachedPct, null);
  assert.equal(empty.features.allUsed, false);

  const r = buildUsageReport(raw, { from: new Date("2026-10-05T00:00:00Z"), to: new Date("2026-10-25T00:00:00Z"), activeFeatures: [] });
  const csv = usageReportCsv(r, { period: "Últimos 30 dias", host: "Todas; as plataformas" });
  assert.ok(csv.startsWith("﻿"));
  assert.match(csv, /^.?Relatório de acessibilidade/);
  assert.match(csv, /Plataforma;"Todas; as plataformas"/);
  assert.match(csv, /Leitor de texto;60;60\n/);
  assert.match(csv, /Acessos por estudante;4,6\n/, "decimal com vírgula");
});
