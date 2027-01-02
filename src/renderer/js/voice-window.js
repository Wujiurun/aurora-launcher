const api = window.aurostrand;

import {
  BITRATE,
  CODEC,
  FRAME_MS,
  FRAME_SAMPLES,
  LEGACY_SAMPLE_RATE,
  SAMPLE_RATE,
  VoiceJitter,
  adaptBitrate,
  parseFrame,
  pcm16Bytes,
  seqGap,
  wrapFrame,
} from './voice/jitter.js';

const $ = (sel) => document.querySelector(sel);
const els = {
  setup: $('#setup-view'),
  roomView: $('#room-view'),
  name: $('#v-name'),
  hostFields: $('#host-fields'),
  joinFields: $('#join-fields'),
  room: $('#v-room'),
  port: $('#v-port'),
  pass: $('#v-pass'),
  host: $('#v-host'),
  joinRoom: $('#v-join-room'),
  joinPort: $('#v-join-port'),
  joinPass: $('#v-join-pass'),
  enter: $('#v-enter'),
  enterText: $('#v-enter-text'),
  error: $('#setup-error'),
  roomCode: $('#room-code'),
  roomAddr: $('#room-addr'),
  connText: $('#room-conn-text'),
  headState: $('#voice-head-state'),
  orb: $('#voice-orb'),
  caption: $('#orb-caption'),
  peerList: $('#peer-list'),
  peerCount: $('#peer-count'),
  mute: $('#v-mute'),
  deafen: $('#v-deafen'),
  pttBtn: $('#v-ptt'),
  leave: $('#v-leave'),
  device: $('#v-device'),
  toast: $('#voice-toast'),
  bars: $('#level-bars'),
  link: $('#voice-link'),
  talk: $('#voice-talk'),
};

const state = {
  mode: 'host',
  host: false,
  connected: false,
  connecting: false,
  intentional: false,
  ws: null,
  id: null,
  name: '',
  room: '',
  port: 25919,
  peers: new Map(),
  muted: false,
  deafened: false,
  ptt: false,
  pttHeld: false,
  speaking: false,
  micReady: false,
  stream: null,
  audio: null,
  nextPlayTime: 0,
  pingTimer: null,
  levelRaf: 0,
  level: 0,
  serverError: '',
  localAddress: '',
  localAddresses: [],
  micActive: false,
  // 游戏内麦克风门控：默认开着（自由麦），F9 一键关/开，不用鼠标
  micOpen: true,
  lastSpeakSent: 0,
  // 语音链路：Opus 编解码 + 自适应抖动缓冲
  jitter: new VoiceJitter(),
  statsTimer: null,
  linkText: '',
  decodeTs: 0,
  lastSeq: null,
  receiveBytes: 0,
  sendBytes: 0,
  lostFrames: 0,
  codec: {
    opus: false, // 本机能不能真的用 WebCodecs 编解码 Opus
    forcePcm: false, // 弱网实测/排障时强制回落 PCM16 做对比
    mode: 'pcm', // 当前实际发送的编解码器
    encoder: null,
    decoder: null,
    bitrate: BITRATE.start,
    seq: 0,
    tsUs: 0,
  },
};

function generateRoom() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i += 1) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function normalizeRoom(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
}

function sanitizeName(value) {
  return String(value || '')
    .replace(/[\u0000-\u001f<>]/g, '')
    .trim()
    .slice(0, 16);
}

function showError(message) {
  els.error.hidden = !message;
  els.error.textContent = message || '';
}

function toast(message, type = 'info', timeout = 3200) {
  els.toast.hidden = false;
  els.toast.className = `voice-toast ${type === 'error' ? 'error' : ''}`;
  els.toast.textContent = message;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => {
    els.toast.hidden = true;
  }, timeout);
}

function setBusy(busy, text = '') {
  state.connecting = busy;
  els.enter.disabled = busy;
  if (text) els.enterText.textContent = text;
  else els.enterText.textContent = state.mode === 'host' ? '创建并进入房间' : '加入房间';
}

function setMode(mode) {
  state.mode = mode;
  for (const tab of document.querySelectorAll('.mode-tab')) {
    tab.classList.toggle('active', tab.dataset.mode === mode);
  }
  els.hostFields.hidden = mode !== 'host';
  els.joinFields.hidden = mode !== 'join';
  els.enterText.textContent = mode === 'host' ? '创建并进入房间' : '加入房间';
  showError('');
}

function showSetup() {
  els.setup.hidden = false;
  els.roomView.hidden = true;
  els.headState.textContent = '未连接';
}

