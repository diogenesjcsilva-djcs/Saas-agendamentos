import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const baseUrl = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000/api';
const db = new pg.Client({
  connectionString: process.env.TEST_DATABASE_URL || process.env.DATABASE_URL,
  ssl: process.env.TEST_DATABASE_SSL === 'false' || process.env.DATABASE_SSL === 'false'
    ? false : { rejectUnauthorized: true }
});
let tenantA, tenantB, tokenA, tokenB, providerA, providerB, providerARecife;

async function request(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: 'Bearer ' + token } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { response, data };
}

async function createTenant(label) {
  const suffix = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const result = await request('/tenants', { method: 'POST', body: {
    name: 'Transactions API ' + label,
    slug: 'transactions-api-' + label + '-' + suffix,
    description: 'Isolated transactions API integration test',
    themeColor: 'indigo',
    ownerName: 'Transactions owner ' + label,
    email: 'transactions-' + label + '-' + suffix + '@example.test',
    password: 'Transactions-API-Integration-2026!'
  }});
  assert.equal(result.response.status, 201, JSON.stringify(result.data));
  return result.data;
}

before(async () => {
  await db.connect();
  const [a, b] = await Promise.all([createTenant('alpha'), createTenant('beta')]);
  tenantA = a.tenant;
  tenantB = b.tenant;
  tokenA = a.token;
  tokenB = b.token;
  providerA = (await request('/auth/me', { token: tokenA })).data.user.providerId;
  providerB = (await request('/auth/me', { token: tokenB })).data.user.providerId;
  providerARecife = 'provider-transactions-recife-' + Date.now();
  await db.query(
    "INSERT INTO providers (id, tenant_id, name, email, time_zone) VALUES ($1,$2,$3,$4,'America/Recife')",
    [providerARecife, tenantA.id, 'Transactions Recife', providerARecife + '@example.test']
  );
});

after(async () => {
  try {
    const ids = [tenantA?.id, tenantB?.id].filter(Boolean);
    if (ids.length) {
      await db.query('DELETE FROM commission_closure_items WHERE tenant_id = ANY($1::text[])', [ids]);
      await db.query('DELETE FROM commission_closures WHERE tenant_id = ANY($1::text[])', [ids]);
      await db.query('DELETE FROM transactions WHERE tenant_id = ANY($1::text[])', [ids]);
      await db.query('DELETE FROM bookings WHERE tenant_id = ANY($1::text[])', [ids]);
      await db.query('DELETE FROM commission_rules WHERE tenant_id = ANY($1::text[])', [ids]);
      await db.query('DELETE FROM users WHERE tenant_id = ANY($1::text[])', [ids]);
      await db.query('DELETE FROM providers WHERE tenant_id = ANY($1::text[])', [ids]);
      await db.query('DELETE FROM tenants WHERE id = ANY($1::text[])', [ids]);
    }
  } finally {
    await db.end();
  }
});

test('POST creates manual transactions with JWT tenant scope and validates cents/enums', async () => {
  const created = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'receita',
    amountCents: 12550,
    category: 'servico',
    description: 'Receita avulsa',
    incurredAt: '2024-01-15T08:30:00.000Z',
    tenantId: tenantB.id
  }});
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.tenantId, tenantA.id);
  assert.equal(created.data.professionalId, providerA);
  assert.equal(created.data.amountCents, 12550);
  assert.equal(created.data.status, 'pendente');
  assert.equal(created.data.appointmentId, null);

  const invalidAmount = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'despesa', amountCents: 0, category: 'material'
  }});
  assert.equal(invalidAmount.response.status, 400);

  const invalidType = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'transferencia', amountCents: 100, category: 'material'
  }});
  assert.equal(invalidType.response.status, 400);

  const foreignProfessional = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'despesa', amountCents: 100, category: 'material', professionalId: providerB
  }});
  assert.equal(foreignProfessional.response.status, 404);
});

