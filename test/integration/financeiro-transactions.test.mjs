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
  // Integration cases share one client IP; reset the isolated test limiter window between scenarios.
  await db.query('DELETE FROM rate_limit_counters');
  await db.query("UPDATE providers SET time_zone='America/Los_Angeles' WHERE id=$1 AND tenant_id=$2", [providerA, tenantA.id]);
  const suffix = Date.now();
  const ids = [
    'csv-previous-' + suffix,
    'csv-los-angeles-' + suffix,
    'csv-recife-' + suffix,
    'csv-expense-' + suffix,
    'csv-foreign-' + suffix
  ];
  await db.query(
    'INSERT INTO transactions (id, tenant_id, type, amount_cents, status, professional_id, category, description, incurred_at) VALUES ' +
    "($1,$2,'receita',9900,'pendente',$3,'servico',NULL,'2024-01-15T07:30:00.000Z')," +
    "($4,$2,'receita',12550,'pendente',$3,'=formula','Receita \"especial\"; janeiro','2024-01-15T08:30:00.000Z')," +
    "($5,$2,'receita',4500,'pendente',$6,'servico',NULL,'2024-01-15T05:30:00.000Z')," +
    "($7,$2,'despesa',3200,'pendente',$3,'material',NULL,'2024-01-15T08:45:00.000Z')," +
    "($8,$9,'receita',8800,'pendente',$10,'servico',NULL,'2024-01-15T12:00:00.000Z')",
    [ids[0], tenantA.id, providerA, ids[1], ids[2], providerARecife, ids[3], ids[4], tenantB.id, providerB]
  );

  const exportResponse = await fetch(
    baseUrl + '/financeiro/transactions/export?from=2024-01-15&to=2024-01-15&type=receita&status=pendente',
    { headers: { authorization: 'Bearer ' + tokenA } }
  );
  const exportBytes = new Uint8Array(await exportResponse.arrayBuffer());
  assert.equal(exportResponse.status, 200);
  assert.ok((exportResponse.headers.get('content-type') || '').includes('text/csv; charset=utf-8'));
  assert.ok((exportResponse.headers.get('content-disposition') || '').includes('transacoes-2024-01-15-2024-01-15.csv'));
  assert.deepEqual(Array.from(exportBytes.slice(0, 3)), [0xEF, 0xBB, 0xBF], 'CSV must start with UTF-8 BOM');
  const csv = new TextDecoder().decode(exportBytes.slice(3));
  assert.ok(csv.includes('"Data";"Descrição";"Categoria";"Tipo";"Valor (R$)";"Forma de pagamento";"Status";"Profissional"'));
  assert.ok(csv.includes('15/01/2024 00:30:00'));
  assert.ok(csv.includes('15/01/2024 02:30:00'));
  assert.match(csv, /125,50/);
  assert.ok(csv.includes("'=formula"), 'spreadsheet formulas in text cells must be neutralized');
  assert.ok(csv.includes('Receita ""especial""; janeiro'), 'CSV quotes and separators must be escaped');
  assert.ok(!csv.includes('99,00'), 'Los Angeles transaction on the previous local day must be excluded');
  assert.ok(!csv.includes('material'), 'active type filter must exclude expenses');
  assert.ok(!csv.includes('88,00'), 'transactions from another tenant must never be exported');
});

test('DELETE is restricted to manual expenses and tenant-owned records', async () => {
  await db.query('DELETE FROM rate_limit_counters');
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


test('finance dashboard aggregates by professional timezone and isolates tenants', async () => {
  await db.query('DELETE FROM rate_limit_counters');
  await db.query("UPDATE providers SET time_zone='America/Los_Angeles' WHERE id=$1 AND tenant_id=$2", [providerA, tenantA.id]);
  const suffix = Date.now();
  const ids = ['dashboard-revenue-' + suffix, 'dashboard-expense-' + suffix, 'dashboard-old-day-' + suffix, 'dashboard-upcoming-' + suffix, 'dashboard-foreign-' + suffix];
  await db.query(
    'INSERT INTO transactions (id,tenant_id,type,amount_cents,status,professional_id,category,description,incurred_at) VALUES ' +
    "($1,$2,'receita',12550,'pago',$3,'servico','Receita paga','2024-01-15T08:30:00.000Z')," +
    "($4,$2,'despesa',3200,'pago',$3,'material','Despesa paga','2024-01-15T08:45:00.000Z')," +
    "($5,$2,'receita',9900,'pago',$3,'servico','Dia anterior','2024-01-15T07:30:00.000Z')," +
    "($6,$2,'receita',5000,'pendente',$3,'servico','Próximo recebimento',NOW() + interval '2 days')," +
    "($7,$8,'receita',8800,'pago',$9,'servico','Outro tenant','2024-01-15T12:00:00.000Z')",
    [ids[0], tenantA.id, providerA, ids[1], ids[2], ids[3], ids[4], tenantB.id, providerB]
  );
  const response = await request(
    '/financeiro/dashboard?professionalId=' + encodeURIComponent(providerA) + '&from=2024-01-15&to=2024-01-15',
    { token: tokenA }
  );
  assert.equal(response.response.status, 200, JSON.stringify(response.data));
  assert.equal(response.data.professional.timeZone, 'America/Los_Angeles');
  assert.equal(response.data.summary.periodRevenueCents, 12550);
  assert.equal(response.data.summary.periodExpenseCents, 3200);
  assert.equal(response.data.summary.periodBalanceCents, 9350);
  assert.equal(response.data.trend.length, 1);
  assert.equal(response.data.trend[0].date, '2024-01-15');
  assert.equal(response.data.trend[0].revenueCents, 12550);
  assert.equal(response.data.trend[0].expenseCents, 3200);
  assert.ok(response.data.upcomingReceivables.some(item => item.id === ids[3]));
  assert.ok(!response.data.trend.some(item => item.revenueCents === 8800), 'other tenant data must not leak');
  const foreignProfessional = await request(
    '/financeiro/dashboard?professionalId=' + encodeURIComponent(providerB) + '&from=2024-01-15&to=2024-01-15',
    { token: tokenA }
  );
  assert.equal(foreignProfessional.response.status, 404);
});
