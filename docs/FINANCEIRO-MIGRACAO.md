# Migration do Financeiro v1

Esta migration adiciona a estrutura financeira sem executar o script legado `src/scripts/migrate.ts` novamente e sem reaplicar seeds.

## Pré-requisitos

- PostgreSQL 15 ou superior (CI usa PostgreSQL 16).
- Schema base já criado pelo processo atual da aplicação.
- Executar primeiro em banco isolado de teste; nunca apontar o teste para produção.

## Aplicar e reverter

```bash
npm run db:migrate:financeiro
npm run test:financeiro
npm run db:rollback:financeiro
```

O runner registra a migration em `schema_migrations`, usa advisory lock e executa cada direção em uma transação. A reversão remove as tabelas e colunas introduzidas por esta migration; ela não deve ser usada após dados financeiros reais terem sido gravados sem uma decisão explícita de retenção/exportação.

## Testes de integração

Defina `TEST_DATABASE_URL` apontando para um PostgreSQL isolado no qual a migration já foi aplicada. Para conexões locais sem TLS, defina `TEST_DATABASE_SSL=false`. O teste cobre:
- centavos positivos;
- associação profissional/tenant;
- associação agendamento/profissional/tenant;
- unicidade de receita por agendamento;
- preservação da transação quando o agendamento é excluído.

O workflow CI prepara um PostgreSQL efêmero, aplica o schema base e a migration financeira e executa esses testes.

## Decisões do modelo

- `providers` é a entidade de profissional existente; não é criada uma tabela duplicada `professionals`.
- Identificadores permanecem `TEXT`, conforme o schema atual.
- `transactions.amount_cents` é `INTEGER`; nenhum valor monetário é armazenado como ponto flutuante.
- `commission_rules` e `transactions` carregam `tenant_id` e usam FKs compostas para proteger o isolamento também no PostgreSQL.
- A FK do agendamento usa `ON DELETE SET NULL (appointment_id)`: o registro financeiro permanece e perde apenas a referência ao agendamento excluído.
