'use strict';

const { EventEmitter } = require('events');
const { WebSocketServer } = require('ws');
const { randomUUID } = require('crypto');

const MAX_CLIENTS = 10;
const MAX_FRAME = 2048;

class VoiceServer extends EventEmitter {
  constructor({ logger }) {
    super();
    this.logger = logger;
    this.wss = null;
    this.port = null;
    this.room = '';
    this.password = '';
    this.peers = new Map();
    this.startedAt = null;
    this._heartbeat = null;
  }

  status() {
    return {
      running: Boolean(this.wss),
      port: this.port,
      room: this.room,
      startedAt: this.startedAt,
      peers: [...this.peers.values()].map((p) => ({
        id: p.id,
        name: p.name,
        speaking: p.speaking,
        muted: p.muted,
        codec: p.codec,
        joinedAt: p.joinedAt,
      })),
    };
  }

  async start({ port = 25919, room = '1234', password = '' } = {}) {
    if (this.wss) {
      if (room && room !== this.room) {
        await this.stop();
      } else {
        return this.status();
      }
    }
    const cleanRoom = String(room || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,12}$/.test(cleanRoom)) throw new Error('房间号只能是 4~12 位字母或数字');
    this.room = cleanRoom;
    this.password = String(password || '').slice(0, 32);
    let lastError = null;
    const base = Math.max(1024, Math.min(65535, Number(port) || 25919));
    for (let offset = 0; offset <= 10; offset += 1) {
      const tryPort = base + offset;
      if (tryPort > 65535) break;
      try {
        await this._listen(tryPort);
        this.port = tryPort;
        this.startedAt = Date.now();
        this.logger.info(`语音房间 ${cleanRoom} 已开启，端口 ${tryPort}`);
        return this.status();
      } catch (e) {
        lastError = e;
        this.logger.warn(`语音端口 ${tryPort} 不可用：${e.message}`);
      }
    }
    throw new Error(`无法开启语音房间：${lastError?.message || '端口都被占用'}`);
  }

  _listen(port) {
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({
        port,
        host: '0.0.0.0',
        maxPayload: MAX_FRAME,
        perMessageDeflate: false,
        clientTracking: true,
      });
      const onError = (err) => {
        wss.removeListener('listening', onListening);
        try {
          wss.close();
        } catch {
          /* ignore */
        }
        reject(err);
      };
      const onListening = () => {
        wss.removeListener('error', onError);
        wss.on('error', (e) => this.logger.warn(`语音服务器错误：${e.message}`));
        this.wss = wss;
        this._bind(wss);
        this._startHeartbeat();
        resolve();
      };
      wss.once('error', onError);
      wss.once('listening', onListening);
    });
  }

  _bind(wss) {
    wss.on('connection', (ws, req) => {
      let params;
      try {
        const url = new URL(req.url || '/', 'http://localhost');
        params = url.searchParams;
      } catch {
        ws.close(4000, 'bad request');
        return;
      }
      if (String(params.get('room') || '').toUpperCase() !== this.room) {
        safeSend(ws, { type: 'error', message: '房间号不正确' });
        ws.close(4003, 'bad room');
        return;
      }
      if (this.password && params.get('pass') !== this.password) {
        safeSend(ws, { type: 'error', message: '房间密码不正确' });
        ws.close(4003, 'bad password');
        return;
      }
      if (this.peers.size >= MAX_CLIENTS) {
        safeSend(ws, { type: 'error', message: '房间已满（最多 10 人）' });
        ws.close(4004, 'room full');
        return;
      }
      const id = randomUUID().slice(0, 8);
      const name = sanitizeName(params.get('name')) || `玩家${this.peers.size + 1}`;
      const peer = {
        id,
        name,
        ws,
        speaking: false,
        muted: false,
        codec: null,
        joinedAt: Date.now(),
        isAlive: true,
        windowStart: Date.now(),
        count: 0,
        bytes: 0,
      };
      this.peers.set(id, peer);
      this.logger.info(`语音加入：${name}（${id}），当前 ${this.peers.size} 人`);
      ws.on('pong', () => {
        peer.isAlive = true;
      });
      ws.on('message', (data, isBinary) => {
        if (!this.peers.has(id)) return;
        const now = Date.now();
        if (now - peer.windowStart > 1000) {
          peer.windowStart = now;
          peer.count = 0;
          peer.bytes = 0;
        }
        peer.count += 1;
        peer.bytes += data.length || 0;
        if (peer.count > 120 || peer.bytes > 120 * 1024) {
          this.logger.warn(`语音客户端 ${name} 发送过快，断开`);
          ws.close(4008, 'rate limit');
          return;
        }
        if (isBinary) {
          if (data.length > MAX_FRAME) return;
          for (const other of this.peers.values()) {
            if (other.id !== id && other.ws.readyState === 1) {
              other.ws.send(data, { binary: true });
            }
          }
          return;
        }
        const text = data.toString('utf8');
        if (text.length > 1024) return;
        let msg;
        try {
          msg = JSON.parse(text);
        } catch {
          return;
        }
        if (!msg || typeof msg.type !== 'string') return;
        if (msg.type === 'speaking') {
          peer.speaking = Boolean(msg.value);
          this._broadcast({ type: 'peer-state', id, speaking: peer.speaking, muted: peer.muted }, id);
        } else if (msg.type === 'mute') {
          peer.muted = Boolean(msg.value);
          if (peer.muted) peer.speaking = false;
          this._broadcast({ type: 'peer-state', id, speaking: peer.speaking, muted: peer.muted }, id);
        } else if (msg.type === 'ping') {
          safeSend(ws, { type: 'pong', t: Date.now() });
        } else if (msg.type === 'codec') {
          // 编解码能力声明：对端据此决定发 Opus 还是回落 PCM16
          peer.codec = msg.codec === 'opus' ? 'opus' : 'pcm';
          this._broadcast({ type: 'peer-codec', id, codec: peer.codec }, id);
        } else if (msg.type === 'voice-stats') {
          // 接收侧回传抖动/欠载，发送侧用来自动调码率
          this._broadcast(
            {
              type: 'voice-stats',
              id,
              codec: peer.codec,
              jitterMs: clampNumber(msg.jitterMs, 0, 5000),
              targetMs: clampNumber(msg.targetMs, 0, 5000),
              underruns: clampNumber(msg.underruns, 0, 100000),
              lateDrops: clampNumber(msg.lateDrops, 0, 100000),
            },
            id
          );
        }
      });
      ws.on('close', () => this._leave(id));
      ws.on('error', () => this._leave(id));

      safeSend(ws, {
        type: 'welcome',
        id,
        room: this.room,
        self: { id, name },
        peers: [...this.peers.values()]
          .filter((p) => p.id !== id)
          .map((p) => ({ id: p.id, name: p.name, speaking: p.speaking, muted: p.muted, codec: p.codec })),
      });
      this._broadcast({ type: 'peer-join', peer: { id, name, speaking: false, muted: false } }, id);
      this.emit('peers', this.status().peers);
    });
  }

  _leave(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    this._broadcast({ type: 'peer-leave', id });
    this.logger.info(`语音离开：${peer.name}（${id}），剩余 ${this.peers.size} 人`);
    this.emit('peers', this.status().peers);
  }

  _broadcast(obj, exceptId = null) {
    const text = JSON.stringify(obj);
    for (const peer of this.peers.values()) {
      if (peer.id === exceptId) continue;
      if (peer.ws.readyState === 1) peer.ws.send(text);
    }
  }

  _startHeartbeat() {
    clearInterval(this._heartbeat);
    this._heartbeat = setInterval(() => {
      for (const peer of this.peers.values()) {
        if (!peer.isAlive) {
          peer.ws.terminate();
          this._leave(peer.id);
          continue;
        }
        peer.isAlive = false;
        try {
          peer.ws.ping();
        } catch {
          /* ignore */
        }
      }
    }, 15000);
    this._heartbeat.unref?.();
  }

  async stop() {
    clearInterval(this._heartbeat);
    this._heartbeat = null;
    for (const peer of this.peers.values()) {
      try {
        peer.ws.close(4001, 'room closed');
      } catch {
        /* ignore */
      }
    }
    this.peers.clear();
    const wss = this.wss;
    this.wss = null;
    this.port = null;
    this.room = '';
    this.startedAt = null;
    if (wss) {
      await new Promise((resolve) => {
        wss.close(() => resolve());
        setTimeout(resolve, 1000);
      });
    }
    this.emit('peers', []);
  }
}

function sanitizeName(name) {
  return String(name || '')
    .replace(/[\u0000-\u001f<>]/g, '')
    .trim()
    .slice(0, 16);
}

function clampNumber(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function safeSend(ws, obj) {
  try {
    if (ws.readyState === 1) ws.send(JSON.stringify(obj));
  } catch {
    /* ignore */
  }
}

module.exports = { VoiceServer, sanitizeName };
