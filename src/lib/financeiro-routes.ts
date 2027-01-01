import { randomUUID } from 'node:crypto';
import { NextFunction, Response, Router } from 'express';
import { pool } from './db.js';
import { authMiddleware, AuthenticatedRequest } from './auth-middleware.js';
import { createRateLimiter } from './rate-limiter.js';

const router = Router();
function tenantAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const user = req.user;
  if (!user || user.role !== 'provider' || !user.tenantId || !user.isTenantAdmin) {
    return res.status(403).json({ error: 'Apenas o administrador do estabelecimento pode gerenciar profissionais e comissões.' });
  }
  return next();
}
router.use(authMiddleware);
router.use(tenantAdmin);

const transactionRateLimiter = createRateLimiter(60 * 1000, 30, 'Muitas operações financeiras. Aguarde um minuto antes de tentar novamente.', 'financeiro-transactions');
router.use('/transactions', transactionRateLimiter);

const validEmail = (v: unknown): v is string => typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
const validPercent = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
const validDate = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00.000Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const validZone = (v: unknown): v is string => {
  if (typeof v !== 'string' || !v.trim() || v.length > 100) return false;
  try { new Intl.DateTimeFormat('pt-BR', { timeZone: v }).format(new Date()); return true; } catch { return false; }
};
const professionalColumns = 'id, tenant_id AS "tenantId", category_id AS "categoryId", name, email, bio, avatar_url AS "avatarUrl", service_location_type AS "serviceLocationType", COALESCE(time_zone, \'America/Recife\') AS "timeZone", commission_default AS "commissionDefault", active';

router.get('/profissionais', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await pool.query('SELECT ' + professionalColumns + ' FROM providers WHERE tenant_id = $1 ORDER BY name, id', [req.user!.tenantId]);
    res.json(result.rows.map(r => ({ ...r, commissionDefault: Number(r.commissionDefault) })));
  } catch {
    res.status(500).json({ error: 'Não foi possível listar os profissionais.' });
  }
});

router.post('/profissionais', async (req: AuthenticatedRequest, res: Response) => {
  const b = req.body ?? {};
  if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 120 || !validEmail(b.email) ||
      (b.bio != null && (typeof b.bio !== 'string' || b.bio.length > 2000)) ||
      (b.categoryId != null && (typeof b.categoryId !== 'string' || !b.categoryId.trim())) ||
      (b.serviceLocationType !== undefined && !['own_space', 'at_client', 'both'].includes(b.serviceLocationType)) ||
      (b.timeZone !== undefined && !validZone(b.timeZone)) ||
      (b.commissionDefault !== undefined && !validPercent(b.commissionDefault))) {
    return res.status(400).json({ error: 'Dados do profissional inválidos.' });
  }
  try {
    const result = await pool.query(
      'INSERT INTO providers (id, tenant_id, category_id, name, email, bio, service_location_type, time_zone, commission_default, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE) RETURNING ' + professionalColumns,
      ['provider-' + randomUUID(), req.user!.tenantId, b.categoryId || null, b.name.trim(), b.email.trim().toLowerCase(), b.bio?.trim() || '', b.serviceLocationType || 'own_space', b.timeZone || 'America/Recife', b.commissionDefault ?? 0]
    );
    res.status(201).json({ ...result.rows[0], commissionDefault: Number(result.rows[0].commissionDefault) });
  } catch (error) {
    if ((error as { code?: string }).code === '23503') return res.status(400).json({ error: 'Categoria inválida.' });
    res.status(500).json({ error: 'Não foi possível criar o profissional.' });
  }
});

router.patch('/profissionais/:id', async (req: AuthenticatedRequest, res: Response) => {
  const b = req.body ?? {};
  const definitions: Record<string, (v: unknown) => boolean> = {
    name: v => typeof v === 'string' && !!v.trim() && v.length <= 120,
    email: validEmail,
    avatarUrl: v => v === null || (typeof v === 'string' && v.length <= 1000),
    bio: v => typeof v === 'string' && v.length <= 2000,
    categoryId: v => v === null || (typeof v === 'string' && !!v.trim()),
    serviceLocationType: v => ['own_space', 'at_client', 'both'].includes(String(v)),
    timeZone: validZone,
    commissionDefault: validPercent,
    active: v => typeof v === 'boolean'
  };
  const columns: Record<string, string> = { name: 'name', email: 'email', bio: 'bio', avatarUrl: 'avatar_url', categoryId: 'category_id', serviceLocationType: 'service_location_type', timeZone: 'time_zone', commissionDefault: 'commission_default', active: 'active' };
  const entries = Object.entries(b).filter(([key]) => key in columns);
  if (!entries.length || entries.some(([key, value]) => !definitions[key](value))) return res.status(400).json({ error: 'Campos de atualização inválidos.' });
  try {
    if (entries.some(([key]) => key === 'email')) {
      const linkedUser = await pool.query('SELECT 1 FROM users WHERE provider_id=$1 AND tenant_id=$2 LIMIT 1', [req.params.id, req.user!.tenantId]);
      if (linkedUser.rowCount) return res.status(409).json({ error: 'O e-mail da conta vinculada deve ser alterado nas configurações de acesso.' });
    }
    if (entries.some(([key, value]) => key === 'active' && value === false)) {
      const owner = await pool.query('SELECT 1 FROM users WHERE provider_id=$1 AND tenant_id=$2 AND is_tenant_admin=TRUE LIMIT 1', [req.params.id, req.user!.tenantId]);
      if (owner.rowCount) return res.status(409).json({ error: 'O profissional vinculado ao administrador principal não pode ser desativado.' });
    }
    const values: unknown[] = [req.params.id, req.user!.tenantId];
    const assignments = entries.map(([key, value], i) => {
      values.push(key === 'email' ? String(value).trim().toLowerCase() : key === 'name' ? String(value).trim() : value);
      return columns[key] + '=$' + (i + 3);
    });
    const result = await pool.query('UPDATE providers SET ' + assignments.join(', ') + ' WHERE id=$1 AND tenant_id=$2 RETURNING ' + professionalColumns, values);
    if (!result.rowCount) return res.status(404).json({ error: 'Profissional não encontrado neste estabelecimento.' });
    res.json({ ...result.rows[0], commissionDefault: Number(result.rows[0].commissionDefault) });
  } catch {
    res.status(500).json({ error: 'Não foi possível atualizar o profissional.' });
  }
});

