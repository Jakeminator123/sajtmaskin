"use client";

import { AnimatePresence, MotionConfig } from "framer-motion";
import { useRouter } from "next/navigation";
import type { DemoPreferences } from "../_lib/use-studio";
import { useDemoWorkspace } from "./demo-session";
import { LaunchStage } from "./launch-stage";

export function DemoStart() {
  const router = useRouter();
  const workspace = useDemoWorkspace();
  function startProject(prompt: string, preferences: DemoPreferences) {
    workspace.setCanvasPrompt(prompt.trim());
    workspace.startProject(prompt, preferences);
    router.push("/demo/builder");
  }
  return (
    <MotionConfig reducedMotion="user">
      <div className="lab-root lab-scrollbar relative h-dvh w-full overflow-y-auto">
        <AnimatePresence initial={false}>
          <LaunchStage onBuild={startProject} onGuide={(prompt, preferences) => {
            if (prompt.trim()) {
              workspace.sketchProject(prompt.trim(), preferences.preferredTheme, preferences.siteType);
              workspace.setCanvasPrompt(prompt.trim());
            } else if (preferences.siteType !== "auto") workspace.set({ siteType: preferences.siteType });
          }} />
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
