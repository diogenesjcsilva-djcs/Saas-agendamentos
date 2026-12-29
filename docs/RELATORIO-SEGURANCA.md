# Relatório de correções de segurança — SaaS Agendamentos

**Data:** 2026-10-15  
**Branch:** `security/fix-auth-authorization`  
**Escopo:** revisão estática e correções no código de autenticação/autorização da API. Nenhum ambiente de produção foi acessado e nenhum teste contra banco real foi executado.

## Resumo executivo

Foram aplicadas correções em uma branch separada, sem alterar diretamente a branch `main`. As mudanças endurecem o controle de acesso em operações destrutivas, removem o segredo JWT de fallback, bloqueiam o login social que confiava em dados enviados pelo cliente, restringem o cadastro público ao papel de cliente e aplicam rate limiting nos endpoints de autenticação e criação de agendamento.

**Importante:** as mudanças ainda precisam passar por instalação de dependências, verificação TypeScript/build e testes de integração antes de serem mescladas ou implantadas. A auditoria foi estática; não significa que toda a aplicação esteja livre de vulnerabilidades.

## Correções realizadas

### 1. Escrita de serviços sem autenticação — corrigido na API

**Antes:** `POST /services`, `PUT /services/:id` e `DELETE /services/:id` não exigiam token. A edição/exclusão localizava o recurso apenas pelo ID, sem confirmar o profissional proprietário.

**Mudança:**
- Os três endpoints agora usam `authMiddleware`.
- Exigem usuário com papel `provider` e `providerId`.
- A criação deriva o `providerId` do token autenticado, ignorando o ID enviado pelo cliente.
- Edição e exclusão filtram pelo ID do serviço **e** pelo `provider_id` do profissional autenticado.
- Exclusão retorna 404 quando não há serviço correspondente àquele profissional.

**Efeito esperado:** reduz criação/alteração/exclusão anônima e acesso horizontal a serviços de outros profissionais.

### 2. Exclusão de agendamento sem autenticação — corrigido na API

**Antes:** `DELETE /bookings/:id` apagava um agendamento usando somente o ID da URL.

**Mudança:** exige token, aceita apenas profissional autenticado com `providerId` e executa a exclusão com filtro simultâneo por ID e proprietário. Cliente recebe 403 e deve usar o fluxo de cancelamento existente.

**Efeito esperado:** impede exclusão anônima e impede um profissional de excluir agendamento de outro profissional.

### 3. Segredo JWT padrão conhecido — corrigido no middleware e emissores

**Antes:** o código usava um segredo JWT fixo e publicamente conhecido quando `JWT_SECRET` não estava definido. Em ambiente mal configurado, isso poderia permitir a falsificação de tokens.

**Mudança:** foi criado `getJwtSecret()`, que exige `JWT_SECRET` configurado com pelo menos 32 caracteres. O middleware e os pontos de emissão de tokens usam essa função; o fallback fixo foi removido.

**Ação operacional obrigatória:** configurar um segredo forte e aleatório de pelo menos 32 caracteres no ambiente de execução. A ausência ou o tamanho insuficiente causa falha de autenticação/emissão, em vez de recorrer a um valor público. Planeje invalidar tokens antigos após a implantação, se houver suspeita de que o segredo antigo foi usado em produção.

### 4. Login social que confiava em e-mail enviado pelo cliente — mitigado com desativação segura

**Antes:** `POST /auth/social-login` aceitava `email`, `name` e `provider` do corpo da requisição sem validar um token emitido pelo provedor social. O fluxo podia localizar uma conta pelo e-mail informado e emitir JWT para ela.

**Mudança:** o endpoint retorna HTTP 501 e não emite token. A funcionalidade deve permanecer desativada até implementar validação no servidor do token OAuth/OIDC, incluindo emissor, audiência, assinatura, expiração e e-mail verificado.

**Impacto funcional:** login social fica temporariamente indisponível; login com e-mail e senha continua sendo o caminho suportado.

### 5. Cadastro público com papel e tenant controlados pelo cliente — corrigido com restrição

**Antes:** o cadastro público aceitava `role`, `tenantId` e dados de categoria/perfil, podendo criar um profissional associado a um tenant escolhido no corpo da requisição.

**Mudança:** o cadastro público cria somente usuários `client` e não aceita tenant/profissional escolhido pelo cliente. A criação de profissional deve ocorrer pelo fluxo de onboarding do estabelecimento, que associa IDs no servidor.

**Impacto funcional:** o auto-cadastro público não cria mais contas de profissional. Confirmar que o onboarding existente cria corretamente o usuário proprietário do tenant.

### 6. Rate limiting declarado mas não aplicado — corrigido parcialmente

**Antes:** os limitadores de autenticação e agendamento eram definidos, mas não aplicados aos endpoints de login, cadastro e criação de agendamento.

**Mudança:** aplicado `authRateLimiter` em cadastro, login e no endpoint de login social desativado; aplicado `bookingRateLimiter` à criação de agendamento.

**Limitação:** o limitador continua em memória local; em múltiplas instâncias, os contadores não são compartilhados. Para produção distribuída, migrar para Redis ou mecanismo equivalente. A identificação do IP agora usa `req.ip`, evitando confiar diretamente em `X-Forwarded-For`; configurar `trust proxy` somente conforme a topologia real do deployment.