function showRoom() {
  els.setup.hidden = true;
  els.roomView.hidden = false;
  els.roomCode.textContent = state.room || '----';
  els.headState.textContent = state.connected ? '已连接' : '连接中…';
}

function avatar(name, cls = '') {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `<div class="avatar ${cls}" style="--avatar-hue:${h % 360}"><span>${escapeHtml(
    String(name || '?').slice(0, 1).toUpperCase()
  )}</span></div>`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderPeers() {
  const peers = [...state.peers.values()];
  const total = peers.length + 1;
  els.peerCount.textContent = `${total} 人`;
  const rows = [];
  rows.push(`<div class="peer ${state.speaking && state.micActive ? 'speaking' : ''}">
    ${avatar(state.name)}
    <div class="peer-name">${escapeHtml(state.name)} <em>你</em></div>
    ${state.muted || state.deafened ? '<svg class="icon"><use href="#i-mic-off"></use></svg>' : '<svg class="icon"><use href="#i-volume"></use></svg>'}
  </div>`);
  for (const p of peers) {
    rows.push(`<div class="peer ${p.speaking ? 'speaking' : ''}">
      ${avatar(p.name)}
      <div class="peer-name">${escapeHtml(p.name)}${p.muted ? ' <em>静音</em>' : ''}</div>
      ${p.speaking ? '<svg class="icon"><use href="#i-volume"></use></svg>' : ''}
    </div>`);
  }
  els.peerList.innerHTML = rows.join('');
}

function updateControls() {
  els.orb.classList.toggle('muted', state.muted && !state.deafened);
  els.orb.classList.toggle('deafened', state.deafened);
  els.mute.classList.toggle('on', state.muted);
  els.deafen.classList.toggle('on', state.deafened);
  els.pttBtn.classList.toggle('on', state.ptt);
  const micIcon = els.mute.querySelector('use');
  if (micIcon) micIcon.setAttribute('href', state.muted ? '#i-mic-off' : '#i-mic');
  if (!state.micOpen && !state.deafened && !state.ptt) {
    els.caption.textContent = '麦克风已关（F9 开麦）';
  } else if (state.ptt) {
    els.caption.textContent = state.pttHeld ? '正在说话（松开结束）' : '按住空格说话（或干脆按 F9 开关）';
  } else if (state.deafened) {
    els.caption.textContent = '已闭麦';
  } else if (state.muted) {
    els.caption.textContent = '已静音';
  } else if (state.speaking) {
    els.caption.textContent = '正在说话…';
  } else {
    els.caption.textContent = state.micReady ? '麦克风已开' : '仅收听（麦克风不可用）';
  }
  updateTalkLine();
  renderPeers();
}

function updateLevel() {
  state.levelRaf = 0;
  const level = state.level;
  els.orb.style.setProperty('--level', level.toFixed(3));
  const bars = els.bars.querySelectorAll('i');
  const active = level > 0.015 && !state.muted && !state.deafened && state.micActive;
  els.bars.classList.toggle('active', active);
  for (let i = 0; i < bars.length; i += 1) {
    const factor = 0.35 + Math.abs(Math.sin(i * 1.7 + Date.now() / 180)) * 0.65;
    bars[i].style.height = `${3 + Math.round(level * 70 * factor)}px`;
  }
}

function scheduleLevel(level) {
  state.level = level;
  if (!state.levelRaf) state.levelRaf = requestAnimationFrame(updateLevel);
}

function ensureWsOpen() {
  return state.ws && state.ws.readyState === WebSocket.OPEN;
}

function connect(host, port, room, pass) {
  cleanupSocket();
  state.intentional = false;
  state.serverError = '';
  state.room = room;
  state.port = port;
  state.connected = false;
  state.peers.clear();
  showRoom();
  els.connText.textContent = '连接中…';
  els.headState.textContent = '连接中…';
  els.caption.textContent = '正在连接房间…';

  const cleanHost = String(host || '')
    .replace(/^wss?:\/\//i, '')
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
  const url = `ws://${cleanHost}:${port}/voice?room=${encodeURIComponent(room)}&name=${encodeURIComponent(
    state.name
  )}&pass=${encodeURIComponent(pass || '')}`;
  let ws;
  try {
    ws = new WebSocket(url);
  } catch (e) {
    showError(`地址不合法：${e.message}`);
    setBusy(false);
    showSetup();
    return;
  }
  state.ws = ws;
  ws.binaryType = 'arraybuffer';
  state.nextPlayTime = 0;
  const timeout = setTimeout(() => {
    if (!state.connected) {
      state.serverError = '连接超时，检查 IP、端口和防火墙';
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
  }, 8000);

  ws.onopen = () => {
    clearTimeout(timeout);
    state.connected = true;
    els.connText.textContent = state.host ? `端口 ${state.port} · 已连接` : '已连接';
    els.headState.textContent = '已连接';
    els.caption.textContent = '等待房间信息…';
    setBusy(false);
    state.jitter = new VoiceJitter();
    state.lastSeq = null;
    state.decodeTs = 0;
    startAudio();
    setupCodec();
    startStats();
    startPing();
  };
  ws.onmessage = (event) => {
    if (typeof event.data === 'string') {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      handleMessage(msg);
    } else if (event.data instanceof ArrayBuffer) {
      playChunk(event.data);
    }
  };
  ws.onerror = () => {
    if (!state.connected) state.serverError = '无法连接到房主，请检查地址、端口和虚拟局域网';
  };
  ws.onclose = () => {
    clearTimeout(timeout);
    stopPing();
    stopStats();
    if (state.intentional) return;
    const message = state.serverError || '连接已断开';
    state.connected = false;
    state.micActive = false;
    stopAudio();
    setBusy(false);
    showSetup();
    showError(message);
    toast(message, 'error', 5000);
  };
}

function handleMessage(msg) {
  if (!msg || !msg.type) return;
  if (msg.type === 'welcome') {
    state.id = msg.id;
    state.room = msg.room || state.room;
    state.peers.clear();
    for (const peer of msg.peers || []) state.peers.set(peer.id, { ...peer });
    els.roomCode.textContent = state.room;
    updateRoomAddress();
    updateControls();
    refreshCodec();
    els.caption.textContent = state.micReady ? '麦克风已开' : '仅收听';
  } else if (msg.type === 'peer-join') {
    if (msg.peer) {
      state.peers.set(msg.peer.id, { ...msg.peer });
      updateControls();
      refreshCodec();
    }
  } else if (msg.type === 'peer-leave') {
    state.peers.delete(msg.id);
    updateControls();
    refreshCodec();
  } else if (msg.type === 'peer-codec') {
    const peer = state.peers.get(msg.id);
    if (peer) peer.codec = msg.codec;
    refreshCodec();
  } else if (msg.type === 'voice-stats') {
    // 对端在报接收侧的抖动/欠载：据此降/升码率
    state.codec.bitrate = adaptBitrate(state.codec.bitrate, msg);
    applyBitrate();
  } else if (msg.type === 'peer-state') {
    const peer = state.peers.get(msg.id);
    if (peer) {
      peer.speaking = Boolean(msg.speaking);
      peer.muted = Boolean(msg.muted);
      updateControls();
    }
  } else if (msg.type === 'error') {
    state.serverError = msg.message || '语音服务器返回错误';
    showError(state.serverError);
  } else if (msg.type === 'pong') {
    /* keepalive */
  }
}

function updateRoomAddress() {
  if (!els.roomAddr) return;
  if (state.host) {
    const addrs = state.localAddresses.length
      ? state.localAddresses.map((a) => `${a.address}:${state.port}`)
      : [`本机:${state.port}`];
    els.roomAddr.textContent = `队友填 ${addrs.slice(0, 2).join(' 或 ')} · 房间号 ${state.room}`;
  } else {
    els.roomAddr.textContent = `已连接到 ${state.room} 房间`;
  }
}

async function startHost() {
  const name = sanitizeName(els.name.value);
  const room = normalizeRoom(els.room.value);
  const port = Number(els.port.value) || 25919;
  const pass = els.pass.value;
  if (!name) return showError('先填一个名字');
  if (room.length < 4) return showError('房间号至少 4 位字母或数字');
  state.name = name;
  state.host = true;
  state.port = port;
  state.room = room;
  setBusy(true, '正在创建房间…');
  showError('');
  try {
    const status = await api.voice.start({ port, room, password: pass });
    state.port = status.port;
    state.room = status.room;
    try {
      const lan = await api.lan.status();
      state.localAddresses = lan.addresses || [];
      state.localAddress = state.localAddresses[0]?.address || '';
    } catch {
      state.localAddress = '';
      state.localAddresses = [];
    }
    await api.config.update({ voice: { name, port: status.port, lastRoom: status.room } });
    connect('127.0.0.1', status.port, status.room, pass);
  } catch (e) {
    setBusy(false);
    showError(e.message);
    showSetup();
  }
}

async function joinRoom() {
  const name = sanitizeName(els.name.value);
  const host = els.host.value.trim();
  const port = Number(els.joinPort.value) || 25919;
  const room = normalizeRoom(els.joinRoom.value);
  const pass = els.joinPass.value;
  if (!name) return showError('先填一个名字');
  if (!host) return showError('填房主的 IP 或虚拟局域网地址');
  if (room.length < 4) return showError('房间号至少 4 位');
  state.name = name;
  state.host = false;
  state.port = port;
  state.room = room;
  setBusy(true, '正在加入…');
  showError('');
  api.config.update({ voice: { name, lastRoom: room } }).catch(() => {});
  connect(host, port, room, pass);
}

function enter() {
  if (state.connecting) return;
  if (state.mode === 'host') startHost();
  else joinRoom();
}

function startPing() {
  stopPing();
  state.pingTimer = setInterval(() => {
    if (ensureWsOpen()) state.ws.send(JSON.stringify({ type: 'ping' }));
  }, 20000);
}

function stopPing() {
  clearInterval(state.pingTimer);
  state.pingTimer = null;
}

// ---------- 语音编解码：Opus 优先，WebCodecs 不可用时回落 PCM16 ----------

async function setupCodec() {
  let opus = false;
  try {
    if (window.AudioEncoder && window.AudioDecoder) {
      const supported = await AudioEncoder.isConfigSupported({
        codec: 'opus',
        sampleRate: SAMPLE_RATE,
        numberOfChannels: 1,
        bitrate: state.codec.bitrate,
      });
      let decOk = true;
      try {
        const probe = new AudioDecoder({ output() {}, error() {} });
        probe.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 1 });
        probe.close();
      } catch {
        decOk = false;
      }
      opus = Boolean(supported?.supported) && decOk;
    }
  } catch {
    opus = false;
  }
  state.codec.opus = opus && !state.codec.forcePcm;
  if (ensureWsOpen()) state.ws.send(JSON.stringify({ type: 'codec', codec: opus ? 'opus' : 'pcm' }));
  refreshCodec();
  updateLink();
}

function preferredMode() {
  if (!state.codec.opus) return 'pcm';
  // 只要有一个对端还不能解 Opus（或还没表态），整条链路回落 PCM16
  for (const peer of state.peers.values()) {
    if (peer.codec !== 'opus') return 'pcm';
  }
  return 'opus';
}

function refreshCodec() {
  const mode = preferredMode();
  if (mode === state.codec.mode && (mode === 'pcm' || state.codec.encoder)) {
    updateLink();
    return;
  }
  switchCodec(mode);
}

function switchCodec(mode) {
  state.codec.mode = mode;
  closeEncoder();
  if (mode === 'opus' && state.stream && state.codec.opus) {
    try {
      const encoder = new AudioEncoder({
        output: (chunk) => sendOpusChunk(chunk),
        error: () => {
          // 编码器挂了就退回 PCM，别让整个语音断掉
          state.codec.opus = false;
          state.codec.mode = 'pcm';
          closeEncoder();
          updateLink();
        },
      });
      encoder.configure({
        codec: 'opus',
        sampleRate: SAMPLE_RATE,
        numberOfChannels: 1,
        bitrate: state.codec.bitrate,
      });
      state.codec.encoder = encoder;
    } catch {
      state.codec.encoder = null;
      state.codec.mode = 'pcm';
    }
  }
  updateLink();
}

function closeEncoder() {
  const encoder = state.codec.encoder;
  state.codec.encoder = null;
  if (!encoder) return;
  try {
    encoder.close();
  } catch {
    /* ignore */
  }
}

function applyBitrate() {
  const encoder = state.codec.encoder;
  if (!encoder) return;
  try {
    encoder.configure({
      codec: 'opus',
      sampleRate: SAMPLE_RATE,
      numberOfChannels: 1,
      bitrate: state.codec.bitrate,
    });
  } catch {
    /* 重配失败就保持原码率 */
  }
}

function nextSeq() {
  const seq = state.codec.seq;
  state.codec.seq = (state.codec.seq + 1) & 0xffff;
  return seq;
}

function sendOpusChunk(chunk) {
  if (!ensureWsOpen()) return;
  const payload = new Uint8Array(chunk.byteLength);
  chunk.copyTo(payload);
  const frame = wrapFrame(CODEC.opus, nextSeq(), payload);
  state.sendBytes += frame.length;
  try {
    state.ws.send(frame);
  } catch {
    /* ignore */
  }
}

function sendAudioFrame(samples, rate) {
  if (state.codec.mode === 'opus' && state.codec.encoder) {
    state.codec.tsUs += FRAME_MS * 1000;
    try {
      state.codec.encoder.encode(
        new AudioData({
          format: 'f32-planar',
          sampleRate: rate,
          numberOfFrames: samples.length,
          numberOfChannels: 1,
          timestamp: state.codec.tsUs,
          data: new Float32Array(samples),
        })
      );
      return;
    } catch {
      /* 单帧编码失败就走 PCM */
    }
  }
  sendPcm(samples);
}

// 回落路径：48 kHz 下采样到 16 kHz，和旧版客户端同一个带宽档
function sendPcm(input) {
  const rate = state.audio?.ctx?.sampleRate || SAMPLE_RATE;
  const ratio = Math.max(1, Math.round(rate / LEGACY_SAMPLE_RATE));
  const count = Math.floor(input.length / ratio);
  const down = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    let sum = 0;
    for (let j = 0; j < ratio; j += 1) sum += input[i * ratio + j] || 0;
    down[i] = sum / ratio;
  }
  const frame = wrapFrame(CODEC.pcm16, nextSeq(), pcm16Bytes(down));
  state.sendBytes += frame.length;
  try {
    state.ws.send(frame);
  } catch {
    /* ignore */
  }
}

