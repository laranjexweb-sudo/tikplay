# Sobreposição Liga LIVE

## Estado da integração

A sobreposição é independente dos jogos e rankings existentes. O painel mantém metas manuais para manutenção e próximo fragmento. Divisão e dados da liga são capturados pelo evento oficial `RankUpdateEvent` do TikTokLive quando ele é emitido na sala ativa.

Na verificação do código local e dos schemas TikTokLive instalados, os dados existentes têm significados diferentes:

- `pay_grade` e `USER_GRADE` descrevem o nível de presenteador de cada espectador.
- `fans_level` e `FANS` descrevem o nível do fã-clube de cada espectador.
- `GiftPanelUpdateEvent` contém dados de galeria e metas de presentes.
- `LeagueScoreInfo` aparece em `LinkMicBattleEvent`, que representa a batalha de co-host.
- `RankUpdateEvent` fornece `rank_type`, `class_info.class_type`, `class_info.star_count`, `own_rank` e `current_score` para atualizações de classificação. O handler aceita somente `rank_type=13` (`TYPE_RANK_LEAGUE`) e as 21 classes definidas pelo enum instalado (`S`, `A1–A5`, `B1–B5`, `C1–C5` e `D1–D5`). A mensagem também pode conter `default_content`, `prompt` e `list_schema`, que ainda não foram validados como origem das metas do card.
- O payload tipado não fornece limites oficiais de diamantes para manutenção ou promoção. `current_score` é mantido como pontuação do TikTok e nunca convertido automaticamente em diamantes. `star_count` alimenta os três indicadores visuais, limitado a 0–3 no componente.

O acumulador da Árvore de Presentes é por sala e soma o valor catalogado dos presentes aceitos. Ele não é tratado como pontuação da Liga LIVE. Nenhum valor demonstrativo da prévia é persistido como dado real.

## Configuração e fluxo

- A rota autenticada `/api/live-league-overlay/settings` lê e grava a configuração escopada a `req.user.id`.
- A tabela isolada `live_league_overlay_settings` guarda o JSON normalizado e o horário da alteração. Não há alteração de tabela existente.
- A tabela isolada `live_league_overlay_state` guarda o último evento válido por tenant e `room_id`; uma sala não reutiliza estado de outro streamer ou sala.
- O link público estável usa o mecanismo atual `/api/overlay-links` e o ID `live-league`.
- O snapshot `/api/public-overlays/live-league/snapshot` devolve somente campos visuais sanitizados.
- Atualizações de configuração reutilizam o WebSocket público existente. Não é criada conexão com TikTok por sobreposição.
- Sem estado automático de liga ou uma divisão manual com metas válidas, a fonte pública fica oculta. O painel continua mostrando prévia demonstrativa.
- Barra e texto de meta são derivados somente dos valores manuais. Dados automáticos mostram divisão, estrelas, posição e pontuação TikTok em separado.

## Visual

`node/public/overlays/live-league/overlay.html` é transparente e sem painel público. O escudo SVG mantém topo horizontal, laterais diagonais e ponta inferior. As variantes A (barra linear), B (faixa angular) e C (minimalista) permanecem distintas. A cada render os três indicadores existentes são atualizados sem remontar o DOM, salvo quando a variante muda.

As cores visuais são TikPlay: divisões A douradas, B azuis, C bronze e D rosé. A cor principal também pode ser personalizada no painel. Elas não afirmam cor oficial de liga.

## Observabilidade

Não há logs por presente, diamante, frame ou evento de classificação. Eventos recebidos são agregados no log por tenant em intervalos de 30 segundos.

| Ação | Evento | Categoria / nível | Correlação e campos permitidos |
|---|---|---|---|
| Preferências salvas | `overlay.live_league.settings.saved` | `diagnostic` / `debug` | `trace_id` aleatório por janela de 2 s; divisão, fragmentos, estilo, posição, escala, opacidade, toggles e `suppressed_count` |
| Preferência inválida | `overlay.live_league.settings.rejected` | `notice` / `warning` | `trace_id`, código fixo e tipo técnico de erro |
| Falha de persistência | `overlay.live_league.settings.failed` | `error` / `error` | `trace_id`, código fixo e tipo técnico de erro |
| Estado da liga recebido | `live_league.state.updated` | `game` / `info` | `trace_id` do envelope, fonte, divisão, tipo de classe, estrelas, posição, pontuação TikTok; um resumo por tenant a cada 30 s |

## Validações

- As 21 classes permitidas acompanham o enum TikTokLive: `S`, `A1–A5`, `B1–B5`, `C1–C5` e `D1–D5`.
- Fragmentos são limitados a 0–3.
- A meta de próximo fragmento precisa ser maior que a meta de manutenção.
- Estilos são limitados a A/B/C. Escala, coordenadas e opacidade são limitadas no servidor.
- Configuração e isolamento por tenant são testados em SQLite em memória.
- Sanitização pública remove campos extras, como tenant, Room ID e credenciais.
- A prévia utiliza somente valores de demonstração e não envia áudio.

## Limitações e reversão

A disponibilidade do evento depende do TikTokLive e da sala. Se a sala não enviar `RankUpdateEvent`, a tela mantém a última atualização daquela sala. Metas de diamantes e critérios de promoção/manutenção seguem manuais até que a integração forneça dados oficiais específicos para esses campos.

Para reverter, remova o bloco Liga LIVE do painel, o carregamento de `panel-live-league.js` e `tikplay-live-league.css`, desregistre `routes/live-league-overlay.js`, remova `live-league` do allowlist/sanitizador público, retire o DDL/export da tabela e apague os três arquivos em `node/public/overlays/live-league`. A tabela pode permanecer durante a reversão para preservar configurações, ou ser removida numa migração explícita e respaldada.

## Motor

O handler TikTokLive registra `RankUpdateEvent` e encaminha somente campos permitidos para a sessão Python. O Node valida a sala ativa, persiste estado isolado por sala e transmite o snapshot sanitizado pela infraestrutura existente de sobreposições. TikTools não participa deste fluxo.