## Correções adicionais aplicadas após a primeira revisão

### 7. Falha de compilação no cadastro público — corrigida estaticamente
- O token e o objeto de usuário de `POST /auth/register` referenciavam `tenantId`, embora a rota tenha definido `userTenantId`.
- Ambos agora usam `userTenantId`, coerente com o cadastro público de cliente sem vínculo a tenant.
- O cadastro valida formato de e-mail, nome não vazio/com limite e senha com no mínimo 12 caracteres; o e-mail é normalizado antes da consulta e gravação.

### 8. Atualização de serviço com verificação de proprietário incompleta — endurecida
- A consulta inicial já verificava `id` e `provider_id`; o `UPDATE` agora também exige ambos na cláusula `WHERE`.
- A rota verifica se o `UPDATE` retornou linha antes de montar a resposta.

### 9. Alteração de status de agendamento — endurecida
- `PATCH /bookings/:id` aceita apenas `pending`, `confirmed`, `completed` e `cancelled`.
- Papéis que não sejam `client` ou `provider` são explicitamente negados.
- Cliente só pode cancelar o próprio agendamento; profissional só pode alterar agendamento do próprio `providerId`.
- A rodada seguinte definiu transições explícitas: cliente pode cancelar apenas reservas `pending`/`confirmed`; profissional pode mover `pending` para `confirmed`/`cancelled` e `confirmed` para `completed`/`cancelled`. Estados terminais (`completed`/`cancelled`) não podem ser reabertos.
- O `UPDATE` repete a condição do estado anterior no SQL; se outra requisição mudar o estado entre leitura e gravação, a atualização falha com HTTP 409 em vez de sobrescrever a alteração.

### 10. Reagendamento e grade de disponibilidade — endurecidos
- Reagendamento valida que `startsAt` seja uma data interpretável, nega papéis desconhecidos e repete a autorização do proprietário na própria instrução SQL de atualização.
- Alteração de regras e exceções de disponibilidade exige `providerId` presente no token e correspondente ao alvo; remoção de exceção também nega ausência de vínculo de profissional.

### 11. Exposição desnecessária de dados públicos — reduzida
- `GET /providers` não retorna mais e-mail dos profissionais.
- `GET /slots` não seleciona nomes de clientes dos agendamentos existentes, usados apenas para calcular conflitos.

## Pontos que permanecem pendentes de validação

1. **Isolamento multi-tenant completo:** as correções cobrem rotas específicas, mas é necessário revisar todas as consultas/tabelas e relações entre `users`, `providers`, `services` e `tenants`. Não declarar isolamento completo sem essa revisão.
2. **Transições de estado:** a lista de status é validada, mas as transições permitidas (por exemplo, de `cancelled` para `completed`) ainda precisam de uma máquina de estados explícita.
3. **Reagendamento e concorrência:** a criação de agendamentos agora usa `pg_advisory_xact_lock` por profissional/dia dentro da transação, pois `FOR UPDATE` não protege quando a consulta retorna zero linhas. Ainda é necessário aplicar/validar sincronização equivalente no reagendamento, testar fuso horário e regras de intervalo e executar testes concorrentes contra PostgreSQL; a validação estática não substitui teste com banco.
4. **Validação de entrada global:** revisar limites numéricos, duração/preço negativos, limites de tamanho e validação de datas em todos os endpoints.
5. **Rate limiting em produção:** o limitador permanece em memória local; usar armazenamento compartilhado quando houver múltiplas réplicas e configurar proxy confiável corretamente.
6. **Configuração e gestão de segredo:** definir `JWT_SECRET` forte no ambiente de deployment, usar secret manager e planejar rotação. A rota de criação de tenant agora valida o segredo antes de gravar no banco.
7. **Testes automatizados:** cobrir 401 sem token, 403 para papel errado, acesso cruzado entre tenants/profissionais, segredo ausente/fraco, login social, estados inválidos, reagendamento e respostas 429.
8. **Testes de build:** executar instalação determinística de dependências, `npm run lint` e `npm run build` em CI antes do merge.
9. **Rate limit e proxy:** confirmar a configuração real de `trust proxy`; `req.ip` só é confiável se a cadeia de proxies for configurada corretamente.
10. **Documentação/arquitetura:** confirmar o comando de build e a divergência aparente entre README e manifesto de dependências.

## Arquivos alterados

- `src/lib/api-routes.ts` — autorização de serviços/agendamentos, cadastro, login social e aplicação de limitadores.
- `src/lib/auth-middleware.ts` — validação centralizada do segredo JWT.
- `src/lib/rate-limiter.ts` — IP resolvido pelo Express em vez de confiar diretamente no cabeçalho enviado pelo cliente.
- `docs/RELATORIO-SEGURANCA.md` — este relatório.

## Validação realizada

- Conferência estática dos trechos modificados e verificações de presença/ausência dos padrões críticos durante a edição.
- Não foi executado `npm install`, `npm run lint`, build, suíte de testes ou teste contra banco real nesta sessão.
- Não houve deploy nem alteração direta da branch `main`.

## Próximos passos recomendados

