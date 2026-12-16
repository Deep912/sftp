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
const { Transform } = require('stream');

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
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
const SESSION_IDLE_MS = 30 * 60 * 1000; // signed out after 30 minutes of inactivity
const REQUEST_TIMEOUT_MS = 60 * 1000;   // time allowed to send a request (uploads are exempt)
const AUDIT_LOG_DIR = process.env.AUDIT_LOG_DIR || path.join(__dirname, 'logs');
// Optional: the SFTP server's key fingerprint(s), e.g. "SHA256:abc...", comma separated.
const SFTP_HOST_FINGERPRINTS = (process.env.SFTP_HOST_FINGERPRINT || '')
  .split(',')
  .map((f) => f.trim().replace(/^SHA256:/, '').replace(/=+$/, ''))
  .filter(Boolean);

if (!SESSION_SECRET) {
  console.error('FATAL: SESSION_SECRET is not set in .env. Generate one with:\n  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  process.exit(1);
}

// ---- In-memory map of active SFTP connections, keyed by session id ----
// Each logged-in user gets their own live SFTP connection using their OWN credentials.
// Nothing here bypasses the permissions already enforced by your OpenSSH server.
const activeConnections = new Map();

// Last use of each connection, and how many requests are using it right now.
const activity = new Map();

function closeConnection(sessionID) {
  const sftp = activeConnections.get(sessionID);
  activeConnections.delete(sessionID);
  activity.delete(sessionID);
  return sftp ? sftp.end().catch(() => {}) : Promise.resolve();
}

// ---- Activity log ----
// One JSON line per event, in a new file each day: who did what, from where, and
// whether it worked. Passwords and file contents are never logged.
fs.mkdirSync(AUDIT_LOG_DIR, { recursive: true });

function audit(req, event, details = {}) {
  const now = new Date().toISOString();
  const entry = { time: now, event, user: req.session?.username, ip: req.ip, ...details };
  const file = path.join(AUDIT_LOG_DIR, `audit-${now.slice(0, 10)}.log`);
  fs.appendFile(file, JSON.stringify(entry) + '\n', { mode: 0o600 }, (err) => {
    if (err) console.error('Could not write to the activity log:', err.message);
  });
}

// ---- Security middleware ----
app.disable('x-powered-by');
app.set('query parser', 'simple'); // plain ?key=value is all this app needs

// Drop clients that are too slow to send their request, so they can't tie up the
// server. Uploads turn this off, but only after the user is known to be signed in.
app.use((req, res, next) => {
  req.sendTimer = setTimeout(() => {
    if (!req.complete) req.destroy();
  }, REQUEST_TIMEOUT_MS);
  req.sendTimer.unref();
  next();
});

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
  rolling: true,             // every request restarts the timeout below
  cookie: {
    httpOnly: true,
    secure: USE_HTTPS,       // cookie only sent over HTTPS when HTTPS is enabled
    sameSite: 'strict',
    maxAge: SESSION_IDLE_MS,
  },
}));

// Note when each connection is used, so idle ones can be closed (see the end of this file).
app.use((req, res, next) => {
  const use = activeConnections.has(req.sessionID) && activity.get(req.sessionID);
  if (use) {
    use.open++;
    res.on('close', () => {
      use.open--;
      use.last = Date.now();
    });
  }
  next();
});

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
  handler: (req, res) => {
    audit(req, 'login_blocked', { attemptedUser: String(req.body?.username ?? '').slice(0, 100) });
    res.status(429).json({ error: 'Too many login attempts. Please wait 15 minutes.' });
  },
  standardHeaders: true,
  legacyHeaders: false,
});

const uploadLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: { error: 'Too many uploads at once. Wait a minute, then try again.' },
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
  if (normalized.split('/').includes('..')) return '/';
  return normalized;
}

// ---- Routes ----

