# Biblioteca de sons para alertas de presentes

> Proposta de implementação futura. O objetivo é permitir ao streamer escolher entre sons da biblioteca TikPlay ou enviar um áudio próprio para cada presente.

> **Status 2026-11-26:** primeiro piloto implementado localmente. O catálogo inicial reutiliza três efeitos já existentes em `node/public/corda-audio/` (Vitória, Movimento e Tensão). A seleção grava a URL no formato legado de `sound_alerts`; não há migração de banco. A curadoria/licença desses assets ainda deve ser confirmada antes da publicação em produção.

> **Gestão atual do catálogo:** nesta versão os metadados ficam definidos em `node/lib/sound-library.js`; adicionar um som requer publicar o arquivo e atualizar esse catálogo. Não há formulário de gestão no Super Admin ainda. Uma etapa posterior deve criar gestão autenticada para upload, edição de nome/categoria/etiquetas, publicação/arquivamento e registro da licença.

## Objetivo de produto

Na aba **Sons**, cada presente deve poder receber um áudio para evento normal e outro para combo. O streamer escolhe um som existente na biblioteca TikPlay ou envia um arquivo próprio. Deve poder ouvir uma prévia, substituir a seleção e removê-la sem afetar outros presentes ou contas.

## Estado atual

- Alertas por presente já existem em `node/routes/gifts.js`, nas rotas autenticadas `GET/POST/DELETE /api/sound-alerts`.
- O mapeamento por conta é persistido em `tenant_gift_config.sound_alerts`, consultado por `node/db/games-state.js` e exposto pela fachada `node/db.js`.
- O painel em `node/public/control-panel.html` permite upload de áudio próprio, seleção do presente e configuração dos slots normal/combo.
- Upload atual limita o arquivo a 8 MiB e aceita extensões `mp3`, `wav`, `ogg`, `m4a`, `aac`, `flac`, `webm`, `mp4` e `opus`; os arquivos são salvos sob `node/public/alert-audio/<tenant>/`.
- A forma atual de persistência guarda URLs por presente/slot. Ela não representa explicitamente se o som veio da biblioteca ou de upload próprio.

## Experiência desejada

1. Streamer escolhe um presente já existente ou pesquisa no catálogo.
2. Para **Áudio normal** ou **Áudio de combo**, escolhe uma das ações: **Biblioteca TikPlay** ou **Enviar meu áudio**.
3. A biblioteca oferece busca, categorias, etiquetas e botão de prévia; por exemplo: celebração, épico, engraçado, fofo, suspense, curto e efeitos sem fala.
4. O streamer ouve a prévia e confirma a atribuição ao slot.
5. O painel mostra o nome do som escolhido, duração e origem (biblioteca ou arquivo próprio), com ações de prévia, substituir e remover.
6. Na chegada do presente, o fluxo atual de alerta toca o áudio configurado. Não deve alterar lógica de combo, matching ID/nome do presente ou distribuição dos eventos.

## Arquitetura sugerida

### Catálogo da biblioteca

- Manter um catálogo de metadados separado dos arquivos binários: ID estável, nome amigável, categoria, etiquetas, caminho interno, duração, formato, tamanho e status publicado.
- Começar com um catálogo versionado no repositório e assets próprios/licenciados para redistribuição. Se a biblioteca crescer ou exigir administração sem deploy, migrar o catálogo para persistência de domínio.
- Servir os arquivos da biblioteca por caminho estável e somente leitura. O cliente não deve poder escolher caminhos arbitrários do servidor.
- Não usar sons de terceiros sem licença comercial/redistribuição compatível. Guardar origem e licença de cada asset e remover do catálogo os sons cuja permissão não cubra o uso na plataforma.

### Configuração por conta

- Reutilizar os endpoints autenticados existentes ou criar módulo de domínio dedicado se a API ganhar complexidade; não ampliar `node/server.js` inline.
- A seleção de um item da biblioteca envia seu ID estável, não URL ou caminho arbitrário.
- Upload próprio continua isolado por tenant, substitui somente o slot escolhido e tem ação de exclusão que apaga o arquivo após validar a propriedade.
- Preservar leitura de registros legados, nos quais `normal` e `combo` são strings URL. Planejar uma forma aditiva/versionada para guardar origem e ID do asset sem quebrar os consumidores atuais; não trocar o formato sem inventariar `gift_event`, PWA/Android e demais clientes.
- Se a serialização atual precisar ser ampliada, manter `normal`/`combo` como URL efetiva compatível e adicionar metadados (`source`, `asset_id`, nome) de forma versionada, ou introduzir uma estrutura nova com leitor compatível e migração idempotente.
- O endpoint de listagem autenticado retorna o catálogo filtrado para itens publicados e elegíveis. A atribuição por tenant permanece privada; tocar o áudio usa a URL pública existente ou um caminho de biblioteca permitido.

### Frontend

