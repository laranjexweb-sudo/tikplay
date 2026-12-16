# Árvore dos Presentes

## Comportamento

- Sobreposição pública independente, ligada pelo ID `diamond-tree` ao link estável por streamer.
- A meta padrão é 500 diamantes por luz. Cada conta pode salvar de 1 a 1.000.000 diamantes por luz; a configuração permanece entre lives.
- A sobreposição secundária `diamond-tree-progress` possui link permanente próprio, mas acompanha a mesma meta individual e o mesmo total da árvore. A barra mostra o total de diamantes para completar as 24 luzes e o texto `ILUMINE MINHA ÁRVORE DE NATAL!`; ao atingir a meta, muda para `ÁRVORE DE NATAL ILUMINADA! OBRIGADO!`.
- A conclusão mantém as cores originais das lâmpadas e destaca a estrela com um pequeno salto e pulsação dourada suave, um halo discreto sobre a copa e poucos brilhos próximos à estrela. A estrela usa uma camada SVG própria com espaço ao redor para o brilho e o salto não serem cortados. A celebração toca uma vez ao cruzar a meta e não se repete para cada presente recebido depois da conclusão.
- Os diamantes e enfeites são acumulados por sala/live. Uma live nova ou troca de sala reinicia a árvore. Reconexão à mesma sala mantém o estado salvo.
- Alterar a meta no painel atualiza a sobreposição aberta em tempo real; o valor também é carregado pelo snapshot ao conectar ou reconectar.
- Cada streamer configura também o mínimo de diamantes por evento para acionar o trenó (padrão: 500). A configuração fica salva entre lives, é enviada no snapshot e atualizada ao vivo.
- Presentes a partir do mínimo entram em uma fila visual exclusiva: o trenó usa o nome do presenteador e a imagem local do catálogo, entrega o presente ao ponto atual do enfeite e a neve aparece apenas durante o voo. Nas sobreposições, o total, as luzes e o contador do enfeite só avançam quando o presente chega à árvore; a barra de progresso acompanha o mesmo momento da entrega. Presentes abaixo do mínimo entram diretamente na árvore. Eventos do mesmo presente que estejam aguardando na fila podem ser consolidados em uma entrega, mantendo cada evento e sua deduplicação.
- A animação vive em `node/public/overlays/diamond-tree/sleigh.js` e `sleigh.css`; não adiciona controles à sobreposição, fundo opaco, chamada extra ao backend ou dependência externa. Com movimento reduzido no sistema, revela/pulsa o enfeite sem executar o voo.
- Presentes repetidos aumentam o contador do mesmo enfeite. A árvore mantém até 15 enfeites visíveis; presentes novos de valor maior podem substituir visualmente o enfeite de menor valor.
- Os presentes são distribuídos em alturas alternadas para ocupar a árvore gradualmente. Presentes acima de 2.000 diamantes têm prioridade para os espaços inferiores. A distribuição é refeita ao receber um novo tipo visível e ao restaurar o estado.
- O estado persiste no SQLite e é enviado como snapshot ao carregar/reconectar a fonte. IDs recentes de evento são mantidos para deduplicação.
- A árvore prioriza imagens locais (`/gift-images/...`) do catálogo. Para IDs sem imagem local, o `TikTokLiveHandler` captura `gift.image` em segundo plano pelo cliente web da TikTokLive; o `TikToolsHandler` faz o mesmo quando o evento fornece uma URL HTTPS do CDN de imagens TikTok. O arquivo é validado e salvo com nome estável por streamer e ID em `TIKPLAY_GIFT_IMAGES_DIR` (`node/data/gift-images` por padrão), evitando colisões entre presentes personalizados. Quando termina, o daemon envia `gift_image_cached`; o Node valida arquivo e sala, atualiza o estado persistido e publica a miniatura local. Se uma imagem não estiver disponível, a árvore mostra um ícone vetorial de presente, sem substituir o catálogo por emoji.
- A URL/CDN temporária do TikTok não é salva no banco nem enviada ao painel ou ao overlay. O arquivo capturado permanece no diretório canônico e pode ser reutilizado em lives futuras.

## Persistência e transporte

`node/db.js` mantém o DDL e a conexão única. `node/db/diamond-tree.js` persiste configuração individual e estado atual da live em `diamond_tree_state`. `node/lib/diamond-tree.js` calcula e normaliza o progresso. `node/routes/diamond-tree.js` expõe leitura e gravação autenticadas da meta. O link público e o WebSocket usam o fluxo de `node/routes/public-overlays.js` e o allowlist de `node/lib/public-overlays.js`.

O daemon de live envia `event_id` e `room_id` junto ao evento final do presente. `TikTokLiveHandler` já descarta atualizações intermediárias de combo e encaminha o evento final; a árvore contabiliza `diamond_count × repeat_count` uma vez por `event_id`.

O evento de atualização da imagem é separado do evento de presente e não altera contadores. O Node só aplica `gift_image_cached` quando o arquivo existe no diretório servido, a sala ainda é a sala atual e o item já consta no estado da árvore.

## Mapa de observabilidade

| Ação/transição | Evento | Categoria / nível | Código | Detalhes permitidos |
|---|---|---|---|---|
| Streamer salva metas da árvore | `diamond_tree.settings.saved` | `game` / `info` | `DIAMOND_TREE_SETTINGS_SAVED` | `diamonds_per_light`, `sleigh_min_diamonds` |
| Live nova ou sala diferente reinicia árvore | `diamond_tree.live.reset` | `game` / `info` | `DIAMOND_TREE_LIVE_RESET` | `room_id`, `cause` (`new_live` ou `room_changed`) |
| Captura da imagem falha | `gift.image.capture.failed` | `diagnostic` / `warning` | `GIFT_IMAGE_CAPTURE_FAILED` | `gift_id`, `error_type`; nunca incluir URL ou payload da imagem |

Presentes não geram novos logs por item. O evento de presente já existente no fluxo de live permanece responsável pelos logs operacionais. Não registrar chave pública, corpo bruto do WebSocket, avatar ou nome de usuário nos novos eventos da árvore.

## Verificações de regressão

- Meta padrão e gravação/leitura isolada por `tenant_id`.
- Presente único, combo final, deduplicação de `event_id`, soma de diamantes e luzes acesas pela meta individual.
- Reinício para nova sala e preservação em reconexão à mesma sala.
- Snapshot após recarregar a fonte; WebSocket entrega presentes novos sem duplicar os itens já incluídos no snapshot.
- Imagem de presente fora do catálogo é copiada para o diretório canônico e atualiza o enfeite sem alterar total/quantidade; arquivo ausente, sala antiga ou imagem inválida não atualiza o estado.
- Link `diamond-tree` incluído no catálogo de links permanentes e aceito no WebSocket público apenas com credencial válida.
- Link `diamond-tree-progress` incluído separadamente no catálogo de links permanentes; snapshot, reset, alteração de meta e presentes seguem o estado compartilhado da árvore.
- Painel compila com os scripts clássicos e controles permanecem funcionais em telas estreitas.
- O mínimo do trenó persiste por streamer; settings/snapshot/reset o sincronizam; contabilização e deduplicação acontecem antes da fila visual; presente repetido pulsa ao pousar e presente novo só aparece ao concluir a entrega.
