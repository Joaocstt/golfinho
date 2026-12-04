// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { HttpClientPane } from '../src/renderer/HttpClientPane';
import type { GolfinhoAPI } from '../src/shared/contracts';

afterEach(cleanup);
function setup(send: (r: any) => Promise<any> = async () => ({ status: 201, statusText: 'Created', headers: [{ name: 'content-type', value: 'application/json' }], body: '{"ok":true}', size: 11, durationMs: 12, binary: false })) {
  const request = vi.fn(async (r: any) => r.action === 'httpSend' ? send(r) : []);
  window.golfinho = { request } as unknown as GolfinhoAPI;
  render(<HttpClientPane projects={[{ id: 'project', name: 'Meu projeto', path: '/repo', remotes: [] }]} />);
  return request;
}
it('envia parâmetros, Bearer e JSON e formata a resposta sem interpretar HTML', async () => {
  const request = setup();
  fireEvent.change(screen.getByLabelText('URL da requisição'), { target: { value: 'http://localhost:3000/api?existing=1' } });
  fireEvent.change(screen.getByLabelText('Método HTTP'), { target: { value: 'POST' } });
  fireEvent.change(screen.getByLabelText('Parâmetro 1'), { target: { value: 'q' } });
  fireEvent.change(screen.getByLabelText('Valor de Parâmetro 1'), { target: { value: 'olá mundo' } });
  fireEvent.click(screen.getByRole('tab', { name: 'Body' }));
  fireEvent.change(screen.getByLabelText('Corpo da requisição'), { target: { value: '{"name":"test"}' } });
  fireEvent.click(screen.getByRole('tab', { name: 'Autenticação' }));
  fireEvent.change(screen.getByLabelText('Tipo de autenticação'), { target: { value: 'bearer' } });
  fireEvent.change(screen.getByLabelText('Bearer token'), { target: { value: 'local-test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
  await screen.findByText('201 Created');
  const sent = request.mock.calls.find(([r]) => r.action === 'httpSend')![0].input;
  expect(new URL(sent.url).searchParams.get('q')).toBe('olá mundo');
  expect(new URL(sent.url).searchParams.get('existing')).toBe('1');
  expect(sent).toMatchObject({ projectId: 'project', method: 'POST', body: '{"name":"test"}' });
  expect(sent.headers).toContainEqual({ name: 'Authorization', value: 'Bearer local-test' });
  expect(sent.headers).toContainEqual({ name: 'Content-Type', value: 'application/json' });
  expect(screen.getByText(/"ok": true/)).toBeTruthy();
});

it('não envia JSON inválido', async () => {
  const request = setup();
  fireEvent.change(screen.getByLabelText('URL da requisição'), { target: { value: 'http://localhost' } });
  fireEvent.change(screen.getByLabelText('Método HTTP'), { target: { value: 'POST' } });
  fireEvent.click(screen.getByRole('tab', { name: 'Body' }));
  fireEvent.change(screen.getByLabelText('Corpo da requisição'), { target: { value: '{invalid}' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(request.mock.calls.some(([r]) => r.action === 'httpSend')).toBe(false);
});

it('permite cancelar uma requisição e mostra o erro de rede', async () => {
  let reject!: (e: Error) => void;
  const request = setup(() => new Promise((_, fail) => { reject = fail; }));
  fireEvent.change(screen.getByLabelText('URL da requisição'), { target: { value: 'http://localhost' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));
  expect(request.mock.calls.some(([r]) => r.action === 'httpCancel')).toBe(true);
  reject(new Error('Requisição cancelada.'));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Requisição cancelada.');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Enviar' })).toBeTruthy());
});

it('oferece um estado vazio sem projetos', () => {
  window.golfinho = { request: vi.fn() } as unknown as GolfinhoAPI;
  render(<HttpClientPane projects={[]} />);
  expect(screen.getByText(/Adicione um projeto/)).toBeTruthy();
});

it("analisa somente ao pedir e preenche o formulário sem enviar HTTP", async () => {
  const request = setup();
  const usual = request.getMockImplementation()!;
  request.mockImplementation(async (r) => r.action === "httpDiscoverEndpoints" ? {
    name: "Rotas · Meu projeto", updatedAt: "2026-01-01T00:00:00Z", endpoints: [
      { name: "Atualizar usuário", method: "PATCH", path: "/api/users/{id}", group: "Admin · Usuários", source: "src/routes.ts:9" },
      { name: "Consultar vagas", method: "GET", path: "/api/vagas", group: "Admin · Vagas", source: "src/routes.ts:10" },
    ],
  } : usual(r));
  expect(request.mock.calls.some(([r]) => r.action === "httpDiscoverEndpoints")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Analisar projeto" }));
  fireEvent.click(await screen.findByText("Admin"));
  fireEvent.click(screen.getByText("Usuários"));
  expect(screen.getAllByText("Admin")).toHaveLength(1);
  fireEvent.click(screen.getByText("Origem da API"));
  fireEvent.change(screen.getByLabelText("Origem (opcional)"), { target: { value: "http://localhost:3000" } });
  const route = screen.getByRole("button", { name: /PATCH.*api\/users/ });
  fireEvent.click(route);
  expect(route.getAttribute("aria-current")).toBe("true");
  expect(screen.getByLabelText("Método HTTP")).toHaveProperty("value", "PATCH");
  expect(screen.getByLabelText("URL da requisição")).toHaveProperty("value", "http://localhost:3000/api/users/{id}");
  expect(request.mock.calls.some(([r]) => r.action === "httpSend")).toBe(false);
});
