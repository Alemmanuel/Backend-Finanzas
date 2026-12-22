const express = require('express');
const pool = require('./db');
const push = require('./push');
const router = express.Router();

function formatDateForDb(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getCycleDates(now = new Date(), cycleStartDay = 25) {
  const dayStart = Math.min(31, Math.max(1, Number(cycleStartDay) || 25));
  const clamp = (y, m) => new Date(y, m + 1, 0).getDate();
  let y = now.getFullYear();
  let m = now.getMonth();
  if (now.getDate() < dayStart) {
    m -= 1;
    if (m < 0) { m = 11; y -= 1; }
  }
  const start = new Date(y, m, Math.min(dayStart, clamp(y, m)), 0, 0, 0, 0);
  let ny = y;
  let nm = m + 1;
  if (nm > 11) { nm = 0; ny += 1; }
  const nextStart = new Date(ny, nm, Math.min(dayStart, clamp(ny, nm)), 0, 0, 0, 0);
  const end = new Date(nextStart.getTime() - 1);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

async function getUserCycleStartDay(userId) {
  try {
    const { rows } = await pool.query('SELECT cycle_start_day FROM user_settings WHERE user_id = $1', [userId]);
    const day = rows[0] && rows[0].cycle_start_day ? Number(rows[0].cycle_start_day) : 25;
    return Math.min(31, Math.max(1, day || 25));
  } catch (e) {
    return 25;
  }
}

router.get('/transactions', async (req, res) => {
  const { user_id } = req.query;
  if (!user_id) {
    return res.status(400).json({ error: 'user_id es requerido' });
  }
  try {
    const { rows } = await pool.query(
      "SELECT id, user_id, type, amount, description, category, date::date::text AS date, created_at FROM transactions WHERE user_id = $1 ORDER BY date DESC",
      [user_id]
    );
    res.json({ data: rows, source: 'db' });
  } catch (error) {
    console.error('Error en GET /transactions:', error.message);
    res.status(500).json({ error: 'Error al obtener transacciones', details: error.message });
  }
});

router.post('/transactions', async (req, res) => {
  const client = await pool.connect();
  try {
    const { type, amount, description, date, category, user_id } = req.body;
    if (!type || amount === undefined || !description || !date || !user_id) {
      return res.status(400).json({ error: 'Faltan datos requeridos', received: req.body });
    }
    const query = `
      INSERT INTO transactions (type, amount, description, date, category, user_id)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id, user_id, type, amount, description, category, date::date::text AS date, created_at`;
    const values = [type, amount, description, date, category || null, user_id];
    const { rows } = await client.query(query, values);
    res.status(201).json({ message: 'Transacción agregada', transaction: rows[0] });
  } catch (error) {
    console.error('Error en POST /transactions:', error.message);
    res.status(500).json({ error: 'Error al agregar transacción', details: error.message });
  } finally {
    client.release();
  }
});

router.put('/transactions/:id', async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { type, amount, description, date, category, user_id } = req.body;
    if (user_id === undefined || user_id === null) {
      return res.status(400).json({ error: 'user_id es requerido' });
    }
    const query = `
      UPDATE transactions
      SET type = $1, amount = $2, description = $3, date = $4, category = $5
      WHERE id = $6 AND user_id = $7
      RETURNING id, user_id, type, amount, description, category, date::date::text AS date, created_at`;
    const values = [type, amount, description, date, category || null, id, user_id];
    const { rows } = await client.query(query, values);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Transacción no encontrada' });
    }
    res.json({ message: 'Transacción actualizada', transaction: rows[0] });
  } catch (error) {
    console.error('Error en PUT /transactions/:id:', error.message);
    res.status(500).json({ error: 'Error al actualizar transacción', details: error.message });
  } finally {
    client.release();
  }
});

router.delete('/transactions/all', async (req, res) => {
  try {
    const { user_id } = req.query;
    if (!user_id) {
      return res.status(400).json({ error: 'user_id es requerido' });
    }
    await pool.query('DELETE FROM transactions WHERE user_id = $1', [user_id]);
    res.json({ message: 'Todos los datos han sido eliminados' });
  } catch (error) {
    console.error('Error en DELETE /transactions/all:', error.message);
    res.status(500).json({ error: 'Error al limpiar la base de datos', details: error.message });
  }
});

