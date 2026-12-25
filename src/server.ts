import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server } from "socket.io";
import type { Socket } from "socket.io";
import type {
  ClientToServerEvents,
  Phase,
  PlayerView,
  NewGameSettings,
  RoomState,
  ServerToClientEvents,
  Stroke,
} from "./types.js";
import { isMovieGuessCorrect, normalizeMovieName } from "./guess.js";

interface Player extends PlayerView {}

interface Room {
  code: string;
  players: Player[];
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
type AuditEvent =
  | { event: "page_visit" }
  | { event: "player_join"; playerName: string };

const app = express();
const http = createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents>(http, {
  maxHttpBufferSize: 1e4,
});
const auditLogPath = fileURLToPath(new URL("../logs/access.jsonl", import.meta.url));
const movies = [...new Set(JSON.parse(readFileSync(
  fileURLToPath(new URL("../movies.json", import.meta.url)),
  "utf8",
)) as string[])];
const clientDirectory = fileURLToPath(new URL("./client", import.meta.url));
let auditLogWrites: Promise<void> = Promise.resolve();

function recordAuditEvent(event: AuditEvent): void {
  const line = `${JSON.stringify({ timestamp: new Date().toISOString(), ...event })}\n`;
  auditLogWrites = auditLogWrites.then(async () => {
    await mkdir(dirname(auditLogPath), { recursive: true });
    await appendFile(auditLogPath, line, "utf8");
  }).catch(error => {
    console.error(`Failed to write audit log at ${auditLogPath}:`, error);
  });
}

app.use((request, _response, next) => {
  if (request.method === "GET" && (request.path === "/" || request.path === "/index.html")) {
    recordAuditEvent({ event: "page_visit" });
  }
  next();
});
app.use(express.static(clientDirectory));
app.get("*", (_request, response) => {
  response.sendFile(fileURLToPath(new URL("./client/index.html", import.meta.url)));
});

const rooms = new Map<string, Room>();
const PICK_SECONDS = 15;
const DEFAULT_SETTINGS: NewGameSettings = { drawSeconds: 120, maxPlayers: 8, rounds: 3 };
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

function finishGame(room: Room, reason = "Game over."): void {
  room.phase = "lobby";
  room.drawer = undefined;
  room.word = "";
  clearTimeout(room.timer);
  const winner = [...room.players].sort((a, b) => b.score - a.score)[0];
  if (winner) say(room.code, `${reason} ${winner.name} wins with ${winner.score} points.`, "good");
  update(room);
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

  socket.on("join", (data, reply) => {
    if (room || typeof reply !== "function") return;
    const rawName = String(data?.name ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
    const name = rawName.slice(0, 16) || "Guest";
    let code = String(data?.code ?? "").toUpperCase();
    if (code && !rooms.has(code)) {
      reply({ error: "That room has ended. Remove the code from the link to make a new one." });
      return;
    }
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
      do {
        code = Math.random().toString(36).slice(2, 7).toUpperCase();
      } while (rooms.has(code));
      rooms.set(code, {
        code,
        players: [],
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
      });
    }

    room = rooms.get(code);
    if (!room) return;
    if (room.players.length >= room.maxPlayers) {
      room = undefined;
      reply({ error: "This room is full." });
      return;
    }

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
    recordAuditEvent({ event: "player_join", playerName: uniqueName });
    if (room.phase !== "lobby") room.queue.push(me);
    socket.join(code);
    reply({ code, strokes: room.strokes, state: snapshot(room) });
    say(code, `${uniqueName} joined.`);
    update(room);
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
    if (!Array.isArray(stroke?.p) || stroke.p.length !== 4) return;
    if (!stroke.p.every(value => Number.isFinite(value))) return;
    if (!stroke.p.every((value, index) => index % 2 === 0
      ? value >= 0 && value <= 800
      : value >= 0 && value <= 560)) return;
    if (room.strokes.length >= 20000 || !/^#[0-9a-f]{6}$/i.test(String(stroke.c))) return;
    const width = Number(stroke.w);
    const line: Stroke = {
      p: stroke.p,
      c: stroke.c,
      w: Number.isFinite(width) ? Math.max(2, Math.min(30, width)) : 4,
    };
    room.strokes.push(line);
    socket.to(room.code).emit("stroke", line);
  });

  socket.on("clear", () => {
    if (room?.phase === "draw" && room.drawer === me) {
      room.strokes = [];
      io.to(room.code).emit("clear");
    }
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

  socket.on("disconnect", () => {
    if (!room || !me) return;
    room.players = room.players.filter(player => player !== me);
    room.queue = room.queue.filter(player => player !== me);
    if (!room.players.length) {
      clearTimeout(room.timer);
      rooms.delete(room.code);
      return;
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
