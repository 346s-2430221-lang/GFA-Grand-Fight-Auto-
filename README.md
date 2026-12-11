# GTF — Grand City Online

A browser-based 3D open-world city sandbox for desktop and mobile.

## Current features
- Procedural city with downtown landmarks and explorable interiors
- Walking, sprinting, jumping, vehicles and mobile touch controls
- Taxi and delivery jobs, city-tour mission, fuel and vehicle shop
- Mall purchases, hotel stays, inventory HUD and multiplayer chat
- Socket.IO multiplayer server
- File-based player profiles: cash, fuel, vehicles, inventory, hotel stays, mission and job

## Deploy the multiplayer server to Render

1. Push this repository to GitHub.
2. In Render, choose **New → Web Service** and connect this repository.
3. Leave **Root Directory** blank (repository root).
4. Set **Build Command** to `npm install`.
5. Set **Start Command** to `npm start`.
6. Set **Health Check Path** to `/health`.
7. Deploy and wait until the service is **Live**.
8. Copy the service URL, such as `https://your-service.onrender.com`.

The server reads Render's `PORT` automatically. Node.js 20 or newer is recommended.

### Connect the game to Render

Open the GitHub Pages game. On the title screen, enter the Render URL in **Render 서버 주소**, then enter a player name and join. The server address and a browser-generated player ID are stored in that browser's local storage. Use the same browser/device to load the same profile again.

### Player data and Render storage

Profiles are written to `GTF_DATA_DIR/profiles.json`. If `GTF_DATA_DIR` is not set, the server uses the repository's `data` directory.

**Important:** A normal Render free Web Service has an ephemeral filesystem. Player profiles may be lost when the service restarts or redeploys. For durable saves, attach a persistent disk in the Render service settings:
- Mount Path: `/var/data`
- Environment Variable: `GTF_DATA_DIR=/var/data`

Persistent disks may require a paid Render service. Without one, the multiplayer server still runs, but profile persistence across restarts is not guaranteed. This prototype uses a browser-generated ID, not a password-protected account. Clearing browser storage or changing devices creates a different profile.

## Local run

```bash
npm install
npm start
```

Open `http://localhost:3000/health` to check the server. The static game page is hosted separately on GitHub Pages.

## Controls
- WASD / arrow keys: move or drive
- Shift: sprint
- Space: jump / vehicle brake
- E: enter or exit a nearby car
- F: interact / enter or leave interiors
- Enter: focus chat
- Mobile: on-screen movement and action controls

## Notes
This is an evolving prototype, not a finished AAA game. City models and interiors are procedural. File-based persistence is an initial step; password-protected accounts, database-backed storage, server-authoritative movement and production anti-cheat are future work.
