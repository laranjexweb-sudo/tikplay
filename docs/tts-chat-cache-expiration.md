# Expiração dos áudios de narração do chat

## Regra

- Narrações de chat novas são gravadas em `node/public/tts-audio/<tenant>/chat/`, isoladas de testes, charadas e Quiz.
- MP3 e WAV expiram após **1 hora desde o último uso do cache**. Cache hits atualizam o `mtime` para renovar essa janela.
- O daemon percorre as pastas a cada 10 minutos. A remoção efetiva pode ocorrer até 10 minutos após o prazo.
- A fila do painel continua descartando narrações com mais de 10 segundos; a retenção do arquivo é maior para cobrir carregamento e reprodução em andamento.
- Áudios já existentes na pasta compartilhada do tenant não são classificados nem apagados retroativamente. Não há informação de origem confiável para separar chat, teste, charada e Quiz.
- O cache isolado começa vazio após o deploy. Uma repetição de mensagem que só existia no cache compartilhado pode gerar uma nova síntese e cobrança na primeira ocorrência.

Apagar um cache pago significa que uma repetição futura do mesmo texto pode exigir nova chamada ao provedor e nova cobrança. A retenção curta é restrita ao cache do chat.

## Observabilidade

| Evento | Categoria/nível | Campos permitidos |
|---|---|---|
| `tts.chat_cache.expired` | `diagnostic`/`info` | arquivos e bytes removidos, prazo de retenção |
| `tts.chat_cache.cleanup_failed` | `error`/`error` | tipo da exceção, código estável; uma vez por sequência de falha |
| `tts.chat_cache.cleanup_recovered` | `diagnostic`/`info` | recuperação da limpeza após falha |

Os eventos são agregados por execução da limpeza. Não registram tenant, caminho, nome de arquivo, texto narrado, URL ou token.

## Verificação operacional

Confirmar em ambiente de staging: novas URLs de chat incluem `/chat/`; hit de cache renova o prazo; MP3 e WAV com idade superior a uma hora são removidos; arquivos recentes e arquivos em pastas irmãs permanecem. Após o deploy, verificar o resumo `tts.chat_cache.expired` e o tamanho do diretório por alguns dias.

Essa rotina roda no daemon Python; carregar a mudança em produção exige reiniciar esse processo. Planejar a janela para evitar desconectar uma live ativa.
