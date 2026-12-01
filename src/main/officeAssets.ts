import { readFile, realpath, stat } from "node:fs/promises";
import { extname, join, normalize, relative, isAbsolute, sep } from "node:path";

// Modelos 3D do Escritório (personagens, roupas, acessórios e animações, em .glb). Vão por um
// protocolo do app, golfinho-asset://office/<caminho>: o app instalado abre a interface do disco,
// e de lá o fetch do Chromium não lê arquivos (file:). No instalador ficam em resources/office-assets.
export const ASSET_SCHEME = "golfinho-asset";

const TYPES: Record<string, string> = {
  ".glb": "model/gltf-binary",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".json": "application/json",
};

function assetPath(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${ASSET_SCHEME}:` || parsed.hostname !== "office") return null;
  let path: string;
  try {
    path = decodeURIComponent(parsed.pathname).replace(/^\/+/, "");
  } catch {
    return null;
  }
  // Barra invertida separa pastas no Windows: aqui o caminho só usa "/", em todo sistema.
  if (!path || path.includes("\0") || path.includes("\\")) return null;
  return path;
}

function within(root: string, file: string): boolean {
  const rel = relative(root, file);
  return !!rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Arquivo dentro da pasta de modelos para a URL pedida; null se sair dela ou não for do Escritório. */
export function assetFile(root: string, url: string): string | null {
  const path = assetPath(url);
  if (!path) return null;
  const file = normalize(join(root, path));
  return within(root, file) ? file : null;
}

const STUDY_PREFIX = "study/avatars/";
const STUDY_MODELS = /^gta_(male|female)\.glb$/;
const STUDY_TEXTURES = /^gta_tex(?:_hd)?\/(?:est\/[a-z][0-9]+|(?:male|female)\/(?:skin\/(?:whi|lat|ara|pak|bla|chi)_(?:head|torso|legs|feet)|face\/(?:whi|lat|ara|pak|bla|chi)_[0-9]+)|layer\/[a-z_]+\/[0-9]+)\.webp$/;
const CORS = { "access-control-allow-origin": "*" };

/** O caminho de estudo é independente dos recursos distribuídos com o aplicativo. */
async function studyFile(publicRoot: string | undefined, path: string): Promise<string | null> {
  if (!publicRoot || !isAbsolute(publicRoot) || !(STUDY_MODELS.test(path) || STUDY_TEXTURES.test(path))) return null;
  try {
    const root = await realpath(publicRoot);
    const avatars = await realpath(join(root, "avatars"));
    if (!within(root, avatars)) return null;
    const file = await realpath(join(avatars, path));
    return within(avatars, file) && (await stat(file)).isFile() ? file : null;
  } catch {
    return null;
  }
}

async function studyResponse(publicRoot: string | undefined, path: string): Promise<Response> {
  const headers = { ...CORS, "cache-control": "no-store" };
  if (path === "availability.json") {
    const [male, female] = await Promise.all([
      studyFile(publicRoot, "gta_male.glb"), studyFile(publicRoot, "gta_female.glb"),
    ]);
    return Response.json({ male: !!male, female: !!female }, { headers });
  }
  const file = await studyFile(publicRoot, path);
  if (file) {
    try {
      return new Response(await readFile(file), {
        headers: { ...headers, "content-type": TYPES[extname(path)] },
      });
    } catch {
      // Os arquivos locais podem mudar entre a verificação e a leitura.
    }
  }
  return new Response("não encontrado", { status: 404, headers });
}

export async function assetResponse(root: string, url: string, studyRoot?: string): Promise<Response> {
  const path = assetPath(url);
  if (path?.startsWith(STUDY_PREFIX)) return studyResponse(studyRoot, path.slice(STUDY_PREFIX.length));
  const file = assetFile(root, url);
  if (!file) {
    console.warn(`Escritório: modelo fora da pasta ou endereço inválido: ${url}`);
    return new Response("não encontrado", { status: 404 });
  }
  try {
    const data = await readFile(file);
    return new Response(data, {
      headers: {
        "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
        // A interface em desenvolvimento roda em http://localhost: o fetch dela precisa do CORS.
        ...CORS,
        "cache-control": "max-age=31536000, immutable",
      },
    });
  } catch (error) {
    console.warn(`Escritório: modelo não encontrado (${file}): ${(error as Error).message}`);
    return new Response("não encontrado", { status: 404 });
  }
}
