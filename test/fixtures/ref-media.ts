// Tiny original fixtures, with no editor installation or game data.
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const chunk = (data: Buffer) => Buffer.concat([u32(data.length), data]);
const hex = (text: string) => Buffer.from(text.replaceAll(" ", ""), "hex");
export const makePacked = () => {
  const key = hex("00000001 0000000000000000");
  const pack = Buffer.concat([
    u32(1),
    hex("160100"),
    u32(1),
    key,
    u32(0),
    u32(0),
    u32(2),
    u32(1),
    u32(2),
    u32(1),
  ]);
  const body = Buffer.concat([
    u32(1),
    chunk(hex("020100 0003 72756e 0008 0008 0000 0000 0000 0000")),
    hex("0c"),
    chunk(Buffer.alloc(17)),
    hex("0001"),
    chunk(hex("0100060000")),
    hex("0001"),
    key,
    hex("00 0003 746970 2710 000a 0000 bff0000000000000 3ff0000000000000"),
    Buffer.alloc(17),
  ]);
  return Buffer.concat([
    hex("7741a8ff"),
    Buffer.from("PXLS%PACK_SECTION%"),
    chunk(pack),
    Buffer.from("%POSE_SECTION%"),
    chunk(body),
  ]);
};
const part = (type: number, buf: Buffer) => {
  const h = Buffer.alloc(6);
  h.writeUInt32LE(6 + buf.length);
  h.writeUInt16LE(type, 4);
  return Buffer.concat([h, buf]);
};
const frame = (chunks: Buffer[]) => {
  const header = Buffer.alloc(16);
  const out = Buffer.concat([header, ...chunks]);
  out.writeUInt32LE(out.length);
  out.writeUInt16LE(0xf1_fa, 4);
  out.writeUInt16LE(chunks.length, 6);
  out.writeUInt16LE(80, 8);
  return out;
};
export const makeAse = () => {
  const header = Buffer.alloc(128);
  header.writeUInt16LE(0xa5_e0, 4);
  header.writeUInt16LE(2, 6);
  header.writeUInt16LE(4, 8);
  header.writeUInt16LE(4, 10);
  header.writeUInt16LE(32, 12);
  const layer = part(
    0x20_04,
    hex("0100 0000 0000 00000000 0000 ff000000 0300 72696d")
  );
  const cel = part(
    0x20_05,
    hex("0000 0100 0100 ff 0000 0000 0000000000 0100 0100 ff8800ff")
  );
  const linked = part(
    0x20_05,
    hex("0000 0200 0100 ff 0100 0000 0000000000 0000")
  );
  const b = Buffer.concat([header, frame([layer, cel]), frame([linked])]);
  b.writeUInt32LE(b.length);
  return b;
};
