# UseAgendeAI

Plataforma SaaS de agendamentos para profissionais de serviços. O produto permite que clientes consultem serviços e horários disponíveis e façam agendamentos online, enquanto o profissional administra sua agenda, disponibilidade e operação.

**Aplicação:** https://useagendeai.vercel.app

## Funcionalidades implementadas

### Agendamentos
- Cadastro e gerenciamento de serviços, duração, intervalo e preço.
- Regras de disponibilidade e exceções de agenda.
- Agendamento por cliente e gestão dos agendamentos pelo profissional.
- Validação de conflitos de horário no backend e no PostgreSQL.
- Registro do preço do serviço no agendamento, preservando o valor contratado mesmo que o preço seja alterado depois.

### Contas e isolamento
- Autenticação por JWT.
- Perfis de cliente e profissional, com permissões distintas.
- Separação dos dados por estabelecimento (`tenant_id`).
- O middleware valida a identidade e o vínculo atual do usuário no banco; os dados de autorização não são aceitos apenas a partir das claims do token.
- Proteção de rotas administrativas e limitação de taxa em operações sensíveis.

### Gestão financeira do prestador
- Receitas automáticas vinculadas a agendamentos concluídos, inicialmente pendentes e protegidas contra duplicidade.
- Confirmação manual de recebimento por dinheiro, Pix, cartão ou transferência.
- Cadastro e edição de despesas manuais categorizadas.
- Gestão de profissionais e regras de comissão com data de vigência.
- Prévia e fechamento de comissões, com registro dos valores e das receitas que compõem o fechamento.
- Comissão calculada somente sobre receitas pagas.
- Dashboard com caixa do dia e do mês, receita, despesa, saldo, gráfico diário e próximos recebimentos pendentes.
- Exportação CSV para contador, com filtros, UTF-8 com BOM, valores em formato brasileiro e proteção contra fórmulas de planilha.

## Tecnologias

| Camada | Tecnologias |
|---|---|
| Frontend | React 19, TypeScript, Vite 6, Tailwind CSS 4 |
| Backend/API | Node.js 22, Express 4, TypeScript |
| Banco de dados | PostgreSQL 16, driver `pg` |
| Autenticação | JWT (`jsonwebtoken`) e hashes de senha com `bcryptjs` |
| Gráficos | Recharts, com carregamento lazy no dashboard financeiro |
| Testes | Node.js `node:test`, TypeScript `tsx`, PostgreSQL isolado no CI |
| Deploy | Vercel |

## Arquitetura

A aplicação é servida por um processo Express. Em desenvolvimento, o servidor integra o middleware do Vite; em produção, serve os arquivos compilados do frontend e monta a API sob `/api`.

- `server.ts`: inicialização do Express, cabeçalhos de segurança e integração com Vite.
- `src/lib/api-routes.ts`: rotas da API de agendamentos, autenticação e demais recursos.
- `src/lib/financeiro-routes.ts`: endpoints do módulo financeiro.
- `src/lib/auth-middleware.ts`: validação do JWT e revalidação da conta, papel, tenant e vínculo do profissional no PostgreSQL.
- `src/lib/db.ts`: pool PostgreSQL e configuração TLS.
- `src/components/`: telas e componentes React.
- `src/scripts/migrations/`: migrations SQL versionadas e testes de integridade.

### Modelo financeiro

O módulo financeiro reutiliza `providers` como entidade de profissionais e utiliza principalmente:

- `transactions`: receitas e despesas, com valor em centavos, status, profissional, categoria e data.
- `commission_rules`: percentual de comissão e sua data de vigência.
- `commission_closures`: fechamento por profissional e período.
- `commission_closure_items`: snapshot das receitas, percentuais e valores incluídos em cada fechamento.

As relações e constraints do PostgreSQL reforçam o vínculo entre tenant, profissional, agendamento e transação. Um índice único parcial impede mais de uma receita para o mesmo agendamento.

## Regras técnicas importantes

