import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server } from "socket.io";
import type { Socket } from "socket.io";
import type {
  ClientToServerEvents,
  GameType,
  JoinResponse,
  Phase,
  PlayerReportNotice,
  PlayerView,
  NewGameSettings,
  RajaPhase,
  RajaRole,
  RajaRoundResult,
  ReportReason,
  RoomState,
  ServerToClientEvents,
  Stroke,
} from "./types.js";
import { isMovieGuessCorrect, normalizeMovieName } from "./guess.js";

interface Player extends PlayerView {
  resumeToken: string;
  reconnectTimer?: NodeJS.Timeout;
}

interface Room {
  code: string;
  gameType: GameType;
  players: Player[];
  pendingJoins: Map<string, PendingJoin>;
  reportedPairs: Set<string>;
  queue: Player[];
  strokes: Stroke[];
  usedMovies: Set<string>;
  phase: Phase;
  round: number;
  rounds: number;
  drawSeconds: number;
  maxPlayers: number;
  rajaPhase: RajaPhase;
  rajaRoles: Map<string, RajaRole>;
  rajaId?: string;
  mantriId?: string;
  rajaRevealed: boolean;
  mantriRevealed: boolean;
  rajaResult?: RajaRoundResult;
  localTestMode: boolean;
  word: string;
  ends: number;
  timer?: NodeJS.Timeout;
  drawer?: Player;
  choices: string[];
}

type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents>;

interface PendingJoin {
  id: string;
  name: string;
  resumeToken: string;
  room: Room;
  socket: GameSocket;
  reply: (response: JoinResponse) => void;
  timer?: NodeJS.Timeout;
  resolve: (allow: boolean, error?: string) => void;
}

const app = express();
const http = createServer(app);
const PLAYER_RECONNECT_GRACE_MS = 30 * 60 * 1000;
const SOCKET_STATE_RECOVERY_MS = 5 * 60 * 1000;
const io = new Server<ClientToServerEvents, ServerToClientEvents>(http, {
  maxHttpBufferSize: 1e4,
  pingTimeout: 120_000,
  connectionStateRecovery: {
    maxDisconnectionDuration: SOCKET_STATE_RECOVERY_MS,
    skipMiddlewares: true,
  },
});
const movies = [...new Set(JSON.parse(readFileSync(
  fileURLToPath(new URL("../movies.json", import.meta.url)),
  "utf8",
)) as string[])];
const clientDirectory = fileURLToPath(new URL("./client", import.meta.url));

app.use(express.static(clientDirectory));
app.get("*", (_request, response) => {
  response.sendFile(fileURLToPath(new URL("./client/index.html", import.meta.url)));
});

const rooms = new Map<string, Room>();
const PICK_SECONDS = 15;
const JOIN_APPROVAL_TIMEOUT_MS = 60_000;
const DEFAULT_SETTINGS: NewGameSettings = { drawSeconds: 120, maxPlayers: 8, rounds: 3 };
const LOCAL_TEST_MOVIES = ["Titanic", "The Lion King", "Jurassic Park"];
const REPORT_REASONS = new Set<ReportReason>(["inappropriate_name", "harassment", "spam", "other"]);
const mask = (word: string): string => word.replace(/[a-z0-9]/gi, "_");
function isLocalhostOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const hostname = new URL(origin).hostname.replace(/^\[|\]$/g, "");
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  } catch {
    return false;
  }
}

function isLocalhostRequest(origin: string | undefined, host: string | undefined): boolean {
  return isLocalhostOrigin(origin ?? (host ? `http://${host}` : undefined));
}

const say = (to: string, text: string, type = ""): void => {
  io.to(to).emit("chat", { text, type });
};