router.delete('/profissionais/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const owner = await pool.query('SELECT 1 FROM users WHERE provider_id=$1 AND tenant_id=$2 AND is_tenant_admin=TRUE LIMIT 1', [req.params.id, req.user!.tenantId]);
    if (owner.rowCount) return res.status(409).json({ error: 'O administrador principal não pode ser desativado.' });
    const result = await pool.query('UPDATE providers SET active=FALSE WHERE id=$1 AND tenant_id=$2 RETURNING id, active', [req.params.id, req.user!.tenantId]);
    if (!result.rowCount) return res.status(404).json({ error: 'Profissional não encontrado neste estabelecimento.' });
    res.json({ success: true, ...result.rows[0] });
  } catch {
    res.status(500).json({ error: 'Não foi possível desativar o profissional.' });
  }
});

router.get('/regras-comissao', async (req: AuthenticatedRequest, res: Response) => {
  const id = req.query.professionalId;
  if (id !== undefined && (typeof id !== 'string' || !id.trim())) return res.status(400).json({ error: 'Filtro inválido.' });
  try {
    const result = await pool.query(
      'SELECT cr.id, cr.professional_id AS "professionalId", cr.percentage, cr.effective_from AS "effectiveFrom", cr.created_at AS "createdAt" FROM commission_rules cr JOIN providers p ON p.id=cr.professional_id AND p.tenant_id=cr.tenant_id WHERE cr.tenant_id=$1 AND ($2::text IS NULL OR cr.professional_id=$2) ORDER BY cr.professional_id, cr.effective_from DESC',
      [req.user!.tenantId, id || null]
    );
    res.json(result.rows.map(r => ({ ...r, percentage: Number(r.percentage) })));
  } catch {
    res.status(500).json({ error: 'Não foi possível listar as regras.' });
  }
});

router.post('/regras-comissao', async (req: AuthenticatedRequest, res: Response) => {
  const { professionalId, percentage, effectiveFrom } = req.body ?? {};
  if (typeof professionalId !== 'string' || !professionalId.trim() || !validPercent(percentage) || !validDate(effectiveFrom)) return res.status(400).json({ error: 'Profissional, percentual ou vigência inválidos.' });
  try {
    const p = await pool.query('SELECT ((NOW() AT TIME ZONE COALESCE(time_zone, \'America/Recife\'))::date)::text AS today FROM providers WHERE id=$1 AND tenant_id=$2 AND active=TRUE', [professionalId, req.user!.tenantId]);
    if (!p.rowCount) return res.status(404).json({ error: 'Profissional ativo não encontrado.' });
    if (effectiveFrom < String(p.rows[0].today).slice(0, 10)) return res.status(400).json({ error: 'A vigência não pode ser retroativa.' });
    const result = await pool.query('INSERT INTO commission_rules (id,tenant_id,professional_id,percentage,effective_from) VALUES ($1,$2,$3,$4,$5) RETURNING id, professional_id AS "professionalId", percentage, effective_from AS "effectiveFrom", created_at AS "createdAt"', ['commission-rule-' + randomUUID(), req.user!.tenantId, professionalId, percentage, effectiveFrom]);
    res.status(201).json({ ...result.rows[0], percentage: Number(result.rows[0].percentage) });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') return res.status(409).json({ error: 'Já existe uma regra para essa data de vigência.' });
    res.status(500).json({ error: 'Não foi possível criar a regra.' });
  }
});

router.patch('/regras-comissao/:id', async (req: AuthenticatedRequest, res: Response) => {
  const { percentage } = req.body ?? {};
  if (!validPercent(percentage)) return res.status(400).json({ error: 'Percentual inválido.' });
  try {
    const r = await pool.query(
      'UPDATE commission_rules cr SET percentage=$3 FROM providers p WHERE cr.id=$1 AND cr.tenant_id=$2 AND p.id=cr.professional_id AND p.tenant_id=cr.tenant_id AND cr.effective_from > (NOW() AT TIME ZONE COALESCE(p.time_zone, \'America/Recife\'))::date RETURNING cr.id, cr.professional_id AS "professionalId", cr.percentage, cr.effective_from AS "effectiveFrom"',
      [req.params.id, req.user!.tenantId, percentage]
    );
    if (!r.rowCount) {
      const exists = await pool.query('SELECT 1 FROM commission_rules WHERE id=$1 AND tenant_id=$2', [req.params.id, req.user!.tenantId]);
      return res.status(exists.rowCount ? 409 : 404).json({ error: exists.rowCount ? 'Regra vigente é imutável; crie uma nova.' : 'Regra não encontrada.' });
    }
    res.json({ ...r.rows[0], percentage: Number(r.rows[0].percentage) });
  } catch {
    res.status(500).json({ error: 'Não foi possível atualizar a regra.' });
  }
});

