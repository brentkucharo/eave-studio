# Eave Studio

Architectural lighting studio and layered effects controller for **Govee Permanent Outdoor Lights Elite** (`H805A` / `H805B` / `H805C`) over the local **Govee LAN Razer UDP protocol** (port `4003`).

## Key Features

- **Real-Time Architectural Roofline Preview**: House elevation, linear strip, and puck grid views with pinned responsive layout and night/dusk backdrop toggle.
- **Layered Effects Compositor**: Stack and blend multiple effects (`Twinkle`, `Solid Glow`, `Gradient Wave`, `Meteor`, `Aurora`, `Fire`, `Chase`, `Breathe`, `Sparkle Storm`, `Zone Spotlight`, and click-and-drag `Individual Pucks`) with a customizable **Global Color Palette**.
- **Draft Mode & Live Sync**: Safely design and preview adjustments in **Draft Mode** without changing your physical lights, then click **Go Live** (or switch to **Live Sync**) when ready.
- **Presets & Rotating Preset Combos**: Save custom scenes, import/export JSON, and build **Preset Combos** that automatically rotate between referenced presets at a configurable interval (seconds/minutes, in order or shuffled).
- **Sunrise/Sunset & Fixed-Time Scheduler**: Runs automatically in the background using your coordinates and local timezone.
- **Two Standalone Deployment Options**: Run as a **native Windows / macOS desktop app** (WebView — no Docker needed) **or** as a **24/7 Docker container** (ideal for Raspberry Pi, Unraid, Synology, or Dockge).

---

## Govee Light Prerequisites

Before connecting from either the Desktop App or Docker:

1. Open the **Govee Home** mobile app.
2. Select your Permanent Outdoor Lights Elite device → tap the **Settings (gear)** icon.
3. Enable **LAN Control**.
4. Make sure your computer or Docker host is on the **same local network / subnet** as your Govee lights (not a guest Wi-Fi or isolated VLAN).

---

## Option 1: Standalone Windows & macOS Desktop App (No Docker Needed)

The desktop app wraps Eave Studio in your operating system's native **WebView** (Microsoft Edge WebView2 on Windows, Apple WKWebView on macOS) and bundles a self-contained local lighting server inside the app. **No Docker, Node.js, or external bridge script is required.**

### Downloading Prebuilt Installers from GitHub

Every tagged release (`v*`) or manual run of the **Build Standalone Desktop Apps (Windows & macOS)** GitHub Action builds native installers automatically:

