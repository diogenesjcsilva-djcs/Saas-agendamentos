import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { query, pool } from './db.js';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { authMiddleware, AuthenticatedRequest, getJwtSecret } from './auth-middleware.js';
import { createRateLimiter } from './rate-limiter.js';
import { optionalAuthMiddleware } from './auth-middleware.js';
import financeiroRouter from './financeiro-routes.js';
import { getZonedDateTimeParts, getWeekdayForDate, localDateTimeToUtc, getLocalDayBounds } from './timezone.js';
import { 
  Tenant, 
  Provider, 
  Service, 
  AvailabilityRule, 
  AvailabilityException, 
  Booking, 
  TimeSlot 
} from '../types';

const router = Router();

// Rate Limiters for sensitive actions
const authRateLimiter = createRateLimiter(60 * 1000, 20, "Muitas tentativas de autenticação. Por favor, aguarde um minuto.", "auth");
const bookingRateLimiter = createRateLimiter(60 * 1000, 30, "Muitas solicitações de agendamento. Por favor, aguarde um momento.", "booking");
const tenantRateLimiter = createRateLimiter(60 * 1000, 10, "Muitas tentativas de criação de estabelecimento. Por favor, aguarde.", "tenant");

// Helper to convert Date object or string to UTC ISO string
const toISOString = (val: any): string => {
  if (!val) return '';
  const d = val instanceof Date ? val : new Date(val);
  return d.toISOString();
};

// Email validation helper
const isValidEmail = (email: any): boolean => {
  if (typeof email !== 'string') return false;
  const regex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return regex.test(email.trim());
};


/**
 * Validate the requested instant against the provider's local weekly schedule
 * or date exception. The database stores instants in UTC; schedule values are
 * wall-clock times in the provider's IANA time zone.
 */
async function isWithinProviderAvailability(
  db: { query: (sql: string, values?: unknown[]) => Promise<{ rows: any[] }> },
  providerId: string,
  startsAt: Date,
  endsAt: Date,
  timeZone: string
): Promise<boolean> {
  if (startsAt.getTime() < Date.now()) return false;
  const start = getZonedDateTimeParts(startsAt, timeZone);
  const end = getZonedDateTimeParts(endsAt, timeZone);
  if (start.date !== end.date) return false;

  const exceptionResult = await db.query(
    `SELECT is_blocked AS "isBlocked", start_time AS "startTime", end_time AS "endTime"
     FROM availability_exceptions WHERE provider_id = $1 AND date = $2 LIMIT 1`,
    [providerId, start.date]
  );
  const exception = exceptionResult.rows[0];
  let windows: { start: string; end: string }[] = [];
  if (exception) {
    if (exception.isBlocked) return false;
    if (exception.startTime && exception.endTime) {
      windows = [{ start: exception.startTime, end: exception.endTime }];
    }
  } else {
    const rulesResult = await db.query(
      `SELECT start_time AS "startTime", end_time AS "endTime"
       FROM availability_rules WHERE provider_id = $1 AND day_of_week = $2`,
      [providerId, start.weekday]
    );
    windows = rulesResult.rows.map(row => ({ start: row.startTime, end: row.endTime }));
  }

  const toMinutes = (value: string) => {
    const [hours, minutes] = String(value).slice(0, 5).split(":").map(Number);
    return hours * 60 + minutes;
  };
  const startMinute = start.hour * 60 + start.minute + start.second / 60;
  const endMinute = end.hour * 60 + end.minute + end.second / 60;
  return windows.some(window =>
    startMinute >= toMinutes(window.start) &&
    endMinute <= toMinutes(window.end)
  );
}

// 1. Get all Tenants
router.get('/tenants', async (req, res) => {
  try {
    const tenants = await query<Tenant>(
      `SELECT id, name, slug, logo_url AS "logoUrl", description, theme_color AS "themeColor", accent_color AS "accentColor" 
       FROM tenants`
    );
    res.json(tenants);
  } catch (error) {
    console.error("Error fetching tenants:", error);
    res.status(500).json({ error: "Erro interno ao buscar estabelecimentos." });
  }
});