router.delete('/regras-comissao/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const r = await pool.query(
      'DELETE FROM commission_rules cr USING providers p WHERE cr.id=$1 AND cr.tenant_id=$2 AND p.id=cr.professional_id AND p.tenant_id=cr.tenant_id AND cr.effective_from > (NOW() AT TIME ZONE COALESCE(p.time_zone, \'America/Recife\'))::date RETURNING cr.id',
      [req.params.id, req.user!.tenantId]
    );
    if (!r.rowCount) {
      const exists = await pool.query('SELECT 1 FROM commission_rules WHERE id=$1 AND tenant_id=$2', [req.params.id, req.user!.tenantId]);
      return res.status(exists.rowCount ? 409 : 404).json({ error: exists.rowCount ? 'Regra vigente não pode ser removida.' : 'Regra não encontrada.' });
    }
    res.json({ success: true, id: r.rows[0].id });
  } catch {
    res.status(500).json({ error: 'Não foi possível remover a regra.' });
  }
});

router.get('/fechamentos-comissao', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const r = await pool.query(
      'SELECT cc.id, cc.professional_id AS "professionalId", p.name AS "professionalName", cc.period_start AS "periodStart", cc.period_end AS "periodEnd", cc.revenue_total_cents AS "revenueTotalCents", cc.commission_total_cents AS "commissionTotalCents", cc.revenue_count AS "revenueCount", cc.transaction_id AS "transactionId", cc.created_at AS "createdAt" FROM commission_closures cc JOIN providers p ON p.id=cc.professional_id AND p.tenant_id=cc.tenant_id WHERE cc.tenant_id=$1 ORDER BY cc.period_start DESC, cc.created_at DESC',
      [req.user!.tenantId]
    );
    res.json(r.rows);
  } catch {
    res.status(500).json({ error: 'Não foi possível listar os fechamentos.' });
  }
});

router.get('/fechamentos-comissao/previa', async (req: AuthenticatedRequest, res: Response) => {
  const professionalId = req.query.professionalId;
  const periodStart = req.query.periodStart;
  const periodEnd = req.query.periodEnd;
  if (typeof professionalId !== 'string' || !professionalId.trim() ||
      !validDate(periodStart) || !validDate(periodEnd) || periodEnd < periodStart) {
    return res.status(400).json({ error: 'Profissional e período válidos são obrigatórios.' });
  }
  if ((Date.parse(periodEnd + 'T00:00:00Z') - Date.parse(periodStart + 'T00:00:00Z')) / 86400000 > 366) {
    return res.status(400).json({ error: 'O período não pode ultrapassar 367 dias.' });
  }
  try {
    const professional = await pool.query(
      "SELECT id, time_zone, commission_default, active, ((NOW() AT TIME ZONE COALESCE(time_zone, 'America/Recife'))::date)::text AS today FROM providers WHERE id=$1 AND tenant_id=$2",
      [professionalId, req.user!.tenantId]
    );
    if (!professional.rowCount || !professional.rows[0].active) {
      return res.status(404).json({ error: 'Profissional ativo não encontrado.' });
    }
    const person = professional.rows[0];
    const zone = person.time_zone || 'America/Recife';
    if (periodEnd > String(person.today).slice(0, 10)) {
      return res.status(400).json({ error: 'O fechamento não pode incluir datas futuras.' });
    }
    const overlap = await pool.query(
      'SELECT id FROM commission_closures WHERE tenant_id=$1 AND professional_id=$2 AND period_start <= $4::date AND period_end >= $3::date LIMIT 1',
      [req.user!.tenantId, professionalId, periodStart, periodEnd]
    );
    if (overlap.rowCount) {
      return res.status(409).json({ error: 'O período já foi fechado ou se sobrepõe a um fechamento anterior.' });
    }
    const totals = await pool.query(
      "SELECT COUNT(*)::int AS \"revenueCount\", COALESCE(SUM(t.amount_cents),0)::bigint AS \"revenueTotalCents\", COALESCE(SUM(ROUND(t.amount_cents * ROUND(COALESCE(rule.percentage,$6::numeric)*100) / 10000)),0)::bigint AS \"commissionTotalCents\" FROM transactions t CROSS JOIN LATERAL (SELECT (t.incurred_at AT TIME ZONE $5)::date AS local_date) d LEFT JOIN LATERAL (SELECT cr.percentage FROM commission_rules cr WHERE cr.tenant_id=t.tenant_id AND cr.professional_id=t.professional_id AND cr.effective_from <= d.local_date ORDER BY cr.effective_from DESC LIMIT 1) rule ON TRUE WHERE t.tenant_id=$1 AND t.professional_id=$2 AND t.type='receita' AND t.status='pago' AND t.incurred_at >= ($3::date::timestamp AT TIME ZONE $5) AND t.incurred_at < (($4::date + 1)::timestamp AT TIME ZONE $5)",
      [req.user!.tenantId, professionalId, periodStart, periodEnd, zone, person.commission_default]
    );
    const totalsRow = totals.rows[0];
    const revenueCount = Number(totalsRow.revenueCount);
    const revenueTotalCents = Number(totalsRow.revenueTotalCents);
    const commissionTotalCents = Number(totalsRow.commissionTotalCents);
    if (!revenueCount) return res.status(409).json({ error: 'Não há receitas pagas no período.' });
    if (!Number.isSafeInteger(commissionTotalCents) || commissionTotalCents <= 0 ||
        commissionTotalCents > 2147483647 || revenueTotalCents > 2147483647) {
      return res.status(409).json({ error: 'O total de comissão é zero ou excede o limite de um lançamento.' });
    }
    res.json({ professionalId, periodStart, periodEnd, revenueCount, revenueTotalCents, commissionTotalCents });
  } catch {
    res.status(500).json({ error: 'Não foi possível calcular a prévia do fechamento.' });
  }
});

