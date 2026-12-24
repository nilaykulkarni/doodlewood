export type Phase = "lobby" | "pick" | "draw" | "break";

export interface PlayerView {
  id: string;
  name: string;
  score: number;
  guessed: boolean;
}

export interface RoomState {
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
  p: [number, number, number, number];
  c: string;
  w: number;
}

export interface ChatMessage {
  text: string;
  type: string;
}

export interface JoinData {
  name: string;
  code: string | null;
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
  strokes?: Stroke[];
  state?: RoomState;
}

export interface ClientToServerEvents {
  join: (data: JoinData, reply: (response: JoinResponse) => void) => void;
  start: () => void;
  choose: (index: number) => void;
  stroke: (stroke: Stroke) => void;
  clear: () => void;
  guess: (text: string) => void;
}

export interface ServerToClientEvents {
  state: (state: RoomState) => void;
  stroke: (stroke: Stroke) => void;
  clear: () => void;
  word: (word: string) => void;
  choices: (choices: string[]) => void;
  chat: (message: ChatMessage) => void;
}
