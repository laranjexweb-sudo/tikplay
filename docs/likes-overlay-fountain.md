# Curtidas flutuantes — fonte Fountain

## Comportamento

- A animação mantém `will-change` e usa apenas movimento `translate3d` e opacidade; a sombra é um segundo path SVG, sem filtro por partícula.
- O DOM mantém no máximo 48 partículas ativas. Eventos acima desse limite descartam partículas novas até que outras terminem.
- O link posiciona `tk` antes de `room`, para que um parâmetro de cache acrescentado ao fim não altere o JWT.
- A fonte tenta primeiro o token recebido. Se o WebSocket fechar com código `1008` e o token tiver um sufixo após `?`, tenta uma única vez com o token limpo. Falha posterior não fica em loop.

## Status da prévia e observabilidade

O botão **Abrir sobreposição** adiciona `preview=1`; a janela envia estados ao painel por `postMessage` same-origin. O painel valida a origem e a referência da janela antes de atualizar o status.

| Estado | Exibição no painel | Dados enviados |
|---|---|---|
| `connecting` / `connected` | conectando / conectado | estado e versão `fountain` |
| `retrying` / `reconnecting` | nova tentativa / reconectando | estado e código fixo |
| `auth-failed` | autenticação falhou; gere link novo | estado e `OVERLAY_WS_AUTH_FAILED` |
| `closed` | prévia encerrada | estado |

Os estados são deduplicados enquanto não mudarem. Não são persistidos nem enviados ao servidor; JWT, URL e dados de atividade não passam pelo canal de status. Links copiados para OBS não reportam o estado à página do painel. Essa implementação não cria o evento de servidor `overlay.ws.auth_failed` nem altera a validação JWT do backend.

## Verificação manual sugerida

1. Abrir a prévia pelo painel e confirmar o estado conectado.
2. Testar uma URL cujo parâmetro `tk` tenha `?v=1` anexado e confirmar a tentativa com JWT limpo.
3. Simular JWT inválido e confirmar aviso no painel sem reconexões contínuas.
4. Emitir likes em rajada e verificar que o total de elementos `.fountain-particle` não passa de 48.
5. Conferir a aparência nos estilos `float`, `rise`, `pop` e `sway` e no modo `prefers-reduced-motion`.