router.delete('/transactions/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { user_id } = req.query;
    if (!user_id) {
      return res.status(400).json({ error: 'user_id es requerido' });
    }
    const { rowCount } = await pool.query(
      'DELETE FROM transactions WHERE id = $1 AND user_id = $2',
      [id, user_id]
    );
    if (rowCount === 0) {
      return res.status(404).json({ error: 'Transacción no encontrada' });
    }
    res.json({ message: 'Transacción eliminada', id });
  } catch (error) {
    console.error('Error en DELETE /transactions/:id:', error.message);
    res.status(500).json({ error: 'Error al eliminar transacción', details: error.message });
  }
});

// --- BUDGETS ---

router.get('/budgets', async (req, res) => {
  const { user_id } = req.query;
  if (!user_id) {
    return res.status(400).json({ error: 'user_id es requerido' });
  }
  try {
    const { rows } = await pool.query(
      'SELECT id, category, limit_amount FROM budgets WHERE user_id = $1 ORDER BY category',
      [user_id]
    );
    res.json({ data: rows });
  } catch (error) {
    console.error('Error en GET /budgets:', error.message);
    res.status(500).json({ error: 'Error al obtener presupuestos', details: error.message });
  }
});

router.post('/budgets', async (req, res) => {
  const { user_id, category, limit_amount } = req.body;
  if (!user_id || !category || limit_amount === undefined) {
    return res.status(400).json({ error: 'Faltan datos requeridos' });
  }
  try {
    const { rows } = await pool.query(
      `INSERT INTO budgets (user_id, category, limit_amount)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, category)
       DO UPDATE SET limit_amount = $3
       RETURNING id, category, limit_amount`,
      [user_id, category, limit_amount]
    );
    res.status(201).json({ data: rows[0] });
  } catch (error) {
    console.error('Error en POST /budgets:', error.message);
    res.status(500).json({ error: 'Error al guardar presupuesto', details: error.message });
  }
});

router.delete('/budgets/:category', async (req, res) => {
  const { user_id } = req.query;
  const { category } = req.params;
  if (!user_id || !category) {
    return res.status(400).json({ error: 'user_id y category son requeridos' });
  }
  try {
    const { rowCount } = await pool.query(
      'DELETE FROM budgets WHERE user_id = $1 AND category = $2',
      [user_id, category]
    );
    if (rowCount === 0) {
      return res.status(404).json({ error: 'Presupuesto no encontrado' });
    }
    res.json({ message: 'Presupuesto eliminado' });
  } catch (error) {
    console.error('Error en DELETE /budgets/:category:', error.message);
    res.status(500).json({ error: 'Error al eliminar presupuesto', details: error.message });
  }
});

// --- ALERTAS DE PRESUPUESTO ---

function formatCOP(n) {
  return new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(n);
}

const DAILY_REMINDER_TITLE = '¿Ya registraste tus gastos de hoy?';
const DAILY_REMINDER_BODY = 'No dejes que se te escapen 💸';
const WEEKLY_REMINDER_TITLE = (total) => `Esta semana gastaste ${formatCOP(total)}`;
const WEEKLY_REMINDER_BODY = 'El próximo domingo te reto a gastar menos';
const INACTIVITY_REMINDER_TITLE = 'Los gastos están de vacaciones';
const INACTIVITY_REMINDER_BODY = '¡Regístralos antes de que se escondan! 😄';
const INACTIVITY_DAYS = 2;

const DAILY_HOUR = 20;
const WEEKLY_WEEKDAY = 'Sun';

async function getSubscriptions(userId) {
  const { rows } = await pool.query(
    'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1',
    [userId]
  );
  return rows.map(r => ({
    endpoint: r.endpoint,
    keys: { p256dh: r.p256dh, auth: r.auth }
  }));
}

async function pushToUser(userId, title, body, url) {
  const subscriptions = await getSubscriptions(userId);
  for (const sub of subscriptions) {
    const result = await push.sendPush(sub, title, body, url);
    if (result && result.expired) {
      try {
        await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [sub.endpoint]);
      } catch (e) {
        console.error('Error limpiando suscripción expirada:', e.message);
      }
    }
  }
}

async function logNotification(userId, type, period) {
  await pool.query(
    `INSERT INTO notification_log (user_id, type, period)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, type, period) DO NOTHING`,
    [userId, type, period]
  );
}

async function hasSentNotification(userId, type, period) {
  const { rows } = await pool.query(
    'SELECT 1 FROM notification_log WHERE user_id = $1 AND type = $2 AND period = $3',
    [userId, type, period]
  );
  return rows.length > 0;
}