1. **Isolamento por estabelecimento:** toda operação financeira é limitada ao tenant da sessão autenticada; relacionamentos compostos e constraints no banco reforçam esse limite.
2. **Valores monetários:** armazenados como inteiros em centavos. Evite usar ponto flutuante para cálculos financeiros.
3. **Fusos horários:** cada profissional pode ter um fuso IANA próprio. Filtros, agregações, fechamento de comissão e exportação consideram esse fuso.
4. **Receita automática:** a conclusão de um agendamento gera no máximo uma receita pendente, usando o preço registrado no próprio agendamento.
5. **Comissões:** somente receitas com status `pago` entram no cálculo. As regras têm vigência por data; regras já vigentes não são alteradas retroativamente.
6. **Autorização:** o backend consulta a conta atual no banco e não confia exclusivamente em tenant, papel ou vínculo enviados no JWT.

## Como executar localmente

### Pré-requisitos

- Node.js 22 ou compatível com o workflow de CI.
- npm.
- PostgreSQL 16 (ou versão compatível com as migrations).

### Configuração

Crie um banco PostgreSQL local e configure as variáveis de ambiente antes de iniciar:

```env
DATABASE_URL=postgresql://usuario:senha@localhost:5432/useagendeai
JWT_SECRET=uma-chave-aleatoria-com-pelo-menos-32-caracteres
```

Em desenvolvimento local, pode-se definir `DATABASE_SSL=false` para um PostgreSQL sem TLS. **Não use essa opção em produção**: o backend exige TLS com validação de certificado em produção.

### Instalação e execução

```bash
npm ci
npm run db:migrate
npm run dev
```

O servidor de desenvolvimento fica disponível em `http://localhost:3000`.

### Migrations do módulo financeiro

Em um banco local preparado, aplique as migrations na ordem:

```bash
npm run db:migrate:financeiro
npm run db:migrate:financeiro:v2
npm run db:migrate:issue-25
```

As migrations alteram o schema. Faça backup e revise o ambiente e o destino antes de executá-las. Os comandos de rollback são destinados a cenários controlados de desenvolvimento/teste; não execute rollback em produção sem plano de recuperação e autorização explícita.

## Testes e validação

Com as dependências instaladas e as variáveis de ambiente de teste configuradas:

```bash
npm run lint
npm run test:timezone
npm run test:db-config
npm run test:financeiro
npm run test:financeiro:v2
node --import tsx --test test/integration/*.test.mjs
```

O workflow do GitHub Actions executa validação TypeScript, testes unitários, build de produção, migrations e testes de integração em um serviço PostgreSQL isolado, além de varredura de segredos com Gitleaks. Os testes de integração não devem apontar para o banco de produção.

## Roadmap

### Próximas melhorias
- Fluxo de convite e ativação de acesso individual para profissionais, incluindo a configuração e validação do serviço de e-mail.
- Validação manual complementar de acessibilidade por teclado e leitor de tela nos diálogos do Financeiro.

### Possibilidades para uma futura versão financeira (fora do escopo v1)
- Integração de pagamentos e repasses via Stripe Connect ou provedor equivalente.
- Fluxo de reembolsos.
- Pacotes de serviços e assinaturas.
- Despesas recorrentes.
- Relatórios gerenciais e demonstrativos em PDF.

Esses itens são possibilidades de evolução, não funcionalidades atualmente disponíveis.

## Decisões técnicas

| Decisão | Motivo |
|---|---|
| React + Vite e API Express no mesmo servidor | Frontend e API compartilham a aplicação e o deploy atual |
| PostgreSQL com `tenant_id` e chaves estrangeiras compostas | Isolamento e integridade entre estabelecimentos |
| JWT com revalidação da conta no banco | Alterações de papel, vínculo ou status têm efeito sem depender da expiração do token |
| Valores monetários em centavos (`INTEGER`) | Evita erros de precisão de ponto flutuante |
| Índice único parcial para receita por agendamento | Garante idempotência mesmo em chamadas concorrentes |
| `effective_from` nas regras de comissão | Preserva o histórico e aplica o percentual correto por data |
| Fuso IANA por profissional | Mantém períodos financeiros e agenda coerentes com o horário local |
| Gráficos carregados sob demanda | Evita aumentar desnecessariamente o bundle inicial |

## Licença

Consulte os termos de licença definidos neste repositório.
