# Plugin de Acessibilidade

Botão de acessibilidade dentro do produto do cliente: recursos de leitura, cor e navegação,
Libras pelo tradutor oficial VLibras (gov.br), navegação pelo rosto e um convite para
estudantes sinalizados. Tudo é
configurado no painel da Luumu (`/accessibility`) e chega ao produto pelo SDK que ele já
instalou. Sem código novo no cliente.

## Peças

```
painel Luumu  /accessibility                         produto do cliente
┌─────────────────────────────────┐          ┌──────────────────────────────────┐
│ AccessibilityAdmin (abas)       │          │ sdk.js (core)                    │
│  Ativação · Recursos ·          │          │  /config traz `a11y` → baixa     │
│  Aparência · Libras · Convite · │          │  sdk-a11y.js (sob demanda)       │
│  Relatórios                     │          │                                  │
│ LivePreview ── iframe ──────────┼─► /demo/accessibility?embed=1          │
│   (postMessage da config)       │          │ widget.ts  launcher, painel,     │
└───────────────┬─────────────────┘          │   convite, avisos                │
                │ saveAccessibilityAction    │ page-effects.ts  efeitos na página│
                ▼                            │ libras.ts (VLibras) · face-nav.ts│
                                             │ page-tools.ts · reader-view.ts   │
                                             │ dictation.ts · virtual-keyboard  │
   accessibility_settings (0044)  ◄── /api/v1/config (recorte público)        │
                                  ◄── /api/v1/accessibility/match (convidados)│
                                  ◄── /api/v1/accessibility/prefs (escolhas)  │
   accessibility_usage (0052)     ◄── /api/v1/accessibility/usage (contagens) │
                                             └──────────────────────────────────┘
```

| Arquivo | Papel |
|---|---|
| `src/lib/accessibility/features.ts` | catálogo de recursos e perfis, preferências do estudante, correção de daltonismo (puro) |
| `src/lib/accessibility/config.ts` | configuração do projeto, `normalizeA11yConfig` (única porta de entrada) e `publicA11yConfig` (puro) |
| `src/lib/accessibility/audience.ts` | grupos de rede/escola/turma/ano e lista individual (puro) |
| `src/lib/accessibility/nudge.ts` | quando o convite pode reaparecer (puro) |
| `src/lib/accessibility/scope.ts` | onde o plugin fica ativo: domínios, grupos, convidados (puro) |
| `src/lib/accessibility/invitees.ts` | chave do estudante, leitura de lista colada/CSV, status do convite (puro) |
| `src/lib/accessibility/verify.ts` | verificação de identidade (HMAC) e chave pseudonimizada das preferências (server-only) |
| `src/lib/api/accessibility.ts` | validação comum das rotas do SDK com dados de um estudante |
| `src/lib/accessibility/vlibras.ts` | VLibras: avatares, pedido de personalização no formato oficial, validação do endereço aprovado (puro) |
| `src/lib/db/accessibility.ts` | leitura/gravação, cache de 60s por instância |
| `src/lib/accessibility/usage.ts` | o que conta como uso do plugin (aberturas, recursos e perfis ligados) (puro) |
| `src/lib/accessibility/usage-report.ts` | monta o relatório da aba Relatórios e o CSV (puro) |
| `src/lib/db/accessibility-usage.ts` | grava as contagens e lê os totais do período (server-only) |
| `src/sdk/accessibility/*` | widget no produto (`public/sdk-a11y.js`) |
| `src/components/accessibility/*` | editor do painel e prévia |
| `src/app/demo/accessibility` | plataforma escolar fictícia com o widget real (prévia e demonstração) |

## Como o produto informa quem é o estudante

Tudo que depende do estudante usa os traits do `Luumu.identify`. Os nomes aceitos (português ou
inglês) estão em `TRAIT_ALIASES` (`audience.ts`):

```js
Luumu.identify({
  id: "123456", email: "ana@escola.sp.gov.br",
  user_hash: "…",   // HMAC-SHA256(segredo do projeto, id em minúsculas), ver "Verificação"
  rede: "Rede Estadual SP", escola: "EE Prof. Ana Rosa", turma: "7º A",
  school_year: "7º ano",
});
```

A chave do estudante é o `id` (ou, na falta dele, o `email`), em minúsculas e sem espaços
(`userKeyFrom`). A comparação de rede/escola/turma ignora acento, caixa e espaços repetidos.
Dentro de um grupo, todos os campos preenchidos precisam bater; dentro de um campo, qualquer
valor serve; entre grupos, basta um.

