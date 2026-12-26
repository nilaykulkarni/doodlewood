import { useEffect, useRef, useState, type FormEvent, type PointerEvent, type ReactNode } from "react";
import { socket } from "./socket";
import type {
  ChatMessage,
  GameResult,
  GameType,
  JoinRequest,
  JoinResponse,
  NewGameSettings,
  PlayerReportNotice,
  PlayerView,
  RajaRole,
  ReportReason,
  RoomState,
  Stroke,
} from "./types";

const WIDTH = 800;
const HEIGHT = 560;
const ROOM_SESSION_KEY = "doodlewood.room-session";
type Dialog = "new" | "join" | "exit" | "kick" | "report" | null;
type IconName = "film" | "crown" | "clock" | "users" | "message" | "trophy" | "link" | "send" | "palette" | "eraser" | "play" | "undo";
interface RoomResumeSession {
  code: string;
  name: string;
  gameType: GameType;
  token: string;
}

function readRoomResumeSession(): RoomResumeSession | null {
  const serialized = window.sessionStorage.getItem(ROOM_SESSION_KEY);
  if (!serialized) return null;
  try {
    const session = JSON.parse(serialized) as Partial<RoomResumeSession>;
    if (typeof session.code === "string" && typeof session.name === "string" &&
      (session.gameType === "movies" || session.gameType === "raja") &&
      typeof session.token === "string") {
      return session as RoomResumeSession;
    }
  } catch (error) {
    console.error("Could not read the saved room session.", error);
  }
  window.sessionStorage.removeItem(ROOM_SESSION_KEY);
  return null;
}

function saveRoomResumeSession(session: RoomResumeSession): void {
  try {
    window.sessionStorage.setItem(ROOM_SESSION_KEY, JSON.stringify(session));
  } catch (error) {
    console.error("Could not save the room reconnect information.", error);
  }
}

function clearRoomResumeSession(): void {
  window.sessionStorage.removeItem(ROOM_SESSION_KEY);
}

function createResumeToken(): string {
  const bytes = new Uint8Array(24);
  window.crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

const DEFAULT_SETTINGS: NewGameSettings = { drawSeconds: 120, maxPlayers: 8, rounds: 3 };
const REPORT_REASONS: Array<{ value: ReportReason; label: string }> = [
  { value: "inappropriate_name", label: "Inappropriate name" },
  { value: "harassment", label: "Harassment or bullying" },
  { value: "spam", label: "Spam or disruption" },
  { value: "other", label: "Other concern" },
];
const QUICK_EMOJIS = [
  { emoji: "😀", label: "Smile" },
  { emoji: "😂", label: "Laugh" },
  { emoji: "🎉", label: "Celebrate" },
  { emoji: "❤️", label: "Heart" },
  { emoji: "👏", label: "Clap" },
  { emoji: "🤔", label: "Thinking" },
  { emoji: "🔥", label: "Fire" },
  { emoji: "👍", label: "Thumbs up" },
];

const ICONS: Record<IconName, ReactNode> = {
  film: <><rect height="14" rx="2" width="20" x="2" y="5" /><path d="M2 10h20M7 5l3 5m3-5 3 5m-9 4 3 5m3-5 3 5" /></>,
  crown: <><path d="m3 8 5 4 4-7 4 7 5-4-2 11H5L3 8Z" /><path d="M5 22h14" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  users: <><path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="10" cy="7" r="4" /><path d="M20 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>,
  message: <><path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z" /></>,
  trophy: <><path d="M8 21h8m-4-4v4m-6-18h12v5a6 6 0 0 1-12 0V3Z" /><path d="M6 5H3v2a4 4 0 0 0 4 4m11-6h3v2a4 4 0 0 1-4 4" /></>,
  link: <><path d="M10 13a5 5 0 0 0 7.07 0l3-3A5 5 0 0 0 13 2.93l-1.72 1.72" /><path d="M14 11a5 5 0 0 0-7.07 0l-3 3A5 5 0 0 0 11 21.07l1.72-1.72" /></>,
  send: <><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></>,
  palette: <><path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.4-3.4 2 2 0 0 1 1.4-3.4H18a3 3 0 0 0 3-3c0-4.4-4-8.2-9-8.2Z" /><circle cx="7.5" cy="10" r=".8" /><circle cx="11" cy="7" r=".8" /><circle cx="16" cy="8" r=".8" /></>,
  eraser: <><path d="m7 21 10-10-6-6L1 15l6 6Zm0 0h14M15 7l4 4" /></>,
  play: <><path d="m8 5 12 7-12 7V5Z" /></>,
  undo: <><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-2" /></>,
};

function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg aria-hidden="true" className="icon" fill="none" height={size} stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24" width={size}>
      {ICONS[name]}
    </svg>
  );
}

function drawStroke(context: CanvasRenderingContext2D, stroke: Stroke): void {
  context.strokeStyle = stroke.c;
  context.lineWidth = stroke.w;
  context.lineCap = "round";
  context.beginPath();
  context.moveTo(stroke.p[0], stroke.p[1]);
  context.lineTo(stroke.p[2], stroke.p[3]);
  context.stroke();
}

