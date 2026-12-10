# Plano mestre de modularização incremental do TikPlay

**Objetivo:** dividir os módulos grandes do TikPlay em componentes menores sem alterar comportamento, contratos públicos, persistência ou operação. Este documento consolida a proposta recebida com o estado observado no repositório em 22/11/2026. É um plano de trabalho, não autorização para iniciar a refatoração nem registro de que as validações foram executadas.

## 1. Escopo e premissas

O plano trata de quatro áreas: `node/server.js`, `node/db.js`, `python/service.py` e o JavaScript inline de `node/public/control-panel.html`. A abordagem é Strangler incremental: cada etapa extrai uma responsabilidade, mantém um adaptador/fachada com a interface antiga e só então permite migrar os consumidores.

Não fazem parte deste trabalho correções funcionais, mudanças de UX, alterações de esquema ou migrações de dados, troca de fornecedores, novo sistema de plugins, mudança de protocolo, bundler ou reescrita total. Se uma extração revelar um defeito, registrar e tratar em tarefa separada; não “corrigir junto” sob o rótulo de refatoração.

**Regra de evidência:** as linhas e tamanhos no texto de proposta e em `docs/separacao-estrutural.md` são retratos antigos. Não os usar para cortar código. Os levantamentos abaixo são contagens/âncoras do checkout atual e devem ser refeitos na abertura de cada fase.

## 2. Estado atual verificado

| Área | Estado presente | Implicação |
|---|---|---|
| Node servidor | `node/server.js` tem cerca de 3.054 linhas. Já importa módulos de `node/lib/`, registra rotas de `node/routes/` e preserva rotas inline. `handleDaemonMessage` está por volta da linha 771. | A extração do daemon, WS, auth, presentes, suporte, monitor, finanças/integrações, créditos e outros já começou. Não refazer módulos existentes; inventariar cada rota inline por grupo e dependências antes de decidir a próxima. |
| Rotas Node extraídas | Existem `routes/auth.js`, `gifts.js`, `support.js`, `monitor.js`, `admin-dashboard.js`, `admin-finance.js`, `admin-integrations.js`, `tts-credits.js`, `elevenlabs.js` e `contexto.js`. `contexto.js` também recebe mensagens do daemon. | A tabela histórica de pendências em `separacao-estrutural.md` não é confiável como lista atual. Confirmar registros realmente ativos no `server.js`. |
| Bibliotecas Node | `node/lib/` possui módulos para daemon, WS, relatórios, níveis, interações, logs, sessão, live likes, TTS, configuração de integração, métricas e domínios correlatos. | Revisar responsabilidades existentes e ciclos de dependência antes de extrair duplicatas. |
| Persistência Node | `node/db.js` tem cerca de 3.258 linhas, inicializa SQLite/WAL, cria/ajusta esquema no carregamento e exporta uma interface pública extensa (aproximadamente 180 itens; medir mecanicamente no início). | Dividir implementação sem mover/duplicar DDL inicialmente. `require('./db')` deve continuar funcionando e expondo os mesmos nomes e semântica. |
| Serviço Python | `python/service.py` tem cerca de 3.594 linhas e ainda contém `GameSession`, ciclo de sessão, gates de acesso, recuperação, callbacks TikTok, narração/TTS, interação e loop de comandos. | Motores já saíram do monólito. O trabalho pendente é a orquestração, não repetir extração de `game.py`. |
| Jogos Python | `python/jogos/{caca,palavra,tres,vpet}.py`, `python/batalha.py` e `python/duelo.py` existem. `python/game.py`/imports legados podem funcionar como fachadas. | Preservar esses caminhos de importação enquanto houver consumidor; inventariar aliases e fixtures antes de mover mais código. |
| Painel do streamer | `control-panel.html` tem cerca de 8.105 linhas, um bloco `<script>` inline grande e muitos handlers inline (`onclick`) que dependem de funções globais. | Separação requer preservar nomes globais, ordem de inicialização, IDs/classes, formulários e listeners. Não fazer uma extração em massa. |
| Frontend | `node/public/ui/admin-quiz-bank.js` é um precedente de script externo usado por `admin.html`; `control-panel.html` ainda tem JS inline. O Design System registra regra histórica de JS embutido. | Há uma exceção real, mas ela não torna a extração livre de decisão: atualizar/documentar a exceção e validar CSP, autenticação/estáticos e cache busting antes de externalizar novos scripts. |