O produto também pode abrir o painel por um botão próprio:
`Luumu.accessibility.open()`, `open("libras")` ou `open("face")`.

## Onde o plugin aparece (Ativação)

`config.scope` (`scope.ts`), com duas escolhas independentes:

- **Plataformas**: as do projeto onde o botão aparece. Nenhuma marcada = todas (mesmo padrão
  do público das pesquisas). Nas outras, o plugin nem é carregado.
- **Estudantes**: todos, ou só alguns — quem casar com um grupo de rede/escola/turma/ano ou
  estiver na lista de convidados ("Convidados da lista"). "Só alguns" sem nenhum critério não
  alcança ninguém; o painel avisa antes de publicar.

Cada camada é decidida onde custa menos e expõe menos:

| Camada | Onde | Por quê |
|---|---|---|
| plataforma | servidor, no `/config` | o host já é parte da chave de cache; fora dela o SDK nem recebe o plugin |
| grupos | navegador | rede/escola/turma não identificam ninguém |
| convidados | servidor, `/match`, por estudante | a lista é dado sensível |

Enquanto decide, o widget fica escondido e não toca na página. Fora do escopo, as escolhas
guardadas do estudante não são aplicadas.

## No ar × rascunho (painel)

O cartão do topo descreve **o que está no ar** (a última versão salva): ligado ou desligado,
onde, para quem e quantos recursos. O botão Ligado/Desligado liga e desliga **essa** versão.
O que se edita nas abas é um rascunho: aparece como "Alterações ainda não publicadas", a prévia
já o mostra, e só vai ao produto com **Publicar alterações**.

**Tempo até chegar ao produto: até ~5 minutos.** O SDK guarda o catálogo do `/config` no
navegador para não buscá-lo a cada página: 30 min normalmente, **5 min em projetos que usam o
plugin** — ligado ou desligado (o `/config` marca `a11yWatch` quando o projeto já configurou o
plugin), porque ligar, desligar ou mudar onde ele aparece precisa chegar logo. Somam-se até
~1 min de cache de borda e ~1 min de cache em memória do servidor. Além disso:

- se um catálogo novo chega sem o plugin, o core desmonta o widget (a página volta como era);
- se uma rota do plugin (`/prefs`, `/match`) responde 404 ("desligado"), o widget avisa o core,
  que tira o plugin da página na hora e descarta o catálogo guardado. Falha do banco responde
  503, para não desligar o plugin por engano.

## Atalhos e convite (aparência)

- **Cápsula de atalhos**: em repouso só o botão de acessibilidade aparece; ao passar o mouse (ou
  focar pelo teclado — Tab no botão principal já revela o resto) a cápsula cresce e mostra Libras
  e Navegação por rosto, com o nome de cada um ao lado. Em telas de toque os atalhos ficam no
  painel. Na posição "meio", o botão principal fica em cima e a cápsula cresce para baixo.
- **Arrastar** (`launcher.draggable`, ligado por padrão): o estudante leva o botão para qualquer
  ponto da tela com mouse, caneta ou dedo (um toque sem arrastar continua abrindo o painel), ou
  move com Shift + setas. A posição fica em `prefs.launcherPos` (centro em fração da tela, para
  valer em telas diferentes) e sincroniza com a conta como as demais escolhas; na metade de cima
  da tela os atalhos abrem para baixo. "Restaurar padrão" volta à posição do painel da Luumu.
- **Cores** (`launcher.colors`): botão principal (vazio = cor de destaque da marca), fundo da
  cápsula, botões de atalho e ícones; estilos prontos Noite, Grafite, Claro e Lavanda. O widget
  deriva gradientes, anel, brilho e a cor de texto com contraste; o painel avisa quando o ícone
  fica com menos de 3:1 sobre o botão.
- **Convite**: layout com ilustração à esquerda (`nudge.image`: padrão em
  `public/a11y/convite-estudante.png`, uma enviada pelo cliente ou nenhuma), título, texto com
  `**negrito**`, até três perfis para o estudante marcar (o sugerido já vem marcado) e os botões.
  Com perfis marcados, "Ativar" liga direto; sem nada marcado, abre o painel.

## Login e logout no produto

O plugin reavalia quem é o estudante sempre que o produto chama `Luumu.identify` ou
`Luumu.reset` — inclusive em login sem recarregar a página (SPA): o plugin e o convite aparecem
na hora para quem tem direito, e somem no logout. O SDK lembra o último estudante identificado
naquele navegador até o `reset()`: o produto deve chamar `Luumu.reset()` no logout (computador
de escola é compartilhado).