function ensureDecoder() {
  if (state.codec.decoder) return state.codec.decoder;
  if (!window.AudioDecoder) return null;
  try {
    const decoder = new AudioDecoder({
      output: (audioData) => {
        const rate = audioData.sampleRate || SAMPLE_RATE;
        const frames = audioData.numberOfFrames;
        const samples = new Float32Array(frames);
        try {
          audioData.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
        } catch {
          audioData.close();
          return;
        }
        audioData.close();
        playSamples(samples, rate);
      },
      error: () => closeDecoder(),
    });
    decoder.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 1 });
    state.codec.decoder = decoder;
    return decoder;
  } catch {
    return null;
  }
}

function closeDecoder() {
  const decoder = state.codec.decoder;
  state.codec.decoder = null;
  if (!decoder) return;
  try {
    decoder.close();
  } catch {
    /* ignore */
  }
}

function startStats() {
  stopStats();
  state.statsTimer = setInterval(() => {
    updateLink();
    if (!ensureWsOpen()) return;
    const s = state.jitter.stats();
    try {
      state.ws.send(
        JSON.stringify({
          type: 'voice-stats',
          jitterMs: s.jitterMs,
          targetMs: s.targetMs,
          underruns: s.underruns,
          lateDrops: s.lateDrops + state.lostFrames,
        })
      );
    } catch {
      /* ignore */
    }
  }, 2000);
}

