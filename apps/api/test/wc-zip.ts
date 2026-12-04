/** Reads a ZIP with stored entries (what the Pharmacy writes) into name -> bytes. Test helper. */
export function readZip(b: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let i = 0;
  while (b.readUInt32LE(i) === 0x04034b50) {
    const size = b.readUInt32LE(i + 18), nameLen = b.readUInt16LE(i + 26), extra = b.readUInt16LE(i + 28);
    const name = b.subarray(i + 30, i + 30 + nameLen).toString("utf8");
    out.set(name, b.subarray(i + 30 + nameLen + extra, i + 30 + nameLen + extra + size));
    i += 30 + nameLen + extra + size;
  }
  return out;
}
