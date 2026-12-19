const asar = require("@electron/asar");
const fs = require("fs");
const buf = asar.extractFile("release/win-unpacked/resources/app.asar", "src\\main\\launcher\\lan.js");
fs.writeFileSync("D:\\vm-lab-check\\asar-lan.js", buf);
const text = buf.toString("utf8");
console.log("extracted bytes=" + buf.length);
for (const k of ["announceTargets", "directedBroadcast", "_joinAllInterfaces", "ipv4Interfaces"]) {
  console.log("  contains " + k + ": " + text.includes(k));
}