// When a fingerprint is configured, refuse to send passwords to any other server.
const hostCheck = SFTP_HOST_FINGERPRINTS.length
  ? {
      hostVerifier: (key) => {
        const actual = crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
        const trusted = SFTP_HOST_FINGERPRINTS.includes(actual);
        if (!trusted) console.error(`SFTP server key SHA256:${actual} is not in SFTP_HOST_FINGERPRINT. Refusing to connect.`);
        return trusted;
      },
    }
  : {};
if (!SFTP_HOST_FINGERPRINTS.length && !['localhost', '127.0.0.1', '::1'].includes(SFTP_HOST)) {
  console.warn("WARNING: SFTP_HOST is another machine but SFTP_HOST_FINGERPRINT is not set, so its identity isn't checked.");
}

app.post('/api/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body;
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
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
      ...hostCheck,
    });

    // Success — this IS the auth check. If SFTP login works, they're legit,
    // with exactly the permissions your OpenSSH chroot/icacls setup already grants.
    req.session.regenerate((err) => {
      if (err) {
        sftp.end();
        return res.status(500).json({ error: 'Session error.' });
      }
      req.session.username = username;
      const { sessionID } = req;
      activeConnections.set(sessionID, sftp);
      activity.set(sessionID, { last: Date.now(), open: 0 });
      // If the SFTP server drops the connection, send the user back to the login page.
      sftp.on('close', () => {
        activeConnections.delete(sessionID);
        activity.delete(sessionID);
      });
      audit(req, 'login');
      res.json({ success: true, username });
    });
  } catch (err) {
    sftp.end().catch(() => {});
    audit(req, 'login_failed', { attemptedUser: username.slice(0, 100), reason: err.message });
    res.status(401).json({ error: 'Login failed. Check your username and password.' });
  }
});

app.post('/api/logout', requireAuth, async (req, res) => {
  audit(req, 'logout');
  await closeConnection(req.sessionID);
  req.session.destroy(() => {
    res.json({ success: true });
  });
});

