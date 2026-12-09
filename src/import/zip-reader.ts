const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 256 * 1024 * 1024;

interface ZipEntry {
  method: number;
  flags: number;
  packed: number;
  size: number;
  offset: number;
}

export class ZipReader {
  private readonly view: DataView;
  private readonly entries = new Map<string, ZipEntry>();
  private directoryOffset = 0;

  constructor(private readonly buffer: ArrayBuffer) {
    this.view = new DataView(buffer);
    this.readDirectory();
  }

  private u16(at: number): number {
    return this.view.getUint16(at, true);
  }

  private u32(at: number): number {
    return this.view.getUint32(at, true);
  }

  private readDirectory(): void {
    const length = this.buffer.byteLength;
    for (let end = length - 22; end >= Math.max(0, length - 22 - 65535); end--) {
      if (this.u32(end) !== 0x06054b50 || end + 22 + this.u16(end + 20) !== length) {
        continue;
      }
      const count = this.u16(end + 10);
      let at = this.u32(end + 16);
      const limit = at + this.u32(end + 12);
      if (this.u16(end + 4) || this.u16(end + 6) || this.u16(end + 8) !== count ||
          count === 65535 || limit > end) {
        break;
      }
      this.directoryOffset = at;
      let expanded = 0;
      for (let i = 0; i < count; i++) {
        if (at + 46 > limit || this.u32(at) !== 0x02014b50) {
          throw new Error("Invalid ZIP directory");
        }
        const nameLength = this.u16(at + 28);
        const next = at + 46 + nameLength + this.u16(at + 30) + this.u16(at + 32);
        if (next > limit || this.u16(at + 34)) {
          throw new Error("Invalid ZIP entry");
        }
        const name = new TextDecoder().decode(new Uint8Array(this.buffer, at + 46, nameLength));
        const size = this.u32(at + 24);
        expanded += size;
        if (this.entries.has(name) || size > MAX_ENTRY_BYTES || expanded > MAX_EXPANDED_BYTES) {
          throw new Error("ZIP exceeds import limits or contains duplicate entries");
        }
        this.entries.set(name, {
          method: this.u16(at + 10), flags: this.u16(at + 8),
          packed: this.u32(at + 20), size, offset: this.u32(at + 42),
        });
        at = next;
      }
      return;
    }
    throw new Error("Invalid or unsupported ZIP archive");
  }

  async read(name: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
    const entry = this.entries.get(name);
    if (!entry) {
      return undefined;
    }
    const { offset, packed, size, method, flags } = entry;
    if ((flags & 1) || offset + 30 > this.directoryOffset || this.u32(offset) !== 0x04034b50 ||
        this.u16(offset + 8) !== method) {
      throw new Error("Invalid or encrypted ZIP entry");
    }
    const start = offset + 30 + this.u16(offset + 26) + this.u16(offset + 28);
    if (start + packed > this.directoryOffset) {
      throw new Error("Truncated ZIP entry");
    }
    const data = new Uint8Array(this.buffer, start, packed);
    if (method === 0 && packed === size) {
      return data;
    }
    if (method !== 8) {
      throw new Error("Unsupported ZIP compression");
    }

    // Enforce the claimed size while expanding, including for malformed archives.
    const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    const result = new Uint8Array(size);
    let written = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (written + value.length > size) {
          throw new Error("Invalid ZIP entry size");
        }
        result.set(value, written);
        written += value.length;
      }
      if (written !== size) {
        throw new Error("Truncated ZIP entry");
      }
      return result;
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}
