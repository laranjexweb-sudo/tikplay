# Árvore dos Presentes

## Comportamento

- Sobreposição pública independente, ligada pelo ID `diamond-tree` ao link estável por streamer.
- A meta padrão é 500 diamantes por luz. Cada conta pode salvar de 1 a 1.000.000 diamantes por luz; a configuração permanece entre lives.
- A sobreposição secundária `diamond-tree-progress` possui link permanente próprio, mas acompanha a mesma meta individual e o mesmo total da árvore. A barra mostra a porcentagem até completar as 24 luzes e o texto `ILUMINE MINHA ÁRVORE DE NATAL!`.
- Os diamantes e enfeites são acumulados por sala/live. Uma live nova ou troca de sala reinicia a árvore. Reconexão à mesma sala mantém o estado salvo.
- Alterar a meta no painel atualiza a sobreposição aberta em tempo real; o valor também é carregado pelo snapshot ao conectar ou reconectar.
- Presentes repetidos aumentam o contador do mesmo enfeite. A árvore mantém até 15 enfeites visíveis; presentes novos de valor maior podem substituir visualmente o enfeite de menor valor.
- Os presentes são distribuídos em alturas alternadas para ocupar a árvore gradualmente. Presentes acima de 2.000 diamantes têm prioridade para os espaços inferiores. A distribuição é refeita ao receber um novo tipo visível e ao restaurar o estado.
- O estado persiste no SQLite e é enviado como snapshot ao carregar/reconectar a fonte. IDs recentes de evento são mantidos para deduplicação.
- As imagens vêm do mapa local de presentes (`/gift-images/...`); o emoji é o fallback visual.

## Persistência e transporte

`node/db.js` mantém o DDL e a conexão única. `node/db/diamond-tree.js` persiste configuração individual e estado atual da live em `diamond_tree_state`. `node/lib/diamond-tree.js` calcula e normaliza o progresso. `node/routes/diamond-tree.js` expõe leitura e gravação autenticadas da meta. O link público e o WebSocket usam o fluxo de `node/routes/public-overlays.js` e o allowlist de `node/lib/public-overlays.js`.

O daemon de live envia `event_id` e `room_id` junto ao evento final do presente. `TikTokLiveHandler` já descarta atualizações intermediárias de combo e encaminha o evento final; a árvore contabiliza `diamond_count × repeat_count` uma vez por `event_id`.

## Mapa de observabilidade

| Ação/transição | Evento | Categoria / nível | Código | Detalhes permitidos |
|---|---|---|---|---|
| Streamer salva meta | `diamond_tree.settings.saved` | `game` / `info` | `DIAMOND_TREE_SETTINGS_SAVED` | `diamonds_per_light` |
| Live nova ou sala diferente reinicia árvore | `diamond_tree.live.reset` | `game` / `info` | `DIAMOND_TREE_LIVE_RESET` | `room_id`, `cause` (`new_live` ou `room_changed`) |

Presentes não geram novos logs por item. O evento de presente já existente no fluxo de live permanece responsável pelos logs operacionais. Não registrar chave pública, corpo bruto do WebSocket, avatar ou nome de usuário nos novos eventos da árvore.

## Verificações de regressão

- Meta padrão e gravação/leitura isolada por `tenant_id`.
- Presente único, combo final, deduplicação de `event_id`, soma de diamantes e luzes acesas pela meta individual.
- Reinício para nova sala e preservação em reconexão à mesma sala.
- Snapshot após recarregar a fonte; WebSocket entrega presentes novos sem duplicar os itens já incluídos no snapshot.
- Link `diamond-tree` incluído no catálogo de links permanentes e aceito no WebSocket público apenas com credencial válida.
- Link `diamond-tree-progress` incluído separadamente no catálogo de links permanentes; snapshot, reset, alteração de meta e presentes seguem o estado compartilhado da árvore.
- Painel compila com os scripts clássicos e controles permanecem funcionais em telas estreitas.