1. Configurar `JWT_SECRET` forte no ambiente de teste.
2. Executar `npm ci` (se houver lockfile), `npm run lint` e `npm run build`.
3. Corrigir erros de compilação e adicionar testes de autorização.
4. Testar o fluxo de onboarding de profissional e o cancelamento de agendamento.
5. Revisar isolamento multi-tenant completo.
6. Revisar e aprovar o pull request antes de mesclar.


## Correções adicionais — criação e atualização de agendamentos

### 12. Integridade entre serviço e profissional
- A criação pública de agendamento agora verifica que o `providerId` informado corresponde ao `providerId` proprietário do serviço selecionado.
- Sem essa verificação, era possível combinar um serviço de um profissional com o identificador de outro profissional, afetando a integridade do agendamento e as verificações de conflito.

### 13. Validação dos dados do agendamento
- A rota de criação rejeita datas inválidas, nomes vazios ou excessivamente longos, e-mails inválidos, telefones inválidos/longos e observações acima do limite.
- O e-mail do cliente é normalizado antes de gravar, alinhando o valor usado nas consultas de propriedade do cliente.
- A rota de reagendamento retorna 404 se a atualização SQL não retornar uma linha, em vez de tentar serializar um resultado inexistente.

### 14. Autorização no SQL para mudança de status
- A instrução SQL de `PATCH /bookings/:id` repete a regra de propriedade: cliente só cancela agendamento com o próprio e-mail; profissional só altera agendamento associado ao seu `providerId`.
- Isso reduz a janela de condição de corrida entre a leitura do agendamento e a atualização.

## Validação da branch após esta rodada
- Verificação estática de trechos críticos realizada por leitura do conteúdo da branch.
- O status de CI consultado apresenta uma verificação Vercel pendente; isso não equivale a build aprovado.
- Nenhum teste automatizado, teste com banco real ou execução local de lint/build foi realizado nesta rodada.


### 15. Privacidade e escopo de exceções de disponibilidade
- `GET /exceptions` exige `providerId` explícito e retorna apenas as exceções desse profissional; não lista mais exceções de todos os profissionais. A leitura permanece pública porque a página de agendamento precisa consultar bloqueios de agenda, mas o resultado é limitado a um profissional por requisição.
- `GET /slots` não deve revelar nomes de clientes em mensagens de conflito. As mensagens foram generalizadas para informar apenas o motivo de indisponibilidade, sem PII.
- A proteção é validada estaticamente; ainda é necessário testar a interface de agendamento e confirmar se a exposição das datas bloqueadas por profissional corresponde à política de privacidade desejada.

### 16. Validação do perfil e alteração de senha
- A alteração de senha no perfil agora exige no mínimo 12 caracteres, alinhando a regra com o cadastro público.
- Os campos opcionais de nome/e-mail são validados antes de aplicar operações de normalização; a identificação do usuário usa o claim validado `user.userId`.


### 17. Reagendamento transacional e concorrência
- O endpoint de reagendamento agora usa uma única conexão PostgreSQL e uma transação para ler, autorizar, verificar conflitos e atualizar a reserva.
- Usa bloqueio transacional `pg_advisory_xact_lock` por profissional, compartilhado entre criação e reagendamento. O bloqueio por profissional evita corridas também quando a duração ou o buffer atravessam a meia-noite; a criação consulta reservas do dia UTC adjacente e usa limites de dia UTC consistentes.
- A verificação considera reservas em dias UTC adjacentes para não ignorar conflitos de buffer próximos à meia-noite e impede reagendar estados concluídos/cancelados.
- O `UPDATE` confirma o estado anterior e a propriedade no SQL; alterações concorrentes retornam HTTP 409.
- Ainda é necessário executar testes de concorrência com PostgreSQL e validar as regras de fuso horário usadas pela interface; o bloqueio por dia pressupõe que os horários são interpretados em UTC.

### 18. Limites de duração e intervalo dos serviços
- A criação e o reagendamento rejeitam duração não positiva, duração superior a 24 horas, buffer negativo ou buffer superior a 24 horas.
- Esses limites tornam a validação de conflitos previsível e evitam que valores inesperados no banco ampliem indefinidamente o intervalo a verificar. Ainda é necessário confirmar que os limites correspondem às regras comerciais do produto.

### 19. Isolamento de catálogo por profissional e estabelecimento
- A consulta pública de serviços agora aplica simultaneamente os filtros `providerId` e `tenantId` quando ambos são informados. Antes, o ramo de `providerId` ignorava `tenantId`, podendo retornar serviços de um profissional fora do estabelecimento solicitado.
- Os filtros são validados como strings não vazias e a consulta faz o vínculo explícito entre serviços e profissionais.
- A criação e edição de serviços validam nome, descrição, duração, buffer e preço; não aceitam duração fora de 1–1440 minutos, buffer fora de 0–1440 minutos ou preço negativo. O uso de fallback numérico que transformava valores inválidos em zero foi removido.
### 20. Cadastro de estabelecimento
- O cadastro valida tipos e limites dos campos de nome, descrição e slug, limita a paleta de tema a valores conhecidos e exige senha de 12 a 128 caracteres.
- IDs de tenant, profissional e usuário passaram a usar UUID aleatório em vez de `Date.now()`, reduzindo colisões em cadastros concorrentes.
- Ainda é necessário testar restrições únicas no banco para slug/e-mail sob concorrência; a checagem prévia na aplicação não substitui uma constraint única.

