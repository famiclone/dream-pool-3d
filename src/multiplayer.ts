import Peer, { type DataConnection } from 'peerjs';

export type PlayerNum = 1 | 2;

export interface SerializedBallPose {
  id: number;
  x: number;
  y: number;
  z: number;
  active: boolean;
}

export interface RewindLandingSpot {
  id: number;
  x: number;
  z: number;
}

export type NetMessage =
  | {
      type: 'match_start';
      stageIndex: number;
      seed: number;
      startingTurn: PlayerNum;
    }
  | {
      type: 'aim';
      aimX: number;
      aimZ: number;
      power: number;
      charging: boolean;
    }
  | {
      type: 'shot';
      aimX: number;
      aimZ: number;
      power: number;
      shooter: PlayerNum;
      balls: SerializedBallPose[];
    }
  | {
      type: 'shot_settle';
      balls: SerializedBallPose[];
      p1Score: number;
      p2Score: number;
      nextTurn: PlayerNum;
      pocketedCount: number;
      winner: 0 | 1 | 2;
      tiebreakWin: boolean;
    }
  | {
      type: 'shot_rewind';
      p1Score: number;
      p2Score: number;
      nextTurn: PlayerNum;
      landings: RewindLandingSpot[];
    }
  | {
      type: 'rematch_req';
      nextStage: boolean;
    }
  | {
      type: 'leave';
    };

export type LobbyState =
  | 'idle'
  | 'creating'
  | 'waiting_guest'
  | 'joining'
  | 'connected'
  | 'error';

const PEER_NS = 'dreampool3d-v1-';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

export function sanitizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 5);
}

function generateRoomCode(): string {
  let out = '';
  for (let i = 0; i < 5; i++) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return out;
}

export function readRoomCodeFromUrl(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('room');
    if (!raw) return null;
    const clean = sanitizeRoomCode(raw);
    return clean.length === 5 ? clean : null;
  } catch {
    return null;
  }
}

export function clearRoomCodeFromUrl(): void {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('room')) {
      url.searchParams.delete('room');
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    }
  } catch {
    // ignore history errors
  }
}

export class MultiplayerSession {
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private joinTimeout: number | null = null;

  public state: LobbyState = 'idle';
  public role: 'host' | 'guest' | null = null;
  public localPlayer: PlayerNum = 1;
  public roomCode = '';
  public statusText = 'READY // P2P WEBRTC';

  public onStateChange: (() => void) | null = null;
  public onPeerConnected: ((role: 'host' | 'guest') => void) | null = null;
  public onMessage: ((msg: NetMessage) => void) | null = null;
  public onPeerDisconnected: ((reason: string) => void) | null = null;

  public isConnected(): boolean {
    return this.state === 'connected' && this.conn !== null && this.conn.open;
  }

  public getInviteUrl(): string {
    const base = `${window.location.origin}${window.location.pathname}`;
    return `${base}?room=${this.roomCode}`;
  }

  public hostRoom(retryCount = 0): void {
    this.cleanupPeerOnly();
    const code = generateRoomCode();
    this.roomCode = code;
    this.role = 'host';
    this.localPlayer = 1;
    this.setState('creating', `OPENING CH-${code}...`);

    const peer = new Peer(`${PEER_NS}${code}`, {
      config: { iceServers: ICE_SERVERS },
    });
    this.peer = peer;

    peer.on('open', () => {
      if (this.peer !== peer) return;
      this.setState('waiting_guest', 'WAITING FOR P2 TO TUNE IN...');
    });

    peer.on('connection', (incoming) => {
      if (this.peer !== peer) return;
      // Only allow 1 opponent in a 1v1 room
      if (this.conn && this.conn.open) {
        incoming.close();
        return;
      }
      this.bindConnection(incoming, 'host');
    });

    peer.on('error', (err: Error & { type?: string }) => {
      if (this.peer !== peer) return;
      if (err.type === 'unavailable-id' && retryCount < 4) {
        this.hostRoom(retryCount + 1);
        return;
      }
      this.setState('error', `SIGNAL ERROR // ${(err.type || 'NETWORK').toUpperCase()}`);
    });
  }

