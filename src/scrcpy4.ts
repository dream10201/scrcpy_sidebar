import type { ScrcpyMediaStreamPacket } from "@yume-chan/scrcpy";
import { TransformStream } from "@yume-chan/stream-extra";

const Scrcpy4PacketFlagSession = 1n << 63n;
const Scrcpy4PacketFlagConfig = 1n << 62n;
const Scrcpy4PacketFlagKeyFrame = 1n << 61n;

export function isScrcpy4Version(version: string): boolean {
  return /^4(?:\.|$)/.test(version);
}

// scrcpy 4.x sends a raw framed media stream when send_stream_meta=false:
// 8-byte PTS+flags, 4-byte payload size, payload.
export function createScrcpy4MediaStreamTransformer(): TransformStream<Uint8Array, ScrcpyMediaStreamPacket> {
  const header = new Uint8Array(12);
  const view = new DataView(header.buffer);
  let target: Uint8Array = header;
  let filled = 0;

  return new TransformStream<Uint8Array, ScrcpyMediaStreamPacket>({
    transform(chunk, controller) {
      let offset = 0;
      while (offset < chunk.length) {
        const count = Math.min(target.length - filled, chunk.length - offset);
        target.set(chunk.subarray(offset, offset + count), filled);
        offset += count;
        filled += count;
        if (filled < target.length) {
          return;
        }
        filled = 0;
        if (target === header) {
          const size = view.getUint32(8);
          if (size > 64 * 1024 * 1024) {
            throw new RangeError(`Invalid scrcpy packet size: ${size}`);
          }
          target = new Uint8Array(size);
          if (size > 0) {
            continue;
          }
        }

        const data = target;
        target = header;
        const ptsAndFlags = view.getBigUint64(0);
        if (ptsAndFlags & Scrcpy4PacketFlagSession) {
          continue;
        }
        if (ptsAndFlags & Scrcpy4PacketFlagConfig) {
          controller.enqueue({ type: "configuration", data });
          continue;
        }
        controller.enqueue({
          type: "data",
          data,
          keyframe: !!(ptsAndFlags & Scrcpy4PacketFlagKeyFrame),
          pts: ptsAndFlags & (Scrcpy4PacketFlagKeyFrame - 1n),
        });
      }
    },
    flush() {
      if (target !== header || filled !== 0) {
        throw new Error("Incomplete scrcpy packet");
      }
    },
  });
}