### 21. Ordem dos bloqueios no reagendamento — corrigida estaticamente
- A revisão identificou risco de deadlock: o reagendamento bloqueava primeiro a linha do agendamento (`FOR UPDATE`) e depois o bloqueio consultivo do profissional, enquanto a criação adquire o bloqueio consultivo antes de consultar/bloquear reservas.
- O fluxo foi reorganizado para consultar inicialmente apenas o profissional sem bloquear a linha, adquirir o mesmo `pg_advisory_xact_lock` usado pela criação e só então reler o agendamento com `FOR UPDATE`.
- O fluxo revalida que o profissional associado não mudou antes de continuar. O bloqueio consultivo permanece ativo até o fim da transação.
- **Limite da validação:** a correção foi revisada estaticamente; ainda não foi reproduzida nem validada com testes concorrentes reais em PostgreSQL. Todos os caminhos que escrevem agendamentos devem respeitar a mesma ordem de bloqueios para eliminar esse tipo de deadlock.

### 22. Credenciais de demonstração fixas na migração — removidas
- A migração gerava um hash para a senha fixa `12345678` e fazia `UPSERT` atualizando `password_hash` dos usuários de demonstração. Executar a migração novamente podia redefinir credenciais existentes para uma senha previsível.
- O seed desses usuários agora fica desativado por padrão. Só é executado com `SEED_DEMO_USERS=true` e `SEED_DEMO_PASSWORD` configurada com 12–128 caracteres; o hash usa custo bcrypt 12.
- O conflito por ID agora usa `ON CONFLICT (id) DO NOTHING`, impedindo que uma migração redefina a senha de uma conta já existente.
- **Atenção:** se o seed de demonstração for ativado, use uma senha temporária forte e exclusiva em ambiente não produtivo. Não habilite essas contas em produção.

### 23. Estado da verificação Vercel após as últimas alterações
- Na consulta ao commit `acbc84d9124f2fb75be8bbf95c4ce6463d3293c7`, o status reportado pelo GitHub para `Vercel` era `failure`; não foram retornados GitHub Actions workflow runs para esse commit.
- O status disponível não contém a causa detalhada da falha. Portanto, não atribuir a falha a TypeScript, build, variáveis de ambiente ou deploy sem consultar os logs do deployment no Vercel.
- A PR continua aberta como Draft e não foi mesclada. O status de falha precisa ser investigado antes de qualquer merge.

### 24. Migração de banco: tabela alterada antes da criação — corrigido estaticamente
- `src/scripts/migrate.ts` tentava executar `ALTER TABLE bookings ...` antes do `CREATE TABLE IF NOT EXISTS bookings`. Em banco vazio, a migração podia falhar antes de chegar à criação da tabela.
- As colunas adicionais `client_address` e `service_location_type` agora são adicionadas depois da criação da tabela, tornando a ordem coerente para banco novo e existente.

### 25. Seeds da migração sobrescreviam dados persistidos — mitigado
- Os seeds de tenant, categoria, profissional, serviço, regra/exceção de disponibilidade e agendamento usavam `ON CONFLICT (id) DO UPDATE`, podendo sobrescrever alterações feitas no banco ao executar novamente a migração.
- Os sete caminhos de seed agora usam `ON CONFLICT (id) DO NOTHING`, evitando atualizar silenciosamente registros existentes. Conflitos com outras constraints únicas ainda podem fazer a transação falhar; isso é preferível a sobrescrever dados sem intenção, mas deve ser coberto por testes de migração.
- **Validação pendente:** não executei a migração em PostgreSQL vazio nem em cópia de banco existente. Faça backup antes de executar em qualquer ambiente com dados importantes.

### 26. Integridade do arquivo de rotas e janela de conflitos — corrigidos na revisão
- A comparação da PR revelou que `src/lib/api-routes.ts` estava truncado para 207 linhas, embora a versão íntegra tivesse cerca de 1.456 linhas. Isso removia grande parte dos endpoints e tornava o arquivo inválido/incompleto para a aplicação.
- O arquivo foi restaurado a partir da versão completa da própria branch que continha as correções anteriores, preservando os endpoints e controles de segurança já implementados.
- As consultas de criação e reagendamento passaram a considerar reservas iniciadas até dois dias antes/depois do dia UTC consultado. Como duração e buffer podem chegar a 24 horas cada, a janela de um dia podia excluir reservas relevantes em casos extremos próximos à meia-noite.
- **Validação pendente:** confirme o diff da PR e execute lint, TypeScript/build e testes de integração. Não executei build nem testes PostgreSQL nesta sessão; a restauração foi verificada por conteúdo/contagem de linhas, não por execução.

### 27. Sintaxe SQL dos seeds — corrigida estaticamente
- Uma nova inspeção completa de `src/scripts/migrate.ts` encontrou que sete instruções de seed combinavam `ON CONFLICT (id) DO NOTHING` com atribuições `coluna = EXCLUDED.coluna` remanescentes. Essa combinação é SQL inválida e faria a migração falhar quando chegasse a esses inserts.
- Removi as atribuições residuais e mantive apenas `ON CONFLICT (id) DO NOTHING` nos oito caminhos de seed (incluindo usuários de demonstração).
- Também movi os `ALTER TABLE bookings ...` para fora do loop de tenants, logo após a criação da tabela. Antes, as colunas adicionais só seriam garantidas se o arquivo de seed existisse e eram tentadas repetidamente para cada tenant.
- **Validação pendente:** verifiquei o texto e a ordem das instruções, mas não executei o script contra PostgreSQL. A execução real ainda é necessária para confirmar compatibilidade com a versão e o estado do banco.

