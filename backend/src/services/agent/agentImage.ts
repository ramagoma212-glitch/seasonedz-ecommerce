// Milestone 209 phase 2: checks an image ChatGPT sends for a product before
// it is held for the owner's approval. Pure functions, no I/O.
//
// The type is decided from the file's own bytes, never from a file name or
// a declared type, and the size and pixel dimensions must be sensible for
// a product photo. The same 5 MB and JPEG/PNG/WebP rules as uploading in
// Admin apply.
import { createHash } from "node:crypto";

export const AGENT_IMAGE_LIMITS = {
  maxBytes: 5 * 1024 * 1024,
  minSide: 300,
  maxSide: 8000,
  maxAspectRatio: 4,
} as const;

export class AgentImageError extends Error {
  statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "AgentImageError";
  }
}

export interface CheckedImage {
  buffer: Buffer;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  sizeBytes: number;
  sha256: string;
}

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export function decodeBase64Image(raw: unknown): Buffer {
  if (typeof raw !== "string" || !raw.trim()) throw new AgentImageError("imageBase64 is required: the image file encoded as base64.");
  let text = raw.trim();
  const dataUrl = /^data:[a-z/+.-]+;base64,/i.exec(text);
  if (dataUrl) text = text.slice(dataUrl[0].length);
  text = text.replace(/\s+/g, "");
  if (text.length > Math.ceil((AGENT_IMAGE_LIMITS.maxBytes * 4) / 3) + 4) throw new AgentImageError("The image is larger than 5 MB.");
  if (text.length % 4 !== 0 || !BASE64_RE.test(text)) throw new AgentImageError("imageBase64 is not valid base64.");
  return Buffer.from(text, "base64");
}

function jpegSize(b: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const length = b.readUInt16BE(i + 2);
    if (length < 2) return null;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + length;
  }
  return null;
}

function webpSize(b: Buffer): { width: number; height: number } | null {
  if (b.length < 30) return null;
  const chunk = b.toString("ascii", 12, 16);
  if (chunk === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (chunk === "VP8L") {
    const b0 = b[21]!, b1 = b[22]!, b2 = b[23]!, b3 = b[24]!;
    return { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
  }
  if (chunk === "VP8X") return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  return null;
}

export function sniffImage(b: Buffer): { mimeType: CheckedImage["mimeType"]; width: number; height: number } {
  if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && b.toString("ascii", 12, 16) === "IHDR") {
    return { mimeType: "image/png", width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    const size = jpegSize(b);
    if (!size) throw new AgentImageError("The JPEG file is damaged or incomplete.");
    return { mimeType: "image/jpeg", ...size };
  }
  if (b.length >= 16 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
    const size = webpSize(b);
    if (!size) throw new AgentImageError("The WebP file is damaged or incomplete.");
    return { mimeType: "image/webp", ...size };
  }
  throw new AgentImageError("Only JPEG, PNG or WebP photos can be added to a product.");
}

export function checkProductImage(raw: unknown): CheckedImage {
  const buffer = decodeBase64Image(raw);
  const L = AGENT_IMAGE_LIMITS;
  if (buffer.length === 0) throw new AgentImageError("The image is empty.");
  if (buffer.length > L.maxBytes) throw new AgentImageError("The image is larger than 5 MB.");
  const { mimeType, width, height } = sniffImage(buffer);
  if (width < L.minSide || height < L.minSide) throw new AgentImageError(`The image is ${width} x ${height} pixels. Product photos must be at least ${L.minSide} x ${L.minSide}.`);
  if (width > L.maxSide || height > L.maxSide) throw new AgentImageError(`The image is ${width} x ${height} pixels. The largest allowed side is ${L.maxSide} pixels.`);
  if (Math.max(width, height) / Math.min(width, height) > L.maxAspectRatio) throw new AgentImageError("The image is too long and narrow for a product photo.");
  return { buffer, mimeType, width, height, sizeBytes: buffer.length, sha256: createHash("sha256").update(buffer).digest("hex") };
}
