require('dotenv').config();

const express = require('express');
const session = require('express-session');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const multer = require('multer');
const SftpClient = require('ssh2-sftp-client');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const fs = require('fs');

const app = express();

// ---- Config (from .env — see .env.example) ----
const SFTP_HOST = process.env.SFTP_HOST || 'localhost';
const SFTP_PORT = parseInt(process.env.SFTP_PORT || '22', 10);
const WEB_PORT = parseInt(process.env.WEB_PORT || '8443', 10);
const SESSION_SECRET = process.env.SESSION_SECRET; // required, see .env.example
const USE_HTTPS = (process.env.USE_HTTPS || 'true').toLowerCase() === 'true';
const CERT_PATH = process.env.CERT_PATH || './certs/cert.pem';
const KEY_PATH = process.env.KEY_PATH || './certs/key.pem';
const MAX_UPLOAD_MB = parseInt(process.env.MAX_UPLOAD_MB || '200', 10);

if (!SESSION_SECRET) {
  console.error('FATAL: SESSION_SECRET is not set in .env. Generate one with:\n  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  process.exit(1);
}

// ---- In-memory map of active SFTP connections, keyed by session id ----
// Each logged-in user gets their own live SFTP connection using their OWN credentials.
// Nothing here bypasses the permissions already enforced by your OpenSSH server.
const activeConnections = new Map();

// ---- Security middleware ----
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", "data:"],
      upgradeInsecureRequests: null,
    },
  },
  hsts: USE_HTTPS,
}));
app.use(express.json());

app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: USE_HTTPS,       // cookie only sent over HTTPS when HTTPS is enabled
    sameSite: 'strict',
    maxAge: 1000 * 60 * 30,  // 30 minute session
  },
}));

// ---- Page routes (server-side auth gating — this is the real security boundary,
// not the client-side JS, which is only ever a UX convenience) ----
function isAuthed(req) {
  return !!(req.session.username && activeConnections.has(req.sessionID));
}

app.get('/', (req, res) => {
  if (!isAuthed(req)) return res.redirect('/login.html');
  res.sendFile(path.join(__dirname, 'views', 'dashboard.html'));
});

app.get('/login.html', (req, res) => {
  if (isAuthed(req)) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// Static assets only (css/js/images) — no HTML pages live in here anymore,
// so there's nothing sensitive for this middleware to accidentally expose.
app.use(express.static(path.join(__dirname, 'public')));

// Slow down brute-force login attempts
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  message: { error: 'Too many login attempts. Please wait 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const uploadLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
});

// ---- Auth guard for API routes ----
function requireAuth(req, res, next) {
  if (!isAuthed(req)) {
    return res.status(401).json({ error: 'Not logged in.' });
  }
  next();
}

function getClient(req) {
  return activeConnections.get(req.sessionID);
}

// Never allow escaping upward — the SFTP server already chroots the user,
// but we still normalize+block ../ traversal defensively on our side too.
function safePath(p) {
  if (!p) return '/';
  const normalized = path.posix.normalize('/' + p).replace(/\/+/g, '/');
  if (normalized.includes('..')) return '/';
  return normalized;
}

// ---- Routes ----

app.post('/api/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password required.' });
  }

  const sftp = new SftpClient();
  try {
    await sftp.connect({
      host: SFTP_HOST,
      port: SFTP_PORT,
      username,
      password,
      readyTimeout: 8000,
    });

    // Success — this IS the auth check. If SFTP login works, they're legit,
    // with exactly the permissions your OpenSSH chroot/icacls setup already grants.
    req.session.regenerate((err) => {
      if (err) {
        sftp.end();
        return res.status(500).json({ error: 'Session error.' });
      }
      req.session.username = username;
      activeConnections.set(req.sessionID, sftp);
      res.json({ success: true, username });
    });
  } catch (err) {
    sftp.end().catch(() => {});
    res.status(401).json({ error: 'Login failed. Check your username and password.' });
  }
});