app.get('/api/whoami', (req, res) => {
  if (isAuthed(req)) return res.json({ username: req.session.username, maxUploadBytes: MAX_UPLOAD_BYTES });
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

// Lets the page ask before an upload replaces something.
app.get('/api/exists', requireAuth, async (req, res) => {
  try {
    const type = await getClient(req).exists(safePath(req.query.path));
    res.json({ exists: !!type, isFolder: type === 'd' });
  } catch (err) {
    res.status(500).json({ error: 'Could not check the folder: ' + err.message });
  }
});

app.get('/api/download', requireAuth, async (req, res) => {
  const filePath = safePath(req.query.path);
  const fileName = path.posix.basename(filePath);
  try {
    const sftp = getClient(req);
    res.attachment(fileName); // also encodes non-English file names correctly
    res.setHeader('Content-Type', 'application/octet-stream');
    const stream = sftp.createReadStream(filePath);
    let failure;
    stream.on('error', (err) => {
      failure = err.message;
      // Once data has been sent, cut the download off so it can't look complete.
      if (res.headersSent) return res.destroy();
      res.removeHeader('Content-Disposition');
      res.status(500).type('text').end('Download failed.');
    });
    res.on('close', () => {
      const ok = !failure && res.writableFinished;
      audit(req, ok ? 'download' : 'download_failed', { path: filePath, reason: ok ? undefined : failure || 'cancelled' });
      stream.destroy();
    });
    stream.pipe(res);
  } catch (err) {
    res.status(500).json({ error: 'Download failed: ' + err.message });
  }
});

// ---- Uploads ----
// Files are streamed from the browser straight to the SFTP server, so only about
// this much of each upload is held in memory, however big the file is.
const UPLOAD_BUFFER_BYTES = 1024 * 1024;

// SFTP writes are limited to about 32 KB. ssh2 sends the rest of a bigger piece
// later, which can be after a cancelled upload's file was closed, so never give it
// more than fits in one write.
const SFTP_WRITE_BYTES = 30 * 1024;

function splitForSftp() {
  return new Transform({
    transform(chunk, encoding, cb) {
      for (let i = 0; i < chunk.length; i += SFTP_WRITE_BYTES) {
        this.push(chunk.subarray(i, i + SFTP_WRITE_BYTES));
      }
      cb();
    },
  });
}

class UploadError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Resolves with the size once the SFTP server has confirmed every byte and closed the file.
function pipeToSftp(source, sftp, remotePath) {
  return new Promise((resolve, reject) => {
    const pieces = splitForSftp();
    const out = sftp.createWriteStream(remotePath, { highWaterMark: UPLOAD_BUFFER_BYTES });
    let received = 0;
    let complete = false;
    let failure = null;

    const fail = (err) => {
      if (failure) return;
      failure = err;
      source.unpipe(pieces);
      pieces.unpipe(out);
      out.destroy(); // closes the remote file, which then triggers 'close' below
      setTimeout(() => reject(err), 5000).unref(); // in case the connection is gone
    };

    source.on('data', (chunk) => { received += chunk.length; });
    source.on('end', () => { complete = true; });
    source.on('error', fail);
    out.on('error', fail);
    out.on('close', () => {
      // ssh2 also just closes the stream, without an error, when the server refuses
      // a write. So only trust the upload if every byte was confirmed.
      if (!failure && !(complete && out.bytesWritten === received)) {
        fail(new Error('the SFTP server stopped accepting the file. It may be out of space.'));
      }
      if (failure) reject(failure);
      else resolve(received);
    });
    source.pipe(pieces).pipe(out);
  });
}

// Returns whether a file is already there; throws if it may not be replaced.
async function checkUploadTarget(sftp, remotePath, overwrite) {
  const existing = await sftp.exists(remotePath);
  if (existing === 'd') throw new UploadError(409, 'A folder with this name already exists.');
  if (existing && !overwrite) throw new UploadError(409, 'A file with this name already exists.');
  return !!existing;
}

// Gives a finished upload its real name.
async function moveIntoPlace(sftp, tempPath, remotePath, overwrite) {
  const replacing = await checkUploadTarget(sftp, remotePath, overwrite);
  if (!replacing) {
    await sftp.rename(tempPath, remotePath);
    return;
  }
  try {
    await sftp.posixRename(tempPath, remotePath); // replaces the old file in one step
  } catch (err) {
    // Not every SFTP server supports that, so set the old file aside first and
    // put it back if anything goes wrong.
    const oldPath = `${tempPath}.old`;
    await sftp.rename(remotePath, oldPath);
    try {
      await sftp.rename(tempPath, remotePath);
    } catch (renameErr) {
      await sftp.rename(oldPath, remotePath);
      throw renameErr;
    }
    await sftp.delete(oldPath);
  }
}

// Multer storage that writes to a temporary ".part" file on the SFTP server. The
// real name is only used once the whole file has arrived, so a cancelled or failed
// upload never leaves a half-written file or damages the one being replaced.
const sftpStorage = {
  async _handleFile(req, file, cb) {
    let tempPath;
    const sftp = getClient(req);
    try {
      if (req.body.path === undefined) {
        // The page must send the folder before the file, or we can't know where it goes.
        throw new UploadError(400, 'This page is out of date. Reload it and try again.');
      }
      // Basic filename sanitation — strip path separators, keep it inside the target dir
      const safeName = path.basename(file.originalname).replace(/[/\\]/g, '_');
      const remotePath = path.posix.join(safePath(req.body.path), safeName);
      await checkUploadTarget(sftp, remotePath, req.body.overwrite === 'true');
      if (file.stream.destroyed) throw new Error('Upload cancelled.');

      const shortName = Array.from(safeName).slice(0, 60).join('');
      tempPath = path.posix.join(
        path.posix.dirname(remotePath),
        `${shortName}.${crypto.randomBytes(4).toString('hex')}.part`
      );
      const size = await pipeToSftp(file.stream, sftp, tempPath);
      cb(null, { remotePath, tempPath, size });
    } catch (err) {
      if (tempPath) await sftp.delete(tempPath, true).catch(() => {});
      cb(err);
    }
  },
  _removeFile(req, file, cb) {
    if (!file.tempPath) return cb(null);
    getClient(req).delete(file.tempPath, true).then(() => cb(null), cb);
  },
};

const upload = multer({
  storage: sftpStorage,
  limits: { fileSize: MAX_UPLOAD_BYTES },
  defParamCharset: 'utf8', // browsers send file names as UTF-8
});

// Runs multer, but reports problems as JSON so the page can show the reason.
function receiveFile(req, res, next) {
  clearTimeout(req.sendTimer); // large files may take as long as they need
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    audit(req, 'upload_failed', { folder: req.body?.path, reason: err.message });
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: `File is too big. The limit is ${MAX_UPLOAD_MB} MB.` });
    }
    if (err instanceof UploadError) return res.status(err.status).json({ error: err.message });
    res.status(500).json({ error: 'Upload failed: ' + err.message });
  });
}

