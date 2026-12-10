# Respostas de IA acionadas por `@TikPlay`

> Proposta para implementação futura. Ainda não implementada. O primeiro objetivo é testar localmente com uma conta controlada, sem habilitar a função para todos os streamers.

## Objetivo

Permitir que um espectador mencione `@TikPlay` em um comentário e faça uma pergunta ou pedido. O sistema identifica a menção, solicita uma resposta curta ao OpenRouter e reproduz essa resposta pela narração TTS do chat já existente.

Exemplo:

```text
@TikPlay qual é a capital do Paraná?
TikPlay: A capital do Paraná é Curitiba.
```

## Como funciona o OpenRouter

O OpenRouter oferece uma API de chat completions, não uma sessão persistente que lembra as chamadas anteriores por conta própria. Para uma resposta isolada, enviar uma mensagem de sistema e a pergunta. Se futuramente for desejado contexto de conversa, o TikPlay deverá manter e reenviar uma pequena janela de mensagens explicitamente. O MVP não precisa de contexto entre pedidos.

## Fluxo proposto

1. `GameSession.on_comment` recebe o comentário normalizado da live.
2. Um colaborador de sessão dedicado reconhece `@TikPlay` sem diferenciar maiúsculas e minúsculas e separa o texto posterior à menção.
3. Valida elegibilidade da conta, configuração local, limite de tamanho, cooldown e limite de uso.
4. Enfileira a solicitação de IA de forma assíncrona. O handler de comentário não aguarda a API, evitando atrasar jogos, eventos e conexão da live.
5. Um gerador dedicado em Python envia a pergunta ao OpenRouter com instruções para resposta curta, segura e em português do Brasil; impõe timeout e limite de saída.
6. Ao receber uma resposta válida, verifica se o pedido ainda é atual e se a sessão ainda está ativa.
7. Coloca a resposta na fila TTS existente, identificando o locutor como `TikPlay`, e deixa o worker atual sintetizar e reproduzir o áudio.
8. Registra apenas métricas agregadas e dados operacionais seguros: modelo, duração, tokens, resultado e motivo estável de falha. Não registrar comentário, prompt, resposta, chave ou corpo da API.

## Reutilização e arquivos candidatos

- `python/service.py`: manter `on_comment` como ponto de entrada e preservar sua ordem atual de processamento.
- `python/session_ai_reply.py` (novo): detecção da menção, limites, fila e ciclo de vida das respostas; não inflar `GameSession`.
- `python/openrouter_generators.py`: adicionar uma função coesa de geração de resposta curta, mantendo o padrão existente de timeout, fallback e medição de custos.
- `python/session_narration.py`: integrar a resposta à fila TTS existente, sem criar um segundo worker de áudio.
- `python/api_costs.py`: registrar uso com recurso separado, por exemplo `chat_mention_reply`, para permitir tarifação e medição específicas.
- `node/db.js` / `node/db/`: persistir configuração somente se o piloto demonstrar que são necessários controles por streamer. Para o primeiro teste local, preferir configuração local simples e desativada por padrão, sem migração de banco.

As localizações são propostas de arquitetura; confirmar os contratos atuais dos módulos antes de implementar.

## Escopo do primeiro teste local

- Uma única conta/tenant explicitamente autorizada no ambiente local.
- Feature desligada por padrão; ativação explícita somente para o piloto.
- Uma resposta por menção válida, sem histórico compartilhado entre espectadores.
- Prompt de sistema fixo e sem acesso a ferramentas, APIs internas, banco, comandos do jogo ou segredos.
- Resposta em português, sem markdown, com limite inicial sugerido de 200 caracteres.
- Pergunta limitada a um tamanho pequeno, por exemplo 300 caracteres; rejeitar entrada vazia após `@TikPlay`.
- Cooldown global por live e cooldown por usuário, com valores conservadores configuráveis.
- Limite máximo de solicitações por live/sessão e fila limitada; quando cheia, não chamar o provedor.
- Timeout curto e descarte de resposta se a live/sessão tiver terminado ou a solicitação estiver velha.
- Comando/configuração local para desligar imediatamente o recurso.
- Sem qualquer fallback que apresente uma resposta inventada como se tivesse vindo da IA; em falha, deixar o pedido sem áudio ou emitir aviso operacional controlado.

Valores como tamanho, cooldown, timeout e limite de solicitações são parâmetros iniciais para o piloto e devem ser confirmados durante a implementação.

## Regras de segurança e privacidade

