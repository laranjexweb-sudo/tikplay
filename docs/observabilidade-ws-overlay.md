# Observabilidade do WebSocket da tela do jogo

## Escopo

Instrumentar somente clientes autenticados do endpoint `/browser`, usado pela tela do jogo/OBS. O painel `/logs` continua independente. A instrumentação identifica transições da conexão e a atividade de entrega, sem alterar o protocolo ou o fluxo de jogo.

## Mapa de eventos

| Evento | Categoria / nível | Quando | Campos permitidos |
| --- | --- | --- | --- |
| `overlay.ws.connected` | `connection` / `info` | O servidor autentica e registra a tela do jogo | `trace_id` da conexão, caminho fixo, duração inicial e contagem inicial |
| `overlay.ws.error` | `connection` / `warning` | O socket emite erro | tipo da exceção, último tipo de evento e idade do último pong |
| `overlay.ws.disconnected` | `connection` / `info` ou `warning` | O socket fecha normalmente ou de forma inesperada | código de fechamento, indicação booleana de motivo presente, duração e atividade agregada |
| `overlay.ws.heartbeat_terminated` | `connection` / `warning` | O heartbeat do servidor não recebeu pong e encerrou o socket | código de fechamento, idade do último pong/evento, último tipo de evento e total de broadcasts |

Os eventos estruturados são enviados ao stdout/stderr operacional e ao histórico autenticado do tenant pelo mecanismo existente de logs. Cada transição é registrada uma vez; não há evento por mensagem ou por ping/pong.

## Privacidade e volume

- Nunca registrar token, query string, IP, usuário, Room ID, conteúdo de jogo, payload, motivo bruto do close ou comentário.
- `connection_id` é aleatório por socket e usado como `trace_id` para correlacionar conectar, erro e fechar.
- `last_event_type` contém somente `type` do evento entregue, com limite de 64 caracteres. O conteúdo da mensagem não é guardado.
- `outbound_broadcasts` é uma contagem acumulada por conexão; ping/pong não gera log.
- Uma ocorrência por transição do socket é necessária para correlacionar quedas e reconexões. Caso a conexão passe a oscilar em alta frequência, aplicar agregação por tenant antes de aumentar o volume do histórico.

## Limitações

O servidor observa o último evento que tentou entregar via broadcast e o heartbeat de protocolo; isso não prova que o JavaScript da página processou ou desenhou o evento. O heartbeat ausente não identifica por si só se a causa foi CEF/OBS, processo do navegador, rede ou host. Um watchdog executado dentro da página não consegue agir enquanto o próprio processo CEF estiver congelado.

## Validação operacional

Depois de carregar a versão atualizada, abrir uma tela do jogo deve gerar `overlay.ws.connected` no histórico do tenant e no log operacional. Desconectar normalmente deve gerar `overlay.ws.disconnected`. Uma falha induzida de heartbeat deve gerar `overlay.ws.heartbeat_terminated` com `termination=heartbeat_timeout`, duração da conexão, última atividade e código do close, sem payload sensível. Esta alteração no working tree, sozinha, não comprova que o processo em execução já está usando os eventos.
