import crypto from 'node:crypto';
import express from 'express';
import pg from 'pg';

const { Pool } = pg;
const app = express();
const PORT = process.env.PORT || 3000;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

app.use(express.json());

// --- Pomocnicze funkcje krypto i ciasteczek ---
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  const [salt, keyHex] = String(stored).split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = decodeURIComponent(part.slice(idx + 1).trim());
      cookies[k] = v;
    }
  }
  return cookies;
}

function setSessionCookie(res, token) {
  res.setHeader(
    'Set-Cookie',
    `sid=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000`
  );
}

function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    'sid=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0'
  );
}

// --- Automatyczna migracja bazy i konto startowe admina ---
async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 days')
    );
  `);

  await pool.query(`
    ALTER TABLE measurements
    ADD COLUMN IF NOT EXISTS user_id INT REFERENCES users(id) ON DELETE CASCADE;
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_measurements_user_date
    ON measurements (user_id, measured_at DESC);
  `);

  const { rows } = await pool.query('SELECT id FROM users LIMIT 1');
  let adminId;

  if (rows.length === 0) {
    const adminUser = (process.env.ADMIN_USER || 'admin').trim();
    const adminPass = process.env.ADMIN_PASSWORD || 'admin123';
    const inserted = await pool.query(
      `INSERT INTO users (username, password_hash, role)
       VALUES ($1, $2, 'admin') RETURNING id`,
      [adminUser, hashPassword(adminPass)]
    );
    adminId = inserted.rows[0].id;
    console.log(`Utworzono konto administratora: ${adminUser}`);
  } else {
    const adminRow = await pool.query(
      `SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1`
    );
    adminId = adminRow.rows[0]?.id ?? rows[0].id;
  }

  await pool.query(
    'UPDATE measurements SET user_id = $1 WHERE user_id IS NULL',
    [adminId]
  );
}

// --- Middleware autoryzacji ---
async function requireAuth(req, res, next) {
  try {
    const { sid } = parseCookies(req);
    if (!sid) {
      return res.status(401).json({ error: 'Wymagane logowanie' });
    }

    const { rows } = await pool.query(
      `SELECT u.id, u.username, u.role
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = $1 AND s.expires_at > NOW()`,
      [sid]
    );

    if (rows.length === 0) {
      clearSessionCookie(res);
      return res.status(401).json({ error: 'Sesja wygasła' });
    }

    req.user = rows[0];
    req.sessionToken = sid;
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Błąd autoryzacji' });
  }
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Brak uprawnień administratora' });
  }
  next();
}

// --- Endpointy publiczne i logowanie ---
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ status: 'error', db: 'disconnected' });
  }
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.post('/api/login', async (req, res) => {
  try {
    const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    if (!username || !password) {
      return res.status(400).json({ error: 'Podaj nazwę użytkownika i hasło.' });
    }

    const { rows } = await pool.query(
      'SELECT id, username, password_hash, role FROM users WHERE username = $1',
      [username]
    );

    if (rows.length === 0 || !verifyPassword(password, rows[0].password_hash)) {
      return res.status(401).json({ error: 'Nieprawidłowy login lub hasło.' });
    }

    const token = crypto.randomBytes(32).toString('hex');
    await pool.query('INSERT INTO sessions (token, user_id) VALUES ($1, $2)', [
      token,
      rows[0].id,
    ]);

    setSessionCookie(res, token);
    res.json({
      user: { id: rows[0].id, username: rows[0].username, role: rows[0].role },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Błąd logowania' });
  }
});

app.post('/api/logout', async (req, res) => {
  try {
    const { sid } = parseCookies(req);
    if (sid) {
      await pool.query('DELETE FROM sessions WHERE token = $1', [sid]);
    }
  } catch (err) {
    console.error(err);
  }
  clearSessionCookie(res);
  res.status(204).send();
});

// --- Pomiary (izolowane per zalogowany użytkownik) ---
app.get('/api/measurements', requireAuth, async (req, res) => {
  try {
    const days = req.query.days ? Number(req.query.days) : null;
    if (days !== null && (!Number.isInteger(days) || days <= 0 || days > 3650)) {
      return res.status(400).json({ error: 'Nieprawidłowy parametr days' });
    }

    const query = days
      ? `SELECT id, systolic, diastolic, pulse, measured_at, note
         FROM measurements
         WHERE user_id = $1 AND measured_at >= NOW() - make_interval(days => $2)
         ORDER BY measured_at DESC`
      : `SELECT id, systolic, diastolic, pulse, measured_at, note
         FROM measurements
         WHERE user_id = $1
         ORDER BY measured_at DESC`;

    const values = days ? [req.user.id, days] : [req.user.id];
    const { rows } = await pool.query(query, values);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Błąd odczytu z bazy danych' });
  }
});

app.get('/api/stats', requireAuth, async (req, res) => {
  try {
    const days = req.query.days ? Number(req.query.days) : null;
    if (days !== null && (!Number.isInteger(days) || days <= 0 || days > 3650)) {
      return res.status(400).json({ error: 'Nieprawidłowy parametr days' });
    }

    const whereClause = days
      ? `WHERE user_id = $1 AND measured_at >= NOW() - make_interval(days => $2)`
      : `WHERE user_id = $1`;

    const query = `
      SELECT
        COUNT(*)::int AS count,
        ROUND(AVG(systolic))::int AS avg_systolic,
        ROUND(AVG(diastolic))::int AS avg_diastolic,
        ROUND(AVG(pulse))::int AS avg_pulse,
        MIN(systolic)::int AS min_systolic,
        MAX(systolic)::int AS max_systolic,
        MIN(diastolic)::int AS min_diastolic,
        MAX(diastolic)::int AS max_diastolic
      FROM measurements
      ${whereClause}
    `;

    const values = days ? [req.user.id, days] : [req.user.id];
    const { rows } = await pool.query(query, values);
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Błąd obliczania statystyk' });
  }
});

app.post('/api/measurements', requireAuth, async (req, res) => {
  try {
    const systolic = Number(req.body.systolic);
    const diastolic = Number(req.body.diastolic);
    const pulse = Number(req.body.pulse);
    const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 300) : '';
    const measuredAtRaw = req.body.measured_at;

    if (!Number.isInteger(systolic) || systolic < 40 || systolic > 300) {
      return res.status(400).json({ error: 'Ciśnienie skurczowe musi być liczbą całkowitą (40-300).' });
    }
    if (!Number.isInteger(diastolic) || diastolic < 30 || diastolic > 200) {
      return res.status(400).json({ error: 'Ciśnienie rozkurczowe musi być liczbą całkowitą (30-200).' });
    }
    if (systolic <= diastolic) {
      return res.status(400).json({ error: 'Ciśnienie skurczowe musi być wyższe niż rozkurczowe.' });
    }
    if (!Number.isInteger(pulse) || pulse < 25 || pulse > 250) {
      return res.status(400).json({ error: 'Tętno musi być liczbą całkowitą (25-250).' });
    }

    let measuredAt = new Date();
    if (measuredAtRaw) {
      const parsed = new Date(measuredAtRaw);
      if (Number.isNaN(parsed.getTime())) {
        return res.status(400).json({ error: 'Nieprawidłowy format daty i godziny.' });
      }
      measuredAt = parsed;
    }

    const { rows } = await pool.query(
      `INSERT INTO measurements (user_id, systolic, diastolic, pulse, measured_at, note)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, systolic, diastolic, pulse, measured_at, note`,
      [req.user.id, systolic, diastolic, pulse, measuredAt.toISOString(), note]
    );

    res.status(201).json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Błąd zapisu do bazy danych' });
  }
});

app.delete('/api/measurements/:id', requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Nieprawidłowe ID' });
    }

    const { rowCount } = await pool.query(
      'DELETE FROM measurements WHERE id = $1 AND user_id = $2',
      [id, req.user.id]
    );
    if (rowCount === 0) {
      return res.status(404).json({ error: 'Nie znaleziono pomiaru' });
    }
    res.status(204).send();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Błąd usuwania pomiaru' });
  }
});

// --- Panel administratora ---
app.get('/api/admin/users', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT u.id, u.username, u.role, u.created_at, COUNT(m.id)::int AS measurements_count
      FROM users u
      LEFT JOIN measurements m ON m.user_id = u.id
      GROUP BY u.id
      ORDER BY u.id ASC
    `);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Błąd pobierania użytkowników' });
  }
});

