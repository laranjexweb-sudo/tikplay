# TikCoins para vozes adicionais

## Regra comercial inicial

- O saldo é por streamer, inteiro e sem expiração mensal; o ledger é a fonte auditável.
- Cada modelo tem uma tarifa inteira de TikCoins por 150 caracteres falados. Uma síntese cobra `max(1, ceil(caracteres × tarifa / 150))`; a cobrança é arredondada para cima em cada mensagem, não fracionada entre mensagens. A hashtag de emoção não conta; texto limpo falado conta.
- Tarifas existentes por 100 caracteres são migradas uma vez para a nova referência usando `ceil(tarifa_antiga × 1,5)`. Assim, Gemini 1/100 passa a 2/150 e ElevenLabs 3/100 passa a 5/150; saldos e históricos não são alterados.
- Cache-hit não cobra, pois não faz nova chamada paga. Teste do streamer cobra como síntese. Preview do Super Admin segue debitado da integração da plataforma, fora da carteira do streamer.
- O Super Admin define tarifa do modelo em TikCoins por 150 caracteres e pacotes (TikCoins + preço em BRL). A compra avulsa acontece em checkout transparente no painel, com cartão tokenizado pelo MercadoPago.js (Public Key) ou Pix (QR Code/copia e cola). O servidor determina valor/pacote, usa `X-Idempotency-Key`, e somente pagamento aprovado confirmado pela API credita o saldo. A notificação continua apontando para o webhook público HTTPS.
- No pagamento por cartão, o backend envia o `payment_method_id` de bandeira obtido pelo CardForm (por exemplo, `visa`), nunca o rótulo genérico `card`; também encaminha o `issuer_id` numérico quando presente. Falhas do provedor registram somente status HTTP, código/status_detail estruturados e código numérico de causa — nunca mensagens brutas, token ou dados do cartão.
- O webhook de pagamento valida `x-signature` por HMAC-SHA256 com o segredo de assinatura da notificação configurado no Super Admin, usando `data.id` da query, `x-request-id` e `ts` na ordem documentada pelo Mercado Pago. Pares ausentes não entram no manifesto, mas `data.id` da query é obrigatório para vincular a assinatura ao pagamento. Um 401 repetido exige conferir o segredo de assinatura da aplicação e do webhook de produção. A consulta autenticada `/api/tts/credits/payments/:paymentId` também consulta o pagamento diretamente no Mercado Pago e liquida de forma idempotente somente após conferir referência, moeda e valor.
- A gestão fica na central **Pacotes e TikCoins** do Super Admin, em quatro abas: Saldos dos streamers, Pacotes de recarga, Relatório de recargas e Movimentações. Ajustes inline guardam administrador, data, quantidade e motivo; a transação recusa saldo final negativo. A busca e a paginação de saldos ocorrem no servidor.
- Pacotes podem ser editados ou desativados sem exclusão física. Quando já há compras associadas, a interface avisa e preserva os registros de compra e seus snapshots.
- O relatório de recargas usa `tts_credit_purchases`; seus indicadores incluem somente compras aprovadas e mantêm ajustes manuais fora da receita. Os filtros são período, streamer, status e pacote. A aba Movimentações consulta todo o ledger, incluindo consumo, estorno e ajustes, com paginação.
- Cada compra também guarda bandeira/método, tipo, itens de tarifa retornados pelo Mercado Pago e valor líquido recebido, em centavos. A Gestão financeira e o relatório de recargas exibem valor bruto, forma de pagamento, tarifas discriminadas e líquido. A sincronização prioriza `charges_details` (somente tarifas identificadas como cobradas do vendedor) e usa `fee_details` como fallback. Sem impostos ou cupons, bruto menos líquido define o total de tarifas e é comparado à soma dos itens; diferenças geram aviso. Havendo impostos ou cupons, o total usa somente os itens de tarifa identificados. O Super Admin pode reconsultar até 25 pagamentos da página atual, inclusive os já sincronizados; a rota consulta por ID e só persiste quando referência externa, moeda, valor e ID conferem. Compras históricas sem dados do provedor aparecem como pendentes ou indisponíveis. Nenhum payload, dado de cartão ou pagador é salvo.
- Os KPIs da Gestão financeira descontam as tarifas conhecidas do valor líquido recebido e depois os estornos; o resultado operacional também subtrai as despesas pagas. Compras sem dados completos do provedor usam temporariamente o valor bruto como aproximação e são contadas no aviso do resumo, até sincronização. Estornos preservam os dados da cobrança original.
- O editor do Super Admin exige motivo e o salva no ledger. A API mantém compatibilidade com clientes administrativos antigos que ainda enviam apenas a quantidade, atribuindo-lhes uma indicação de motivo legado; textos informados precisam ter ao menos 3 e no máximo 500 caracteres. A migração adiciona `reason` com valor vazio para registros anteriores, sem reescrever valores de saldo ou pagamentos existentes.
- O endpoint legado `/api/admin/tts/credit-report` mantém o resumo do ledger para consumidores existentes. A interface financeira separa o relatório de compras do ledger completo, sem misturar consumo ou ajuste manual em receita.
- O painel do streamer mostra o preço de cada pacote em reais, a tarifa por 150 caracteres e uma estimativa pelo texto digitado. A simulação aplica o mesmo arredondamento por mensagem, remove hashtag final de emoção conhecida e respeita o limite de 150 caracteres da narração. O histórico informa os TikCoins debitados e a quantidade de caracteres falados.
- Débito é atômico antes da chamada externa para impedir saldo negativo e corrida entre sessões. O débito não é revertido depois de iniciar a chamada: um timeout pode ter sido cobrado pelo provedor. Falha por saldo/configuração insuficiente ocorre antes da chamada e não debita.
- Reembolso integral confirmado pela API do Mercado Pago gera um lançamento reverso idempotente. Se o streamer já gastou esses créditos, o saldo fica negativo e compras futuras primeiro cobrem essa diferença. Reembolsos parciais e disputas/chargebacks exigem reconciliação administrativa.
- A antiga tabela de uso por caracteres pode permanecer para compatibilidade/histórico, mas deixa de limitar, debitar ou aparecer nos painéis.