function stopStats() {
  clearInterval(state.statsTimer);
  state.statsTimer = null;
}

function updateLink() {
  if (!els.link) return;
  const s = state.jitter.stats();
  const mode = state.codec.mode === 'opus' ? 'Opus' : 'PCM16';
  const kbps = state.codec.mode === 'opus' ? Math.round(state.codec.bitrate / 1000) : 256;
  const parts = [`${mode} ${kbps} kbps`, `抖动 ${s.jitterMs}ms`, `缓冲 ${s.targetMs}ms`];
  const dropped = s.lateDrops + state.lostFrames;
  if (s.underruns) parts.push(`断流 ${s.underruns}`);
  if (dropped) parts.push(`丢帧 ${dropped}`);
  els.link.textContent = `语音链路：${parts.join(' · ')}`;
  els.link.dataset.codec = state.codec.mode;
}

async function startAudio() {
  try {
    const constraints = {
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    };
    const deviceId = els.device.value;
    if (deviceId) constraints.audio.deviceId = { exact: deviceId };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    state.stream = stream;
    const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    await ctx.resume().catch(() => {});
    const source = ctx.createMediaStreamSource(stream);
    // ScriptProcessor 只接受 256~16384 的 2 的幂；960（20ms@48k）不合法，
    // 所以用 1024 收，再用环形缓冲重新切成 960 样本的 Opus 帧。
    const processor = ctx.createScriptProcessor(1024, 1, 1);
    const silent = ctx.createGain();
    silent.gain.value = 0;
    const gain = ctx.createGain();
    gain.gain.value = state.deafened ? 0 : 1;
    gain.connect(ctx.destination);
    source.connect(processor);
    processor.connect(silent);
    silent.connect(ctx.destination);

    // 跨 1024 采样块边界的余量
    let pending = new Float32Array(0);

    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < input.length; i += 1) sum += input[i] * input[i];
      const rms = Math.sqrt(sum / input.length);
      scheduleLevel(Math.min(1, rms * 9));
      const active = !state.muted && !state.deafened && state.micOpen && (!state.ptt || state.pttHeld);
      state.micActive = active;
      const speaking = active && rms > 0.018;
      const now = Date.now();
      if (speaking !== state.speaking) {
        state.speaking = speaking;
        updateControls();
        if (ensureWsOpen()) state.ws.send(JSON.stringify({ type: 'speaking', value: speaking }));
      } else if (speaking && now - state.lastSpeakSent > 5000 && ensureWsOpen()) {
        // 说话状态偶尔补发，防止丢包后对方一直亮着
        state.lastSpeakSent = now;
        state.ws.send(JSON.stringify({ type: 'speaking', value: true }));
      }
      if (!active || !ensureWsOpen()) return;
      // 1024 采样进来的音频先攒着，凑够 20ms（960 样本）再发一帧
      const merged = new Float32Array(pending.length + input.length);
      merged.set(pending);
      merged.set(input, pending.length);
      let offset = 0;
      while (merged.length - offset >= FRAME_SAMPLES) {
        sendAudioFrame(merged.subarray(offset, offset + FRAME_SAMPLES), ctx.sampleRate);
        offset += FRAME_SAMPLES;
      }
      pending = offset ? merged.slice(offset) : merged;
    };

    state.audio = { ctx, source, processor, gain, silent };
    state.micReady = true;
    state.codec.seq = 0;
    refreshCodec();
    updateControls();
    await populateDevices();
  } catch (e) {
    state.micReady = false;
    state.micActive = false;
    updateControls();
    // console-message 的转发已经带 [voice] 前缀，这里不再重复
    console.warn(`麦克风不可用：${e.message}`);
    toast(`麦克风不可用：${e.message}。仍然可以听别人说话。`, 'error', 6000);
    await ensurePlaybackContext();
  }
}

