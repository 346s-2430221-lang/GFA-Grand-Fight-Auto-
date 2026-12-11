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
const profiles = new Map();
const shotTimes = new Map();
const weaponRules = { pulse: { cooldown: 420, range: 42, damage: 18 }, burst: { cooldown: 720, range: 55, damage: 12 }, shock: { cooldown: 1100, range: 24, damage: 34 } };
const cleanName = (value) => String(value || "Player").replace(/[<>]/g, "").trim().slice(0, 16) || "Player";
const clamp = (n, min, max) => Math.max(min, Math.min(max, Number(n) || 0));
const dealer = { x: -27, z: 23 };
const gasStation = { x: 27, z: 23 };
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const sendEconomy = (socket, profile) => socket.emit("economy:update", {
  cash: profile.cash, fuel: Math.round(profile.fuel * 10) / 10,
  vehicles: [...profile.vehicles], inventory: profile.inventory.map(item => ({ ...item })),
  hotelStays: profile.hotelStays, mission: profile.mission, job: profile.job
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
  const profile = { cash: 1200, fuel: 100, vehicles: ["starter"], inventory: [], hotelStays: 0, mission: null, job: null, lastFuelAt: Date.now() };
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

  socket.on("city:buy", (itemId) => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    if (!p || !account || distance(p, { x: 21, z: -21 }) > 18) return socket.emit("economy:notice", "GTF MEGA MALL 근처에서만 구매할 수 있습니다.");
    const catalog = {
      snack: { label: "간식", price: 25 },
      drink: { label: "음료", price: 20 },
      outfit: { label: "시티 의상", price: 150 }
    };
    const item = catalog[itemId];
    if (!item) return;
    if (account.cash < item.price) return socket.emit("economy:notice", "보유 금액이 부족합니다.");
    account.cash -= item.price;
    const owned = account.inventory.find(entry => entry.id === itemId);
    if (owned) owned.count += 1;
    else account.inventory.push({ id: itemId, label: item.label, count: 1 });
    sendEconomy(socket, account);
    socket.emit("economy:notice", item.label + " 구매 완료! 소지품에 추가됐습니다.");
  });

  socket.on("hotel:stay", () => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    if (!p || !account || distance(p, { x: -13, z: 21 }) > 18) return socket.emit("economy:notice", "GTF GRAND HOTEL 근처에서 숙박을 신청할 수 있습니다.");
    if (account.cash < 100) return socket.emit("economy:notice", "숙박비 100G가 부족합니다.");
    account.cash -= 100;
    account.hotelStays += 1;
    sendEconomy(socket, account);
    socket.emit("economy:notice", "호텔 숙박 완료! 편안한 휴식을 즐기세요. (100G)");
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


  socket.on("job:start", (jobType) => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    if (!p || !account) return;
    if (distance(p, { x: 0, z: 0 }) > 18) {
      return socket.emit("economy:notice", "시청 앞 직업 안내소에서 신청할 수 있습니다.");
    }
    if (account.job) return socket.emit("economy:notice", "이미 진행 중인 일이 있습니다.");
    const routes = [
      { x: 90, z: 0 }, { x: 0, z: 90 }, { x: -90, z: 42 },
      { x: 84, z: -84 }, { x: -42, z: -90 }
    ];
    const target = routes[Math.floor(Math.random() * routes.length)];
    const jobs = {
      taxi: { title: "택시 운행", reward: 450, description: "승객 목적지까지 이동하세요." },
      delivery: { title: "택배 배송", reward: 320, description: "배송 지점에 물품을 전달하세요." }
    };
    const selected = jobs[jobType];
    if (!selected) return;
    account.job = {
      id: jobType, title: selected.title, reward: selected.reward,
      target, startedAt: Date.now()
    };
    sendEconomy(socket, account);
    socket.emit("economy:notice", selected.title + " 시작! 목적지까지 이동하세요.");
  });

  socket.on("job:complete", () => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    if (!p || !account || !account.job) return;
    if (distance(p, account.job.target) > 13) {
      return socket.emit("economy:notice", "목적지 표시 지점에 도착해야 완료할 수 있습니다.");
    }
    const completed = account.job;
    const reward = completed.reward;
    account.cash += reward;
    account.job = null;
    sendEconomy(socket, account);
    socket.emit("economy:notice", completed.title + " 완료! " + reward + "G를 받았습니다.");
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

  socket.on("combat:shoot", (data = {}) => {
    const shooter = players.get(socket.id);
    if (!shooter || shooter.vehicle || !data || typeof data !== "object") return;
    const rule = weaponRules[data.weapon];
    if (!rule) return;
    const now = Date.now(), previous = shotTimes.get(socket.id) || 0;
    if (now - previous < rule.cooldown) return;
    shotTimes.set(socket.id, now);
    const dx = clamp(data.dx, -1, 1), dz = clamp(data.dz, -1, 1);
    const magnitude = Math.hypot(dx, dz);
    if (magnitude < 0.8) return;
    const direction = { x: dx / magnitude, z: dz / magnitude };
    const shot = { x: shooter.x, y: 1.5, z: shooter.z, dx: direction.x, dz: direction.z, weapon: data.weapon };
    socket.broadcast.emit("combat:shot", shot);
    for (const [id, target] of players) {
      if (id === socket.id || target.vehicle) continue;
      if (target.health <= 0 && now < target.respawnAt) continue;
      const vx = target.x - shooter.x, vz = target.z - shooter.z;
      const along = vx * direction.x + vz * direction.z;
      const perpendicular = Math.abs(vx * direction.z - vz * direction.x);
      if (along > 1.5 && along <= rule.range && perpendicular < 1.7) {
        target.health = Math.max(0, target.health - rule.damage);
        if (target.health === 0) { target.respawnAt = now + 2500; target.health = 100; }
        io.to(id).emit("combat:tag", { shooter: socket.id, target: id });
        socket.emit("combat:tag", { shooter: socket.id, target: id });
        break;
      }
    }
  });

  socket.on("chat:send", (message) => {
    const p = players.get(socket.id);
    if (!p) return;
    const text = String(message || "").replace(/[<>]/g, "").trim().slice(0, 120);
    if (text) io.emit("chat:message", { name: p.name, text, id: socket.id, at: Date.now() });
  });

  socket.on("disconnect", () => {
    players.delete(socket.id);
    profiles.delete(socket.id);
    shotTimes.delete(socket.id);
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