# Persistência do catálogo de presentes e ícones

## Situação

O catálogo sincronizado tem como fonte principal a tabela `gifts` em `node/data.db`. Os arquivos versionados `node/gift-tags.json` e `node/public/gift-image-map.json` ficam como sementes/fallback de instalação e não devem mais ser sobrescritos por operações de runtime. Cópias geradas para compatibilidade ficam em `TIKPLAY_DATA_DIR` (padrão: `node/data`, ignorado pelo Git).

Ícones baixados pelo sincronizador ficam em um único diretório canônico `TIKPLAY_GIFT_IMAGES_DIR` (padrão: `node/data/gift-images`). O Node serve exclusivamente essa pasta; não existe fallback de runtime para `node/public/gift-images`. O banco guarda apenas o nome do arquivo (`icon_local`). Os arquivos versionados antigos são fontes de migração, não uma segunda biblioteca ativa.

Palavra Secreta lê os dados de preço pelo catálogo SQLite, com fallback aos defaults versionados quando o banco ainda não tem presentes. Duelo usa a fachada do banco para imagem e valor, mantendo os endpoints e formatos atuais.

## Mapa de operação e observabilidade

- O sincronizador existente continua emitindo início/resultado no canal operacional do daemon; os eventos e mensagens existentes não mudam.
- Esta alteração não adiciona eventos, não registra nomes de presentes, URLs de ícones, conteúdo bruto ou credenciais e não cria novas emissões por item.
- A migração pontual imprime contagens de presentes/ícones; não registra payloads nem dados pessoais.

## Migração pontual na VPS

O diretório informado a `--legacy-dir` deve conter o backup anterior ao `git pull`, por exemplo `/root/tikplay-backup-gifts/`, com `gift-tags.json`, `gift-image-map.json` e `gift-images/`. O migrador também considera `node/public/gift-images` do checkout atual e os arquivos já presentes no diretório canônico. Em conflitos de nome, preserva o arquivo que já está no destino canônico. Antes de acessar o banco ou copiar arquivos, o migrador carrega `node/.env` com `dotenv` e usa os mesmos caminhos absolutos que o servidor Node (`DB_PATH`, `TIKPLAY_DATA_DIR`, `TIKPLAY_GIFT_IMAGES_DIR`), evitando gravar em outro diretório por causa de configuração relativa.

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

3. Revise a prévia, que não grava dados. Confirme na saída que `Diretório de ícones ativo do Node` é o caminho esperado. Ela conta os ícones que serão consolidados das fontes para esse destino único e os registros de catálogo sem ícone válido:

   ```bash
   python3 python/migrate_gift_runtime_data.py --legacy-dir /root/tikplay-backup-gifts
   ```

4. Se as contagens estiverem corretas, aplique a importação idempotente:

   ```bash
   python3 python/migrate_gift_runtime_data.py --legacy-dir /root/tikplay-backup-gifts --apply
   ```

   O script adiciona ao SQLite apenas nomes ainda ausentes, corrige `icon_local` quando a referência não existe no destino canônico e copia imagens somente quando ainda não existem nessa pasta. A operação é idempotente e não apaga nem modifica as fontes.

5. Confirme que o usuário do processo Node consegue ler o diretório canônico impresso pelo migrador. Para os IDs que deram `404`, valide diretamente (substitua o caminho pelo `TIKPLAY_GIFT_IMAGES_DIR` ativo se ele não for o padrão):

   ```bash
   GIFT_DIR="/caminho/impresso/pelo/migrador"
   for id in 59881 10716 59511 6784 5612 231956 12355 17712 1374221 105795 6064 6788 13651 231955 1296800 5327 5827; do
     find "$GIFT_DIR" -maxdepth 1 -type f -name "$id.*" -print
   done
   ```

   Reinicie o Node e compare a resposta local com a pública:

   ```bash
   curl -I http://127.0.0.1:3100/gift-images/59881.webp
   curl -I https://tikplay.com.br/gift-images/59881.webp
   ```

   Ambas devem responder `200`. Depois teste as telas do painel, Palavra Secreta e Duelo. Mantenha o backup e o stash até essa validação terminar.

Depois desse corte, sincronizações futuras escrevem no banco e em `node/data/gift-images`; não modificam JSONs nem imagens rastreados pelo Git. Não aplique o stash de volta ao checkout. Quando a validação da VPS confirmar que o diretório canônico contém os ícones, uma alteração posterior pode remover os 1.308 arquivos históricos de `node/public/gift-images` do Git. Até essa confirmação, mantenha-os como material de recuperação/migração, sem servi-los pela aplicação.

## Configuração opcional

- `TIKPLAY_DATA_DIR`: diretório durável para cópias legadas/temporárias; default `node/data`.
- `TIKPLAY_GIFT_IMAGES_DIR`: diretório durável dos ícones; default `TIKPLAY_DATA_DIR/gift-images`.

Se os dados forem colocados fora do checkout, configure as variáveis no `.env` do Node; o daemon Python herda o mesmo ambiente. Inclua ambos os diretórios e o SQLite nos backups operacionais.
