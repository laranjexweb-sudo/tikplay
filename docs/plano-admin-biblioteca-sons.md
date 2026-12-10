# Administração da Biblioteca de Sons

> Implementação local no working tree em **26/11/2026** para **Super Admin → Sons → Biblioteca de Sons → Gerenciar biblioteca**. Ainda requer carregar/reiniciar o servidor para ficar disponível no processo em execução.

## Objetivo

Permitir que o Super Admin cadastre e mantenha os sons compartilhados da plataforma sem editar código ou publicar deploy para cada alteração. Streamers poderão navegar por esse catálogo na aba **Sons**, filtrar por categoria, ouvir uma prévia e associar um item a um presente e slot normal/combo.

## Estado implementado

- A página de Super Admin está em `node/public/ui/admin-sound-library.js`, com estilos isolados em `node/public/ui/tikplay-admin-sound-library.css` e navegação em `node/public/admin.html`.
- O catálogo e os estados de publicação ficam em `sound_library_assets`, acessados pela fachada `node/db.js` e implementados em `node/db/sound-library.js`.
- A gestão está em `node/routes/admin-sound-library.js`; todas as rotas administrativas usam `auth.requireAdmin`.
- O endpoint `GET /api/sound-library` lista somente itens publicados e `POST /api/sound-alerts/library` exige um asset publicado.
- Upload aceita MP3 de até 8 MB/30 segundos, grava fora do banco em `node/data/sound-library/` e inicia como rascunho. Publicação exige licença identificada e confirmação de uso comercial.
- Os três assets legados preservam seus IDs; a entrega passa pela URL estável `/sound-library/:id/audio`. O endpoint também continua servindo itens arquivados para manter os vínculos existentes.
- A tela mostra estatísticas, busca, filtros, prévia, edição, publicação, arquivamento e consulta de configurações vinculadas antes de arquivar.
- A escolha do streamer é persistida como URL dentro de `tenant_gift_config.sound_alerts`, preservando o formato atual dos alertas.
- O SQLite armazena metadados e a chave do arquivo, sem áudio em BLOB.

## Localização no Super Admin

Adicionar navegação em **Sons → Biblioteca de Sons → Gerenciar biblioteca**, restrita ao papel `admin`/Super Admin.

A página deve ter:

1. **Resumo:** sons publicados, rascunhos/arquivados e tamanho total dos arquivos.
2. **Busca e filtros:** nome, categoria, status e formato.
3. **Lista/tabela:** nome, categoria, duração, tamanho, formato, status, data de atualização e ações.
4. **Ações por item:** prévia, editar, publicar/despublicar e arquivar. Exclusão física deve ser separada e protegida contra referências existentes.
5. **Formulário de cadastro/edição:** upload, nome, categoria, etiquetas, descrição curta, licença/origem, status de publicação e prévia do áudio.
6. **Feedback acessível:** estados de upload, validação, salvamento e erro via mensagem `role=status`; confirmar antes de arquivar/excluir.

Arquivos da UI devem seguir `AGENTS.md`: script clássico externo em `node/public/ui/admin-sound-library.js?v=...` e CSS em `node/public/ui/tikplay-admin-sound-library.css`. Evitar adicionar bloco grande a `admin.html`.

## Modelo de dados proposto

Criar uma tabela de domínio, por exemplo `sound_library_assets`, inicializada por migração aditiva no boot de `node/db.js` e acessada por `node/db/sound-library.js` com conexão injetada.

Campos sugeridos:

| Campo | Uso |
|---|---|
| `id` | Identificador estável do asset (UUID ou ID textual gerado no servidor) |
| `name` | Nome exibido ao streamer |
| `category` | Categoria principal para navegação |
| `tags_json` | Lista curta de etiquetas de busca |
| `description` | Descrição opcional, sem conteúdo executável |
| `storage_key` | Caminho relativo/identificador do arquivo, nunca caminho arbitrário do cliente |
| `public_url` | URL pública estável ou resolvida pelo servidor |
| `mime_type`, `extension`, `size_bytes`, `duration_ms` | Dados de entrega e validação |
| `checksum_sha256` | Identificar duplicatas e validar integridade |
| `license_name`, `license_url`, `source`, `commercial_use` | Proveniência e direito de redistribuição |
| `status` | `draft`, `published` ou `archived` |
| `created_by`, `updated_by` | Auditoria administrativa |
| `created_at`, `updated_at`, `published_at` | Histórico temporal |

Índices: unicidade de `id`, índice por `status/category`, e busca conforme o volume (iniciar com `LIKE` normalizado; avaliar FTS quando necessário). Categoria pode ser texto controlado inicialmente, com categorias válidas centralizadas em catálogo/configuração.

## Armazenamento de áudio

