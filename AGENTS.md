# AGENTS.md — Governança Modular-First do TikPlay

Estas regras valem para todo o repositório e complementam as instruções dos diretórios filhos.

## 1. Premissa: Modular-First

- Não implemente funcionalidades novas diretamente nos arquivos de composição raiz: `node/server.js`, `node/db.js`, `python/service.py`, `node/public/control-panel.html` ou `node/public/admin.html`. Esses arquivos ficam responsáveis por bootstrap, composição, fachada e compatibilidade.
- Toda feature ou jogo novo nasce em módulos coesos por domínio. Mire em 150–400 linhas por arquivo; acima de 500 linhas, revise a separação; 600 linhas é teto de alerta e exige justificativa ou nova extração.

## 2. Onde o código deve ficar

- **Rotas HTTP Node:** não registre `app.get/post/put/delete/patch` inline em `node/server.js`. Crie ou amplie `node/routes/<dominio>.js`, exportando `registerXRoutes(app, ctx)`, e apenas registre o módulo no servidor raiz.
- **Serviços e lógica Node:** use `node/lib/<dominio>.js`, com dependências explícitas.
- **SQLite:** `node/db.js` é o único owner da conexão SQLite/WAL, DDL, migrações de boot e fachada `module.exports`. Queries e persistência ficam em `node/db/<dominio>.js`, recebem a conexão `db` injetada, não abrem conexões nem executam DDL no `require`, e são reexportadas pela fachada.
- **Python:** motores ficam isolados em `python/jogos/<jogo>.py` ou em módulos dedicados existentes, como `batalha.py`, `duelo.py` e `corda.py`. Não aumente a orquestração de `GameSession` em `python/service.py`; use mixins ou colaboradores `python/session_*.py`. Preserve os métodos exigidos pela AST dos testes e, quando necessário, resolva `service.emit` em runtime para manter compatibilidade com `patch.object(service, "emit")`.
- **Painel e Admin:** não adicione grandes blocos JavaScript inline a `control-panel.html` ou `admin.html`. Use scripts clássicos externos versionados em `node/public/ui/panel-<dominio>.js?v=...` ou `node/public/ui/admin-<dominio>.js?v=...`, sem `type="module"`, bundler ou IIFE que feche o escopo global compartilhado. CSS novo fica em `node/public/ui/tikplay-<dominio>.css`. Preserve fronteiras inline exigidas por `log-ui-categories.test.js` e `tts-playback.test.js`.

## 3. Checklist antes de concluir

- Respeite `REGRAS_DO_PROJETO.md`, `docs/PADRAO_DE_LOGS.md` e `docs/DESIGN_SYSTEM.md`.
- Preserve contratos de API, eventos, middlewares, permissões, payloads, IDs e nomes de handlers; atualize referências quando mover código.
- Se um arquivo tocado passar de aproximadamente 500 linhas ou acumular responsabilidades distintas, extraia o domínio antes de concluir.
- Execute as validações pertinentes à alteração e informe claramente o que foi verificado.