function getColombiaParts() {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Bogota',
    hour12: false,
    hour: '2-digit',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const parts = {};
  fmt.formatToParts(new Date()).forEach(p => { parts[p.type] = p.value; });
  return {
    hour: Number(parts.hour),
    weekday: parts.weekday,
    date: `${parts.year}-${parts.month}-${parts.day}`
  };
}

function daysSince(dateStr) {
  const today = getColombiaParts().date;
  const last = new Date(dateStr);
  const current = new Date(today + 'T00:00:00');
  return Math.floor((current - last) / 86400000);
}

async function getNotificationSettings(userId) {
  const { rows } = await pool.query(
    'SELECT daily_enabled, weekly_enabled, inactivity_enabled FROM notification_settings WHERE user_id = $1',
    [userId]
  );
  if (rows.length > 0) {
    return { daily_enabled: rows[0].daily_enabled, weekly_enabled: rows[0].weekly_enabled, inactivity_enabled: rows[0].inactivity_enabled };
  }
  const defaults = { daily_enabled: true, weekly_enabled: true, inactivity_enabled: true };
  try {
    await pool.query(
      'INSERT INTO notification_settings (user_id) VALUES ($1)',
      [userId]
    );
  } catch (e) {
    console.error('Error creando settings de notificaciones:', e.message);
  }
  return defaults;
}

async function checkReminders(userId) {
  const settings = await getNotificationSettings(userId);
  const parts = getColombiaParts();
  const sent = [];

  if (settings.daily_enabled && parts.hour === DAILY_HOUR && !(await hasSentNotification(userId, 'daily', parts.date))) {
    const { rows } = await pool.query(
      "SELECT 1 FROM transactions WHERE user_id = $1 AND type = 'expense' AND date = $2 LIMIT 1",
      [userId, parts.date]
    );
    if (rows.length === 0) {
      await pushToUser(userId, DAILY_REMINDER_TITLE, DAILY_REMINDER_BODY, '/#transactions');
      await logNotification(userId, 'daily', parts.date);
      sent.push('daily');
    }
  }

  if (settings.weekly_enabled && parts.weekday === WEEKLY_WEEKDAY && parts.hour === DAILY_HOUR && !(await hasSentNotification(userId, 'weekly', parts.date))) {
    const weekAgo = new Date();
    weekAgo.setUTCDate(weekAgo.getUTCDate() - 7);
    const { rows } = await pool.query(
      "SELECT COALESCE(SUM(amount), 0) AS total FROM transactions WHERE user_id = $1 AND type = 'expense' AND date >= $2",
      [userId, weekAgo]
    );
    const total = Number(rows[0].total);
    if (total > 0) {
      await pushToUser(userId, WEEKLY_REMINDER_TITLE(total), WEEKLY_REMINDER_BODY, '/#transactions');
      await logNotification(userId, 'weekly', parts.date);
      sent.push('weekly');
    }
  }

  if (settings.inactivity_enabled && !(await hasSentNotification(userId, 'inactivity', parts.date))) {
    const { rows } = await pool.query(
      "SELECT MAX(date::date::text) AS last FROM transactions WHERE user_id = $1 AND type = 'expense'",
      [userId]
    );
    if (rows[0].last && daysSince(rows[0].last) >= INACTIVITY_DAYS) {
      await pushToUser(userId, INACTIVITY_REMINDER_TITLE, INACTIVITY_REMINDER_BODY, '/#transactions');
      await logNotification(userId, 'inactivity', parts.date);
      sent.push('inactivity');
    }
  }

  return { sent };
}

async function checkBudgetAlerts(userId, startDate, endDate) {
  const fallback = getCycleDates(new Date(), await getUserCycleStartDay(userId));
  const start = startDate || formatDateForDb(fallback.start);
  const end = endDate || formatDateForDb(fallback.end);
  const { rows: budgets } = await pool.query(
    'SELECT id, category, limit_amount FROM budgets WHERE user_id = $1',
    [userId]
  );
  const { rows: tx } = await pool.query(
    "SELECT category, amount FROM transactions WHERE user_id = $1 AND type = 'expense' AND date >= $2 AND date <= $3",
    [userId, start, end]
  );

  const spentByCategory = {};
  tx.forEach(t => {
    const cat = t.category || 'Sin categoría';
    spentByCategory[cat] = (spentByCategory[cat] || 0) + Number(t.amount);
  });

  const alerts = [];

  for (const b of budgets) {
    const limit = Number(b.limit_amount);
    const spent = spentByCategory[b.category] || 0;
    const pct = limit > 0 ? (spent / limit) * 100 : 0;

    const level = pct >= 100 ? 'exceeded' : pct >= 80 ? 'warning' : null;
    if (!level) continue;

    alerts.push({ category: b.category, level, pct, spent, limit });
  }

  return { alerts };
}