router.post('/fechamentos-comissao', async (req: AuthenticatedRequest, res: Response) => {
  const { professionalId, periodStart, periodEnd, expectedRevenueTotalCents, expectedCommissionTotalCents } = req.body ?? {};
  if (typeof professionalId !== 'string' || !professionalId.trim() || !validDate(periodStart) || !validDate(periodEnd) || periodEnd < periodStart) return res.status(400).json({ error: 'Profissional e período válidos são obrigatórios.' });
  if ((expectedRevenueTotalCents !== undefined && (!Number.isSafeInteger(expectedRevenueTotalCents) || expectedRevenueTotalCents < 0)) ||
      (expectedCommissionTotalCents !== undefined && (!Number.isSafeInteger(expectedCommissionTotalCents) || expectedCommissionTotalCents < 0))) {
    return res.status(400).json({ error: 'Totais esperados da prévia são inválidos.' });
  }
  if ((Date.parse(periodEnd + 'T00:00:00Z') - Date.parse(periodStart + 'T00:00:00Z')) / 86400000 > 366) return res.status(400).json({ error: 'O período não pode ultrapassar 367 dias.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['commission-close:' + req.user!.tenantId + ':' + professionalId]);
    const p = await client.query('SELECT id, time_zone, commission_default, active, ((NOW() AT TIME ZONE COALESCE(time_zone, \'America/Recife\'))::date)::text AS today FROM providers WHERE id=$1 AND tenant_id=$2 FOR UPDATE', [professionalId, req.user!.tenantId]);
    if (!p.rowCount || !p.rows[0].active) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Profissional ativo não encontrado.' }); }
    const zone = p.rows[0].time_zone || 'America/Recife';
    if (periodEnd > String(p.rows[0].today).slice(0, 10)) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'O fechamento não pode incluir datas futuras.' }); }
    const overlap = await client.query('SELECT id FROM commission_closures WHERE tenant_id=$1 AND professional_id=$2 AND period_start <= $4::date AND period_end >= $3::date LIMIT 1', [req.user!.tenantId, professionalId, periodStart, periodEnd]);
    if (overlap.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'O período já foi fechado ou se sobrepõe a um fechamento anterior.' }); }

    const revenues = await client.query(
      'SELECT t.id, t.amount_cents, COALESCE(rule.percentage,$6::numeric)::numeric AS percentage FROM transactions t CROSS JOIN LATERAL (SELECT (t.incurred_at AT TIME ZONE $5)::date AS local_date) d LEFT JOIN LATERAL (SELECT cr.percentage FROM commission_rules cr WHERE cr.tenant_id=t.tenant_id AND cr.professional_id=t.professional_id AND cr.effective_from <= d.local_date ORDER BY cr.effective_from DESC LIMIT 1) rule ON TRUE WHERE t.tenant_id=$1 AND t.professional_id=$2 AND t.type=\'receita\' AND t.status=\'pago\' AND t.incurred_at >= ($3::date::timestamp AT TIME ZONE $5) AND t.incurred_at < (($4::date + 1)::timestamp AT TIME ZONE $5) ORDER BY t.incurred_at,t.id FOR UPDATE OF t',
      [req.user!.tenantId, professionalId, periodStart, periodEnd, zone, p.rows[0].commission_default]
    );
    if (!revenues.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Não há receitas pagas no período.' }); }

    const items = revenues.rows.map(row => {
      const amount = Number(row.amount_cents);
      const percentage = Number(row.percentage);
      return { revenueTransactionId: row.id as string, revenueCents: amount, percentage, commissionCents: Math.round(amount * Math.round(percentage * 100) / 10000) };
    });
    const revenueTotalCents = items.reduce((s, i) => s + i.revenueCents, 0);
    const commissionTotalCents = items.reduce((s, i) => s + i.commissionCents, 0);
    if ((expectedRevenueTotalCents !== undefined && expectedRevenueTotalCents !== revenueTotalCents) ||
        (expectedCommissionTotalCents !== undefined && expectedCommissionTotalCents !== commissionTotalCents)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'As receitas ou regras mudaram desde a prévia. Calcule novamente antes de confirmar.' });
    }
    if (!Number.isSafeInteger(commissionTotalCents) || commissionTotalCents <= 0 || commissionTotalCents > 2147483647 || revenueTotalCents > 2147483647) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'O total de comissão é zero ou excede o limite de um lançamento.' });
    }

    const transactionId = 'transaction-' + randomUUID();
    const closureId = 'commission-closure-' + randomUUID();
    await client.query(
      'INSERT INTO transactions (id,tenant_id,type,amount_cents,status,professional_id,category,description,incurred_at) VALUES ($1,$2,\'despesa\',$3,\'pendente\',$4,\'comissao\',$5,($6::date::timestamp AT TIME ZONE $7))',
      [transactionId, req.user!.tenantId, commissionTotalCents, professionalId, 'Comissão ' + periodStart + ' a ' + periodEnd + ' (' + items.length + ' receitas pagas)', periodEnd, zone]
    );
    await client.query(
      'INSERT INTO commission_closures (id,tenant_id,professional_id,period_start,period_end,revenue_total_cents,commission_total_cents,revenue_count,transaction_id,created_by_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [closureId, req.user!.tenantId, professionalId, periodStart, periodEnd, revenueTotalCents, commissionTotalCents, items.length, transactionId, req.user!.userId]
    );
    for (const item of items) {
      await client.query(
        'INSERT INTO commission_closure_items (id,closure_id,revenue_transaction_id,professional_id,tenant_id,revenue_amount_cents,commission_percentage,commission_amount_cents) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        ['commission-item-' + randomUUID(), closureId, item.revenueTransactionId, professionalId, req.user!.tenantId, item.revenueCents, item.percentage, item.commissionCents]
      );
    }
    await client.query('COMMIT');
    res.status(201).json({ id: closureId, professionalId, periodStart, periodEnd, revenueTotalCents, commissionTotalCents, revenueCount: items.length, transactionId, transactionStatus: 'pendente' });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* ignore rollback errors */ }
    if ((error as { code?: string }).code === '23505') return res.status(409).json({ error: 'Uma ou mais receitas já pertencem a um fechamento.' });
    console.error('Erro ao fechar comissões.');
    res.status(500).json({ error: 'Não foi possível concluir o fechamento de comissão.' });
  } finally {
    client.release();
  }
});



