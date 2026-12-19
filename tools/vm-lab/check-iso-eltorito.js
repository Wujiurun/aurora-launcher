// Quick El Torito check: does this ISO carry a UEFI (platform 0xEF) boot image?
const fs = require('fs');
const file = process.argv[2];
const fd = fs.openSync(file, 'r');
const sector = 2048;
const buf = Buffer.alloc(sector * 8);
fs.readSync(fd, buf, 0, buf.length, 16 * sector);

const idx = buf.indexOf('EL TORITO SPECIFICATION');
console.log('ISO:', file);
console.log('El Torito tag:', idx >= 0 ? 'found at sector ' + (16 + Math.floor(idx / sector)) : 'NOT FOUND');
if (idx < 0) process.exit(1);

// boot catalog LBA is a 4-byte little endian at offset 0x47 of the boot record
const rec = 16 * sector;
const catLba = buf.readUInt32LE(0x47);
console.log('boot catalog LBA:', catLba);

const cat = Buffer.alloc(sector);
fs.readSync(fd, cat, 0, sector, catLba * sector);
const count = cat.readUInt16LE(0x1e);
console.log('validation entry platform id:', '0x' + cat[0].toString(16), 'entries:', count);
const names = { 0x00: 'x86 BIOS', 0xEF: 'UEFI', 0x0E: 'x86-64?', 0xAA: 'Itanium' };
for (let i = 1; i <= count; i++) {
  const off = i * 32;
  const platform = cat[off];
  const media = cat[off + 1];
  const sectors = cat.readUInt16LE(off + 6);
  const lba = cat.readUInt32LE(off + 8);
  console.log(
    `  entry ${i}: platform=0x${platform.toString(16)} (${names[platform] || '?'}) media=0x${media.toString(16)} sectors=${sectors} lba=${lba}`
  );
}
fs.closeSync(fd);
