# Ranking Natalino de Curtidas

Sobreposição pública vertical 9:16, transparente e sem controles. O visual compacto segue o protótipo `tikplay-curtidas-ranking-transparente.html`: até 35% da largura, linhas com avatar, nome, coração e total, sem cabeçalho ou posição numérica; neve desenhada em Canvas com flocos pequenos e opacidade baixa para manter o efeito sutil, ajustável até 120 partículas simultâneas.

## Dados e ciclo de vida

- `GameSession.on_like` emite dois fluxos distintos: `likes_ranking_delta` atualiza os totais acumulados por usuário; `likes_activity` comunica apenas atividade recente para a neve e o destaque visual.
- O Node usa o ID estável do espectador como chave do ranking e deduplica deltas pelo `event_id`. Totais usam a persistência existente `live_like_ranking_state`, vinculada ao `room_id`, e são restaurados após reinício/reconexão na mesma transmissão. Uma nova transmissão, inclusive reiniciada na mesma sala, reinicia o ranking conforme a regra existente.
- A fonte recebe o snapshot pelo endpoint público autenticado por link e atualizações pelo WebSocket `/overlay-browser`. O snapshot e o evento `likes_ranking` são listas autoritativas de até dez usuários; o navegador reconcilia entradas removidas e mantém os nós DOM dos usuários que continuam na lista.
- A atividade da neve usa uma janela móvel de cinco segundos e deduplicação por `event_id`. Não altera o ranking nem é somada novamente no cliente. A neve some progressivamente depois do período de inatividade configurado.
- Até metade da meta configurada de neve dourada, os flocos permanecem brancos; entre metade e a meta há mistura gradual; ao atingir a meta, ficam dourados. A cor transita sem reiniciar as partículas.
- Avatares remotos usam `no-referrer` e mostram a inicial se o provedor bloquear o carregamento.

## Preferências por streamer

Persistidas em `tenant_settings.likes_christmas_overlay_settings` e editáveis em **Sobreposições → Ranking natalino de curtidas**:

| Campo | Padrão | Limites |
| --- | ---: | ---: |
| ranking habilitado | sim | sim/não |
| neve habilitada | sim | sim/não |
| espectadores visíveis | 4 | 1–10 |
| tamanho | 100% | 60–180% |
| posição horizontal / vertical | 4% / 12% | 0–100% |
| opacidade | 100% | 20–100% |
| quantidade máxima da neve | 72 | 0–120 partículas |
| curtidas para neve totalmente dourada | 1.000 | 1–100.000 |
| inatividade até a neve desaparecer | 5 s | 1–30 s |

O botão **Copiar link permanente / OBS** usa o mecanismo compartilhado de links estáveis. A chave é da mesma família de credenciais das outras sobreposições; não se adiciona token por transmissão.

## Observabilidade e privacidade

- `overlay.likes_christmas_settings.saved`: `diagnostic`/`debug`, agregado por 2 s e com `suppressed_count`.
- `overlay.likes_christmas_settings.rejected`: `notice`/`warning`, código `INVALID_SETTINGS`.
- `overlay.likes_christmas_settings.failed`: `error`/`error`, código `LIKES_CHRISTMAS_SETTINGS_SAVE_FAILED`; detalhes limitados ao tipo da exceção.
- Curtidas individuais não geram logs técnicos. IDs, nomes, avatares e eventos de atividade são dados de transporte da sobreposição, nunca incluídos nos eventos de configuração.
- A fila em memória da neve retém somente os últimos cinco segundos; IDs de dedupe são limitados. Totais do ranking seguem a retenção existente da transmissão.

## Limitações

- A fonte mostra até dez posições configuráveis; o backend atual mantém e transmite as dez primeiras posições públicas do ranking.
- A janela de atividade recente da neve é efêmera e não sobrevive a reinício do Node. Os totais acumulados do ranking sobrevivem.
- A validação do fluxo completo depende de executar Node e Python com eventos de uma live ou dados sintéticos.
