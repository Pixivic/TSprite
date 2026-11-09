const MAX_ZIP_BYTES = 256 * 1024 * 1024;
const textEncoder = new TextEncoder();

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[i] = c >>> 0;
}
function crc32(data) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zipDate(d) {
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  return ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
}
const zipTime = (d) => (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
function localHeader(filename, size, crc, date) {
  const a = new Uint8Array(30 + filename.length),
    d = new DataView(a.buffer);
  d.setUint32(0, 0x04034b50, true);
  d.setUint16(4, 20, true);
  d.setUint16(6, 0x0800, true);
  d.setUint16(8, 0, true);
  d.setUint16(10, zipTime(date), true);
  d.setUint16(12, zipDate(date), true);
  d.setUint32(14, crc, true);
  d.setUint32(18, size, true);
  d.setUint32(22, size, true);
  d.setUint16(26, filename.length, true);
  d.setUint16(28, 0, true);
  a.set(filename, 30);
  return a;
}
function centralHeader(filename, size, crc, date, offset) {
  const a = new Uint8Array(46 + filename.length),
    d = new DataView(a.buffer);
  d.setUint32(0, 0x02014b50, true);
  d.setUint16(4, 20, true);
  d.setUint16(6, 20, true);
  d.setUint16(8, 0x0800, true);
  d.setUint16(10, 0, true);
  d.setUint16(12, zipTime(date), true);
  d.setUint16(14, zipDate(date), true);
  d.setUint32(16, crc, true);
  d.setUint32(20, size, true);
  d.setUint32(24, size, true);
  d.setUint16(28, filename.length, true);
  d.setUint32(42, offset, true);
  a.set(filename, 46);
  return a;
}

export async function createZip(entries, onProgress = () => {}) {
  if (entries.length > 65535) throw Error('ZIP format supports at most 65,535 files.');
  const total = entries.reduce((sum, f) => sum + f.blob.size, 0);
  if (total > MAX_ZIP_BYTES)
    throw Error('Export exceeds 256 MB. Split your files into smaller batches.');
  const parts = [],
    centers = [];
  const date = new Date();
  let offset = 0,
    centerSize = 0;
  for (let index = 0; index < entries.length; index++) {
    const { name, blob } = entries[index];
    const filename = textEncoder.encode(name);
    if (filename.length > 65535) throw Error('One output filename is too long for ZIP.');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length >= 0xffffffff) throw Error('An image is too large for a standard ZIP file.');
    const crc = crc32(bytes);
    const local = localHeader(filename, bytes.length, crc, date);
    const central = centralHeader(filename, bytes.length, crc, date, offset);
    if (offset + local.length + bytes.length >= 0xffffffff)
      throw Error('ZIP would exceed 4 GB. Split the batch.');
    parts.push(local, bytes);
    centers.push(central);
    offset += local.length + bytes.length;
    centerSize += central.length;
    onProgress(index + 1, entries.length);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  if (offset + centerSize >= 0xffffffff) throw Error('ZIP would exceed 4 GB. Split the batch.');
  const end = new Uint8Array(22),
    view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, entries.length, true);
  view.setUint16(10, entries.length, true);
  view.setUint32(12, centerSize, true);
  view.setUint32(16, offset, true);
  return new Blob([...parts, ...centers, end], { type: 'application/zip' });
}
