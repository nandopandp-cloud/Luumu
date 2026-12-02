// Seleção de várias plataformas no header: "a,b" na URL, no cookie e nos escopos de consulta.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hostList, isPreviewHost, normalizeHosts } from "@/lib/platform/hosts";
import { parseViewConfig } from "@/lib/analytics/core";

test("lista de plataformas: normaliza, tira repetidas e vazias", () => {
  assert.deepEqual(hostList("Preparasp.jovensgenios.com, https://matematicaem.jovensgenios.com/x,,preparasp.jovensgenios.com"), [
    "preparasp.jovensgenios.com",
    "matematicaem.jovensgenios.com",
  ]);
  assert.deepEqual(hostList(""), []);
  assert.deepEqual(hostList(null), []);
  assert.equal(normalizeHosts("a.com , b.com"), "a.com,b.com");
  assert.equal(normalizeHosts("a.com"), "a.com");
});

test("deploy de teste da Vercel (…nextjs….vercel.app) não é plataforma", () => {
  assert.equal(isPreviewHost("geniex-nextjs-1z7ofstco-jovens-genios.vercel.app"), true);
  assert.equal(isPreviewHost("estudantes-nextjs-rbbskx3tb-jovens-genios.vercel.app"), true);
  assert.equal(isPreviewHost("estudantes-nextjs.vercel.app"), true);
  assert.equal(isPreviewHost("integra-em.jovensgenios.com"), false);
  assert.equal(isPreviewHost("webapp-nine-iota.vercel.app"), false);
  assert.equal(isPreviewHost("nextjs.vercel.app.jovensgenios.com"), false);
});

test("visão salva do Analytics guarda uma ou várias plataformas", () => {
  assert.equal(parseViewConfig({ tab: "overview", host: "a.com,b.com" }).host, "a.com,b.com");
  assert.equal(parseViewConfig({ tab: "overview", host: "a.com" }).host, "a.com");
  assert.equal(parseViewConfig({ tab: "overview", host: "a.com;drop" }).host, undefined);
});
