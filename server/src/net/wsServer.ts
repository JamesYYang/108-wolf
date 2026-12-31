import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { clientMessageSchema } from '@wolf/shared';
import type { ServerMessage, TimerConfig } from '@wolf/shared';
import type { LLMClient } from '../ai/llmGateway';
import { GameSession } from '../session/gameSession';

export interface WsServerOptions {
  port?: number;
  host?: string;
  llm: LLMClient;
  timers?: Partial<TimerConfig>;
  streamDelayMs?: number;
  turnDelayMs?: number;
  judgeCooldownMs?: number;
  roomIdleCleanupMs?: number;
}

interface RoomEntry {
  session: GameSession;
  socketsByPlayer: Map<string, Set<WebSocket>>;
}

interface ConnInfo {
  connId: string;
  roomCode: string | null;
  playerId: string | null;
}

const FALLBACK_TEXT = 'AI 水浒狼人杀服务端运行中（前端构建产物未挂载）';
const INVALID_MSG = '消息格式不合法或超出长度限制';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export class WsServer {
  private readonly opts: WsServerOptions;
  private readonly rooms = new Map<string, RoomEntry>();
  private readonly connInfos = new WeakMap<WebSocket, ConnInfo>();
  private readonly aliveMap = new WeakMap<WebSocket, boolean>();
  private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private httpServer!: http.Server;
  private wss!: WebSocketServer;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(opts: WsServerOptions) {
    this.opts = opts;
  }

  start(): Promise<number> {
    this.httpServer = http.createServer((req, res) => this.handleHttp(req, res));
    this.wss = new WebSocketServer({ server: this.httpServer, maxPayload: 16 * 1024 });
    this.wss.on('connection', ws => this.onConnection(ws));

    this.heartbeat = setInterval(() => {
      for (const ws of this.wss.clients) {
        if (this.aliveMap.get(ws) === false) {
          ws.terminate();
          continue;
        }
        this.aliveMap.set(ws, false);
        try { ws.ping(); } catch { /* ignore */ }
      }
    }, 20_000);

    const port = this.opts.port ?? 3001;
    const host = this.opts.host || '0.0.0.0';
    return new Promise<number>((resolve, reject) => {
      const onError = (err: Error) => {
        if (this.heartbeat) {
          clearInterval(this.heartbeat);
          this.heartbeat = null;
        }
        try { this.wss.close(); } catch { /* ignore */ }
        reject(err);
      };
      this.httpServer.once('error', onError);
      this.httpServer.listen(port, host, () => {
        this.httpServer.off('error', onError);
        this.httpServer.on('error', () => { /* 避免监听后异常导致进程崩溃 */ });
        const addr = this.httpServer.address();
        resolve(typeof addr === 'object' && addr !== null ? addr.port : port);
      });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    for (const t of this.idleTimers.values()) clearTimeout(t);
    this.idleTimers.clear();
    for (const entry of this.rooms.values()) {
      entry.session.dispose();
    }
    this.rooms.clear();

    if (this.wss) {
      for (const c of this.wss.clients) {
        try { c.terminate(); } catch { /* ignore */ }
      }
      await new Promise<void>(resolve => {
        try { this.wss.close(() => resolve()); } catch { resolve(); }
      });
    }
    if (this.httpServer) {
      await new Promise<void>(resolve => {
        if (!this.httpServer.listening) return resolve();
        try { this.httpServer.close(() => resolve()); } catch { resolve(); }
      });
    }
  }

  private onConnection(ws: WebSocket): void {
    this.connInfos.set(ws, { connId: randomUUID(), roomCode: null, playerId: null });
    this.aliveMap.set(ws, true);
    ws.on('pong', () => this.aliveMap.set(ws, true));
    ws.on('message', data => {
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
      this.onRawMessage(ws, text);
    });
    ws.on('close', () => this.detachSocket(ws));
    ws.on('error', () => { /* 忽略单连接错误，close 事件会清理绑定 */ });
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try { ws.send(JSON.stringify(msg)); } catch { /* ignore */ }
  }

  private sendError(ws: WebSocket, message: string): void {
    this.send(ws, { type: 'error', message });
  }

  private hasAnySocket(entry: RoomEntry): boolean {
    for (const set of entry.socketsByPlayer.values()) {
      if (set.size > 0) return true;
    }
    return false;
  }

  private clearIdleTimer(roomCode: string): void {
    const t = this.idleTimers.get(roomCode);
    if (t) {
      clearTimeout(t);
      this.idleTimers.delete(roomCode);
    }
  }

  private createRoom(roomCode: string): RoomEntry {
    const entry: RoomEntry = {
      session: null as unknown as GameSession,
      socketsByPlayer: new Map(),
    };
    entry.session = new GameSession({
      roomCode,
      llm: this.opts.llm,
      timers: this.opts.timers,
      streamDelayMs: this.opts.streamDelayMs,
      turnDelayMs: this.opts.turnDelayMs,
      judgeCooldownMs: this.opts.judgeCooldownMs,
      callbacks: {
        sendToPlayer: (playerId, msg) => {
          const set = entry.socketsByPlayer.get(playerId);
          if (!set) return;
          for (const ws of set) this.send(ws, msg);
        },
        broadcast: msg => {
          const seen = new Set<WebSocket>();
          for (const set of entry.socketsByPlayer.values()) {
            for (const ws of set) {
              if (seen.has(ws)) continue;
              seen.add(ws);
              this.send(ws, msg);
            }
          }
        },
      },
    });
    this.rooms.set(roomCode, entry);
    return entry;
  }

  private attachSocket(ws: WebSocket, entry: RoomEntry, roomCode: string, playerId: string): void {
    const info = this.connInfos.get(ws)!;
    if (info.roomCode === roomCode && info.playerId === playerId) {
      let set = entry.socketsByPlayer.get(playerId);
      if (!set) {
        set = new Set();
        entry.socketsByPlayer.set(playerId, set);
      }
      set.add(ws);
      this.clearIdleTimer(roomCode);
      return;
    }
    this.detachSocket(ws);
    this.clearIdleTimer(roomCode);
    info.roomCode = roomCode;
    info.playerId = playerId;
    let set = entry.socketsByPlayer.get(playerId);
    if (!set) {
      set = new Set();
      entry.socketsByPlayer.set(playerId, set);
    }
    set.add(ws);
  }

  private detachSocket(ws: WebSocket): void {
    const info = this.connInfos.get(ws);
    if (!info || !info.roomCode || !info.playerId) return;
    const roomCode = info.roomCode;
    const playerId = info.playerId;
    info.roomCode = null;
    info.playerId = null;

    const entry = this.rooms.get(roomCode);
    if (!entry) return;
    const set = entry.socketsByPlayer.get(playerId);
    if (set && set.delete(ws)) {
      if (set.size === 0) {
        entry.socketsByPlayer.delete(playerId);
        if (entry.session.getStatus() === 'LOBBY') {
          entry.session.removePlayer(playerId);
        } else {
          entry.session.setConnected(playerId, false);
        }
      }
    }

    if (!this.hasAnySocket(entry)) {
      if (entry.session.getStatus() === 'LOBBY') {
        this.clearIdleTimer(roomCode);
        if (this.rooms.get(roomCode) === entry) this.rooms.delete(roomCode);
        entry.session.dispose();
      } else if (!this.idleTimers.has(roomCode)) {
        const delay = this.opts.roomIdleCleanupMs ?? 5 * 60 * 1000;
        const timer = setTimeout(() => {
          this.idleTimers.delete(roomCode);
          if (this.closed) return;
          const current = this.rooms.get(roomCode);
          if (current === entry && !this.hasAnySocket(entry)) {
            this.rooms.delete(roomCode);
            entry.session.dispose();
          }
        }, delay);
        this.idleTimers.set(roomCode, timer);
      }
    }
  }

  private handleJoinErrors(ws: WebSocket, session: GameSession): boolean {
    if (session.getStatus() !== 'LOBBY') {
      this.sendError(ws, '该房间对局已开始，请等下一局或让好友重新开局');
      return true;
    }
    if (session.getMemberCount() >= session.getBoardSize()) {
      this.sendError(ws, '房间人数已满');
      return true;
    }
    return false;
  }

  private onRawMessage(ws: WebSocket, raw: string): void {
    if (raw.length > 8192) {
      this.sendError(ws, INVALID_MSG);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.sendError(ws, INVALID_MSG);
      return;
    }
    const result = clientMessageSchema.safeParse(parsed);
    if (!result.success) {
      this.sendError(ws, INVALID_MSG);
      return;
    }
    const msg = result.data;
    const info = this.connInfos.get(ws)!;

    if (msg.type === 'create_room') {
      let roomCode = '';
      do {
        roomCode = String(randomInt(100000, 1000000));
      } while (this.rooms.has(roomCode));
      const entry = this.createRoom(roomCode);
      const token = randomUUID();
      this.attachSocket(ws, entry, roomCode, token);
      this.send(ws, {
        type: 'joined',
        roomCode,
        playerToken: token,
        isHost: true,
        seatId: null,
      });
      if (!entry.session.addPlayer(token)) {
        this.sendError(ws, '房间人数已满');
        return;
      }
      if (msg.boardSize !== 9) {
        entry.session.setOptions(token, { boardSize: msg.boardSize });
      }
      return;
    }

    if (msg.type === 'join_room') {
      const entry = this.rooms.get(msg.roomCode);
      if (!entry) {
        this.sendError(ws, '房间不存在');
        return;
      }
      if (this.handleJoinErrors(ws, entry.session)) return;
      const token = randomUUID();
      this.attachSocket(ws, entry, msg.roomCode, token);
      this.send(ws, {
        type: 'joined',
        roomCode: msg.roomCode,
        playerToken: token,
        isHost: entry.session.getHostPlayerId() === token,
        seatId: entry.session.getSeatForPlayer(token),
      });
      if (!entry.session.addPlayer(token)) {
        this.sendError(ws, '房间人数已满');
        return;
      }
      return;
    }

    if (msg.type === 'reconnect') {
      const entry = this.rooms.get(msg.roomCode);
      if (!entry || !entry.session.hasPlayer(msg.playerToken)) {
        this.sendError(ws, '重连失败：房间或玩家凭证无效');
        return;
      }
      const pid = msg.playerToken;
      this.attachSocket(ws, entry, msg.roomCode, pid);
      this.send(ws, {
        type: 'joined',
        roomCode: msg.roomCode,
        playerToken: pid,
        isHost: entry.session.getHostPlayerId() === pid,
        seatId: entry.session.getSeatForPlayer(pid),
      });
      entry.session.setConnected(pid, true);
      entry.session.reconnectPlayer(pid);
      return;
    }

    const entry = info.roomCode ? this.rooms.get(info.roomCode) : undefined;
    if (!info.roomCode || !info.playerId || !entry) {
      this.sendError(ws, '请先创建或加入房间');
      return;
    }
    const session = entry.session;
    const pid = info.playerId;

    switch (msg.type) {
      case 'lobby_set_options': {
        const { type: _type, ...opts } = msg;
        session.setOptions(pid, opts);
        break;
      }
      case 'start_game':
        session.startGame(pid);
        break;
      case 'restart_to_lobby':
        session.restartToLobby(pid);
        break;
      case 'action':
        session.submitHumanAction(pid, msg.action);
        break;
      case 'chat':
        session.submitHumanChat(pid, msg.text);
        break;
      case 'ask_judge':
        session.askJudge(pid, msg.question);
        break;
      case 'request_speech_hint':
        session.requestSpeechHint(pid, msg.reqId, msg.tone);
        break;
    }
  }

  private handleHttp(req: http.IncomingMessage, res: http.ServerResponse): void {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;
      if (pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, rooms: this.rooms.size }));
        return;
      }

      const distDir = path.resolve(process.cwd(), 'web/dist');
      const indexHtml = path.join(distDir, 'index.html');
      const sendJson = (status: number, body: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(body));
      };
      const sendFallbackText = () => {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(FALLBACK_TEXT);
      };

      if (!existsSync(indexHtml)) {
        if (pathname === '/') sendFallbackText();
        else sendJson(404, { error: 'Not Found' });
        return;
      }

      let decoded = pathname;
      try { decoded = decodeURIComponent(pathname); } catch { /* use raw */ }
      const full = path.resolve(distDir, '.' + (decoded === '/' ? '/index.html' : decoded));
      if (full !== distDir && !full.startsWith(distDir + path.sep)) {
        sendJson(403, { error: 'Forbidden' });
        return;
      }

      const tryServeFile = (filePath: string): boolean => {
        try {
          if (!existsSync(filePath) || !statSync(filePath).isFile()) return false;
          const content = readFileSync(filePath);
          res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
          res.end(content);
          return true;
        } catch {
          return false;
        }
      };

      if (tryServeFile(full)) return;
      if (pathname === '/' || !path.extname(path.basename(pathname))) {
        if (tryServeFile(indexHtml)) return;
        sendFallbackText();
        return;
      }
      sendJson(404, { error: 'Not Found' });
    } catch {
      try {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(FALLBACK_TEXT);
      } catch { /* ignore */ }
    }
  }
}