app.post('/api/admin/users', requireAuth, requireAdmin, async (req, res) => {
  try {
    const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    if (username.length < 2 || username.length > 40) {
      return res.status(400).json({ error: 'Nazwa użytkownika musi mieć 2-40 znaków.' });
    }
    if (password.length < 4) {
      return res.status(400).json({ error: 'Hasło musi mieć minimum 4 znaki.' });
    }

    const { rows } = await pool.query(
      `INSERT INTO users (username, password_hash, role)
       VALUES ($1, $2, 'user')
       RETURNING id, username, role, created_at`,
      [username, hashPassword(password)]
    );

    res.status(201).json({ ...rows[0], measurements_count: 0 });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Użytkownik o tej nazwie już istnieje.' });
    }
    console.error(err);
    res.status(500).json({ error: 'Błąd tworzenia użytkownika' });
  }
});

app.delete('/api/admin/users/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Nieprawidłowe ID użytkownika' });
    }
    if (id === req.user.id) {
      return res.status(400).json({ error: 'Nie możesz usunąć własnego konta administratora.' });
    }

    const { rowCount } = await pool.query('DELETE FROM users WHERE id = $1', [id]);
    if (rowCount === 0) {
      return res.status(404).json({ error: 'Nie znaleziono użytkownika' });
    }
    res.status(204).send();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Błąd usuwania użytkownika' });
  }
});