### 28. Disponibilidade: reservas cruzando a meia-noite — corrigido estaticamente
- A consulta de `GET /slots` filtrava reservas com `starts_at::date = $2::date` e depois comparava somente a hora (`HH:mm`). Isso podia ignorar reservas iniciadas no dia anterior que ainda ocupassem parte do dia solicitado, além de introduzir dependência do fuso horário da sessão PostgreSQL.
- A consulta agora valida o formato `YYYY-MM-DD`, constrói limites explícitos UTC e busca reservas em uma janela ampliada; o cálculo de conflito usa timestamps completos em milissegundos, incluindo duração e buffers, em vez de comparar apenas o relógio.
- Os horários devolvidos são normalizados como ISO UTC.
- **Atenção:** é necessário validar com testes de integração se o fuso horário de negócio esperado pela interface é UTC ou local do profissional. A mudança elimina comparação apenas por hora, mas não substitui uma política de fuso horário definida e testada ponta a ponta.

## 29. Validação de data na consulta de horários

**Arquivo:** `src/lib/api-routes.ts`, rota `GET /slots`.

**Achado:** a expressão regular que validava `YYYY-MM-DD` estava duplamente escapada no código-fonte, impedindo a validação normal de datas; além disso, a validação acontecia depois de consultas ao banco e a determinação do dia da semana dependia do fuso horário local do processo.

**Correção aplicada:** a rota agora valida `serviceId` e o formato/validade real da data antes de consultar o banco, ancora o dia em UTC e usa `getUTCDay()` para selecionar o dia da semana de forma determinística. A comparação round-trip rejeita datas inexistentes, como `2026-02-30`.

**Limitação:** isso torna o cálculo consistente em UTC, mas não define o fuso horário comercial de cada profissional. A disponibilidade ponta a ponta ainda precisa ser testada com o fuso horário esperado pelo produto e com agendamentos próximos à meia-noite.

**Validação executada nesta etapa:** inspeção estática do trecho atualizado e confirmação de que não há status checks nem execuções de GitHub Actions reportadas para o commit consultado. Lint, build e testes com PostgreSQL continuam pendentes; ausência de checks não significa aprovação.

## 30. Isolamento da leitura pública de regras de disponibilidade

**Arquivo:** `src/lib/api-routes.ts`, rota `GET /availability-rules`.

**Achado:** sem o parâmetro `providerId`, a rota retornava as regras de disponibilidade de todos os profissionais. Em uma aplicação multi-tenant, isso permitia consultar a grade de horários de profissionais de outros estabelecimentos.

**Correção aplicada:** `providerId` agora é obrigatório, deve ser uma string não vazia e é usado como filtro obrigatório na consulta. A rota não executa mais consulta global sem escopo.

**Validação executada:** inspeção estática do código após a alteração. Não foram executados testes HTTP automatizados nem testes de integração com banco nesta sessão; a validação de autorização multi-tenant em runtime continua pendente.

## 31. Validação das regras de disponibilidade

**Arquivo:** `src/lib/api-routes.ts`, rota `PUT /availability-rules`.

A rota agora limita a lista a 50 regras, valida dia da semana entre 0 e 6, exige horários válidos no formato `HH:MM` e rejeita horário inicial igual ou posterior ao final. A lista completa é validada antes de iniciar a substituição da grade, que permanece transacional.

**Limitação:** intervalos que atravessam a meia-noite não são suportados. A correção foi revisada estaticamente; testes automatizados e integração com PostgreSQL continuam pendentes.


## 32. Cadastro concorrente de estabelecimento: conflitos de unicidade

**Arquivo:** `src/lib/api-routes.ts`, rota `POST /tenants`.

**Achado:** a rota verificava previamente se o slug e o e-mail já existiam, mas essas consultas não impedem duas requisições simultâneas de passar pela verificação. As constraints únicas do PostgreSQL continuam sendo a proteção definitiva; sem tratamento específico, uma colisão legítima poderia resultar em HTTP 500.

**Correção aplicada:** erros PostgreSQL `23505` são tratados como conflito HTTP 409. As constraints `tenants_slug_key` e `users_email_key` recebem mensagens específicas; outros conflitos únicos recebem uma mensagem genérica sem expor detalhes internos do banco. A transação existente continua fazendo rollback e liberando a conexão antes de o erro chegar ao tratamento externo.

**Limitação/validação:** confirmei estaticamente o caminho de tratamento e os nomes das constraints na definição da migração (`tenants.slug UNIQUE` e `users.email UNIQUE`). Não executei cadastro concorrente nem teste de integração PostgreSQL; o comportamento em runtime permanece pendente.


## 33. Atualização de perfil sob concorrência e IDs de regras de agenda

**Arquivo:** `src/lib/api-routes.ts`.

