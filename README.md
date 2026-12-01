# Live Full-Screen Share

One-to-one live full-screen sharing with a **GitHub Pages** static frontend (`React + Vite + TypeScript + Tailwind CSS`) and a **local laptop Node.js backend** (`Express + ws + WebRTC`), plus **live persistent Admin-to-Sender messaging**.

- **Sender route (`/`)**: `https://USERNAME.github.io/` — your friend opens this single link, clicks **Start Full Screen Sharing**, and selects **Entire Screen**.
- **Receiver route (`/admin`)**: `https://USERNAME.github.io/admin` — you open this on your laptop, log in with `ADMIN_PASSWORD`, and view the live screen + send persistent messages.
- **No database, no Firebase, no cloud backend, no pairing codes.**

---

## Project Structure

```text
.
├── .github/workflows/deploy-pages.yml   # Publishes ONLY frontend/dist to GitHub Pages
├── backend/
│   ├── authentication.js                # ADMIN_PASSWORD verification, HMAC tokens, rate limiting
│   ├── diagnostics.js                   # Network interface & backend diagnostics
│   ├── server.js                        # Express HTTP + WebSocket (/ws) server
│   ├── sessionManager.js                # In-memory single-session & message queue manager
│   └── websocket.js                     # WebRTC signalling + admin-to-sender messaging
├── frontend/
│   ├── public/
│   │   ├── config.json                  # Preconfigured laptop LAN & local WS endpoints
│   │   └── 404.html                     # GitHub Pages SPA fallback for /admin
│   └── src/
│       ├── components/                  # DiagnosticsPanel, AdminMessagePopup, MessageComposer
│       ├── config/appConfig.ts          # Runtime config loader
│       ├── pages/Sender.tsx             # Root (/) sender page
│       ├── pages/Admin.tsx              # /admin receiver & messaging dashboard
│       └── services/                    # localNetworkAccess, websocket, webrtc, screenCapture, diagnostics
├── scripts/
│   ├── detect-lan-ip.js                 # Detects active LAN IPv4 interfaces
│   └── configure-lan.js                 # Updates frontend/public/config.json
├── .env.example
├── start-server.bat                     # Windows startup script
└── stop-server.bat                      # Windows stop script
```

---

## Step-by-Step Deployment & Setup

### 1. Create the GitHub User-Site Repository
1. Create a public GitHub repository named **`USERNAME.github.io`** (replace `USERNAME` with your GitHub username).
2. In the repository **Settings → Pages → Build and deployment**, set **Source** to **GitHub Actions**.

### 2. Configure Your Laptop Backend
1. Copy `.env.example` to `.env`:
   ```powershell
   copy .env.example .env
   ```
2. Edit `.env` and set a strong `ADMIN_PASSWORD`.
   > **Security:** Never commit `.env` or put `ADMIN_PASSWORD` into any frontend file.

### 3. Detect Your Laptop LAN IP & Update `frontend/public/config.json`
Run:
```powershell
npm install
npm run configure-lan
```
This detects your active LAN IPv4 address (e.g. `192.168.x.x`), updates `frontend/public/config.json`, and prints the exact configuration.

> Whenever your laptop's LAN IP changes on a new Wi-Fi network, re-run `npm run configure-lan`, commit `frontend/public/config.json`, and push to `main` to redeploy GitHub Pages.

### 4. Push to GitHub & Deploy Frontend
```powershell
git init
git add .
git commit -m "Initial Live Full-Screen Share deployment"
git branch -M main
git remote add origin https://github.com/USERNAME/USERNAME.github.io.git
git push -u origin main
```
GitHub Actions (`.github/workflows/deploy-pages.yml`) will automatically build `frontend/dist` and deploy it to `https://USERNAME.github.io/`.

### 5. Allow Port `8787` in Windows Firewall (Private Network Only)
Run PowerShell **as Administrator** on your laptop to allow inbound connections to port `8787` on **Private** networks only:
```powershell
New-NetFirewallRule -DisplayName "Live Screen Share Backend (8787)" -Direction Inbound -Protocol TCP -LocalPort 8787 -Action Allow -Profile Private
```
- **Never** expose port `8787` on Public networks or configure router port forwarding to the public internet.
- If you are on a campus/college Wi-Fi that isolates client devices (AP/client isolation), device-to-device LAN connections will be blocked unless authorized by the network administrator.
- If remote access across different networks is needed later, it requires a separately authorized reachable backend endpoint.

### 6. Start the Laptop Backend & Run a Session
1. Double-click **`start-server.bat`** (or run `npm start`).
2. Keep your laptop awake and connected to the same Wi-Fi/LAN as your friend.
3. Open `https://USERNAME.github.io/admin` on your laptop and sign in with `ADMIN_PASSWORD`.
4. Send **`https://USERNAME.github.io/`** to your friend.
5. Your friend opens the link, allows Local Network Access if Microsoft Edge/Chrome prompts, clicks **Start Full Screen Sharing**, and chooses **Entire Screen**.
6. Live video appears on your `/admin` dashboard. You can send persistent messages from `/admin` that stay on your friend's screen until they click **Got it / Acknowledge**.
7. When finished, click **Stop Sharing** / **Disconnect** and run **`stop-server.bat`** (or press `Ctrl+C`).
