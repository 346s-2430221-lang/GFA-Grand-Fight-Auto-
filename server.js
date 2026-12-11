const express = require("express");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.GTF_DATA_DIR || path.join(__dirname, "data");
const PROFILE_FILE = path.join(DATA_DIR, "profiles.json");
let profileStore = {};
let saveTimer = null;
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(PROFILE_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(PROFILE_FILE, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      profileStore = parsed.profiles && typeof parsed.profiles === "object" ? parsed.profiles : parsed;
  }
} catch (error) { console.error("[storage] Load failed:", error.message); }

const cleanPlayerId = (value) => {
  const id = String(value || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
  return id.length >= 12 ? id : "guest-" + Math.random().toString(36).slice(2, 14);
};
const makeProfile = (saved = {}) => ({
  cash: clamp(saved.cash ?? 1200, 0, 100000000),
  fuel: clamp(saved.fuel ?? 100, 0, 100),
  vehicles: Array.isArray(saved.vehicles) ? [...new Set(saved.vehicles.filter(id => ["starter", "street", "sport"].includes(id)))].slice(0, 20) : ["starter"],
  inventory: Array.isArray(saved.inventory) ? saved.inventory.filter(item => item && ["snack", "drink", "outfit"].includes(item.id)).slice(0, 100).map(item => ({ id: item.id, label: String(item.label || item.id).slice(0, 24), count: clamp(item.count, 0, 999) })) : [],
  hotelStays: clamp(saved.hotelStays ?? 0, 0, 1000000),
  houseOwned: Boolean(saved.houseOwned),
  houseStyle: ["modern", "cozy", "neon"].includes(saved.houseStyle) ? saved.houseStyle : "modern",
  vehicleColor: ["#e24d4d", "#2f91c9", "#9b65d8", "#4eaa83", "#f0c64b", "#f2f2f2", "#222b38"].includes(saved.vehicleColor) ? saved.vehicleColor : "#e24d4d",
  coffeeCount: clamp(saved.coffeeCount ?? 0, 0, 1000000),
  arcadeBest: clamp(saved.arcadeBest ?? 0, 0, 100000),
  arcadePlays: clamp(saved.arcadePlays ?? 0, 0, 1000000),
  mission: saved.mission && typeof saved.mission === "object" ? saved.mission : null,
  job: saved.job && typeof saved.job === "object" ? saved.job : null,
  friends: Array.isArray(saved.friends) ? [...new Set(saved.friends.filter(id => typeof id === "string" && id.length >= 12 && id.length <= 64))].slice(0, 100) : [],
  friendRequests: Array.isArray(saved.friendRequests) ? [...new Set(saved.friendRequests.filter(id => typeof id === "string" && id.length >= 12 && id.length <= 64))].slice(0, 100) : [],
  playerName: cleanName(saved.playerName || "Player"),
  lastFuelAt: Date.now()
});
const scheduleProfileSave = () => {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const temp = PROFILE_FILE + ".tmp";
      fs.writeFileSync(temp, JSON.stringify({ version: 1, profiles: profileStore }));
      fs.renameSync(temp, PROFILE_FILE);
    } catch (error) { console.error("[storage] Save failed:", error.message); }
  }, 400);
  if (saveTimer.unref) saveTimer.unref();
};

app.get("/", (_req, res) => res.json({
  service: "GTF multiplayer server", status: "online",
  players: io.engine.clientsCount,
  profileStorage: process.env.GTF_DATA_DIR ? "configured" : "local-default"
}));
app.get("/health", (_req, res) => res.json({ ok: true, service: "gtf", players: io.engine.clientsCount }));