async function ensurePlaybackContext() {
  if (state.audio?.ctx) return state.audio.ctx;
  try {
    const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    await ctx.resume().catch(() => {});
    const gain = ctx.createGain();
    gain.gain.value = state.deafened ? 0 : 1;
    gain.connect(ctx.destination);
    state.audio = { ctx, gain, source: null, processor: null, silent: null };
    return ctx;
  } catch {
    return null;
  }
}

async function populateDevices() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter((d) => d.kind === 'audioinput');
    const current = els.device.value;
    els.device.innerHTML =
      `<option value="">默认麦克风</option>` +
      inputs
        .map((d, i) => `<option value="${escapeHtml(d.deviceId)}">${escapeHtml(d.label || `麦克风 ${i + 1}`)}</option>`)
        .join('');
    if (current && [...els.device.options].some((o) => o.value === current)) els.device.value = current;
  } catch {
    /* ignore */
  }
}

async function restartMic() {
  stopMicOnly();
  if (state.audio?.ctx) {
    try {
      await state.audio.ctx.close();
    } catch {
      /* ignore */
    }
    state.audio = null;
  }
  await startAudio();
}

function stopMicOnly() {
  try {
    state.audio?.processor?.disconnect();
    state.audio?.source?.disconnect();
    state.audio?.silent?.disconnect();
  } catch {
    /* ignore */
  }
  if (state.stream) {
    for (const track of state.stream.getTracks()) track.stop();
    state.stream = null;
  }
  if (state.audio) {
    state.audio.source = null;
    state.audio.processor = null;
    state.audio.silent = null;
  }
  state.micReady = false;
}

