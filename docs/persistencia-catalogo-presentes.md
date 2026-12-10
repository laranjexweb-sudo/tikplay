# Persistência do catálogo de presentes e ícones

## Situação

O catálogo sincronizado tem como fonte principal a tabela `gifts` em `node/data.db`. Os arquivos versionados `node/gift-tags.json` e `node/public/gift-image-map.json` ficam como sementes/fallback de instalação e não devem mais ser sobrescritos por operações de runtime. Cópias geradas para compatibilidade ficam em `TIKPLAY_DATA_DIR` (padrão: `node/data`, ignorado pelo Git).

Ícones baixados pelo sincronizador ficam em `TIKPLAY_GIFT_IMAGES_DIR` (padrão: `node/data/gift-images`). O Node serve primeiro essa pasta e mantém `node/public/gift-images` como fallback para instalações existentes. O banco guarda apenas o nome do arquivo (`icon_local`).

Palavra Secreta lê os dados de preço pelo catálogo SQLite, com fallback aos defaults versionados quando o banco ainda não tem presentes. Duelo usa a fachada do banco para imagem e valor, mantendo os endpoints e formatos atuais.

## Mapa de operação e observabilidade

- O sincronizador existente continua emitindo início/resultado no canal operacional do daemon; os eventos e mensagens existentes não mudam.
- Esta alteração não adiciona eventos, não registra nomes de presentes, URLs de ícones, conteúdo bruto ou credenciais e não cria novas emissões por item.
- A migração pontual imprime contagens de presentes/ícones; não registra payloads nem dados pessoais.

## Migração pontual na VPS

O diretório informado a `--legacy-dir` deve conter o backup anterior ao `git pull`, por exemplo `/root/tikplay-backup-gifts/`, com `gift-tags.json`, `gift-image-map.json` e `gift-images/`.

1. Faça um backup consistente do SQLite, preservando o WAL:

   ```bash
   cd /var/www/tikplay
   sqlite3 node/data.db ".backup '/root/tikplay-backup-gifts/data-before-gift-migration.db'"
   ```

2. Preserve as alterações locais do checkout em um stash com arquivos não rastreados. Não aplique nem descarte esse stash: os arquivos do backup serão importados pelo próximo passo.

   ```bash
   git stash push -u -m "backup do catálogo local antes da migração" -- node/gift-tags.json node/public/gift-image-map.json node/public/gift-images
   git pull origin main
   ```

3. Revise a prévia, que não grava dados:

   ```bash
   python3 python/migrate_gift_runtime_data.py --legacy-dir /root/tikplay-backup-gifts
   ```

4. Se as contagens estiverem corretas, aplique a importação idempotente:

   ```bash
   python3 python/migrate_gift_runtime_data.py --legacy-dir /root/tikplay-backup-gifts --apply
   ```

   O script adiciona ao SQLite apenas nomes ainda ausentes, preenche ícones sem substituir um `icon_local` já definido e copia imagens somente quando ainda não existem na pasta persistente. Ele não apaga nem modifica o backup.

5. Confirme que o usuário do processo Node consegue ler `node/data/gift-images`, reinicie o serviço e verifique seletor de presentes, imagens, Palavra Secreta e Duelo. Mantenha o backup e o stash até essa validação terminar.

Depois desse corte, sincronizações futuras escrevem no banco e em `node/data/gift-images`; não modificam JSONs nem imagens rastreados pelo Git. Não aplique o stash de volta ao checkout.

## Configuração opcional

- `TIKPLAY_DATA_DIR`: diretório durável para cópias legadas/temporárias; default `node/data`.
- `TIKPLAY_GIFT_IMAGES_DIR`: diretório durável dos ícones; default `TIKPLAY_DATA_DIR/gift-images`.

Se os dados forem colocados fora do checkout, configure as variáveis no `.env` do Node; o daemon Python herda o mesmo ambiente. Inclua ambos os diretórios e o SQLite nos backups operacionais.
