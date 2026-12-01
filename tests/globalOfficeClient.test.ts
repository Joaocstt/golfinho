import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { GlobalOffice } from "../src/main/globalOffice";
import { startGlobalOfficeServer } from "../src/office-server";

test("dois Golfinhos veem a IA ao vivo e abrem somente o checkout liberado", async () => {
  const root = await mkdtemp(join(tmpdir(), "golfinho-office-client-"));
  const accounts = () => {
    const tokens = new Map<string, string>();
    return { token: (url: string) => tokens.get(url) ?? null, saveToken: (url: string, token: string) => { tokens.set(url, token); } };
  };
  const project = { projectId: "project", projectName: "App de teste", provider: "codex" as const };
  let checkout: string | null = null;
  const owner = new GlobalOffice({
    ...accounts(), task: (id) => id === "task" ? { ...project, root: checkout } : null, emit: () => {},
  });
  const visitor = new GlobalOffice({ ...accounts(), task: () => null, emit: () => {} });
  const options = { timeout: 2500, interval: 10 };
  const server = await startGlobalOfficeServer({ database: join(root, "office.sqlite"), port: 0 });
  try {
    await owner.request({ type: "join", url: server.url, roomName: "Sala de estudo", name: "Ana", taskId: "task" });
    await expect.poll(() => owner.snapshot().connection, options).toBe("online");
    expect(owner.snapshot().tutorial).toBe(true);
    expect(owner.snapshot().room?.name).toBe("Sala de estudo");
    await owner.request({ type: "dismissTutorial" });
    expect(owner.snapshot().tutorial).toBe(false);
    const invite = await owner.request({ type: "invite" }) as string;
    await visitor.request({ type: "join", url: server.url, invite, name: "Bruno" });
    await expect.poll(() => visitor.snapshot().connection, options).toBe("online");
    expect(visitor.snapshot().room).toEqual(owner.snapshot().room);
    expect(visitor.snapshot().tutorial).toBe(false);
    const ownerId = owner.snapshot().selfId;
    const activity = () => visitor.snapshot().peers.find((peer) => peer.id === ownerId)?.activity;
    await expect.poll(() => activity()?.provider, options).toBe("codex");
    await expect(owner.request({ type: "share", enabled: true })).rejects.toThrow("pasta de trabalho");

    checkout = join(root, "checkout");
    await mkdir(checkout);
    await writeFile(join(checkout, "notes.txt"), "Conteúdo do projeto.");
    await writeFile(join(checkout, ".git-credentials"), "Privado.");
    owner.refreshTask();
    await owner.request({ type: "share", enabled: true });
    await expect.poll(() => activity()?.files, options).toBe(true);

    owner.onChat("task", { type: "user", text: "Mensagem privada" });
    owner.onChat("task", { type: "delta", kind: "text", text: "Resposta da IA" });
    await expect.poll(() => visitor.snapshot().chats[ownerId]?.draft, options).toBe("Resposta da IA");
    owner.onChat("task", { type: "assistant", blocks: [{ kind: "text", text: "Resposta completa da IA" }] });
    await expect.poll(() => visitor.snapshot().chats[ownerId]?.lines, options).toEqual(["Resposta completa da IA"]);

    const revision = activity()!.revision;
    const read = (path: string) => visitor.request({ type: "file", targetId: ownerId, revision, operation: "read", path });
    await expect(read("notes.txt")).resolves.toEqual({ text: "Conteúdo do projeto." });
    await expect(read(".git-credentials")).rejects.toThrow();
    await owner.request({ type: "share", enabled: false });
    await expect.poll(() => activity()?.files, options).toBe(false);
    await expect(read("notes.txt")).rejects.toThrow();
    await owner.request({ type: "leave" });
    await expect.poll(activity, options).toBeUndefined();
  } finally {
    owner.stop();
    visitor.stop();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
