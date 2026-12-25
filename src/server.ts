import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server } from "socket.io";
import type { Socket } from "socket.io";
import type {
  ClientToServerEvents,
  JoinResponse,
  Phase,
  PlayerReportNotice,
  PlayerView,
  NewGameSettings,
  ReportReason,
  RoomState,
  ServerToClientEvents,
  Stroke,
} from "./types.js";
import { isMovieGuessCorrect, normalizeMovieName } from "./guess.js";

interface Player extends PlayerView {}

interface Room {
  code: string;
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
  room: Room;
  socket: GameSocket;
  reply: (response: JoinResponse) => void;
  timer?: NodeJS.Timeout;
  resolve: (allow: boolean, error?: string) => void;
}

const app = express();
const http = createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents>(http, {
  maxHttpBufferSize: 1e4,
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
const REPORT_REASONS = new Set<ReportReason>(["inappropriate_name", "harassment", "spam", "other"]);
const mask = (word: string): string => word.replace(/[a-z0-9]/gi, "_");
const say = (to: string, text: string, type = ""): void => {
  io.to(to).emit("chat", { text, type });
};

function snapshot(room: Room): RoomState {
  return {
    players: room.players.map(({ id, name, score, guessed }) => ({ id, name, score, guessed })),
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

  const availableMovies = movies.filter(movie => !room.usedMovies.has(movie));
  if (!availableMovies.length) {
    finishGame(room, "No unused movie titles remain.");
    return;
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

  function admitPlayer(targetRoom: Room, name: string, reply: (response: JoinResponse) => void): void {
    room = targetRoom;
    const usedNames = new Set(room.players.map(player => player.name.toLowerCase()));
    let uniqueName = name;
    let suffix = 2;
    while (usedNames.has(uniqueName.toLowerCase())) {
      const ending = ` ${suffix}`;
      uniqueName = `${name.slice(0, 16 - ending.length)}${ending}`;
      suffix += 1;
    }
    me = { id: socket.id, name: uniqueName, score: 0, guessed: false };
    room.players.push(me);
    if (room.phase !== "lobby") room.queue.push(me);
    socket.join(room.code);
    reply({ code: room.code, strokes: room.strokes, state: snapshot(room) });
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

  socket.on("join", (data, reply) => {
    if (room || pendingJoin || typeof reply !== "function") return;
    const rawName = String(data?.name ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
    const name = rawName.slice(0, 16) || "Guest";
    const code = String(data?.code ?? "").trim().toUpperCase();
    if (!code) {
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
        maxPlayers,
        word: "",
        ends: 0,
        choices: [],
      };
      rooms.set(newCode, newRoom);
      admitPlayer(newRoom, name, reply);
      return;
    }

    const requestedRoom = rooms.get(code);
    if (!requestedRoom) {
      reply({ error: "That room has ended. Remove the code from the link to make a new one." });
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
      admitPlayer(requestedRoom, name, reply);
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
    if (!room || !me || room.phase !== "lobby" || room.players[0] !== me || room.players.length < 2) return;
    room.players.forEach(player => { player.score = 0; });
    room.round = 0;
    room.queue = [];
    room.usedMovies.clear();
    nextTurn(room);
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

  socket.on("disconnect", () => {
    if (pendingJoin) removePendingJoin(pendingJoin);
    if (!room || !me) return;
    const wasLeader = room.players[0] === me;
    room.players = room.players.filter(player => player !== me);
    room.queue = room.queue.filter(player => player !== me);
    if (!room.players.length) {
      clearTimeout(room.timer);
      for (const pending of [...room.pendingJoins.values()]) {
        pending.resolve(false, "The room ended before your request was approved.");
      }
      rooms.delete(room.code);
      return;
    }
    if (wasLeader) {
      const nextLeader = room.players[0];
      if (nextLeader) {
        for (const pending of room.pendingJoins.values()) {
          io.to(nextLeader.id).emit("joinRequest", {
            requestId: pending.id,
            playerName: pending.name,
          });
        }
      }
    }
    say(room.code, `${me.name} left.`);
    if (room.phase !== "lobby" && room.players.length < 2) {
      clearTimeout(room.timer);
      room.phase = "lobby";
      room.drawer = undefined;
      room.word = "";
    } else if (room.phase !== "lobby" && room.phase !== "break" &&
      (room.drawer === me || (room.phase === "draw" && allGuessed(room)))) {
      endTurn(room);
      return;
    }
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