const validInstant = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));

const paymentMethods = ['dinheiro', 'pix', 'cartao_credito', 'cartao_debito', 'transferencia'] as const;
const transactionColumns = 'id, tenant_id AS "tenantId", type, amount_cents AS "amountCents", status, payment_method AS "paymentMethod", appointment_id AS "appointmentId", professional_id AS "professionalId", category, description, incurred_at AS "incurredAt", created_at AS "createdAt"';

async function getTenantProfessional(professionalId: string, tenantId: string) {
  const result = await pool.query(
    "SELECT id, COALESCE(time_zone, 'America/Recife') AS time_zone FROM providers WHERE id=$1 AND tenant_id=$2",
    [professionalId, tenantId]
  );
  return result.rows[0] as { id: string; time_zone: string } | undefined;
}

router.post('/transactions', async (req: AuthenticatedRequest, res: Response) => {
  const body = req.body ?? {};
  const professionalId = typeof body.professionalId === 'string' && body.professionalId.trim()
    ? body.professionalId.trim()
    : req.user!.providerId;
  if (!professionalId ||
      !['receita', 'despesa'].includes(body.type) ||
      !Number.isSafeInteger(body.amountCents) || body.amountCents <= 0 || body.amountCents > 2147483647 ||
      typeof body.category !== 'string' || !body.category.trim() || body.category.trim().length > 100 ||
      (body.description !== undefined && body.description !== null &&
        (typeof body.description !== 'string' || body.description.length > 1000)) ||
      (body.incurredAt !== undefined && !validInstant(body.incurredAt))) {
    return res.status(400).json({ error: 'Dados da transação inválidos. Informe tipo, valor em centavos e categoria.' });
  }

  try {
    const professional = await getTenantProfessional(professionalId, req.user!.tenantId!);
    if (!professional) return res.status(404).json({ error: 'Profissional não encontrado neste estabelecimento.' });
    const result = await pool.query(
      'INSERT INTO transactions (id, tenant_id, type, amount_cents, status, professional_id, category, description, incurred_at) ' +
      "VALUES ($1,$2,$3,$4,'pendente',$5,$6,$7,COALESCE($8::timestamptz,NOW())) RETURNING " + transactionColumns,
      ['transaction-' + randomUUID(), req.user!.tenantId, body.type, body.amountCents,
        professionalId, body.category.trim(), body.description?.trim() || null, body.incurredAt || null]
    );
    const row = result.rows[0];
    res.status(201).json({ ...row, amountCents: Number(row.amountCents) });
  } catch {
    res.status(500).json({ error: 'Não foi possível criar a transação.' });
  }
});

