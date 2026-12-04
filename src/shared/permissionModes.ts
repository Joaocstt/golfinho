import type { ChatEffort, ChatPermissionMode } from "./contracts";
// Modos de permissão do chat do Claude, na ordem do menu, com os nomes do app do Claude.
export const PERMISSION_MODES: { value: ChatPermissionMode; label: string; hint: string }[] = [
  { value: "default", label: "Pedir permissões", hint: "Pergunta antes de cada ferramenta que não esteja liberada." },
  { value: "acceptEdits", label: "Aceitar edições", hint: "Edita arquivos sem perguntar; comandos ainda pedem aprovação." },
  { value: "plan", label: "Modo plano", hint: "Só lê e planeja; não altera nada." },
  { value: "auto", label: "Automático", hint: "O Claude decide o que pode rodar sem perguntar." },
  { value: "bypassPermissions", label: "Ignorar permissões", hint: "Roda qualquer ferramenta sem perguntar." },
];
export const PERMISSION_LABELS = Object.fromEntries(PERMISSION_MODES.map((m) => [m.value, m.label])) as Record<
  ChatPermissionMode,
  string
>;
// Esforço do Claude, do menor para o maior.
export const CODEX_PERMISSION_MODES: typeof PERMISSION_MODES = [
  { value: "default", label: "Acesso ao projeto", hint: "Permite trabalhar no projeto e pede aprovação para sair do sandbox." },
  { value: "plan", label: "Somente leitura", hint: "Pode consultar arquivos. Edições e elevações ficam bloqueadas." },
  { value: "bypassPermissions", label: "Acesso total", hint: "Permite comandos fora do projeto e acesso à rede sem pedir aprovação." },
];
const EFFORT_LABELS: Readonly<Record<ChatEffort, string>> = Object.freeze({
  none: "Nenhum",
  minimal: "Mínimo",
  low: "Baixo",
  medium: "Médio",
  high: "Alto",
  xhigh: "Muito alto",
  max: "Máximo",
  ultra: "Ultra",
});
export const effortLabel = (effort: ChatEffort) => Object.hasOwn(EFFORT_LABELS, effort) ? EFFORT_LABELS[effort] : effort;
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export function isClaudeEffort(effort: ChatEffort): effort is (typeof CLAUDE_EFFORTS)[number] {
  return CLAUDE_EFFORTS.some((level) => level === effort);
}