// 按帧标记分流：Opus 走 WebCodecs，PCM16 直接排进播放队列；播放时刻由抖动缓冲决定
function playChunk(buffer) {
  const ctx = state.audio?.ctx;
  if (!ctx) return;
  const frame = parseFrame(buffer);
  if (!frame.payload.length) return;
  if (frame.codec === CODEC.opus) {
    const gap = seqGap(state.lastSeq, frame.seq);
    if (gap > 0) state.lostFrames += gap;
    state.lastSeq = frame.seq;
    const decoder = ensureDecoder();
    if (!decoder) return;
    state.decodeTs += FRAME_MS * 1000;
    try {
      decoder.decode(
        new EncodedAudioChunk({
          type: 'key',
          timestamp: state.decodeTs,
          duration: FRAME_MS * 1000,
          data: frame.payload,
        })
      );
    } catch {
      /* 单帧解码失败就跳过，下一帧会自己接上 */
    }
    return;
  }
  const pcm = new Int16Array(frame.payload.length >> 1);
  for (let i = 0; i < pcm.length; i += 1) {
    const lo = frame.payload[i * 2];
    const hi = frame.payload[i * 2 + 1];
    pcm[i] = ((hi << 8) | lo) << 16 >> 16;
  }
  const samples = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i += 1) samples[i] = pcm[i] / 32768;
  playSamples(samples, LEGACY_SAMPLE_RATE);
}