// 2. Get Single Tenant by Slug
router.get('/tenants/:slug', async (req, res) => {
  try {
    const rows = await query<Tenant>(
      `SELECT id, name, slug, logo_url AS "logoUrl", description, theme_color AS "themeColor", accent_color AS "accentColor" 
       FROM tenants WHERE slug = $1 LIMIT 1`,
      [req.params.slug]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: "Tenant not found" });
    }
    res.json(rows[0]);
  } catch (error) {
    console.error("Error fetching tenant by slug:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// 2.1 Create New Tenant
router.post('/tenants', tenantRateLimiter, async (req, res) => {
  try {
    // Fail before any database write if JWT issuance cannot be configured.
    const secret = getJwtSecret();
    const { name, slug, description, logoUrl, themeColor, ownerName, email, password } = req.body;

    if (typeof name !== 'string' || !name.trim() || name.length > 120 ||
        typeof slug !== 'string' || !slug.trim() || slug.length > 160 ||
        typeof description !== 'string' || !description.trim() || description.length > 2000 ||
        typeof ownerName !== 'string' || !ownerName.trim() || ownerName.length > 120 ||
        typeof themeColor !== 'string' || !['indigo', 'emerald', 'rose', 'amber'].includes(themeColor)) {
      return res.status(400).json({ error: "Dados do estabelecimento inválidos ou incompletos." });
    }

    if (!isValidEmail(email)) {
      return res.status(400).json({ error: "Formato de e-mail inválido." });
    }

    if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
      return res.status(400).json({ error: "A senha deve ter entre 12 e 128 caracteres." });
    }

    // Sanitizar slug
    const cleanSlug = slug
      .toLowerCase()
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "") // remove acentos
      .replace(/[^a-z0-9-_]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, ""); // remove traços no início e fim

    if (!cleanSlug) {
      return res.status(400).json({ error: "O link do estabelecimento é inválido." });
    }

    // Verificar se slug já existe
    const existing = await query("SELECT id FROM tenants WHERE slug = $1 LIMIT 1", [cleanSlug]);
    if (existing.length > 0) {
      return res.status(400).json({ error: "Este link já está sendo utilizado por outro estabelecimento." });
    }

    // Verificar se usuário com este e-mail já existe
    const existingUser = await query("SELECT id FROM users WHERE email = $1 LIMIT 1", [email.toLowerCase().trim()]);
    if (existingUser.length > 0) {
      return res.status(400).json({ error: "Este e-mail de administrador já está cadastrado no sistema." });
    }

    // Definir accent color com base no theme color
    let accentColor = "bg-indigo-600 text-white";
    if (themeColor === "emerald") {
      accentColor = "bg-emerald-600 text-white";
    } else if (themeColor === "rose") {
      accentColor = "bg-rose-600 text-white";
    } else if (themeColor === "amber") {
      accentColor = "bg-amber-600 text-white";
    }

    const tenantId = `tenant-${randomUUID()}`;
    const providerId = `provider-${randomUUID()}`;
    const userId = `user-${randomUUID()}`;
    const passwordHash = await bcrypt.hash(password, 12);

    const client = await pool.connect();
    let tenant: Tenant;
    try {
      await client.query('BEGIN');

      // 1. Criar Tenant
      const newTenants = await client.query(
        `INSERT INTO tenants (id, name, slug, logo_url, description, theme_color, accent_color)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, name, slug, logo_url AS "logoUrl", description, theme_color AS "themeColor", accent_color AS "accentColor"`,
        [tenantId, name.trim(), cleanSlug, logoUrl || "🗓️", description.trim(), themeColor, accentColor]
      );
      tenant = newTenants.rows[0];

      // 2. Criar Provider (Profissional)
      await client.query(
        `INSERT INTO providers (id, tenant_id, category_id, name, email, bio) 
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [providerId, tenantId, null, ownerName.trim(), email.toLowerCase().trim(), "Administrador / Proprietário"]
      );

      // 3. Criar Usuário (com hash de senha)
      await client.query(
        `INSERT INTO users (id, email, password_hash, name, role, tenant_id, provider_id, is_tenant_admin) VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)`,
        [userId, email.toLowerCase().trim(), passwordHash, ownerName.trim(), 'provider', tenantId, providerId]
      );

      await client.query('COMMIT');
    } catch (txError) {
      await client.query('ROLLBACK');
      throw txError;
    } finally {
      client.release();
    }

    // 4. Gerar Token de Acesso JWT
    const token = jwt.sign(
      { userId, email: email.toLowerCase().trim(), name: ownerName.trim(), role: 'provider', tenantId, providerId },
      secret,
      { expiresIn: '30d' }
    );

    res.status(201).json({
      tenant,
      token,
      user: { id: userId, email: email.toLowerCase().trim(), name: ownerName.trim(), role: 'provider', tenantId, providerId }
    });
  } catch (error) {
    const dbError = error as { code?: string; constraint?: string };
    // Pre-checks improve UX, but unique constraints are the authority under concurrent requests.
    if (dbError.code === '23505') {
      if (dbError.constraint === 'tenants_slug_key') {
        return res.status(409).json({ error: "Este link já está sendo utilizado por outro estabelecimento." });
      }
      if (dbError.constraint === 'users_email_key') {
        return res.status(409).json({ error: "Este e-mail de administrador já está cadastrado no sistema." });
      }
      return res.status(409).json({ error: "Já existe um registro com um dos dados informados." });
    }

    console.error("Error creating tenant and provider:", error);
    return res.status(500).json({ error: "Erro interno ao criar estabelecimento." });
  }
});
// 2.5 Get Categories
router.get('/categories', async (req, res) => {
  try {
    const categories = await query("SELECT id, name, slug, image_url AS \"imageUrl\" FROM categories ORDER BY name ASC");
    res.json(categories);
  } catch (error) {
    console.error("Error fetching categories:", error);
    res.status(500).json({ error: "Erro interno ao buscar categorias." });
  }
});

// 3. Get Providers for a Tenant
router.get('/providers', async (req, res) => {
  const { tenantId } = req.query;
  try {
    let providers;
    if (tenantId) {
      providers = await query<Provider>(
        `SELECT id, tenant_id AS "tenantId", category_id AS "categoryId", name, bio, avatar_url AS "avatarUrl",
                COALESCE(time_zone, 'America/Recife') AS "timeZone"
         FROM providers WHERE tenant_id = $1 AND active = TRUE`,
        [tenantId]
      );
    } else {
      providers = await query<Provider>(
        `SELECT id, tenant_id AS "tenantId", category_id AS "categoryId", name, bio, avatar_url AS "avatarUrl",
                COALESCE(time_zone, 'America/Recife') AS "timeZone"
         FROM providers WHERE active = TRUE`
      );
    }
    res.json(providers);
  } catch (error) {
    console.error("Error fetching providers:", error);
    res.status(500).json({ error: "Erro interno ao buscar profissionais." });
  }
});

// Update Provider and Tenant Settings
router.put('/provider/settings', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user || user.role !== 'provider' || !user.providerId) {
    return res.status(403).json({ error: "Apenas profissionais autenticados podem alterar configurações de perfil." });
  }

  const { 
    name, 
    email, 
    password, 
    bio, 
    avatarUrl, 
    serviceLocationType,
    timeZone,
    slug, 
    themeColor,
    tenantName,
    tenantDescription 
  } = req.body;

  try {
    // Validate optional profile fields before normalization or persistence.
    if (email !== undefined && email !== null && email !== '' && !isValidEmail(email)) {
      return res.status(400).json({ error: "E-mail inválido." });
    }
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 120)) {
      return res.status(400).json({ error: "Nome inválido." });
    }
    if (timeZone !== undefined) {
      if (typeof timeZone !== 'string' || !timeZone.trim() || timeZone.length > 100) {
        return res.status(400).json({ error: "Fuso horário inválido." });
      }
      try {
        new Intl.DateTimeFormat('pt-BR', { timeZone }).format(new Date());
      } catch {
        return res.status(400).json({ error: "Fuso horário inválido. Selecione uma região válida." });
      }
    }

    const userId = user.userId;

    // Check if new email already belongs to another user
    if (email && email.toLowerCase().trim() !== user.email.toLowerCase().trim()) {
      const existingUser = await query(`SELECT id FROM users WHERE email = $1 AND id != $2`, [email.toLowerCase().trim(), userId]);
      if (existingUser.length > 0) {
        return res.status(400).json({ error: "Este e-mail já está sendo utilizado por outro usuário." });
      }
    }

    // 2. Validate Password if provided
    let passwordHash: string | null = null;
    if (password !== undefined && password !== null && password !== '') {
      if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
        return res.status(400).json({ error: "A nova senha deve ter entre 12 e 128 caracteres." });
      }
      passwordHash = await bcrypt.hash(password, 12);
    }

    // 3. Validate serviceLocationType
    const validLocations = ['own_space', 'at_client', 'both'];
    const locationType = serviceLocationType && validLocations.includes(serviceLocationType)
      ? serviceLocationType
      : 'both';

    // 4. Update Database within Transaction
    const targetEmail = email ? email.toLowerCase().trim() : user.email;
    const targetName = name ? name.trim() : user.name;

    const client = await pool.connect();
    let updatedTenant: any = null;
    let updatedProvider: any = null;

    try {
      await client.query('BEGIN');

      // Update Users Table
      if (passwordHash) {
        await client.query(
          `UPDATE users SET name = $1, email = $2, password_hash = $3, avatar_url = $4 WHERE id = $5`,
          [targetName, targetEmail, passwordHash, avatarUrl || null, userId]
        );
      } else {
        await client.query(
          `UPDATE users SET name = $1, email = $2, avatar_url = $3 WHERE id = $4`,
          [targetName, targetEmail, avatarUrl || null, userId]
        );
      }

      // Update Providers Table
      await client.query(
        `UPDATE providers 
         SET name = $1, email = $2, bio = $3, avatar_url = $4, service_location_type = $5,
             time_zone = COALESCE($6, time_zone)
         WHERE id = $7`,
        [targetName, targetEmail, bio || '', avatarUrl || null, locationType, timeZone || null, user.providerId]
      );

      // Update Tenant Table (if tenantId is associated)
      if (user.tenantId) {
        let cleanSlug = slug ? slug.toLowerCase().trim().replace(/[^a-z0-9-]/g, '-') : null;
        if (cleanSlug) {
          const existingTenantSlug = await client.query(`SELECT id FROM tenants WHERE slug = $1 AND id != $2`, [cleanSlug, user.tenantId]);
          if (existingTenantSlug.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: "Esta URL/Slug já está em uso por outro estabelecimento." });
          }
        }

        await client.query(
          `UPDATE tenants 
           SET name = COALESCE($1, name), 
               slug = COALESCE($2, slug), 
               description = COALESCE($3, description), 
               theme_color = COALESCE($4, theme_color),
               logo_url = COALESCE($5, logo_url)
           WHERE id = $6`,
          [tenantName || targetName, cleanSlug, tenantDescription || bio, themeColor || null, avatarUrl || null, user.tenantId]
        );

        const tRes = await client.query(
          `SELECT id, name, slug, logo_url AS "logoUrl", description, theme_color AS "themeColor", accent_color AS "accentColor" 
           FROM tenants WHERE id = $1`,
          [user.tenantId]
        );
        if (tRes.rows.length > 0) updatedTenant = tRes.rows[0];
      }

      // Fetch updated provider
      const provRes = await client.query(
        `SELECT id, tenant_id AS "tenantId", category_id AS "categoryId", name, email, bio, avatar_url AS "avatarUrl",
                COALESCE(service_location_type, 'own_space') AS "serviceLocationType",
                COALESCE(time_zone, 'America/Recife') AS "timeZone"
         FROM providers WHERE id = $1`,
        [user.providerId]
      );
      updatedProvider = provRes.rows[0];

      await client.query('COMMIT');
    } catch (txError) {
      await client.query('ROLLBACK');
      throw txError;
    } finally {
      client.release();
    }

    res.json({
      success: true,
      provider: updatedProvider,
      tenant: updatedTenant,
      user: {
        id: userId,
        email: targetEmail,
        name: targetName,
        role: user.role,
        tenantId: user.tenantId,
        providerId: user.providerId,
        avatarUrl: avatarUrl || null
      }
    });
  } catch (error) {
    const dbError = error as { code?: string; constraint?: string };
    if (dbError.code === '23505') {
      if (dbError.constraint === 'users_email_key') {
        return res.status(409).json({ error: "Este e-mail já está sendo utilizado por outro usuário." });
      }
      if (dbError.constraint === 'tenants_slug_key') {
        return res.status(409).json({ error: "Esta URL/Slug já está em uso por outro estabelecimento." });
      }
      return res.status(409).json({ error: "Já existe um registro com um dos dados informados." });
    }
    console.error("Error updating provider settings:", error);
    return res.status(500).json({ error: "Erro interno ao atualizar configurações." });
  }
});

// 4. Get Services (optionally filtered by providerId and/or tenantId)
router.get('/services', async (req, res) => {
  const providerId = req.query.providerId;
  const tenantId = req.query.tenantId;
  if ((providerId !== undefined && (typeof providerId !== 'string' || !providerId.trim())) ||
      (tenantId !== undefined && (typeof tenantId !== 'string' || !tenantId.trim()))) {
    return res.status(400).json({ error: "Filtros de profissional ou estabelecimento inválidos." });
  }

  try {
    // Apply both filters together when supplied. A providerId from one tenant
    // must not bypass a simultaneous tenantId constraint.
    const services = await query<Service>(
      `SELECT s.id, s.provider_id AS "providerId", s.name, s.description,
              s.duration_minutes AS "durationMinutes", s.buffer_minutes AS "bufferMinutes", s.price
       FROM services s
       INNER JOIN providers p ON s.provider_id = p.id
       WHERE ($1::text IS NULL OR s.provider_id = $1)
         AND ($2::text IS NULL OR p.tenant_id = $2)
       ORDER BY s.name ASC`,
      [providerId || null, tenantId || null]
    );
    res.json(services.map(s => ({ ...s, price: Number(s.price) })));
  } catch (error) {
    console.error("Error fetching services:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// 5. Add Service
router.post('/services', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user || user.role !== 'provider' || !user.providerId) return res.status(403).json({ error: "Apenas o profissional responsável pode criar serviços." });
  const { name, description, durationMinutes, bufferMinutes, price } = req.body;
  const providerId = user.providerId;
  const parsedDuration = durationMinutes === undefined ? 30 : Number(durationMinutes);
  const parsedBuffer = bufferMinutes === undefined ? 0 : Number(bufferMinutes);
  const parsedPrice = price === undefined ? 0 : Number(price);

  if (typeof name !== 'string' || !name.trim() || name.length > 120) {
    return res.status(400).json({ error: "Nome do serviço inválido." });
  }
  if (description !== undefined && (typeof description !== 'string' || description.length > 2000)) {
    return res.status(400).json({ error: "Descrição do serviço inválida." });
  }
  if (!Number.isFinite(parsedDuration) || parsedDuration < 1 || parsedDuration > 1440 ||
      !Number.isFinite(parsedBuffer) || parsedBuffer < 0 || parsedBuffer > 1440 ||
      !Number.isFinite(parsedPrice) || parsedPrice < 0) {
    return res.status(400).json({ error: "Duração, intervalo ou preço inválido." });
  }

  const newServiceId = "service-" + randomUUID();
  try {
    const rows = await query<Service>(
      `INSERT INTO services (id, provider_id, name, description, duration_minutes, buffer_minutes, price) 
       VALUES ($1, $2, $3, $4, $5, $6, $7) 
       RETURNING id, provider_id AS "providerId", name, description, duration_minutes AS "durationMinutes", buffer_minutes AS "bufferMinutes", price`,
      [
        newServiceId,
        providerId,
        name.trim(),
        description || "",
        parsedDuration,
        parsedBuffer,
        parsedPrice
      ]
    );
    const created = { ...rows[0], price: Number(rows[0].price) };
    res.status(201).json(created);
  } catch (error) {
    console.error("Error creating service:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Edit Service
router.put('/services/:id', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user || user.role !== 'provider' || !user.providerId) return res.status(403).json({ error: "Apenas o profissional responsável pode editar serviços." });
  const { name, description, durationMinutes, bufferMinutes, price } = req.body;
  try {
    // Get existing service to handle fallback values
    const serviceRows = await query<Service>(`SELECT * FROM services WHERE id = $1 AND provider_id = $2`, [req.params.id, user.providerId]);
    if (serviceRows.length === 0) {
      return res.status(404).json({ error: "Service not found" });
    }
    const current = serviceRows[0];
    const nextName = name === undefined ? current.name : name;
    const nextDescription = description === undefined ? current.description : description;
    const nextDuration = durationMinutes === undefined ? Number(current.durationMinutes) : Number(durationMinutes);
    const nextBuffer = bufferMinutes === undefined ? Number(current.bufferMinutes) : Number(bufferMinutes);
    const nextPrice = price === undefined ? Number(current.price) : Number(price);

    if (typeof nextName !== 'string' || !nextName.trim() || nextName.length > 120) {
      return res.status(400).json({ error: "Nome do serviço inválido." });
    }
    if (typeof nextDescription !== 'string' || nextDescription.length > 2000) {
      return res.status(400).json({ error: "Descrição do serviço inválida." });
    }
    if (!Number.isFinite(nextDuration) || nextDuration < 1 || nextDuration > 1440 ||
        !Number.isFinite(nextBuffer) || nextBuffer < 0 || nextBuffer > 1440 ||
        !Number.isFinite(nextPrice) || nextPrice < 0) {
      return res.status(400).json({ error: "Duração, intervalo ou preço inválido." });
    }

    const rows = await query<Service>(
      `UPDATE services 
       SET name = $1, description = $2, duration_minutes = $3, buffer_minutes = $4, price = $5 
       WHERE id = $6 AND provider_id = $7
       RETURNING id, provider_id AS "providerId", name, description, duration_minutes AS "durationMinutes", buffer_minutes AS "bufferMinutes", price`,
      [
        nextName.trim(),
        nextDescription,
        nextDuration,
        nextBuffer,
        nextPrice,
        req.params.id,
        user.providerId
      ]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Service not found" });
    const updated = { ...rows[0], price: Number(rows[0].price) };
    res.json(updated);
  } catch (error) {
    console.error("Error updating service:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Delete Service
router.delete('/services/:id', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user || user.role !== 'provider' || !user.providerId) return res.status(403).json({ error: "Apenas o profissional responsável pode excluir serviços." });
  try {
    const deleted = await query(`DELETE FROM services WHERE id = $1 AND provider_id = $2 RETURNING id`, [req.params.id, user.providerId]);
    if (deleted.length === 0) return res.status(404).json({ error: "Serviço não encontrado." });
    res.json({ success: true });
  } catch (error) {
    console.error("Error deleting service:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// 6. Get Availability Rules
router.get('/availability-rules', async (req, res) => {
  const { providerId } = req.query;
  // Public booking pages may read one provider's schedule, never every
  // provider's availability rules across tenants.
  if (typeof providerId !== 'string' || !providerId.trim()) {
    return res.status(400).json({ error: "providerId é obrigatório." });
  }

  try {
    const rules = await query<AvailabilityRule>(
      `SELECT id, provider_id AS "providerId", day_of_week AS "dayOfWeek", start_time AS "startTime", end_time AS "endTime"
       FROM availability_rules WHERE provider_id = $1`,
      [providerId]
    );
    return res.json(rules);
  } catch (error) {
    console.error("Error fetching rules:", error);
    return res.status(500).json({ error: "Erro interno ao buscar horários de disponibilidade." });
  }
});

// Set Availability Rules
router.put('/availability-rules', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user || user.role !== 'provider' || !user.providerId) {
    return res.status(403).json({ error: "Apenas profissionais autenticados podem alterar horários." });
  }

  const { providerId, rules } = req.body;
  const targetProviderId = providerId || user.providerId;

  if (user.providerId !== targetProviderId) {
    return res.status(403).json({ error: "Você não tem permissão para alterar a grade de outro profissional." });
  }

  if (!targetProviderId || !Array.isArray(rules) || rules.length > 50) {
    return res.status(400).json({ error: "Payload inválido. Informe providerId e até 50 regras." });
  }

  // Validate the entire schedule before deleting existing rules.
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  for (const rule of rules) {
    if (!rule || !Number.isInteger(rule.dayOfWeek) || rule.dayOfWeek < 0 || rule.dayOfWeek > 6 ||
        typeof rule.startTime !== 'string' || !timePattern.test(rule.startTime) ||
        typeof rule.endTime !== 'string' || !timePattern.test(rule.endTime) ||
        rule.startTime >= rule.endTime) {
      return res.status(400).json({ error: "Cada regra deve conter dia da semana válido e horário inicial anterior ao final." });
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM availability_rules WHERE provider_id = $1`, [targetProviderId]);

    const rulesToInsert: AvailabilityRule[] = [];
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      const newId = `rule-${randomUUID()}`;
      const rows = await client.query(
        `INSERT INTO availability_rules (id, provider_id, day_of_week, start_time, end_time) 
         VALUES ($1, $2, $3, $4, $5) 
         RETURNING id, provider_id AS "providerId", day_of_week AS "dayOfWeek", start_time AS "startTime", end_time AS "endTime"`,
        [newId, targetProviderId, r.dayOfWeek, r.startTime, r.endTime]
      );
      rulesToInsert.push(rows.rows[0]);
    }
    await client.query('COMMIT');
    res.json(rulesToInsert);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error("Error setting availability rules:", error);
    res.status(500).json({ error: "Erro interno ao atualizar horários de disponibilidade." });
  } finally {
    client.release();
  }
});

