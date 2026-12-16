# SFTP Web Portal

A minimal, self-hosted web front-end for your existing OpenSSH SFTP server. Users log in
with their **real SFTP username and password** — this app has no user database of its own.
Every login is an actual SFTP connection attempt, so it automatically respects the chroot
folders and NTFS permissions you already set up (e.g. `ATPL` → `D:\SFTP\ATPL_BAK`).

## How it works

1. User opens the web page and enters their SFTP username/password.
2. The server tries to open a real SFTP connection with those credentials.
3. If it succeeds, that connection is kept open server-side for their session, and the
   browser gets a session cookie (not the password — the password is never stored).
4. Every browse/upload/download/delete the user does in the browser is translated into
   an SFTP command over that same authenticated connection.
5. Logging out (or being inactive for 30 minutes) closes the SFTP connection.

No separate accounts, no separate permission system — it's a thin translator between
HTTP and the SFTP server you already trust.

---

## Prerequisites on the Windows Server

- Your OpenSSH SFTP server already running (per your existing setup)
- Node.js 18+ — download the Windows installer from **nodejs.org** and run it (next, next, finish)

## 1. Copy this folder to the server

Copy the whole `sftp-web` folder to somewhere like `C:\sftp-web` on the server.

## 2. Install dependencies

Open PowerShell in that folder:
```powershell
cd C:\sftp-web
npm install
```

## 3. Configure environment

```powershell
copy .env.example .env
notepad .env
```

Set at minimum:
- `SFTP_HOST` — usually `localhost` if this app runs on the same server as OpenSSH
- `SFTP_PORT` — your custom SFTP port (e.g. `2222`)
- `SESSION_SECRET` — generate a real random value:
  ```powershell
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```
  Paste the output into `.env` as `SESSION_SECRET=...`

## 4. Get an HTTPS certificate

**This app refuses to run over plain HTTP by default** — file uploads and login
passwords must never travel unencrypted, even on a local network.

**Option A — you already have a real domain/certificate** (recommended for anything
beyond quick testing): point `CERT_PATH` / `KEY_PATH` in `.env` at your existing
certificate files, or better, put this app behind a reverse proxy (e.g. **Caddy**, which
gets free auto-renewing HTTPS certificates) and set `USE_HTTPS=false` in `.env` so Caddy
handles TLS and forwards plain HTTP internally to this app.

**Option B — internal/testing use, self-signed certificate:**
```powershell
mkdir certs
# Requires OpenSSL (comes with Git for Windows, or install separately)
openssl req -x509 -newkey rsa:2048 -keyout certs\key.pem -out certs\cert.pem -days 365 -nodes -subj "/CN=your-server-ip"
```
Browsers will show a "not secure" warning for self-signed certs (expected) — click through
it, or better, install the cert as trusted on client machines. For anything used by real
end users regularly, use Option A instead.

## 5. Run it

```powershell
npm start
```

Browse to `https://your-server-ip:8443` (or whatever `WEB_PORT` you set).

## 6. Open the firewall

```powershell
New-NetFirewallRule -Name 'SFTPWebPortal' -DisplayName 'SFTP Web Portal' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 8443
```

## 7. Keep it running (as a Windows Service)

Right now it only runs while the PowerShell window is open. Use **NSSM** (Non-Sucking
Service Manager, free) to run it as a proper background service:

```powershell
# Download nssm.exe from nssm.cc, then:
nssm install SFTPWebPortal "C:\Program Files\nodejs\node.exe" "C:\sftp-web\server.js"
nssm set SFTPWebPortal AppDirectory "C:\sftp-web"
nssm start SFTPWebPortal
```
It will now start automatically on every server reboot.

---

## Security notes (already built in)

- Passwords are never stored — only used once to open the SFTP connection, then discarded
- Session cookies are `httpOnly`, `sameSite=strict`, and marked `secure` (HTTPS-only)
- Login attempts are rate-limited (8 attempts per 15 minutes per IP)
- Everyone's logins, failed logins, uploads, downloads and deletes are recorded in
  `logs/audit-YYYY-MM-DD.log` (change the folder with `AUDIT_LOG_DIR`). Old files are not
  removed automatically. With Docker, mount a volume on `/app/logs` to keep them.
- Idle SFTP connections are closed after 30 minutes
- Set `SFTP_HOST_FINGERPRINT` in `.env` if the SFTP server is on another machine, so passwords
  are only ever sent to the right server. To get the value, run this on the SFTP server for each
  `ssh_host_*_key.pub` file and list the results separated by commas:
  `ssh-keygen -lf C:\ProgramData\ssh\ssh_host_ed25519_key.pub`
- Upload size is capped (`MAX_UPLOAD_MB` in `.env`, default 200MB)
- Uploads are streamed straight to the SFTP server, so large files don't fill up this app's
  memory. While one is in progress it shows as `name.xxxxxxxx.part`, and it only gets its
  real name once complete. If the connection drops, a leftover `.part` file can be deleted.
- Security headers set via Helmet (CSP, no sniffing, etc.)
- Path traversal (`../..`) is blocked defensively, on top of the chroot your SFTP server
  already enforces

## Things to still decide / harden further

- **Reverse proxy + real certificate** for anything beyond internal testing (see Step 4, Option A)
- **Restrict the firewall rule to known IP ranges** if this doesn't need to be open to the whole internet:
  ```powershell
  New-NetFirewallRule -Name 'SFTPWebPortal' -DisplayName 'SFTP Web Portal' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 8443 -RemoteAddress 203.0.113.0/24
  ```
- **Persistent session store**: sessions currently live in server memory, which means
  restarting the app logs everyone out. Fine for small teams; if that becomes annoying,
  swap in `connect-sqlite3` or similar as the session store.
- Consider lowering the 30-minute inactivity timeout (`SESSION_IDLE_MS` in `server.js`) if this
  will be used on shared/public computers.

## File structure

```
sftp-web/
├── server.js          # All backend logic (auth, list, upload, download, delete)
├── package.json
├── .env.example        # Copy to .env and fill in
├── views/
│   └── dashboard.html  # File browser page — only ever served if the session is authenticated
├── public/
│   ├── login.html
│   ├── login.js
│   ├── app.js           # Dashboard logic (drag-drop upload, listing, delete confirm, toasts)
│   └── style.css
└── certs/               # Your HTTPS cert + key go here (not included)
```

**A note on the auth model:** `views/dashboard.html` is deliberately kept *outside* the
`public/` folder that Express serves statically. The only way to reach it is through the
`GET /` route in `server.js`, which checks the session server-side before sending the
file. This matters — a client-side-only check (JavaScript that redirects "after the page
loads") is a UX nicety, not real security, since the page content and any embedded
buttons would still be briefly served to anyone who requests the URL directly. All
enforcement here happens server-side; the client-side checks are just for a clean UX
when a session expires mid-use.
