// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildCompleteProject } from "@/lib/gen/export/project-scaffold";
import { runPreDeployFixPipeline } from "./pre-deploy-fix";

type DeployFile = { name: string; content: string };

function packageJsonOf(files: DeployFile[]): {
  dependencies: Record<string, string>;
  devDependencies?: Record<string, string>;
} {
  const file = files.find((entry) => entry.name === "package.json");
  if (!file) throw new Error("package.json missing");
  return JSON.parse(file.content);
}

describe("pre-deploy dependency completion", () => {
  it("keeps an older imported template's framework and gives individual Radix imports their real majors", () => {
    const templatePackageJson = JSON.stringify(
      {
        name: "old-v0-template",
        private: true,
        dependencies: {
          next: "14.2.5",
          react: "18.3.1",
          "react-dom": "18.3.1",
          "@radix-ui/react-accordion": "^1.1.2",
        },
      },
      null,
      2,
    );
    const files: DeployFile[] = [
      { name: "package.json", content: templatePackageJson },
      {
        name: "components/ui/dropdown-menu.tsx",
        content: 'import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";\n',
      },
      {
        name: "components/ui/select.tsx",
        content: 'import * as SelectPrimitive from "@radix-ui/react-select";\n',
      },
      {
        name: "components/ui/label.tsx",
        content: 'import * as LabelPrimitive from "@radix-ui/react-label";\n',
      },
      {
        name: "components/ui/dialog.tsx",
        content: 'import * as DialogPrimitive from "@radix-ui/react-dialog";\n',
      },
      {
        name: "components/ui/button.tsx",
        content: 'import { Slot } from "@radix-ui/react-slot";\n',
      },
      {
        name: "components/ui/accordion.tsx",
        content: 'import * as AccordionPrimitive from "@radix-ui/react-accordion";\n',
      },
    ];

    const result = runPreDeployFixPipeline(files, false);
    const pkg = packageJsonOf(result.files);

    expect(pkg.dependencies).toEqual({
      next: "14.2.5",
      react: "18.3.1",
      "react-dom": "18.3.1",
      "@radix-ui/react-accordion": "^1.1.2",
      "@radix-ui/react-dropdown-menu": "^2",
      "@radix-ui/react-select": "^2",
      "@radix-ui/react-label": "^2",
      "@radix-ui/react-dialog": "^1",
      "@radix-ui/react-slot": "^1",
    });
    expect(result.fixesApplied.some((fix) => fix.startsWith("Added missing dependencies:"))).toBe(
      true,
    );
    expect(result.invalidFiles).toEqual([]);
  });

  it("deploys a generated own-engine project with exactly the preview-verified package.json", () => {
    const persisted = buildCompleteProject([
      {
        path: "app/page.tsx",
        content: [
          'import { toast } from "sonner";',
          'import { Dialog } from "radix-ui";',
          'import { motion } from "framer-motion";',
          "export default function Page() { return null; }",
        ].join("\n"),
        language: "tsx",
      },
    ]).map((file) => ({ name: file.path, content: file.content }));
    const previewPackageJson = persisted.find((file) => file.name === "package.json")!.content;

    const result = runPreDeployFixPipeline(persisted, false);
    const deployed = result.files.find((file) => file.name === "package.json")!.content;

    expect(deployed).toBe(previewPackageJson);
    expect(
      Object.keys(packageJsonOf(result.files).dependencies).filter((name) =>
        name.startsWith("@radix-ui/"),
      ),
    ).toEqual([]);
    expect(result.fixesApplied.join("\n")).not.toContain("Added missing dependencies");
  });

  it("fills a missing package.json from the own-engine baseline merge", () => {
    const result = runPreDeployFixPipeline(
      [{ name: "app/page.tsx", content: 'import gsap from "gsap";\nexport default 1;' }],
      false,
    );
    const pkg = packageJsonOf(result.files);
    expect(pkg.dependencies.next).toBeTruthy();
    expect(pkg.dependencies.gsap).toBe("^3");
    expect(Object.keys(pkg.dependencies).some((name) => name.startsWith("@radix-ui/"))).toBe(false);
  });

  it("reports an invalid package.json instead of replacing it", () => {
    const result = runPreDeployFixPipeline([{ name: "package.json", content: "{ nope" }], false);
    expect(result.files.find((file) => file.name === "package.json")!.content).toBe("{ nope");
    expect(result.invalidFiles).toEqual(["package.json"]);
  });

  it("surfaces imported packages without a known version", () => {
    const result = runPreDeployFixPipeline(
      [
        { name: "package.json", content: JSON.stringify({ dependencies: { next: "16.4.6" } }) },
        { name: "app/page.tsx", content: 'import x from "totally-unknown-pkg";\n' },
      ],
      false,
    );
    expect(result.warnings.join("\n")).toContain("totally-unknown-pkg");
  });
});
