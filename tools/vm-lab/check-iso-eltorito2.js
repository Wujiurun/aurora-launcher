// Dump the El Torito boot catalog properly (validation entry + initial entry + sections).
const fs = require('fs');
const file = process.argv[2];
const fd = fs.openSync(file, 'r');
const sector = 2048;
const head = Buffer.alloc(sector * 20);
fs.readSync(fd, head, 0, head.length, 16 * sector);
const idx = head.indexOf('EL TORITO SPECIFICATION');
if (idx < 0) { console.log('no el torito'); process.exit(1); }
const catLba = head.readUInt32LE((16 * sector - 16 * sector) + 0x47); // offset inside the volume descriptor
const cat = Buffer.alloc(sector * 4);
fs.readSync(fd, cat, 0, cat.length, catLba * sector);
console.log('catalog LBA', catLba);
console.log('validation entry:', cat.subarray(0, 8).toString('hex'), 'id=' + cat.subarray(4, 0x1e).toString('ascii').trim(), 'key55=' + cat[0x1e] + '/' + cat[0x1f]);
const hex = (b, n) => b.subarray(0, n).toString('hex');
for (const off of [32, 64, 96, 128, 160]) {
  const e = cat.subarray(off, off + 32);
  const indicator = e[0];
  const platform = e[1];
  const lba = e.readUInt32LE(8);
  const sectors = e.readUInt16LE(6);
  console.log(
    `off ${off}: ind=0x${indicator.toString(16)} platform=0x${platform.toString(16)} media=0x${e[2].toString(16)} sectors=${sectors} lba=${lba} raw=${hex(e, 12)}`
  );
}
fs.closeSync(fd);