const players = new Map();
const profiles = new Map();
const profileIds = new Map();
const lastProfileSave = new Map();
const shotTimes = new Map();
const parties = new Map();
const socketParty = new Map();
const pendingPartyInvites = new Map();
const lastPartyBroadcast = new Map();
const PARTY_LIMIT = 4;
const partyId = () => "P-" + Math.random().toString(36).slice(2, 8).toUpperCase();
const partyPayload = (party) => ({
  id: party.id, leaderId: party.leader,
  members: [...party.members].map(id => {
    const p = players.get(id);
    return p ? { id, name: p.name, x: p.x, z: p.z, leader: id === party.leader } : null;
  }).filter(Boolean)
});
const broadcastParty = (party) => {
  if (!party) return;
  const payload = partyPayload(party);
  for (const id of party.members) io.to(id).emit("party:update", payload);
};
const leaveParty = (socketId) => {
  const id = socketParty.get(socketId);
  if (!id) return;
  const party = parties.get(id);
  socketParty.delete(socketId);
  if (!party) return;
  party.members.delete(socketId);
  if (!party.members.size) {
    parties.delete(id);
    lastPartyBroadcast.delete(id);
    return;
  }
  if (party.leader === socketId) party.leader = party.members.values().next().value;
  broadcastParty(party);
};
const weaponRules = { pulse: { cooldown: 420, range: 42, damage: 18 }, burst: { cooldown: 720, range: 55, damage: 12 }, shock: { cooldown: 1100, range: 24, damage: 34 }, prism: { cooldown: 900, range: 32, damage: 10 }, nova: { cooldown: 1400, range: 18, damage: 20 } };
const cleanName = (value) => String(value || "Player").replace(/[<>]/g, "").trim().slice(0, 16) || "Player";
const clamp = (n, min, max) => Math.max(min, Math.min(max, Number(n) || 0));
const dealer = { x: -27, z: 23 };
const gasStation = { x: 27, z: 23 };
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const sendEconomy = (socket, profile) => socket.emit("economy:update", {
  cash: profile.cash, fuel: Math.round(profile.fuel * 10) / 10,
  vehicles: [...profile.vehicles], vehicleColor: profile.vehicleColor, houseOwned: profile.houseOwned, houseStyle: profile.houseStyle, inventory: profile.inventory.map(item => ({ ...item })),
  hotelStays: profile.hotelStays, coffeeCount: profile.coffeeCount, arcadeBest: profile.arcadeBest, arcadePlays: profile.arcadePlays, mission: profile.mission, job: profile.job
});
const persistSocketProfile = (socketId) => {
  const clientId = profileIds.get(socketId), profile = profiles.get(socketId);
  if (!clientId || !profile) return;
  profileStore[clientId] = {
    cash: profile.cash, fuel: profile.fuel, vehicles: profile.vehicles,
    vehicleColor: profile.vehicleColor, houseOwned: profile.houseOwned, houseStyle: profile.houseStyle,
    inventory: profile.inventory, hotelStays: profile.hotelStays,
    coffeeCount: profile.coffeeCount, arcadeBest: profile.arcadeBest, arcadePlays: profile.arcadePlays,
    mission: profile.mission, job: profile.job,
    friends: profile.friends, friendRequests: profile.friendRequests,
    playerName: profile.playerName
  };
  scheduleProfileSave();
};