- Implementar a interface em script clássico externo `node/public/ui/panel-sound-library.js?v=...`, conforme `AGENTS.md`; CSS em `node/public/ui/tikplay-sound-library.css`.
- Preservar os IDs e handlers atuais enquanto a aba existente for consumidora.
- Prévia deve parar o som anterior ao trocar, liberar áudio pela ação explícita do usuário e mostrar erro se o formato ou reprodução falhar.
- Upload próprio e seleção da biblioteca devem atualizar somente o slot escolhido e manter a seleção atual em caso de falha.

### Persistência e limpeza

- `node/db.js` continua sendo o owner de conexão/DDL e fachada; novas queries ficam em `node/db/<dominio>.js` com `db` injetado.
- Definir a propriedade do arquivo antes de permitir remoção; um usuário nunca pode sobrescrever ou apagar arquivos de outro tenant nem assets compartilhados da biblioteca.
- Planejar limpeza de órfãos quando um upload for substituído ou removido, respeitando referências compartilhadas e operações em falha. Não apagar um arquivo antes de confirmar que o novo vínculo foi persistido.
- Definir quota por conta, quantidade máxima de arquivos, duração e tamanho de upload. A cota deve contar somente arquivos próprios, não sons compartilhados da biblioteca.

## Segurança e validação de upload

- Não confiar na extensão nem no `Content-Type` enviado pelo navegador. Validar assinatura/conteúdo real do arquivo e aceitar apenas formatos de áudio suportados pelos clientes alvo.
- Definir limites de tamanho e duração; rejeitar vídeo/container ou áudio malformado. Se necessário, normalizar formatos aceitos para um conjunto de saída compatível, documentando consumo e qualidade.
- Gerar nome de arquivo opaco no servidor. Usar path containment, impedir traversal e proteger endpoints com autenticação e limite de requisições.
- Servir áudio com MIME correto, `X-Content-Type-Options: nosniff` e política de cache adequada. Não permitir HTML/SVG ou conteúdo ativo na área de áudio.
- Confirmar comportamento no painel web, TikTok Live Studio e app Android; codec disponível em um navegador pode não tocar nos demais.

## Plano de entrega incremental

1. **Inventário e contratos:** rastrear todos os leitores de `sound_alerts`, eventos e formatos suportados em web/PWA/Android. Definir o formato compatível de metadados.
2. **Biblioteca pequena:** adicionar catálogo inicial com poucos efeitos licenciados, prévias e endpoint só de leitura.
3. **Seleção para um slot:** adicionar operação autenticada que vincula um asset pelo ID a um presente/slot; manter upload existente funcionando.
4. **UI piloto:** integrar seletor de biblioteca à aba Sons e validar troca, remoção, prévia, normal e combo.
5. **Uploads próprios:** reforçar validação por conteúdo, limites, quotas e ciclo de substituição/exclusão; preservar arquivos já enviados.
6. **Rollout:** validar com tenants locais de teste, depois produção por etapas; medir falhas de reprodução sem registrar conteúdo privado ou URLs completas.

## Critérios de aceite

- Streamer consegue escolher qualquer som publicado para áudio normal ou combo sem upload.
- Streamer consegue continuar enviando seu próprio arquivo como hoje.
- Prévia funciona antes de salvar e é interrompida ao escolher outro som.
- Um upload substituído só é removido depois da persistência bem-sucedida e somente se não houver referência válida.
- Contas não veem nem removem arquivos próprios de outras contas; não conseguem alterar sons da biblioteca.
- Presente, combo e formatos antigos continuam funcionando; arquivos existentes não somem após deploy ou migração.
- Configuração persiste após restart e sincroniza com o painel conectado.
- Sons da biblioteca têm licença registrada e compatível com redistribuição comercial.
- Testes cobrem isolamento por tenant, seleção de asset inválido, upload malformado/limite, migração legada, substituição, exclusão e reprodução em cada cliente suportado.

## Decisões pendentes

- Categorias e quantidade inicial de sons.
- Se a biblioteca será curada por deploy ou gerenciada pelo Super Admin.
- Formatos e duração máximos, quota por streamer e necessidade de normalização.
- Possibilidade de o streamer usar um som próprio nos três canais: painel web, Live Studio e app Android.
- Se a UI permitirá gravar/recortar áudio no navegador ou somente enviar arquivo (recomendação inicial: somente upload).
- Licenças/origem dos assets iniciais e política para remoção de sons publicados.

## Referências internas

- `docs/plano-admin-biblioteca-sons.md` — plano da gestão da biblioteca pelo Super Admin.
- `node/routes/gifts.js` — endpoints existentes e upload de alertas.
- `node/db/games-state.js` — persistência atual de `sound_alerts`.
- `node/public/control-panel.html` — interface atual de upload e configuração.
- `docs/action-sound-alerts.md` — alertas por ação e fluxo de reprodução.
- `docs/app-android-sons.md` e `docs/pwa-sons-mobile.md` — clientes adicionais de áudio.
- `AGENTS.md`, `REGRAS_DO_PROJETO.md` e `docs/PADRAO_DE_LOGS.md` — governança e observabilidade.