As contagens são aproximadas, obtidas no checkout consultado; não são orçamento nem fronteira de módulo. O inventário funcional mais detalhado já está em `docs/separacao-estrutural.md`; este plano o atualiza e complementa, não declara suas fases antigas atuais.

## 3. Contratos que toda extração precisa preservar

### 3.1 HTTP e autenticação

- Métodos, caminhos, query strings, formatos do corpo e respostas de sucesso/erro, códigos HTTP e cabeçalhos.
- Ordem dos middlewares: sessão/autenticação, feature gate, validação, upload, limite de taxa e handler. O `req.user.id` autenticado é a fonte do tenant; nunca aceitar tenant arbitrário do cliente.
- Semântica de upload/stream, cookies, redirects, cache e limites. Preservar os aliases/rotas legadas e páginas públicas.
- Inicialização/mount order das rotas, parsers JSON, diretório estático, tratamento central de erro e `404`.

### 3.2 WebSocket e daemon Python

- Tipos de mensagem, nomes/campos, ordem, destinatários e tenant/session correlation; não difundir estado entre contas.
- `handleDaemonMessage`, `daemonSend`, roteamento para tenant e estado em memória precisam manter comportamento e compatibilidade com o framing JSON atual do daemon.
- Preservar eventos e logs já emitidos, `trace_id`, `session_id`, `game_id`, throttles e privacidade. Extração estrutural não adiciona nem remove observabilidade.
- No encerramento, startup, reconnect, watchdog, heartbeat, timer e respawn do daemon, manter o mesmo ownership e ordem. Evitar exigir inicialização de processo como efeito colateral de `require()`.

### 3.3 Ordem dos eventos de jogo (Python)

A auditoria anterior registra contratos de dispatch que precisam ser conferidos novamente no código antes de cada extração:

- Comentário: broadcast/chat/narração e ações de Duelo; 3 Pontinhos e bichinho podem consumir o comando; Caça e Palavra têm sua ordem e regras próprias. Não transformar consumidor exclusivo em não exclusivo nem vice-versa.
- Presente: um mesmo gift pode alimentar 3 Pontinhos/ticket, VPet, Duelo, filtros de acesso, Batalha e Palavra na ordem existente; preservar a não exclusividade e os `return` condicionais.
- Curtida: Duelo, VPet, Batalha e Palavra/meta, com filtros e atualizações existentes.
- Compartilhamento, follow, member, level-up, reconexão e fim de sala também são entrada de domínio; manter idempotência, `room_id`, `event_id` e política de reconexão.

O inventário exato e atualizado deve acompanhar a mudança submetida; as descrições acima não substituem leitura das funções reais. O `on_comment`, `on_gift` e `on_like` atuais ficam aproximadamente nas linhas 1931, 2173 e 1243 de `service.py`, respectivamente.

### 3.4 SQLite e API de banco

- Arquivo/caminho do banco, abertura única, WAL, busy timeout, transações, foreign keys, pragmas, seeds, índices, migrações idempotentes e ordem de inicialização.
- Sem alteração de DDL/semântica de query durante a separação. Não trocar unidade, timezone, arredondamento, filtros tenant-scoped, `NULL`, ordenação ou idempotência.
- Manter `node/db.js` como fachada pública; comparar nomes e chamadas exportadas antes/depois. Todos os consumidores (`server`, rotas, libs e scripts) continuam importando o mesmo `require('./db')` até uma migração deliberada posterior.
- Evitar que exigir submódulos execute o boot de schema repetidamente ou abra múltiplas conexões. Definir um único owner para conexão e migrações.
- Backups e qualquer mudança de banco de produção são operação à parte, com procedimento e autorização operacional próprios.