router.post('/alerts/check-budgets', async (req, res) => {
  const { user_id, start_date, end_date } = req.body;
  if (!user_id) {
    return res.status(400).json({ error: 'user_id es requerido' });
  }
  try {
    const { alerts } = await checkBudgetAlerts(user_id, start_date, end_date);
    res.json({ alerts });
  } catch (error) {
    console.error('Error en POST /alerts/check-budgets:', error.message);
    res.status(500).json({ error: 'Error al verificar alertas', details: error.message });
  }
});

// --- SUSCRIPCIONES PUSH ---

router.get('/push/vapid-public-key', (req, res) => {
  if (!push.isConfigured()) {
    return res.status(500).json({ error: 'VAPID no configurado en el servidor' });
  }
  res.json({ publicKey: process.env.VAPID_PUBLIC_KEY });
});

router.post('/push/subscribe', async (req, res) => {
  const { user_id, subscription } = req.body;
  if (!user_id || !subscription || !subscription.endpoint || !subscription.keys || !subscription.keys.p256dh || !subscription.keys.auth) {
    return res.status(400).json({ error: 'user_id y subscription son requeridos' });
  }
  try {
    await pool.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint)
       DO UPDATE SET user_id = $1, p256dh = $3, auth = $4`,
      [user_id, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth]
    );
    res.status(201).json({ message: 'Suscripción guardada' });
  } catch (error) {
    console.error('Error en POST /push/subscribe:', error.message);
    res.status(500).json({ error: 'Error al guardar suscripción', details: error.message });
  }
});

router.delete('/push/subscribe', async (req, res) => {
  const { user_id, endpoint } = req.body;
  if (!user_id || !endpoint) {
    return res.status(400).json({ error: 'user_id y endpoint son requeridos' });
  }
  try {
    await pool.query(
      'DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2',
      [endpoint, user_id]
    );
    res.json({ message: 'Suscripción eliminada' });
  } catch (error) {
    console.error('Error en DELETE /push/subscribe:', error.message);
    res.status(500).json({ error: 'Error al eliminar suscripción', details: error.message });
  }
});

// --- CATEGORÍAS ---

router.get('/categories', async (req, res) => {
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id es requerido' });
  try {
    const { rows } = await pool.query(
      'SELECT id, name, color FROM categories WHERE user_id = $1 ORDER BY name',
      [user_id]
    );
    res.json({ data: rows });
  } catch (error) {
    console.error('Error en GET /categories:', error.message);
    res.status(500).json({ error: 'Error al obtener categorías', details: error.message });
  }
});

router.post('/categories', async (req, res) => {
  const { user_id, name, color } = req.body;
  if (!user_id || !name) return res.status(400).json({ error: 'user_id y name son requeridos' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO categories (user_id, name, color)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, name)
       DO UPDATE SET color = $3
       RETURNING id, name, color`,
      [user_id, name, color || null]
    );
    res.status(201).json({ data: rows[0] });
  } catch (error) {
    console.error('Error en POST /categories:', error.message);
    res.status(500).json({ error: 'Error al guardar categoría', details: error.message });
  }
});