// 7. Get Availability Exceptions
router.get('/exceptions', async (req, res) => {
  const providerId = req.query.providerId;
  if (typeof providerId !== 'string' || !providerId.trim()) {
    return res.status(400).json({ error: "providerId é obrigatório." });
  }

  try {
    // Public booking pages need to read a single provider's blocked dates.
    // Require an explicit provider scope; never return exceptions for every provider.
    const exceptions = await query<AvailabilityException>(
      `SELECT id, provider_id AS "providerId", date, is_blocked AS "isBlocked", start_time AS "startTime", end_time AS "endTime"
       FROM availability_exceptions WHERE provider_id = $1`,
      [providerId]
    );
    res.json(exceptions);
  } catch (error) {
    console.error("Error fetching exceptions:", error);
    res.status(500).json({ error: "Erro interno ao buscar exceções." });
  }
});

// Add Availability Exception
router.post('/exceptions', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user || user.role !== 'provider' || !user.providerId) {
    return res.status(403).json({ error: "Apenas profissionais autenticados podem gerenciar exceções." });
  }

  const { providerId, date, isBlocked, startTime, endTime } = req.body;
  const targetProviderId = providerId || user.providerId;

  if (user.providerId !== targetProviderId) {
    return res.status(403).json({ error: "Você não tem permissão para alterar a agenda de outro profissional." });
  }

  if (typeof targetProviderId !== 'string' || !targetProviderId.trim() ||
      typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      Number.isNaN(Date.parse(`${date}T00:00:00.000Z`)) || new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) !== date ||
      typeof isBlocked !== 'boolean') {
    return res.status(400).json({ error: "Dados da exceção inválidos." });
  }

  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!isBlocked && (
      typeof startTime !== 'string' || !timePattern.test(startTime) ||
      typeof endTime !== 'string' || !timePattern.test(endTime) ||
      startTime >= endTime
  )) {
    return res.status(400).json({ error: "Para uma exceção parcial, informe horários válidos e início anterior ao fim." });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize replacements for the same provider/date so concurrent requests
    // cannot both delete and then leave duplicate exceptions behind.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`,
      [String(targetProviderId), date]
    );
    // Replacement is atomic: a failed insert must not erase the previous exception.
    await client.query(
      `DELETE FROM availability_exceptions WHERE provider_id = $1 AND date = $2`,
      [targetProviderId, date]
    );

    const newId = "except-" + randomUUID();
    const rows = await client.query(
      `INSERT INTO availability_exceptions (id, provider_id, date, is_blocked, start_time, end_time) 
       VALUES ($1, $2, $3, $4, $5, $6) 
       RETURNING id, provider_id AS "providerId", date, is_blocked AS "isBlocked", start_time AS "startTime", end_time AS "endTime"`,
      [newId, targetProviderId, date, isBlocked, isBlocked ? null : startTime, isBlocked ? null : endTime]
    );
    await client.query('COMMIT');
    res.status(201).json(rows.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error("Error creating exception:", error);
    res.status(500).json({ error: "Erro interno ao criar exceção." });
  } finally {
    client.release();
  }
});