router.get('/transactions', async (req: AuthenticatedRequest, res: Response) => {
  const { type, periodStart, periodEnd, paymentMethod, professionalId, status } = req.query;
  if ((type !== undefined && !['receita', 'despesa'].includes(String(type))) ||
      (status !== undefined && !['pendente', 'pago', 'cancelado'].includes(String(status))) ||
      (paymentMethod !== undefined && !paymentMethods.includes(String(paymentMethod) as typeof paymentMethods[number])) ||
      (professionalId !== undefined && (typeof professionalId !== 'string' || !professionalId.trim())) ||
      ((periodStart !== undefined || periodEnd !== undefined) &&
        (!validDate(periodStart) || !validDate(periodEnd) || periodEnd < periodStart))) {
    return res.status(400).json({ error: 'Filtros de transação inválidos.' });
  }

  try {
    if (typeof professionalId === 'string') {
      const professional = await getTenantProfessional(professionalId, req.user!.tenantId!);
      if (!professional) return res.status(404).json({ error: 'Profissional não encontrado neste estabelecimento.' });
    }

    const values: unknown[] = [req.user!.tenantId];
    const conditions = ['t.tenant_id=$1'];
    const addFilter = (column: string, value: unknown) => {
      values.push(value);
      conditions.push('t.' + column + '=$' + values.length);
    };
    if (type !== undefined) addFilter('type', type);
    if (status !== undefined) addFilter('status', status);
    if (paymentMethod !== undefined) addFilter('payment_method', paymentMethod);
    if (professionalId !== undefined) addFilter('professional_id', professionalId);

    if (periodStart !== undefined && periodEnd !== undefined) {
      values.push(periodStart, periodEnd);
      const startIndex = values.length - 1;
      const endIndex = values.length;
      conditions.push("t.incurred_at >= ($" + startIndex + "::date::timestamp AT TIME ZONE COALESCE(p.time_zone, 'America/Recife'))");
      conditions.push("t.incurred_at < (($" + endIndex + "::date + 1)::timestamp AT TIME ZONE COALESCE(p.time_zone, 'America/Recife'))");
    }

    const result = await pool.query(
      'SELECT t.id, t.tenant_id AS "tenantId", t.type, t.amount_cents AS "amountCents", t.status, t.payment_method AS "paymentMethod", t.appointment_id AS "appointmentId", t.professional_id AS "professionalId", t.category, t.description, t.incurred_at AS "incurredAt", t.created_at AS "createdAt" ' +
      'FROM transactions t LEFT JOIN providers p ON p.id=t.professional_id AND p.tenant_id=t.tenant_id WHERE ' + conditions.join(' AND ') +
      ' ORDER BY t.incurred_at DESC, t.id DESC LIMIT 500',
      values
    );
    res.json(result.rows.map(row => ({ ...row, amountCents: Number(row.amountCents) })));
  } catch {
    res.status(500).json({ error: 'Não foi possível listar as transações.' });
  }
});