- Guardar uploads fora do SQLite, em diretório dedicado como `node/data/sound-library/` ou storage de objetos, sem misturar com `node/public/alert-audio/<tenant>/`.
- Preferir servir os áudios por rota de leitura que só resolva assets `published`, ou por diretório público estritamente dedicado e mapeado. Nunca usar caminho/URL enviado livremente pelo painel.
- O arquivo recebido deve ser escrito primeiro em temporário; após validar e persistir metadados, mover atomicamente para a chave final.
- Ao substituir um arquivo, manter o antigo até o novo estar validado e o registro atualizado. Limpar temporários/orfãos com rotina segura.
- Para os três arquivos já usados pelo piloto, cadastrar inicialmente os mesmos IDs/URLs como registros sem copiar os arquivos; validar referência, duração e licença antes de publicar. Depois, se necessário, migrar para storage dedicado preservando os mesmos IDs e URLs compatíveis.

## Rotas e responsabilidades

Criar `node/routes/admin-sound-library.js` para as operações administrativas e registrá-lo em `node/server.js` somente como módulo de composição. A persistência fica em `node/db/sound-library.js`; validações/armazenamento ficam em `node/lib/sound-library.js` ou colaborador coeso.

Rotas candidatas:

- `GET /api/admin/sound-library`: listar com busca, filtros e paginação.
- `POST /api/admin/sound-library`: criar rascunho e carregar arquivo.
- `PUT /api/admin/sound-library/:id`: editar nome, categoria, tags, licença e metadados permitidos.
- `POST /api/admin/sound-library/:id/audio`: substituir arquivo mantendo ID estável.
- `POST /api/admin/sound-library/:id/publish`: publicar após validações completas.
- `POST /api/admin/sound-library/:id/archive`: retirar do catálogo de seleção sem apagar vínculos já gravados.
- `DELETE /api/admin/sound-library/:id`: opcional, apenas quando não houver referências ativas ou após política explícita de substituição; o padrão deve ser arquivar.
- `GET /api/sound-library`: manter para streamers autenticados, retornando somente itens publicados e os campos necessários ao seletor.
- `POST /api/sound-alerts/library`: manter seleção autenticada por `asset_id`; validar no servidor que o item está publicado.

Todos os endpoints administrativos exigem `auth.requireAdmin`. A listagem do streamer nunca deve expor rascunhos, arquivo original ou notas administrativas privadas.

## Regras de arquivo e segurança

- Usar lista positiva de formatos comprovadamente reproduzidos nos clientes suportados; preferir iniciar com MP3 e WAV/PCM somente se necessário.
- Validar assinatura real do arquivo, duração, tamanho e decodificação; não confiar em extensão ou MIME enviados pelo navegador.
- Definir limites operacionais antes do rollout (por exemplo, tamanho, duração e quantidade total), configuráveis sem alterar regras de autorização.
- Gerar nomes/chaves no servidor, aplicar contenção de caminho, impedir traversal e nunca aceitar uma URL externa arbitrária.
- Normalizar/recodificar formatos para saída compatível com navegadores, TikTok Live Studio e app Android, se o processo de validação indicar incompatibilidade.
- Não publicar automaticamente um upload: iniciar como `draft`; somente Super Admin pode publicar.
- Guardar licença e fonte como campos obrigatórios para publicação. Não publicar conteúdo com direitos de redistribuição comercial incertos.
- Limitar taxa/tamanho de requisições e registrar auditoria sem salvar conteúdo binário, credenciais ou URL assinada em logs.

## Referências de uso e estabilidade

O streamer persiste hoje URLs em `sound_alerts`. Para manter configurações sem migração na primeira etapa:

1. Cada asset publicado deve ter URL estável.
2. Arquivar não remove nem altera o arquivo apontado por configurações existentes.
3. Exclusão física só ocorre quando não houver referências, ou depois de uma migração explícita para outro asset.
4. Se o storage exigir URL versionada/temporária, migrar o vínculo para `asset_id` em etapa própria; não colocar URLs temporárias em `sound_alerts`.
5. Alterações de nome/categoria não mudam a identidade nem a URL do som.

Como melhoria posterior, migrar a configuração por tenant para guardar `asset_id` e `source` (`library`/`upload`) além da URL efetiva, preservando leitura de URLs legadas. Isso permite mostrar origem, descobrir referências e substituir assets com segurança sem interromper reprodução.

## Plano incremental remanescente

1. **Inventariar clientes:** confirmar reprodução de cada formato no painel, Live Studio e Android; identificar referências aos três assets atuais e documentação de licença.
2–5. **Persistência, API, gestão e upload:** implementados no working tree; falta validação funcional integrada e rollout.
6. **Integração com streamer:** compatibilidade de formato/API implementada; validar playback em navegador, Live Studio e Android após reiniciar.
7. **Limpeza e observabilidade:** eventos estruturados implementados; definir política de limpeza de temporários/orfãos e backup do diretório de uploads.
8. **Rollout:** ainda pendente. A VPS deve preservar `node/data/sound-library/` em backup e deploys.