## Convidados

Tabela `accessibility_invitees`, editada na aba Convite (as mudanças valem na hora, fora da
barra "Salvar"):

- **um a um**: ID ou e-mail, nome e perfil sugerido só para ele;
- **em lote**: lista colada (um por linha ou separados por vírgula), CSV ou Excel (.xlsx), com
  cabeçalho `id`/`email`/`matrícula`, `nome`, `perfil` em qualquer ordem (o perfil aceita o id
  ou o nome mostrado, ex. "Mais foco"). Quem já está na lista é atualizado e mantém o status;
- busca, filtro por status, seleção, "Remover todos" e um modelo CSV para baixar.

**Status do convite**: Ainda não viu → Viu o convite → Aceitou / Dispensou. O SDK manda o
desfecho para `/match` (`event`) só quando o estudante é convidado da lista. "Aceitou" não volta
atrás.

## Preferências em qualquer aparelho

Regra do projeto: **vale sempre a última necessidade aplicada pelo estudante**, em qualquer
aparelho, navegador ou janela anônima. As escolhas ficam na conta dele
(`accessibility_user_prefs`, chave pseudonimizada):

- **a conta guarda a última mudança que chegou ao servidor**, com a hora do servidor (relógio de
  aparelho adiantado ou atrasado não decide nada);
- **toda mudança no aparelho fica pendente** até a conta confirmar o recebimento (`d` no cache
  local). Ao ler a conta, um aparelho **sem pendência adota a conta**; com pendência (ex.: estava
  sem internet), envia a dele;
- a conta é **lida a cada página e ao voltar para a aba**, no máximo uma vez por minuto; leitura
  que falha tenta de novo (3 s e 10 s);
- **ID e e-mail**: a conta é gravada nas duas chaves e lida por qualquer uma (vale a mais
  recente) — o mesmo estudante pode chegar com ID e e-mail num aparelho e só com e-mail em outro.
  Com "exigir verificação", só a chave assinada é usada;
- o `localStorage` é só o cache que deixa a página certa já no primeiro desenho; mudança pendente
  é enviada na hora ao esconder ou fechar a aba (`keepalive`);
- estudante não identificado: só no aparelho, nenhuma chamada ao servidor;
- **o convite também**: o desfecho fica na mesma linha (chave `_nudge` do JSON). "Aceito" nunca é
  rebaixado (`mergeNudge`); para convidados da lista, o status do painel também conta. O convite
  espera a leitura da conta antes de decidir se aparece;
- **pré-requisitos**: o produto chama `Luumu.identify` com o `id` e/ou `email` do estudante (o
  mesmo valor em todos os aparelhos). Com "Exigir verificação", também o `user_hash` — sem ele o
  servidor recusa (403) e as escolhas ficam só no aparelho.

## Integração com plataforma externa

Painel → Ativação → **Integração**. No modo **Plataforma externa**, quem decide quem recebe o
convite e onde ficam as escolhas do estudante é outra plataforma; a Luumu não guarda lista de
convidados nem preferências (`/prefs` e `/match` não são chamados). Contrato em
`src/lib/accessibility/integration.ts`; documentação para o time da plataforma em
`docs/accessibility/integracao-plataforma-externa.pdf` (gerada por
`scripts/a11y-integration-pdf.mjs`).

**Entrada** — a página informa o estudante logado (pode ser antes de o plugin carregar; o SDK
guarda e entrega; `luumu:ready` avisa quando o `Luumu` existe):

```js
Luumu.accessibility.setUser({
  id: "123", email: "ana@escola.br", user_hash: "…",      // identificam (como o identify)
  invite: true,                                          // mostrar o convite
  profiles: ["leitura", "foco"],                         // perfis do convite (vazio = os do painel)
  status: "pending",                                     // "accepted" = não mostra de novo; "dismissed" = segue a frequência
  prefs: { textSize: 2, legibleFont: true, profiles: ["leitura"] }, // última configuração salva
});
```

O convite só sai com `invite: true`, status diferente de `accepted`, convite ligado no painel,
nenhum recurso já ligado e uma vez por sessão do navegador. Depois de `shown`/`dismissed`, ele
volta conforme a frequência do painel, a mesma do modo Luumu (`externalNudgeMemo` +
`nudgeDue`): "A cada acesso" = a cada nova sessão até o estudante aceitar. O plugin espera até 10 s pelo
`setUser` antes de desistir do convite. `prefs` é adotado, exceto quando o estudante mudou algo
nesta página depois do último `setUser` (um eco antigo não desfaz a mudança).