- **Perfil do profissional:** a checagem prévia de e-mail/slug não eliminava colisões simultâneas. O tratamento externo agora converte violações PostgreSQL de unicidade em HTTP 409, com mensagens específicas para `users_email_key` e `tenants_slug_key`, sem expor detalhes internos. A transação faz rollback e libera a conexão antes de chegar a esse tratamento.
- **Regras de disponibilidade:** os IDs eram formados com `Date.now()` e índice local; duas requisições concorrentes para o mesmo profissional poderiam gerar IDs iguais no mesmo milissegundo. Os novos IDs usam `randomUUID()`, reduzindo esse risco de colisão.

**Limitação/validação:** alterações verificadas por leitura estática. Não foram executados testes de concorrência nem integração com PostgreSQL; permanecem necessários testes para confirmar a resposta 409 e o rollback em runtime.


## 34. Endurecimento do cadastro e login por senha

**Arquivo:** `src/lib/api-routes.ts`, rotas `POST /auth/register` e `POST /auth/login`, além dos fluxos de cadastro/alteração de senha.

- **IDs previsíveis:** o cadastro público usava `Date.now()` para gerar IDs de usuário, o que permite colisões em cadastros simultâneos e produz identificadores previsíveis. Agora usa `randomUUID()`.
- **Colisão de e-mail:** o cadastro captura a violação PostgreSQL `users_email_key` e retorna HTTP 409, inclusive quando dois pedidos passam pela checagem inicial ao mesmo tempo.
- **Validação de entrada:** login agora exige e-mail em formato válido e senha string de até 128 caracteres; cadastro limita senha a 12–128 caracteres. O e-mail usado na consulta é normalizado com `trim()` e minúsculas.
- **Roles no login:** após validar a senha, o login não emite token para roles não suportadas nem para conta `provider` sem `providerId`.
- **Hash de senha:** os fluxos de cadastro de cliente, cadastro de estabelecimento e alteração de senha passaram a usar custo bcrypt 12, em vez de 10.

**Limitações/validação:** mudanças verificadas estaticamente no código. Não executei testes de autenticação, testes de carga para o custo bcrypt nem testes concorrentes com PostgreSQL. O limite de 128 caracteres evita entradas extremas, mas ainda é importante testar a latência do login no ambiente de produção e assegurar rate limiting compartilhado entre instâncias.


## 35. Validação da identidade e vínculo multi-tenant a cada requisição autenticada

**Arquivo:** `src/lib/auth-middleware.ts`.

**Achado:** a assinatura JWT era verificada e os tipos das claims eram conferidos, mas o middleware confiava em `role`, `tenantId`, `providerId`, e-mail e nome contidos no token até sua expiração (30 dias). Se uma conta fosse removida, tivesse o papel alterado ou perdesse o vínculo com um profissional/tenant, tokens já emitidos poderiam continuar sendo aceitos com dados antigos.

**Correção aplicada:**
- O token validado identifica apenas o `userId` candidato; o middleware consulta a tabela `users` em cada requisição autenticada e obtém do banco o papel, e-mail, nome e vínculos atuais.
- Contas inexistentes e papéis não suportados ou divergentes do token são rejeitados.
- Para profissionais, exige registro correspondente em `providers` e consistência entre `users.tenant_id` e `providers.tenant_id`.
- Os campos disponibilizados em `req.user` vêm do banco, não das claims de tenant/profissional enviadas no JWT.
- Falhas de banco falham fechadas com HTTP 503, sem expor detalhes SQL; token ausente continua sendo 401 e token inválido/expirado é 403.

**Impacto e trade-off:** cada requisição protegida passa a depender de uma consulta ao PostgreSQL. Isso permite refletir alterações e remoções de conta sem aguardar a expiração do JWT, mas aumenta latência/carga e faz com que indisponibilidade do banco impeça o acesso às rotas protegidas. Não foi adicionado cache, para evitar manter dados de autorização desatualizados.

**Validação pendente:** alteração revisada estaticamente contra o esquema definido em `src/scripts/migrate.ts` (`users`, `providers`, `tenant_id` e `provider_id`). Não executei TypeScript/build, testes HTTP, nem testes com PostgreSQL. Antes de merge, validar cadastro e login de clientes/profissionais, sessão após alteração de papel/vínculo, usuário removido, tenant inconsistente e indisponibilidade do banco. Também confirmar que não existem outras formas válidas de conta `provider` sem tenant; o middleware rejeita essa condição deliberadamente.


## 36. Ordem de bloqueios no reagendamento — risco de deadlock reduzido

**Arquivo:** `src/lib/api-routes.ts`, rota `PATCH /bookings/:id/reschedule`.

**Achado:** a rota bloqueava a linha do agendamento (`SELECT ... FOR UPDATE`) antes de adquirir o bloqueio transacional por profissional (`pg_advisory_xact_lock`). A criação de agendamentos adquire o bloqueio por profissional antes de bloquear/consultar reservas. Operações concorrentes podiam, portanto, adquirir os mesmos recursos em ordem inversa e entrar em deadlock.

**Correção aplicada:** o reagendamento primeiro lê os dados mínimos sem bloqueio, verifica a autorização do solicitante e adquire o bloqueio advisory do profissional. Só depois bloqueia a linha do agendamento e confirma que o profissional associado não mudou. A verificação de autorização e de estado continua sendo feita antes da atualização condicional; a operação mantém transação e rollback em caso de falha.