test('GET filters transactions using the selected professional local timezone', async () => {
  await db.query("UPDATE providers SET time_zone='America/Los_Angeles' WHERE id=$1 AND tenant_id=$2", [providerA, tenantA.id]);
  const first = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'receita', amountCents: 9900, category: 'servico', incurredAt: '2024-01-15T07:30:00.000Z'
  }});
  const second = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'receita', amountCents: 20000, category: 'servico', incurredAt: '2024-01-15T08:30:00.000Z'
  }});
  assert.equal(first.response.status, 201);
  assert.equal(second.response.status, 201);

  const day = await request(
    '/financeiro/transactions?type=receita&status=pendente&professionalId=' +
      encodeURIComponent(providerA) + '&periodStart=2024-01-15&periodEnd=2024-01-15',
    { token: tokenA }
  );
  assert.equal(day.response.status, 200, JSON.stringify(day.data));
  assert.ok(day.data.some(item => item.id === second.data.id));
  assert.ok(!day.data.some(item => item.id === first.data.id));

  const recifeTransaction = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'receita', amountCents: 4500, category: 'servico', professionalId: providerARecife,
    incurredAt: '2024-01-15T05:30:00.000Z'
  }});
  assert.equal(recifeTransaction.response.status, 201);
  const allProfessionalsDay = await request(
    '/financeiro/transactions?periodStart=2024-01-15&periodEnd=2024-01-15',
    { token: tokenA }
  );
  assert.equal(allProfessionalsDay.response.status, 200, JSON.stringify(allProfessionalsDay.data));
  assert.ok(allProfessionalsDay.data.some(item => item.id === recifeTransaction.data.id),
    'the no-professional filter must use Recife local date for the Recife professional');
  assert.ok(!allProfessionalsDay.data.some(item => item.id === first.data.id),
    'the no-professional filter must use Los Angeles local date for the Los Angeles professional');

  const invalidRange = await request('/financeiro/transactions?periodStart=2024-02-02&periodEnd=2024-01-01', { token: tokenA });
  assert.equal(invalidRange.response.status, 400);
});

test('PATCH confirms or cancels only pending transactions and enforces tenant isolation', async () => {
  const created = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'receita', amountCents: 5000, category: 'servico'
  }});
  assert.equal(created.response.status, 201);

  const foreign = await request('/financeiro/transactions/' + created.data.id, {
    method: 'PATCH', token: tokenB, body: { status: 'pago', paymentMethod: 'pix' }
  });
  assert.equal(foreign.response.status, 404);

  const missingMethod = await request('/financeiro/transactions/' + created.data.id, {
    method: 'PATCH', token: tokenA, body: { status: 'pago' }
  });
  assert.equal(missingMethod.response.status, 400);

  const paid = await request('/financeiro/transactions/' + created.data.id, {
    method: 'PATCH', token: tokenA, body: { status: 'pago', paymentMethod: 'pix' }
  });
  assert.equal(paid.response.status, 200, JSON.stringify(paid.data));
  assert.equal(paid.data.status, 'pago');
  assert.equal(paid.data.paymentMethod, 'pix');

  const duplicateTransition = await request('/financeiro/transactions/' + created.data.id, {
    method: 'PATCH', token: tokenA, body: { status: 'cancelado' }
  });
  assert.equal(duplicateTransition.response.status, 409);

  const filtered = await request('/financeiro/transactions?status=pago&paymentMethod=pix', { token: tokenA });
  assert.equal(filtered.response.status, 200);
  assert.ok(filtered.data.some(item => item.id === created.data.id));
});

test('PATCH edits only pending manual expenses and keeps tenant isolation', async () => {
  const expense = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'despesa', amountCents: 3200, category: 'material', description: 'Compra inicial'
  }});
  assert.equal(expense.response.status, 201);

  const foreign = await request('/financeiro/transactions/' + expense.data.id, {
    method: 'PATCH', token: tokenB, body: {
      amountCents: 4500, category: 'material', description: 'Alteração indevida',
      incurredAt: '2024-02-01T15:00:00.000Z', professionalId: providerB
    }
  });
  assert.equal(foreign.response.status, 404);

  const edited = await request('/financeiro/transactions/' + expense.data.id, {
    method: 'PATCH', token: tokenA, body: {
      amountCents: 4500, category: 'equipamento', description: 'Compra corrigida',
      incurredAt: '2024-02-01T15:00:00.000Z', professionalId: providerA
    }
  });
  assert.equal(edited.response.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.amountCents, 4500);
  assert.equal(edited.data.category, 'equipamento');
  assert.equal(edited.data.description, 'Compra corrigida');

  const revenue = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'receita', amountCents: 7000, category: 'avulsa'
  }});
  const deniedRevenue = await request('/financeiro/transactions/' + revenue.data.id, {
    method: 'PATCH', token: tokenA, body: {
      amountCents: 8000, category: 'avulsa', description: 'Não editar',
      incurredAt: '2024-02-01T15:00:00.000Z', professionalId: providerA
    }
  });
  assert.equal(deniedRevenue.response.status, 409);

  const paid = await request('/financeiro/transactions/' + expense.data.id, {
    method: 'PATCH', token: tokenA, body: { status: 'pago', paymentMethod: 'pix' }
  });
  assert.equal(paid.response.status, 200);
  const deniedPaidEdit = await request('/financeiro/transactions/' + expense.data.id, {
    method: 'PATCH', token: tokenA, body: {
      amountCents: 9000, category: 'equipamento', description: 'Já pago',
      incurredAt: '2024-02-01T15:00:00.000Z', professionalId: providerA
    }
  });
  assert.equal(deniedPaidEdit.response.status, 409);
});

