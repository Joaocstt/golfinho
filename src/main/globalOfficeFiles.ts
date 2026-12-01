import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { GlobalOfficeFile } from "../shared/globalOffice";

const FILE_LIMIT = 256 * 1024;
const ENTRY_LIMIT = 1000;
const ignored = new Set([
  ".git", ".git-credentials", ".ssh", ".aws", ".gnupg", ".config", ".agents", ".codex", ".claude", ".kube",
  ".npmrc", ".pypirc", ".netrc", ".dockercfg", ".docker", "node_modules", "credentials",
  "credentials.json", "secrets", "secrets.json", "id_rsa", "id_ed25519", "id_ecdsa",
]);

function visible(name: string) {
  const lower = name.toLowerCase();
  return name !== "." && name !== ".." && !/[\\/:\x00-\x1f]/.test(name) &&
    !/[. ]$/.test(name) && !ignored.has(lower) && !lower.startsWith(".env") &&
    !/\.(pem|key|p12|pfx|jks|kdbx|crt|ppk)$/.test(lower);
}

export interface SharedProjectRoot {
  requested: string;
  canonical: string;
  device: bigint;
  inode: bigint;
}

export async function authorizeSharedProject(requested: string): Promise<SharedProjectRoot> {
  const canonical = await realpath(requested);
  const info = await lstat(canonical, { bigint: true });
  if (!info.isDirectory()) throw new Error("A pasta do projeto não está disponível.");
  return { requested, canonical, device: info.dev, inode: info.ino };
}

export async function verifySharedProject(root: SharedProjectRoot) {
  const current = await authorizeSharedProject(root.requested);
  if (current.canonical !== root.canonical || current.device !== root.device || current.inode !== root.inode) {
    throw new Error("A pasta compartilhada foi substituída.");
  }
}

async function sharedPath(root: SharedProjectRoot, path: string) {
  const segments = path ? path.split("/") : [];
  if (segments.some((segment) => !segment || !visible(segment))) throw new Error("Caminho indisponível.");
  await verifySharedProject(root);
  const { canonical } = root;
  let file = canonical;
  for (const segment of segments) {
    file = join(file, segment);
    if ((await lstat(file)).isSymbolicLink()) throw new Error("Links simbólicos ficam fora do compartilhamento.");
  }
  const resolved = await realpath(file);
  const rel = relative(canonical, resolved);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep) || resolved !== file) {
    throw new Error("Caminho fora da pasta compartilhada.");
  }
  return file;
}

export async function readSharedProject(approved: SharedProjectRoot, operation: "list" | "read", path: string): Promise<GlobalOfficeFile> {
  const file = await sharedPath(approved, path);
  if (operation === "list") {
    const entries: { name: string; kind: "directory" | "file" }[] = [];
    const before = await lstat(file, { bigint: true });
    if (!before.isDirectory()) throw new Error("A pasta não está disponível.");
    const dir = await opendir(file);
    for await (const entry of dir) {
      if (!visible(entry.name)) continue;
      if (entry.isDirectory()) entries.push({ name: entry.name, kind: "directory" });
      else if (entry.isFile()) entries.push({ name: entry.name, kind: "file" });
      if (entries.length >= ENTRY_LIMIT) break;
    }
    const after = await lstat(await sharedPath(approved, path), { bigint: true });
    if (after.dev !== before.dev || after.ino !== before.ino) throw new Error("A pasta mudou durante a leitura.");
    entries.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    return { entries };
  }

  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > FILE_LIMIT) throw new Error("Arquivo indisponível ou maior que 256 KiB.");
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== info.dev || opened.ino !== info.ino ||
        (await sharedPath(approved, path)) !== file) {
      throw new Error("O arquivo mudou durante a leitura.");
    }
    const bytes = Buffer.alloc(FILE_LIMIT + 1);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    const contents = bytes.subarray(0, total);
    if (total > FILE_LIMIT || contents.includes(0)) throw new Error("Somente arquivos de texto de até 256 KiB.");
    await verifySharedProject(approved);
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(contents) };
  } finally {
    await handle.close();
  }
}