function playSamples(samples, rate) {
  const ctx = state.audio?.ctx;
  if (!ctx || !samples.length) return;
  const now = ctx.currentTime;
  const target = state.jitter.targetMs / 1000;
  if (state.nextPlayTime <= 0 || state.nextPlayTime < now) {
    if (state.nextPlayTime > 0) state.jitter.noteUnderrun(performance.now());
    state.nextPlayTime = now + target;
  }
  if (state.nextPlayTime - now > target + 0.5) {
    // 排得太远说明对端发快了或链路抖得厉害，丢一帧别让延迟越滚越大
    state.jitter.noteLate();
    return;
  }
  const audioBuffer = ctx.createBuffer(1, samples.length, rate);
  audioBuffer.copyToChannel(samples, 0);
  const src = ctx.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(state.audio.gain);
  src.start(state.nextPlayTime);
  state.nextPlayTime += audioBuffer.duration;
  state.jitter.noteArrival(performance.now());
}

function stopAudio() {
  stopMicOnly();
  stopStats();
  closeEncoder();
  closeDecoder();
  if (state.audio?.ctx) {
    try {
      state.audio.ctx.close();
    } catch {
      /* ignore */
    }
  }
  state.audio = null;
  state.nextPlayTime = 0;
  state.lostFrames = 0;
  state.micActive = false;
  state.speaking = false;
  scheduleLevel(0);
}

function cleanupSocket() {
  if (state.ws) {
    try {
      state.ws.onclose = null;
      state.ws.close();
    } catch {
      /* ignore */
    }
    state.ws = null;
  }
  stopPing();
  stopStats();
  state.connected = false;
}

async function leave() {
  state.intentional = true;
  cleanupSocket();
  stopAudio();
  state.peers.clear();
  state.micActive = false;
  setBusy(false);
  if (state.host) {
    try {
      await api.voice.stop();
    } catch {
      /* ignore */
    }
  }
  state.host = false;
  showSetup();
  updateControls();
  els.enterText.textContent = '创建并进入房间';
  toast('已离开房间', 'info', 1800);
}

function toggleMute() {
  state.muted = !state.muted;
  if (state.muted) state.speaking = false;
  if (ensureWsOpen()) state.ws.send(JSON.stringify({ type: 'mute', value: state.muted || state.deafened }));
  updateControls();
}

function toggleDeafen() {
  state.deafened = !state.deafened;
  if (state.deafened) state.muted = false;
  if (state.audio?.gain) state.audio.gain.gain.value = state.deafened ? 0 : 1;
  if (ensureWsOpen()) state.ws.send(JSON.stringify({ type: 'mute', value: state.muted || state.deafened }));
  updateControls();
}

function togglePtt() {
  state.ptt = !state.ptt;
  if (!state.ptt) state.pttHeld = false;
  updateControls();
}

// 游戏里鼠标被锁住，靠全局热键 F9 一键关/开麦；默认是开着的，不按键也能自由说话
function toggleGameMic() {
  state.micOpen = !state.micOpen;
  if (!state.micOpen) state.speaking = false;
  if (ensureWsOpen()) {
    state.ws.send(JSON.stringify({ type: 'mute', value: state.muted || state.deafened || !state.micOpen }));
  }
  updateControls();
  toast(state.micOpen ? '麦克风已开（游戏内按 F9 可随时关）' : '麦克风已关（再按 F9 开）', 'info', 2200);
}

function updateTalkLine() {
  if (!els.talk) return;
  els.talk.dataset.state = state.micOpen ? 'on' : 'off';
  els.talk.textContent = state.micOpen
    ? '游戏内 F9：麦克风已开（按一下关）'
    : '游戏内 F9：麦克风已关（按一下开）';
}

