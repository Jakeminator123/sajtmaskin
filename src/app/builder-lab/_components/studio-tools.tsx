"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  Box,
  Command,
  Maximize2,
  Monitor,
  PanelLeft,
  Smartphone,
  Tablet,
  Video,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { VersionCompareDialog } from "@/components/builder/version-history/VersionCompareDialog";
import type { PreviewDevice } from "@/components/builder/preview-panel/runtime/preview-device";
import type { BuilderViewModel } from "@/app/builder/useBuilderPageController";
import type { ComposerMode } from "@/lib/builder/composer-route";
import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import { useWelcomeComposer } from "@/lib/builder/welcome-composer-bridge";
import { renameProjectIfNameIs } from "@/lib/projects/project-client";
import { projectsHref } from "@/lib/builder/studio-ui";
import { fillChatInput } from "@/lib/builder/fill-chat-input";
import { EXAMPLE_PROMPTS } from "../_lib/mock-data";
import { StudioVersionComparison, versionDeploymentUrl } from "./studio-version-comparison";
import { LaunchBackdrop, LaunchHeading } from "./launch-stage";
import { LabLogo } from "./lab-logo";
import { Segmented } from "./ui-bits";
import "../builder-lab.css";

const StudioAlinaCall = dynamic(() =>
  import("./studio-alina-call").then((mod) => mod.StudioAlinaCall),
);
type Layout = "panel" | "cube" | "focus";

const InitControls = dynamic(() =>
  import("@/components/builder/preview-panel/composer/PreviewPanelInitControls").then(
    (mod) => mod.PreviewPanelInitControls,
  ),
);

