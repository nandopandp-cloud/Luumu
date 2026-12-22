-- Uso do plugin de acessibilidade pelos estudantes (aba Relatórios do módulo Acessibilidade;
-- regras em lib/accessibility/usage.ts). Só contagens: "visitor" é o sha256 do projeto com a
-- identificação do estudante (ou o código anônimo do aparelho), nunca o ID, o e-mail ou o nome.
-- Sem esta tabela a coleta é ignorada em silêncio e a aba Relatórios avisa que falta a migração.
CREATE TABLE IF NOT EXISTS "accessibility_usage" (
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
  "host" text NOT NULL DEFAULT '',
  "visitor" text NOT NULL,
  "kind" text NOT NULL,
  "item" text,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "accessibility_usage_project_idx" ON "accessibility_usage" ("project_id", "created_at");