**Validação pendente:** revisão estática da ordem dos bloqueios. Não executei testes concorrentes com PostgreSQL; reproduzir criação e reagendamento simultâneos continua necessário para confirmar ausência de deadlock no ambiente real.

## 37. Substituição atômica de exceções de disponibilidade

**Arquivo:** `src/lib/api-routes.ts`, rota `POST /exceptions`.

**Achado:** a rota apagava a exceção existente e depois inseria a nova em operações separadas. Uma falha entre as duas operações podia remover a exceção anterior sem criar a substituta. O ID baseado em `Date.now()` também podia colidir em requisições simultâneas.

**Correção aplicada:**
- Exclusão e inserção agora acontecem na mesma transação, com rollback se qualquer etapa falhar.
- O ID usa `randomUUID()`.
- A rota valida data no formato `YYYY-MM-DD` e rejeita datas inexistentes, exige booleano explícito para `isBlocked` e valida início/fim em formato `HH:MM` para exceções parciais.
- Exceções de dia inteiro armazenam os horários como nulos.

**Limitação/validação:** a validação e a transação foram inspecionadas estaticamente. Não foram executados testes HTTP, concorrência nem integração PostgreSQL. Requisições simultâneas para o mesmo profissional/data ainda devem ser testadas para avaliar a consistência da substituição.


## 38. Política de senha no perfil e exposição de erros

**Arquivo:** `src/lib/api-routes.ts`.

**Achados:**
- A alteração de senha no perfil utilizava custo bcrypt 10, enquanto os fluxos de cadastro utilizam custo 12.
- A validação da nova senha não tinha limite superior, apesar de o login e o cadastro aceitarem no máximo 128 caracteres.
- O endpoint público `GET /tenants` devolvia a mensagem original da exceção do servidor no campo `details`, podendo revelar detalhes internos de banco/configuração.

**Correções aplicadas:**
- Hash da senha no perfil agora usa bcrypt com custo 12.
- A senha nova precisa ter entre 12 e 128 caracteres.
- A resposta pública de erro em `GET /tenants` agora é genérica; detalhes continuam fora da resposta HTTP.

**Validação pendente:** alterações revisadas estaticamente. Não executei testes de integração, nem medi o impacto de desempenho do custo bcrypt.

## 39. Limitação de rate limiting em múltiplas instâncias

**Arquivo:** `src/lib/rate-limiter.ts`.

**Achado:** o limitador mantém contadores em um `Map` local ao processo Node. Isso ajuda a limitar abuso em uma única instância, mas cada instância/serverless replica seu próprio contador. Assim, uma pessoa pode distribuir requisições entre instâncias e exceder o limite efetivo. Reinícios também zeram os contadores.

**Situação:** a limitação foi confirmada por inspeção do código, mas **não foi implementado um armazenamento compartilhado nesta etapa**. O repositório não apresenta, nos arquivos inspecionados, uma integração Redis ou serviço de rate limiting compartilhado pronta para uso. Introduzir um armazenamento novo sem confirmar infraestrutura, credenciais, política de falha e migração operacional poderia quebrar autenticação ou cadastro.

**Recomendação operacional:** antes de produção multi-instância, configurar um limitador compartilhado no gateway/plataforma ou adotar backend distribuído com operação atômica e política de indisponibilidade definida. Manter `trust proxy` restrito aos proxies confiáveis; não confiar diretamente em `X-Forwarded-For` enviado pelo cliente.

**Validação pendente:** não foram executados testes de carga distribuída. O rate limiter atual deve ser considerado defesa local, não proteção global contra abuso.


## 40. Script de sanitização não redefine mais senhas conhecidas

**Arquivo:** `src/scripts/sanitize.ts`, bloco de contas demonstrativas.

**Achado:** o script de sanitização redefinia, sempre que executado, as senhas de três contas de profissional para uma senha fixa conhecida (`12345678`) com bcrypt custo 10. Além de permitir acesso indevido às contas-modelo após uma execução operacional, isso contradizia a proteção já aplicada ao script de migração.

**Correção aplicada:**
- A criação de contas demonstrativas agora exige opt-in explícito (`SEED_DEMO_USERS=true`) e senha fornecida pelo operador (`SEED_DEMO_PASSWORD`) entre 12 e 128 caracteres.
- O hash usa bcrypt custo 12.
- As inserções usam `ON CONFLICT (id) DO NOTHING`; o script não redefine nem sobrescreve credenciais de contas existentes.
- Sem opt-in, a sanitização não cria nem redefine essas contas.

**Validação pendente:** alteração revisada estaticamente. Não executei o script contra banco real nem testes TypeScript. Como esse script também exclui registros por padrões de e-mail/nome e atualiza dados-modelo, ele deve ser revisado cuidadosamente e executado apenas após backup e confirmação explícita do ambiente-alvo.


## 41. Identificadores de agendamentos não previsíveis

**Arquivo:** `src/lib/api-routes.ts`, rota `POST /bookings`.

**Achado:** o identificador de um novo agendamento era formado apenas por `Date.now()`. Isso torna os IDs previsíveis e permite colisões quando requisições são processadas no mesmo milissegundo. As rotas autenticadas já verificam autorização, então previsibilidade não deve substituir a falha de autorização; ainda assim, IDs imprevisíveis reduzem enumeração e colisões acidentais.