initDb()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Backend nasłuchuje na porcie ${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Błąd inicjalizacji bazy danych:', err);
    process.exit(1);
  });
// --- Transkrypcja głosu przez lokalnego Whispera ---
app.post(
  '/api/transcribe',
  requireAuth,
  express.raw({ type: '*/*', limit: '10mb' }),
  async (req, res) => {
    try {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: 'Brak pliku audio.' });
      }

      const contentType = (req.headers['content-type'] || 'audio/webm').split(';')[0].trim();
      const ext = contentType.includes('mp4')
        ? 'mp4'
        : contentType.includes('ogg')
          ? 'ogg'
          : contentType.includes('wav')
            ? 'wav'
            : 'webm';

      const form = new FormData();
      form.append('audio_file', new Blob([req.body], { type: contentType }), `recording.${ext}`);

      const whisperRes = await fetch(
        'http://whisper:9000/asr?encode=true&task=transcribe&language=pl&output=json',
        { method: 'POST', body: form }
      );

      if (!whisperRes.ok) {
        const errText = await whisperRes.text();
        console.error('Whisper error:', whisperRes.status, errText);
        return res.status(502).json({ error: 'Błąd serwera transkrypcji.' });
      }

      const rawText = await whisperRes.text();
      let text = rawText.trim();
      try {
        const parsed = JSON.parse(rawText);
        if (typeof parsed.text === 'string') {
          text = parsed.text.trim();
        }
      } catch {
        // Gdyby odpowiedź przyszła jako zwykły tekst
      }

      res.json({ text });
    } catch (err) {
      console.error('Transcribe error:', err);
      res.status(500).json({ error: 'Nie udało się połączyć z usługą Whisper.' });
    }
  }
);