function snapshot(room: Room): RoomState {
  return {
    gameType: room.gameType,
    ...(room.gameType === "raja" ? {
      raja: {
        phase: room.rajaPhase,
        round: room.round,
        rajaId: room.rajaRevealed ? room.rajaId : undefined,
        mantriId: room.mantriRevealed ? room.mantriId : undefined,
        result: room.rajaResult,
      },
    } : {}),
    players: room.players.map(({ id, name, score, guessed, connected }) =>
      ({ id, name, score, guessed, connected })),
    host: room.players[0]?.id,
    drawer: room.drawer?.id,
    phase: room.phase,
    round: room.round,
    rounds: room.rounds,
    drawSeconds: room.drawSeconds,
    maxPlayers: room.maxPlayers,
    ends: Math.max(0, Math.ceil((room.ends - Date.now()) / 1000)),
    mask: room.word ? mask(room.word) : "",
  };
}

function update(room: Room): void {
  io.to(room.code).emit("state", snapshot(room));
}

function updateRajaRoom(room: Room): RoomState {
  const state = snapshot(room);
  for (const player of room.players) {
    io.to(player.id).emit("state", state);
  }
  return state;
}

function finishGame(room: Room, reason = "All rounds complete."): void {
  room.phase = "lobby";
  room.drawer = undefined;
  room.word = "";
  clearTimeout(room.timer);
  const standings = room.players
    .map(({ name, score }) => ({ name, score }))
    .sort((a, b) => b.score - a.score);
  const winner = standings[0];
  if (winner) say(room.code, `${reason} ${winner.name} wins with ${winner.score} points.`, "good");
  update(room);
  io.to(room.code).emit("gameOver", { reason, standings });
}

function timer(room: Room, seconds: number, callback: () => void): void {
  clearTimeout(room.timer);
  room.ends = Date.now() + seconds * 1000;
  room.timer = setTimeout(callback, seconds * 1000);
}

function nextTurn(room: Room): void {
  if (!room.queue.length) {
    if (room.round >= room.rounds) {
      finishGame(room);
      return;
    }
    room.round += 1;
    room.queue = [...room.players];
  }

  let availableMovies = (room.localTestMode ? LOCAL_TEST_MOVIES : movies)
    .filter(movie => !room.usedMovies.has(movie));
  if (!availableMovies.length) {
    if (room.localTestMode) {
      LOCAL_TEST_MOVIES.forEach(movie => room.usedMovies.delete(movie));
      availableMovies = [...LOCAL_TEST_MOVIES];
    } else {
      finishGame(room, "No unused movie titles remain.");
      return;
    }
  }

  room.drawer = room.queue.shift();
  if (!room.drawer) return;
  room.phase = "pick";
  room.word = "";
  room.strokes = [];
  room.players.forEach(player => { player.guessed = false; });
  room.choices = [...availableMovies].sort(() => Math.random() - 0.5).slice(0, 3);
  io.to(room.code).emit("clear");
  timer(room, PICK_SECONDS, () => choose(room, room.choices[0]));
  update(room);
  io.to(room.drawer.id).emit("choices", room.choices);
}

function startRajaRound(room: Room): void {
  if (room.players.length !== 4) return;
  const roles: RajaRole[] = ["Raja", "Mantri", "Chor", "Sipahi"];
  for (let index = roles.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [roles[index], roles[swapIndex]] = [roles[swapIndex], roles[index]];
  }

  room.round += 1;
  room.rajaRoles = new Map(room.players.map((player, index) => [player.id, roles[index]]));
  room.rajaId = room.players.find(player => room.rajaRoles.get(player.id) === "Raja")?.id;
  room.mantriId = room.players.find(player => room.rajaRoles.get(player.id) === "Mantri")?.id;
  room.rajaRevealed = false;
  room.mantriRevealed = false;
  room.rajaResult = undefined;
  room.rajaPhase = "guessing";
  for (const player of room.players) {
    const role = room.rajaRoles.get(player.id);
    if (role) io.to(player.id).emit("yourRajaRole", role);
  }
  update(room);
}

