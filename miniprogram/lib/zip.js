function utf8Encode(value) {
  const binary = unescape(encodeURIComponent(value));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function utf8Decode(bytes) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return decodeURIComponent(escape(binary));
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xEDB88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (let index = 0; index < bytes.length; index += 1) crc = CRC_TABLE[(crc ^ bytes[index]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('zip input must be binary');
}

function concat(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  parts.forEach(part => { result.set(part, offset); offset += part.length; });
  return result;
}

function u16(value) { return [value & 0xFF, (value >>> 8) & 0xFF]; }
function u32(value) { return [value & 0xFF, (value >>> 8) & 0xFF, (value >>> 16) & 0xFF, (value >>> 24) & 0xFF]; }

function zip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const names = Object.keys(files);
  if (names.length > 5000) throw new Error('zip has too many entries');
  names.forEach(name => {
    const data = toBytes(files[name]);
    const nameBytes = utf8Encode(name);
    const checksum = crc32(data);
    const header = Uint8Array.from([
      ...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x0021),
      ...u32(checksum), ...u32(data.length), ...u32(data.length), ...u16(nameBytes.length), ...u16(0)
    ]);
    localParts.push(header, nameBytes, data);
    const central = Uint8Array.from([
      ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x0021),
      ...u32(checksum), ...u32(data.length), ...u32(data.length), ...u16(nameBytes.length), ...u16(0), ...u16(0),
      ...u16(0), ...u16(0), ...u32(0), ...u32(offset)
    ]);
    centralParts.push(central, nameBytes);
    offset += header.length + nameBytes.length + data.length;
  });
  const directory = concat(centralParts);
  const end = Uint8Array.from([
    ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(names.length), ...u16(names.length),
    ...u32(directory.length), ...u32(offset), ...u16(0)
  ]);
  return concat([...localParts, directory, end]);
}

function read16(view, offset) { return view.getUint16(offset, true); }
function read32(view, offset) { return view.getUint32(offset, true); }

function unzip(input) {
  const bytes = toBytes(input);
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('not a zip file');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let position = bytes.length - 22; position >= Math.max(0, bytes.length - 65557); position -= 1) {
    if (view.getUint32(position, true) === 0x06054b50) { end = position; break; }
  }
  if (end < 0) throw new Error('zip directory missing');
  const count = read16(view, end + 10);
  const directorySize = read32(view, end + 12);
  const directoryOffset = read32(view, end + 16);
  if (count > 5000 || directoryOffset + directorySize > bytes.length) throw new Error('zip directory invalid');
  const files = {};
  let position = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    if (position + 46 > bytes.length || view.getUint32(position, true) !== 0x02014b50) throw new Error('zip entry invalid');
    const flags = read16(view, position + 8);
    const method = read16(view, position + 10);
    const checksum = read32(view, position + 16);
    const size = read32(view, position + 20);
    const uncompressed = read32(view, position + 24);
    const nameLength = read16(view, position + 28);
    const extraLength = read16(view, position + 30);
    const commentLength = read16(view, position + 32);
    const localOffset = read32(view, position + 42);
    if (flags & 1 || method !== 0 || size !== uncompressed) throw new Error('unsupported zip entry');
    const nameEnd = position + 46 + nameLength;
    if (nameEnd > bytes.length) throw new Error('zip name invalid');
    const name = utf8Decode(bytes.subarray(position + 46, nameEnd));
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) throw new Error('zip local header invalid');
    const localNameLength = read16(view, localOffset + 26);
    const localExtraLength = read16(view, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + size > bytes.length) throw new Error('zip data truncated');
    const data = bytes.slice(dataStart, dataStart + size);
    if (crc32(data) !== checksum) throw new Error('zip checksum invalid');
    if (Object.prototype.hasOwnProperty.call(files, name)) throw new Error('zip contains duplicate names');
    files[name] = data;
    position = nameEnd + extraLength + commentLength;
  }
  return files;
}

module.exports = { zip, unzip, utf8Encode, utf8Decode };