1. **Trigger a build on GitHub** (if you haven't created a release yet):
   - Open your GitHub repository → **Actions** tab → select **Build Standalone Desktop Apps (Windows & macOS)** → click **Run workflow**.
   - Or push a release tag (for example: `git tag v1.0.0 && git push origin v1.0.0`) to automatically publish a **GitHub Release** with installers attached.
2. **Download the installer for your OS** from the workflow run's **Artifacts** section or the **Releases** page:
   - **Windows (x64)**: `.exe` (NSIS setup) or `.msi` installer
   - **macOS (Apple Silicon M1/M2/M3/M4)**: `*_aarch64.dmg`
   - **macOS (Intel)**: `*_x64.dmg`

### First-Launch Notes (Windows & macOS)

- **Windows**:
  - Windows 10/11 includes WebView2 out of the box.
  - Because personal builds are unsigned, Windows SmartScreen may show a warning on first launch — click **More info → Run anyway**.
  - When Windows Defender Firewall prompts for network access, allow **Private networks** so Eave Studio can discover and stream UDP packets to your Govee lights.
- **macOS**:
  - Open the `.dmg` and drag **Eave Studio** into **Applications**.
  - Because personal builds are unsigned, macOS Gatekeeper may block the first launch. Either **Right-click → Open** on the app, or run:
    ```bash
    xattr -cr "/Applications/Eave Studio.app"
    ```
  - On macOS Sequoia (15+) and newer, click **Allow** when prompted for **Local Network** access so Govee LAN discovery and streaming work.

### Where Desktop App Data Is Saved

Presets, combos, global color palette, device IP, and schedules persist automatically in your OS user data folder:

- **Windows**: `%APPDATA%\com.eavestudio.app\data\eave-state.json`
- **macOS**: `~/Library/Application Support/com.eavestudio.app/data/eave-state.json`

While the desktop app is open, it also listens on port `3000` on your local network (`http://<your-computer-ip>:3000`) so you can optionally control it from your phone or tablet too.

### Building the Windows or macOS App Locally from Source

If you prefer to build the desktop installer directly on your own Windows or Mac machine:

**Prerequisites**:
- [Node.js 22+](https://nodejs.org/)
- [Bun](https://bun.sh/) (compiles `server.ts` into the standalone bundled sidecar)
- [Rust](https://rustup.rs/) (for Tauri v2 native WebView packaging)
- **Windows**: [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) (Desktop development with C++)
- **macOS**: Xcode Command Line Tools (`xcode-select --install`)

**Build Commands**:
```bash
npm install --legacy-peer-deps
npm run desktop:build
```

The generated installers will be placed in:
- **Windows**: `src-tauri/target/release/bundle/nsis/` (`.exe`) and `src-tauri/target/release/bundle/msi/` (`.msi`)
- **macOS**: `src-tauri/target/release/bundle/dmg/` (`.dmg`) and `src-tauri/target/release/bundle/macos/` (`.app`)

---

## Option 2: Docker & Dockge Setup (24/7 Server / Raspberry Pi / Homelab)

Running Eave Studio in Docker keeps your lighting effects, Preset Combos, and Sunrise/Sunset schedules running 24/7 even when your browser is closed.

### Automatic GitHub Container Registry (GHCR) Updates with Dockge

Pushing to the `main` branch automatically builds and publishes multi-architecture (`linux/amd64` and `linux/arm64`) Docker images to GitHub Container Registry via `.github/workflows/docker-publish.yml`.

1. **Make your GHCR package public (recommended for easiest Dockge updates)**:
   - On GitHub, go to your profile → **Packages** → click **`eave-studio`** → **Package settings** → **Change visibility → Public**.
   - *(Alternatively, if you keep the package private, run `docker login ghcr.io` using a GitHub Classic Personal Access Token with the `read:packages` scope.)*
2. **Create a stack in Dockge** using this `compose.yaml` (replace `<your-github-username>/<your-repo-name>` with your lowercase GitHub repo path):

```yaml
services:
  eave-studio:
    image: ghcr.io/<your-github-username>/<your-repo-name>:latest
    container_name: eave-studio
    restart: unless-stopped
    network_mode: host
    environment:
      - NODE_ENV=production
      - PORT=3000
      - DATA_DIR=/app/data
      - TZ=America/Los_Angeles # Change to your local IANA timezone
    volumes:
      - ./data:/app/data
```

3. Click **Deploy** in Dockge, then open `http://<your-server-ip>:3000`.
4. Whenever you push updates to GitHub, wait for the **Build & Publish Docker Image to GHCR** Action to finish, then click **Update** in Dockge.

> **Note for Docker Desktop on Windows/macOS**: `network_mode: host` does not forward LAN UDP multicast on Docker Desktop. If you want to run on Windows/macOS without a Linux server, use **Option 1 (Standalone Desktop App)** above. If you still run Docker Desktop, comment out `network_mode: host` and expose ports `3000:3000` and `4002:4002/udp` in `docker-compose.yml`, then enter your Govee device's LAN IP manually.

### Building the Docker Image Locally from Source

```bash
git clone https://github.com/<your-github-username>/<your-repo-name>.git
cd <your-repo-name>
docker compose up -d --build
```

All settings, custom presets, combos, global palette swatches, and schedules persist in `./data/eave-state.json`.

---

## Option 3: Local Node.js Development

Run the full-stack Vite + Express + UDP server directly during development:

```bash
npm install --legacy-peer-deps
npm run dev
```

Then open `http://localhost:3000`.