function finishRajaGame(room: Room): void {
  room.rajaPhase = "finished";
  const standings = room.players
    .map(({ name, score }) => ({ name, score }))
    .sort((a, b) => b.score - a.score);
  update(room);
  io.to(room.code).emit("gameOver", { reason: "All rounds complete.", standings });
}

function choose(room: Room, word: string | undefined): void {
  if (room.phase !== "pick" || !word || room.usedMovies.has(word)) return;
  room.usedMovies.add(word);
  room.word = word;
  room.phase = "draw";
  timer(room, room.drawSeconds, () => endTurn(room));
  update(room);
  if (room.drawer) io.to(room.drawer.id).emit("word", word);
}

function endTurn(room: Room): void {
  if (room.phase !== "draw" && room.phase !== "pick") return;
  say(room.code, `The film was ${room.word || "not chosen"}.`, "good");
  room.phase = "break";
  timer(room, 4, () => nextTurn(room));
  update(room);
}

const allGuessed = (room: Room): boolean =>
  room.players.every(player => player === room.drawer || player.guessed);

io.on("connection", (socket: GameSocket) => {
  let room: Room | undefined;
  let me: Player | undefined;
  let pendingJoin: PendingJoin | undefined;

  function sendPrivateState(targetRoom: Room, player: Player): void {
    if (targetRoom.gameType === "raja" && targetRoom.rajaPhase === "guessing") {
      const role = targetRoom.rajaRoles.get(player.id);
      if (role) io.to(player.id).emit("yourRajaRole", role);
      return;
    }
    if (targetRoom.gameType !== "movies" || targetRoom.drawer !== player) return;
    if (targetRoom.phase === "pick") io.to(player.id).emit("choices", targetRoom.choices);
    if (targetRoom.phase === "draw") io.to(player.id).emit("word", targetRoom.word);
  }

  function changePlayerId(targetRoom: Room, player: Player, nextId: string): void {
    const oldId = player.id;
    if (oldId === nextId) return;
    const role = targetRoom.rajaRoles.get(oldId);
    if (role) {
      targetRoom.rajaRoles.delete(oldId);
      targetRoom.rajaRoles.set(nextId, role);
    }
    if (targetRoom.rajaId === oldId) targetRoom.rajaId = nextId;
    if (targetRoom.mantriId === oldId) targetRoom.mantriId = nextId;
    if (targetRoom.rajaResult) {
      if (targetRoom.rajaResult.chorGuessId === oldId) targetRoom.rajaResult.chorGuessId = nextId;
      if (targetRoom.rajaResult.sipahiGuessId === oldId) targetRoom.rajaResult.sipahiGuessId = nextId;
      for (const reveal of targetRoom.rajaResult.roles) {
        if (reveal.playerId === oldId) reveal.playerId = nextId;
      }
    }
    player.id = nextId;
    io.sockets.sockets.get(oldId)?.disconnect(true);
  }

  function admitPlayer(
    targetRoom: Room,
    name: string,
    resumeToken: string,
    reply: (response: JoinResponse) => void,
  ): void {
    room = targetRoom;
    const usedNames = new Set(room.players.map(player => player.name.toLowerCase()));
    let uniqueName = name;
    let suffix = 2;
    while (usedNames.has(uniqueName.toLowerCase())) {
      const ending = ` ${suffix}`;
      uniqueName = `${name.slice(0, 16 - ending.length)}${ending}`;
      suffix += 1;
    }
    me = { id: socket.id, name: uniqueName, score: 0, guessed: false, connected: true, resumeToken };
    room.players.push(me);
    if (room.phase !== "lobby") room.queue.push(me);
    socket.join(room.code);
    reply({
      code: room.code,
      playerId: me.id,
      resumeToken: me.resumeToken,
      strokes: room.strokes,
      state: snapshot(room),
    });
    say(room.code, `${uniqueName} joined.`);
    update(room);
  }

  function removePendingJoin(pending: PendingJoin): boolean {
    if (pendingJoin !== pending) return false;
    clearTimeout(pending.timer);
    pending.room.pendingJoins.delete(pending.id);
    pendingJoin = undefined;
    const leader = pending.room.players[0];
    if (leader) io.to(leader.id).emit("joinRequestClosed", pending.id);
    return true;
  }

  function removePlayerFromRoom(targetRoom: Room, player: Player): void {
    if (!targetRoom.players.includes(player)) return;
    clearTimeout(player.reconnectTimer);
    player.reconnectTimer = undefined;
    const wasLeader = targetRoom.players[0] === player;
    targetRoom.players = targetRoom.players.filter(existing => existing !== player);
    targetRoom.queue = targetRoom.queue.filter(existing => existing !== player);
    if (!targetRoom.players.length) {
      clearTimeout(targetRoom.timer);
      for (const pending of [...targetRoom.pendingJoins.values()]) {
        pending.resolve(false, "The room ended before your request was approved.");
      }
      rooms.delete(targetRoom.code);
      return;
    }
    if (wasLeader) {
      const nextLeader = targetRoom.players[0];
      if (nextLeader) {
        for (const pending of targetRoom.pendingJoins.values()) {
          io.to(nextLeader.id).emit("joinRequest", {
            requestId: pending.id,
            playerName: pending.name,
          });
        }
      }
    }
    say(targetRoom.code, `${player.name} left.`);
    if (targetRoom.gameType === "raja" &&
      targetRoom.rajaPhase !== "lobby" && targetRoom.rajaPhase !== "finished") {
      targetRoom.rajaPhase = "lobby";
      targetRoom.round = 0;
      targetRoom.rajaRoles.clear();
      targetRoom.rajaId = undefined;
      targetRoom.mantriId = undefined;
      targetRoom.rajaRevealed = false;
      targetRoom.mantriRevealed = false;
      targetRoom.rajaResult = undefined;
      targetRoom.players.forEach(existing => { existing.score = 0; });
      say(targetRoom.code, "A player left, so the chits have been returned. Four players are needed to start again.");
    } else if (targetRoom.phase !== "lobby" && targetRoom.players.length < 2) {
      clearTimeout(targetRoom.timer);
      targetRoom.phase = "lobby";
      targetRoom.drawer = undefined;
      targetRoom.word = "";
    } else if (targetRoom.phase !== "lobby" && targetRoom.phase !== "break" &&
      (targetRoom.drawer === player || (targetRoom.phase === "draw" && allGuessed(targetRoom)))) {
      endTurn(targetRoom);
      return;
    }
    update(targetRoom);
  }

  if (socket.recovered) {
    const roomCode = [...socket.rooms].find(code => rooms.has(code));
    const recoveredRoom = roomCode ? rooms.get(roomCode) : undefined;
    const recoveredPlayer = recoveredRoom?.players.find(player => player.id === socket.id);
    if (recoveredRoom && recoveredPlayer) {
      room = recoveredRoom;
      me = recoveredPlayer;
      clearTimeout(me.reconnectTimer);
      me.reconnectTimer = undefined;
      me.connected = true;
      say(room.code, `${me.name} reconnected.`);
      update(room);
    }
  }

  socket.on("join", (data, reply) => {
    if (typeof reply !== "function") return;
    if (room && me) {
      if (data?.resumeToken !== me.resumeToken) {
        reply({ error: "This connection is already assigned to a player." });
        return;
      }
      clearTimeout(me.reconnectTimer);
      me.reconnectTimer = undefined;
      me.connected = true;
      sendPrivateState(room, me);
      update(room);
      reply({
        code: room.code,
        playerId: me.id,
        resumeToken: me.resumeToken,
        strokes: room.strokes,
        state: snapshot(room),
      });
      return;
    }
    if (pendingJoin) return;
    const rawName = String(data?.name ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
    const name = rawName.slice(0, 16) || "Guest";
    const code = String(data?.code ?? "").trim().toUpperCase();
    const suppliedResumeToken = typeof data?.resumeToken === "string" &&
      data.resumeToken.length >= 16 && data.resumeToken.length <= 100
      ? data.resumeToken
      : undefined;
    const resumeToken = suppliedResumeToken ?? randomUUID();
    if (!code) {
      if (data?.resume) {
        reply({ error: "The previous room session could not be restored." });
        return;
      }
      const gameType = data?.gameType ?? "movies";
      if (gameType !== "movies" && gameType !== "raja") {
        reply({ error: "Choose a valid game." });
        return;
      }
      const requested = data?.settings;
      const drawSeconds = Number(requested?.drawSeconds ?? DEFAULT_SETTINGS.drawSeconds);
      const maxPlayers = Number(requested?.maxPlayers ?? DEFAULT_SETTINGS.maxPlayers);
      const rounds = Number(requested?.rounds ?? DEFAULT_SETTINGS.rounds);
      if (!Number.isInteger(drawSeconds) || drawSeconds < 60 || drawSeconds > 600 || drawSeconds % 60 !== 0) {
        reply({ error: "Time limit must be between 1 and 10 minutes." });
        return;
      }
      if (!Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > 10) {
        reply({ error: "Player limit must be between 2 and 10." });
        return;
      }
      if (!Number.isInteger(rounds) || rounds < 1 || rounds > 5) {
        reply({ error: "Number of rounds must be between 1 and 5." });
        return;
      }
      let newCode: string;
      do {
        newCode = Math.random().toString(36).slice(2, 7).toUpperCase();
      } while (rooms.has(newCode));
      const newRoom: Room = {
        code: newCode,
        gameType,
        players: [],
        pendingJoins: new Map(),
        reportedPairs: new Set(),
        queue: [],
        strokes: [],
        usedMovies: new Set(),
        phase: "lobby",
        round: 0,
        rounds,
        drawSeconds,
        maxPlayers: gameType === "raja" ? 4 : maxPlayers,
        rajaPhase: "lobby",
        rajaRoles: new Map(),
        rajaRevealed: false,
        mantriRevealed: false,
        localTestMode: gameType === "movies" && isLocalhostRequest(
          socket.handshake.headers.origin,
          socket.handshake.headers.host,
        ),
        word: "",
        ends: 0,
        choices: [],
      };
      rooms.set(newCode, newRoom);
      admitPlayer(newRoom, name, resumeToken, reply);
      return;
    }

    const requestedRoom = rooms.get(code);
    if (!requestedRoom) {
      reply({ error: "That room has ended. Remove the code from the link to make a new one." });
      return;
    }
    if (data?.gameType && data.gameType !== requestedRoom.gameType) {
      reply({ error: "That room is for a different game." });
      return;
    }
    if (data?.resume) {
      if (!suppliedResumeToken) {
        reply({ error: "The room reconnect information is invalid. Please rejoin the room." });
        return;
      }
      const resumedPlayer = requestedRoom.players.find(player =>
        player.resumeToken === suppliedResumeToken);
      if (!resumedPlayer) {
        reply({ error: "The reconnect window expired. Please rejoin the room." });
        return;
      }
      clearTimeout(resumedPlayer.reconnectTimer);
      resumedPlayer.reconnectTimer = undefined;
      changePlayerId(requestedRoom, resumedPlayer, socket.id);
      room = requestedRoom;
      me = resumedPlayer;
      me.connected = true;
      socket.join(room.code);
      say(room.code, `${me.name} reconnected.`);
      update(room);
      sendPrivateState(room, me);
      reply({
        code: room.code,
        playerId: me.id,
        resumeToken: me.resumeToken,
        strokes: room.strokes,
        state: snapshot(room),
      });
      return;
    }
    if (requestedRoom.players.length + requestedRoom.pendingJoins.size >= requestedRoom.maxPlayers) {
      reply({ error: "This room is full." });
      return;
    }

    const leader = requestedRoom.players[0];
    if (!leader) {
      reply({ error: "That room has ended. Remove the code from the link to make a new one." });
      return;
    }

    const pending: PendingJoin = {
      id: randomUUID(),
      name,
      resumeToken,
      room: requestedRoom,
      socket,
      reply,
      resolve: () => {},
    };
    pending.resolve = (allow, error) => {
      if (!removePendingJoin(pending)) return;
      if (!allow) {
        reply({ error: error ?? "The room leader denied your request." });
        return;
      }
      if (rooms.get(requestedRoom.code) !== requestedRoom) {
        reply({ error: "That room has ended. Ask for a new room code." });
        return;
      }
      if (requestedRoom.players.length >= requestedRoom.maxPlayers) {
        reply({ error: "This room is full." });
        return;
      }
      admitPlayer(requestedRoom, name, resumeToken, reply);
    };
    pendingJoin = pending;
    requestedRoom.pendingJoins.set(pending.id, pending);
    pending.timer = setTimeout(
      () => pending.resolve(false, "The leader did not respond in time. Please try again."),
      JOIN_APPROVAL_TIMEOUT_MS,
    );
    socket.emit("joinPending");
    io.to(leader.id).emit("joinRequest", { requestId: pending.id, playerName: name });
  });

  socket.on("cancelJoin", () => {
    pendingJoin?.resolve(false, "Your join request was cancelled.");
  });

  socket.on("respondToJoin", (requestId, allow) => {
    if (!room || !me || room.players[0] !== me ||
      typeof requestId !== "string" || typeof allow !== "boolean") return;
    room.pendingJoins.get(requestId)?.resolve(allow);
  });

  socket.on("start", () => {
    if (!room || !me || room.phase !== "lobby" || room.players[0] !== me) return;
    if (room.gameType === "raja") {
      if (room.players.length !== 4 ||
        (room.rajaPhase !== "lobby" && room.rajaPhase !== "finished")) return;
      room.players.forEach(player => { player.score = 0; });
      room.round = 0;
      startRajaRound(room);
      return;
    }
    if (room.players.length < 2) return;
    room.players.forEach(player => { player.score = 0; });
    room.round = 0;
    room.queue = [];
    room.usedMovies.clear();
    nextTurn(room);
  });

  socket.on("revealRajaChit", reply => {
    if (typeof reply !== "function") return;
    if (!room || room.gameType !== "raja" || !me || room.rajaPhase !== "guessing") {
      reply({ error: "There is no active Raja chit to open." });
      return;
    }
    const role = room.rajaRoles.get(me.id);
    if (!role) {
      reply({ error: "Your role chit is not available." });
      return;
    }
    if (role === "Raja" && !room.rajaRevealed) {
      room.rajaRevealed = true;
    } else if (role === "Mantri" && !room.mantriRevealed) {
      room.mantriRevealed = true;
    }
    const state = updateRajaRoom(room);
    reply({ state });
  });

  socket.on("submitRajaGuess", (chorId, sipahiId, reply) => {
    if (typeof reply !== "function") return;
    if (!room || room.gameType !== "raja" || !me || room.rajaPhase !== "guessing" ||
      room.rajaRoles.get(me.id) !== "Mantri") {
      reply({ error: "Only the Mantri can submit the role guesses." });
      return;
    }
    if (!room.rajaRevealed || !room.mantriRevealed) {
      reply({ error: "The Raja and Mantri must open their chits before the guess." });
      return;
    }
    const currentRoom = room;
    const chor = currentRoom.players.find(player => player.id === chorId);
    const sipahi = currentRoom.players.find(player => player.id === sipahiId);
    if (!chor || !sipahi || chor === sipahi || chor === me || sipahi === me ||
      chor.id === currentRoom.rajaId || sipahi.id === currentRoom.rajaId) {
      reply({ error: "Choose different players for Chor and Sipahi." });
      return;
    }

    const correct = currentRoom.rajaRoles.get(chor.id) === "Chor" &&
      currentRoom.rajaRoles.get(sipahi.id) === "Sipahi";
    const roleReveals = [];
    for (const player of currentRoom.players) {
      const role = currentRoom.rajaRoles.get(player.id);
      if (!role) {
        reply({ error: "The dealt roles could not be verified. Please start the round again." });
        return;
      }
      roleReveals.push({ playerId: player.id, name: player.name, role });
    }

    currentRoom.players.forEach(player => {
      switch (currentRoom.rajaRoles.get(player.id)) {
        case "Raja":
          player.score += 1000;
          break;
        case "Mantri":
          if (correct) player.score += 800;
          break;
        case "Chor":
          if (!correct) player.score += 800;
          break;
        case "Sipahi":
          player.score += 500;
          break;
      }
    });

    currentRoom.rajaResult = {
      chorGuessId: chor.id,
      sipahiGuessId: sipahi.id,
      correct,
      roles: roleReveals,
    };
    currentRoom.rajaPhase = "reveal";
    reply({});
    update(currentRoom);
  });

  socket.on("nextRajaRound", reply => {
    if (typeof reply !== "function") return;
    if (!room || room.gameType !== "raja" || !me || room.players[0] !== me ||
      room.rajaPhase !== "reveal") {
      reply({ error: "Only the room leader can advance after a revealed round." });
      return;
    }
    const currentRoom = room;
    if (currentRoom.round >= currentRoom.rounds) {
      finishRajaGame(currentRoom);
      reply({});
      return;
    }
    if (currentRoom.players.length !== 4) {
      reply({ error: "Four players are required to deal the next round." });
      return;
    }
    startRajaRound(currentRoom);
    reply({});
  });

  socket.on("choose", index => {
    if (room?.phase === "pick" && room.drawer === me && room.choices[index]) {
      choose(room, room.choices[index]);
    }
  });

  socket.on("stroke", stroke => {
    if (!room || !me || room.phase !== "draw" || room.drawer !== me) return;
    if (typeof stroke?.strokeId !== "string" || !stroke.strokeId || stroke.strokeId.length > 64) return;
    if (!Array.isArray(stroke?.p) || stroke.p.length !== 4) return;
    if (!stroke.p.every(value => Number.isFinite(value))) return;
    if (!stroke.p.every((value, index) => index % 2 === 0
      ? value >= 0 && value <= 800
      : value >= 0 && value <= 560)) return;
    if (room.strokes.length >= 20000 || !/^#[0-9a-f]{6}$/i.test(String(stroke.c))) return;
    const width = Number(stroke.w);
    const line: Stroke = {
      strokeId: stroke.strokeId,
      p: stroke.p,
      c: stroke.c,
      w: Number.isFinite(width) ? Math.max(2, Math.min(30, width)) : 4,
    };
    room.strokes.push(line);
    socket.to(room.code).emit("stroke", line);
  });

  socket.on("undo", () => {
    if (!room || !me || room.phase !== "draw" || room.drawer !== me || !room.strokes.length) return;
    const lastStrokeId = room.strokes[room.strokes.length - 1].strokeId;
    room.strokes = room.strokes.filter(stroke => stroke.strokeId !== lastStrokeId);
    io.to(room.code).emit("undo", lastStrokeId);
  });

  socket.on("clear", () => {
    if (room?.phase === "draw" && room.drawer === me) {
      room.strokes = [];
      io.to(room.code).emit("clear");
    }
  });

  socket.on("kickPlayer", (targetId, reply) => {
    if (typeof reply !== "function") return;
    if (!room || !me || room.players[0] !== me) {
      reply({ error: "Only the room leader can kick players." });
      return;
    }
    const target = room.players.find(player => player.id === targetId);
    if (!target || target === me) {
      reply({ error: "Choose another player in this room." });
      return;
    }
    const targetSocket = io.sockets.sockets.get(target.id);
    if (!targetSocket) {
      reply({ error: "That player is no longer connected." });
      return;
    }
    const disconnectTimer = setTimeout(() => targetSocket.disconnect(true), 1000);
    disconnectTimer.unref();
    targetSocket.emit("kicked", () => {
      clearTimeout(disconnectTimer);
      targetSocket.disconnect(true);
    });
    reply({});
  });

  socket.on("reportPlayer", (targetId, reason, reply) => {
    if (typeof reply !== "function") return;
    if (!room || !me) {
      reply({ error: "Join a room before reporting a player." });
      return;
    }
    const target = room.players.find(player => player.id === targetId);
    if (!target || target === me || !REPORT_REASONS.has(reason)) {
      reply({ error: "Choose another player and a valid report reason." });
      return;
    }
    const leader = room.players[0];
    if (!leader) {
      reply({ error: "The room leader is no longer available." });
      return;
    }
    const reportKey = `${me.id}\u0000${target.id}`;
    if (room.reportedPairs.has(reportKey)) {
      reply({ error: "You have already reported this player in this room." });
      return;
    }
    room.reportedPairs.add(reportKey);
    const report: PlayerReportNotice = {
      reporterName: me.name,
      targetName: target.name,
      reason,
    };
    io.to(leader.id).emit("playerReport", report);
    reply({});
  });

  socket.on("guess", raw => {
    const text = String(raw ?? "").trim().slice(0, 80);
    if (!room || !me || !text) return;
    if (!normalizeMovieName(text)) return say(socket.id, "Enter a film name rather than punctuation.");
    if (room.phase !== "draw") {
      return say(socket.id, room.phase === "lobby"
        ? "The game has not started yet."
        : "Wait until the drawer chooses a film.");
    }
    if (me === room.drawer || me.guessed) {
      return say(socket.id, "You know the answer, so chat is paused until the next turn.");
    }
    if (isMovieGuessCorrect(text, room.word)) {
      me.guessed = true;
      me.score += 50 + Math.ceil((room.ends - Date.now()) / 1000);
      if (room.drawer) room.drawer.score += 25;
      say(room.code, `${me.name} guessed it!`, "good");
      return allGuessed(room) ? endTurn(room) : update(room);
    }
    say(room.code, `${me.name}: ${text}`);
  });

  socket.on("sendMessage", raw => {
    const text = String(raw ?? "").trim().slice(0, 80);
    if (!room || !me || !text) return;
    say(room.code, `${me.name}: ${text}`);
  });

  socket.on("disconnect", reason => {
    if (pendingJoin) removePendingJoin(pendingJoin);
    if (!room || !me || me.id !== socket.id || !room.players.includes(me)) return;
    if (reason === "client namespace disconnect" || reason === "server namespace disconnect") {
      removePlayerFromRoom(room, me);
      return;
    }
    const disconnectedRoom = room;
    const disconnectedPlayer = me;
    disconnectedPlayer.connected = false;
    clearTimeout(disconnectedPlayer.reconnectTimer);
    disconnectedPlayer.reconnectTimer = setTimeout(
      () => removePlayerFromRoom(disconnectedRoom, disconnectedPlayer),
      PLAYER_RECONNECT_GRACE_MS,
    );
    disconnectedPlayer.reconnectTimer.unref();
    say(disconnectedRoom.code,
      `${disconnectedPlayer.name} lost connection. Holding their seat for ${PLAYER_RECONNECT_GRACE_MS / 60_000} minutes.`);
    update(room);
  });
});

const port = Number(process.env.PORT) || 3000;
http.on("error", (error: NodeJS.ErrnoException) => {
  process.exitCode = 1;
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${port} is already in use. Stop the other server or set PORT to another available port.`);
    return;
  }
  console.error("Could not start the game server:", error);
});

http.listen(port, () => console.log(`Open http://localhost:${port}`));
