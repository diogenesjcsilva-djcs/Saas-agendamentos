# Convites de acesso para profissionais

O fluxo de convites usa o e-mail do profissional já cadastrado no Financeiro. O administrador não define nem envia senha: o profissional cria a própria senha ao aceitar o convite.

## Configuração de e-mail

Configure as variáveis no ambiente da aplicação (Vercel), sem incluí-las no repositório:

- `APP_BASE_URL=https://useagendeai.vercel.app`
- `SMTP_HOST=smtp.gmail.com`
- `SMTP_PORT=465`
- `SMTP_SECURE=true`
- `SMTP_USER=<endereço Gmail remetente>`
- `SMTP_PASS=<senha de app Google>`
- `SMTP_FROM=UseAgendeAI <endereço Gmail remetente>`

Para Gmail, a conta remetente precisa ter a verificação em duas etapas ativada e uma senha de app criada em https://myaccount.google.com/apppasswords. Use a senha de app, não a senha normal da conta Google. Não compartilhe nem registre esse segredo em issues, commits ou conversas.

O envio usa TLS com validação de certificado. O sistema não aceita SMTP sem TLS. Se a configuração estiver ausente ou o envio falhar, o convite recém-criado é revogado e a API informa que não foi possível enviar.

## Regras do convite

- Token aleatório de alta entropia; somente o SHA-256 é persistido.
- Validade de 48 horas e uso único.
- Reenvio revoga convites anteriores ainda pendentes.
- Convite é vinculado ao tenant, ao profissional e ao administrador emissor.
- O e-mail precisa continuar igual ao cadastrado no profissional no momento da ativação.
- Um profissional pode ter no máximo uma conta de usuário vinculada.
- A conta é criada com `role=provider`, `tenant_id` e `provider_id` definidos pelo servidor.
- Profissional inativo não consegue aceitar convites, iniciar sessão ou manter acesso por token antigo.
- Revogar convite não remove dados financeiros nem registros do profissional.

## Migration e implantação

A migration é independente e não é executada automaticamente no deploy. Após revisão e autorização explícita, aplicar em ambiente de teste e depois no ambiente escolhido:

```bash
npm run db:migrate:professional-access
```

O rollback remove a tabela de convites e o índice de unicidade:

```bash
npm run db:rollback:professional-access
```

O rollback não deve ser usado após convites ou contas terem sido criados sem antes avaliar o impacto operacional. A migration também interrompe a aplicação se encontrar mais de uma conta já vinculada ao mesmo profissional, para evitar escolher ou apagar contas automaticamente.