function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const lastPoint = useRef<[number, number] | null>(null);
  const currentStrokeId = useRef<string | null>(null);
  const strokeSequence = useRef(0);
  const [dialog, setDialog] = useState<Dialog>(() =>
    new URLSearchParams(window.location.search).has("room") ? "join" : null);
  const [selectedGame, setSelectedGame] = useState<GameType>(() =>
    new URLSearchParams(window.location.search).get("game") === "raja" ? "raja" : "movies");
  const [name, setName] = useState("");
  const [roomCode, setRoomCode] = useState(() => new URLSearchParams(window.location.search).get("room") ?? "");
  const [settings, setSettings] = useState<NewGameSettings>(DEFAULT_SETTINGS);
  const [joined, setJoined] = useState(false);
  const [joining, setJoining] = useState(false);
  const [joinPending, setJoinPending] = useState(false);
  const [joinRequests, setJoinRequests] = useState<JoinRequest[]>([]);
  const [error, setError] = useState("");
  const [homeNotice, setHomeNotice] = useState("");
  const [transientNotice, setTransientNotice] = useState("");
  const [moderationStatus, setModerationStatus] = useState("");
  const [reportNotices, setReportNotices] = useState<PlayerReportNotice[]>([]);
  const [reportTarget, setReportTarget] = useState<PlayerView | null>(null);
  const [reportReason, setReportReason] = useState<ReportReason>("inappropriate_name");
  const [kickTarget, setKickTarget] = useState<PlayerView | null>(null);
  const [playerId, setPlayerId] = useState("");
  const [state, setState] = useState<RoomState | null>(null);
  const [gameResult, setGameResult] = useState<GameResult | null>(null);
  const [secret, setSecret] = useState("");
  const [choices, setChoices] = useState<string[]>([]);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [colour, setColour] = useState("#000000");
  const [brushSize, setBrushSize] = useState(5);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [endsAt, setEndsAt] = useState(0);
  const [myRajaRole, setMyRajaRole] = useState<RajaRole | null>(null);
  const [chitOpen, setChitOpen] = useState(false);
  const [chorGuessId, setChorGuessId] = useState("");
  const [sipahiGuessId, setSipahiGuessId] = useState("");
  const [rajaFeedback, setRajaFeedback] = useState("");

  useEffect(() => {
    if (!transientNotice) return;
    const timer = window.setTimeout(() => setTransientNotice(""), 3000);
    return () => window.clearTimeout(timer);
  }, [transientNotice]);

  useEffect(() => {
    const onState = (nextState: RoomState) => {
      setState(nextState);
      if (nextState.host !== socket.id) setJoinRequests([]);
      setSecondsLeft(nextState.ends);
      setEndsAt(Date.now() + nextState.ends * 1000);
      if (nextState.phase !== "draw") setSecret("");
      if (nextState.phase !== "pick") setChoices([]);
    };
    const onStroke = (stroke: Stroke) => setStrokes(current => [...current, stroke]);
    const onUndo = (strokeId: string) => setStrokes(current => current.filter(stroke => stroke.strokeId !== strokeId));
    const onClear = () => {
      lastPoint.current = null;
      currentStrokeId.current = null;
      setStrokes([]);
    };
    const onGameOver = (result: GameResult) => {
      setDialog(null);
      setGameResult(result);
    };
    const onJoinPending = () => {
      setJoinPending(true);
      setError("Your request is waiting for the room leader.");
    };
    const onJoinRequest = (request: JoinRequest) => {
      setJoinRequests(current => current.some(item => item.requestId === request.requestId)
        ? current
        : [...current, request]);
    };
    const onJoinRequestClosed = (requestId: string) => {
      setJoinRequests(current => current.filter(request => request.requestId !== requestId));
    };
    const onPlayerReport = (report: PlayerReportNotice) => {
      setReportNotices(current => [...current.slice(-4), report]);
    };
    const onKicked = (acknowledge: () => void) => {
      acknowledge();
      clearRoomResumeSession();
      setJoined(false);
      setJoining(false);
      setJoinPending(false);
      setDialog(null);
      setState(null);
      setPlayerId("");
      setStrokes([]);
      setChat([]);
      setSecret("");
      setChoices([]);
      setGameResult(null);
      setJoinRequests([]);
      setReportNotices([]);
      setReportTarget(null);
      setKickTarget(null);
      setMyRajaRole(null);
      setChitOpen(false);
      setChorGuessId("");
      setSipahiGuessId("");
      setRajaFeedback("");
      setModerationStatus("");
      setHomeNotice("The room leader removed you from the room.");
      setRoomCode("");
      setError("");
      window.history.replaceState(null, "", window.location.pathname);
    };
    const onWord = (word: string) => setSecret(word);
    const onChoices = (nextChoices: string[]) => setChoices(nextChoices);
    const onChat = (message: ChatMessage) => setChat(current => [...current.slice(-99), message]);
    const onRajaRole = (role: RajaRole) => {
      setMyRajaRole(role);
      setChitOpen(false);
      setChorGuessId("");
      setSipahiGuessId("");
      setRajaFeedback("");
    };
    let resumePending = false;
    const resumeSavedRoom = () => {
      const savedSession = readRoomResumeSession();
      if (!savedSession || resumePending) return;
      resumePending = true;
      setJoining(true);
      setDialog(null);
      setError("");
      socket.emit("join", {
        name: savedSession.name,
        code: savedSession.code,
        gameType: savedSession.gameType,
        resumeToken: savedSession.token,
        resume: true,
      }, response => {
        resumePending = false;
        if (response.error || !response.code || !response.state ||
          response.state.gameType !== savedSession.gameType) {
          clearRoomResumeSession();
          setJoining(false);
          setJoined(false);
          setState(null);
          setPlayerId("");
          setName(savedSession.name);
          setRoomCode(savedSession.code);
          setSelectedGame(savedSession.gameType);
          setDialog("join");
          setError(response.error ?? "Could not restore the previous room.");
          return;
        }
        const restoredSession = {
          ...savedSession,
          code: response.code,
          token: response.resumeToken ?? savedSession.token,
        };
        saveRoomResumeSession(restoredSession);
        setJoining(false);
        setJoined(true);
        setName(savedSession.name);
        setRoomCode(response.code);
        setSelectedGame(response.state.gameType);
        setPlayerId(response.playerId ?? socket.id ?? "");
        setDialog(null);
        setGameResult(null);
        setError("");
        setHomeNotice("");
        setStrokes(response.strokes ?? []);
        setState(response.state);
        setSecondsLeft(response.state.ends);
        setEndsAt(Date.now() + response.state.ends * 1000);
        const roomUrl = new URL(window.location.href);
        roomUrl.searchParams.set("room", response.code);
        roomUrl.searchParams.set("game", response.state.gameType);
        window.history.replaceState(null, "", `${roomUrl.pathname}${roomUrl.search}`);
      });
    };

    socket.on("state", onState);
    socket.on("gameOver", onGameOver);
    socket.on("joinPending", onJoinPending);
    socket.on("joinRequest", onJoinRequest);
    socket.on("joinRequestClosed", onJoinRequestClosed);
    socket.on("playerReport", onPlayerReport);
    socket.on("kicked", onKicked);
    socket.on("stroke", onStroke);
    socket.on("undo", onUndo);
    socket.on("clear", onClear);
    socket.on("word", onWord);
    socket.on("choices", onChoices);
    socket.on("chat", onChat);
    socket.on("yourRajaRole", onRajaRole);
    socket.on("connect", resumeSavedRoom);
    if (socket.connected) resumeSavedRoom();
    const reconnectWhenVisible = () => {
      if (document.visibilityState === "visible" && !socket.connected) socket.connect();
    };
    document.addEventListener("visibilitychange", reconnectWhenVisible);
    window.addEventListener("pageshow", reconnectWhenVisible);
    return () => {
      socket.off("state", onState);
      socket.off("gameOver", onGameOver);
      socket.off("joinPending", onJoinPending);
      socket.off("joinRequest", onJoinRequest);
      socket.off("joinRequestClosed", onJoinRequestClosed);
      socket.off("playerReport", onPlayerReport);
      socket.off("kicked", onKicked);
      socket.off("stroke", onStroke);
      socket.off("undo", onUndo);
      socket.off("clear", onClear);
      socket.off("word", onWord);
      socket.off("choices", onChoices);
      socket.off("chat", onChat);
      socket.off("yourRajaRole", onRajaRole);
      socket.off("connect", resumeSavedRoom);
      document.removeEventListener("visibilitychange", reconnectWhenVisible);
      window.removeEventListener("pageshow", reconnectWhenVisible);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const pixelRatio = window.devicePixelRatio || 1;
    canvas.width = WIDTH * pixelRatio;
    canvas.height = HEIGHT * pixelRatio;
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    strokes.forEach(stroke => drawStroke(context, stroke));
  }, [strokes]);

  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [chat]);

  useEffect(() => {
    if (!joined) return;
    const onPopState = () => {
      setDialog("exit");
      window.history.pushState({ gameGuard: true }, "", window.location.href);
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.history.pushState({ gameGuard: true }, "", window.location.href);
    window.addEventListener("popstate", onPopState);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [joined]);

  useEffect(() => {
    if (!state || state.phase === "lobby") return;
    const timer = window.setInterval(() => {
      setSecondsLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [state?.phase, endsAt]);

  const currentState = state;
  const myPlayer = currentState?.players.find(player => player.id === playerId);
  const isDrawer = currentState?.drawer === playerId && currentState.phase === "draw";
  const canStart = currentState?.gameType === "movies" && currentState.phase === "lobby" &&
    currentState.host === playerId && currentState.players.length >= 2;
  const canStartRaja = currentState?.gameType === "raja" &&
    currentState.host === playerId && currentState.players.length === 4 &&
    (currentState.raja?.phase === "lobby" || currentState.raja?.phase === "finished");
  const guessLocked = !currentState || currentState.phase !== "draw" ||
    currentState.drawer === playerId || Boolean(myPlayer?.guessed);
  const displayedWord = isDrawer ? secret : currentState?.mask ?? "";
  const drawingPlayerName = currentState?.players.find(player => player.id === currentState.drawer)?.name;
  const leaderName = currentState?.players.find(player => player.id === currentState.host)?.name;
  const winningScore = gameResult?.standings[0]?.score;
  const winningPlayers = gameResult?.standings.filter(player => player.score === winningScore) ?? [];
  const currentJoinRequest = joinRequests[0];
  const rajaState = currentState?.raja;
  const rajaPlayers = currentState?.players ?? [];
  const guessCandidates = rajaPlayers.filter(player =>
    player.id !== rajaState?.rajaId && player.id !== rajaState?.mantriId);

  function joinGame(code: string | null, gameType: GameType = selectedGame, newSettings?: NewGameSettings): void {
    if (joining) return;
    setJoining(true);
    setJoinPending(false);
    setError("");
    setHomeNotice("");
    const resumeToken = createResumeToken();
    if (!socket.connected) socket.connect();
    socket.emit("join", { name, code, gameType, settings: newSettings, resumeToken }, (response: JoinResponse) => {
      setJoining(false);
      setJoinPending(false);
      if (response.error || !response.code) {
        setError(response.error ?? "Could not join the room.");
        return;
      }
      if (response.state?.gameType !== gameType) {
        socket.disconnect();
        setError("This room is not the selected game, or your local server is out of date. Restart the server and create a new room.");
        return;
      }
      setError("");
      setPlayerId(response.playerId ?? socket.id ?? "");
      setJoined(true);
      setSelectedGame(response.state.gameType);
      setMyRajaRole(null);
      setChitOpen(false);
      setHomeNotice("");
      setTransientNotice("");
      setModerationStatus("");
      setJoinRequests([]);
      setReportNotices([]);
      setChorGuessId("");
      setSipahiGuessId("");
      setRajaFeedback("");
      setGameResult(null);
      const resumeSession = {
        code: response.code,
        name,
        gameType: response.state.gameType,
        token: response.resumeToken ?? resumeToken,
      };
      saveRoomResumeSession(resumeSession);
      const roomUrl = new URL(window.location.href);
      roomUrl.searchParams.set("room", response.code);
      roomUrl.searchParams.set("game", response.state?.gameType ?? gameType);
      window.history.replaceState(null, "", `${roomUrl.pathname}${roomUrl.search}`);
      setDialog(null);
      setStrokes(response.strokes ?? []);
      if (response.state) {
        setState(response.state);
        setSecondsLeft(response.state.ends);
        setEndsAt(Date.now() + response.state.ends * 1000);
      }
    });
  }

  function clearRoomState(notice = ""): void {
    clearRoomResumeSession();
    setJoined(false);
    setDialog(null);
    setState(null);
    setGameResult(null);
    setPlayerId("");
    setStrokes([]);
    setChat([]);
    setSecret("");
    setChoices([]);
    setJoinRequests([]);
    setReportNotices([]);
    setReportTarget(null);
    setKickTarget(null);
    setTransientNotice("");
    setModerationStatus("");
    setMyRajaRole(null);
    setChitOpen(false);
    setChorGuessId("");
    setSipahiGuessId("");
    setRajaFeedback("");
    setHomeNotice(notice);
    setRoomCode("");
    window.history.replaceState(null, "", window.location.pathname);
  }

  function exitGame(): void {
    clearRoomState();
    socket.disconnect();
  }

  function submitRajaGuess(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!chorGuessId || !sipahiGuessId || chorGuessId === sipahiGuessId) {
      setRajaFeedback("Choose a different player for each role.");
      return;
    }
    socket.emit("submitRajaGuess", chorGuessId, sipahiGuessId, response => {
      setRajaFeedback(response.error ?? "");
    });
  }

  function advanceRajaRound(): void {
    setRajaFeedback("");
    socket.emit("nextRajaRound", response => {
      setRajaFeedback(response.error ?? "");
    });
  }

  function startRajaGame(): void {
    setGameResult(null);
    setRajaFeedback("");
    socket.emit("start");
  }

  function openRajaChit(): void {
    socket.emit("revealRajaChit", response => {
      if (response.error) {
        setRajaFeedback(response.error);
        return;
      }
      if (response.state) setState(response.state);
      setChitOpen(true);
    });
  }

  function answerJoinRequest(request: JoinRequest, allow: boolean): void {
    setJoinRequests(current => current.filter(item => item.requestId !== request.requestId));
    socket.emit("respondToJoin", request.requestId, allow);
  }

  function openKickDialog(player: PlayerView): void {
    setKickTarget(player);
    setModerationStatus("");
    setDialog("kick");
  }

  function confirmKick(): void {
    if (!kickTarget) return;
    const target = kickTarget;
    socket.emit("kickPlayer", target.id, response => {
      setDialog(null);
      setKickTarget(null);
      if (response.error) setModerationStatus(response.error);
      else setTransientNotice(`${target.name} was removed from the room.`);
    });
  }

  function openReportDialog(player: PlayerView): void {
    setReportTarget(player);
    setReportReason("inappropriate_name");
    setModerationStatus("");
    setDialog("report");
  }

  function submitReport(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!reportTarget) return;
    const target = reportTarget;
    socket.emit("reportPlayer", target.id, reportReason, response => {
      setDialog(null);
      setReportTarget(null);
      if (response.error) setModerationStatus(response.error);
      else setTransientNotice(`Your report about ${target.name} was sent privately to the leader.`);
    });
  }

  function submitChatOrGuess(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const input = event.currentTarget.elements.namedItem("guess");
    if (!(input instanceof HTMLInputElement) || !input.value.trim()) return;
    if (guessLocked) socket.emit("sendMessage", input.value);
    else socket.emit("guess", input.value);
    input.value = "";
  }

  async function copyInvite(): Promise<void> {
    try {
      const inviteUrl = new URL(window.location.href);
      inviteUrl.searchParams.set("game", currentState?.gameType ?? selectedGame);
      await navigator.clipboard.writeText(inviteUrl.toString());
      setTransientNotice("Invite link copied.");
    } catch (clipboardError) {
      console.error("Could not copy invite link.", clipboardError);
      setError("Could not copy the invite link. Copy the page URL from your browser.");
    }
  }

  function pointFromEvent(event: PointerEvent<HTMLCanvasElement>): [number, number] {
    const bounds = event.currentTarget.getBoundingClientRect();
    return [
      Math.max(0, Math.min(WIDTH, (event.clientX - bounds.left) * WIDTH / bounds.width)),
      Math.max(0, Math.min(HEIGHT, (event.clientY - bounds.top) * HEIGHT / bounds.height)),
    ];
  }

  function startStroke(event: PointerEvent<HTMLCanvasElement>): void {
    if (!isDrawer) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    lastPoint.current = pointFromEvent(event);
    currentStrokeId.current = `${socket.id ?? "client"}-${Date.now()}-${++strokeSequence.current}`;
  }

  function continueStroke(event: PointerEvent<HTMLCanvasElement>): void {
    const previous = lastPoint.current;
    const strokeId = currentStrokeId.current;
    if (!previous || !strokeId || !isDrawer) return;
    const next = pointFromEvent(event);
    const stroke: Stroke = {
      strokeId,
      p: [previous[0], previous[1], next[0], next[1]],
      c: colour,
      w: brushSize,
    };
    const context = canvasRef.current?.getContext("2d");
    if (context) drawStroke(context, stroke);
    socket.emit("stroke", stroke);
    setStrokes(current => [...current, stroke]);
    lastPoint.current = next;
  }

  function clearStroke(): void {
    lastPoint.current = null;
    currentStrokeId.current = null;
    setStrokes([]);
    socket.emit("clear");
  }

  function undoLastStroke(): void {
    if (!strokes.length) return;
    lastPoint.current = null;
    currentStrokeId.current = null;
    socket.emit("undo");
  }

  function renderStatus(): string {
    if (!currentState || currentState.phase === "lobby") {
      return "Waiting for the leader to start · 2 or more players";
    }

    if (currentState.phase === "pick") {
      return currentState.drawer === playerId ? "Choose a film to draw" : "The drawer is choosing a film";
    }
    if (currentState.phase === "break") return "Turn complete · next drawer coming up";
    return `Round ${currentState.round} of ${currentState.rounds} · ${secondsLeft}s`;
  }

  return (
    <main className={`shell ${joined ? "" : "shell-home"}`}>
      <header>
        <div className="brand">
          <h1>Doodlewood</h1>
          <p>Indian movie and classic party games</p>
        </div>
        <div className="brand-mark" aria-hidden="true">🎬</div>
      </header>

      {!joined ? (
        <>
          <section className="lobby">
            <h2>Choose your game</h2>
            <p>Pick a game and invite your friends to play.</p>
            <div className="game-select-cards">
              <article className="game-select-card">
                <span aria-hidden="true" className="game-select-icon">🎬</span>
                <h3>Movie Name Guessing</h3>
                <p>Draw Bollywood movie clues and guess the film.</p>
                <div className="game-select-actions">
                  <button className="new-game-button" onClick={() => {
                    setSelectedGame("movies");
                    setError("");
                    setDialog("new");
                  }} type="button">Create room</button>
                  <button className="join-game-button" onClick={() => {
                    setSelectedGame("movies");
                    setError("");
                    setDialog("join");
                  }} type="button">Join room</button>
                </div>
              </article>
              <article className="game-select-card">
                <span aria-hidden="true" className="game-select-icon">🪷</span>
                <h3>Raja Mantri Chor Sipahi</h3>
                <p>Deal the chits, reveal Raja and let Mantri make the call.</p>
                <div className="game-select-actions">
                  <button className="new-game-button" onClick={() => {
                    setSelectedGame("raja");
                    setError("");
                    setDialog("new");
                  }} type="button">Create room</button>
                  <button className="join-game-button" onClick={() => {
                    setSelectedGame("raja");
                    setError("");
                    setDialog("join");
                  }} type="button">Join room</button>
                </div>
              </article>
            </div>
            {homeNotice && <p className="home-notice" role="status">{homeNotice}</p>}
          </section>
          <footer className="production-credit">A Nilay Kulkarni Production</footer>
        </>
      ) : (
        <section className="game">
          <div className="game-titlebar">
            <div className="game-title-icon">{currentState?.gameType === "raja" ? "🪷" : <Icon name="film" size={25} />}</div>
            <div className="game-title-copy">
              <span className="game-eyebrow">{currentState?.gameType === "raja" ? "THE CLASSIC CHIT GAME" : "FRIENDS' MOVIE NIGHT"}</span>
              <h2>{currentState?.gameType === "raja" ? "Raja Mantri Chor Sipahi" : "Draw it. Guess it."}</h2>
            </div>
            <span className="live-badge"><span className="live-dot" />ROOM LIVE</span>
          </div>
          {currentState?.gameType === "raja" ? (
            <section aria-label="Raja Mantri Chor Sipahi game" className="raja-panel">
              <div className="raja-round-heading">
                <div>
                  <span className="game-eyebrow">THE PAPER CHITS ARE READY</span>
                  <h2>Round {rajaState?.round ?? 0} of {currentState.rounds}</h2>
                </div>
                <span className="raja-player-count">{currentState.players.length} / 4 players</span>
              </div>
              <div className="raja-announcements">
                <div className="raja-announcement raja-announcement-king">
                  <span>RAJA</span>
                  <strong>{rajaPlayers.find(player => player.id === rajaState?.rajaId)?.name ?? "Secret until opened"}</strong>
                </div>
                <div className="raja-announcement">
                  <span>MANTRI</span>
                  <strong>{rajaPlayers.find(player => player.id === rajaState?.mantriId)?.name ?? "Secret until opened"}</strong>
                </div>
              </div>

              {rajaState?.phase === "lobby" && (
                <div className="raja-waiting">
                  <p>Four players are needed to deal the chits. Bots won’t fill empty seats.</p>
                  <button className="new-game-button" disabled={!canStartRaja} onClick={startRajaGame} type="button">
                    {rajaState.round > 0 ? "Start new match" : "Start the game"}
                  </button>
                  {currentState.host !== playerId && currentState.players.length === 4 && (
                    <p className="raja-player-needed">Waiting for {leaderName ?? "the room leader"} to start the game.</p>
                  )}
                  {currentState.players.length < 4 && (
                    <p className="raja-player-needed" role="status">
                      Waiting for {4 - currentState.players.length} more {4 - currentState.players.length === 1 ? "player" : "players"}.
                    </p>
                  )}
                  <p className="raja-scoring-note">Raja 1000 · Sipahi 500 · Mantri 800 for both correct · Chor 800 if not caught</p>
                </div>
              )}

              {rajaState?.phase === "guessing" && (
                <div className="chit-table">
                  <p className="chit-instructions">Open your own chit to see your role. The Raja and Mantri are announced when they open theirs.</p>
                  {myRajaRole ? (
                    <button
                      aria-label={chitOpen ? `Your role is ${myRajaRole}` : "Open your secret role chit"}
                      className={`role-chit ${chitOpen ? "role-chit-open" : "role-chit-closed"}`}
                      disabled={chitOpen}
                      onClick={openRajaChit}
                      type="button"
                    >
                      <span className="chit-brand">SECRET CHIT</span>
                      {chitOpen ? (
                        <>
                          <span className="chit-role-label">YOUR ROLE</span>
                          <span className="chit-handwriting">{myRajaRole}</span>
                        </>
                      ) : (
                        <>
                          <span className="chit-seal">✦</span>
                          <span className="chit-open-prompt">Tap to unfold</span>
                        </>
                      )}
                    </button>
                  ) : (
                    <div className="role-chit role-chit-closed chit-waiting" role="status">Your chit is being dealt…</div>
                  )}

                  {myRajaRole === "Mantri" && chitOpen && rajaState.rajaId && rajaState.mantriId ? (
                    <form className="raja-guess-form" onSubmit={submitRajaGuess}>
                      <h3>Raja asks: who are Chor and Sipahi?</h3>
                      <p>Mark both players. Name both correctly to earn 800 points.</p>
                      <label className="modal-field">
                        <span>Chor</span>
                        <select onChange={event => setChorGuessId(event.target.value)} value={chorGuessId}>
                          <option value="">Choose a player</option>
                          {guessCandidates.map(player => <option key={player.id} value={player.id}>{player.name}</option>)}
                        </select>
                      </label>
                      <label className="modal-field">
                        <span>Sipahi</span>
                        <select onChange={event => setSipahiGuessId(event.target.value)} value={sipahiGuessId}>
                          <option value="">Choose a different player</option>
                          {guessCandidates.filter(player => player.id !== chorGuessId)
                            .map(player => <option key={player.id} value={player.id}>{player.name}</option>)}
                        </select>
                      </label>
                      <button className="new-game-button" disabled={!chorGuessId || !sipahiGuessId} type="submit">Submit both guesses</button>
                    </form>
                  ) : (
                    <p className="raja-waiting-copy" aria-live="polite">
                      {myRajaRole === "Mantri"
                        ? !chitOpen
                          ? "Open your chit to make your selections."
                          : "Waiting for the Raja to open their chit."
                        : "The Mantri is deciding. Keep your role secret!"}
                    </p>
                  )}
                </div>
              )}

              {(rajaState?.phase === "reveal" || rajaState?.phase === "finished") && rajaState.result && (
                <div className="raja-reveal">
                  <div className={`raja-verdict ${rajaState.result.correct ? "raja-verdict-correct" : "raja-verdict-wrong"}`}>
                    <strong>{rajaState.result.correct ? "Both roles identified!" : "The guess was not quite right."}</strong>
                    <span>{rajaState.result.correct ? "Mantri earns 800 points." : "Mantri earns 0; Chor escapes with 800 points."}</span>
                  </div>
                  <p className="raja-guess-summary">
                    Chor: {rajaPlayers.find(player => player.id === rajaState.result?.chorGuessId)?.name}
                    {" · "}
                    Sipahi: {rajaPlayers.find(player => player.id === rajaState.result?.sipahiGuessId)?.name}
                  </p>
                  <div className="revealed-chits">
                    {rajaState.result.roles.map(player => (
                      <div className="revealed-chit" key={player.playerId}>
                        <span>{player.name}</span>
                        <strong className="chit-handwriting">{player.role}</strong>
                        <small>+{player.role === "Raja" ? 1000
                          : player.role === "Sipahi" ? 500
                            : player.role === "Mantri" ? (rajaState.result?.correct ? 800 : 0)
                              : rajaState.result?.correct ? 0 : 800} pts</small>
                      </div>
                    ))}
                  </div>
                  {currentState.host === playerId && rajaState.phase === "reveal" && (
                    <button className="new-game-button" onClick={advanceRajaRound} type="button">
                      {rajaState.round < currentState.rounds ? "Deal next round" : "See final standings"}
                    </button>
                  )}
                  {rajaState.phase === "finished" && (
                    <button className="new-game-button" disabled={!canStartRaja} onClick={startRajaGame} type="button">Start a new match</button>
                  )}
                </div>
              )}
              {rajaFeedback && <p className="error" role="status">{rajaFeedback}</p>}
            </section>
          ) : (
          <div className="drawing-panel">
            <div className="canvas-kicker">
              <span>THE SKETCHBOARD</span>
              {currentState?.phase === "draw" && <span className="round-chip">ROUND {currentState.round} / {currentState.rounds}</span>}
            </div>
            {(currentState?.phase === "pick" || currentState?.phase === "draw") && drawingPlayerName && (
              <div aria-live="polite" className="drawing-announcement">
                <span><strong>{drawingPlayerName}</strong> {currentState.phase === "pick" ? "is choosing a film" : "is drawing"}</span>
                <span aria-hidden="true" className="drawing-wave">
                  <i />
                  <i />
                  <i />
                </span>
              </div>
            )}
            <div className="canvas-head">
              <div className="status" aria-live="polite">
                <span className="leader-badge"><Icon name="crown" />Leader: {leaderName ?? "—"}</span>
                <span className={`phase-badge phase-${currentState?.phase ?? "lobby"}`}>
                  <Icon name={currentState?.phase === "draw" ? "clock" : "film"} />
                  {renderStatus()}
                </span>
              </div>
              <div className="word" aria-live="polite">{displayedWord}</div>
            </div>
            <div className="choices">
              {choices.map((choice, index) => (
                <button key={`${choice}-${index}`} onClick={() => socket.emit("choose", index)}>
                  {choice}
                </button>
              ))}
            </div>
            <div className="canvas-wrap">
              <canvas
                aria-label="Shared drawing canvas"
                height={HEIGHT}
                onPointerCancel={() => { lastPoint.current = null; currentStrokeId.current = null; }}
                onPointerDown={startStroke}
                onPointerMove={continueStroke}
                onPointerUp={() => { lastPoint.current = null; currentStrokeId.current = null; }}
                ref={canvasRef}
                width={WIDTH}
              />
            </div>
            {isDrawer && (
              <div className="tools">
                <label className="colour-control">
                  <Icon name="palette" />
                  <span>Pen color</span>
                  <input aria-label="Pen color" onChange={event => setColour(event.target.value)} type="color" value={colour} />
                </label>
                <label className="size-control">
                  <span>Pen size</span>
                  <input
                    aria-label="Pen size"
                    max={30}
                    min={2}
                    onChange={event => setBrushSize(Number(event.target.value))}
                    type="range"
                    value={brushSize}
                  />
                </label>
                <button className="undo-button" disabled={!strokes.length} onClick={undoLastStroke} type="button">
                  <Icon name="undo" />Undo
                </button>
                <button className="clear-button" onClick={clearStroke} type="button"><Icon name="eraser" />Clear drawing</button>
              </div>
            )}
          </div>
          )}

          <aside className="side-panel">
            <div className="side-heading">
              <span className="side-heading-icon"><Icon name="message" /></span>
              <div><h2>Room chat</h2><p>{currentState?.gameType === "raja" ? "Cheer on the Mantri and players" : "Guess the film and cheer each other on"}</p></div>
              <span className="live-dot" aria-label="Live" />
            </div>
            <div className="room-actions">
              <button className="invite-button" onClick={() => void copyInvite()} type="button"><Icon name="link" />Copy invite link</button>
              {currentState?.gameType === "movies" && currentState.phase === "lobby" && currentState.host === playerId && (
                <button className="start-button" disabled={!canStart} onClick={() => socket.emit("start")} type="button">
                  <Icon name="play" />
                  Start game
                </button>
              )}
            </div>
            <div className="room-summary">
              <span><Icon name="users" />{currentState?.players.length ?? 0}/{currentState?.maxPlayers ?? 0}</span>
              {currentState?.gameType === "movies" && <span><Icon name="clock" />{currentState?.drawSeconds ?? 0}s turns</span>}
              <span><Icon name="film" />{currentState?.rounds ?? 0} rounds</span>
            </div>
            {error && <p className="error invite-feedback" role="status">{error}</p>}
            {moderationStatus && <p className="moderation-status" role="status">{moderationStatus}</p>}
            {transientNotice && <p className="transient-notice" role="status">{transientNotice}</p>}
            {reportNotices.length > 0 && (
              <section aria-label="Private reports" className="report-notices">
                <h3>Private reports</h3>
                {reportNotices.map((report, index) => (
                  <div className="report-notice" key={`${report.reporterName}-${report.targetName}-${index}`}>
                    <p>
                      <strong>{report.reporterName}</strong> reported <strong>{report.targetName}</strong>
                      {" · "}{REPORT_REASONS.find(reason => reason.value === report.reason)?.label}
                    </p>
                    <button onClick={() => setReportNotices(current => current.filter((_, itemIndex) => itemIndex !== index))} type="button">
                      Dismiss
                    </button>
                  </div>
                ))}
              </section>
            )}
            <div aria-live="polite" className="chat-log" ref={logRef}>
              {chat.map((message, index) => (
                <div className={message.type} key={`${index}-${message.text}`}>{message.text}</div>
              ))}
            </div>
            <div aria-label="Quick emoji reactions" className="emoji-picker" role="group">
              {QUICK_EMOJIS.map(({ emoji, label }) => (
                <button
                  aria-label={`Send ${label} reaction`}
                  key={emoji}
                  onClick={() => socket.emit("sendMessage", emoji)}
                  title={label}
                  type="button"
                >
                  {emoji}
                </button>
              ))}
            </div>
            <form className="guess-form" onSubmit={submitChatOrGuess}>
              <input
                autoComplete="off"
                maxLength={80}
                name="guess"
                placeholder={guessLocked ? "Send a chat message" : "Type your guess"}
              />
              <button type="submit"><Icon name="send" />Send</button>
            </form>
            <div className="score-heading">
              <span className="score-heading-icon"><Icon name="trophy" /></span>
              <h3>Scoreboard</h3>
              <span>{currentState?.players.length ?? 0} players</span>
            </div>
            <ol className="players">
              {currentState?.players.map(player => (
                <li className={player.id === currentState.drawer ? "player-drawing" : ""} key={player.id}>
                  <span>
                    {player.name}
                    {player.id === currentState.host && <small className="player-tag leader-tag"><Icon name="crown" />Leader</small>}
                    {player.id === currentState.drawer && <small className="player-tag drawing-tag">Drawing</small>}
                    {player.guessed && player.id !== currentState.drawer && <small className="player-tag guessed-tag">Guessed</small>}
                    {!player.connected && <small className="player-tag disconnected-tag">Reconnecting</small>}
                  </span>
                  {player.id !== playerId && (
                    <div className="player-actions">
                      {currentState.host === playerId && (
                        <button className="kick-player-button" onClick={() => openKickDialog(player)} type="button">Kick</button>
                      )}
                      <button className="report-player-button" onClick={() => openReportDialog(player)} type="button">Report</button>
                    </div>
                  )}
                  <strong>{player.score}</strong>
                </li>
              ))}
            </ol>
          </aside>
        </section>
      )}

      {dialog && (
        <div
          className="modal-backdrop"
          onKeyDown={event => {
            if (event.key === "Escape" && dialog !== "exit" && !(dialog === "join" && joinPending)) {
              setDialog(null);
            }
          }}
        >
          {dialog === "new" && (
            <section aria-labelledby="new-game-title" aria-modal="true" className="modal" role="dialog">
              <h2 id="new-game-title">Create {selectedGame === "raja" ? "Raja Mantri Chor Sipahi" : "Movie Name Guessing"} room</h2>
              <p>{selectedGame === "raja" ? "Exactly four players are needed. Choose how many rounds to play." : "Choose the rules, then invite your friends."}</p>
              <form onSubmit={event => {
                event.preventDefault();
                joinGame(null, selectedGame, {
                  ...settings,
                  maxPlayers: selectedGame === "raja" ? 4 : settings.maxPlayers,
                });
              }}>
                <label className="modal-field">
                  <span>Your nickname</span>
                  <input autoComplete="nickname" maxLength={16} onChange={event => setName(event.target.value)} required value={name} />
                </label>
                {selectedGame === "movies" ? (
                  <>
                    <label className="modal-field">
                      <span>Time to guess</span>
                      <select
                        onChange={event => setSettings(current => ({ ...current, drawSeconds: Number(event.target.value) }))}
                        value={settings.drawSeconds}
                      >
                        {Array.from({ length: 10 }, (_, index) => index + 1).map(minutes => (
                          <option key={minutes} value={minutes * 60}>
                            {minutes} {minutes === 1 ? "minute" : "minutes"}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="modal-field">
                      <span>Player limit</span>
                      <select
                        onChange={event => setSettings(current => ({ ...current, maxPlayers: Number(event.target.value) }))}
                        value={settings.maxPlayers}
                      >
                        {Array.from({ length: 9 }, (_, index) => index + 2).map(count => (
                          <option key={count} value={count}>{count} players</option>
                        ))}
                      </select>
                    </label>
                  </>
                ) : (
                  <p className="four-player-note">Four human players · no bots</p>
                )}
                <label className="modal-field">
                  <span>{selectedGame === "raja" ? "Rounds per match" : "Rounds"}</span>
                  <select onChange={event => setSettings(current => ({ ...current, rounds: Number(event.target.value) }))} value={settings.rounds}>
                    {[1, 2, 3, 4, 5].map(roundCount => (
                      <option key={roundCount} value={roundCount}>{roundCount} {roundCount === 1 ? "round" : "rounds"}</option>
                    ))}
                  </select>
                </label>
                {error && <p className="error" role="status">{error}</p>}
                <div className="modal-actions">
                  <button className="join-game-button" onClick={() => setDialog(null)} type="button">Cancel</button>
                  <button className="new-game-button" disabled={joining} type="submit">
                    {joining ? "Creating…" : "Create room"}
                  </button>
                </div>
              </form>
            </section>
          )}

          {dialog === "join" && (
            <section aria-labelledby="join-game-title" aria-modal="true" className="modal" role="dialog">
              <h2 id="join-game-title">Join {selectedGame === "raja" ? "Raja Mantri Chor Sipahi" : "Movie Name Guessing"}</h2>
              <p>Enter your name and the room code from your friend.</p>
              <form onSubmit={event => { event.preventDefault(); joinGame(roomCode.trim().toUpperCase()); }}>
                <label className="modal-field">
                  <span>Your nickname</span>
                  <input autoComplete="nickname" maxLength={16} onChange={event => setName(event.target.value)} required value={name} />
                </label>
                <label className="modal-field">
                  <span>Room code</span>
                  <input autoCapitalize="characters" maxLength={8} onChange={event => setRoomCode(event.target.value.toUpperCase())} required value={roomCode} />
                </label>
                {error && <p className={joinPending ? "pending-status" : "error"} role="status">{error}</p>}
                <div className="modal-actions">
                  <button
                    className="join-game-button"
                    disabled={joining && !joinPending}
                    onClick={() => {
                      if (joinPending) socket.emit("cancelJoin");
                      setJoining(false);
                      setJoinPending(false);
                      setDialog(null);
                    }}
                    type="button"
                  >
                    {joinPending ? "Cancel request" : "Cancel"}
                  </button>
                  <button className="new-game-button" disabled={joining} type="submit">
                    {joinPending ? "Waiting for approval…" : joining ? "Joining…" : "Join game"}
                  </button>
                </div>
              </form>
            </section>
          )}

          {dialog === "exit" && (
            <section aria-labelledby="exit-game-title" aria-modal="true" className="modal" role="alertdialog">
              <h2 id="exit-game-title">Leave this game?</h2>
              <p>You’ll leave the room and may lose your turn. Are you sure?</p>
              <div className="modal-actions">
                <button className="join-game-button" onClick={() => setDialog(null)} type="button">Stay in game</button>
                <button className="exit-button" onClick={exitGame} type="button">Leave game</button>
              </div>
            </section>
          )}

          {dialog === "kick" && kickTarget && (
            <section aria-labelledby="kick-player-title" aria-modal="true" className="modal" role="alertdialog">
              <h2 id="kick-player-title">Remove {kickTarget.name}?</h2>
              <p>They’ll be removed from this room. If they request to rejoin, you can deny the request.</p>
              <div className="modal-actions">
                <button className="join-game-button" onClick={() => { setDialog(null); setKickTarget(null); }} type="button">Cancel</button>
                <button className="exit-button" onClick={confirmKick} type="button">Kick player</button>
              </div>
            </section>
          )}

          {dialog === "report" && reportTarget && (
            <section aria-labelledby="report-player-title" aria-modal="true" className="modal" role="dialog">
              <h2 id="report-player-title">Report {reportTarget.name}</h2>
              <p>This report will be sent privately to the room leader and won’t be saved.</p>
              <form onSubmit={submitReport}>
                <label className="modal-field">
                  <span>Reason</span>
                  <select onChange={event => setReportReason(event.target.value as ReportReason)} value={reportReason}>
                    {REPORT_REASONS.map(reason => (
                      <option key={reason.value} value={reason.value}>{reason.label}</option>
                    ))}
                  </select>
                </label>
                <div className="modal-actions">
                  <button className="join-game-button" onClick={() => { setDialog(null); setReportTarget(null); }} type="button">Cancel</button>
                  <button className="new-game-button" type="submit">Send report</button>
                </div>
              </form>
            </section>
          )}
        </div>
      )}

      {gameResult && (
        <div className="modal-backdrop results-backdrop">
          <section aria-labelledby="game-results-title" aria-modal="true" className="modal results-modal" role="dialog">
            <div className="results-trophy"><Icon name="trophy" size={30} /></div>
            <p className="results-kicker">{gameResult.reason}</p>
            <h2 id="game-results-title">And the winner is…</h2>
            <div className="results-winner">
              <strong>{winningPlayers.map(player => player.name).join(" & ") || "No winner"}</strong>
              {winningScore !== undefined && <span>{winningScore} points</span>}
            </div>
            <ol className="results-scores">
              {gameResult.standings.map((player, index) => (
                <li key={`${player.name}-${index}`}>
                  <span className="results-rank">{index + 1}</span>
                  <span className="results-name">{player.name}</span>
                  <strong>{player.score} pts</strong>
                </li>
              ))}
            </ol>
            <div className="modal-actions">
              <button className="new-game-button" onClick={() => setGameResult(null)} type="button">Back to room</button>
            </div>
          </section>
        </div>
      )}

      {currentJoinRequest && joined && currentState?.host === playerId && (
        <div className="modal-backdrop join-request-backdrop">
          <section aria-labelledby="join-request-title" aria-modal="true" className="modal join-request-modal" role="dialog">
            <p className="results-kicker">ROOM ACCESS</p>
            <h2 id="join-request-title">Join request</h2>
            <p><strong>{currentJoinRequest.playerName}</strong> wants to join your game.</p>
            <p className="join-request-note">Only allow people you want in the room.</p>
            <div className="modal-actions">
              <button className="exit-button" onClick={() => answerJoinRequest(currentJoinRequest, false)} type="button">Deny</button>
              <button className="new-game-button" onClick={() => answerJoinRequest(currentJoinRequest, true)} type="button">Allow</button>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}

export default App;
