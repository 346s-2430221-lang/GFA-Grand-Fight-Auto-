# GTF — Grand City Online

A browser-based 3D open-world city sandbox prototype with an optional real-time multiplayer server.

## Included in v0.1
- Procedurally generated 3D city blocks and skyline
- Third-person player movement, sprint and jump
- Drivable prototype cars and enter/exit interaction
- Daylight cycle, fog, shadows, PBR-style materials
- Responsive mobile touch controls
- Socket.IO player presence, position sync and global chat

## Run locally
```bash
npm install
npm start
``
Open http://localhost:3000. The root server endpoint returns JSON; serve `index.html` with a static host such as GitHub Pages or a static web server.

## Deploy
- **Render server:** create a Web Service from this repository. Build command: `npm install`. Start command: `npm start`. Render provides `PORT`.
- **GitHub Pages:** enable Pages for the `main` branch, root folder. The client is static. Set the multiplayer server URL in the browser console before joining:
  `localStorage.setItem("gtf-server","https://YOUR-SERVICE.onrender.com")`
  then refresh.

## Controls
- WASD / arrow keys: move or drive
- Shift: sprint
- Space: jump
- E: enter/exit nearby car
- Right mouse drag: rotate heading
- Enter: focus chat
- Mobile: on-screen controls

## Notes
This is an early playable foundation, not a finished AAA game. City assets are procedural placeholders. Higher-detail original models, optimized streaming, persistent accounts, vehicle ownership and robust server-authoritative movement are planned for later versions.