export function StudioWelcome({ vm }: { vm: BuilderViewModel }) {
  const [choices, setChoices] = useState(false);
  const { draft } = useWelcomeComposer();
  return (
    <div className="mx-auto w-full max-w-3xl px-5 py-6 text-center sm:py-10">
      <LaunchBackdrop />
      <div className="relative">
        <LaunchHeading />
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {EXAMPLE_PROMPTS.map((example) => (
            <Button
              key={example.title}
              variant="outline"
              size="sm"
              onClick={() => fillChatInput(example.prompt)}
            >
              {example.title}
            </Button>
          ))}
        </div>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={choices}
          onClick={() => setChoices(!choices)}
        >
          Färgtema och byggförval
        </Button>
        {choices && (
          <div className="bg-background text-foreground max-h-[35dvh] overflow-y-auto rounded-xl p-3 text-left">
            <InitControls
              designTheme={vm.designTheme}
              onDesignThemeChange={vm.setDesignTheme}
              description={draft}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function StudioProjectName({ vm }: { vm: BuilderViewModel }) {
  const [name, setName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const originalName = useRef("");
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function save() {
    if (!vm.appProjectId || !vm.appProjectName || !name?.trim() || saving) return;
    setSaving(true);
    try {
      const result = await renameProjectIfNameIs(
        vm.appProjectId,
        originalName.current,
        name.trim(),
      );
      if (!mounted.current) return;
      if (result.project?.name) vm.setAppProjectName(result.project.name);
      if (!result.renamed) toast.error("Projektnamnet ändrades i ett annat fönster.");
      setName(null);
    } catch {
      if (mounted.current) toast.error("Kunde inte spara projektnamnet.");
    } finally {
      if (mounted.current) setSaving(false);
    }
  }
  return name === null ? (
    <button
      type="button"
      className="min-w-0 flex-1 truncate text-left text-sm font-medium"
      title="Byt projektnamn"
      disabled={!vm.appProjectId || !vm.appProjectName}
      onClick={() => {
        originalName.current = vm.appProjectName ?? "";
        setName(vm.appProjectName);
      }}
    >
      {vm.appProjectName || "Nytt projekt"}
    </button>
  ) : (
    <form
      className="flex min-w-0 flex-1 gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <input
        autoFocus
        aria-label="Projektnamn"
        maxLength={200}
        value={name}
        disabled={saving}
        className="min-w-0 flex-1 rounded border px-2"
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setName(null);
        }}
      />
      <Button type="submit" size="sm" disabled={saving || !name.trim()}>
        Spara
      </Button>
    </form>
  );
}

export function StudioTools({
  device,
  setDevice,
  call,
  setCall,
  vm,
  mode,
  submitUserBuild,
  stopQueuedBuilds,
  layout,
  changeLayout,
  canFocus,
  canPublish,
  locked,
  cancel,
  openImport,
  openExport,
  toggleCode,
  toggleInspect,
  canInspect,
}: {
  device: PreviewDevice;
  setDevice: (device: PreviewDevice) => void;
  call: boolean;
  setCall: (open: boolean) => void;
  vm: BuilderViewModel;
  mode: ComposerMode;
  submitUserBuild: (chatId: string, text: string) => boolean;
  stopQueuedBuilds: () => void;
  layout: Layout;
  changeLayout: (mode: Layout) => void;
  canFocus: boolean;
  canPublish: boolean;
  locked: boolean;
  cancel: () => void;
  openImport: () => void;
  openExport: () => void;
  toggleCode: () => void;
  toggleInspect: () => void;
  canInspect: boolean;
}) {
  const [commands, setCommands] = useState(false);
  const [compare, setCompare] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommands((open) => !open);
        return;
      }
      const target = event.target;
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        commands ||
        compare ||
        call ||
        (target instanceof HTMLElement &&
          (target.isContentEditable || target.closest("input,textarea,select,[role=dialog]")))
      )
        return;
      const key = event.key.toLowerCase();
      if (key === "v") setCall(true);
      else if (key === "c" && vm.activeVersionId) toggleCode();
      else if (key === "e" && canInspect) toggleInspect();
      else if (key === "p" && canPublish) vm.handleOpenDeployDialog();
      else if (key === "b" && vm.chatId) changeLayout(layout === "cube" ? "panel" : "cube");
      else if (key === "f" && canFocus) changeLayout(layout === "focus" ? "panel" : "focus");
      else if (vm.currentPreviewUrl && ["1", "2", "3"].includes(key))
        setDevice(key === "1" ? "desktop" : key === "2" ? "tablet" : "mobile");
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    commands,
    compare,
    call,
    setCall,
    vm,
    layout,
    changeLayout,
    canFocus,
    canPublish,
    canInspect,
    toggleCode,
    toggleInspect,
    setDevice,
  ]);

  const actions = [
    { label: "Prata med Alina", run: () => setCall(true) },
    { label: "Nytt projekt", run: vm.resetToNewChat },
    {
      label: "Spara projekt",
      run: vm.handleSaveProject,
      disabled: !vm.chatId || vm.isSavingProject,
    },
    { label: "Avbryt bygget", run: cancel, disabled: !vm.isAnyStreaming },
    { label: "Peka och ändra", run: toggleInspect, disabled: !canInspect },
    { label: "Växla kodvy", run: toggleCode, disabled: !vm.activeVersionId },
    {
      label: "Jämför versioner",
      run: () => setCompare(true),
      disabled: !vm.activeVersionId || vm.effectiveVersionsList.length < 2,
    },
    {
      label: "Kopiera förhandsvisningslänk",
      disabled: !vm.currentPreviewUrl,
      run: async () => {
        try {
          await navigator.clipboard.writeText(vm.currentPreviewUrl!);
          toast.success("Länken kopierades");
        } catch {
          toast.error("Kunde inte kopiera länken");
        }
      },
    },
    {
      label: "Ladda ner som ZIP",
      disabled: !vm.chatId || !vm.activeVersionId || locked,
      run: () => {
        if (vm.chatId && vm.activeVersionId)
          window.open(
            `${engineChatBaseUrl(vm.chatId)}/versions/${encodeURIComponent(vm.activeVersionId)}/download?format=zip`,
            "_blank",
            "noopener,noreferrer",
          );
      },
    },
    { label: "Importera från GitHub eller ZIP", run: openImport, disabled: locked },
    {
      label: "Exportera till GitHub",
      run: openExport,
      disabled: !vm.chatId || !vm.activeVersionId || locked,
    },
    { label: "Publicera", run: vm.handleOpenDeployDialog, disabled: !canPublish },
    { label: "Mina projekt", run: () => vm.router.push(projectsHref("studio")) },
    { label: "Köp krediter", run: () => vm.router.push("/buy-credits") },
    { label: "Mitt konto", run: () => vm.router.push("/konto") },
  ];
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
      <Link href={projectsHref("studio")} aria-label="Mina projekt">
        <LabLogo
          building={vm.isAnyStreaming}
          launches={vm.effectiveVersionsList.length}
          wordmarkFrom="never"
        />
      </Link>
      <StudioProjectName key={vm.appProjectId ?? "start"} vm={vm} />
      {vm.chatId && (
        <Segmented<Layout>
          id="live-studio-layout"
          ariaLabel="Arbetsyta"
          value={layout}
          onChange={changeLayout}
          iconOnly
          size="sm"
          options={[
            { value: "panel", label: "Panel", icon: PanelLeft },
            { value: "cube", label: "Kub", icon: Box },
            ...(canFocus ? [{ value: "focus" as const, label: "Fokus", icon: Maximize2 }] : []),
          ]}
        />
      )}
      {vm.currentPreviewUrl && (
        <Segmented<PreviewDevice>
          id="live-studio-device"
          ariaLabel="Enhet"
          value={device}
          className="max-lg:hidden"
          onChange={setDevice}
          iconOnly
          size="sm"
          options={[
            { value: "desktop", label: "Dator", icon: Monitor },
            { value: "tablet", label: "Surfplatta", icon: Tablet },
            { value: "mobile", label: "Mobil", icon: Smartphone },
          ]}
        />
      )}
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Kommandon"
        onClick={() => setCommands(true)}
      >
        <Command />
      </Button>
      <Popover open={call} onOpenChange={setCall}>
        <PopoverTrigger asChild>
          <Button
            size="sm"
            variant="secondary"
            aria-label="Prata med Alina"
            title="Prata med Alina"
          >
            <Video />
            <span className="hidden sm:inline">Prata med Alina</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          sideOffset={8}
          collisionPadding={8}
          onInteractOutside={(event) => event.preventDefault()}
          className="w-[min(23rem,calc(100vw-1rem))] overflow-hidden rounded-2xl p-0"
        >
          {call && (
            <StudioAlinaCall
              key={vm.chatId ?? "start"}
              createFirstBuild={locked || vm.chatId ? undefined : vm.requestCreateChat}
              submitUserBuild={submitUserBuild}
              stopQueuedBuilds={stopQueuedBuilds}
              chatId={vm.chatId}
              mode={mode}
              onClose={() => setCall(false)}
            />
          )}
        </PopoverContent>
      </Popover>
      <CommandDialog
        open={commands}
        onOpenChange={setCommands}
        title="Studiokommandon"
        description="Välj en åtgärd för projektet"
      >
        <CommandInput placeholder="Sök efter en åtgärd…" />
        <CommandList>
          <CommandEmpty>Inga träffar.</CommandEmpty>
          {actions.map(({ label, run, disabled }) => (
            <CommandItem
              key={label}
              disabled={disabled}
              onSelect={() => {
                setCommands(false);
                void run();
              }}
            >
              {label}
            </CommandItem>
          ))}
        </CommandList>
      </CommandDialog>
      {compare && (
        <VersionCompareDialog
          chatId={vm.chatId}
          versionId={vm.activeVersionId}
          versions={vm.effectiveVersionsList}
          open
          onOpenChange={setCompare}
          renderComparison={(previous, current) => {
            const before = versionDeploymentUrl(vm.projectDeployments, vm.chatId!, previous);
            const after = versionDeploymentUrl(vm.projectDeployments, vm.chatId!, current);
            return before && after && before !== after ? (
              <StudioVersionComparison before={before} after={after} />
            ) : (
              <p className="text-muted-foreground text-sm">
                Bildjämförelsen kräver en publicering för båda versionerna. Filändringarna visas
                nedan.
              </p>
            );
          }}
        />
      )}
    </div>
  );
}
