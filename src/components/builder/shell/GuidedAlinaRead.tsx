"use client";

import { MessageCircle } from "lucide-react";
import { useSearchParams } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { requestDemoAlina, type DemoAlinaRun } from "@/app/demo/_lib/alina-request";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { GUIDED_BUILD_SOURCE } from "@/lib/builder/guided-build-choices";
import {
  OPENCLAW_CHAT_MAX_CONTENT_CHARS,
  type ValidatedOpenClawChatMessage,
} from "@/lib/openclaw/message-validation";

const GuidedProject = createContext<string | null>(null);
type VersionTarget = { projectId: string; chatId: string; versionId: string };

export function GuidedAlinaProjectProvider({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  return <GuidedProject.Provider value={projectId}>{children}</GuidedProject.Provider>;
}

export function GuidedAlinaReadButton({
  chatId,
  versionId,
}: {
  chatId: string | null;
  versionId: string | null;
}) {
  const projectId = useContext(GuidedProject);
  if (!projectId || !chatId || !versionId) return null;
  return (
    <VersionDialog
      key={JSON.stringify([projectId, chatId, versionId])}
      projectId={projectId}
      chatId={chatId}
      versionId={versionId}
    />
  );
}

function VersionDialog(project: VersionTarget) {
  const params = useSearchParams();
  if (
    params.get("source") !== GUIDED_BUILD_SOURCE ||
    params.get("project") !== project.projectId ||
    params.get("chatId") !== project.chatId
  )
    return null;

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="Fråga Alina"
          title="Fråga Alina"
        >
          <MessageCircle aria-hidden="true" />
          <span className="hidden sm:inline">Fråga</span> Alina
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Fråga Alina</DialogTitle>
          <DialogDescription>
            Fråga om koden och datastrukturen i den valda versionen.
          </DialogDescription>
        </DialogHeader>
        <VersionQuestion project={project} />
      </DialogContent>
    </Dialog>
  );
}

function VersionQuestion({ project }: { project: VersionTarget }) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = useRef<DemoAlinaRun>({});
  const previousTurn = useRef<ValidatedOpenClawChatMessage[]>([]);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function ask(event: FormEvent) {
    event.preventDefault();
    const content = question.trim();
    if (!content || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setAnswer("");
    setError("");
    try {
      const response = await requestDemoAlina(
        "/api/demo/alina/chat",
        {
          surface: "rosa",
          project,
          messages: [...previousTurn.current, { role: "user", content }],
        },
        run.current,
        controller.signal,
      );
      const result = await response.json();
      if (!response.ok || typeof result?.answer !== "string" || !result.answer.trim()) {
        throw new Error(
          typeof result?.error === "string" ? result.error : "Alina kunde inte svara just nu.",
        );
      }
      if (!controller.signal.aborted) {
        previousTurn.current = [
          { role: "user", content: content.slice(0, 3000) },
          { role: "assistant", content: result.answer.slice(0, 3000) },
        ];
        setAnswer(result.answer);
      }
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Frågan kunde inte skickas.");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <form onSubmit={ask} className="grid gap-3">
      <Textarea
        aria-label="Fråga om versionen"
        placeholder="Hur lagras projektets data?"
        maxLength={OPENCLAW_CHAT_MAX_CONTENT_CHARS}
        value={question}
        onChange={(event) => setQuestion(event.target.value)}
      />
      <Button type="submit" disabled={busy || !question.trim()}>
        {busy ? "Alina läser…" : "Skicka fråga"}
      </Button>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <div
        role="status"
        className="max-h-[40dvh] overflow-y-auto text-sm break-words whitespace-pre-wrap"
      >
        {answer}
      </div>
    </form>
  );
}
