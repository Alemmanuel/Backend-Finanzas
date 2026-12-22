const pool = require('./db');

function bogotaYmd(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

function addDaysYmd(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function weekdayUtc(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function lastCompletedWeek(todayYmd) {
  const dow = weekdayUtc(todayYmd);
  const backToMonday = dow === 0 ? 6 : dow - 1;
  const thisMonday = addDaysYmd(todayYmd, -backToMonday);
  const start = addDaysYmd(thisMonday, -7);
  const end = addDaysYmd(thisMonday, -1);
  return { start, end, key: start };
}

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function clampDay(y, m, day) {
  return Math.min(Math.max(1, Number(day) || 25), daysInMonth(y, m));
}

function ymd(y, m, d) {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function cycleRangeForDayStart(dayStart, anchorYmd) {
  const [ay, am, ad] = anchorYmd.split('-').map(Number);
  let y = ay;
  let m = am;
  if (ad < dayStart) {
    m -= 1;
    if (m < 1) { m = 12; y -= 1; }
  }
  const start = ymd(y, m, clampDay(y, m, dayStart));
  let ny = y;
  let nm = m + 1;
  if (nm > 12) { nm = 1; ny += 1; }
  const nextStart = ymd(ny, nm, clampDay(ny, nm, dayStart));
  const end = addDaysYmd(nextStart, -1);
  return { start, end, key: start };
}

function lastCompletedCycle(todayYmd, cycleStartDay) {
  const current = cycleRangeForDayStart(cycleStartDay, todayYmd);
  const prevAnchor = addDaysYmd(current.start, -1);
  return cycleRangeForDayStart(cycleStartDay, prevAnchor);
}

function previousCycleRange(cycle, dayStart) {
  const prevAnchor = addDaysYmd(cycle.start, -1);
  return cycleRangeForDayStart(dayStart, prevAnchor);
}

function lastCompletedMonth(todayYmd) {
  const [y, m] = todayYmd.split('-').map(Number);
  let py = y;
  let pm = m - 1;
  if (pm < 1) {
    pm = 12;
    py -= 1;
  }
  const start = `${py}-${String(pm).padStart(2, '0')}-01`;
  const end = addDaysYmd(`${y}-${String(m).padStart(2, '0')}-01`, -1);
  return { start, end, key: `${py}-${String(pm).padStart(2, '0')}` };
}

function previousWeekRange(week) {
  return {
    start: addDaysYmd(week.start, -7),
    end: addDaysYmd(week.end, -7)
  };
}

function previousMonthRange(month) {
  const [y, m] = month.key.split('-').map(Number);
  let py = y;
  let pm = m - 1;
  if (pm < 1) {
    pm = 12;
    py -= 1;
  }
  const start = `${py}-${String(pm).padStart(2, '0')}-01`;
  const end = addDaysYmd(month.start, -1);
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

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function pctChange(current, previous) {
  if (!previous) return current ? 100 : 0;
  return round2(((current - previous) / Math.abs(previous)) * 100);
}

function formatCOP(n) {
  const v = Math.round(Number(n) || 0);
  return '$' + v.toLocaleString('es-CO');
}

async function loadRange(userId, start, end) {
  const { rows } = await pool.query(
    `SELECT type, amount::numeric AS amount, description, COALESCE(category, 'Sin categoría') AS category, date::date::text AS date
     FROM transactions
     WHERE user_id = $1 AND date >= $2::date AND date <= $3::date
     ORDER BY date DESC, id DESC`,
    [userId, start, end]
  );
  return rows;
}

function summarize(rows) {
  const income = rows.filter(t => t.type === 'income').reduce((s, t) => s + Number(t.amount), 0);
  const expense = rows.filter(t => t.type === 'expense').reduce((s, t) => s + Number(t.amount), 0);
  const balance = income - expense;
  const savingsRate = income > 0 ? round2((balance / income) * 100) : 0;
  const catMap = {};
  rows.filter(t => t.type === 'expense').forEach(t => {
    catMap[t.category] = (catMap[t.category] || 0) + Number(t.amount);
  });
  const categories = Object.entries(catMap)
    .map(([name, amount]) => ({
      name,
      amount: round2(amount),
      pct: expense > 0 ? round2((amount / expense) * 100) : 0
    }))
    .sort((a, b) => b.amount - a.amount);
  const topMovements = rows
    .filter(t => t.type === 'expense')
    .sort((a, b) => Number(b.amount) - Number(a.amount))
    .slice(0, 5)
    .map(t => ({
      description: t.description,
      amount: round2(t.amount),
      date: t.date,
      category: t.category,
      type: t.type
    }));
  return {
    income: round2(income),
    expense: round2(expense),
    balance: round2(balance),
    savingsRate,
    count: rows.length,
    categories,
    topMovements
  };
}

async function budgetProgress(userId, start, end) {
  try {
    const { rows: budgets } = await pool.query(
      'SELECT category, limit_amount::numeric AS limit_amount FROM budgets WHERE user_id = $1',
      [userId]
    );
    if (!budgets.length) return [];
    const { rows: spentRows } = await pool.query(
      `SELECT COALESCE(category, 'Sin categoría') AS category, COALESCE(SUM(amount), 0)::numeric AS spent
       FROM transactions
       WHERE user_id = $1 AND type = 'expense' AND date >= $2::date AND date <= $3::date
       GROUP BY 1`,
      [userId, start, end]
    );
    const spentMap = Object.fromEntries(spentRows.map(r => [r.category, Number(r.spent)]));
    return budgets.map(b => {
      const spent = spentMap[b.category] || 0;
      const limit = Number(b.limit_amount) || 0;
      return {
        category: b.category,
        spent: round2(spent),
        limit: round2(limit),
        pct: limit > 0 ? round2((spent / limit) * 100) : 0
      };
    }).sort((a, b) => b.pct - a.pct);
  } catch (e) {
    return [];
  }
}

function buildConclusions(type, current, previous) {
  const out = [];
  const label = type === 'weekly' ? 'la semana anterior' : 'el ciclo anterior';
  const period = type === 'weekly' ? 'esta semana' : 'este ciclo';

  if (previous.expense > 0) {
    const change = pctChange(current.expense, previous.expense);
    if (change < -1) out.push(`Tus gastos disminuyeron un ${Math.abs(Math.round(change))} % respecto a ${label}.`);
    else if (change > 1) out.push(`Tus gastos aumentaron un ${Math.round(change)} % respecto a ${label}.`);
    else out.push(`Tus gastos se mantuvieron casi iguales respecto a ${label}.`);
  } else if (current.expense > 0) {
    out.push(`Registraste ${formatCOP(current.expense)} en gastos ${period}.`);
  }

  if (previous.income > 0) {
    const change = pctChange(current.income, previous.income);
    if (change > 1) out.push(`Tus ingresos aumentaron un ${Math.round(change)} % respecto a ${label}.`);
    else if (change < -1) out.push(`Tus ingresos bajaron un ${Math.abs(Math.round(change))} % respecto a ${label}.`);
  } else if (current.income > 0) {
    out.push(`Hubo ingresos por ${formatCOP(current.income)} ${period}.`);
  }

  const top = current.categories[0];
  if (top) {
    out.push(`${top.name} fue tu categoría con mayor participación (${Math.round(top.pct)} % de los gastos).`);
  }

  if (current.income > 0) {
    if (current.savingsRate >= previous.savingsRate + 1) {
      out.push(`Tu capacidad de ahorro mejoró durante ${type === 'weekly' ? 'esta semana' : 'este mes'} (${Math.round(current.savingsRate)} %).`);
    } else if (current.savingsRate > 0) {
      out.push(`Ahorraste el ${Math.round(current.savingsRate)} % de tus ingresos ${period}.`);
    } else {
      out.push(`Este periodo cerró sin ahorro: los gastos igualaron o superaron los ingresos.`);
    }
  }

  const over = (current.budgets || []).filter(b => b.limit > 0 && b.spent > b.limit);
  if (over[0]) {
    out.push(`El presupuesto de ${over[0].category} se pasó: ${formatCOP(over[0].spent)} de ${formatCOP(over[0].limit)}.`);
  }

  if (!out.length) {
    out.push('Aún no hay suficientes movimientos en este periodo para sacar conclusiones.');
  }
  return out.slice(0, 6);
}

async function buildPayload(userId, type, range, prevRange) {
  const [currentRows, previousRows, budgets] = await Promise.all([
    loadRange(userId, range.start, range.end),
    loadRange(userId, prevRange.start, prevRange.end),
    budgetProgress(userId, range.start, range.end)
  ]);
  const current = { ...summarize(currentRows), budgets };
  const previous = summarize(previousRows);
  return {
    type,
    period_key: range.key,
    period_start: range.start,
    period_end: range.end,
    generated_at: new Date().toISOString(),
    totals: {
      income: current.income,
      expense: current.expense,
      balance: current.balance,
      savingsRate: current.savingsRate,
      count: current.count
    },
    previous: {
      income: previous.income,
      expense: previous.expense,
      balance: previous.balance,
      savingsRate: previous.savingsRate,
      count: previous.count
    },
    changes: {
      incomePct: pctChange(current.income, previous.income),
      expensePct: pctChange(current.expense, previous.expense),
      savingsPct: round2(current.savingsRate - previous.savingsRate)
    },
    categories: current.categories.slice(0, 8),
    budgets,
    top_movements: current.topMovements,
    conclusions: buildConclusions(type, current, previous)
  };
}

async function upsertReport(userId, type, range, payload) {
  const { rows } = await pool.query(
    `INSERT INTO financial_reports (user_id, report_type, period_key, period_start, period_end, payload, generated_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW())
     ON CONFLICT (user_id, report_type, period_key)
     DO UPDATE SET payload = EXCLUDED.payload, period_start = EXCLUDED.period_start, period_end = EXCLUDED.period_end, generated_at = NOW()
     RETURNING id, user_id, report_type, period_key, period_start::text, period_end::text, payload, generated_at`,
    [userId, type, range.key, range.start, range.end, JSON.stringify(payload)]
  );
  return rows[0];
}

async function generateForUser(userId, { force = false } = {}) {
  const today = bogotaYmd();
  const week = lastCompletedWeek(today);
  const cycleStartDay = await getUserCycleStartDay(userId);
  const month = lastCompletedCycle(today, cycleStartDay);
  const created = [];

  async function ensure(type, range, prevRange) {
    if (!force) {
      const { rows } = await pool.query(
        'SELECT id FROM financial_reports WHERE user_id = $1 AND report_type = $2 AND period_key = $3',
        [userId, type, range.key]
      );
      if (rows.length) return;
    }
    const payload = await buildPayload(userId, type, range, prevRange);
    created.push(await upsertReport(userId, type, range, payload));
  }

  await ensure('weekly', week, previousWeekRange(week));
  await ensure('monthly', month, previousCycleRange(month, cycleStartDay));
  return created;
}

function isCycleAlignedMonthly(row, dayStart) {
  if (row.report_type !== 'monthly') return true;
  if (!row.period_start) return false;
  return cycleRangeForDayStart(dayStart, row.period_start).start === row.period_start;
}

async function listReports(userId, { type, limit = 24 } = {}) {
  const params = [userId];
  let sql = `SELECT id, report_type, period_key, period_start::text, period_end::text, payload, generated_at
             FROM financial_reports WHERE user_id = $1`;
  if (type) {
    params.push(type);
    sql += ` AND report_type = $${params.length}`;
  }
  params.push(Math.min(Number(limit) || 24, 50));
  sql += ` ORDER BY period_end DESC, generated_at DESC LIMIT $${params.length}`;
  const { rows } = await pool.query(sql, params);
  const dayStart = await getUserCycleStartDay(userId);
  const byPeriod = new Map();
  for (const row of rows) {
    if (!isCycleAlignedMonthly(row, dayStart)) continue;
    const key = `${row.report_type}:${row.period_key}`;
    const prev = byPeriod.get(key);
    if (!prev || (Date.parse(row.generated_at) || 0) > (Date.parse(prev.generated_at) || 0)) {
      byPeriod.set(key, row);
    }
  }
  return [...byPeriod.values()].sort((a, b) =>
    (Date.parse(b.period_end) || 0) - (Date.parse(a.period_end) || 0) ||
    (Date.parse(b.generated_at) || 0) - (Date.parse(a.generated_at) || 0)
  );
}

async function generateForAllUsers() {
  const { rows } = await pool.query(
    `SELECT DISTINCT user_id FROM transactions
     UNION
     SELECT DISTINCT user_id FROM user_settings`
  );
  let generated = 0;
  for (const row of rows) {
    try {
      const created = await generateForUser(row.user_id, { force: false });
      generated += created.length;
    } catch (e) {
      console.error(`Informe falló para ${row.user_id}:`, e.message);
    }
  }
  return { users: rows.length, generated };
}

module.exports = {
  bogotaYmd,
  lastCompletedWeek,
  lastCompletedMonth,
  generateForUser,
  generateForAllUsers,
  listReports
};
