const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
const PORT = process.env.PORT || 3000;

app.get("/", (_req, res) => res.json({
  service: "GTF multiplayer server",
  status: "online",
  players: io.engine.clientsCount
}));
app.get("/health", (_req, res) => res.json({ ok: true }));

const players = new Map();
const profiles = new Map();\nconst shotTimes = new Map();\nconst weaponRules = { pulse: { cooldown: 420, range: 42, damage: 18 }, burst: { cooldown: 720, range: 55, damage: 12 }, shock: { cooldown: 1100, range: 24, damage: 34 } };
const cleanName = (value) => String(value || "Player").replace(/[<>]/g, "").trim().slice(0, 16) || "Player";
const clamp = (n, min, max) => Math.max(min, Math.min(max, Number(n) || 0));
const dealer = { x: -27, z: 23 };
const gasStation = { x: 27, z: 23 };
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const sendEconomy = (socket, profile) => socket.emit("economy:update", {
  cash: profile.cash, fuel: Math.round(profile.fuel * 10) / 10,
  vehicles: [...profile.vehicles], mission: profile.mission
});

io.on("connection", (socket) => {
  const player = {
    id: socket.id,
    name: "Player",
    x: 0, y: 0, z: 0,
    heading: 0,
    color: ["#42d9ff", "#ffb84d", "#a78bfa", "#72e0a1"][Math.floor(Math.random() * 4)],
    vehicle: false,
    updatedAt: Date.now()
  };
  const profile = { cash: 1200, fuel: 100, vehicles: ["starter"], mission: null, lastFuelAt: Date.now() };
  players.set(socket.id, player);
  profiles.set(socket.id, profile);
  socket.emit("world:init", Array.from(players.values()));
  sendEconomy(socket, profile);
  socket.broadcast.emit("player:join", player);

  socket.on("player:update", (data = {}) => {
    const p = players.get(socket.id);
    const account = profiles.get(socket.id);
    if (!p || !account || !data || typeof data !== "object") return;
    const oldPosition = { x: p.x, z: p.z };
    p.name = cleanName(data.name || p.name);
    p.x = clamp(data.x, -480, 480);
    p.y = clamp(data.y, -2, 20);
    p.z = clamp(data.z, -480, 480);
    p.heading = clamp(data.heading, -1000, 1000);
    p.vehicle = Boolean(data.vehicle);
    p.updatedAt = Date.now();
    const fuelBeforeUpdate = account.fuel;
    if (p.vehicle) {
      const travelled = distance(oldPosition, p);
      account.fuel = Math.max(0, account.fuel - travelled * 0.006);
    }
    account.lastFuelAt = p.updatedAt;
    socket.broadcast.emit("player:update", p);
    if (p.vehicle && fuelBeforeUpdate > 0 && account.fuel <= 0) socket.emit("economy:notice", "연료가 부족합니다. 주유소로 이동하세요.");
    sendEconomy(socket, account);
  });

  socket.on("economy:buy", (vehicleId) => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    if (!p || !account || distance(p, dealer) > 18) return socket.emit("economy:notice", "GTF MOTORS 근처에서만 구매할 수 있습니다.");
    const catalog = { street: 500, sport: 1500 };
    const price = catalog[vehicleId];
    if (!price) return;
    if (account.vehicles.includes(vehicleId)) return socket.emit("economy:notice", "이미 보유한 차량입니다.");
    if (account.cash < price) return socket.emit("economy:notice", "보유 금액이 부족합니다.");
    account.cash -= price;
    account.vehicles.push(vehicleId);
    sendEconomy(socket, account);
    socket.emit("economy:notice", vehicleId === "sport" ? "스포츠카를 구매했습니다! 딜러 앞에 차량이 추가됐습니다." : "시티카를 구매했습니다! 딜러 앞에 차량이 추가됐습니다.");
  });

  socket.on("economy:refuel", () => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    if (!p || !account || distance(p, gasStation) > 18) return socket.emit("economy:notice", "GTF GAS 근처에서만 주유할 수 있습니다.");
    const units = Math.min(100 - account.fuel, Math.floor(account.cash / 2));
    if (units < 1) return socket.emit("economy:notice", account.fuel >= 100 ? "연료가 가득 차 있습니다." : "주유할 돈이 부족합니다.");
    account.fuel += units;
    account.cash -= units * 2;
    sendEconomy(socket, account);
    socket.emit("economy:notice", `연료 ${Math.round(units)}%를 충전했습니다. (${units * 2}G)`);
  });

  socket.on("mission:start", () => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    if (!p || !account) return;
    if (account.mission) return socket.emit("economy:notice", "진행 중인 임무가 있습니다.");
    account.mission = { id: "city-tour", title: "시티 투어", target: { x: 90, z: 0 }, reward: 350 };
    sendEconomy(socket, account);
    socket.emit("economy:notice", "임무 시작! 지도 좌표 X 90, Z 0 지점으로 이동하세요.");
  });

  socket.on("mission:claim", () => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    if (!p || !account || !account.mission) return;
    if (distance(p, account.mission.target) > 14) return socket.emit("economy:notice", "목표 지점에 더 가까이 이동하세요.");
    const reward = account.mission.reward;
    account.cash += reward;
    account.mission = null;
    sendEconomy(socket, account);
    socket.emit("economy:notice", `임무 완료! ${reward}G를 획득했습니다.`);
  });

  socket.on("combat:shoot", (data = {}) => {\n    const shooter = players.get(socket.id);\n    if (!shooter || shooter.vehicle || !data || typeof data !== "object") return;\n    const rule = weaponRules[data.weapon];\n    if (!rule) return;\n    const now = Date.now(), previous = shotTimes.get(socket.id) || 0;\n    if (now - previous < rule.cooldown) return;\n    shotTimes.set(socket.id, now);\n    const dx = clamp(data.dx, -1, 1), dz = clamp(data.dz, -1, 1);\n    const magnitude = Math.hypot(dx, dz);\n    if (magnitude < 0.8) return;\n    const direction = { x: dx / magnitude, z: dz / magnitude };\n    const shot = { x: shooter.x, y: 1.5, z: shooter.z, dx: direction.x, dz: direction.z, weapon: data.weapon };\n    socket.broadcast.emit("combat:shot", shot);\n    for (const [id, target] of players) {\n      if (id === socket.id || target.vehicle) continue;\n      if (target.health <= 0 && now < target.respawnAt) continue;\n      const vx = target.x - shooter.x, vz = target.z - shooter.z;\n      const along = vx * direction.x + vz * direction.z;\n      const perpendicular = Math.abs(vx * direction.z - vz * direction.x);\n      if (along > 1.5 && along <= rule.range && perpendicular < 1.7) {\n        target.health = Math.max(0, target.health - rule.damage);\n        if (target.health === 0) { target.respawnAt = now + 2500; target.x = 0; target.z = 0; target.health = 100; io.to(id).emit("combat:tag", { shooter: socket.id, target: id }); }\n        socket.emit("combat:tag", { shooter: socket.id, target: id });\n        break;\n      }\n    }\n  });\n\n  socket.on("chat:send", (message) => {
    const p = players.get(socket.id);
    if (!p) return;
    const text = String(message || "").replace(/[<>]/g, "").trim().slice(0, 120);
    if (text) io.emit("chat:message", { name: p.name, text, id: socket.id, at: Date.now() });
  });

  socket.on("disconnect", () => {
    players.delete(socket.id);
    profiles.delete(socket.id);\n    shotTimes.delete(socket.id);
    io.emit("player:leave", socket.id);
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [id, p] of players) {
    if (now - p.updatedAt > 15000) {
      players.delete(id);
      io.emit("player:leave", id);
    }
  }
}, 5000);

server.listen(PORT, () => console.log("GTF server listening on " + PORT));