## Persistência e segurança

`tts_credit_wallets` mantém o saldo corrente; `tts_credit_ledger` registra cada débito, compra ou ajuste com chave de idempotência. `tts_credit_purchases` guarda snapshot de pacote e pagamento. Chaves de pagamento e síntese são únicas. Todas as mutações financeiras usam transações SQLite imediatas. Nenhum preço ou quantidade enviado pelo cliente é confiável: checkout resolve pacote ativo no servidor e o webhook compara referência, status, moeda e valor esperados antes de creditar.

## Mapa de observabilidade

| Ação/transição | Evento | Categoria/nível | Campos permitidos |
|---|---|---|---|
| Admin altera tarifa de modelo | `tts.credits.model_cost_saved` | `billing`/`info` | ator, modelo, tarifa anterior/nova em TikCoins por 150 caracteres, `trace_id` |
| Admin altera pacotes | `tts.credits.packages_saved` / `tts.credits.packages_rejected` | `diagnostic`/`info`; `notice`/`warning` | ator, quantidade de pacotes, IDs, código, `trace_id`; sem dados de pagador |
| Admin ajusta saldo | `tts.credits.adjusted` / `tts.credits.adjustment_rejected` | `system`/`info`; `notice`/`warning` | tenant, ator, variação, saldo resultante, código, `trace_id` |
| Admin consulta saldos | sem evento (consulta administrativa somente leitura) | — | não persiste novos dados e não cria carteira; retorna apenas ID, nome, e-mail, status e saldo dos streamers |
| Pagamento transparente solicitado/criado | `tts.credits.payment_created` / `tts.credits.payment_failed` | `billing`/`info`; `error`/`error` | tenant, pacote, créditos, centavos, método, status HTTP, código de erro/status_detail e código numérico de causa; falhas de rede também tipo/código de rede. Sem e-mail, documento, token de cartão, QR Code, mensagens brutas ou payload |
| Assinatura do webhook inválida | `billing.webhook.signature_invalid` | `error`/`warning` | presença de `data.id`, `x-request-id`, timestamp e hash; sem IDs, assinatura, segredo ou corpo |
| Status consultado para atualizar checkout | sem evento em sucesso; `tts.credits.payment_status_failed` em falha | —; `error`/`error` | tenant, código e `trace_id`; sem payload do pagamento |
| Admin sincroniza detalhes financeiros do provedor | `tts.credits.payment_details_synced` | `billing`/`info` | ator, quantidades solicitadas/sincronizadas/indisponíveis; sem payload ou dados do pagador |
| Tarifas divergem de bruto menos líquido durante sincronização | `tts.credits.fee_reconciliation_warning` | `notice`/`warning` | payment_id, bruto, líquido, soma das tarifas, diferença e origem dos itens; sem dados pessoais |
| Valor do pagamento diverge do preço registrado | `tts.credits.payment_amount_mismatch` | `notice`/`warning` | payment_id, valor consultado, preço esperado e origem; sem dados pessoais |
| Compra liquidada/reembolsada | `tts.credits.purchase_approved` / `tts.credits.purchase_rejected` / `tts.credits.purchase_refunded` | `billing`/`info`; `notice`/`warning` | tenant, ID do pagamento, pacote, centavos, créditos e saldo; sem payload bruto |
| Débito/falta de saldo na narração | `chat.tts.batch` (agregado) / `tts.provider.fallback` (throttle 30 s) | `chat`/`info`; `notice`/`warning` | contagem agregada e código de falha; nenhum conteúdo de mensagem, chave ou resposta do provedor. Débitos individuais ficam no ledger |

O relatório administrativo é somente leitura e reutiliza `tts_credit_ledger`/`tts_credit_purchases`; não emite eventos novos. Os ajustes continuam auditados por `actor_id` e pelo evento existente `tts.credits.adjusted`.

Não criar log por mensagem para débito normal. O ledger financeiro registra o débito transacionalmente; o log de chat existente agrega sínteses. Webhooks são idempotentes e eventos duplicados não duplicam crédito.

## Validação

- Testar tarifa diferente por modelo, conversão de tarifas legadas, arredondamento por mensagem em 75/150/151 caracteres, hashtags removidas da contagem, texto vazio e cache sem cobrança.
- Testar saldo insuficiente sem chamada ao provedor, atomicidade concorrente, isolamento entre tenants e registro imutável de débitos/ajustes.
- Testar pacotes inválidos/ocultos, cartão tokenizado com `payment_method_id` da bandeira e `issuer_id`, criação Pix/QR, valor do pacote resolvido no servidor, cabeçalho de idempotência, polling, webhook pendente/rejeitado/aprovado, valor/moeda/referência divergentes e repetição do mesmo pagamento. Rejeições do Mercado Pago devem continuar retornando erro genérico ao cliente e guardar somente códigos estruturados, sem mensagens do provedor.
- Testar que a tela do cliente não pode fornecer preço, valor de crédito ou saldo; só o webhook validado e o admin podem creditar.
- Testar listagem de saldos restrita ao admin, exclusão de contas administrativas, saldo zero sem carteira criada e atualização após ajustes positivo/negativo.
- Testar compatibilidade da seleção de voz e fallback sem alterar a voz padrão das charadas.
