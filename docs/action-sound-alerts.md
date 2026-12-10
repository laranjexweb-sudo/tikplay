# Sons — alertas por presente e por ação

## Fluxo

- Presentes: o daemon envia `gift_event` com nome, ID, repetição e sessão. O painel procura primeiro pelo nome conhecido e usa o ID do catálogo como fallback. Os áudios normais/combos e os áudios de ação ficam no armazenamento `tenant_gift_config.sound_alerts`, sempre isolados por tenant.
- Ações: `on_follow`, `on_share` e `on_member` enviam `action_alert_event` ao painel autenticado. O cliente toca o áudio salvo para `follow`, `share` ou `gifter_join`.
- A entrada de presenteador especial toca quando `max(gifter_level, fan_club_level) >= gifter_min_level`. O padrão é nível 30, configurável de 1 a 50. Sem nenhum dos níveis informado pelo provider, o alerta de entrada não toca.
- No TikTokLive v3, o daemon lê `USER_GRADE` e `FANS` de `badge_list[].scene_type` e `badge_list[].privilege_log_extra.level`, com fallback para os campos legados `pay_grade`, `gifter_level` e `member_level`.
- Os providers TikTokLive e TikTools já possuem eventos de follow/share/entrada registrados. A qualidade do evento de entrada e do nível depende dos metadados entregues pela integração.
- Os alertas tocam no painel do streamer enquanto ele está aberto e conectado. O navegador precisa ter sido desbloqueado por uma interação do usuário; erros de reprodução aparecem no status/console do painel.

## Observabilidade e limitações

- A mensagem de alerta é efêmera e entregue por WebSocket; não vira log persistente nem interação de relatório.
- `action_alert_event` é filtrado no servidor para o WebSocket do painel, sem alterar estado de jogo ou enviar eventos de entrada a overlays públicos.
- Falhas de áudio são informadas no painel. Não registrar URL/arquivo completo ou dados pessoais em logs técnicos.
- O teste unitário do acumulador de likes e o smoke test SQLite cobrem persistência de configuração e escopo por tenant. A validação end-to-end depende de uma live real para confirmar quais metadados de entrada o provider disponibiliza.

## Ranking de curtidas e reconexão

- O ranking canônico da sala é acumulado no Node a partir de `likes_ranking_delta`, emitido somente após os filtros de acesso existentes.
- `live_session.start` compara `room_id`: a mesma sala preserva o acumulado depois de uma reinicialização do daemon; uma sala diferente começa vazia.
- A identidade da sala do ranking fica em `likesRoomId`, independente de `currentRoomId`, que pode ser atualizado antes de chegar `live_session.start`. Snapshot persistido usa o ID da sala do ranking.
- Cada reset em início de sessão ou delta que detecta nova sala emite `likes.ranking.reset` (`game`/`info`, `LIVE_LIKES_RANKING_RESET`) com causa enumerada (`new_room`, `same_room_restart`, `restore_mismatch`) e contagem de entradas, sem nomes/IDs de espectadores.
- IDs de evento repetidos são ignorados quando disponíveis; IDs ausentes (alguns eventos TikTools) permanecem best-effort.
- O acumulado e os IDs recentes dos eventos ficam no SQLite, associados à conta e ao `room_id`. O Node restaura esse estado ao iniciar e o mantém quando o processo Node ou o daemon Python reinicia durante a mesma live.
- Uma sala diferente ou o sinal explícito `new_live` inicia um ranking limpo. Os IDs recentes restaurados também evitam contar novamente eventos que o conector reenvie após a retomada.
- Snapshots que já foram gravados com ranking contaminado e com o `room_id` novo não podem ser distinguidos de um ranking válido apenas pelo campo de sala. A recuperação desse estado antigo requer reconstrução pelos eventos da sala ou limpeza administrativa do snapshot; não apagar as interações históricas.