**Saída** — cada mudança sai na hora, com o mesmo `A11yEvent`
(`prefs.updated`, `invite.shown`, `invite.accepted`, `invite.dismissed`):

- navegador: `window` `"luumu:accessibility"` (`e.detail`) e `Luumu.accessibility.onChange(fn)`;
- webhook (opcional, vale nos dois modos): o widget manda para
  `POST /api/v1/accessibility/events` (mesmas regras das outras rotas: key, CORS, limite,
  verificação) e a Luumu repassa, com `after()`, para a URL configurada — assinado
  (`X-Luumu-Signature: sha256=HMAC(segredo, "<ts>.<corpo>")`), até 3 tentativas (0, +1 s, +4 s),
  5 s cada. Nada é guardado. A URL nunca vai para o navegador (`publicA11yConfig` só manda
  `webhook: true`) e precisa ser https pública (`safeWebhookUrl`). Só estudantes identificados.
  "Testar webhook" no painel manda um evento `test`.

## Cadastro de acessibilidade (página aberta)

`luumu.com.br/cadastro-acessibilidade`: o time operacional cola o link do Google Planilhas ou
envia o .csv/.xlsx da **planilha-modelo** (15 colunas) e recebe um link de CSV pronto para a
plataforma externa importar, no formato `…/cadastro-acessibilidade/<código>/export?format=csv`.

- Única transformação: "Perfis do convite" por extenso → ids (TDAH → `foco`, Dislexia → `leitura`,
  Baixa visão → `visao`, Habilidades motoras → `ritmo`, Epilepsia → `calma`, Deficiência auditiva
  → `libras`, Usuário cego (leitor de tela) → `ouvir`, Daltonismo → `cores`). Valor não
  reconhecido fica sem perfil e é listado na tela. Regras em `src/lib/accessibility/cadastro.ts`.
- Link do Google: o **servidor** baixa `…/export?format=csv&gid=<aba do link>` (só docs.google.com).
- Guarda: Vercel Blob (`cadastro-acessibilidade/<código>.csv`, privado quando a conta permite),
  `src/lib/accessibility/cadastro-store.ts`. O código traz a validade (7 dias, depois 410) e 32
  caracteres aleatórios; vencidos são apagados a cada envio.
- Sem login: limite de 30 envios/hora por IP, 5 MB, 20 mil linhas, só a planilha-modelo, `noindex`.
- Local: o Blob da conta usa OIDC só em produção, então `pnpm dev` não grava (o envio responde 500).

## Verificação de identidade

Sem ela, quem souber o ID de um estudante consegue pedir as preferências dele (que podem indicar
uma deficiência) e saber se ele é convidado. Com ela, o backend do produto assina o ID:

```
user_hash = HMAC-SHA256(segredo do projeto, id em minúsculas e sem espaços)   // hex
```

e manda no `identify`. O segredo é gerado e trocado no painel (aba Ativação, só owner/admin),
fica em `accessibility_settings.identity_secret` e nunca vai para o navegador. Com **Exigir
verificação** ligado, `/prefs` e `/match` recusam chamadas sem assinatura válida (o widget
continua funcionando, com as escolhas só no aparelho). Ligue a exigência depois que o produto
já estiver enviando o `user_hash`.

## Relatórios (uso pelos estudantes)

A aba **Relatórios** mostra, por período (7, 30 ou 90 dias) e plataforma:

- **Estudantes com uso**: abriram o painel ou ligaram um recurso. O texto de apoio compara com os
  **estudantes alcançados** (tiveram o plugin disponível no período).
- **Acessos ao plugin**: aberturas do painel, e a média por estudante com uso.
- **Recursos utilizados**: quantos recursos diferentes foram ligados.
- **Uso dos recursos**: ativações por recurso, com o % do total.
- **Adoção**: estudantes com uso ÷ alcançados, semana a semana.
- **Uso por plataforma**: os mesmos números por endereço, com a variação da adoção (p.p.)
  contra o período anterior de mesmo tamanho.
- **Exportar relatório**: CSV para Excel (separador `;`, vírgula decimal).

Como a contagem é feita (`src/sdk/accessibility/usage-tracker.ts`):