router.get('/transactions/export', async (req: AuthenticatedRequest, res: Response) => {
  const { type, status, paymentMethod, professionalId } = req.query;
  const periodStart = req.query.from ?? req.query.periodStart;
  const periodEnd = req.query.to ?? req.query.periodEnd;
  if ((type !== undefined && !['receita', 'despesa'].includes(String(type))) ||
      (status !== undefined && !['pendente', 'pago', 'cancelado'].includes(String(status))) ||
      (paymentMethod !== undefined && !paymentMethods.includes(String(paymentMethod) as typeof paymentMethods[number])) ||
      (professionalId !== undefined && (typeof professionalId !== 'string' || !professionalId.trim())) ||
      !validDate(periodStart) || !validDate(periodEnd) || periodEnd < periodStart) {
    return res.status(400).json({ error: 'Informe um período válido e filtros de exportação válidos.' });
  }

  try {
    if (typeof professionalId === 'string') {
      const professional = await getTenantProfessional(professionalId, req.user!.tenantId!);
      if (!professional) return res.status(404).json({ error: 'Profissional não encontrado neste estabelecimento.' });
    }

    const values: unknown[] = [req.user!.tenantId];
    const conditions = ['t.tenant_id=$1'];
    const addFilter = (column: string, value: unknown) => {
      values.push(value);
      conditions.push('t.' + column + '=
  const body = req.body ?? {};
  const { status, paymentMethod } = body;

  // Editing is intentionally limited to pending, manually-created expenses.
  // Revenue and appointment/commission entries remain immutable.
  if (status === undefined) {
    const { amountCents, category, description, incurredAt, professionalId } = body;
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > 2147483647 ||
        typeof category !== 'string' || !category.trim() || category.trim().length > 100 ||
        (description !== undefined && description !== null &&
          (typeof description !== 'string' || description.length > 1000)) ||
        !validInstant(incurredAt) || typeof professionalId !== 'string' || !professionalId.trim()) {
      return res.status(400).json({ error: 'Dados da despesa inválidos.' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query(
        'SELECT id, type, status, appointment_id, category FROM transactions WHERE id=$1 AND tenant_id=$2 FOR UPDATE',
        [req.params.id, req.user!.tenantId]
      );
      if (!current.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Transação não encontrada neste estabelecimento.' });
      }
      const transaction = current.rows[0];
      if (transaction.type !== 'despesa' || transaction.status !== 'pendente' ||
          transaction.appointment_id !== null || transaction.category === 'comissao') {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Somente despesas manuais pendentes podem ser editadas.' });
      }
      const professional = await client.query(
        'SELECT id FROM providers WHERE id=$1 AND tenant_id=$2 AND active=TRUE',
        [professionalId.trim(), req.user!.tenantId]
      );
      if (!professional.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Profissional ativo não encontrado neste estabelecimento.' });
      }
      const updated = await client.query(
        'UPDATE transactions SET professional_id=$3, amount_cents=$4, category=$5, description=$6, incurred_at=$7::timestamptz WHERE id=$1 AND tenant_id=$2 RETURNING ' + transactionColumns,
        [req.params.id, req.user!.tenantId, professionalId.trim(), amountCents, category.trim(), description?.trim() || null, incurredAt]
      );
      await client.query('COMMIT');
      const row = updated.rows[0];
      return res.json({ ...row, amountCents: Number(row.amountCents) });
    } catch {
      try { await client.query('ROLLBACK'); } catch { /* ignore rollback errors */ }
      return res.status(500).json({ error: 'Não foi possível editar a despesa.' });
    } finally {
      client.release();
    }
  }

  if (!['pago', 'cancelado'].includes(status) ||
      (status === 'pago' && !paymentMethods.includes(paymentMethod)) ||
      (status === 'cancelado' && paymentMethod !== undefined && paymentMethod !== null)) {
    return res.status(400).json({ error: 'Informe pago com forma de pagamento válida ou cancelado.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query(
      'SELECT id, status FROM transactions WHERE id=$1 AND tenant_id=$2 FOR UPDATE',
      [req.params.id, req.user!.tenantId]
    );
    if (!current.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transação não encontrada neste estabelecimento.' });
    }
    if (current.rows[0].status !== 'pendente') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Somente transações pendentes podem ser confirmadas ou canceladas.' });
    }
    const updated = await client.query(
      'UPDATE transactions SET status=$3, payment_method=$4 WHERE id=$1 AND tenant_id=$2 RETURNING ' + transactionColumns,
      [req.params.id, req.user!.tenantId, status, status === 'pago' ? paymentMethod : null]
    );
    await client.query('COMMIT');
    const row = updated.rows[0];
    res.json({ ...row, amountCents: Number(row.amountCents) });
  } catch {
    try { await client.query('ROLLBACK'); } catch { /* ignore rollback errors */ }
    res.status(500).json({ error: 'Não foi possível atualizar a transação.' });
  } finally {
    client.release();
  }
});

router.delete('/transactions/:id', async (req: AuthenticatedRequest, res: Response) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      'SELECT id, type, appointment_id, category FROM transactions WHERE id=$1 AND tenant_id=$2 FOR UPDATE',
      [req.params.id, req.user!.tenantId]
    );
    if (!existing.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transação não encontrada neste estabelecimento.' });
    }
    const transaction = existing.rows[0];
    if (transaction.type !== 'despesa' || transaction.appointment_id !== null || transaction.category === 'comissao') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Somente despesas manuais podem ser excluídas.' });
    }
    await client.query('DELETE FROM transactions WHERE id=$1 AND tenant_id=$2', [req.params.id, req.user!.tenantId]);
    await client.query('COMMIT');
    res.json({ success: true, id: req.params.id });
  } catch {
    try { await client.query('ROLLBACK'); } catch { /* ignore rollback errors */ }
    res.status(500).json({ error: 'Não foi possível excluir a despesa.' });
  } finally {
    client.release();
  }
});


export default router;
 + values.length);
    };
    if (type !== undefined) addFilter('type', type);
    if (status !== undefined) addFilter('status', status);
    if (paymentMethod !== undefined) addFilter('payment_method', paymentMethod);
    if (professionalId !== undefined) addFilter('professional_id', professionalId);

    values.push(periodStart, periodEnd);
    const startIndex = values.length - 1;
    const endIndex = values.length;
    conditions.push("t.incurred_at >= ($" + startIndex + "::date::timestamp AT TIME ZONE COALESCE(p.time_zone, 'America/Recife'))");
    conditions.push("t.incurred_at < (($" + endIndex + "::date + 1)::timestamp AT TIME ZONE COALESCE(p.time_zone, 'America/Recife'))");

    const result = await pool.query(
      'SELECT t.amount_cents AS "amountCents", t.type, t.status, t.payment_method AS "paymentMethod", ' +
      't.category, t.description, t.professional_id AS "professionalId", p.name AS "professionalName", ' +
      "to_char(t.incurred_at AT TIME ZONE COALESCE(p.time_zone, 'America/Recife'), 'DD/MM/YYYY HH24:MI:SS') AS date " +
      'FROM transactions t LEFT JOIN providers p ON p.id=t.professional_id AND p.tenant_id=t.tenant_id WHERE ' +
      conditions.join(' AND ') + ' ORDER BY t.incurred_at ASC, t.id ASC',
      values
    );

    const csvCell = (value: unknown) => {
      let text = value === null || value === undefined ? '' : String(value);
      if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text)) text = "'" + text;
      return '"' + text.replace(/"/g, '""') + '"';
    };
    const paymentLabels: Record<string, string> = {
      dinheiro: 'Dinheiro', pix: 'Pix', cartao_credito: 'Cartão de crédito',
      cartao_debito: 'Cartão de débito', transferencia: 'Transferência'
    };
    const statusLabels: Record<string, string> = {
      pendente: 'Pendente', pago: 'Pago', cancelado: 'Cancelado'
    };
    const rows = [
      ['Data', 'Descrição', 'Categoria', 'Tipo', 'Valor (R$)', 'Forma de pagamento', 'Status', 'Profissional'],
      ...result.rows.map(row => [
        row.date,
        row.description || '',
        row.category,
        row.type === 'receita' ? 'Receita' : 'Despesa',
        String(Math.floor(Number(row.amountCents) / 100)) + ',' + String(Number(row.amountCents) % 100).padStart(2, '0'),
        paymentLabels[row.paymentMethod] || 'Não informado',
        statusLabels[row.status] || row.status,
        row.professionalName || ''
      ])
    ];
    const csv = '\uFEFF' + rows.map(row => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
    const filename = 'transacoes-' + periodStart + '-' + periodEnd + '.csv';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="' + filename + '"');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).send(csv);
  } catch {
    return res.status(500).json({ error: 'Não foi possível exportar as transações.' });
  }
});