// Delete Availability Exception
router.delete('/exceptions/:id', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user || user.role !== 'provider') {
    return res.status(403).json({ error: "Apenas profissionais autenticados podem remover exceções." });
  }

  try {
    const expRows = await query<any>(`SELECT provider_id FROM availability_exceptions WHERE id = $1`, [req.params.id]);
    if (expRows.length === 0) {
      return res.status(404).json({ error: "Exceção não encontrada." });
    }

    if (!user.providerId || user.providerId !== expRows[0].provider_id) {
      return res.status(403).json({ error: "Você não tem permissão para remover exceções de outro profissional." });
    }

    await query(`DELETE FROM availability_exceptions WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (error) {
    console.error("Error deleting exception:", error);
    res.status(500).json({ error: "Erro interno ao excluir exceção." });
  }
});

// 8. Get Bookings (Protected - Only Providers can list their bookings or Clients their own)
router.get('/bookings', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ error: "Acesso não autorizado." });
  }

  const { providerId } = req.query;

  try {
    let bookings;
    if (user.role === 'provider') {
      const targetProviderId = (providerId as string) || user.providerId;
      if (user.providerId && user.providerId !== targetProviderId) {
        return res.status(403).json({ error: "Você não tem permissão para visualizar agendamentos de outro profissional." });
      }

      bookings = await query<any>(
        `SELECT id, provider_id AS "providerId", service_id AS "serviceId", starts_at AS "startsAt", ends_at AS "endsAt", 
                client_name AS "clientName", client_email AS "clientEmail", client_phone AS "clientPhone", status, notes,
                client_address AS "clientAddress", service_location_type AS "serviceLocationType"
         FROM bookings WHERE provider_id = $1
         ORDER BY starts_at ASC`,
        [targetProviderId]
      );
    } else if (user.role === 'client') {
      bookings = await query<any>(
        `SELECT id, provider_id AS "providerId", service_id AS "serviceId", starts_at AS "startsAt", ends_at AS "endsAt", 
                client_name AS "clientName", client_email AS "clientEmail", client_phone AS "clientPhone", status, notes,
                client_address AS "clientAddress", service_location_type AS "serviceLocationType"
         FROM bookings WHERE client_user_id = $1
         ORDER BY starts_at DESC`,
        [user.userId]
      );
    } else {
      return res.status(403).json({ error: "Acesso não permitido." });
    }
    
    // Map Date objects to ISO strings
    const mapped = bookings.map(b => ({
      ...b,
      startsAt: toISOString(b.startsAt),
      endsAt: toISOString(b.endsAt)
    }));
    res.json(mapped);
  } catch (error) {
    console.error("Error fetching bookings:", error);
    res.status(500).json({ error: "Erro interno ao buscar agendamentos." });
  }
});

// 9. Calculate Available Slots
router.get('/slots', async (req, res) => {
  const { serviceId, date } = req.query; // date: "YYYY-MM-DD"
  if (!serviceId || !date) {
    return res.status(400).json({ error: "serviceId and date are required" });
  }

  // Validate the requested calendar date before database work.
  if (typeof serviceId !== 'string' || !serviceId.trim() ||
      typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: "serviceId and a valid date (YYYY-MM-DD) are required" });
  }
  const requestedDayStart = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(requestedDayStart.getTime()) || requestedDayStart.toISOString().slice(0, 10) !== date) {
    return res.status(400).json({ error: "Data inválida; use YYYY-MM-DD." });
  }

  try {
    // 1. Fetch Service
    const services = await query<Service>(
      `SELECT id, provider_id AS "providerId", name, duration_minutes AS "durationMinutes", buffer_minutes AS "bufferMinutes", price 
       FROM services WHERE id = $1 LIMIT 1`,
      [serviceId]
    );
    if (services.length === 0) {
      return res.status(404).json({ error: "Service not found" });
    }
    const service = services[0];

    // 2. Fetch Provider
    const providers = await query<Provider>(
      `SELECT id, tenant_id AS "tenantId", name, email, bio, COALESCE(time_zone, 'America/Recife') AS "timeZone"
       FROM providers WHERE id = $1 LIMIT 1`,
      [service.providerId]
    );
    if (providers.length === 0) {
      return res.status(404).json({ error: "Provider not found" });
    }
    const provider = providers[0];

    const timeZone = provider.timeZone || "America/Recife";
    const dayBounds = getLocalDayBounds(date, timeZone);
    if (!dayBounds) return res.status(400).json({ error: "Não foi possível interpretar a data no fuso horário do profissional." });

    // Weekly rules use the weekday of the provider's local calendar date.
    const dayOfWeek = getWeekdayForDate(date);

    // 3. Resolve active availability windows for this provider/day
    const exceptions = await query<AvailabilityException>(
      `SELECT id, provider_id AS "providerId", date, is_blocked AS "isBlocked", start_time AS "startTime", end_time AS "endTime" 
       FROM availability_exceptions 
       WHERE provider_id = $1 AND date = $2 LIMIT 1`,
      [provider.id, date]
    );
    const exception = exceptions[0];

    let activeWindows: { start: string; end: string }[] = [];

    if (exception) {
      if (exception.isBlocked) {
        return res.json([]);
      } else if (exception.startTime && exception.endTime) {
        activeWindows.push({ start: exception.startTime, end: exception.endTime });
      }
    } else {
      const rules = await query<AvailabilityRule>(
        `SELECT id, provider_id AS "providerId", day_of_week AS "dayOfWeek", start_time AS "startTime", end_time AS "endTime" 
         FROM availability_rules 
         WHERE provider_id = $1 AND day_of_week = $2`,
        [provider.id, dayOfWeek]
      );
      for (const rule of rules) {
        activeWindows.push({ start: rule.startTime, end: rule.endTime });
      }
    }

    if (activeWindows.length === 0) {
      return res.json([]);
    }

    const requestedDayStart = dayBounds.start;
    const requestedDayEnd = dayBounds.end;

    // Include adjacent days so appointments and buffers crossing midnight are considered.
    const bookings = await query<any>(
      `SELECT b.id, b.starts_at AS "startsAt", b.ends_at AS "endsAt", s.buffer_minutes AS "bufferMinutes"
       FROM bookings b
       LEFT JOIN services s ON b.service_id = s.id
       WHERE b.provider_id = $1 AND b.status <> 'cancelled'
         AND b.starts_at >= $2::timestamptz - INTERVAL '2 days'
         AND b.starts_at < $3::timestamptz + INTERVAL '2 days'`,
      [provider.id, requestedDayStart.toISOString(), requestedDayEnd.toISOString()]
    );

    const slots: TimeSlot[] = [];

    const timeToMinutes = (t: string): number => {
      const [h, m] = t.split(":").map(Number);
      return h * 60 + m;
    };

    const minutesToTime = (min: number): string => {
      const h = Math.floor(min / 60).toString().padStart(2, "0");
      const m = (min % 60).toString().padStart(2, "0");
      return `${h}:${m}`;
    };

    const duration = service.durationMinutes;
    const stepMinutes = duration <= 30 ? 15 : 30;

    const blockedRanges = bookings.map(b => ({
      start: new Date(b.startsAt).getTime(),
      realEnd: new Date(b.endsAt).getTime(),
      end: new Date(b.endsAt).getTime() + (Number(b.bufferMinutes) || 0) * 60 * 1000,
      bookingId: b.id
    }));

    for (const window of activeWindows) {
      const windowStart = timeToMinutes(window.start);
      const windowEnd = timeToMinutes(window.end);

      for (let startMin = windowStart; startMin <= windowEnd - duration; startMin += stepMinutes) {
        const endMin = startMin + duration;
        if (endMin > windowEnd) continue;

        const timeStr = minutesToTime(startMin);
        const slotStart = localDateTimeToUtc(date, timeStr, timeZone);
        if (!slotStart) continue; // Skip nonexistent wall times during DST jumps.
        const slotEnd = new Date(slotStart.getTime() + duration * 60 * 1000);
        const localEnd = getZonedDateTimeParts(slotEnd, timeZone);
        if (localEnd.date !== date || localEnd.hour * 60 + localEnd.minute > windowEnd) continue;
        const slotStartMs = slotStart.getTime();
        const slotEndMs = slotEnd.getTime();
        const requestedBufferMs = Number(service.bufferMinutes) * 60 * 1000;
        let isAvailable = slotStartMs > Date.now();
        let conflictReason = isAvailable ? "" : "Horário já passou";

        for (const block of blockedRanges) {
          const coreOverlap = slotStartMs < block.realEnd && slotEndMs > block.start;
          if (coreOverlap) {
            isAvailable = false;
            conflictReason = "Sobreposição com outro agendamento";
            break;
          }

          if (slotStartMs < block.end && slotEndMs > block.start) {
            isAvailable = false;
            conflictReason = "Período de intervalo do agendamento anterior";
            break;
          }

          if (slotEndMs + requestedBufferMs > block.start && slotStartMs < block.start) {
            isAvailable = false;
            conflictReason = "Intervalo de segurança necessário antes do próximo agendamento";
            break;
          }
        }

        const datetimeStr = slotStart.toISOString();

        slots.push({
          time: timeStr,
          datetime: datetimeStr,
          available: isAvailable,
          reason: isAvailable ? undefined : conflictReason
        });
      }
    }

    slots.sort((a, b) => a.time.localeCompare(b.time));
    res.json(slots);
  } catch (error) {
    console.error("Error calculating slots:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// 10. POST a booking (includes concurrency prevention constraint check with SQL transaction)
router.post('/bookings', bookingRateLimiter, optionalAuthMiddleware, async (req: AuthenticatedRequest, res) => {
  const { providerId, serviceId, startsAt, clientName, clientEmail, clientPhone, notes } = req.body;
  
  if (!providerId || !serviceId || !startsAt || !clientName || !clientEmail || !clientPhone) {
    return res.status(400).json({ error: "Preencha todos os campos obrigatórios." });
  }
  if (typeof startsAt !== 'string' || Number.isNaN(Date.parse(startsAt))) {
    return res.status(400).json({ error: "Data/hora do agendamento inválida." });
  }
  if (typeof clientName !== 'string' || !clientName.trim() || clientName.length > 120) {
    return res.status(400).json({ error: "Nome do cliente inválido." });
  }
  if (!isValidEmail(clientEmail)) return res.status(400).json({ error: "E-mail do cliente inválido." });
  if (req.user && (req.user.role !== "client" || req.user.email.toLowerCase() !== clientEmail.trim().toLowerCase())) {
    return res.status(403).json({ error: "O e-mail do agendamento deve corresponder à conta de cliente autenticada." });
  }
  if (typeof clientPhone !== 'string' || !clientPhone.trim() || clientPhone.length > 40) {
    return res.status(400).json({ error: "Telefone do cliente inválido." });
  }
  if (notes !== undefined && notes !== null && (typeof notes !== 'string' || notes.length > 2000)) {
    return res.status(400).json({ error: "Observações inválidas." });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Fetch Service
    const serviceRes = await client.query(
      `SELECT id, provider_id AS "providerId", name, duration_minutes AS "durationMinutes", buffer_minutes AS "bufferMinutes", price 
       FROM services WHERE id = $1 LIMIT 1`,
      [serviceId]
    );
    if (serviceRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: "Serviço não encontrado." });
    }
    const service = serviceRes.rows[0];
    // The requested provider must be the actual owner of the selected service.
    if (service.providerId !== providerId) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: "O serviço não pertence ao profissional informado." });
    }
    const serviceDurationMinutes = Number(service.durationMinutes);
    const serviceBufferMinutes = Number(service.bufferMinutes) || 0;
    if (!Number.isFinite(serviceDurationMinutes) || serviceDurationMinutes <= 0 || serviceDurationMinutes > 1440 ||
        !Number.isFinite(serviceBufferMinutes) || serviceBufferMinutes < 0 || serviceBufferMinutes > 1440) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: "A duração ou o intervalo configurado para o serviço é inválido." });
    }

    // Calculate the elapsed end instant, while interpreting the schedule in the provider's zone.
    const startObj = new Date(startsAt);
    const endObj = new Date(startObj.getTime() + serviceDurationMinutes * 60 * 1000);
    const endsAt = endObj.toISOString();
    const providerResult = await client.query(
      `SELECT COALESCE(time_zone, 'America/Recife') AS "timeZone" FROM providers WHERE id = $1 LIMIT 1`,
      [providerId]
    );
    if (providerResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: "Profissional não encontrado." });
    }
    const timeZone = providerResult.rows[0].timeZone || "America/Recife";
    const localStart = getZonedDateTimeParts(startObj, timeZone);
    const localBounds = getLocalDayBounds(localStart.date, timeZone);
    if (!localBounds || !(await isWithinProviderAvailability(client, providerId, startObj, endObj, timeZone))) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: "slot_unavailable", message: "O horário está fora do expediente ou bloqueado pelo profissional." });
    }
    const dayStart = localBounds.start;
    const dayEnd = localBounds.end;

    // Serialize booking mutations per provider. A provider-wide transaction lock
    // also coordinates bookings on adjacent days when a duration/buffer crosses midnight.
    // Row locks alone do not protect an empty result set.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1), 0)`,
      [String(providerId)]
    );

    // 2. Fetch existing active bookings on the same day for this provider
    const existingRes = await client.query(
      `SELECT b.id, b.starts_at AS "startsAt", b.ends_at AS "endsAt", s.buffer_minutes AS "bufferMinutes" 
       FROM bookings b 
       LEFT JOIN services s ON b.service_id = s.id 
       WHERE b.provider_id = $1 AND b.status != 'cancelled'
         AND b.starts_at >= $2::timestamptz - INTERVAL '2 days'
         AND b.starts_at < $3::timestamptz + INTERVAL '2 days'
       FOR UPDATE OF b`,
      [providerId, dayStart.toISOString(), dayEnd.toISOString()]
    );
    const existingBookings = existingRes.rows;

    const reqStartMs = startObj.getTime();
    const reqEndMs = endObj.getTime();
    const reqBufferMs = serviceBufferMinutes * 60 * 1000;

    // Concurrency overlap & buffer validation
    for (const b of existingBookings) {
      const bStartMs = new Date(b.startsAt).getTime();
      const bEndMs = new Date(b.endsAt).getTime();
      const bBufferMs = (Number(b.bufferMinutes) || 0) * 60 * 1000;

      // Core overlap checking: Math.max(reqStartMs, bStartMs) < Math.min(reqEndMs, bEndMs)
      const coreOverlap = Math.max(reqStartMs, bStartMs) < Math.min(reqEndMs, bEndMs);
      if (coreOverlap) {
        await client.query('ROLLBACK');
        return res.status(409).json({ 
          error: "slot_unavailable", 
          message: "O horário selecionado já foi reservado por outro cliente." 
        });
      }

      // Existing booking buffer check after appointment
      if (reqStartMs >= bStartMs && reqStartMs < (bEndMs + bBufferMs)) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: "slot_unavailable",
          message: "Conflito com o período de preparação/intervalo do agendamento anterior."
        });
      }

      // New service buffer check before next appointment
      if (reqEndMs > (bStartMs - reqBufferMs) && reqStartMs < bStartMs) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: "slot_unavailable",
          message: "Este horário não oferece o intervalo necessário antes da próxima reserva."
        });
      }
    }

    // 3. Insert new booking
    const newId = "booking-" + randomUUID();
    const insertRes = await client.query(
      `INSERT INTO bookings (id, provider_id, service_id, starts_at, ends_at, client_name, client_email, client_phone, status, notes, client_user_id) 
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) 
       RETURNING id, provider_id AS "providerId", service_id AS "serviceId", starts_at AS "startsAt", ends_at AS "endsAt", client_name AS "clientName", client_email AS "clientEmail", client_phone AS "clientPhone", status, notes, client_user_id AS "clientUserId"`,
      [
        newId,
        providerId,
        serviceId,
        startsAt,
        endsAt,
        clientName.trim(),
        clientEmail.toLowerCase().trim(),
        clientPhone.trim(),
        'confirmed',
        notes || null,
        req.user?.userId || null
      ]
    );

    await client.query('COMMIT');

    const created = {
      ...insertRes.rows[0],
      startsAt: toISOString(insertRes.rows[0].startsAt),
      endsAt: toISOString(insertRes.rows[0].endsAt)
    };
    res.status(201).json(created);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error("Error creating booking:", error);
    res.status(500).json({ error: "Internal server error" });
  } finally {
    client.release();
  }
});