| Evento | Quando |
|---|---|
| `seen` | o plugin ficou disponível para o estudante (1× por dia, por estudante e plataforma) |
| `open` | o estudante abriu o painel |
| `feature` | ligou um recurso. Desligar não conta; um perfil conta o perfil e cada recurso que ligou. Leitura sem distrações, estrutura da página e rosto contam ao abrir |
| `profile` | ligou um perfil rápido |

O SDK junta os eventos e envia em lote para `POST /api/v1/accessibility/usage`, no máximo a cada
15 s e ao sair da página. A rota não exige identificação (anônimos também contam), limita por
estudante (30/min) e nunca devolve dados. A prévia do painel não conta.

## Privacidade (LGPD)

- **Contagens de uso (Relatórios)**: usar um recurso pode indicar uma deficiência, então a
  Luumu só guarda contagens. O estudante vira um código: `sha256(projeto + ID/e-mail)`, ou o
  código aleatório do aparelho quando ele não está identificado. Nome, ID e e-mail não ficam na
  tabela (`accessibility_usage`), e o painel só mostra totais, nunca quem usou cada recurso.
- **Lista de convidados** é dado sensível: indica que uma pessoa identificada tem uma
  necessidade de acessibilidade. Ela nunca sai no `/config` público. O SDK só sabe que ela
  existe (`hasList`) e pergunta `POST /api/v1/accessibility/match` pelo próprio estudante logado
  (rate limit de 30/min por IP + key; com verificação, só com `user_hash` válido). A resposta
  fica 12h no navegador dele.
- **Escolhas do estudante** ficam na conta dele (`accessibility_user_prefs`) com a chave
  **pseudonimizada**: `sha256(projeto + ID)`. A tabela não guarda o ID em claro ao lado das
  necessidades. No navegador, o cache local é por projeto e por estudante (computador de escola
  é compartilhado). Ver "Verificação de identidade" para quem pode ler.
- Todas as rotas com dados de um estudante usam POST: o ID não vai para a URL (logs, cache).
- **Navegação por rosto**: a imagem da câmera é processada no navegador (MediaPipe
  FaceLandmarker, baixado do jsDelivr só quando o estudante aceita). Nenhum quadro sai do
  dispositivo, e a câmera é desligada ao parar ou ao sair da página.
- **Leitor de texto**: usa a voz do próprio navegador (`speechSynthesis`).
- **Falar e preencher**: usa o reconhecimento de voz do próprio navegador (Web Speech API). A
  Luumu não recebe o áudio nem o texto, mas o navegador pode mandar o áudio ao serviço de voz do
  fabricante (no Chrome, o do Google). Por isso o painel marca o recurso com "usa o microfone".
  Campos de senha ficam de fora.
- **Libras**: o texto que o estudante clica vai para o tradutor do VLibras (ver "Libras").

## Libras (VLibras)

O botão Libras abre o **VLibras Widget**, o tradutor oficial do governo federal: gratuito, de
código aberto e com tradução real (português → glosa → sinais animados num avatar 3D, ~21 mil
sinais, regionalismos, dicionário e velocidade ajustável). Com ele aberto, o estudante clica
num texto da página e o avatar traduz.

**Por que o VLibras e não um avatar próprio.** A primeira versão do plugin tinha um avatar SVG
da Luumu com a marca do cliente, mas ele só fazia uma animação ilustrativa. Para um estudante
surdo, uma sinalização que não significa nada é pior do que nenhuma. Alternativas avaliadas
(nov/2026):

| Opção | Tradução | Custo | Marca do cliente no avatar | Abrir pelo código |
|---|---|---|---|---|
| **VLibras 7** (gov.br) | real, IA + 21 mil sinais | grátis | cores e logo, para parceiros aprovados | sim (`VLibrasWidget.open()`) |
| Hand Talk (Hugo e Maya) | real | pago, por token | roupa com a marca nos planos pagos | não documentado |
| Rybená | real | pago | roupa e avatar exclusivos nos planos pagos | não documentado |
| Avatar SVG da Luumu (removido) | **não traduz** | n/a | total | sim |