### 3.5 DOM e JavaScript do painel

- Manter IDs, classes consumidas pelo script/CSS, atributos `data-*`, nomes de funções globais referenciados por `onclick`, eventos, armazenamento local, query strings e endpoints.
- Manter dependências de ordem: inicialização DOM, variáveis compartilhadas, funções auxiliares, bootstrap da tela, WebSocket e listeners. Evitar executar o mesmo bootstrap duas vezes.
- Scripts externos devem carregar com caminho, ordem e cache versionado previsíveis. Verificar CSP, MIME, static mount, erros de rede, cache antigo e permissão de acesso.
- Nada de migrar para ES modules/bundler no mesmo passo. Se surgir necessidade, tratar como decisão separada com inventário de compatibilidade dos navegadores/OBS usados.

## 4. Plano por frente

### Frente A — `node/server.js`

**Preparação:** gerar inventário de todos os `app.get/post/put/delete/patch`, middlewares globais, páginas, `handleDaemonMessage` e auxiliares; marcar quem usa DB, tenant, daemon, broadcast, uploads, configuração, arquivos e serviços. Comparar com módulos já registrados para detectar duplicidade e lacuna.

**Sequência sugerida:**

1. Manter o `server.js` como composição raiz (cria app/servidor, dependências e startup). Não tentar “esvaziá-lo” por completo.
2. Para cada grupo coeso de rotas ainda inline, criar `registerXRoutes(app, ctx)` seguindo o padrão já usado. Injetar dependências explicitamente; evitar importar o `server.js` de dentro da rota.
3. Extrair handlers de daemon por domínio somente se for possível garantir que cada mensagem seja processada uma única vez, mantendo primeiro o despacho existente e então delegando. O roteador continua sendo dono de correlação/tenant e fallback de mensagem desconhecida.
4. Só então considerar componentes de composição/configuração. Não mover startup/intervalos/socket junto com rotas se isso alterar ordem ou lifecycle.

Cada grupo tem que ser pequeno e independente. A escolha de próximo grupo deve vir do inventário atual, não da ordem sugerida pela tarefa anexada, já parcialmente executada.

**Riscos:** imports circulares, registro duplicado de rota, middleware em ordem incorreta, dependência implícita de variável global, múltiplo handler para mensagem de daemon, efeitos colaterais em boot.

### Frente B — `python/service.py`

**Preparação:** mapear atributos de `GameSession`, quem os escreve/lê, coroutines/timers criados/cancelados e exceções que sobem para `run()`. Classificar métodos por ownership (conexão/eventos, acesso, narração, recuperação, jogo/dispatch, loop de comandos, shutdown). Desenhar grafo de dependências antes de decidir mixin versus colaborador.

**Estratégia:** extrair primeiro funções puras ou componentes com interface estreita. Se usar mixins, deixar explícitos a ordem de herança e os métodos/atributos fornecidos pelo host; mixin não elimina acoplamento. Preferir colaborador quando puder receber dependências/estado finito. `GameSession` permanece fachada e objeto de sessão.

**Ordem candidata, após o mapa:**

1. Helpers sem estado e validações de settings, mantendo os re-exports existentes.
2. Observabilidade/serialização ou utilitários de narração que não alterem scheduling.
3. Recuperação/checkpoint e acesso, cada um com ownership claro de estado e testes focados.
4. Adapters de callbacks da plataforma.
5. Só por último separar dispatch de `on_comment`, `on_gift`, `on_like` e loops de ciclo de vida; são os pontos com maior acoplamento e risco de encerrar sessão ou duplicar ação.

