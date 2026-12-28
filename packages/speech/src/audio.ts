import { ServiceError } from "@olivercode/contracts";

export function wav(pcm: Buffer, rate = 16000) {
  if (!pcm.length || pcm.length % 2 || pcm.length > 9_600_000)
    throw new ServiceError("invalid_audio");
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// Only speech boundaries cross the native pipe. Never concatenate overlapping padding.
export function spokenAudio(pcm: Buffer, regions: [number, number][], filter: boolean) {
  let last = 0;
  const chunks: Buffer[] = [];
  for (const [begin, end] of regions) {
    const from = Math.max(last, 2 * (begin - 4096));
    const to = Math.min(pcm.length, 2 * (end + 2048));
    if (to <= from) continue;
    if (!filter) return pcm;
    chunks.push(pcm.subarray(from, to));
    last = to;
  }
  return Buffer.concat(chunks);
}