function bind() {
  document.querySelector('#mode-tabs').addEventListener('click', (e) => {
    const tab = e.target.closest('.mode-tab');
    if (tab) setMode(tab.dataset.mode);
  });
  els.enter.addEventListener('click', enter);
  els.leave.addEventListener('click', leave);
  els.mute.addEventListener('click', toggleMute);
  els.deafen.addEventListener('click', toggleDeafen);
  els.pttBtn.addEventListener('click', togglePtt);
  els.room.addEventListener('input', () => {
    els.room.value = normalizeRoom(els.room.value);
  });
  els.joinRoom.addEventListener('input', () => {
    els.joinRoom.value = normalizeRoom(els.joinRoom.value);
  });
  els.room.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') enter();
  });
  els.joinPass.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') enter();
  });
  document.getElementById('copy-room').addEventListener('click', async () => {
    const text = state.host
      ? `${state.localAddress || '你的IP'}:${state.port} 房间号 ${state.room}`
      : state.room;
    try {
      await navigator.clipboard.writeText(text);
      toast('邀请信息已复制', 'success', 1600);
    } catch {
      toast('复制失败', 'error');
    }
  });
  document.getElementById('v-pin').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const next = !btn.classList.contains('active');
    await api.voice.setAlwaysOnTop(next);
    btn.classList.toggle('active', next);
  });
  document.getElementById('v-min').addEventListener('click', () => api.window.minimize());
  document.getElementById('v-close').addEventListener('click', () => api.window.close());
  els.device.addEventListener('change', restartMic);

  window.addEventListener('keydown', (e) => {
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if (typing) return;
    if (e.ctrlKey && e.key.toLowerCase() === 'm') {
      e.preventDefault();
      toggleMute();
    } else if (e.ctrlKey && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      toggleDeafen();
    } else if (e.code === 'Space' && state.ptt && state.connected) {
      e.preventDefault();
      state.pttHeld = true;
      updateControls();
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space' && state.ptt) {
      state.pttHeld = false;
      updateControls();
    }
  });
  window.addEventListener('beforeunload', () => {
    state.intentional = true;
    cleanupSocket();
    stopAudio();
  });

  api.voice.onParams((params) => {
    if (state.connected || !params) return;
    if (params.mode === 'join') {
      setMode('join');
      if (params.host) els.host.value = params.host;
      if (params.port) els.joinPort.value = params.port;
      if (params.room) els.joinRoom.value = normalizeRoom(params.room);
    } else if (params.mode === 'host') {
      setMode('host');
      if (params.room) els.room.value = normalizeRoom(params.room);
    }
  });

  // 游戏内全局热键 F9：不用鼠标、不用切窗口就能关/开麦
  api.voice.onPttPress?.(() => toggleGameMic());
  api.voice.onPttUnavailable?.((key) =>
    toast(`${key || 'F9'} 被别的程序占用，游戏内没法按键关麦；关掉占用它的软件后重开语音窗口`, 'error', 7000)
  );
}

async function boot() {
  bind();
  setMode('host');
  try {
    const config = await api.config.get();
    const account = config.accounts?.find((a) => a.id === config.selectedAccountId) || config.accounts?.[0];
    const name = config.voice?.name || account?.name || 'Steve';
    els.name.value = name;
    els.port.value = config.voice?.port || 25919;
    els.joinPort.value = config.voice?.port || 25919;
    els.room.value = config.voice?.lastRoom || generateRoom();
    els.joinRoom.value = config.voice?.lastRoom || '';
  } catch {
    els.room.value = generateRoom();
  }

  const params = new URLSearchParams(location.search);
  if (params.get('name')) els.name.value = sanitizeName(params.get('name'));
  if (params.get('port')) {
    els.port.value = params.get('port');
    els.joinPort.value = params.get('port');
  }
  if (params.get('room')) {
    els.room.value = normalizeRoom(params.get('room'));
    els.joinRoom.value = normalizeRoom(params.get('room'));
  }
  if (params.get('host')) els.host.value = params.get('host');
  if (params.get('pass')) els.pass.value = params.get('pass');
  if (params.get('codec') === 'pcm') state.codec.forcePcm = true;

  let mode = params.get('mode');
  if (mode !== 'join') mode = 'host';
  setMode(mode);

  if (params.get('autostart') === '1') {
    setTimeout(enter, 350);
    return;
  }
  if (mode === 'host' && params.get('mode')) {
    setTimeout(enter, 300);
    return;
  }
  if (mode === 'join' && params.get('host')) {
    setTimeout(enter, 300);
    return;
  }
  const status = await api.voice.status().catch(() => null);
  if (status?.running) {
    state.host = true;
    state.room = status.room;
    state.port = status.port;
    try {
      const lan = await api.lan.status();
      state.localAddresses = lan.addresses || [];
      state.localAddress = state.localAddresses[0]?.address || '';
    } catch {
      state.localAddress = '';
      state.localAddresses = [];
    }
    connect('127.0.0.1', status.port, status.room, '');
  }
}

boot();