router.delete('/categories/:name', async (req, res) => {
  const { user_id } = req.query;
  const { name } = req.params;
  if (!user_id || !name) return res.status(400).json({ error: 'user_id y name son requeridos' });
  try {
    const { rowCount } = await pool.query(
      'DELETE FROM categories WHERE user_id = $1 AND name = $2',
      [user_id, name]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Categoría no encontrada' });
    res.json({ message: 'Categoría eliminada' });
  } catch (error) {
    console.error('Error en DELETE /categories/:name:', error.message);
    res.status(500).json({ error: 'Error al eliminar categoría', details: error.message });
  }
});

// --- AJUSTES DE NOTIFICACIONES ---

router.get('/notification-settings', async (req, res) => {
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id es requerido' });
  try {
    const settings = await getNotificationSettings(user_id);
    res.json({ data: settings });
  } catch (error) {
    console.error('Error en GET /notification-settings:', error.message);
    res.status(500).json({ error: 'Error al obtener ajustes', details: error.message });
  }
});

router.put('/notification-settings', async (req, res) => {
  const { user_id } = req.body;
  const { daily_enabled, weekly_enabled, inactivity_enabled } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id es requerido' });
  try {
    await pool.query(
      `INSERT INTO notification_settings (user_id, daily_enabled, weekly_enabled, inactivity_enabled)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id)
       DO UPDATE SET daily_enabled = $2, weekly_enabled = $3, inactivity_enabled = $4`,
      [user_id, Boolean(daily_enabled), Boolean(weekly_enabled), Boolean(inactivity_enabled)]
    );
    res.json({ message: 'Ajustes guardados' });
  } catch (error) {
    console.error('Error en PUT /notification-settings:', error.message);
    res.status(500).json({ error: 'Error al guardar ajustes', details: error.message });
  }
});

// --- METAS DE AHORRO ---

router.get('/goals', async (req, res) => {
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id es requerido' });
  try {
    const { rows } = await pool.query(
      'SELECT id, name, target_amount, saved_amount, deadline::date::text AS deadline, color FROM savings_goals WHERE user_id = $1 ORDER BY created_at',
      [user_id]
    );
    res.json({ data: rows });
  } catch (error) {
    console.error('Error en GET /goals:', error.message);
    res.status(500).json({ error: 'Error al obtener metas', details: error.message });
  }
});

router.post('/goals', async (req, res) => {
  const { user_id, name, target_amount, saved_amount, deadline, color } = req.body;
  if (!user_id || !name) return res.status(400).json({ error: 'user_id y name son requeridos' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO savings_goals (user_id, name, target_amount, saved_amount, deadline, color)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, target_amount, saved_amount, deadline::date::text AS deadline, color`,
      [user_id, name, target_amount || 0, saved_amount || 0, deadline || null, color || null]
    );
    res.status(201).json({ data: rows[0] });
  } catch (error) {
    console.error('Error en POST /goals:', error.message);
    res.status(500).json({ error: 'Error al crear meta', details: error.message });
  }
});

router.put('/goals/:id', async (req, res) => {
  const { id } = req.params;
  const { user_id, name, target_amount, saved_amount, deadline, color } = req.body;
  const hasDeadline = Object.prototype.hasOwnProperty.call(req.body, 'deadline');
  if (!user_id) return res.status(400).json({ error: 'user_id es requerido' });
  try {
    const { rows } = await pool.query(
      `UPDATE savings_goals
       SET name = COALESCE($1, name),
           target_amount = COALESCE($2, target_amount),
           saved_amount = COALESCE($3, saved_amount),
           deadline = CASE WHEN $8::boolean THEN $4::date ELSE deadline END,
           color = COALESCE($5, color)
       WHERE id = $6 AND user_id = $7
       RETURNING id, name, target_amount, saved_amount, deadline::date::text AS deadline, color`,
      [name, target_amount, saved_amount, deadline || null, color, id, user_id, hasDeadline]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Meta no encontrada' });
    res.json({ data: rows[0] });
  } catch (error) {
    console.error('Error en PUT /goals/:id:', error.message);
    res.status(500).json({ error: 'Error al actualizar meta', details: error.message });
  }
});

router.delete('/goals/:id', async (req, res) => {
  const { id } = req.params;
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id es requerido' });
  try {
    const { rowCount } = await pool.query('DELETE FROM savings_goals WHERE id = $1 AND user_id = $2', [id, user_id]);
    if (rowCount === 0) return res.status(404).json({ error: 'Meta no encontrada' });
    res.json({ message: 'Meta eliminada' });
  } catch (error) {
    console.error('Error en DELETE /goals/:id:', error.message);
    res.status(500).json({ error: 'Error al eliminar meta', details: error.message });
  }
});

// --- MOVIMIENTOS RECURRENTES ---

function advanceDate(dateStr, frequency, dayOfMonth) {
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  if (frequency === 'weekly' || frequency === 'biweekly') {
    const days = frequency === 'weekly' ? 7 : 14;
    const base = new Date(Date.UTC(y, m - 1, d + days));
    return base.toISOString().slice(0, 10);
  }
  const day = dayOfMonth || d;
  let ny = y;
  let nm = m;
  if (nm > 11) { nm -= 12; ny += 1; }
  const dim = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  const nd = Math.min(day, dim);
  return new Date(Date.UTC(ny, nm, nd)).toISOString().slice(0, 10);
}

router.get('/recurring', async (req, res) => {
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id es requerido' });
  try {
    const { rows } = await pool.query(
      `SELECT id, type, amount, description, category, frequency, day_of_month, next_date::date::text AS next_date, active, last_run::date::text AS last_run, undo_action
       FROM recurring_transactions WHERE user_id = $1 ORDER BY next_date`,
      [user_id]
    );
    res.json({ data: rows });
  } catch (error) {
    console.error('Error en GET /recurring:', error.message);
    res.status(500).json({ error: 'Error al obtener recurrentes', details: error.message });
  }
});

router.post('/recurring', async (req, res) => {
  const { user_id, type, amount, description, category, frequency, day_of_month, next_date } = req.body;
  if (!user_id || !type || amount === undefined || !description || !next_date) {
    return res.status(400).json({ error: 'Faltan datos requeridos' });
  }
  try {
    const { rows } = await pool.query(
      `INSERT INTO recurring_transactions (user_id, type, amount, description, category, frequency, day_of_month, next_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, type, amount, description, category, frequency, day_of_month, next_date::date::text AS next_date, active, last_run::date::text AS last_run`,
      [user_id, type, amount, description, category || null, frequency || 'monthly', day_of_month || 1, next_date]
    );
    res.status(201).json({ data: rows[0] });
  } catch (error) {
    console.error('Error en POST /recurring:', error.message);
    res.status(500).json({ error: 'Error al crear recurrente', details: error.message });
  }
});

router.put('/recurring/:id', async (req, res) => {
  const { id } = req.params;
  const { user_id, type, amount, description, category, frequency, day_of_month, next_date, active } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id es requerido' });
  try {
    const { rows } = await pool.query(
      `UPDATE recurring_transactions
       SET type = COALESCE($1, type),
           amount = COALESCE($2, amount),
           description = COALESCE($3, description),
           category = COALESCE($4, category),
           frequency = COALESCE($5, frequency),
           day_of_month = COALESCE($6, day_of_month),
            next_date = COALESCE($7, next_date),
            active = COALESCE($8, active),
            undo_action = NULL, undo_prev_next_date = NULL, undo_prev_last_run = NULL,
            undo_post_next_date = NULL, undo_post_last_run = NULL, undo_created_tx_id = NULL, undo_action_at = NULL
        WHERE id = $9 AND user_id = $10
        RETURNING id, type, amount, description, category, frequency, day_of_month, next_date::date::text AS next_date, active, last_run::date::text AS last_run, undo_action`,
      [type, amount, description, category, frequency, day_of_month, next_date, active, id, user_id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Recurrente no encontrado' });
    res.json({ data: rows[0] });
  } catch (error) {
    console.error('Error en PUT /recurring/:id:', error.message);
    res.status(500).json({ error: 'Error al actualizar recurrente', details: error.message });
  }
});

router.delete('/recurring/:id', async (req, res) => {
  const { id } = req.params;
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id es requerido' });
  try {
    const { rowCount } = await pool.query('DELETE FROM recurring_transactions WHERE id = $1 AND user_id = $2', [id, user_id]);
    if (rowCount === 0) return res.status(404).json({ error: 'Recurrente no encontrado' });
    res.json({ message: 'Recurrente eliminado' });
  } catch (error) {
    console.error('Error en DELETE /recurring/:id:', error.message);
    res.status(500).json({ error: 'Error al eliminar recurrente', details: error.message });
  }
});

router.post('/recurring/:id/action', async (req, res) => {
  const { id } = req.params;
  const { user_id, action, days } = req.body || {};
  if (!user_id) return res.status(400).json({ error: 'user_id es requerido' });
  const allowed = ['mark_paid', 'skip', 'postpone'];
  if (!allowed.includes(action)) return res.status(400).json({ error: 'Acción inválida' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id, user_id, type, amount, description, category, frequency, day_of_month, next_date::date::text AS next_date, last_run::date::text AS last_run, active
       FROM recurring_transactions WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [id, user_id]
    );
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Recurrente no encontrado' });
    }
    const r = rows[0];
    const today = new Date().toISOString().slice(0, 10);
    const currentDate = String(r.next_date).slice(0, 10);
    const previousLastRun = r.last_run ? String(r.last_run).slice(0, 10) : null;
    let nextDate = currentDate;
    let created = null;
    let undoAction = null;
    let undoPrevNextDate = null;
    let undoPrevLastRun = null;
    let undoPostNextDate = null;
    let undoPostLastRun = null;
    let undoCreatedTxId = null;
    let undoActionAt = null;

    if (action === 'postpone') {
      const n = Math.max(1, Math.min(60, Number(days) || 7));
      const base = new Date(currentDate + 'T00:00:00Z');
      base.setUTCDate(base.getUTCDate() + n);
      nextDate = base.toISOString().slice(0, 10);
    } else if (action === 'skip') {
      nextDate = advanceDate(currentDate, r.frequency, r.day_of_month);
    } else if (action === 'mark_paid') {
      const exists = await client.query(
        `SELECT id FROM transactions
         WHERE user_id = $1 AND type = $2 AND amount = $3 AND description = $4
           AND date::date = $5::date AND COALESCE(category,'') = COALESCE($6,'')
         LIMIT 1`,
        [user_id, r.type, r.amount, r.description, currentDate, r.category || null]
      );
      if (exists.rowCount === 0) {
        const ins = await client.query(
          `INSERT INTO transactions (type, amount, description, category, date, user_id)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, type, amount, description, category, date::date::text AS date, user_id`,
          [r.type, r.amount, r.description, r.category || null, currentDate, user_id]
        );
        created = ins.rows[0];
      }
      nextDate = advanceDate(currentDate, r.frequency, r.day_of_month);
      undoAction = 'mark_paid';
      undoPrevNextDate = currentDate;
      undoPrevLastRun = previousLastRun;
      undoPostNextDate = nextDate;
      undoPostLastRun = currentDate;
      undoCreatedTxId = created ? created.id : null;
      undoActionAt = new Date();
    }

    const upd = await client.query(
      `UPDATE recurring_transactions
       SET next_date = $1, last_run = $2, undo_action = $3, undo_prev_next_date = $4, undo_prev_last_run = $5,
           undo_post_next_date = $6, undo_post_last_run = $7, undo_created_tx_id = $8, undo_action_at = $9
       WHERE id = $10 AND user_id = $11
       RETURNING id, type, amount, description, category, frequency, day_of_month, next_date::date::text AS next_date, active, last_run::date::text AS last_run, undo_action`,
      [nextDate, action === 'mark_paid' ? currentDate : previousLastRun, undoAction, undoPrevNextDate, undoPrevLastRun,
        undoPostNextDate, undoPostLastRun, undoCreatedTxId, undoActionAt, id, user_id]
    );
    await client.query('COMMIT');
    res.json({
      data: upd.rows[0],
      created,
      action,
      undo: undoAction ? {
        available: true,
        previous_next_date: undoPrevNextDate,
        previous_last_run: undoPrevLastRun
      } : { available: false }
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (e) {}
    console.error('Error en POST /recurring/:id/action:', error.message);
    res.status(500).json({ error: 'Error al aplicar acción', details: error.message });
  } finally {
    client.release();
  }
});

router.post('/recurring/:id/undo-mark-paid', async (req, res) => {
  const { id } = req.params;
  const { user_id } = req.body || {};
  if (!user_id) return res.status(400).json({ error: 'user_id es requerido' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id, type, amount, description, category, next_date::date::text AS next_date, last_run::date::text AS last_run,
              undo_action, undo_prev_next_date::date::text AS undo_prev_next_date, undo_prev_last_run::date::text AS undo_prev_last_run,
              undo_post_next_date::date::text AS undo_post_next_date, undo_post_last_run::date::text AS undo_post_last_run,
              undo_created_tx_id
       FROM recurring_transactions WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [id, user_id]
    );
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Recurrente no encontrado' });
    }
    const r = rows[0];
    const sameDate = (a, b) => String(a || '') === String(b || '');
    if (r.undo_action !== 'mark_paid' || !r.undo_prev_next_date || !r.undo_post_next_date) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'No hay un pago reciente para devolver.' });
    }
    if (!sameDate(r.next_date, r.undo_post_next_date) || !sameDate(r.last_run, r.undo_post_last_run)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'La fecha ya cambió. No se puede deshacer este pago.' });
    }

    let deletedTransactionId = null;
    let mode = 'restored_only';
    if (r.undo_created_tx_id !== null) {
      const tx = await client.query(
        `SELECT id FROM transactions
         WHERE id = $1 AND user_id = $2 AND type = $3 AND amount = $4 AND description = $5
           AND date::date = $6::date AND COALESCE(category,'') = COALESCE($7,'')
         LIMIT 1`,
        [r.undo_created_tx_id, user_id, r.type, r.amount, r.description, r.undo_prev_next_date, r.category || null]
      );
      if (tx.rowCount === 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'El movimiento ya no existe. No se puede deshacer este pago.' });
      }
      await client.query('DELETE FROM transactions WHERE id = $1 AND user_id = $2', [r.undo_created_tx_id, user_id]);
      deletedTransactionId = r.undo_created_tx_id;
      mode = 'deleted_created_tx';
    }

    const upd = await client.query(
      `UPDATE recurring_transactions
       SET next_date = $1, last_run = $2, undo_action = NULL, undo_prev_next_date = NULL, undo_prev_last_run = NULL,
           undo_post_next_date = NULL, undo_post_last_run = NULL, undo_created_tx_id = NULL, undo_action_at = NULL
       WHERE id = $3 AND user_id = $4
       RETURNING id, type, amount, description, category, frequency, day_of_month, next_date::date::text AS next_date, active, last_run::date::text AS last_run, undo_action`,
      [r.undo_prev_next_date, r.undo_prev_last_run, id, user_id]
    );
    await client.query('COMMIT');
    res.json({
      data: upd.rows[0],
      undone: true,
      deleted_transaction_id: deletedTransactionId,
      mode
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (e) {}
    console.error('Error en POST /recurring/:id/undo-mark-paid:', error.message);
    res.status(500).json({ error: 'Error al devolver la fecha', details: error.message });
  } finally {
    client.release();
  }
});

router.post('/recurring/run-due', async (req, res) => {
  const { user_id } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id es requerido' });
  const client = await pool.connect();
  try {
    const today = new Date().toISOString().slice(0, 10);
    const { rows } = await client.query(
      `SELECT id, type, amount, description, category, frequency, day_of_month, next_date::date::text AS next_date
       FROM recurring_transactions
       WHERE user_id = $1 AND active = TRUE AND next_date <= $2
       ORDER BY next_date`,
      [user_id, today]
    );
    const created = [];
    const skipped = [];
    await client.query('BEGIN');
    for (const r of rows) {
      let runDate = String(r.next_date).slice(0, 10);
      let guard = 0;
      while (runDate <= today && guard < 60) {
        const exists = await client.query(
          `SELECT id FROM transactions
           WHERE user_id = $1 AND type = $2 AND amount = $3 AND description = $4
             AND date::date = $5::date AND COALESCE(category,'') = COALESCE($6,'')
           LIMIT 1`,
          [user_id, r.type, r.amount, r.description, runDate, r.category || null]
        );
        if (exists.rowCount === 0) {
          await client.query(
            `INSERT INTO transactions (type, amount, description, category, date, user_id) VALUES ($1, $2, $3, $4, $5, $6)`,
            [r.type, r.amount, r.description, r.category || null, runDate, user_id]
          );
          created.push({ recurring_id: r.id, date: runDate, description: r.description, amount: r.amount, type: r.type });
        } else {
          skipped.push({ recurring_id: r.id, date: runDate, reason: 'already_exists' });
        }
        runDate = advanceDate(runDate, r.frequency, r.day_of_month);
        guard++;
      }
      await client.query(
        `UPDATE recurring_transactions
         SET next_date = $1, last_run = $2, undo_action = NULL, undo_prev_next_date = NULL, undo_prev_last_run = NULL,
             undo_post_next_date = NULL, undo_post_last_run = NULL, undo_created_tx_id = NULL, undo_action_at = NULL
         WHERE id = $3`,
        [runDate, today, r.id]
      );
    }
    await client.query('COMMIT');
    res.json({ message: 'Recurrentes procesados', created, skipped });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (e) {}
    console.error('Error en POST /recurring/run-due:', error.message);
    res.status(500).json({ error: 'Error al procesar recurrentes', details: error.message });
  } finally {
    client.release();
  }
});

const reports = require('./reports');

router.get('/reports', async (req, res) => {
  const { user_id, type } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id requerido' });
  try {
    await reports.generateForUser(user_id, { force: false });
    const data = await reports.listReports(user_id, { type, limit: 30 });
    res.json({ data });
  } catch (error) {
    console.error('Error en GET /reports:', error.message);
    res.status(500).json({ error: 'Error al obtener informes', details: error.message });
  }
});

router.post('/reports/generate', async (req, res) => {
  const { user_id, force } = req.body || {};
  if (!user_id) return res.status(400).json({ error: 'user_id requerido' });
  try {
    const created = await reports.generateForUser(user_id, { force: force !== false });
    const data = await reports.listReports(user_id, { limit: 30 });
    res.json({ created: created.length, data });
  } catch (error) {
    console.error('Error en POST /reports/generate:', error.message);
    res.status(500).json({ error: 'Error al generar informes', details: error.message });
  }
});

module.exports = router;
module.exports.checkBudgetAlerts = checkBudgetAlerts;
module.exports.checkReminders = checkReminders;
module.exports.generateFinancialReports = reports.generateForAllUsers;
