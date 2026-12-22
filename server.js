const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const cron = require('node-cron');
const pool = require('./db');
const push = require('./push');
dotenv.config();

const routes = require('./routes');
const authRoutes = require('./auth');

const app = express();

app.use(cors());
app.options('*', cors());

// Middlewares para parsear JSON y URL-encoded
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// **Auto-migración al iniciar**
async function runMigrations() {
  const sql = fs.readFileSync(path.join(__dirname, 'migration.sql'), 'utf8');
  const statements = sql.split(';').map(s => s.trim()).filter(s => s.length > 0);
  for (const stmt of statements) {
    try {
      await pool.query(stmt);
      console.log(`✅ ${stmt.slice(0, 60)}...`);
    } catch (err) {
      console.error(`❌ Error en sentencia: ${stmt.slice(0, 80)}`);
      console.error(`   Detalle: ${err.message}`);
    }
  }
  console.log('🏁 Migraciones finalizadas');
}

// **Endpoint de prueba de conexión a la base de datos**
app.get('/api/test-db', async (req, res, next) => {
  try {
    // Consulta simple para verificar que la DB responda
    const result = await pool.query('SELECT 1 AS test');
    res.json({
      message: 'Conexión exitosa a la DB',
      rows: result.rows
    });
  } catch (error) {
    // En caso de error, pasa el error al middleware global
    next(error);
  }
});

// **Depuración: mostrar esquema de tablas**
app.get('/api/debug/schema', async (req, res) => {
  try {
    const tables = ['transactions', 'budgets'];
    const result = {};
    for (const table of tables) {
      const { rows } = await pool.query(
        "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position",
        [table]
      );
      result[table] = rows;
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// **Endpoint para forzar migración manual (vía HTTP)**
app.get('/api/migrate', async (req, res) => {
  try {
    const sql = fs.readFileSync(path.join(__dirname, 'migration.sql'), 'utf8');
    await pool.query(sql);
    res.json({ message: 'Migraciones ejecutadas correctamente' });
  } catch (error) {
    res.status(500).json({ error: 'Error ejecutando migraciones', details: error.message });
  }
});

// Monta rutas de autenticación
app.use('/api/auth', authRoutes);

// Monta las rutas de la API en el path '/api'
app.use('/api', routes);

const frontendDir = path.join(__dirname, '..', 'Frontend-Finanzas');
if (fs.existsSync(frontendDir)) {
  app.use(express.static(frontendDir));
  app.get('/', (req, res) => {
    res.sendFile(path.join(frontendDir, 'index.html'));
  });
} else {
  app.get('/', (req, res) => {
    res.send('API de Finanzas en funcionamiento');
  });
}

// **Middleware de manejo de errores global**
app.use((err, req, res, next) => {
  console.error('Global Error Handler:', err);
  res.status(500).json({
    error: 'Error interno del servidor',
    details: err.message
  });
});

const port = process.env.PORT || 3000;
runMigrations().then(() => {
  push.configure();
  app.listen(port, () => {
    console.log(`Servidor corriendo en http://localhost:${port}`);
  });
});

// **Cron: verifica recordatorios (envía push) cada hora**
if (process.env.ENABLE_ALERT_CRON !== 'false') {
  cron.schedule('0 * * * *', async () => {
    console.log('🔔 Cron: revisando recordatorios...');
    try {
      const { rows: users } = await pool.query(
        'SELECT DISTINCT user_id FROM push_subscriptions'
      );
      for (const u of users) {
        try {
          const { sent } = await routes.checkReminders(u.user_id);
          if (sent.length > 0) {
            console.log(`   → ${u.user_id}: recordatorio(s) ${sent.join(', ')}`);
          }
        } catch (e) {
          console.error(`   Error para usuario ${u.user_id}:`, e.message);
        }
      }
      console.log('🏁 Verificación finalizada');
    } catch (err) {
      console.error('Error en cron:', err.message);
    }
  });
}

if (process.env.ENABLE_ALERT_CRON !== 'false') {
  cron.schedule('0 7 * * 1', async () => {
    console.log('📊 Cron lunes 7:00 (Bogotá): generando informes semanales...');
    try {
      const result = await routes.generateFinancialReports();
      console.log(`   → Informes nuevos: ${result.generated} en ${result.users} usuarios`);
    } catch (err) {
      console.error('Error generando informes semanales:', err.message);
    }
  }, { timezone: 'America/Bogota' });

  cron.schedule('15 7 1 * *', async () => {
    console.log('📊 Cron día 1 7:15 (Bogotá): generando informes mensuales...');
    try {
      const result = await routes.generateFinancialReports();
      console.log(`   → Informes nuevos: ${result.generated} en ${result.users} usuarios`);
    } catch (err) {
      console.error('Error generando informes mensuales:', err.message);
    }
  }, { timezone: 'America/Bogota' });
}
app.get('/api/user-settings', async (req, res) => {
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id requerido' });
  try {
    const { rows } = await pool.query('SELECT * FROM user_settings WHERE user_id = $1', [user_id]);
    if (rows.length === 0) {
      const def = await pool.query(
        'INSERT INTO user_settings (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id RETURNING *',
        [user_id]
      );
      return res.json({ data: def.rows[0] });
    }
    res.json({ data: rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/user-settings', async (req, res) => {
  const { user_id, dark_mode, cycle_start_day, default_filters, prefs_general, table_columns } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id requerido' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO user_settings (user_id, dark_mode, cycle_start_day, default_filters, prefs_general, table_columns, updated_at)
       VALUES ($1, $2, $3, COALESCE($4, '{}'::jsonb), COALESCE($5, '{}'::jsonb), COALESCE($6, '{}'::jsonb), NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         dark_mode = COALESCE(EXCLUDED.dark_mode, user_settings.dark_mode),
         cycle_start_day = COALESCE(EXCLUDED.cycle_start_day, user_settings.cycle_start_day),
         default_filters = COALESCE(EXCLUDED.default_filters, user_settings.default_filters),
         prefs_general = COALESCE(EXCLUDED.prefs_general, user_settings.prefs_general),
         table_columns = COALESCE(EXCLUDED.table_columns, user_settings.table_columns),
         updated_at = NOW()
       RETURNING *`,
      [user_id, dark_mode, cycle_start_day, default_filters, prefs_general, table_columns]
    );
    res.json({ data: rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/dashboard-layout', async (req, res) => {
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id requerido' });
  try {
    const { rows } = await pool.query('SELECT * FROM dashboard_layout WHERE user_id = $1', [user_id]);
    if (rows.length === 0) {
      const def = await pool.query(
        'INSERT INTO dashboard_layout (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id RETURNING *',
        [user_id]
      );
      return res.json({ data: def.rows[0] });
    }
    res.json({ data: rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/dashboard-layout', async (req, res) => {
  const { user_id, widgets, layout_prefs } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id requerido' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO dashboard_layout (user_id, widgets, layout_prefs, updated_at)
       VALUES ($1, COALESCE($2, '[]'::jsonb), COALESCE($3, '{}'::jsonb), NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         widgets = COALESCE(EXCLUDED.widgets, dashboard_layout.widgets),
         layout_prefs = COALESCE(EXCLUDED.layout_prefs, dashboard_layout.layout_prefs),
         updated_at = NOW()
       RETURNING *`,
      [user_id, widgets ? JSON.stringify(widgets) : null, layout_prefs ? JSON.stringify(layout_prefs) : null]
    );
    res.json({ data: rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