**Integração (v7).** Feita conforme a [documentação oficial](https://www.vlibras.gov.br/doc/widget/installation/webpageintegration.html)
e o loader `vlibras-plugin.js`, ver `src/sdk/accessibility/libras.ts`:

- avatar (Ícaro, Hosana, Guga ou aleatório), posição (L/R) e personalização vão em
  `window.VLibrasWidget` antes do script carregar;
- `window.VLibrasWidget.open()` abre o tradutor; `#vlibras-app-root[data-active]` diz se ele está
  aberto. A Luumu observa esse atributo, então fechar pelo X do VLibras desliga o botão Libras;
- o botão flutuante do VLibras é escondido quando a Luumu carrega o script (o estudante já tem
  o botão Libras). Se o site já tinha o VLibras instalado, a Luumu reaproveita o dele;
- o tradutor abre do lado oposto aos botões da Luumu;
- sem o VLibras disponível (rede ou CSP), o estudante recebe um aviso e o recurso desliga.

**Personalização com a marca do cliente.** Pela [regra do VLibras](https://www.vlibras.gov.br/doc/widget/functionalities/customize-avatar.html),
cores e logo na camisa são **exclusivos de instituições parceiras** e passam por aprovação. A
Luumu não gera nem hospeda personalização por conta própria. A aba Libras do painel:

1. coleta as cores (camisa, calça, pele, cabelo) e a logo desejadas;
2. gera a logo no padrão exigido (PNG 500×500, sem fundo, margem de 75 px);
3. monta o e-mail de pedido para `cgpsp@economia.gov.br` com o arquivo de configuração no
   formato oficial (`calca`, `camisa`, `cabelo`, `corpo`, `iris`, `olhos`, `sombrancelhas`,
   `pos`, `logo`) e os sites do projeto;
4. depois da aprovação, recebe o endereço de personalização (`https://…json`), que vai para
   `window.VLibrasWidget.personalization`.

**CSP do produto do cliente.** Se o site usa Content Security Policy, libere
`frame-src https://vlibras.gov.br` (o avatar roda num iframe) e
`font-src https://vlibras.gov.br https://cdn.jsdelivr.net`, além de `script-src https://vlibras.gov.br https://cdn.jsdelivr.net`.

**Privacidade.** O VLibras envia o texto clicado ao serviço de tradução do governo
(`traducao2.vlibras.gov.br`). Ele tem métricas próprias de uso, amostradas e só depois que o
estudante aceita o aviso de consentimento do próprio VLibras.

## Intérprete Luumu (beta)

Painel → Libras → **Intérprete de Libras**: "VLibras (gov.br)" (padrão) ou "Intérprete Luumu".
No modo Luumu a tradução e os sinais continuam sendo os do VLibras; a Luumu troca o personagem e
a janela (`config.libras.engine = "luumu"`, visual em `config.libras.look`).

**Visual por plataforma:** no topo do editor, "Plataforma" escolhe o que se edita: o padrão ou
uma plataforma do projeto ("Personalizar esta plataforma" copia o padrão para ela; "Voltar ao
padrão" apaga). Fica em `config.libras.lookByHost` (hostname → visual). O `/config` já recebe o
`host` (e ele faz parte da chave do cache da borda): `publicA11yConfig(config, convidados, host)`
põe em `libras.look` o visual daquela plataforma e manda `lookByHost` vazio — um site nunca vê as
outras plataformas do cliente. O motor (VLibras ou Luumu) continua um só para o projeto.

```
clique/seleção no texto ──► traducao2.vlibras.gov.br/translate ──► "BOM_DIA ANA"
glosa ──► /api/v1/accessibility/libras/sinal/:glosa ──► dicionario2.vlibras.gov.br (pacote Unity)
          (converte com lib/accessibility/libras3d/unity.ts + sign.ts; 30 dias na borda;
           sem sinal → { missing: true } e a palavra é soletrada)
sinal ──► sdk-libras3d.js (Three.js): esqueleto do VLibras ──retarget──► personagem (rig.ts)
```

| Arquivo | Papel |
|---|---|
| `src/lib/accessibility/libras3d/unity.ts` | leitor de AssetBundle UnityFS (LZ4 + árvore de tipos) — puro |
| `src/lib/accessibility/libras3d/sign.ts` | AnimationClip → sinal amostrado a 30 fps (curvas de Hermite, como o player do VLibras) — puro |
| `src/lib/accessibility/libras3d/interpreters.ts` | os 12 personagens, faixa de cor da camisa de cada um, visual do painel — puro |
| `src/sdk/accessibility/libras3d-host.ts` | no `sdk-a11y.js`: baixa o `sdk-libras3d.js` só ao abrir Libras |
| `src/sdk/accessibility/libras3d/` | `player.ts` (janela, cena, tradução, texto da página), `rig.ts`, `shirt.ts` → `public/sdk-libras3d.js` |
| `public/a11y/libras3d/` | `base.json` (esqueleto, repouso, boas-vindas, alfabeto, números, pontuação), `modelos/*.glb`, `miniaturas/` |

- Personagens: Microsoft Rocketbox (MIT), convertidos e recoloridos no protótipo
  (`/prototipos/libras`). Movimentos: dados públicos do VLibras (player e portal sob LGPL-3.0; o
  repositório dos pacotes do dicionário não declara licença — checagem jurídica pendente).
- Logo da camisa: a imagem precisa permitir CORS (as enviadas pelo painel permitem); sem isso a
  camisa aparece sem logo.
- Sem WebGL: o estudante vê "Não foi possível abrir o tradutor de Libras agora." e o recurso desliga.
- Janela do estudante: arrastar pela barra (ou alça ⠿ + setas) move; o canto inferior direito (ou
  setas nele) redimensiona (mín. 240×300, até a tela); arrastar no intérprete (ou setas com ele em
  foco) gira o ângulo (±50° de lado, inclinação leve), "De frente"/duplo clique volta. Posição,
  tamanho e ângulo ficam em `localStorage` (`luumu_libras3d_janela`) do site; na prévia do painel
  nada é guardado.
- Limitações conhecidas: contatos de mão no rosto podem ficar alguns centímetros fora (corpo
  diferente do Ícaro); os ossos de pálpebras e lábios do VLibras ainda não são transferidos.

## Recursos na página

`page-effects.ts` aplica tudo como classes `lu-a11y-*` em `<html>` com uma `<style>` própria,
e `destroy()` devolve a página exatamente como estava. Algumas notas:

- **Tamanho do texto** escala cada elemento com texto a partir do tamanho original, em px e
  com `!important`. Funciona em sites com px, rem ou em sem compor escalas. Conteúdo novo
  (SPA) refaz a escala, no máximo uma vez por segundo.
- **Contraste → Alto** é a "primeira folha de contraste" do eMAG 3.1 (4.2), em CSS: fundo
  `#000`, texto e bordas `#FFF`, links `#FFF333` sublinhados (21:1 no texto). Imagens e mídia
  ficam de fora. Não é filtro: `contrast()` piorava textos claros sobre cores médias.
- **Escuro, saturação e daltonismo** viram `filter` no `<html>`: filtro no elemento raiz
  não cria bloco de contenção, então elementos `position: fixed` do site continuam no lugar.
  O modo escuro inverte a página e desfaz a inversão em imagens, vídeos e no próprio widget.
  Ele não garante contraste mínimo.
- **Espaçamento** aplica as métricas da WCAG 1.4.12 / NBR 17225 5.12: letras 0,12em, palavras
  0,16em, entrelinha 1,75 e 2× o tamanho do texto depois de parágrafos. O painel acompanha.
- **Fonte legível** é Atkinson Hyperlegible (Google Fonts), com Verdana como reserva. Ícones
  de fonte (`i`, `[class*=icon]`, Font Awesome, Material) ficam de fora.
- **Modo leitura escuro** é um tema escuro em CSS (não a inversão do "Contraste → Escuro"):
  "Escuro" (grafite `#1C1D22`, texto `#E6E3DC`) e "Noturno" (preto, texto âmbar, menos luz azul,
  imagens um pouco mais escuras), ambos acima de 7:1. É outro tema de cores: ligar o Contraste
  desliga o modo leitura escuro, e vice-versa (com os dois vindos de fora, o Contraste vence).

### Navegação, leitura e preenchimento (`page-tools.ts`, `reader-view.ts`, `dictation.ts`, `virtual-keyboard.ts`)

| Recurso | Preferência | O que faz |
|---|---|---|
| Navegação por teclado | `focusRing` | foco do Tab bem visível e **um número em cada link, botão e campo visível** (selo amarelo e preto, acima e à esquerda do item). Digitar o número leva até o item: links e botões são acionados, campos recebem o foco. Se nenhum outro número começa com o digitado, vai na hora; senão espera Enter ou 1 s. Backspace apaga, Esc cancela. Os números acompanham rolagem e mudanças da página (até 199 itens; cobertos ou desabilitados ficam sem número) |
| Navegação por atalhos | `keyNav` | H título, K link, B botão, F campo, R região, M conteúdo principal; Shift volta; `?` lista os atalhos. Não age dentro de campos de texto nem quando o site já usou a tecla (`defaultPrevented`). Anuncia onde chegou ("Título nível 2, 3 de 8: …") |
| Estrutura da página | — (ação) | janela com títulos (por nível), regiões e links; escolher um leva até ele |
| Falar e preencher | `dictation` | microfone junto do campo em foco (ou Alt+Shift+F); o texto entra na posição do cursor, com "vírgula", "ponto final", "nova linha" etc. |
| Teclado virtual | `virtualKeyboard` | teclado em português (ç e acentos, símbolos) no rodapé, visível assim que é ligado; escreve no campo em foco e funciona com mouse, toque e navegação por rosto. Sem campo em foco, os números dele levam aos itens numerados. "Esconder" deixa um botão para reabrir. Teclas fora da ordem do Tab. Enquanto aberto, o `<body>` ganha um padding do tamanho do teclado (devolvido ao esconder) |
| Destacar conteúdo | `highlightHover` | realça o bloco sob o mouse ou o elemento em foco |
| Ampliador de texto | `magnifier` | balão com o texto sob o mouse (ou do elemento em foco) em letra grande, logo abaixo dele |
| Texto alternativo | `altText` | balão com o `alt` da imagem; avisa quando a imagem não tem descrição ou é decorativa |
| Leitura sem distrações | — (ação) | o texto principal (`<main>`/`<article>`) numa janela limpa: escuro, claro ou sépia, tamanho da letra e "Ouvir". Copia só texto (`textContent`), nunca HTML do site |

- As teclas da página (atalhos e números) valem também com o foco no botão de acessibilidade —
  é onde ele fica ao fechar o painel, logo depois de ligar o recurso. Dentro do painel e das
  janelas do plugin, não. Ao ligar, o aviso ensina o primeiro passo de cada um desses recursos.
- Campo de texto: `fields.ts` escreve pelo setter nativo do protótipo e dispara `input`/`change`,
  para React, Vue e Angular perceberem.
- "Ações" (`ACTION_FEATURES`: navegação por rosto, estrutura, leitura sem distrações) não viram
  preferência guardada nem campo de `prefs` na integração externa.
- Perfis que usam os recursos novos: Usuário cego → atalhos; Habilidades motoras → falar e
  preencher; TDAH → destacar conteúdo.
- Ainda não entregues (precisam de um serviço externo e de decisão de produto): **Dicionário**
  (definição da palavra clicada) e **Simplificador de texto** (reescrita por IA).

## Auditoria de acessibilidade

`auditoria-plugin-acessibilidade.pdf` (2ª edição, 10/12/2026) avalia a interface do plugin
item a item pela ABNT NBR 17225:2025, WCAG 2.2 A/AA e eMAG 3.1, com axe-core (29 estados),
AMAWeb e medições no navegador. A 2ª edição inclui os 9 recursos novos, as correções da
segunda rodada (balões do ampliador e do texto alternativo fecham com Esc e aceitam o mouse;
nome dos botões com o texto visível na ordem) e um balanço dos 25 recursos por necessidade.
`auditoria/html/` guarda o HTML renderizado de cada estado (botão, painel, convite,
navegação por rosto, números, atalhos, estrutura, teclado virtual, microfone, leitura e a
página de teste sem o plugin) para rodar AccessMonitor e WAVE à mão. O relatório não
certifica o site do cliente: conformidade é da página inteira.
Ao mudar a interface do widget, confira contraste (texto 4,5:1, controles 3:1), nome
acessível com o texto visível, foco e teclado, e refaça a auditoria antes de citar o relatório.

## Ambiente

1. Aplique `drizzle/0044_accessibility.sql` no SQL Editor do Neon (três tabelas:
   `accessibility_settings`, `accessibility_invitees`, `accessibility_user_prefs`). Sem ela, o
   `/config` manda o plugin desligado e `/accessibility` mostra um aviso com o erro do banco.
   Depois aplique `drizzle/0045_accessibility_identity.sql`: ela acrescenta as colunas da
   verificação de identidade em bancos onde a tabela de configuração veio da primeira versão
   da 0044 (o `CREATE TABLE IF NOT EXISTS` não altera tabela existente). As duas são idempotentes.
2. Para a aba Relatórios, aplique `drizzle/0052_accessibility_usage.sql` (tabela
   `accessibility_usage`). Sem ela, a coleta é descartada em silêncio e a aba avisa que falta a
   migração. Também é idempotente.
3. `pnpm build:sdk` gera `public/sdk-a11y.js`, e o `prebuild` já roda esse passo.
4. Upload de logo usa o mesmo Blob Store dos tours (`BLOB_READ_WRITE_TOKEN`). Sem ele, cole a URL.
