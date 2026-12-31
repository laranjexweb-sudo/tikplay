# Galeria de Presentes — Órbita

## Fonte e limite de validação

A captura usa `GiftPanelUpdateEvent` recebido pela conexão TikTokLive já mantida pelo daemon. O evento expõe `gallery_data.progress`, `period` e `end_time_in_ms`. Cada item de `progress` expõe `goal_count` e `current_sponsor_id`. A lista de chaves do mapa é usada como catálogo da galeria, sem completar a lista com o catálogo geral de presentes.

O protocolo não fornece uma descrição textual estável desses campos na documentação da biblioteca. A implementação interpreta `current_sponsor_id > 0` como presente iluminado e identifica a autoria somente quando esse ID coincide com um usuário que enviou o mesmo presente na mesma sala nos dois minutos anteriores. A autoria correspondente é salva junto ao estado atual do presente para continuar visível após reconexão da sobreposição ou reinício do serviço. Sem essa correspondência, o presente aparece como iluminado com identificação genérica, sem atribuir um nome ou uma foto por suposição. Essa interpretação precisa ser conferida contra a interface oficial do TikTok em uma live real antes de anunciar a integração como validada.

Não foi feita consulta de REST adicional nem se inventou endpoint de sincronização. A atualização é conduzida pelos eventos da conexão existente. O botão do painel atualiza o estado que o TikPlay já recebeu e informa que uma nova observação depende do próximo evento, porque a biblioteca instalada não oferece consulta sob demanda da galeria.

## Mapa de eventos e observabilidade

| Etapa | Evento interno | Categoria/nível | Correlação | Dados permitidos | Volume |
|---|---|---|---|---|---|
| TikTok envia atualização | `gift_gallery_update` | sem log por evento | `trace_id` aleatório por mensagem | IDs técnicos de presente, ciclo e sala | somente atualizações de galeria |
| Estado do tenant muda | `gift_gallery_state` | `game` / resumo | mesmo `trace_id` | contagens, ciclo e sala | difusão apenas se estado mudar |
| Presente muda para iluminado | `gift_gallery_illuminated` | `game` / resumo de estado | `trace_id` + ID de evento efêmero | ID do presente e participante apenas no canal privado do overlay autorizado | uma vez por transição confirmada |
| Estado não pode ser obtido | status da rota/painel | `diagnostic` / `warning` apenas em erro de integração | `trace_id` | tipo de erro e idade da última observação | sem log por presente; resumo limitado a 1 por minuto por tenant |

Não registrar payload bruto, cookie, token, avatar, nome de usuário ou comentário em logs. A autoria só é enviada à sobreposição pública do próprio tenant após correspondência exata do ID de patrocinador. Estado e configurações são isolados por tenant. O estado persistido contém a lista atual da galeria e seus estados, incluindo nome e foto correspondentes ao patrocinador. Também mantém até 500 associações de identidade por `gift_id` e `sponsor_id`, vinculadas à sala e ao identificador de ciclo da galeria. Essa associação não guarda mensagens nem histórico de conteúdo da live. O histórico interno não é enviado a snapshots públicos.

## Ciclo e repetição

O ciclo vem de `period` e `end_time_in_ms` do evento. Estado inicial, troca de ciclo, troca de sala e atualização da página não disparam comemoração. Uma comemoração só é gerada na transição pendente → iluminado no mesmo ciclo e sala. Eventos idênticos subsequentes não mudam o estado nem repetem a animação.

## Nomes em português

O painel e as sobreposições usam o mesmo campo persistido `gifts.name_pt`, com o mapa revisado em `node/public/ui/gift-name-pt.js` como primeira fonte. `python/sync_gifts.py` preserva traduções já cadastradas e, para presentes ativos ainda sem nome em português, pode completar o catálogo em lotes pelo OpenRouter (`openai/gpt-4o-mini`). A resposta é validada por ID e salva em `name_pt`; falhas permanecem pendentes para uma execução posterior. Essa etapa usa a API configurada no projeto e pode gerar custo. O comando `python sync_gifts.py --translate-missing` traduz apenas o catálogo local, sem buscar novamente dados do TikTok nem baixar imagens.