## Mapa de observabilidade

| Ação/transição | Categoria / nível / evento | Código | Detalhes permitidos |
|---|---|---|---|
| Upload rejeitado por limite, formato ou arquivo inválido | `notice` / `warning` / `admin.sound_library.upload_rejected` | `AUDIO_SIZE_LIMIT`, `AUDIO_FORMAT_INVALID`, `AUDIO_DURATION_LIMIT`, `AUDIO_INVALID` | `actor_id`, código estável |
| Metadados inválidos ou publicação sem licença comercial confirmada | `notice` / `warning` / `admin.sound_library.metadata_rejected`, `admin.sound_library.publish_rejected` | `METADATA_INVALID`, `SOUND_LICENSE_REQUIRED` | `actor_id`, `asset_id` se existente, código estável |
| Rascunho criado | `diagnostic` / `info` / `admin.sound_library.created` | — | `actor_id`, `asset_id`, bytes e duração |
| Metadados editados ou áudio substituído | `diagnostic` / `info` / `admin.sound_library.updated`, `admin.sound_library.audio_replaced` | — | `actor_id`, `asset_id`, bytes e duração quando aplicável |
| Som publicado ou arquivado | `diagnostic` / `info` / `admin.sound_library.published`, `admin.sound_library.archived` | — | `actor_id`, `asset_id` |
| Criação/edição/substituição falhou | `error` / `error` / `admin.sound_library.create_failed`, `admin.sound_library.update_failed`, `admin.sound_library.audio_replace_failed` | `SOUND_CREATE_FAILED`, `SOUND_UPDATE_FAILED`, `AUDIO_REPLACE_FAILED` | `actor_id`, `asset_id` se existente, código estável |

Não registrar áudio, nome de arquivo original, caminho físico, URL de licença, texto livre do usuário ou conteúdo integral do formulário. Uploads rejeitados não são repetidos em log por arquivo; requisições devem continuar limitadas pelo tamanho e pelo limite de um arquivo por envio.

## Limitações conhecidas

- Os três sons legados aparecem como publicados para manter compatibilidade, mas sua licença não foi documentada automaticamente. Registrar a proveniência e revisar os direitos antes de qualquer redistribuição além do uso já existente.
- Validação local confirma estrutura de frames MP3, tamanho e duração; não substitui decodificação completa nem revisão de copyright.
- O armazenamento é local. Backups e deploys da VPS precisam preservar `node/data/sound-library/` junto com o banco.
- A verificação de vínculos existentes procura as URLs estáveis `/sound-library/:id/audio`; referências legadas diretas a `/corda-audio/*.mp3` permanecem funcionando pelas rotas de estáticos existentes.

## Critérios de aceite

- Somente Super Admin acessa e altera a gestão da biblioteca.
- Streamer só lista itens publicados e consegue filtrá-los por categoria e busca.
- Upload começa como rascunho; arquivo inválido ou sem proveniência não pode ser publicado.
- IDs e URLs dos três sons piloto mantêm compatibilidade com vínculos existentes.
- Editar metadados não altera playback; arquivar remove da seleção para novos vínculos sem quebrar vínculos existentes.
- Substituição de arquivo é atômica e recuperação mantém o asset anterior se qualquer etapa falhar.
- Assets publicados são reproduzíveis nos clientes suportados e têm licença auditável.
- Eventos administrativos seguem `docs/PADRAO_DE_LOGS.md` sem registrar áudio, URL completa ou dados sensíveis.
- Testes cobrem autorização, isolamento, busca/paginação, upload inválido, publicação, arquivamento, referências ativas, migração/seed e compatibilidade com alertas existentes.

## Decisões necessárias na implementação

- Diretório persistente local versus object storage; o deploy/backup da VPS deve preservar uploads e metadados.
- Formatos e limites definitivos depois de validar os clientes.
- Categorias iniciais e se categorias podem ser criadas pelo Super Admin ou somente escolhidas de lista controlada.
- Se a biblioteca pode conter trilhas longas ou somente efeitos curtos.
- Política de copyright e fluxo de revisão/aprovação antes da publicação.

## Referências internas

- `node/routes/gifts.js` — seleção de sons e alertas atuais.
- `node/lib/sound-library.js` — catálogo pequeno hardcoded do piloto.
- `node/db/games-state.js` — persistência atual de alertas por URL.
- `node/routes/admin-integrations.js` e `node/public/ui/admin-*.js` — exemplos de gestão Super Admin modular.
- `docs/biblioteca-sons-alertas-presentes.md` — experiência da biblioteca do streamer.
- `AGENTS.md`, `REGRAS_DO_PROJETO.md`, `docs/PADRAO_DE_LOGS.md` — governança, arquitetura e logs.
