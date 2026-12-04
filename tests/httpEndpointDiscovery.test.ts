import { afterEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { discoverHttpEndpoints, parseDiscoveredEndpoints } from "../src/main/httpEndpointDiscovery";
import { Store } from "../src/main/store";
import { codexExec } from "../src/main/codexExec";
import { readLaravelRouteDeclarations } from "../src/main/httpRouteSources";

vi.mock("../src/main/codexChat", () => ({
  codexModels: vi.fn(async () => [{ value: "modelo", label: "Modelo", recommended: true, efforts: ["low"] }]),
}));
vi.mock("../src/main/codexExec", () => ({
  codexExec: vi.fn(async () => JSON.stringify([
    { name: "Verificar serviço", method: "GET", path: "/health", group: "Sistema", source: "cmd/server/main.go:4" },
  ])),
}));
const fixtures: string[] = [];
async function fixture() {
  const folder = await mkdtemp(join(tmpdir(), "golfinho-route-sources-"));
  fixtures.push(folder);
  return folder;
}
afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(fixtures.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

it("mantém caminhos locais confirmados e agrupa sem duplicar método e caminho", () => {
  const endpoint = { method: "GET", name: "Buscar usuário por ID", path: "/api/users/{id}", group: "Usuários", source: "src/routes.ts:6" };
  const rest = { ...endpoint, name: "Criar usuário", method: "POST", group: "Administração" };
  const raw = [endpoint, endpoint, rest, { ...endpoint, path: "//elsewhere.test" }, { ...endpoint, method: "TRACE" }];
  expect(parseDiscoveredEndpoints(JSON.stringify(raw))).toEqual([rest, endpoint]);
  expect(() => parseDiscoveredEndpoints("sem JSON")).toThrow(/JSON/);
});

it("salva e atualiza uma coleção por projeto e remove-a junto do projeto", () => {
  const store = new Store(":memory:");
  try {
    store.addProject({ id: "project", name: "Projeto API", path: "/api", remotes: [] });
    const endpoint = { method: "GET", name: "Verificar serviço", path: "/health", group: "Sistema", source: "routes.ts" } as const;
    const collection = { name: "Rotas · Projeto API", updatedAt: "2026-01-01T00:00:00Z", endpoints: [endpoint] };
    expect(store.httpDiscoveredCollection("project")).toBeNull();
    store.saveHttpDiscoveredCollection("project", collection);
    expect(store.httpDiscoveredCollection("project")).toEqual(collection);
    store.saveHttpDiscoveredCollection("project", { ...collection, endpoints: [{ ...endpoint, name: "Consultar serviço" }] });
    expect(store.httpDiscoveredCollection("project")?.endpoints.map((item) => item.name)).toEqual(["Consultar serviço"]);
    store.removeProject("project");
    expect(store.httpDiscoveredCollection("project")).toBeNull();
  } finally {
    store.close();
  }
});

it("resolve rotas literais do Laravel com apiPrefix, grupos aninhados e rota de saúde sem chamar Codex", async () => {
  const project = await fixture();
  await mkdir(join(project, "bootstrap"));
  await mkdir(join(project, "routes"));
  await writeFile(join(project, "bootstrap/app.php"), `<?php
    return Application::configure()->withRouting(
      api: __DIR__.'/../routes/api.php',
      apiPrefix: 'public/v2',
      health: '/up',
    )->create();`);
  await writeFile(join(project, "routes/api.php"), `<?php
    // Route::get('/comentada', Handler::class);
    Route::prefix('vendas')->group(function (): void {
      Route::get('/pedidos', fn () => []);
      Route::prefix('admin')->middleware('auth')->group(function () {
        Route::patch('/pedidos/{id}', [PedidosController::class, 'update']);
      });
    });`);
  const result = await discoverHttpEndpoints(project, "codex", new AbortController().signal);
  expect(result.basis).toBe("source");
  expect(result.endpoints).toHaveLength(3);
  expect(result.endpoints.map(({ method, path }) => `${method} ${path}`)).toEqual(expect.arrayContaining([
    "PATCH /public/v2/vendas/admin/pedidos/{id}",
    "GET /up",
    "GET /public/v2/vendas/pedidos",
  ]));
  expect(codexExec).not.toHaveBeenCalled();
});

it("não inventa caminhos para declarações Laravel dinâmicas ou macros", () => {
  expect(readLaravelRouteDeclarations("<?php Route::prefix($prefix)->group(function () { Route::get('/ok', Handler::class); });", "routes/api.php", "/api")).toBeNull();
  expect(readLaravelRouteDeclarations("<?php Route::apiResource('posts', PostController::class);", "routes/api.php", "/api")).toBeNull();
});

it("usa OpenAPI JSON em um projeto sem convenções Laravel", async () => {
  const project = await fixture();
  await writeFile(join(project, "swagger.json"), JSON.stringify({
    swagger: "2.0", basePath: "/api",
    paths: { "/orders": { get: { summary: "Listar pedidos", tags: ["Pedidos"] }, parameters: [] } },
  }));
  const result = await discoverHttpEndpoints(project, "codex", new AbortController().signal);
  expect(result).toEqual({ basis: "openapi", endpoints: [
    { method: "GET", path: "/api/orders", source: "swagger.json", group: "Pedidos", name: "Listar pedidos" },
  ] });
  expect(codexExec).not.toHaveBeenCalled();
});

it("guia a análise em Go por arquivos candidatos sem enumerar dependências", async () => {
  const project = await fixture();
  await mkdir(join(project, "cmd/server"), { recursive: true });
  await mkdir(join(project, "vendor"));
  await writeFile(join(project, "cmd/server/main.go"), "package main");
  await writeFile(join(project, "vendor/routes.go"), "package ignored");
  const result = await discoverHttpEndpoints(project, "codex", new AbortController().signal);
  const call = vi.mocked(codexExec).mock.calls[0];
  expect(call[0]).toContain('"cmd/server/main.go"');
  expect(call[0]).not.toContain("vendor/routes.go");
  expect(call[1]).toMatchObject({ web: false, lowEffort: true });
  expect(result.basis).toBe("codex");
  expect(result.endpoints[0].path).toBe("/health");
});
