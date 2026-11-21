# Gestão financeira do Super Admin

## Escopo

`Super Admin → Gestão financeira` administra despesas e fornecedores, apresenta recargas registradas pelo fluxo Mercado Pago e concilia rendimentos/saídas do relatório **Dinheiro em conta**. Não cria uma segunda entrada para recargas: a fonte é `tts_credit_ledger` (`purchase` e `purchase_reversal`) associada a `tts_credit_purchases`.

Valores são persistidos como centavos inteiros em BRL. O resultado operacional do período é recargas confirmadas menos estornos registrados menos despesas pagas no período. Contas pendentes são exibidas à parte e não reduzem o resultado realizado até serem marcadas como pagas. Créditos manuais e consumo de TikCoins não são receita nem despesa financeira nesta visão.

## Dados e transições

- `finance_expenses`: descrição, categoria, fornecedor opcional, valor, vencimento, observações, status e timestamps/atores de criação e alteração.
- `finance_suppliers`: cadastro ativo/arquivado. Arquivar preserva as referências históricas nas despesas.
- `finance_audit_log`: estado anterior e posterior da entidade, ação, administrador e horário. Despesas pagas ou canceladas não podem voltar ao estado pendente; contas pendentes podem ser pagas ou canceladas.
- `finance_mp_report_jobs`: solicitação, período, estado e contagens de importação; nunca guarda o token ou o CSV bruto.
- `finance_mp_movements`: movimentos deduplicados por chave derivada dos campos estáveis do relatório. Rendimentos positivos/negativos afetam o resumo; saques ficam como transferência; outras saídas ficam pendentes de conciliação. Linhas de vendas, estornos e balanços não são importadas como outra receita.
- Categorias aceitas: APIs e serviços, Hospedagem, Infraestrutura, Software, Tarifas e impostos, Marketing e Outros.

Rotas administrativas são protegidas por `auth.requireAdmin`: `GET /api/admin/finance/summary`, rotas de despesas e fornecedores, `POST /api/admin/finance/mercadopago/reports`, `GET /api/admin/finance/mercadopago/reports/:id`, `GET /api/admin/finance/mercadopago/movements` e `POST /api/admin/finance/mercadopago/movements/:id/reconcile`.

## Relatório Dinheiro em conta

- A sincronização manual aceita períodos de até 60 dias. Usa o Access Token de Integrações no backend, prepara as colunas necessárias preservando as configurações existentes e não ativa o agendamento automático.
- O relatório é assíncrono: a interface acompanha a solicitação e baixa o CSV quando aparecer na lista de relatórios do Mercado Pago. Repetir o período não duplica os movimentos importados.
- `asset_management_gain` e `asset_management_loss` são apresentados separadamente e entram como rendimento líquido no resultado do período. Só valores BRL são somados.
- `PAYOUT` e `WITHDRAWAL` são transferências/saques, não despesas. Saídas operacionais ficam para conciliação manual. É possível vincular uma despesa pendente ou já paga do mesmo valor; a pendente passa a paga na data do movimento, enquanto uma despesa já paga não reduz o resultado novamente. Sem correspondência, o administrador pode criar uma despesa paga em “Outros”.
- O endpoint de geração limita o período a 60 dias e não importa linhas de vendas/estornos para evitar duplicar receitas já registradas pela carteira. Valores e categorias de saídas desconhecidas nunca são classificados automaticamente como despesa.
- O Mercado Pago informa que a configuração/primeira execução pode não trazer dados retroativos anteriores à ativação. O painel sinaliza essa limitação; a importação atual é sob demanda, sem agendamento recorrente.

## Mapa de observabilidade

| Ação/transição | Evento | Categoria / nível | Detalhes permitidos |
| --- | --- | --- | --- |
| Despesa criada | `finance.expense.created` | `billing` / `info` | ator, ID, categoria, centavos, situação |
| Despesa editada | `finance.expense.updated` | `billing` / `info` | ator, ID, categoria, centavos |
| Conta marcada como paga | `finance.expense.paid` | `billing` / `info` | ator, ID, categoria, centavos |
| Despesa cancelada | `finance.expense.cancelled` | `billing` / `info` | ator, ID, categoria, centavos |
| Fornecedor criado/alterado/arquivado | `finance.supplier.created`, `.updated`, `.archived` | `billing` / `info` | ator, ID, categoria |
| Entrada ou transição rejeitada | `finance.expense.create_rejected`, `finance.expense.update_rejected` | `billing` / `warning` | ator e código estável; sem conteúdo livre enviado |
| Relatório solicitado/concluído | `finance.mp_report.requested`, `finance.mp_report.completed` | `diagnostic` / `info` | ator/período/ID interno e contagens; sem token, CSV ou payload |
| Relatório recusado ou não interpretável | `finance.mp_report.failed` | `error` / `error` | ID interno, código estável e status HTTP; sem corpo bruto do provedor |
| Saída vinculada ou conciliação rejeitada | `finance.mp_movement.reconciled`, `finance.mp_movement.reconcile_rejected` | `diagnostic` / `info`; `notice` / `warning` | ator, IDs internos, centavos e ação; sem descrição bruta ou dados bancários |

São ações administrativas sob demanda; polling do relatório não gera log por tentativa. Descrições, observações, conteúdo CSV e dados de contato de fornecedores não são enviados aos logs operacionais. O histórico de auditoria persiste o estado anterior/posterior da conciliação para rastreabilidade de administradores autorizados no próprio banco.

## Limites atuais

A área não cria recorrência automática de relatórios, sincronização de contas bancárias, anexos de nota fiscal ou lançamentos contábeis. As datas e os totais são informativos de caixa, não substituem escrituração contábil/fiscal. A disponibilidade de histórico do relatório depende da configuração/primeira execução no Mercado Pago.