io.on("connection", (socket) => {
  const player = {
    id: socket.id,
    name: "Player",
    x: 0, y: 0, z: 0,
    heading: 0,
    color: ["#42d9ff", "#ffb84d", "#a78bfa", "#72e0a1"][Math.floor(Math.random() * 4)],
    appearance: { skin: "#e6b995", shirt: "#42d9ff", hair: "#172638", pants: "#25364a" },
    vehicle: false,
    updatedAt: Date.now()
  };
  const clientId = cleanPlayerId(socket.handshake.auth && socket.handshake.auth.playerId);
  const profile = makeProfile(profileStore[clientId]);
  profileIds.set(socket.id, clientId);
  lastProfileSave.set(socket.id, Date.now());
  players.set(socket.id, player);
  profiles.set(socket.id, profile);
  profileStore[clientId] = { ...(profileStore[clientId] || {}), friends: profile.friends, friendRequests: profile.friendRequests, playerName: profile.playerName };
  persistSocketProfile(socket.id);
  socket.emit("world:init", Array.from(players.values()));
  socket.emit("friend:self", { code: clientId });
  socket.emit("friend:list", profile.friends.map(id => ({ id, name: profileStore[id]?.playerName || "Player", online: [...profileIds.entries()].some(([sid, pid]) => pid === id && players.has(sid)) })));
  for (const requesterId of profile.friendRequests) {
    socket.emit("friend:requestReceived", { id: requesterId, name: profileStore[requesterId]?.playerName || "Player" });
  }
  sendEconomy(socket, profile);
  socket.broadcast.emit("player:join", player);

  socket.on("player:update", (data = {}) => {
    const p = players.get(socket.id);
    const account = profiles.get(socket.id);
    if (!p || !account || !data || typeof data !== "object") return;
    const oldPosition = { x: p.x, z: p.z };
    p.name = cleanName(data.name || p.name);
    if (account.playerName !== p.name) { account.playerName = p.name; persistSocketProfile(socket.id); }
    p.x = clamp(data.x, -480, 480);
    p.y = clamp(data.y, -2, 20);
    p.z = clamp(data.z, -480, 480);
    p.heading = clamp(data.heading, -1000, 1000);
    p.vehicle = Boolean(data.vehicle);
    p.emote = ["wave", "dance", "sit"].includes(data.emote) ? data.emote : null;
    const look = data.appearance && typeof data.appearance === "object" ? data.appearance : {};
    const palette = {
      skin: ["#e6b995", "#f2cfad", "#bd8968", "#80563f"],
      shirt: ["#42d9ff", "#ff8b62", "#a78bfa", "#72e0a1", "#f2c14e", "#f18ab6"],
      hair: ["#172638", "#68452f", "#d7b56d", "#6b83d9", "#d66a91"],
      pants: ["#25364a", "#30343b", "#526b55", "#6d527d"]
    };
    for (const [key, choices] of Object.entries(palette)) {
      const value = typeof look[key] === "string" ? look[key].toLowerCase() : "";
      if (choices.includes(value)) p.appearance[key] = value;
    }
    p.updatedAt = Date.now();
    const fuelBeforeUpdate = account.fuel;
    if (p.vehicle) {
      const travelled = distance(oldPosition, p);
      account.fuel = Math.max(0, account.fuel - travelled * 0.006);
    }
    account.lastFuelAt = p.updatedAt;
    if (p.updatedAt - (lastProfileSave.get(socket.id) || 0) > 15000) {
      lastProfileSave.set(socket.id, p.updatedAt);
      persistSocketProfile(socket.id);
    }
    socket.broadcast.emit("player:update", p);
    const partyIdForPlayer = socketParty.get(socket.id);
    if (partyIdForPlayer) {
      const party = parties.get(partyIdForPlayer), now = Date.now();
      if (party && now - (lastPartyBroadcast.get(partyIdForPlayer) || 0) >= 250) {
        lastPartyBroadcast.set(partyIdForPlayer, now);
        broadcastParty(party);
      }
    }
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
    persistSocketProfile(socket.id);
    sendEconomy(socket, account);
    socket.emit("economy:notice", item.label + " 구매 완료! 소지품에 추가됐습니다.");
  });

  socket.on("city:activity", (data = {}) => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    if (!p || !account || !data || typeof data !== "object") return;
    if (data.type === "coffee") {
      if (distance(p, { x: 63, z: -21 }) > 20) return socket.emit("economy:notice", "GTF CITY CAFE 안에서만 커피 기록을 남길 수 있습니다.");
      account.coffeeCount = Math.min(1000000, account.coffeeCount + 1);
      persistSocketProfile(socket.id);
      sendEconomy(socket, account);
      socket.emit("economy:notice", "커피를 즐겼습니다! 카페 이용 기록이 저장됐어요. ☕");
      return;
    }
    if (data.type === "arcade") {
      if (distance(p, { x: 63, z: 63 }) > 22) return socket.emit("economy:notice", "GTF ARCADE 근처에서만 점수를 저장할 수 있습니다.");
      const now = Date.now();
      if (socket.data.lastArcadeSaveAt && now - socket.data.lastArcadeSaveAt < 12000) return socket.emit("economy:notice", "아케이드 기록 저장 대기 중입니다.");
      socket.data.lastArcadeSaveAt = now;
      const score = clamp(data.score, 0, 5000);
      account.arcadePlays = Math.min(1000000, account.arcadePlays + 1);
      account.arcadeBest = Math.max(account.arcadeBest, score);
      persistSocketProfile(socket.id);
      sendEconomy(socket, account);
      socket.emit("economy:notice", "아케이드 기록 저장 완료! 최고 점수: " + account.arcadeBest + "점");
    }
  });

  socket.on("vehicle:paint", (color) => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    const palette = ["#e24d4d", "#2f91c9", "#9b65d8", "#4eaa83", "#f0c64b", "#f2f2f2", "#222b38"];
    if (!p || !account || distance(p, { x: 13, z: 21 }) > 24) return socket.emit("economy:notice", "GTF PARKING 근처에서만 차량 색상을 바꿀 수 있습니다.");
    if (!palette.includes(color)) return;
    if (account.cash < 50) return socket.emit("economy:notice", "도색 비용은 50G입니다.");
    account.cash -= 50; account.vehicleColor = color;
    persistSocketProfile(socket.id); sendEconomy(socket, account);
    socket.emit("economy:notice", "차량 도색 완료! 🚘");
  });

  socket.on("house:buy", () => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    if (!p || !account || distance(p, { x: 21, z: 63 }) > 22) return socket.emit("economy:notice", "시청 부동산 창구 근처에서만 집을 구매할 수 있습니다.");
    if (account.houseOwned) return socket.emit("economy:notice", "이미 개인 주택을 소유하고 있습니다.");
    const price = 900;
    if (account.cash < price) return socket.emit("economy:notice", "집 구매에는 900G가 필요합니다.");
    account.cash -= price; account.houseOwned = true; account.houseStyle = "modern";
    persistSocketProfile(socket.id); sendEconomy(socket, account);
    socket.emit("economy:notice", "축하합니다! 개인 주택을 구매했습니다. 🏠");
  });
  socket.on("house:decorate", (style) => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    if (!p || !account || !account.houseOwned) return socket.emit("economy:notice", "먼저 개인 주택을 구매하세요.");
    if (distance(p, { x: 105, z: 21 }) > 24) return socket.emit("economy:notice", "집 근처에서만 인테리어를 변경할 수 있습니다.");
    if (!["modern", "cozy", "neon"].includes(style)) return;
    if (account.cash < 100) return socket.emit("economy:notice", "인테리어 변경에는 100G가 필요합니다.");
    account.cash -= 100; account.houseStyle = style;
    persistSocketProfile(socket.id); sendEconomy(socket, account);
    socket.emit("economy:notice", "집 인테리어를 변경했습니다!");
  });

  socket.on("hotel:stay", () => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    if (!p || !account || distance(p, { x: -13, z: 21 }) > 18) return socket.emit("economy:notice", "GTF GRAND HOTEL 근처에서 숙박을 신청할 수 있습니다.");
    if (account.cash < 100) return socket.emit("economy:notice", "숙박비 100G가 부족합니다.");
    account.cash -= 100;
    account.hotelStays += 1;
    persistSocketProfile(socket.id);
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
    persistSocketProfile(socket.id);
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
    persistSocketProfile(socket.id);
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
    persistSocketProfile(socket.id);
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
    persistSocketProfile(socket.id);
    sendEconomy(socket, account);
    socket.emit("economy:notice", completed.title + " 완료! " + reward + "G를 받았습니다.");
  });

  socket.on("mission:start", () => {
    const p = players.get(socket.id), account = profiles.get(socket.id);
    if (!p || !account) return;
    if (account.mission) return socket.emit("economy:notice", "진행 중인 임무가 있습니다.");
    account.mission = { id: "city-tour", title: "시티 투어", target: { x: 90, z: 0 }, reward: 350 };
    persistSocketProfile(socket.id);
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
    persistSocketProfile(socket.id);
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

  socket.on("friend:list", () => {
    const account = profiles.get(socket.id);
    if (!account) return;
    const list = account.friends.map(id => ({
      id, name: profileStore[id]?.playerName || "Player",
      online: [...profileIds.entries()].some(([sid, pid]) => pid === id && players.has(sid))
    }));
    socket.emit("friend:list", list);
  });

  socket.on("friend:request", (rawId) => {
    const fromId = profileIds.get(socket.id), account = profiles.get(socket.id);
    const targetId = String(rawId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
    if (!account || targetId.length < 12 || targetId.length > 64 || targetId === fromId)
      return socket.emit("economy:notice", "친구 코드를 다시 확인해 주세요.");
    if (account.friends.includes(targetId)) return socket.emit("economy:notice", "이미 친구로 등록되어 있습니다.");
    const targetSocketId = [...profileIds.entries()].find(([, id]) => id === targetId)?.[0];
    const targetProfile = targetSocketId ? profiles.get(targetSocketId) : null;
    const targetSaved = profileStore[targetId];
    if (!targetProfile && !targetSaved) return socket.emit("economy:notice", "등록된 친구 코드를 찾을 수 없습니다.");
    const requests = targetProfile ? targetProfile.friendRequests : (targetSaved.friendRequests || []);
    if (requests.includes(fromId)) return socket.emit("economy:notice", "이미 친구 요청을 보냈습니다.");
    requests.push(fromId);
    if (targetProfile) persistSocketProfile(targetSocketId);
    else { targetSaved.friendRequests = requests; scheduleProfileSave(); }
    const sender = players.get(socket.id);
    if (targetSocketId) io.to(targetSocketId).emit("friend:requestReceived", { id: fromId, name: sender?.name || "Player" });
    socket.emit("economy:notice", targetSocketId ? "친구 요청을 보냈습니다." : "친구가 접속하면 요청이 전달됩니다.");
  });

  socket.on("friend:accept", (rawId) => {
    const myId = profileIds.get(socket.id), account = profiles.get(socket.id);
    const requesterId = String(rawId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
    if (!account || !account.friendRequests.includes(requesterId) || requesterId.length < 12) return;
    account.friendRequests = account.friendRequests.filter(id => id !== requesterId);
    if (!account.friends.includes(requesterId)) account.friends.push(requesterId);
    const requesterSocketId = [...profileIds.entries()].find(([, id]) => id === requesterId)?.[0];
    const requesterProfile = requesterSocketId ? profiles.get(requesterSocketId) : null;
    if (requesterProfile) {
      requesterProfile.friendRequests = requesterProfile.friendRequests.filter(id => id !== myId);
      if (!requesterProfile.friends.includes(myId)) requesterProfile.friends.push(myId);
      persistSocketProfile(requesterSocketId);
      io.to(requesterSocketId).emit("friend:accepted", { id: myId, name: players.get(socket.id)?.name || "Player" });
    } else if (profileStore[requesterId]) {
      const saved = profileStore[requesterId];
      saved.friendRequests = (saved.friendRequests || []).filter(id => id !== myId);
      saved.friends = [...new Set([...(saved.friends || []), myId])];
      scheduleProfileSave();
    }
    persistSocketProfile(socket.id);
    socket.emit("economy:notice", "친구가 추가되었습니다!");
    socket.emit("friend:list", account.friends.map(id => ({ id, name: profileStore[id]?.playerName || "Player", online: [...profileIds.entries()].some(([sid, pid]) => pid === id && players.has(sid)) })));
  });

  socket.on("friend:invite", (rawId) => {
    const myId = profileIds.get(socket.id), account = profiles.get(socket.id);
    const friendId = String(rawId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
    if (!account || !account.friends.includes(friendId)) return socket.emit("economy:notice", "친구 목록에서 선택해 주세요.");
    const targetSocketId = [...profileIds.entries()].find(([, id]) => id === friendId)?.[0];
    if (!targetSocketId) return socket.emit("economy:notice", "친구가 현재 오프라인입니다.");
    io.to(targetSocketId).emit("friend:inviteReceived", { id: myId, name: players.get(socket.id)?.name || "Player" });
    socket.emit("economy:notice", "친구에게 현재 서버 초대를 보냈습니다.");
  });

  socket.on("friend:inviteAccept", (rawId) => {
    const friendId = String(rawId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
    const targetSocketId = [...profileIds.entries()].find(([, id]) => id === friendId)?.[0];
    if (targetSocketId) io.to(targetSocketId).emit("friend:inviteAccepted", { name: players.get(socket.id)?.name || "친구" });
    socket.emit("economy:notice", "이미 같은 서버에 있어요. 친구와 함께 도시를 탐험하세요!");
  });

  socket.on("party:create", () => {
    if (socketParty.has(socket.id)) return socket.emit("economy:notice", "이미 파티에 가입되어 있습니다.");
    const party = { id: partyId(), leader: socket.id, members: new Set([socket.id]), createdAt: Date.now() };
    parties.set(party.id, party);
    socketParty.set(socket.id, party.id);
    broadcastParty(party);
    socket.emit("economy:notice", "파티를 만들었습니다! 친구를 초대해 보세요.");
  });

  socket.on("party:invite", (rawFriendId) => {
    const partyIdForPlayer = socketParty.get(socket.id), party = parties.get(partyIdForPlayer);
    const friendId = String(rawFriendId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
    const account = profiles.get(socket.id);
    if (!party || party.leader !== socket.id) return socket.emit("economy:notice", "파티장만 친구를 초대할 수 있습니다.");
    if (party.members.size >= PARTY_LIMIT) return socket.emit("economy:notice", "파티는 최대 4명까지 가능합니다.");
    if (!account?.friends.includes(friendId)) return socket.emit("economy:notice", "친구 목록에 있는 사람만 초대할 수 있습니다.");
    const targetSocketId = [...profileIds.entries()].find(([, id]) => id === friendId)?.[0];
    if (!targetSocketId || !players.has(targetSocketId)) return socket.emit("economy:notice", "친구가 현재 오프라인입니다.");
    if (socketParty.has(targetSocketId)) return socket.emit("economy:notice", "친구가 이미 다른 파티에 있습니다.");
    pendingPartyInvites.set(targetSocketId, { partyId: party.id, from: socket.id, expiresAt: Date.now() + 60000 });
    io.to(targetSocketId).emit("party:inviteReceived", { partyId: party.id, from: socket.id, name: players.get(socket.id)?.name || "파티장" });
    socket.emit("economy:notice", "친구에게 파티 초대를 보냈습니다.");
  });

  socket.on("party:accept", (rawPartyId) => {
    const invite = pendingPartyInvites.get(socket.id);
    const party = parties.get(String(rawPartyId || ""));
    if (!invite || invite.partyId !== rawPartyId || invite.expiresAt < Date.now() || !party) {
      pendingPartyInvites.delete(socket.id);
      return socket.emit("economy:notice", "파티 초대가 만료되었거나 취소되었습니다.");
    }
    if (socketParty.has(socket.id)) return socket.emit("economy:notice", "먼저 현재 파티에서 나가 주세요.");
    if (party.members.size >= PARTY_LIMIT) return socket.emit("economy:notice", "파티 인원이 가득 찼습니다.");
    pendingPartyInvites.delete(socket.id);
    party.members.add(socket.id);
    socketParty.set(socket.id, party.id);
    broadcastParty(party);
    io.to(invite.from).emit("economy:notice", (players.get(socket.id)?.name || "친구") + "님이 파티에 참가했습니다.");
  });

  socket.on("party:leave", () => {
    leaveParty(socket.id);
    socket.emit("party:update", null);
    socket.emit("economy:notice", "파티에서 나왔습니다.");
  });

  socket.on("party:chat", (rawMessage) => {
    const id = socketParty.get(socket.id), party = parties.get(id), player = players.get(socket.id);
    if (!party || !player) return;
    const message = String(rawMessage || "").replace(/[<>]/g, "").trim().slice(0, 120);
    if (!message) return;
    const payload = { name: player.name, text: message, at: Date.now() };
    for (const memberId of party.members) io.to(memberId).emit("party:chat", payload);
  });

  socket.on("chat:send", (message) => {
    const p = players.get(socket.id);
    if (!p) return;
    const text = String(message || "").replace(/[<>]/g, "").trim().slice(0, 120);
    if (text) io.emit("chat:message", { name: p.name, text, id: socket.id, at: Date.now() });
  });

  socket.on("disconnect", () => {
    leaveParty(socket.id);
    pendingPartyInvites.delete(socket.id);
    for (const [targetId, invite] of pendingPartyInvites) if (invite.from === socket.id) pendingPartyInvites.delete(targetId);
    persistSocketProfile(socket.id);
    players.delete(socket.id);
    profiles.delete(socket.id);
    profileIds.delete(socket.id);
    lastProfileSave.delete(socket.id);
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

const shutdown = () => {
  for (const socketId of profiles.keys()) persistSocketProfile(socketId);
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const temp = PROFILE_FILE + ".tmp";
    fs.writeFileSync(temp, JSON.stringify({ version: 1, profiles: profileStore }));
    fs.renameSync(temp, PROFILE_FILE);
  } catch (error) { console.error("[storage] Shutdown save failed:", error.message); }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
server.listen(PORT, "0.0.0.0", () => console.log("GTF server listening on " + PORT));