app.post('/api/upload', requireAuth, uploadLimiter, receiveFile, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file provided.' });

  const { tempPath, remotePath } = req.file;
  const sftp = getClient(req);
  try {
    if (!sftp) throw new UploadError(401, 'You were logged out before the upload finished.');
    await moveIntoPlace(sftp, tempPath, remotePath, req.body.overwrite === 'true');
    audit(req, 'upload', { path: remotePath, bytes: req.file.size, overwrite: req.body.overwrite === 'true' });
    res.json({ success: true, path: remotePath });
  } catch (err) {
    audit(req, 'upload_failed', { path: remotePath, reason: err.message });
    if (sftp) await sftp.delete(tempPath, true).catch(() => {});
    if (err instanceof UploadError) return res.status(err.status).json({ error: err.message });
    res.status(500).json({ error: 'Upload failed: ' + err.message });
  }
});

app.delete('/api/delete', requireAuth, async (req, res) => {
  const target = safePath(req.query.path);
  try {
    const sftp = getClient(req);
    // Folders can't be deleted from the portal, only files.
    if ((await sftp.exists(target)) === 'd') {
      audit(req, 'delete_failed', { path: target, reason: 'is a folder' });
      return res.status(403).json({ error: 'Folders cannot be deleted here.' });
    }
    await sftp.delete(target);
    audit(req, 'delete', { path: target });
    res.json({ success: true });
  } catch (err) {
    audit(req, 'delete_failed', { path: target, reason: err.message });
    res.status(500).json({ error: 'Delete failed: ' + err.message });
  }
});

// Close the SFTP connections of people who went idle without logging out. One that
// is still sending or receiving a file is never idle.
setInterval(() => {
  const cutoff = Date.now() - SESSION_IDLE_MS;
  for (const [sessionID, use] of activity) {
    if (use.open === 0 && use.last < cutoff) closeConnection(sessionID);
  }
}, 60 * 1000).unref();

// ---- Start server ----
// Node normally cuts off any request that takes over 5 minutes, which would stop
// large uploads. The middleware at the top applies a shorter limit to everything else.
const SERVER_OPTIONS = { requestTimeout: 0 };

if (USE_HTTPS) {
  if (!fs.existsSync(CERT_PATH) || !fs.existsSync(KEY_PATH)) {
    console.error(`FATAL: HTTPS enabled but cert/key not found at ${CERT_PATH} / ${KEY_PATH}.`);
    console.error('See README.md for how to generate or install a certificate.');
    process.exit(1);
  }
  const options = {
    ...SERVER_OPTIONS,
    cert: fs.readFileSync(CERT_PATH),
    key: fs.readFileSync(KEY_PATH),
  };
  https.createServer(options, app).listen(WEB_PORT, () => {
    console.log(`SFTP web UI running securely on https://0.0.0.0:${WEB_PORT}`);
  });
} else {
  console.warn('WARNING: Running over plain HTTP. Only do this behind a trusted reverse proxy that terminates HTTPS.');
  http.createServer(SERVER_OPTIONS, app).listen(WEB_PORT, () => {
    console.log(`SFTP web UI running on http://0.0.0.0:${WEB_PORT}`);
  });
}
