export type Phase = "lobby" | "pick" | "draw" | "break";
export type GameType = "movies" | "raja";
export type RajaRole = "Raja" | "Mantri" | "Chor" | "Sipahi";
export type RajaPhase = "lobby" | "guessing" | "reveal" | "finished";

export interface RajaRoleReveal {
  playerId: string;
  name: string;
  role: RajaRole;
}

export interface RajaRoundResult {
  chorGuessId: string;
  sipahiGuessId: string;
  correct: boolean;
  roles: RajaRoleReveal[];
}

export interface RajaRoomState {
  phase: RajaPhase;
  round: number;
  rajaId?: string;
  mantriId?: string;
  result?: RajaRoundResult;
}

export interface PlayerView {
  id: string;
  name: string;
  score: number;
  guessed: boolean;
  connected: boolean;
}

export interface RoomState {
  gameType: GameType;
  raja?: RajaRoomState;
  players: PlayerView[];
  host?: string;
  drawer?: string;
  phase: Phase;
  round: number;
  rounds: number;
  drawSeconds: number;
  maxPlayers: number;
  ends: number;
  mask: string;
}

export interface Stroke {
  strokeId: string;
  p: [number, number, number, number];
  c: string;
  w: number;
}

export interface GameResult {
  reason: string;
  standings: Array<{ name: string; score: number }>;
}

export interface ChatMessage {
  text: string;
  type: string;
}

export interface JoinData {
  name: string;
  code: string | null;
  resumeToken?: string;
  resume?: boolean;
  gameType?: GameType;
  settings?: NewGameSettings;
}

export interface NewGameSettings {
  drawSeconds: number;
  maxPlayers: number;
  rounds: number;
}

export interface JoinResponse {
  error?: string;
  code?: string;
  playerId?: string;
  resumeToken?: string;
  strokes?: Stroke[];
  state?: RoomState;
}

export interface JoinRequest {
  requestId: string;
  playerName: string;
}

export type ReportReason = "inappropriate_name" | "harassment" | "spam" | "other";

export interface PlayerReportNotice {
  reporterName: string;
  targetName: string;
  reason: ReportReason;
}

export interface ActionResponse {
  error?: string;
}

export interface RajaChitResponse extends ActionResponse {
  state?: RoomState;
}

export interface ClientToServerEvents {
  join: (data: JoinData, reply: (response: JoinResponse) => void) => void;
  cancelJoin: () => void;
  respondToJoin: (requestId: string, allow: boolean) => void;
  start: () => void;
  choose: (index: number) => void;
  stroke: (stroke: Stroke) => void;
  undo: () => void;
  clear: () => void;
  guess: (text: string) => void;
  sendMessage: (text: string) => void;
  revealRajaChit: (reply: (response: RajaChitResponse) => void) => void;
  submitRajaGuess: (chorId: string, sipahiId: string, reply: (response: ActionResponse) => void) => void;
  nextRajaRound: (reply: (response: ActionResponse) => void) => void;
  kickPlayer: (targetId: string, reply: (response: ActionResponse) => void) => void;
  reportPlayer: (targetId: string, reason: ReportReason, reply: (response: ActionResponse) => void) => void;
}

export interface ServerToClientEvents {
  state: (state: RoomState) => void;
  gameOver: (result: GameResult) => void;
  joinPending: () => void;
  joinRequest: (request: JoinRequest) => void;
  joinRequestClosed: (requestId: string) => void;
  stroke: (stroke: Stroke) => void;
  undo: (strokeId: string) => void;
  clear: () => void;
  word: (word: string) => void;
  choices: (choices: string[]) => void;
  chat: (message: ChatMessage) => void;
  kicked: (acknowledge: () => void) => void;
  playerReport: (report: PlayerReportNotice) => void;
  yourRajaRole: (role: RajaRole) => void;
}