**Correção aplicada:** o identificador agora usa `randomUUID()`, consistente com os demais fluxos corrigidos.

**Validação pendente:** inspeção estática do código alterado. Não executei teste de carga ou integração PostgreSQL para verificar criação simultânea de reservas.

## 42. Validação de certificado TLS da conexão PostgreSQL

**Arquivo:** `src/lib/db.ts`, configuração do pool PostgreSQL.

**Achado:** a conexão exigia TLS, mas configurava `rejectUnauthorized: false`. Isso desabilita a validação da cadeia de certificados do servidor. Em uma rede ou ambiente comprometido, a aplicação poderia aceitar um endpoint impostor e expor credenciais/dados da conexão.

**Correção aplicada:** a configuração agora usa `rejectUnauthorized: true`, mantendo TLS e exigindo certificado válido. A configuração presume certificados emitidos por uma autoridade confiável pelo runtime, como os certificados públicos usados normalmente pelo Neon.

**Impacto operacional / validação pendente:** ambientes PostgreSQL com certificado privado ou autoassinado precisam configurar a CA confiável no runtime; não devem voltar a desabilitar a validação como solução permanente. Não foi possível testar a conexão contra Neon nem contra banco local nesta sessão. Confirmar a conectividade no ambiente de staging antes de promover a branch.

## 43. Confirmação explícita antes da sanitização destrutiva

**Arquivo:** `src/scripts/sanitize.ts`, início de `sanitizeDatabase()`.

**Achado:** o script altera os tenants de demonstração, remove usuários/profissionais/agendamentos por padrões de e-mail e nome e exclui serviços por regras de limpeza. Antes desta correção, bastava executá-lo com acesso ao banco para iniciar essas alterações; não havia uma confirmação de intenção que diferenciasse execução acidental de uma operação planejada.

**Correção aplicada:** o script agora aborta antes de abrir conexão com o banco, a menos que `CONFIRM_SANITIZE_DATABASE=true` esteja explicitamente definido. A mensagem de erro instrui o operador a conferir `DATABASE_URL` e fazer backup.

**Limitação:** essa variável é uma proteção contra execução acidental, não uma autorização de segurança forte contra alguém que já controla o ambiente. O script ainda deve ser executado somente por operadores autorizados, após revisar o alvo e confirmar o backup. Não executei a sanitização nem testes contra banco real.


## Correções da rodada de dezembro de 2026

### 18. Titularidade de agendamentos por identidade autenticada
- Adicionada a coluna opcional `bookings.client_user_id`, com FK para `users.id` e índice. Reservas antigas e reservas de visitantes permanecem com vínculo nulo; não são automaticamente reivindicadas pelo e-mail.
- A criação pública continua aceitando visitantes. Quando um token é enviado, ele é validado; somente uma conta cliente pode criar a reserva e o e-mail informado precisa corresponder ao e-mail atual dessa conta.
- Reservas criadas por cliente autenticado gravam o ID da conta em `client_user_id`.
- As listagens `/bookings` e `/bookings/my`, o cancelamento e o reagendamento agora usam `client_user_id`/ID autenticado. O e-mail deixou de ser prova de propriedade.
- Reservas antigas/guest não vinculadas não podem ser consultadas ou canceladas por uma conta criada posteriormente com o mesmo e-mail. O profissional responsável continua podendo gerenciá-las.
- Testes de integração cobrem tentativa de reivindicar/cancelar/reagendar reserva guest por e-mail, listagens isoladas por ID de usuário e tentativa de criar reserva usando e-mail de terceiro.


- **Limite conhecido:** esta rodada não adiciona envio/validação de código por e-mail; o cadastro com senha ainda não prova que a pessoa controla o endereço informado. Isso não permite reivindicar reservas guest nem acessar reservas de outra conta, pois a autorização agora depende de `client_user_id`. Se a aplicação precisar marcar e-mail como verificado ou enviar notificações sensíveis, deve-se implementar um fluxo separado com token de uso único e provedor de e-mail configurado.

### 19. Rate limiting compartilhado no PostgreSQL
- Substituído o mapa em memória por UPSERT atômico em `rate_limit_counters`, com escopos independentes para autenticação, criação de reservas e criação de estabelecimentos.
- O identificador do IP é armazenado como hash SHA-256; o endereço IP bruto não é persistido.
- O contador é compartilhado por todas as instâncias que usam o mesmo PostgreSQL. Falha do armazenamento retorna HTTP 503 (fail closed); excesso retorna HTTP 429 e `Retry-After`.
- Registros expirados são removidos oportunisticamente. O Express confia somente em um salto de proxy, correspondente ao ingress gerenciado da implantação Vercel; essa configuração deve ser reavaliada se a topologia de hospedagem mudar.
- Teste de integração envia tentativas repetidas ao login e verifica HTTP 429.

### 20. Migração e operação
- `npm run db:migrate` cria de forma idempotente a coluna/índice de titularidade e a tabela/índice de rate limiting.
- **A migração precisa ser aplicada ao banco antes de ativar o novo código**. Esta branch não executou migração em Neon nem acessou dados de produção.
- As reservas legadas ficam sem titular autenticado até existir um fluxo seguro de verificação/associação. Não foi feita associação automática pelo e-mail.