test('CSV export uses active filters, professional timezones, UTF-8 BOM and tenant isolation', async () => {
  await db.query("UPDATE providers SET time_zone='America/Los_Angeles' WHERE id=$1 AND tenant_id=$2", [providerA, tenantA.id]);

  const previousLocalDay = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'receita', amountCents: 9900, category: 'servico', professionalId: providerA,
    incurredAt: '2024-01-15T07:30:00.000Z'
  }});
  const includedLosAngeles = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'receita', amountCents: 12550, category: '=formula', description: 'Receita "especial"; janeiro',
    professionalId: providerA, incurredAt: '2024-01-15T08:30:00.000Z'
  }});
  const includedRecife = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'receita', amountCents: 4500, category: 'servico', professionalId: providerARecife,
    incurredAt: '2024-01-15T05:30:00.000Z'
  }});
  const excludedExpense = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'despesa', amountCents: 3200, category: 'material', professionalId: providerA,
    incurredAt: '2024-01-15T08:45:00.000Z'
  }});
  const foreignTenant = await request('/financeiro/transactions', { method: 'POST', token: tokenB, body: {
    type: 'receita', amountCents: 8800, category: 'servico',
    incurredAt: '2024-01-15T12:00:00.000Z'
  }});
  for (const created of [previousLocalDay, includedLosAngeles, includedRecife, excludedExpense, foreignTenant]) {
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
  }

  const exported = await request(
    '/financeiro/transactions/export?from=2024-01-15&to=2024-01-15&type=receita&status=pendente',
    { token: tokenA }
  );
  assert.equal(exported.response.status, 200, String(exported.data));
  assert.match(exported.response.headers.get('content-type') || '', /text\/csv; charset=utf-8/i);
  assert.match(exported.response.headers.get('content-disposition') || '', /transacoes-2024-01-15-2024-01-15\.csv/);
  assert.ok(exported.data.charCodeAt(0) === 0xFEFF, 'CSV must start with UTF-8 BOM');
  assert.match(exported.data, /Data;Descrição;Categoria;Tipo;Valor \(R\$\);Forma de pagamento;Status;Profissional/);
  assert.match(exported.data, /15\/01\/2024 00:30:00/);
  assert.match(exported.data, /15\/01\/2024 02:30:00/);
  assert.match(exported.data, /125,50/);
  assert.match(exported.data, /'=?formula/);
  assert.match(exported.data, /Receita ""especial""; janeiro/);
  assert.ok(!exported.data.includes(previousLocalDay.data.id));
  assert.ok(!exported.data.includes(excludedExpense.data.id));
  assert.ok(!exported.data.includes(foreignTenant.data.id));

  const missingRange = await request('/financeiro/transactions/export?from=2024-01-15', { token: tokenA });
  assert.equal(missingRange.response.status, 400);
  const reversedRange = await request('/financeiro/transactions/export?from=2024-02-02&to=2024-01-01', { token: tokenA });
  assert.equal(reversedRange.response.status, 400);
});

test('DELETE is restricted to manual expenses and tenant-owned records', async () => {
  const expense = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'despesa', amountCents: 3200, category: 'material'
  }});
  assert.equal(expense.response.status, 201);

  const foreign = await request('/financeiro/transactions/' + expense.data.id, {
    method: 'DELETE', token: tokenB
  });
  assert.equal(foreign.response.status, 404);

  const deleted = await request('/financeiro/transactions/' + expense.data.id, {
    method: 'DELETE', token: tokenA
  });
  assert.equal(deleted.response.status, 200);
  assert.equal(deleted.data.success, true);

  const revenue = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'receita', amountCents: 8000, category: 'avulsa'
  }});
  const deniedRevenue = await request('/financeiro/transactions/' + revenue.data.id, {
    method: 'DELETE', token: tokenA
  });
  assert.equal(deniedRevenue.response.status, 409);

  const commission = await request('/financeiro/transactions', { method: 'POST', token: tokenA, body: {
    type: 'despesa', amountCents: 1200, category: 'comissao'
  }});
  const deniedCommission = await request('/financeiro/transactions/' + commission.data.id, {
    method: 'DELETE', token: tokenA
  });
  assert.equal(deniedCommission.response.status, 409);
});
