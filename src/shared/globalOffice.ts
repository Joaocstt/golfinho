import { z } from "zod";

const id = z.string().min(1).max(128);
const token = z.string().min(1).max(512);
const path = z.string().max(2048);
const name = z.string().trim().min(1).max(80);
const error = z.string().max(400);
const room = z.strictObject({ id, name });
const operation = z.enum(["list", "read"]);
const appearance = z.record(z.string().max(80), z.unknown()).refine((data) => {
  try {
    return JSON.stringify(data).length <= 16_384;
  } catch {
    return false;
  }
});
const profile = { look: appearance, deskStyle: appearance };

const position = z.strictObject({
  x: z.number().min(-15).max(24),
  z: z.number().min(-24).max(13),
  rotation: z.number().min(-2 * Math.PI).max(2 * Math.PI),
});
const activity = z.strictObject({
  project: z.string().max(200),
  provider: z.enum(["codex", "claude", "antigravity", "opencode"]).optional(),
  state: z.enum(["idle", "running", "approval", "error"]),
  files: z.boolean(),
  revision: id,
});
const peer = z.strictObject({
  id,
  name,
  desk: z.number().int().min(0).max(15),
  ...profile,
  position,
  activity,
});
const chat = {
  revision: id,
  kind: z.enum(["delta", "message"]),
  text: z.string().min(1).max(16_384),
};
const fileRequest = { id, revision: id, operation, path };
const fileData = z.union([
  z.strictObject({ entries: z.array(z.strictObject({
    name: z.string().min(1).max(255),
    kind: z.enum(["file", "directory"]),
  })).max(1000) }),
  z.strictObject({ text: z.string().max(262_144) }),
]);
const fileResult = z.strictObject({
  type: z.literal("fileResult"), id, data: fileData.optional(), error: error.optional(),
});
export const globalOfficeClientMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("join"), token: token.optional(), invite: token.optional(), name: name.optional(), roomName: name.optional() }),
  z.strictObject({ type: z.literal("invite"), id }),
  z.strictObject({ type: z.literal("profile"), ...profile }),
  z.strictObject({ type: z.literal("move"), position }),
  z.strictObject({ type: z.literal("activity"), activity }),
  z.strictObject({ type: z.literal("chat"), ...chat }),
  z.strictObject({ type: z.literal("fileRequest"), ...fileRequest, targetId: id }),
  fileResult,
]);
export const globalOfficeServerMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("welcome"), selfId: id, token, admin: z.boolean(), room, peers: z.array(peer).max(16) }),
  z.strictObject({ type: z.literal("peer"), peer }),
  z.strictObject({ type: z.literal("left"), peerId: id }),
  z.strictObject({ type: z.literal("invite"), id, code: token }),
  z.strictObject({ type: z.literal("chat"), peerId: id, ...chat }),
  z.strictObject({ type: z.literal("fileRequest"), ...fileRequest }),
  fileResult,
  z.strictObject({ type: z.literal("error"), id: id.optional(), message: error }),
]);
export const globalOfficeActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("state") }),
  z.strictObject({ type: z.literal("rooms"), url: z.string().max(512) }),
  z.strictObject({
    type: z.literal("join"), url: z.string().max(512), invite: token.optional(), name: name.optional(),
    roomName: name.optional(), roomId: id.optional(), taskId: id.optional(),
  }),
  z.strictObject({ type: z.literal("leave") }),
  z.strictObject({ type: z.literal("dismissTutorial") }),
  z.strictObject({ type: z.literal("invite") }),
  z.strictObject({ type: z.literal("profile"), ...profile }),
  z.strictObject({ type: z.literal("move"), position }),
  z.strictObject({ type: z.literal("task"), taskId: id.nullable() }),
  z.strictObject({ type: z.literal("share"), enabled: z.boolean() }),
  z.strictObject({ type: z.literal("file"), targetId: id, revision: id, operation, path }),
]);

export type GlobalOfficeRoom = z.infer<typeof room>;
export type GlobalOfficePeer = z.infer<typeof peer>;
export type GlobalOfficeClientMessage = z.infer<typeof globalOfficeClientMessageSchema>;
export type GlobalOfficeServerMessage = z.infer<typeof globalOfficeServerMessageSchema>;
export type GlobalOfficeAction = z.infer<typeof globalOfficeActionSchema>;
export type GlobalOfficeFile = z.infer<typeof fileData>;
export type GlobalOfficeChat = { lines: string[]; draft: string };
export interface GlobalOfficeState {
  connection: "offline" | "connecting" | "online" | "reconnecting";
  error: string;
  selfId: string;
  room: GlobalOfficeRoom | null;
  tutorial?: boolean;
  admin: boolean;
  peers: GlobalOfficePeer[];
  chats: Record<string, GlobalOfficeChat>;
  taskId: string | null;
  projectName: string;
  files: boolean;
  canShare?: boolean;
}
