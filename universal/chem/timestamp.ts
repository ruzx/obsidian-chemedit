// Trusted time stamps (RFC 3161): the request for a checksum, and what the answer says. Only the checksum is ever sent.

const HEX = (b: ArrayLike<number>) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export async function sha256(data: Uint8Array | string): Promise<string> {
  const d = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return HEX(new Uint8Array(await crypto.subtle.digest("SHA-256", d as Uint8Array<ArrayBuffer>)));
}
const bytes = (hex: string) => (hex.match(/../g) ?? []).map((x) => parseInt(x, 16));

const SHA256_ID = [0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00];
/** Time stamp request for a SHA-256 checksum; asks for the service's certificate to be included. */
export function stampRequest(hash: string, nonce: Uint8Array): Uint8Array {
  const h = bytes(hash), n = [...nonce];
  if (h.length !== 32 || n.length !== 8) throw new Error("Not a SHA-256 checksum");
  n[0] = (n[0] & 0x7f) | 0x40; // positive number, no leading zero
  const imprint = [0x30, SHA256_ID.length + 34, ...SHA256_ID, 0x04, 32, ...h];
  const body = [0x02, 1, 1, ...imprint, 0x02, 8, ...n, 0x01, 1, 0xff];
  return Uint8Array.from([0x30, body.length, ...body]);
}

/** Time in an answer that was granted for this checksum. The service's signature is not checked here. */
export function stampTime(answer: Uint8Array, hash: string): Date {
  const len = (i: number): [number, number] => { const l = answer[i]; if (l < 128) return [l, i + 1]; let v = 0; const n = l & 127; for (let k = 1; k <= n; k++) v = v * 256 + answer[i + k]; return [v, i + 1 + n]; };
  if (answer[0] !== 0x30) throw new Error("The time stamp service sent no time stamp");
  const st = len(1)[1];
  const status = answer[st] === 0x30 ? answer[len(st + 1)[1] + 2] : 99;
  if (status > 1) throw new Error(`The time stamp service refused (status ${status})`);
  const want = bytes(hash);
  for (let i = 0; i + 34 < answer.length; i++) {
    if (answer[i] !== 0x04 || answer[i + 1] !== 32 || want.some((b, k) => answer[i + 2 + k] !== b)) continue;
    for (let j = i + 34; j < Math.min(answer.length - 15, i + 80); j++) if (answer[j] === 0x18) {
      const t = String.fromCharCode(...answer.subarray(j + 2, j + 2 + answer[j + 1])), m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(?:\.\d+)?Z$/.exec(t);
      if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
    }
  }
  throw new Error("The time stamp does not belong to this file");
}
export const STAMP_SERVICES: Record<string, string> = { "": "Off", "http://zeitstempel.dfn.de": "DFN (German universities, non-commercial)", "http://timestamp.digicert.com": "DigiCert", own: "Another service…" };
