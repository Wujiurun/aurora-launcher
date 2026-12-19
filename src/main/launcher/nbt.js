'use strict';

/**
 * Minecraft 的 NBT（Named Binary Tag）最小实现。
 * 目前用于：读存档 level.dat、读写 servers.dat。
 */

const zlib = require('zlib');

const TAG = {
  END: 0,
  BYTE: 1,
  SHORT: 2,
  INT: 3,
  LONG: 4,
  FLOAT: 5,
  DOUBLE: 6,
  BYTE_ARRAY: 7,
  STRING: 8,
  LIST: 9,
  COMPOUND: 10,
  INT_ARRAY: 11,
  LONG_ARRAY: 12,
};

class Reader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
  }

  u8() {
    const v = this.buf.readUInt8(this.pos);
    this.pos += 1;
    return v;
  }

  i8() {
    const v = this.buf.readInt8(this.pos);
    this.pos += 1;
    return v;
  }

  i16() {
    const v = this.buf.readInt16BE(this.pos);
    this.pos += 2;
    return v;
  }

  u16() {
    const v = this.buf.readUInt16BE(this.pos);
    this.pos += 2;
    return v;
  }

  i32() {
    const v = this.buf.readInt32BE(this.pos);
    this.pos += 4;
    return v;
  }

  i64() {
    const v = this.buf.readBigInt64BE(this.pos);
    this.pos += 8;
    return v;
  }

  f32() {
    const v = this.buf.readFloatBE(this.pos);
    this.pos += 4;
    return v;
  }

  f64() {
    const v = this.buf.readDoubleBE(this.pos);
    this.pos += 8;
    return v;
  }

  bytes(n) {
    const v = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }

  string() {
    const len = this.u16();
    return this.bytes(len).toString('utf8');
  }

  payload(type) {
    switch (type) {
      case TAG.BYTE:
        return this.i8();
      case TAG.SHORT:
        return this.i16();
      case TAG.INT:
        return this.i32();
      case TAG.LONG:
        return this.i64();
      case TAG.FLOAT:
        return this.f32();
      case TAG.DOUBLE:
        return this.f64();
      case TAG.BYTE_ARRAY: {
        const len = this.i32();
        return Buffer.from(this.bytes(len));
      }
      case TAG.STRING:
        return this.string();
      case TAG.LIST: {
        const itemType = this.u8();
        const len = this.i32();
        const arr = [];
        for (let i = 0; i < len; i += 1) arr.push(this.payload(itemType));
        return { __type: itemType, value: arr };
      }
      case TAG.COMPOUND: {
        const obj = {};
        while (true) {
          const t = this.u8();
          if (t === TAG.END) break;
          const name = this.string();
          obj[name] = this.payload(t);
        }
        return obj;
      }
      case TAG.INT_ARRAY: {
        const len = this.i32();
        const arr = [];
        for (let i = 0; i < len; i += 1) arr.push(this.i32());
        return arr;
      }
      case TAG.LONG_ARRAY: {
        const len = this.i32();
        const arr = [];
        for (let i = 0; i < len; i += 1) arr.push(this.i64());
        return arr;
      }
      case TAG.END:
        return null;
      default:
        throw new Error(`未知 NBT 标签类型 ${type}`);
    }
  }

  root() {
    const type = this.u8();
    if (type !== TAG.COMPOUND) throw new Error('NBT 根标签不是 Compound');
    this.string(); // 根名字
    return this.payload(TAG.COMPOUND);
  }
}

function readNbt(buf) {
  let data = buf;
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) data = zlib.gunzipSync(buf);
  return new Reader(data).root();
}

class Writer {
  constructor() {
    this.chunks = [];
  }

  push(buf) {
    this.chunks.push(buf);
  }

  u8(v) {
    const b = Buffer.alloc(1);
    b.writeUInt8(v & 0xff);
    this.push(b);
  }

  i16(v) {
    const b = Buffer.alloc(2);
    b.writeInt16BE(v);
    this.push(b);
  }

  i32(v) {
    const b = Buffer.alloc(4);
    b.writeInt32BE(v);
    this.push(b);
  }

  str(s) {
    const b = Buffer.from(String(s), 'utf8');
    const len = Buffer.alloc(2);
    len.writeUInt16BE(b.length);
    this.push(len);
    this.push(b);
  }

  tag(type, name, writePayload) {
    this.u8(type);
    this.str(name);
    writePayload();
  }

  buffer() {
    return Buffer.concat(this.chunks);
  }
}

function writeServersDat(servers) {
  const w = new Writer();
  w.u8(TAG.COMPOUND);
  w.str('');
  // servers: list of compound
  w.u8(TAG.LIST);
  w.str('servers');
  w.u8(TAG.COMPOUND);
  w.i32(servers.length);
  for (const server of servers) {
    w.u8(TAG.STRING);
    w.str('name');
    w.str(server.name || 'Minecraft Server');
    w.u8(TAG.STRING);
    w.str('ip');
    w.str(server.ip);
    w.u8(TAG.BYTE);
    w.str('hidden');
    w.u8(server.hidden ? 1 : 0);
    w.u8(TAG.END);
  }
  w.u8(TAG.END);
  return zlib.gzipSync(w.buffer());
}

function readServersDat(buf) {
  try {
    const root = readNbt(buf);
    const list = root?.servers?.value || [];
    return list
      .filter((s) => s && s.ip)
      .map((s) => ({ name: String(s.name || ''), ip: String(s.ip), hidden: Boolean(s.hidden) }));
  } catch {
    return [];
  }
}

module.exports = { TAG, Reader, Writer, readNbt, writeServersDat, readServersDat };