  public joinRoom(rawCode: string): void {
    const code = sanitizeRoomCode(rawCode);
    if (code.length < 5) {
      this.setState('error', 'ENTER 5-CHAR ROOM CODE');
      return;
    }

    this.cleanupPeerOnly();
    this.roomCode = code;
    this.role = 'guest';
    this.localPlayer = 2;
    this.setState('joining', `TUNING TO CH-${code}...`);

    const peer = new Peer({
      config: { iceServers: ICE_SERVERS },
    });
    this.peer = peer;

    this.joinTimeout = window.setTimeout(() => {
      if (this.peer === peer && this.state === 'joining') {
        this.cleanupPeerOnly();
        this.setState('error', `NO SIGNAL ON CH-${code}`);
      }
    }, 12000);

    peer.on('open', () => {
      if (this.peer !== peer) return;
      const conn = peer.connect(`${PEER_NS}${code}`, {
        reliable: true,
      });
      this.bindConnection(conn, 'guest');
    });

    peer.on('error', (err: Error & { type?: string }) => {
      if (this.peer !== peer) return;
      this.clearJoinTimer();
      const label =
        err.type === 'peer-unavailable'
          ? `ROOM ${code} NOT FOUND`
          : `LINK FAILED // ${(err.type || 'ERROR').toUpperCase()}`;
      this.cleanupPeerOnly();
      this.setState('error', label);
    });
  }

  private bindConnection(conn: DataConnection, role: 'host' | 'guest'): void {
    this.conn = conn;

    conn.on('open', () => {
      if (this.conn !== conn) return;
      this.clearJoinTimer();
      this.setState('connected', `LINKED // CH-${this.roomCode}`);
      this.onPeerConnected?.(role);
    });

    conn.on('data', (raw: unknown) => {
      if (this.conn !== conn) return;
      if (raw && typeof raw === 'object' && 'type' in raw) {
        this.onMessage?.(raw as NetMessage);
      }
    });

    conn.on('close', () => {
      if (this.conn !== conn) return;
      const wasConnected = this.state === 'connected';
      this.cleanupPeerOnly();
      this.setState('idle', 'OPPONENT DISCONNECTED');
      if (wasConnected) {
        this.onPeerDisconnected?.('OPPONENT DISCONNECTED');
      }
    });

    conn.on('error', () => {
      if (this.conn !== conn) return;
      const wasConnected = this.state === 'connected';
      this.cleanupPeerOnly();
      this.setState('error', 'CONNECTION LOST');
      if (wasConnected) {
        this.onPeerDisconnected?.('CONNECTION LOST');
      }
    });
  }

  public send(msg: NetMessage): void {
    if (!this.conn || !this.conn.open) return;
    try {
      this.conn.send(msg);
    } catch {
      // ignore transient WebRTC send errors on teardown
    }
  }

  public disconnect(notifyPeer = true): void {
    if (notifyPeer && this.conn && this.conn.open) {
      try {
        this.conn.send({ type: 'leave' } satisfies NetMessage);
      } catch {
        // ignore
      }
    }
    this.cleanupPeerOnly();
    this.role = null;
    this.roomCode = '';
    this.setState('idle', 'READY // P2P WEBRTC');
  }

  private clearJoinTimer(): void {
    if (this.joinTimeout !== null) {
      window.clearTimeout(this.joinTimeout);
      this.joinTimeout = null;
    }
  }

  private cleanupPeerOnly(): void {
    this.clearJoinTimer();
    const oldConn = this.conn;
    const oldPeer = this.peer;
    this.conn = null;
    this.peer = null;
    try {
      oldConn?.close();
    } catch {
      // ignore
    }
    try {
      oldPeer?.destroy();
    } catch {
      // ignore
    }
  }

  private setState(next: LobbyState, statusText: string): void {
    this.state = next;
    this.statusText = statusText;
    this.onStateChange?.();
  }
}
