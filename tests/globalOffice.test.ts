import { afterEach, expect, test } from "vitest";
import { mkdtemp, mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { officeChatEvent, officeEndpoint } from "../src/main/globalOffice";
import { authorizeSharedProject, readSharedProject } from "../src/main/globalOfficeFiles";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("compartilha apenas texto público da IA e estado da execução", () => {
  expect(officeChatEvent({ type: "user", text: "privado" })).toBeNull();
  expect(officeChatEvent({ type: "tool_result", text: "log", isError: false })).toBeNull();
  expect(officeChatEvent({ type: "delta", kind: "thinking", text: "interno" })).toBeNull();
  expect(officeChatEvent({ type: "approval", id: "a", toolName: "shell", summary: "comando", canAlwaysAllow: false })).toEqual({ state: "approval" });
  expect(officeChatEvent({ type: "assistant", blocks: [
    { kind: "text", text: "visível" }, { kind: "tool", name: "shell", summary: "interno" },
  ] })).toEqual({ kind: "message", text: "visível" });
});

test("exige conexão criptografada fora do loopback", () => {
  expect(officeEndpoint("ws://127.0.0.1:8787")).toBe("ws://127.0.0.1:8787/");
  expect(officeEndpoint("wss://office.example.test/")).toBe("wss://office.example.test/");
  expect(() => officeEndpoint("ws://office.example.test/")).toThrow();
  expect(() => officeEndpoint("wss://user:secret@office.example.test/")).toThrow();
});

test("lista e lê texto da pasta autorizada e bloqueia caminhos sensíveis", async () => {
  const root = await mkdtemp(join(tmpdir(), "golfinho-office-files-"));
  roots.push(root);
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src", "main.ts"), "export const x = 1;");
  await writeFile(join(root, ".env.local"), "PASSWORD=private");
  await writeFile(join(root, ".git-credentials"), "https://credentials");
  await writeFile(join(root, "image.bin"), Buffer.from([0, 1, 2]));
  const approved = await authorizeSharedProject(root);
  expect(await readSharedProject(approved, "list", "")).toEqual({ entries: [
    { name: "src", kind: "directory" }, { name: "image.bin", kind: "file" },
  ] });
  expect(await readSharedProject(approved, "read", "src/main.ts")).toEqual({ text: "export const x = 1;" });
  for (const path of [".git-credentials", ".env.local", "src/../.env.local", "image.bin", "C:/example", "src/main.ts:ads"]) {
    await expect(readSharedProject(approved, "read", path)).rejects.toThrow();
  }
});

test.skipIf(process.platform === "win32")("bloqueia links mesmo quando apontam para dentro da pasta", async () => {
  const root = await mkdtemp(join(tmpdir(), "golfinho-office-files-"));
  roots.push(root);
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src", "main.ts"), "export const x = 1;");
  await symlink(join(root, "src"), join(root, "alias"));
  const approved = await authorizeSharedProject(root);
  await expect(readSharedProject(approved, "read", "alias/main.ts")).rejects.toThrow();
});

test("a permissão não segue uma pasta substituída", async () => {
  const parent = await mkdtemp(join(tmpdir(), "golfinho-office-files-"));
  roots.push(parent);
  const root = join(parent, "project");
  await mkdir(root);
  await writeFile(join(root, "index.ts"), "public");
  const approved = await authorizeSharedProject(root);
  expect(await readSharedProject(approved, "read", "index.ts")).toEqual({ text: "public" });
  await rename(root, join(parent, "original"));
  await mkdir(root);
  await writeFile(join(root, "index.ts"), "private");
  await expect(readSharedProject(approved, "read", "index.ts")).rejects.toThrow();
});