app.post('/api/logout', requireAuth, async (req, res) => {
  const sftp = getClient(req);
  activeConnections.delete(req.sessionID);
  if (sftp) await sftp.end().catch(() => {});
  req.session.destroy(() => {
    res.json({ success: true });
  });
});

app.get('/api/whoami', (req, res) => {
  if (isAuthed(req)) return res.json({ username: req.session.username });
  res.status(401).json({ error: 'Not logged in.' });
});

app.get('/api/list', requireAuth, async (req, res) => {
  const dir = safePath(req.query.path || '/');
  try {
    const sftp = getClient(req);
    const list = await sftp.list(dir);
    const items = list
      .map((item) => ({
        name: item.name,
        type: item.type === 'd' ? 'dir' : 'file',
        size: item.size,
        modifyTime: item.modifyTime,
      }))
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
    res.json({ path: dir, items });
  } catch (err) {
    res.status(500).json({ error: 'Could not list directory: ' + err.message });
  }
});

app.get('/api/download', requireAuth, async (req, res) => {
  const filePath = safePath(req.query.path);
  const fileName = path.posix.basename(filePath);
  try {
    const sftp = getClient(req);
    res.setHeader('Content-Disposition', `attachment; filename="${fileName.replace(/"/g, '')}"`);
    res.setHeader('Content-Type', 'application/octet-stream');
    const stream = sftp.createReadStream(filePath);
    stream.on('error', () => res.status(500).end('Download failed.'));
    stream.pipe(res);
  } catch (err) {
    res.status(500).json({ error: 'Download failed: ' + err.message });
  }
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024 },
});

app.post('/api/upload', requireAuth, uploadLimiter, upload.single('file'), async (req, res) => {
  const dir = safePath(req.body.path || '/');
  if (!req.file) return res.status(400).json({ error: 'No file provided.' });

  // Basic filename sanitation — strip path separators, keep it inside the target dir
  const safeName = path.basename(req.file.originalname).replace(/[/\\]/g, '_');
  const remotePath = path.posix.join(dir, safeName);

  try {
    const sftp = getClient(req);
    await sftp.put(req.file.buffer, remotePath);
    res.json({ success: true, path: remotePath });
  } catch (err) {
    res.status(500).json({ error: 'Upload failed: ' + err.message });
  }
});

app.delete('/api/delete', requireAuth, async (req, res) => {
  const target = safePath(req.query.path);
  try {
    const sftp = getClient(req);
    await sftp.delete(target);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Delete failed: ' + err.message });
  }
});

// Clean up dead connections periodically (e.g. sessions that expired without hitting /logout)
setInterval(() => {
  // express-session doesn't give us an easy enumerate hook here without a store;
  // connections naturally get cleaned up on logout. This is a placeholder for
  // wiring up a persistent session store (e.g. connect-sqlite3) if needed later.
}, 60 * 60 * 1000);

// ---- Start server ----
if (USE_HTTPS) {
  if (!fs.existsSync(CERT_PATH) || !fs.existsSync(KEY_PATH)) {
    console.error(`FATAL: HTTPS enabled but cert/key not found at ${CERT_PATH} / ${KEY_PATH}.`);
    console.error('See README.md for how to generate or install a certificate.');
    process.exit(1);
  }
  const options = {
    cert: fs.readFileSync(CERT_PATH),
    key: fs.readFileSync(KEY_PATH),
  };
  https.createServer(options, app).listen(WEB_PORT, () => {
    console.log(`SFTP web UI running securely on https://0.0.0.0:${WEB_PORT}`);
  });
} else {
  console.warn('WARNING: Running over plain HTTP. Only do this behind a trusted reverse proxy that terminates HTTPS.');
  http.createServer(app).listen(WEB_PORT, () => {
    console.log(`SFTP web UI running on http://0.0.0.0:${WEB_PORT}`);
  });
}
