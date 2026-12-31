export const EBML = [0x1a, 0x45, 0xdf, 0xa3]
export const SEGMENT = [0x18, 0x53, 0x80, 0x67]
export const SEEK_HEAD = [0x11, 0x4d, 0x9b, 0x74]
export const SEEK = [0x4d, 0xbb]
export const SEEK_ID = [0x53, 0xab]
export const SEEK_POSITION = [0x53, 0xac]
export const VOID = [0xec]
export const CRC32 = [0xbf]
export const INFO = [0x15, 0x49, 0xa9, 0x66]
export const TRACKS = [0x16, 0x54, 0xae, 0x6b]
export const CUES = [0x1c, 0x53, 0xbb, 0x6b]
export const TAGS = [0x12, 0x54, 0xc3, 0x67]
export const CLUSTER = [0x1f, 0x43, 0xb6, 0x75]

export function element(id: number[], payload: Buffer): Buffer {
  const size = Buffer.alloc(8)
  size.writeBigUInt64BE(BigInt(payload.length) | (0x01n << 56n))
  return Buffer.concat([Buffer.from(id), size, payload])
}

export function seek(target: number[], position: number): Buffer {
  const positionBytes = Buffer.alloc(4)
  positionBytes.writeUInt32BE(position)
  return element(SEEK, Buffer.concat([element(SEEK_ID, Buffer.from(target)), element(SEEK_POSITION, positionBytes)]))
}

export function matroska(...segmentChildren: Buffer[]): Buffer {
  return Buffer.concat([element(EBML, Buffer.alloc(4)), element(SEGMENT, Buffer.concat(segmentChildren))])
}