Essa é uma ordem condicionada ao grafo real, não autorização para mover callbacks primeiro. Preservar `asyncio.Task` ownership, cancelamento, locks, filas e comportamento de exceção.

### Frente C — `node/db.js`

**Preparação:** listar cada export, assinatura, consumidores e tabelas/queries tocadas; agrupar por domínio sem quebrar relações transacionais. Registrar quais funções compartilham prepared statements, transaction, conexão ou constantes.

**Estratégia em duas etapas:**

1. Criar apenas mapa de domínio e boundaries; manter schema/migrations e conexão em um único arquivo/owner.
2. Extrair um conjunto de funções para módulos de domínio que recebem a conexão e dependências necessárias. O `db.js` importa/reexporta exatamente a mesma interface. Se uma função usar transaction compartilhada, manter a transação indivisível no módulo ou explicitar uma API transacional que conserve atomicidade.

Começar por domínio com baixo acoplamento, não por uma fatia de tabela que atravessa transações. Domínios possíveis a confirmar (não são divisão aprovada): usuários/auth, gifts/config, sessões/interações, jogos, overlays, finanças/créditos, suporte/monitor. DDL só muda em tarefa distinta.

### Frente D — `control-panel.html`

**Pré-requisitos:** reconciliar regra JS inline do Design System com o precedente `admin-quiz-bank.js`; documentar formalmente que scripts externos versionados são uma exceção permitida para o painel, se for a decisão de arquitetura. Confirmar static serving, CSP e política de cache.

**Estratégia:** agrupar por seção funcional, registrar símbolos globais e dependências, extrair um bloco coeso por vez como script clássico (sem `type=module`), preservar escopo global para `onclick`, incluir versão de cache e manter ordem explícita. Em cada etapa comparar IDs/handlers, verificar console e rede, e validar as principais rotas/estados. Evitar mover declaração global para um escopo fechado que a página não consegue chamar.

Possíveis grupos, sujeitos a dependência real: helpers/transportes; sessão/navegação; conexão/live; configuração de jogos; áudio/TTS; relatórios; finanças/créditos; jogos específicos; Duelo. Não assumir que cada aba é isolada: há funções/utilitários compartilhados e HTML dinâmico com `onclick`.

## 5. Testes e validação de cada extração

Não executar os testes nesta etapa de planejamento. Na implementação, definir a matriz antes de editar e rodar a suíte apropriada conforme instrução da tarefa:

- **Node:** comparação de rotas (método/caminho/middleware/status/body), autorização por tenant, smoke de boot, resposta de rota representativa, daemon JSON e WS com fixtures anonimizadas. Confirmar ausência de rotas duplicadas.
- **Python:** import/compilação dos módulos; testes de sessão/lifecycle, recovery, emissão, dispatch por comentário/presente/like e cenário de exceção por comando; comprovar que eventos e sequência de saída permanecem iguais. Sem live real, declarar validação LIVE “não verificada”.
- **Banco:** snapshot temporário e fixtures; comparar resultados antes/depois em banco isolado, transações/rollback, idempotência e escopo tenant. Não usar banco de produção como fixture.
- **Painel:** comparação automatizada de IDs, presença dos handlers globais, console sem erro, requests e renderização; testar fluxo com conta autorizada e estados vazio/erro/carregando. Não presumir que `node --check` valida script HTML.
- **Toda frente:** revisar diff para alteração funcional acidental, observar logs/categorias conforme `docs/PADRAO_DE_LOGS.md`, checar segredos/dados pessoais, e revisar imports/ciclos.

Os testes citados aqui são critérios para a execução futura; não significam que foram rodados ou que existem todos hoje. Testes novos só devem ser adicionados na implementação quando o pedido dessa etapa autorizar.

## 6. Observabilidade e diagnóstico

