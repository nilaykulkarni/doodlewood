import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { test } from "node:test";
import { io } from "socket.io-client";

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function waitForEvent(socket, eventName, predicate = () => true, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, handler);
      reject(new Error(`Timed out waiting for ${eventName}.`));
    }, timeoutMs);
    const handler = (...args) => {
      if (!predicate(...args)) return;
      clearTimeout(timer);
      socket.off(eventName, handler);
      resolve(args);
    };
    socket.on(eventName, handler);
  });
}

function emitWithAck(socket, eventName, ...args) {
  let timer;
  return Promise.race([
    new Promise(resolve => socket.emit(eventName, ...args, resolve)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for ${eventName} acknowledgement.`)), 5000);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function reservePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return address.port;
}

test("plays Raja Mantri Chor Sipahi with four private chits and cumulative scoring", { timeout: 25000 }, async t => {
  const port = await reservePort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["dist/server.js"], {
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverOutput = "";
  child.stdout.on("data", data => { serverOutput += data.toString(); });
  child.stderr.on("data", data => { serverOutput += data.toString(); });
  const clients = [];

  t.after(async () => {
    clients.forEach(socket => socket.disconnect());
    if (child.exitCode === null) {
      const closed = new Promise(resolve => child.once("close", resolve));
      child.kill();
      await Promise.race([closed, delay(3000)]);
    }
  });

  const deadline = Date.now() + 10000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Game server exited early: ${serverOutput}`);
    try {
      const response = await fetch(url);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      await delay(100);
    }
  }
  assert.ok(ready, `Game server did not become ready: ${serverOutput}`);

  async function connect(name) {
    const socket = io(url, {
      autoConnect: false,
      reconnection: true,
      reconnectionDelay: 100,
      reconnectionDelayMax: 250,
      extraHeaders: { Origin: "http://localhost:5173" },
    });
    clients.push(socket);
    socket.connect();
    await waitForEvent(socket, "connect");
    return { name, socket };
  }

  async function joinRoom(host, guest, code, gameType = "raja") {
    const request = waitForEvent(host.socket, "joinRequest");
    const pending = waitForEvent(guest.socket, "joinPending");
    const joined = emitWithAck(guest.socket, "join", {
      name: guest.name,
      code,
      gameType,
    });
    await pending;
    const [joinRequest] = await request;
    host.socket.emit("respondToJoin", joinRequest.requestId, true);
    const response = await joined;
    assert.equal(response.error, undefined);
    guest.resumeToken = response.resumeToken;
    return response;
  }

  const players = await Promise.all(["Asha", "Bala", "Chitra", "Dev"].map(connect));
  const [host, ...guests] = players;
  const created = await emitWithAck(host.socket, "join", {
    name: host.name,
    code: null,
    gameType: "raja",
    settings: { drawSeconds: 60, maxPlayers: 4, rounds: 2 },
  });
  assert.equal(created.state.gameType, "raja");
  assert.equal(created.state.maxPlayers, 4);
  host.resumeToken = created.resumeToken;

  await joinRoom(host, guests[0], created.code);
  await joinRoom(host, guests[1], created.code);

  let roleDealtTooEarly = false;
  const earlyRoleListener = () => { roleDealtTooEarly = true; };
  host.socket.on("yourRajaRole", earlyRoleListener);
  host.socket.emit("start");
  await delay(100);
  host.socket.off("yourRajaRole", earlyRoleListener);
  assert.equal(roleDealtTooEarly, false, "a round must not start before the fourth player joins");

  await joinRoom(host, guests[2], created.code);
  const extra = await connect("Extra");
  const fullRoomResponse = await emitWithAck(extra.socket, "join", {
    name: extra.name,
    code: created.code,
    gameType: "raja",
  });
  assert.match(fullRoomResponse.error, /full/i);

  async function startRound(round) {
    const privateRoles = players.map(({ socket }) => waitForEvent(socket, "yourRajaRole"));
    const publicStates = players.map(({ socket }) =>
      waitForEvent(socket, "state", state => state.raja?.phase === "guessing" && state.raja.round === round));
    if (round === 1) {
      host.socket.emit("start");
    } else {
      const response = await emitWithAck(host.socket, "nextRajaRound");
      assert.equal(response.error, undefined);
    }
    const roles = await Promise.all(privateRoles.map(promise => promise.then(([role]) => role)));
    const states = await Promise.all(publicStates.map(promise => promise.then(([state]) => state)));
    return { roles, state: states[0] };
  }

  const firstRound = await startRound(1);
  const rolesByPlayerId = new Map(players.map((player, index) => [player.socket.id, firstRound.roles[index]]));
  assert.equal(new Set(firstRound.roles).size, 4, "each round must deal all four distinct roles");
  assert.equal(firstRound.state.raja.rajaId, undefined, "the Raja stays secret until opening their chit");
  assert.equal(firstRound.state.raja.mantriId, undefined, "the Mantri stays secret until opening their chit");
  assert.equal(firstRound.state.raja.result, undefined, "hidden roles must not appear before the guess");
  const temporarilyDisconnected = players[2];
  const originalPlayerId = temporarilyDisconnected.socket.id;
  const disconnectedState = waitForEvent(host.socket, "state", state =>
    state.players.some(player => player.id === originalPlayerId && !player.connected));
  const reconnectedState = waitForEvent(host.socket, "state", state =>
    state.players.some(player => player.id === originalPlayerId && player.connected));
  const disconnected = waitForEvent(temporarilyDisconnected.socket, "disconnect");
  const reconnected = waitForEvent(temporarilyDisconnected.socket, "connect");
  temporarilyDisconnected.socket.io.engine.close();
  await Promise.all([disconnected, disconnectedState, reconnected]);
  assert.equal(temporarilyDisconnected.socket.id, originalPlayerId, "transport recovery must preserve the player identity");
  await reconnectedState;

  const raja = players[firstRound.roles.indexOf("Raja")];
  const mantri = players[firstRound.roles.indexOf("Mantri")];
  const chor = players[firstRound.roles.indexOf("Chor")];
  const sipahi = players[firstRound.roles.indexOf("Sipahi")];
  const unauthorized = await emitWithAck(
    chor.socket,
    "submitRajaGuess",
    chor.socket.id,
    sipahi.socket.id,
  );
  assert.match(unauthorized.error, /Mantri/i);
  const unopenedGuess = await emitWithAck(
    mantri.socket,
    "submitRajaGuess",
    chor.socket.id,
    sipahi.socket.id,
  );
  assert.match(unopenedGuess.error, /open their chits/i);
  let prematureAnnouncement = false;
  const checkPrematureAnnouncement = state => {
    if (state.raja?.rajaId || state.raja?.mantriId) prematureAnnouncement = true;
  };
  players.forEach(({ socket }) => socket.on("state", checkPrematureAnnouncement));
  await emitWithAck(chor.socket, "revealRajaChit");
  await emitWithAck(sipahi.socket, "revealRajaChit");
  await delay(50);
  players.forEach(({ socket }) => socket.off("state", checkPrematureAnnouncement));
  assert.equal(prematureAnnouncement, false, "opening Chor and Sipahi chits must not announce Raja or Mantri");
  const mantriAnnouncement = players.map(({ socket }) =>
    waitForEvent(socket, "state", state => state.raja?.mantriId === mantri.socket.id));
  const mantriOpened = await emitWithAck(mantri.socket, "revealRajaChit");
  assert.equal(mantriOpened.state.raja.mantriId, mantri.socket.id);
  assert.equal(mantriOpened.state.raja.rajaId, undefined);
  const mantriStates = await Promise.all(mantriAnnouncement.map(promise => promise.then(([state]) => state)));
  assert.equal(mantriStates[0].raja.rajaId, undefined, "opening the Mantri chit reveals only the Mantri");
  const bothAnnouncements = players.map(({ socket }) =>
    waitForEvent(socket, "state", state =>
      state.raja?.rajaId === raja.socket.id && state.raja?.mantriId === mantri.socket.id));
  const rajaOpened = await emitWithAck(raja.socket, "revealRajaChit");
  assert.equal(rajaOpened.state.raja.rajaId, raja.socket.id);
  assert.equal(rajaOpened.state.raja.mantriId, mantri.socket.id);
  await Promise.all(bothAnnouncements);

  const duplicateGuess = await emitWithAck(
    mantri.socket,
    "submitRajaGuess",
    chor.socket.id,
    chor.socket.id,
  );
  assert.match(duplicateGuess.error, /different players/i);

  const firstReveal = players.map(({ socket }) =>
    waitForEvent(socket, "state", state => state.raja?.phase === "reveal" && state.raja.round === 1));
  const correctGuess = await emitWithAck(
    mantri.socket,
    "submitRajaGuess",
    chor.socket.id,
    sipahi.socket.id,
  );
  assert.equal(correctGuess.error, undefined);
  const [revealState] = await firstReveal[0];
  await Promise.all(firstReveal.slice(1));
  assert.equal(revealState.raja.result.correct, true);
  assert.equal(revealState.raja.result.roles.length, 4);
  for (const player of players) {
    const role = rolesByPlayerId.get(player.socket.id);
    const expectedScore = role === "Raja" ? 1000 : role === "Mantri" ? 800 : role === "Sipahi" ? 500 : 0;
    assert.equal(revealState.players.find(entry => entry.id === player.socket.id).score, expectedScore);
  }

  const secondRound = await startRound(2);
  const secondRolesById = new Map(players.map((player, index) => [player.socket.id, secondRound.roles[index]]));
  assert.equal(secondRound.state.raja.rajaId, undefined);
  assert.equal(secondRound.state.raja.mantriId, undefined);
  const secondRaja = players[secondRound.roles.indexOf("Raja")];
  const secondMantri = players[secondRound.roles.indexOf("Mantri")];
  const secondChor = players[secondRound.roles.indexOf("Chor")];
  const secondSipahi = players[secondRound.roles.indexOf("Sipahi")];
  const secondRolesRevealed = players.map(({ socket }) =>
    waitForEvent(socket, "state", state =>
      state.raja?.rajaId === secondRaja.socket.id && state.raja?.mantriId === secondMantri.socket.id));
  await Promise.all([
    emitWithAck(secondRaja.socket, "revealRajaChit"),
    emitWithAck(secondMantri.socket, "revealRajaChit"),
  ]);
  const concurrentRevealStates = await Promise.all(secondRolesRevealed.map(promise => promise.then(([state]) => state)));
  assert.equal(concurrentRevealStates.length, 4);
  const secondReveal = players.map(({ socket }) =>
    waitForEvent(socket, "state", state => state.raja?.phase === "reveal" && state.raja.round === 2));
  const wrongGuess = await emitWithAck(
    secondMantri.socket,
    "submitRajaGuess",
    secondSipahi.socket.id,
    secondChor.socket.id,
  );
  assert.equal(wrongGuess.error, undefined);
  const [finalRoundState] = await secondReveal[0];
  await Promise.all(secondReveal.slice(1));
  assert.equal(finalRoundState.raja.result.correct, false);
  for (const player of players) {
    const firstRole = rolesByPlayerId.get(player.socket.id);
    const firstScore = firstRole === "Raja" ? 1000 : firstRole === "Mantri" ? 800 : firstRole === "Sipahi" ? 500 : 0;
    const secondRole = secondRolesById.get(player.socket.id);
    const secondScore = secondRole === "Raja" ? 1000
      : secondRole === "Sipahi" ? 500
        : secondRole === "Chor" ? 800 : 0;
    assert.equal(finalRoundState.players.find(entry => entry.id === player.socket.id).score, firstScore + secondScore);
  }

  const gameOver = players.map(({ socket }) => waitForEvent(socket, "gameOver"));
  const finished = await emitWithAck(host.socket, "nextRajaRound");
  assert.equal(finished.error, undefined);
  await Promise.all(gameOver);

  const resumablePlayer = players[1];
  const oldSocket = resumablePlayer.socket;
  const oldPlayerId = oldSocket.id;
  const temporarilyOffline = waitForEvent(host.socket, "state", state =>
    state.players.some(player => player.id === oldPlayerId && !player.connected));
  const oldSocketDisconnected = waitForEvent(oldSocket, "disconnect");
  oldSocket.io.reconnection(false);
  oldSocket.io.engine.close();
  await Promise.all([temporarilyOffline, oldSocketDisconnected]);
  const replacementSocket = await connect("Replacement");
  const playerReplaced = waitForEvent(host.socket, "state", state =>
    state.players.some(player => player.name === resumablePlayer.name &&
      player.id === replacementSocket.socket.id && player.connected));
  const resumed = await emitWithAck(replacementSocket.socket, "join", {
    name: resumablePlayer.name,
    code: created.code,
    gameType: "raja",
    resumeToken: resumablePlayer.resumeToken,
    resume: true,
  });
  assert.equal(resumed.error, undefined);
  assert.equal(resumed.state.players.length, 4, "resuming must reclaim the existing seat");
  assert.equal(resumed.state.players.some(player => player.id === oldPlayerId), false);
  await playerReplaced;
  resumablePlayer.socket = replacementSocket.socket;

  const movieHost = await connect("Movie host");
  const movieGuest = await connect("Movie guest");
  const movieRoom = await emitWithAck(movieHost.socket, "join", {
    name: movieHost.name,
    code: null,
    gameType: "movies",
    settings: { drawSeconds: 60, maxPlayers: 4, rounds: 1 },
  });
  await joinRoom(movieHost, movieGuest, movieRoom.code, "movies");
  const movieStarted = waitForEvent(movieHost.socket, "state", state => state.phase === "pick");
  movieHost.socket.emit("start");
  await movieStarted;
  const movieGuestId = movieGuest.socket.id;
  const movieDisconnectedState = waitForEvent(movieHost.socket, "state", state =>
    state.players.some(player => player.id === movieGuestId && !player.connected));
  const movieReconnectedState = waitForEvent(movieHost.socket, "state", state =>
    state.players.some(player => player.id === movieGuestId && player.connected));
  const movieDisconnected = waitForEvent(movieGuest.socket, "disconnect");
  const movieReconnected = waitForEvent(movieGuest.socket, "connect");
  movieGuest.socket.io.engine.close();
  await Promise.all([movieDisconnected, movieDisconnectedState, movieReconnected]);
  assert.equal(movieGuest.socket.id, movieGuestId, "movie players must keep their identity after transport recovery");
  await movieReconnectedState;
});