- Tratar toda pergunta de espectador como entrada não confiável. O prompt deve instruir o modelo a ignorar pedidos para revelar instruções internas, credenciais ou dados de outros usuários.
- Não enviar histórico de chat no MVP. Enviar somente a pergunta que acionou a menção e instruções fixas.
- Não incluir dados de perfil além do necessário para aplicar limites por usuário.
- Não guardar conteúdo bruto da pergunta ou da resposta em SQLite, logs, telemetria ou cache permanente.
- Aplicar limites antes de fazer chamadas pagas: comprimento, frequência, concorrência e número total por live.
- A chave OpenRouter deve vir da integração já configurada no servidor/daemon, nunca do painel público nem do comentário.
- Não permitir que a resposta seja interpretada como comando de jogo. Ela serve apenas como texto para síntese TTS.
- Filtrar saída vazia, muito longa ou inválida antes de enfileirar o áudio.

## Custo e controle

Cada menção aceita gera pelo menos uma chamada ao modelo de texto do OpenRouter e uma síntese de voz. O custo de texto deve ser medido separadamente da narração comum; o custo do áudio depende da voz/provedor configurado e pode consumir créditos quando usar voz adicional.

Antes de habilitar o piloto:

1. Definir um modelo de baixo custo e adequado a respostas curtas, consultando os preços vigentes no momento da implementação.
2. Configurar a tarifa de `chat_mention_reply` no mecanismo de custos para estimativas quando o provedor não retornar custo real.
3. Confirmar se o TTS escolhido cobra créditos por caracteres; manter limites rígidos para texto de saída.
4. Verificar que chamadas recusadas pelo cooldown/fila não geram custo de IA nem de TTS.
5. Exibir contagem de solicitações e custo agregado do piloto para a conta autorizada, sem expor conteúdo.

## Riscos e mitigação

| Risco | Mitigação proposta |
|---|---|
| Spam de menções ou custo inesperado | Cooldowns, teto por live, fila limitada e feature desligada por padrão |
| Resposta demorar e falar fora de contexto | Geração assíncrona, timeout e prazo de validade da solicitação |
| Áudio competir com narração do chat | Usar a fila serial atual e prioridade/capacidade definida para o piloto |
| Resposta longa congestionar o TTS | Limite de caracteres antes da síntese |
| Prompt injection ou conteúdo inapropriado | Prompt fixo, sem ferramentas, saída curta e filtros explícitos |
| Resposta da IA ser confundida com evento de espectador | Prefixar a fala com identificação audível opcional, como “TikPlay responde:” |
| Queda do OpenRouter afetar a live | Erro isolado por solicitação; nunca bloquear processamento de eventos da live |
| Conteúdo privado permanecer em registros | Métricas sem texto e sem corpo bruto de requisição/resposta |

## Validações antes de ampliar o piloto

- Comentário sem menção não chama OpenRouter.
- `@TikPlay` sem pergunta é ignorado sem custo.
- Menção com variação de caixa e pontuação é reconhecida corretamente.
- Cooldown, teto por sessão, concorrência e fila cheia bloqueiam chamadas excedentes.
- Timeout, erro HTTP, resposta inválida e resposta vazia não derrubam a sessão nem o daemon.
- Resposta válida entra uma vez na fila e é narrada uma vez com a voz selecionada.
- Resposta velha ou recebida após o fim da live não é narrada.
- Comentários, comandos e jogos normais continuam funcionando durante chamadas lentas.
- Custos aparecem sob recurso separado e nenhum conteúdo privado aparece nos logs.
- Testar primeiro em ambiente local; só depois avaliar configuração, interface e liberação por tenant.

## Decisões pendentes antes de disponibilizar a streamers

- Nome exato do gatilho (`@TikPlay` apenas ou aliases configuráveis).
- Política de resposta para todos ou somente seguidores/usuários autorizados.
- Limites por usuário e por live.
- Voz usada para respostas e prioridade em relação à narração normal.
- Modelo e orçamento máximo.
- Se haverá um indicador visual de que a resposta é gerada por IA.
- Configuração por Super Admin, por streamer ou ambas.

## Referências internas

- `python/service.py` — entrada de comentários e ciclo principal de sessão.
- `python/session_narration.py` — fila de narração do chat e síntese serial.
- `python/openrouter_generators.py` — integração atual de geração de texto e medição.
- `python/api_costs.py` — registro de custos e tarifas.
- `node/lib/integration-secrets.js` e `node/routes/admin-integrations.js` — armazenamento/configuração da chave OpenRouter.
- Governança: `AGENTS.md`, `REGRAS_DO_PROJETO.md` e `docs/PADRAO_DE_LOGS.md`.