router.patch('/transactions/:id', async (req: AuthenticatedRequest, res: Response) => {
  const body = req.body ?? {};
  const { status, paymentMethod } = body;

  // Editing is intentionally limited to pending, manually-created expenses.
  // Revenue and appointment/commission entries remain immutable.
  if (status === undefined) {
    const { amountCents, category, description, incurredAt, professionalId } = body;
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > 2147483647 ||
        typeof category !== 'string' || !category.trim() || category.trim().length > 100 ||
        (description !== undefined && description !== null &&
          (typeof description !== 'string' || description.length > 1000)) ||
        !validInstant(incurredAt) || typeof professionalId !== 'string' || !professionalId.trim()) {
      return res.status(400).json({ error: 'Dados da despesa inválidos.' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query(
        'SELECT id, type, status, appointment_id, category FROM transactions WHERE id=$1 AND tenant_id=$2 FOR UPDATE',
        [req.params.id, req.user!.tenantId]
      );
      if (!current.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Transação não encontrada neste estabelecimento.' });
      }
      const transaction = current.rows[0];
      if (transaction.type !== 'despesa' || transaction.status !== 'pendente' ||
          transaction.appointment_id !== null || transaction.category === 'comissao') {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Somente despesas manuais pendentes podem ser editadas.' });
      }
      const professional = await client.query(
        'SELECT id FROM providers WHERE id=$1 AND tenant_id=$2 AND active=TRUE',
        [professionalId.trim(), req.user!.tenantId]
      );
      if (!professional.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Profissional ativo não encontrado neste estabelecimento.' });
      }
      const updated = await client.query(
        'UPDATE transactions SET professional_id=$3, amount_cents=$4, category=$5, description=$6, incurred_at=$7::timestamptz WHERE id=$1 AND tenant_id=$2 RETURNING ' + transactionColumns,
        [req.params.id, req.user!.tenantId, professionalId.trim(), amountCents, category.trim(), description?.trim() || null, incurredAt]
      );
      await client.query('COMMIT');
      const row = updated.rows[0];
      return res.json({ ...row, amountCents: Number(row.amountCents) });
    } catch {
      try { await client.query('ROLLBACK'); } catch { /* ignore rollback errors */ }
      return res.status(500).json({ error: 'Não foi possível editar a despesa.' });
    } finally {
      client.release();
    }
  }

  if (!['pago', 'cancelado'].includes(status) ||
      (status === 'pago' && !paymentMethods.includes(paymentMethod)) ||
      (status === 'cancelado' && paymentMethod !== undefined && paymentMethod !== null)) {
    return res.status(400).json({ error: 'Informe pago com forma de pagamento válida ou cancelado.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query(
      'SELECT id, status FROM transactions WHERE id=$1 AND tenant_id=$2 FOR UPDATE',
      [req.params.id, req.user!.tenantId]
    );
    if (!current.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transação não encontrada neste estabelecimento.' });
    }
    if (current.rows[0].status !== 'pendente') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Somente transações pendentes podem ser confirmadas ou canceladas.' });
    }
    const updated = await client.query(
      'UPDATE transactions SET status=$3, payment_method=$4 WHERE id=$1 AND tenant_id=$2 RETURNING ' + transactionColumns,
      [req.params.id, req.user!.tenantId, status, status === 'pago' ? paymentMethod : null]
    );
    await client.query('COMMIT');
    const row = updated.rows[0];
    res.json({ ...row, amountCents: Number(row.amountCents) });
  } catch {
    try { await client.query('ROLLBACK'); } catch { /* ignore rollback errors */ }
    res.status(500).json({ error: 'Não foi possível atualizar a transação.' });
  } finally {
    client.release();
  }
});

router.delete('/transactions/:id', async (req: AuthenticatedRequest, res: Response) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      'SELECT id, type, appointment_id, category FROM transactions WHERE id=$1 AND tenant_id=$2 FOR UPDATE',
      [req.params.id, req.user!.tenantId]
    );
    if (!existing.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transação não encontrada neste estabelecimento.' });
    }
    const transaction = existing.rows[0];
    if (transaction.type !== 'despesa' || transaction.appointment_id !== null || transaction.category === 'comissao') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Somente despesas manuais podem ser excluídas.' });
    }
    await client.query('DELETE FROM transactions WHERE id=$1 AND tenant_id=$2', [req.params.id, req.user!.tenantId]);
    await client.query('COMMIT');
    res.json({ success: true, id: req.params.id });
  } catch {
    try { await client.query('ROLLBACK'); } catch { /* ignore rollback errors */ }
    res.status(500).json({ error: 'Não foi possível excluir a despesa.' });
  } finally {
    client.release();
  }
});


export default router;