// 11. Update booking status
router.patch('/bookings/:id', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const { status } = req.body;
  const allowedStatuses = new Set(['pending', 'confirmed', 'completed', 'cancelled']);
  if (typeof status !== 'string' || !allowedStatuses.has(status)) {
    return res.status(400).json({ error: "Status de agendamento inválido." });
  }

  const user = req.user;
  if (!user) {
    return res.status(401).json({ error: "Não autorizado." });
  }

  try {
    const bookingRows = await query<any>(
      `SELECT provider_id AS "providerId", client_user_id AS "clientUserId", status FROM bookings WHERE id = $1`,
      [req.params.id]
    );
    if (bookingRows.length === 0) {
      return res.status(404).json({ error: "Agendamento não encontrado." });
    }
    const booking = bookingRows[0];

    // Authorization is based on both ownership and an explicit state machine.
    // Terminal states (completed/cancelled) cannot be reopened or changed.
    const currentStatus = booking.status;
    let transitionAllowed = false;

    if (user.role === 'client') {
      transitionAllowed =
        user.userId === booking.clientUserId &&
        status === 'cancelled' &&
        ['pending', 'confirmed'].includes(currentStatus);
    } else if (user.role === 'provider') {
      if (!user.providerId || user.providerId !== booking.providerId) {
        return res.status(403).json({ error: "Não autorizado a alterar este agendamento." });
      }
      transitionAllowed =
        (currentStatus === 'pending' && ['confirmed', 'cancelled'].includes(status)) ||
        (currentStatus === 'confirmed' && ['completed', 'cancelled'].includes(status));
    } else {
      return res.status(403).json({ error: "Papel sem permissão para alterar agendamentos." });
    }

    if (!transitionAllowed) {
      return res.status(409).json({ error: "Transição de status não permitida para o estado atual do agendamento." });
    }

    const rows = await query<Booking>(
      `UPDATE bookings SET status = $1
       WHERE id = $2 AND status = $5
         AND (($3 = 'client' AND client_user_id = $6 AND $1 = 'cancelled')
           OR ($3 = 'provider' AND provider_id = $4
             AND (($5 = 'pending' AND $1 IN ('confirmed', 'cancelled'))
               OR ($5 = 'confirmed' AND $1 IN ('completed', 'cancelled')))))
       RETURNING id, provider_id AS "providerId", service_id AS "serviceId", starts_at AS "startsAt", ends_at AS "endsAt", client_name AS "clientName", client_email AS "clientEmail", client_phone AS "clientPhone", status, notes`,
      [status, req.params.id, user.role, user.providerId || null, currentStatus, user.userId]
    );
    if (rows.length === 0) {
      return res.status(409).json({ error: "O agendamento foi alterado por outra solicitação ou a transição não é permitida." });
    }
    const updated = {
      ...rows[0],
      startsAt: toISOString(rows[0].startsAt),
      endsAt: toISOString(rows[0].endsAt)
    };
    res.json(updated);
  } catch (error) {
    console.error("Error updating booking status:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// 12. Delete booking
router.delete('/bookings/:id', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user) return res.status(401).json({ error: "Não autorizado." });
  if (user.role !== 'provider' || !user.providerId) return res.status(403).json({ error: "Somente o profissional responsável pode excluir agendamentos. Clientes devem cancelar o agendamento." });
  try {
    const deleted = await query(`DELETE FROM bookings WHERE id = $1 AND provider_id = $2 RETURNING id`, [req.params.id, user.providerId]);
    if (deleted.length === 0) return res.status(404).json({ error: "Agendamento não encontrado." });
    res.json({ success: true });
  } catch (error) {
    console.error("Error deleting booking:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// --- Authentication Endpoints ---

// Auth: Register Client / Provider
router.post('/auth/register', authRateLimiter, async (req, res) => {
  const { email, password, name } = req.body;
  if (!email || !password || !name) {
    return res.status(400).json({ error: "E-mail, senha e nome são obrigatórios." });
  }
  if (!isValidEmail(email)) return res.status(400).json({ error: "Formato de e-mail inválido." });
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
    return res.status(400).json({ error: "A senha deve ter entre 12 e 128 caracteres." });
  }
  if (typeof name !== 'string' || !name.trim() || name.length > 120) return res.status(400).json({ error: "Nome inválido." });

  try {
    const secret = getJwtSecret();
    const normalizedEmail = email.toLowerCase().trim();
    const existing = await query(`SELECT id FROM users WHERE email = $1`, [normalizedEmail]);
    if (existing.length > 0) {
      return res.status(409).json({ error: "Este e-mail já está cadastrado." });
    }

    // Random UUID avoids predictable IDs and timestamp collisions during concurrent signups.
    const id = "user-" + randomUUID();
    const passwordHash = await bcrypt.hash(password, 12);
    // Public self-registration creates clients only. Provider accounts must be
    // created through tenant onboarding, which binds tenant/provider IDs server-side.
    const userRole = 'client';
    const providerId: string | null = null;
    const userTenantId: string | null = null;
    await query(
      `INSERT INTO users (id, email, password_hash, name, role, tenant_id, provider_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, normalizedEmail, passwordHash, name.trim(), userRole, userTenantId, providerId]
    );

    const token = jwt.sign(
      { userId: id, email: normalizedEmail, name: name.trim(), role: userRole, tenantId: userTenantId, providerId },
      secret,
      { expiresIn: '30d' }
    );

    res.status(201).json({
      token,
      user: { id, email: normalizedEmail, name: name.trim(), role: userRole, tenantId: userTenantId, providerId }
    });
  } catch (error) {
    const dbError = error as { code?: string; constraint?: string };
    if (dbError.code === '23505' && dbError.constraint === 'users_email_key') {
      return res.status(409).json({ error: "Este e-mail já está cadastrado." });
    }
    console.error("Register error:", error);
    res.status(500).json({ error: "Erro interno no servidor." });
  }
});

// Accept a tenant-scoped professional invitation and create the account atomically.
router.post('/auth/accept-professional-invite', authRateLimiter, async (req, res) => {
  const { token, password } = req.body ?? {};
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,60}$/.test(token) ||
      typeof password !== 'string' || password.length < 12 || password.length > 128) {
    return res.status(400).json({ error: 'Convite ou senha inválidos. A senha deve ter entre 12 e 128 caracteres.' });
  }

  const tokenHash = createHash('sha256').update(token).digest('hex');
  const client = await pool.connect();
  let account: { id: string; email: string; name: string; tenantId: string; providerId: string } | null = null;
  try {
    await client.query('BEGIN');
    const invitation = await client.query(
      `SELECT i.id, i.email, i.tenant_id AS "tenantId", i.provider_id AS "providerId",
              i.expires_at AS "expiresAt", i.expires_at > NOW() AS "isUnexpired",
              i.consumed_at AS "consumedAt", i.revoked_at AS "revokedAt",
              p.name, p.email AS "providerEmail", p.active
         FROM professional_access_invites i
         JOIN providers p ON p.id=i.provider_id AND p.tenant_id=i.tenant_id
        WHERE i.token_hash=$1
        FOR UPDATE OF i, p`,
      [tokenHash]
    );
    const invite = invitation.rows[0];
    if (!invite || invite.consumedAt || invite.revokedAt ||
        invite.isUnexpired !== true || invite.active !== true ||
        String(invite.email).trim().toLowerCase() !== String(invite.providerEmail).trim().toLowerCase()) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Este convite é inválido, expirou ou foi revogado.' });
    }
    const existing = await client.query(
      'SELECT id FROM users WHERE email=$1 OR provider_id=$2 LIMIT 1',
      [String(invite.email).trim().toLowerCase(), invite.providerId]
    );
    if (existing.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Este profissional já possui uma conta ou o e-mail está em uso.' });
    }

    const userId = 'user-' + randomUUID();
    const passwordHash = await bcrypt.hash(password, 12);
    await client.query(
      `INSERT INTO users (id,email,password_hash,name,role,tenant_id,provider_id,is_tenant_admin)
       VALUES ($1,$2,$3,$4,'provider',$5,$6,FALSE)`,
      [userId, String(invite.email).trim().toLowerCase(), passwordHash, String(invite.name), invite.tenantId, invite.providerId]
    );
    await client.query(
      'UPDATE professional_access_invites SET consumed_at=NOW() WHERE id=$1 AND consumed_at IS NULL AND revoked_at IS NULL',
      [invite.id]
    );
    await client.query('COMMIT');
    account = {
      id: userId,
      email: String(invite.email).trim().toLowerCase(),
      name: String(invite.name),
      tenantId: String(invite.tenantId),
      providerId: String(invite.providerId)
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    const dbError = error as { code?: string };
    if (dbError.code === '23505') return res.status(409).json({ error: 'Este profissional já possui uma conta ou o e-mail está em uso.' });
    console.error('Professional invitation acceptance failed.');
    return res.status(500).json({ error: 'Não foi possível ativar a conta.' });
  } finally {
    client.release();
  }

  if (!account) return res.status(400).json({ error: 'Este convite é inválido, expirou ou foi revogado.' });
  try {
    const secret = getJwtSecret();
    const payload = {
      userId: account.id, email: account.email, name: account.name,
      role: 'provider', tenantId: account.tenantId, providerId: account.providerId
    };
    const accessToken = jwt.sign(payload, secret, { expiresIn: '30d' });
    return res.status(201).json({
      token: accessToken,
      user: {
        id: account.id, email: account.email, name: account.name,
        role: 'provider', tenantId: account.tenantId, providerId: account.providerId
      }
    });
  } catch {
    return res.status(500).json({ error: 'Conta criada, mas não foi possível iniciar a sessão. Faça login.' });
  }
});

// Auth: Login
router.post('/auth/login', authRateLimiter, async (req, res) => {
  const { email, password } = req.body;
  if (typeof email !== 'string' || !isValidEmail(email) ||
      typeof password !== 'string' || !password || password.length > 128) {
    return res.status(400).json({ error: "E-mail e senha válidos são obrigatórios." });
  }

  try {
    const normalizedEmail = email.toLowerCase().trim();
    const users = await query(
      `SELECT u.id, u.email, u.password_hash AS "passwordHash", u.name, u.role,
              u.tenant_id AS "tenantId", u.provider_id AS "providerId",
              p.active AS "providerActive", p.tenant_id AS "providerTenantId"
         FROM users u
         LEFT JOIN providers p ON p.id = u.provider_id
        WHERE u.email = $1 LIMIT 1`,
      [normalizedEmail]
    );
    if (users.length === 0) {
      return res.status(401).json({ error: "Credenciais inválidas." });
    }

    const user = users[0];
    const match = await bcrypt.compare(password, user.passwordHash);
    if (!match) {
      return res.status(401).json({ error: "Credenciais inválidas." });
    }

    // Provider access is only valid while the linked professional is active
    // and both records agree on tenant ownership.
    if (user.role === 'provider' &&
        (typeof user.providerId !== 'string' || !user.providerId ||
         user.providerActive !== true || !user.tenantId ||
         user.providerTenantId !== user.tenantId)) {
      return res.status(403).json({ error: "Acesso indisponível. O profissional está inativo ou sem vínculo válido." });
    }

    // Never issue tokens for unsupported database roles or incomplete provider identities.
    if (!['client', 'provider'].includes(user.role) ||
        (user.role === 'provider' && (typeof user.providerId !== 'string' || !user.providerId))) {
      return res.status(403).json({ error: "Conta sem configuração de acesso válida. Contate o suporte." });
    }

    const secret = getJwtSecret();

    const payload = {
      userId: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      tenantId: user.tenantId,
      providerId: user.providerId
    };

    const token = jwt.sign(payload, secret, { expiresIn: '30d' });

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        tenantId: user.tenantId,
        providerId: user.providerId
      }
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ error: "Erro interno no servidor." });
  }
});

// Auth: Social Login
router.post('/auth/social-login', authRateLimiter, (_req, res) => {
  // Do not accept client-supplied email/name as proof of identity.
  // Re-enable only after server-side OAuth token verification is implemented.
  return res.status(501).json({ error: "Login social temporariamente indisponível; use e-mail e senha." });
});

// // Auth: Get Profile
router.get('/auth/me', authMiddleware, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});

// --- Protected Booking Management Endpoints ---

// Get My Bookings (for Client or Provider)
router.get('/bookings/my', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ error: "Não autorizado." });
  }

  try {
    let bookings;
    if (user.role === 'client') {
      bookings = await query<any>(
        `SELECT b.id, b.provider_id AS "providerId", b.service_id AS "serviceId", b.starts_at AS "startsAt", b.ends_at AS "endsAt", 
                b.client_name AS "clientName", b.client_email AS "clientEmail", b.client_phone AS "clientPhone", b.status, b.notes,
                s.name AS "serviceName", p.name AS "providerName",
                COALESCE(p.time_zone, 'America/Recife') AS "timeZone"
         FROM bookings b
         LEFT JOIN services s ON b.service_id = s.id
         LEFT JOIN providers p ON b.provider_id = p.id
         WHERE b.client_user_id = $1
         ORDER BY b.starts_at DESC`,
        [user.userId]
      );
    } else {
      bookings = await query<any>(
        `SELECT b.id, b.provider_id AS "providerId", b.service_id AS "serviceId", b.starts_at AS "startsAt", b.ends_at AS "endsAt", 
                b.client_name AS "clientName", b.client_email AS "clientEmail", b.client_phone AS "clientPhone", b.status, b.notes,
                s.name AS "serviceName", p.name AS "providerName",
                COALESCE(p.time_zone, 'America/Recife') AS "timeZone"
         FROM bookings b
         LEFT JOIN services s ON b.service_id = s.id
         LEFT JOIN providers p ON b.provider_id = p.id
         WHERE b.provider_id = $1
         ORDER BY b.starts_at DESC`,
        [user.providerId]
      );
    }

    const mapped = bookings.map(b => ({
      ...b,
      startsAt: toISOString(b.startsAt),
      endsAt: toISOString(b.endsAt)
    }));
    res.json(mapped);
  } catch (error) {
    console.error("Error fetching my bookings:", error);
    res.status(500).json({ error: "Erro interno no servidor." });
  }
});

// Reschedule Booking
router.patch('/bookings/:id/reschedule', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const { startsAt } = req.body;
  const bookingId = req.params.id;
  const user = req.user;

  if (typeof startsAt !== 'string' || !startsAt.trim() || Number.isNaN(Date.parse(startsAt))) {
    return res.status(400).json({ error: "Data/hora de início inválida." });
  }
  if (!user) return res.status(401).json({ error: "Não autorizado." });

  const startObj = new Date(startsAt);
  if (!Number.isFinite(startObj.getTime())) {
    return res.status(400).json({ error: "Data/hora de início inválida." });
  }

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;

    // Read without locking first so every scheduling operation acquires locks
    // in the same order: provider advisory lock, then booking row lock. This
    // avoids a deadlock with booking creation, which takes the provider lock first.
    const initialBookingResult = await client.query(
      `SELECT id, provider_id AS "providerId", client_user_id AS "clientUserId"
       FROM bookings WHERE id = $1`,
      [bookingId]
    );
    if (initialBookingResult.rows.length === 0) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(404).json({ error: "Agendamento não encontrado." });
    }
    const initialBooking = initialBookingResult.rows[0];
    const initiallyAuthorized =
      (user.role === 'client' && user.userId === initialBooking.clientUserId) ||
      (user.role === 'provider' && !!user.providerId && user.providerId === initialBooking.providerId);
    if (!initiallyAuthorized) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(403).json({ error: "Você não tem permissão para alterar este agendamento." });
    }

    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1), 0)`,
      [String(initialBooking.providerId)]
    );

    const bookingResult = await client.query(
      `SELECT id, provider_id AS "providerId", service_id AS "serviceId",
              client_user_id AS "clientUserId", status
       FROM bookings WHERE id = $1 FOR UPDATE`,
      [bookingId]
    );
    if (bookingResult.rows.length === 0) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(404).json({ error: "Agendamento não encontrado." });
    }
    const booking = bookingResult.rows[0];
    if (booking.providerId !== initialBooking.providerId) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(409).json({ error: "O profissional do agendamento mudou; atualize e tente novamente." });
    }

    if (user.role === 'client') {
      if (user.userId !== booking.clientUserId) {
        await client.query('ROLLBACK');
        transactionOpen = false;
        return res.status(403).json({ error: "Você não tem permissão para alterar este agendamento." });
      }
    } else if (user.role === 'provider') {
      if (!user.providerId || user.providerId !== booking.providerId) {
        await client.query('ROLLBACK');
        transactionOpen = false;
        return res.status(403).json({ error: "Você não tem permissão para alterar este agendamento." });
      }
    } else {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(403).json({ error: "Papel sem permissão para reagendar." });
    }

    if (!['pending', 'confirmed'].includes(booking.status)) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(409).json({ error: "Agendamentos concluídos ou cancelados não podem ser reagendados." });
    }

    const serviceResult = await client.query(
      `SELECT id, provider_id AS "providerId",
              duration_minutes AS "durationMinutes", buffer_minutes AS "bufferMinutes"
       FROM services WHERE id = $1 LIMIT 1`,
      [booking.serviceId]
    );
    if (serviceResult.rows.length === 0 || serviceResult.rows[0].providerId !== booking.providerId) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(409).json({ error: "O serviço associado ao agendamento é inválido." });
    }
    const service = serviceResult.rows[0];
    const durationMinutes = Number(service.durationMinutes);
    const serviceBufferMinutes = Number(service.bufferMinutes) || 0;
    if (!Number.isFinite(durationMinutes) || durationMinutes <= 0 || durationMinutes > 1440 || !Number.isFinite(serviceBufferMinutes) || serviceBufferMinutes < 0 || serviceBufferMinutes > 1440) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(409).json({ error: "A duração ou o intervalo do serviço é inválido." });
    }

    const endsAt = new Date(startObj.getTime() + durationMinutes * 60 * 1000).toISOString();
    const providerResult = await client.query(
      `SELECT COALESCE(time_zone, 'America/Recife') AS "timeZone" FROM providers WHERE id = $1 LIMIT 1`,
      [booking.providerId]
    );
    if (providerResult.rows.length === 0) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(409).json({ error: "Profissional não encontrado." });
    }
    const timeZone = providerResult.rows[0].timeZone || "America/Recife";
    const localStart = getZonedDateTimeParts(startObj, timeZone);
    const localBounds = getLocalDayBounds(localStart.date, timeZone);
    if (!localBounds || !(await isWithinProviderAvailability(client, booking.providerId, startObj, new Date(endsAt), timeZone))) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(409).json({ error: "slot_unavailable", message: "O horário está fora do expediente ou bloqueado pelo profissional." });
    }
    const dayStart = localBounds.start;
    const dayEnd = localBounds.end;

    // Use the same provider-wide transaction lock as booking creation. This avoids
    // races with adjacent-day buffers and also serializes empty-result checks.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1), 0)`,
      [String(booking.providerId)]
    );

    // Include adjacent UTC days so appointments near midnight and buffers are checked.
    const existingResult = await client.query(
      `SELECT b.id, b.starts_at AS "startsAt", b.ends_at AS "endsAt",
              COALESCE(s.buffer_minutes, 0) AS "bufferMinutes"
       FROM bookings b
       LEFT JOIN services s ON b.service_id = s.id
       WHERE b.provider_id = $1 AND b.status <> 'cancelled'
         AND b.starts_at >= $2::timestamptz - INTERVAL '2 days'
         AND b.starts_at < $3::timestamptz + INTERVAL '2 days'
         AND b.id <> $4
       FOR UPDATE OF b`,
      [booking.providerId, dayStart.toISOString(), dayEnd.toISOString(), bookingId]
    );

    const requestedStartMs = startObj.getTime();
    const requestedEndMs = new Date(endsAt).getTime();
    const requestedBufferMs = serviceBufferMinutes * 60 * 1000;

    for (const existing of existingResult.rows) {
      const existingStartMs = new Date(existing.startsAt).getTime();
      const existingEndMs = new Date(existing.endsAt).getTime();
      const existingBufferMs = (Number(existing.bufferMinutes) || 0) * 60 * 1000;

      const overlaps = requestedStartMs < existingEndMs && requestedEndMs > existingStartMs;
      const overlapsExistingBuffer = requestedStartMs < existingEndMs + existingBufferMs && requestedEndMs > existingStartMs;
      const violatesRequestedBuffer = requestedEndMs + requestedBufferMs > existingStartMs && requestedStartMs < existingStartMs;

      if (overlaps || overlapsExistingBuffer || violatesRequestedBuffer) {
        await client.query('ROLLBACK');
        transactionOpen = false;
        return res.status(409).json({
          error: "slot_unavailable",
          message: "O horário selecionado conflita com outra reserva ou com o intervalo de segurança."
        });
      }
    }

    const updateResult = await client.query(
      `UPDATE bookings
       SET starts_at = $1, ends_at = $2
       WHERE id = $3 AND status = $7
         AND (($4 = 'client' AND client_user_id = $5)
           OR ($4 = 'provider' AND provider_id = $6))
       RETURNING id, provider_id AS "providerId", service_id AS "serviceId",
                 starts_at AS "startsAt", ends_at AS "endsAt",
                 client_name AS "clientName", client_email AS "clientEmail",
                 client_phone AS "clientPhone", status, notes`,
      [startObj.toISOString(), endsAt, bookingId, user.role, user.userId, user.providerId || null, booking.status]
    );

    if (updateResult.rows.length === 0) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(409).json({ error: "O agendamento mudou durante a operação; atualize e tente novamente." });
    }

    await client.query('COMMIT');
    transactionOpen = false;
    const updated = {
      ...updateResult.rows[0],
      startsAt: toISOString(updateResult.rows[0].startsAt),
      endsAt: toISOString(updateResult.rows[0].endsAt)
    };
    return res.json(updated);
  } catch (error) {
    if (transactionOpen) {
      try { await client.query('ROLLBACK'); } catch { /* preserve original error */ }
    }
    console.error("Reschedule booking error:", error);
    return res.status(500).json({ error: "Erro interno no servidor." });
  } finally {
    client.release();
  }
});
router.use('/financeiro', financeiroRouter);

export default router;
