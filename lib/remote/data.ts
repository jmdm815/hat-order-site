import { readJson, removeJson, writeJson } from "./store";

// The documents JM Remote keeps (all private):
//   devices.json   paired phones and their passkeys
//   pairing.json   the current one-time pairing code (hashed) while the Mac shows it
//   helper.json    when the Mac helper last checked in
//   pending.json   a phone's connection request waiting for the Mac
//   answer-<sid>   the Mac's reply to that request

export type Device = {
  id: string; // credential id (base64url)
  publicKey: string; // base64url
  counter: number;
  transports?: string[];
  name: string;
  createdAt: string;
  lastUsed?: string;
};
export type Pairing = { hash: string; expires: number; attempts: number };
export type HelperStatus = { lastSeen: number; screen?: { w: number; h: number }; version?: string };
export type Pending = { sid: string; offer: RTCSessionDescriptionInit; device: string; created: number };
export type Answer = { answer: RTCSessionDescriptionInit; created: number } | { error: string; created: number };

export const getDevices = async () => (await readJson<Device[]>("devices")) ?? [];
export const saveDevices = (d: Device[]) => writeJson("devices", d);

export const getPairing = () => readJson<Pairing>("pairing");
export const savePairing = (p: Pairing) => writeJson("pairing", p);
export const clearPairing = () => removeJson("pairing");

export const getHelper = () => readJson<HelperStatus>("helper");
export const saveHelper = (h: HelperStatus) => writeJson("helper", h);
export const helperOnline = (h: HelperStatus | null) => Boolean(h && Date.now() - h.lastSeen < 45_000);

export const getPending = () => readJson<Pending>("pending");
export const savePending = (p: Pending) => writeJson("pending", p);
export const clearPending = () => removeJson("pending");

export const getAnswer = (sid: string) => readJson<Answer>(`answer-${sid}`);
export const saveAnswer = (sid: string, a: Answer) => writeJson(`answer-${sid}`, a);
export const clearAnswer = (sid: string) => removeJson(`answer-${sid}`);
