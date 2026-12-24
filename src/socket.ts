import { io } from "socket.io-client";
import type { Socket } from "socket.io-client";
import type { ClientToServerEvents, ServerToClientEvents } from "./types";

export const socket = io() as Socket<ServerToClientEvents, ClientToServerEvents>;
