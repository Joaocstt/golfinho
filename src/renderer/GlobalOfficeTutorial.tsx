import { useEffect, useState } from "react";
import { Armchair, Files, Monitor, UserPlus } from "lucide-react";
import { Button } from "./ui";

const steps = [
  {
    icon: Armchair,
    title: "Monte sua mesa",
    text: "Abra Personagem para montar seu visual ou Vitrine para experimentar roupas, acessórios e pets. Em Mesa e cadeira, personalize seu lugar na sala.",
  },
  {
    icon: Monitor,
    title: "Mostre o que a IA está fazendo",
    text: "Em Conversa na tela da IA, escolha uma tarefa. Quem se aproximar da sua mesa pode apertar E para ver o projeto e as novas respostas do agente, mesmo enquanto você estiver em outra aba.",
  },
  {
    icon: Files,
    title: "Libere arquivos quando quiser",
    text: "Marque Liberar arquivos para que as pessoas na sala possam navegar pelo projeto em modo somente leitura. Desmarque para encerrar o acesso.",
  },
  {
    icon: UserPlus,
    title: "Convide outras pessoas",
    text: "Gere um código de uso único. Envie o código junto com o endereço do servidor para a pessoa usar na tela de entrada.",
  },
];

export function GlobalOfficeTutorial({ onClose, onInvite }: { onClose(): void; onInvite?: () => void }) {
  const [step, setStep] = useState(0);
  const { icon: Icon, title, text } = steps[step];
  const last = step === steps.length - 1;
  useEffect(() => {
    const handle = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [onClose]);

  return <div className="look-modal" role="dialog" aria-modal="true" aria-labelledby="global-office-tutorial">
    <div className="look-dialog global-office-tutorial">
      <header>
        <h3 id="global-office-tutorial">Como funciona a sua sala</h3>
        <span className="global-office-muted">{step + 1} de {steps.length}</span>
      </header>
      <div className="global-office-tutorial-step" aria-live="polite">
        <Icon size={28} />
        <h2>{title}</h2>
        <p>{text}</p>
      </div>
      <footer>
        <Button variant="ghost" onClick={onClose}>{last ? "Concluir" : "Pular tutorial"}</Button>
        {step > 0 && <Button onClick={() => setStep(step - 1)}>Voltar</Button>}
        {!last && <Button autoFocus variant="primary" onClick={() => setStep(step + 1)}>Avançar</Button>}
        {last && onInvite && <Button variant="primary" onClick={onInvite}>Gerar primeiro convite</Button>}
      </footer>
    </div>
  </div>;
}