Esta refatoração deve ser neutra em observabilidade: preservar eventos, categoria, nível, código, mensagem segura, throttles, ordenação e correlação. Não adicionar logs “para ajudar o refactor” ao runtime sem mapa de observabilidade conforme `docs/PADRAO_DE_LOGS.md`.

Para cada teste/fixture, comparar quantidade e ordem dos eventos relevantes e manter `tenant_id` vindo da autenticação, `session_id` da conexão, `game_id` da rodada e `trace_id` da ação quando já presentes. Nunca incluir token, texto bruto de comentário, palavra secreta, gravação ou payload TikTok integral. Instrumentação em código não prova que daemon/processo ativo carregou a versão; quando a etapa chegar a deploy, validar versão e evento no processo atualizado.

## 7. Execução, revisão e rollback

1. Um domínio por PR/commit revisável; sem combinar quatro monólitos numa entrega.
2. Antes do diff: registrar contratos e resultados de baseline relevantes. Durante: extração mecânica primeiro; mudanças de desenho, nome ou comportamento ficam para outro patch.
3. Revisar consumidores externos à pasta extraída, rotas, cron/startup, imports e scripts de operação. Atualizar este plano com evidência após a fase; marcar “não verificado” quando não houver ambiente.
4. Fazer deploy independente por processo (Node, daemon Python e frontend estático). A alteração de arquivo Python pode exigir restart do daemon; uma extração server pode exigir restart Node; confirmar janela de live e procedimento real antes de deploy. Esta documentação não tem acesso nem executa deploy na VPS.
5. Como não há schema change na estratégia-base, rollback deve consistir em reverter somente o patch da fase e restaurar a versão do processo correspondente. Se algum passo depender de dados/schema, sai desse plano e ganha plano de migração/backup/rollback separado.

## 8. Critérios de aceite globais

- Cada módulo novo tem uma responsabilidade explícita, dependências visíveis e nenhum ciclo não intencional.
- Fachadas/imports antigos continuam funcionando durante a migração; rotas/API/eventos e ordem observável são equivalentes.
- Nenhum DDL, dado persistido, preço, configuração, identidade de tenant ou comportamento de jogo muda nesta tarefa.
- Suites e comparações previstas para a fase passam; lacunas de ambiente são reportadas sem alegar aprovação.
- O painel continua carregando handlers/globais e assets versionados corretamente.
- Documentação da fase tem arquivos e evidências atuais, riscos remanescentes, validação realizada e passos de deploy/rollback.
- Mudança funcional descoberta fica registrada como follow-up independente, para não se perder nem contaminar a prova de equivalência.

## 9. Referências internas e reconciliação necessária

- `docs/separacao-estrutural.md` — mapa de fluxos e histórico das extrações Python/Node; seus números, plano B-2b e status de progresso datados de outubro precisam ser reconciliados com o código antes de usar como backlog.
- `docs/DESIGN_SYSTEM.md` — regras e inventário de frontend; a regra de JS embutido e o precedente externo do admin devem ser resolvidos/documentados antes da frente D.
- `docs/PADRAO_DE_LOGS.md` — norma obrigatória de observabilidade; manter compatibilidade sem ampliar a taxonomia nesta refatoração.
- `REGRAS_DO_PROJETO.md` — regras de jogos, tenants, recuperação, interações e front que constituem comportamento a preservar.
- `node/routes/`, `node/lib/`, `python/jogos/`, `python/batalha.py`, `python/duelo.py` — código já extraído, que deve ser tratado como baseline existente.

**Conclusão do levantamento:** a tarefa anexada é uma direção válida, porém não está alinhada ao estágio atual se tomada literalmente. O próximo passo seguro é atualizar o inventário de rotas e dependências (em uma futura tarefa de implementação) e selecionar um único grupo ainda inline. Para o banco, a frente continua praticamente monolítica; para Python, o foco é a orquestração remanescente; para o painel, há uma decisão documental de scripts externos a resolver. Nenhum código de aplicação foi alterado por este documento.
