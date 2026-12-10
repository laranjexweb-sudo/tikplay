# Links públicos estáveis para sobreposições

## Estado da implementação

Implementado em 27/11/2026. Cada conta recebe uma credencial pública estável e URLs canônicas independentes para as seis fontes: ranking de curtidas V2/V3, curtidas flutuantes, ranking de presentes V3/V4 e subida de nível. Copiar o link, trocar de live, salvar layout ou atualizar a aplicação não gera outra URL.

## Persistência e segurança

- `node/db.js` mantém a tabela `overlay_public_credentials`; `node/db/public-overlays.js` fornece as queries pela fachada.
- A chave aleatória de 256 bits é validada por SHA-256 e cifrada em AES-256-GCM para que o painel possa reapresentar os mesmos links. A chave de cifragem vem de `OVERLAY_LINK_ENCRYPTION_SECRET` e, se ausente, de `JWT_SECRET`. Mantenha esse segredo estável entre deploys e backups; alterá-lo invalida a cifragem salva e exige emitir novos links.
- O canal `/overlay-browser` autentica a chave e conecta cada fonte à conta e ao tipo de overlay indicados. O `broadcastOverlayEvent` envia apenas campos públicos permitidos para aquela família. A credencial não pode autenticar `/browser` nem receber mensagens privadas do painel/jogos.
- `/api/public-overlays/:overlayId/snapshot` entrega somente layout e dados necessários à fonte identificada. Rankings omitem IDs da plataforma; estado de palavra, charadas, logs, configurações de tenant e narração nunca são publicados por esse canal.
- `POST /api/overlay-links/rotate` troca a credencial, revoga os links anteriores e fecha conexões abertas. É uma ação explícita do streamer. Não registre chaves, URLs completas ou query strings.

## Migração dos links já instalados

Os JWTs antigos continuam aceitos pelo `/browser` e pelos endpoints autenticados; a implementação não apaga nem altera as fontes em OBS/Live Studio. No painel, o aviso de migração explica que cada fonte deve ser substituída uma vez pelo link permanente correspondente e fica visível até o streamer confirmar. O botão de renovação avisa que revogará todas as fontes permanentes anteriores da conta.

Para migrar: abra **Sobreposições**, copie o link permanente no cartão de cada fonte já usada, edite a fonte existente no OBS/Live Studio, substitua o endereço e confirme no painel após concluir. Não é necessário trocar os links novamente quando a live mudar ou o layout for ajustado.

## Eventos públicos permitidos

| Fonte | Snapshot/configuração | Eventos pelo WebSocket |
|---|---|---|
| Curtidas V2/V3 | ranking atual e layout da versão | `likes_ranking`, `likes_overlay_layout` da versão |
| Curtidas flutuantes | layout V3 | `likes_activity` reduzido a usuário, apelido, avatar e contagem |
| Presentes V3/V4 | ranking da sala atual e layout correspondente | `status`, `gift_event` reduzido e evento de layout correspondente |
| Subida de nível | layout | `level_up` apenas para `gifter`/`fanclub`, com níveis e identidade pública mínima |

Mensagens não listadas são descartadas antes de chegar às fontes permanentes. Os clientes legados seguem no canal geral conforme o contrato anterior durante a transição.

## Operação e limites

- Backup/restore deve incluir `overlay_public_credentials` e o segredo de cifragem configurado.
- Se `JWT_SECRET` ou `OVERLAY_LINK_ENCRYPTION_SECRET` mudar, preserve a chave anterior para decifrar os links existentes ou use a renovação autenticada para revogá-los e emitir outros.
- A desativação da conta impede novos snapshots e handshakes. Uma conexão WebSocket já aberta é encerrada pelo ciclo normal do navegador/rede ou pela renovação explícita da chave.
- Antes de remover suporte a links JWT, medir o uso legado e comunicar os usuários; os tokens antigos podem ter validade de até 365 dias.

## Arquivos principais

- API e handshake: `node/routes/public-overlays.js`
- Cifra, hash e filtro de eventos: `node/lib/public-overlays.js`
- Persistência: `node/db/public-overlays.js` e DDL em `node/db.js`
- Broadcast restrito: `node/lib/ws.js`
- Adaptadores de fonte: `node/public/overlays/{likes,gifts,presenter-level}/`
- Emissão de links e aviso: `node/public/ui/panel-reports-overlays.js` e `node/public/control-panel.html`