Na Galeria Órbita, nomes maiores que o espaço disponível rolam horizontalmente em ciclo contínuo. Nomes que cabem ficam estáticos; o cartão mantém o nome completo no atributo de acessibilidade/tooltip e o contador de diamantes não entra na animação.

## Temas e troca de sessão

O tema visual é uma preferência por streamer, salva em `gift_gallery_state.settings_json` e difundida pelo evento `gift_gallery_settings`. `orbita` continua como padrão. `geek_hud` e `geek_arcade` são apresentações adicionais do mesmo estado e link público. A arte real dos presentes permanece sem pixelização, pois o catálogo mistura renderizações com resoluções e detalhes diferentes. O Arcade usa bordas e adornos pixelados. A seleção é validada por allowlist no backend.

O ciclo é identificado pelo par `period:end_time_in_ms` emitido em `GalleryData`. A documentação TikTokLive enumera esses campos, mas não define formalmente a semântica deles; por isso o TikPlay os usa como assinatura de ciclo e não presume um horário de virada. Ao iniciar uma sala diferente, o estado visual e as associações anteriores são descartados. Quando o daemon confirma uma nova live na mesma sala, o progresso visual é zerado e as associações ficam disponíveis apenas se a primeira atualização trouxer a mesma assinatura de ciclo. Assim, a virada semanal indicada por um ciclo novo não herda nomes da semana anterior. Reconexão para a mesma sala e mesmo ciclo preserva nomes quando o evento não inclui o perfil do patrocinador.

### Mapa de observabilidade para troca de conta/live

| Etapa | Evento/categoria/nível | Correlação e campos permitidos | Volume |
|---|---|---|---|
| Listener da biblioteca inicializado | `gift_gallery.connector.ready` / `diagnostic` / `info` | `listener_available`; sem nome de conta | Uma vez por handler |
| Atualizações observadas no daemon | `gift_gallery.connector.summary` / `diagnostic` / `debug` | `trace_id` aleatório, room ID, totais de eventos encaminhados/vazios/incompatíveis e resultado final | Primeiro evento e resumo máximo a cada 30s |
| Snapshot rejeitado pelo Node | `gift_gallery.update.rejected` / `diagnostic` / `warning` | `trace_id`, motivo fixo, room IDs e quantidade de presentes | Máximo 1 por tenant a cada 30s, com `suppressed_count` |
| Troca de sala/live limpa o estado | `gift_gallery.live.reset` / `game` / `info` | causa e IDs técnicos da sala | Uma vez por troca confirmada |
| Snapshot aplicado | `gift_gallery.state.updated` / `game` / `info` | room/cycle e contagens | Resumo atual limitado a 30s |

Não registrar nome de usuário, avatar, comentário, payload bruto, token ou cookie nos diagnósticos da galeria. Se o listener estiver disponível, mas nenhum evento chegar do TikTok, o painel permanecerá em “Sincronizando” depois da limpeza. Isso distingue a ausência de atualização do conector de uma atualização recebida e rejeitada por sala.

## Testes

Os testes cobrem normalização do evento, estado inicial vazio/parcial/completo, ciclo e sala, presente desconhecido, autor sem correspondência, deduplicação, tenant separado, reconexão do overlay e ausência de logs por evento sem mudança. A validação final do significado dos campos exige uma live real e comparação com a galeria oficial do TikTok.

## Formato compacto

`display_mode` seleciona `normal` ou `compact` nas mesmas configurações, rota de atualização e URL pública. O modo normal continua sendo o padrão para contas existentes. O compacto mantém a mesma captura TikTok, snapshot, estado e fila de comemorações, percorrendo os presentes pendentes e já iluminados para mostrar a autoria persistida quando disponível. O modo normal também mantém presentes iluminados nas páginas da galeria, com uma identificação discreta. `compact_rotation_seconds` controla o intervalo, entre 2 e 30 segundos; `compact_scale` reduz o quadro entre 50% e 100% do espaço quadrado disponível; `compact_show_remaining` / `compact_show_progress` controlam a legenda curta e a barra. Os três temas existentes têm estilos compactos próprios. O modo compacto usa as durações e o controle de partículas de comemoração já existentes.
