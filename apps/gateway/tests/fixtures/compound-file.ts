/**
 * 复合文档文件（CFB）：Outlook 的邮件文件（msg）的容器。测试里现写一份，不用往仓库里放二进制的样例。
 * 按 [MS-CFB] 第三版写：每扇区 512 字节，不足 4096 字节的流放在根目录的迷你流里。
 */

export type CompoundEntry = { name: string; data: Buffer } | { name: string; children: CompoundEntry[] };

const SECTOR = 512;
const MINI_SECTOR = 64;
const MINI_CUTOFF = 4096;
const ENTRY_SIZE = 128;
const END_OF_CHAIN = 0xfffffffe;
const FAT_SECTOR = 0xfffffffd;
const ROOT = 5;
const STORAGE = 1;
const STREAM = 2;

interface Item {
  name: string;
  type: number;
  child: number;
  next: number;
  start: number;
  size: number;
  data: Buffer;
}

export function buildCompoundFile(children: CompoundEntry[]): Buffer {
  const items: Item[] = [{ name: "Root Entry", type: ROOT, child: -1, next: -1, start: END_OF_CHAIN, size: 0, data: Buffer.alloc(0) }];
  const add = (entries: CompoundEntry[]): number => {
    const ids = entries.map((entry) => {
      const stream = "data" in entry;
      const id = items.length;
      items.push({
        name: entry.name,
        type: stream ? STREAM : STORAGE,
        child: -1,
        next: -1,
        start: stream ? END_OF_CHAIN : 0,
        size: stream ? entry.data.length : 0,
        data: stream ? entry.data : Buffer.alloc(0),
      });
      return id;
    });
    ids.forEach((id, index) => {
      items[id]!.next = ids[index + 1] ?? -1;
    });
    entries.forEach((entry, index) => {
      if (!("data" in entry)) items[ids[index]!]!.child = add(entry.children);
    });
    return ids[0] ?? -1;
  };
  items[0]!.child = add(children);

  /** 分配连着的几个扇区，在文件分配表里串成链。返回第一个扇区的编号。 */
  const fat: number[] = [];
  const allocate = (count: number): number => {
    const first = fat.length;
    for (let index = 0; index < count; index += 1) fat.push(index === count - 1 ? END_OF_CHAIN : first + index + 1);
    return count === 0 ? END_OF_CHAIN : first;
  };

  const miniStream: Buffer[] = [];
  const miniFat: number[] = [];
  for (const item of items) {
    if (item.type !== STREAM || item.size === 0 || item.size >= MINI_CUTOFF) continue;
    const count = Math.ceil(item.size / MINI_SECTOR);
    item.start = miniFat.length;
    for (let index = 0; index < count; index += 1) miniFat.push(index === count - 1 ? END_OF_CHAIN : item.start + index + 1);
    miniStream.push(item.data, Buffer.alloc(count * MINI_SECTOR - item.size));
  }
  const rootData = Buffer.concat(miniStream);
  items[0]!.size = rootData.length;

  const directoryFirst = allocate(Math.ceil((items.length * ENTRY_SIZE) / SECTOR));
  for (const item of items) {
    if (item.type === STREAM && item.size >= MINI_CUTOFF) item.start = allocate(Math.ceil(item.size / SECTOR));
  }
  items[0]!.start = allocate(Math.ceil(rootData.length / SECTOR));
  const miniFatSectors = Math.ceil((miniFat.length * 4) / SECTOR);
  const miniFatFirst = allocate(miniFatSectors);
  // 文件分配表自己也要占扇区，这些扇区也要登记。算到够用为止。
  let fatSectors = 1;
  while (Math.ceil((fat.length + fatSectors) / (SECTOR / 4)) > fatSectors) fatSectors += 1;
  const fatFirst = allocate(fatSectors);
  for (let index = fatFirst; index < fatFirst + fatSectors; index += 1) fat[index] = FAT_SECTOR;

  const file = Buffer.alloc((fat.length + 1) * SECTOR);
  file.set(Buffer.from("d0cf11e0a1b11ae1", "hex"), 0);
  file.writeUInt16LE(0x003e, 0x18);
  file.writeUInt16LE(0x0003, 0x1a);
  file.writeUInt16LE(0xfffe, 0x1c);
  file.writeUInt16LE(9, 0x1e);
  file.writeUInt16LE(6, 0x20);
  file.writeUInt32LE(fatSectors, 0x2c);
  file.writeUInt32LE(directoryFirst, 0x30);
  file.writeUInt32LE(MINI_CUTOFF, 0x38);
  file.writeUInt32LE(miniFatFirst, 0x3c);
  file.writeUInt32LE(miniFatSectors, 0x40);
  file.writeUInt32LE(END_OF_CHAIN, 0x44);
  file.writeUInt32LE(0, 0x48);
  file.fill(0xffffffff, 0x4c, 0x200);
  for (let index = 0; index < fatSectors; index += 1) file.writeUInt32LE(fatFirst + index, 0x4c + index * 4);

  items.forEach((item, position) => {
    const at = (directoryFirst + 1) * SECTOR + position * ENTRY_SIZE;
    const name = Buffer.from(`${item.name}\0`, "utf16le");
    file.fill(name.subarray(0, 64), at);
    file.writeUInt16LE(Math.min(64, name.length), at + 0x40);
    file.writeUInt8(item.type, at + 0x42);
    file.writeUInt8(1, at + 0x43);
    file.writeInt32LE(-1, at + 0x44);
    file.writeInt32LE(item.next, at + 0x48);
    file.writeInt32LE(item.child, at + 0x4c);
    file.writeUInt32LE(item.start, at + 0x74);
    file.writeUInt32LE(item.size, at + 0x78);
  });

  const sectors = (first: number, data: Buffer) => {
    if (first !== END_OF_CHAIN) file.fill(data.subarray(0, Math.ceil(data.length / SECTOR) * SECTOR), (first + 1) * SECTOR);
  };
  for (const item of items) {
    if (item.type === STREAM && item.size >= MINI_CUTOFF) sectors(item.start, item.data);
  }
  sectors(items[0]!.start, rootData);
  sectors(miniFatFirst, Buffer.from(new Uint32Array(miniFat).buffer));
  sectors(fatFirst, Buffer.from(new Uint32Array(fat).buffer));
  return file;
}
