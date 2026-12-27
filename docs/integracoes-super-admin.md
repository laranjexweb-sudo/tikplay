# UX de Integrações — Super Admin

## Escopo

A seção `#adminRules` organiza os serviços externos, credenciais, catálogo de vozes e sincronização global de presentes. A alteração é de interface: os mesmos endpoints e handlers continuam responsáveis por testes, configuração, autosave das vozes e sincronização. Pacotes e créditos continuam na seção própria.

## Contratos preservados

- OpenRouter: `GET/PUT /api/admin/integrations`, `PUT /api/admin/integrations/openrouter` e `POST /api/admin/integrations/openrouter/test`.
- ElevenLabs: `GET/PUT /api/admin/integrations/elevenlabs` e `POST /api/admin/integrations/elevenlabs/test`.
- Mercado Pago: estado, salvamento e teste nas rotas `/api/admin/integrations` e `/api/admin/integrations/mercadopago`.
- Euler Stream (assinatura do TikTokLive): `GET /api/admin/integrations` e `PUT /api/admin/integrations/eulerstream`; a chave global é aplicada ao daemon Python para clientes TikTokLive construídos depois da alteração.
- Vozes: `GET/PUT /api/admin/tts/additional-models`; campos de voz e tarifa permanecem no DOM mesmo quando a busca apenas oculta linhas.
- Presentes: `GET /api/gifts?all=1` e `POST /api/gifts/sync`.

As credenciais continuam sendo inputs `password`; a interface apresenta exclusivamente as máscaras devolvidas pelo backend. A edição usa `<details>` fechado por padrão. O estado “Conectado” representa credencial configurada; resultado de teste é exibido em área própria e não troca o estado salvo. Data e resultado do teste ficam somente em memória enquanto a tela está aberta; nenhum segredo é persistido pelo frontend.

Euler Stream é um provedor de assinatura usado por TikTokLive, não uma credencial do TikTok. A API key é guardada, por padrão, em `node/data/integrations/eulerstream-signing.json` pelo armazenamento privado existente (`0600` em POSIX). `INTEGRATIONS_CONFIG_DIR` pode redirecionar esse diretório. A chave nunca é retornada sem máscara e nunca é incluída em logs. Salvar ou remover envia uma atualização interna ao processo Python, sem interromper conexões já ativas. Como TikTokLive lê `SIGN_API_KEY` ao construir o cliente, novas tentativas e novas sessões usam o valor atualizado. Caso o daemon esteja indisponível, o processo recebe o valor do ambiente ao iniciar novamente. O estado configurado não significa que o provedor validou a chave; a validação efetiva ocorre quando TikTokLive solicita uma assinatura.

### Mapa de observabilidade — chave de assinatura TikTokLive

| Etapa | Evento | Categoria / nível | Correlação e dados permitidos |
|---|---|---|---|
| Super Admin salva/remove | `integrations.eulerstream.signing_key.saved` | `connection` / `info` | `trace_id`, `actor_id`, operação, `key_configured`, `daemon_command_sent`. |
| Falha ao persistir | `integrations.eulerstream.signing_key.save_failed` | `error` / `error` | `trace_id`, `actor_id`, `CONFIG_SAVE_FAILED`. |
| Daemon aplica a alteração | `connection.tiktok_signing_config.applied` | `connection` / `info` | Mesmo `trace_id`, `key_configured`; sem o valor da chave. |
| Comando inválido | `connection.tiktok_signing_config.rejected` | `notice` / `warning` | `trace_id`, `SIGNING_KEY_INVALID`; sem o valor recebido. |

Um evento é emitido somente para cada ação administrativa, sem log por requisição de assinatura e sem evento em consultas de estado. A correlação é um UUID criado no Node e propagado ao daemon. São proibidos a chave integral/parcial, cabeçalho `X-Api-Key`, URL assinada, payload do provedor e dados de sessão TikTok. Testes cobrem salvamento, remoção, máscara/ausência de segredo na resposta e nos logs, aplicação ao ambiente e à configuração padrão Python, além da validação de formato. Limitação conhecida: não há endpoint de teste dedicado, pois a confirmação real da chave depende da solicitação de assinatura feita na próxima conexão ou retry.

Filtros por fornecedor, modelo, idioma e estado, além da busca textual, ocultam visualmente as linhas sem removê-las. “Liberar filtradas” e “Bloquear filtradas” atuam sobre as linhas visíveis e invocam uma única vez o autosave existente; vozes indisponíveis não podem ser liberadas em massa. Os filtros e a busca são preservados quando o servidor confirma o autosave.

O status do catálogo de presentes apresenta última sincronização, contagem atual e resumo seguro do resultado da rotina. Os campos históricos `last_sync_result` podem estar em formato de representação de dicionário Python e não JSON; nesse caso, mostrar horário e contagem continua possível e o texto bruto não é interpretado como erro.

## Mapa de observabilidade

Essa mudança não cria ação operacional nova: apenas reorganiza controles existentes. Portanto, não adiciona categorias, níveis ou eventos persistidos, telemetria de navegador ou logs de segredo. As ações continuam produzindo exatamente os eventos/logs dos endpoints e serviços existentes. A confirmação visual de teste usa estado transitório em memória no navegador; erros são apresentados inline pela resposta existente, sem marcar a credencial salva como não configurada.

Dados permitidos na interface: estado configurado, origem de configuração, máscara parcial, nome da conta retornado pelo teste, horário/result do teste em memória, tarifa, estado de voz e contagens agregadas. Segredos completos, payloads de requisição e respostas brutas de fornecedores não são armazenados nem logados pela tela.

Validação: JavaScript embutido passa `node --check`; `node/tests/additional-voice-models.test.js` e `node/tests/admin-integrations.test.js` passam; inspeção do painel autenticado local confirmou estados, credenciais mascaradas, 53 vozes carregadas e catálogo com 767 presentes.
