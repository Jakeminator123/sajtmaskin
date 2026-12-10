import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import ts from "typescript";
import {
  getAiModelsManifest,
  getBriefingDefaultsFromManifest,
} from "../../src/lib/ai-models/load-manifest";
import { resolveWorkloadReasoningEffort } from "../../src/lib/ai-models/workload-reasoning";
import { resolveServerAutoBriefPreferredModel } from "../../src/lib/builder/site-brief-generation";
import { resolveLiveReviewModelIds } from "../../src/lib/gen/verify/live-review";
import {
  CANONICAL_MODEL_IDS,
  DEFAULT_MODEL_ID,
  MODEL_LABELS,
  SELECTABLE_MODEL_IDS,
  resolveOwnEngineModelId,
  type CanonicalModelId,
} from "../../src/lib/models/catalog";
import {
  resolvePhaseModel,
  resolvePhaseThinking,
  type GenerationPhase,
} from "../../src/lib/models/phase-routing";
import {
  decideOpenClawCodeContextMode,
  decideOpenClawRoutingIntent,
} from "../../src/lib/openclaw/chat-context-policy";
import { resolveOpenClawModelRoute } from "../../src/lib/openclaw/model-routing";

const manifestFile = "config/ai_models/manifest.json";
const gatewayFile = "infra/openclaw/generate-config.mjs";
const blueprintFile = "infra/openclaw/render.yaml";
const phaseFile = "src/lib/models/phase-routing.ts";
const readerFile = "src/lib/openclaw/read-task.ts";
const layers = [
  ["chat", "Alina"],
  ["build", "Byggmotorn"],
  ["quality", "Kvalitet"],
  ["research", "Analys"],
  ["tools", "Verktyg"],
  ["office", "Backoffice"],
] as const;
type Layer = (typeof layers)[number][0];
type Description = [Layer, string, string];

// Presentation only. Model assignments, effort and fallback chains come from their owners below.
const descriptions: Record<string, Description> = {
  own_engine_codegen: [
    "build",
    "Skriva sajtens kod",
    "Skapar och ändrar sidor, komponenter och appfunktioner.",
  ],
  plan_mode_planner: ["build", "Planera ett bygge", "Tar fram en byggplan när planläget används."],
  brief_structured: [
    "build",
    "Ta fram en Deep Brief",
    "Gör beställningen till en strukturerad brief. Här visas standarden för briefbeställningen. Ett uttryckligt modellval kan ändra den.",
  ],
  runtime_embeddings_query: [
    "build",
    "Hitta en passande mall",
    "Gör en sökvektor för att jämföra beställningen med mallgalleriet.",
  ],
  match_classifier: [
    "build",
    "Tolka en följdbeställning",
    "Klassar avsikten när matchningspolicyn använder en språkmodell.",
  ],
  qa_short_circuit: [
    "build",
    "Besvara en följdfråga i byggflödet",
    "Ger ett kort svar när en följdfråga kan besvaras direkt.",
  ],
  autofix_llm: [
    "quality",
    "Rätta genererad kod",
    "Anlitas när en rättning behöver en språkmodell och byggprofilen är känd.",
  ],
  manual_repair_route_llm: [
    "quality",
    "Reparera på begäran",
    "Försöker laga en version när du eller Alina begär reparation.",
  ],
  server_verify_repair_llm: [
    "quality",
    "Reparera efter serverkontroll",
    "Bearbetar fel som serverns kontroll har hittat.",
  ],
  post_generation_verifier: [
    "quality",
    "Granska den färdiga koden",
    "Bedömer det sammansatta projektet inför nästa steg.",
  ],
  live_review: [
    "quality",
    "Granska mobil- och datorbilder",
    "Bildkritikern bedömer den sparade versionens utseende. En tillåten reserv kan anlitas vid fel.",
  ],
  openclaw_source_answer: [
    "chat",
    "Söka på nätet och läsa källor",
    "En vanlig fråga om en webbsökning, vald sida eller egen bilaga. En sökning ska ge källänkar.",
  ],
  project_analyze: [
    "research",
    "Analysera projektfiler",
    "Ger en kodöversikt utifrån projektets filer.",
  ],
  text_analyze: ["research", "Analysera text", "Tolkar det inskickade textunderlaget."],
  wizard_enrich_competitors: [
    "research",
    "Undersöka konkurrenter",
    "Berikar företagets underlag i startguiden.",
  ],
  audit_structured: [
    "research",
    "Göra en avancerad webbplatsanalys",
    "Den fördjupade granskningen av en webbplats kan använda webbsökning och en reservmodell.",
  ],
  audit_structured_public: [
    "research",
    "Göra en publik grundanalys",
    "Ger en enklare granskning via den publika analysytan.",
  ],
  analyze_presentation: [
    "research",
    "Tolka presentationens text",
    "Analyserar presentationens text och innehåll.",
  ],
  analyze_presentation_vision: [
    "research",
    "Tolka presentationsbilder",
    "Bedömer visuellt innehåll i en presentation.",
  ],
  analyze_website: [
    "research",
    "Läsa in en webbplats",
    "Tar fram webbplatsunderlag för vidare arbete.",
  ],
  company_lookup: [
    "research",
    "Komplettera företagsuppgifter",
    "AI-vägen används när företagsuppslaget behöver en reserv.",
  ],
  transcribe: ["tools", "Göra tal till text", "Transkriberar inspelat tal med ljud-API:t."],
  inspector_ai_match: [
    "tools",
    "Hitta markerat element",
    "Inspektören matchar användarens markering mot ett element på sidan.",
  ],
  domain_suggestions: [
    "tools",
    "Föreslå domännamn",
    "Ger namnförslag som användaren kan gå vidare med.",
  ],
  prompt_rewrite: ["tools", "Putsa en prompt", "Förbättrar utkastet innan användaren skickar det."],
  seo_publish_copy: [
    "tools",
    "Skriva sidtitel och metabeskrivning",
    "Kan förbättra metadata vid publicering när SEO-kontrollen hittar brister.",
  ],
  backoffice_scaffold_wizard_persona: [
    "office",
    "Tolka en mallreferens",
    "Analyserar en visuell referens i scaffoldguiden.",
  ],
  backoffice_scaffold_wizard_guide: [
    "office",
    "Guida en mallskapare",
    "Hjälper operatören steg för steg i mallguiden.",
  ],
  backoffice_dossier_curation: [
    "office",
    "Förbereda ett byggblock",
    "Skapar ett dossierutkast åt operatören utifrån en mallreferens.",
  ],
};

type Choice = { model: string; effort: string };
type Route = { primary: Choice[]; reserve: Choice[] };
type Task = {
  id: string;
  layer: Layer;
  title: string;
  explanation: string;
  source: string;
  paths: string[];
  kind: "model" | "operation";
  route?: Route;
  tiers?: Record<string, Route>;
};
type Workload = ReturnType<typeof getAiModelsManifest>["workloads"][number];

function modelId(id?: string) {
  return resolveOwnEngineModelId(id).replace(/^anthropic\//, "");
}

function route(
  primary?: string,
  effort?: string,
  reserves: readonly string[] = [],
  reserveEffort?: (id: string) => string | undefined,
): Route {
  const model = modelId(primary);
  const reserveIds = [...new Set(reserves.map(modelId))].filter((id) => id && id !== model);
  return {
    primary: model ? [{ model, effort: effort || "" }] : [],
    reserve: reserveIds.map((id) => ({ model: id, effort: reserveEffort?.(id) || "" })),
  };
}

function fixedWorkload(w: Workload, primary?: string, reserves: readonly string[] = []) {
  const effort = (id: string) => resolveWorkloadReasoningEffort(w.id, id);
  return route(primary, primary ? effort(modelId(primary)) : undefined, reserves, effort);
}

function tierRoutes(choose: (tier: CanonicalModelId) => Route) {
  return Object.fromEntries(CANONICAL_MODEL_IDS.map((tier) => [tier, choose(tier)]));
}

const phases: Record<string, GenerationPhase> = {
  own_engine_codegen: "generator",
  plan_mode_planner: "planner",
  autofix_llm: "fixer",
  manual_repair_route_llm: "fixer",
  server_verify_repair_llm: "fixer",
  post_generation_verifier: "verifier",
};

// A route-local model can move or become computed. In that case return unknown
// instead of inventing a default or accidentally extracting a comment.
function sourceLiteral(
  root: string,
  path: string,
  variable: string,
  field?: string,
): string | undefined {
  if (!existsSync(join(root, path))) return undefined;
  const text = readFileSync(join(root, path), "utf8");
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const values: string[] = [];
  function visit(node: ts.Node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === variable &&
      node.initializer
    ) {
      let value: ts.Expression | undefined = node.initializer;
      if (field) {
        const prop =
          ts.isObjectLiteralExpression(value) &&
          value.properties.find(
            (p) =>
              ts.isPropertyAssignment(p) &&
              (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
              p.name.text === field,
          );
        value = prop && ts.isPropertyAssignment(prop) ? prop.initializer : undefined;
      }
      if (value && ts.isStringLiteralLike(value)) values.push(value.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return values.length === 1 ? values[0] : undefined;
}

function workloadTask(root: string, w: Workload): Task {
  const [layer, title, explanation] = descriptions[w.id] || [
    "tools",
    w.title || w.id,
    w.description || "",
  ];
  const task: Task = {
    id: w.id,
    layer,
    title,
    explanation,
    paths: [...w.codeEntry],
    kind: "model",
    source: "workloads · " + w.id,
  };
  const phase = phases[w.id];
  if (phase) {
    task.source = "phaseRouting · " + phase;
    task.paths = [...new Set([manifestFile, phaseFile, ...task.paths])];
    task.tiers = tierRoutes((tier) =>
      route(
        resolvePhaseModel(tier, phase).modelId,
        resolvePhaseThinking(tier, phase).reasoningEffort,
      ),
    );
  } else if (w.id === "runtime_embeddings_query" || w.id === "transcribe") {
    const path =
      w.id === "transcribe"
        ? "src/app/api/transcribe/route.ts"
        : "src/lib/templates/template-search.ts";
    task.route = route(
      w.id === "transcribe"
        ? sourceLiteral(root, path, "transcriptionParams", "model")
        : sourceLiteral(root, path, "EMBEDDING_MODEL"),
    );
    task.source = "Modell i anropskoden";
  } else if (w.id === "brief_structured") {
    task.source = "briefing.defaults.requestModel";
    task.route = fixedWorkload(w, getBriefingDefaultsFromManifest().requestModel);
    task.paths.unshift(manifestFile);
  } else {
    const candidates =
      w.id === "live_review"
        ? resolveLiveReviewModelIds()
        : [w.defaultModel, ...(w.fallbackModels || [])];
    task.route = fixedWorkload(
      w,
      candidates[0],
      candidates.slice(1).filter((m): m is string => Boolean(m)),
    );
    task.paths.unshift(manifestFile);
  }
  return task;
}

type GatewayAgent = { model: { primary: string; fallbacks: string[] }; thinkingDefault: string };
function gatewayPolicy(root: string): Record<string, GatewayAgent> {
  const blueprint = parseYaml(readFileSync(join(root, blueprintFile), "utf8"));
  const service = blueprint.services.find(
    (item: { name: string }) => item.name === "openclaw-sajtagenten",
  );
  if (!service) throw new Error("Gatewaytjänsten saknas i Render-konfigurationen.");
  const env: NodeJS.ProcessEnv = { NODE_ENV: "production" };
  // Never pass credentials to this offline configuration render.
  for (const key of ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP", "TMPDIR"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  for (const entry of service.envVars || []) {
    if (/^OPENCLAW_MODEL_[A-Z_]+$/.test(entry.key) && typeof entry.value === "string")
      env[entry.key] = entry.value;
  }
  const dir = mkdtempSync(join(tmpdir(), "sajtmaskin-model-atlas-"));
  const path = join(dir, "gateway.json");
  try {
    execFileSync(process.execPath, [join(root, gatewayFile), path, dir], {
      env,
      cwd: root,
      stdio: "ignore",
      timeout: 12000,
    });
    const agents = JSON.parse(readFileSync(path, "utf8")).agents;
    return (
      agents.entries ||
      Object.fromEntries(
        (agents.list || []).map((item: GatewayAgent & { id: string }) => [item.id, item]),
      )
    );
  } finally {
    try {
      unlinkSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    rmdirSync(dir);
  }
}

function chatTasks(root: string): Task[] {
  const agents = gatewayPolicy(root);
  const examples = [
    ["agent-greeting", "Svara på en hälsning", "Hur är läget?"],
    ["agent-explain", "Förklara sajtens kod", "Hur fungerar den här menyn?"],
    ["agent-review", "Felsöka en svår bugg", "Granska en svår bugg i menyn."],
  ];
  return examples.map(([id, title, content]) => {
    const messages = [{ role: "user", content }];
    const intent = decideOpenClawRoutingIntent({ messages });
    const mode = decideOpenClawCodeContextMode({
      messages,
      page: "builder",
      chatId: "atlas",
      navigate: true,
    });
    const result = resolveOpenClawModelRoute({
      enabled: true,
      surface: "chat",
      routingIntent: intent,
      codeContextMode: mode,
    });
    const agent = agents[result.agentId];
    return {
      id,
      title,
      layer: "chat",
      kind: "model",
      explanation:
        "”" +
        content +
        "” i en befintlig Builder-chatt med modellroutning på, utan felsökningsläge.",
      source: "OpenClaw · " + result.agentId,
      paths: [
        "src/lib/openclaw/model-routing.ts",
        "src/lib/openclaw/chat-context-policy.ts",
        blueprintFile,
        gatewayFile,
      ],
      route: route(agent?.model.primary, agent?.thinkingDefault, agent?.model.fallbacks),
    };
  });
}

function extraTasks(root: string, workloads: Workload[]): Task[] {
  const result: Task[] = [];
  const brief = workloads.find((w) => w.id === "brief_structured");
  if (brief)
    result.push({
      id: "server-auto-brief",
      layer: "build",
      kind: "model",
      title: "Skapa en automatisk brief",
      explanation:
        "Serverns automatiska brief när användaren inte har angett en särskild modell. Modellvalet kan bero på byggnivå.",
      source: "resolveServerAutoBriefPreferredModel",
      paths: [manifestFile, "src/lib/builder/site-brief-generation.ts"],
      tiers: tierRoutes((tier) =>
        fixedWorkload(brief, resolveServerAutoBriefPreferredModel({ modelTier: tier })),
      ),
    });
  for (const [id, ref, title] of [
    ["agent-visual-read", "live_review", "Svara om sajtens utseende"],
    ["agent-source-review", "audit_structured", "Granska en källa på djupet"],
  ]) {
    const w = workloads.find((row) => row.id === ref);
    if (w && existsSync(join(root, readerFile)))
      result.push({
        id,
        title,
        layer: "chat",
        kind: "model",
        explanation: "Agentens separata lästur gör ett anrop mot underlaget för frågan.",
        source: "Lästjänst · " + ref,
        paths: [readerFile, manifestFile],
        route: fixedWorkload(w, w.defaultModel),
      });
  }
  const embedding = "src/lib/gen/scaffolds/scaffold-embeddings-core.ts";
  result.push({
    id: "scaffold-search",
    layer: "build",
    title: "Matcha en grundmall",
    explanation: "Den semantiska grenen jämför sökvektorn med scaffold-indexet.",
    kind: "model",
    source: "SCAFFOLD_EMBEDDING_MODEL",
    paths: [embedding, "src/lib/gen/scaffolds/scaffold-search.ts"],
    route: route(sourceLiteral(root, embedding, "SCAFFOLD_EMBEDDING_MODEL")),
  });
  const video = "src/lib/media/video-generation-contract.ts";
  if (existsSync(join(root, video)))
    result.push({
      id: "runway-video",
      layer: "tools",
      title: "Skapa en beställd video",
      explanation:
        "Mediebanken startar Runway efter att användaren har valt modell och bekräftat priset. Startbilden är valfri utom för Gen-4 Turbo.",
      kind: "model",
      source: "VIDEO_GENERATION_TEXT_MODEL",
      paths: [video, "src/lib/media/video-generation-provider.ts", "src/lib/media/video-generation-cost.ts"],
      route: route(
        sourceLiteral(root, video, "VIDEO_GENERATION_TEXT_MODEL"),
        undefined,
        [sourceLiteral(root, video, "VIDEO_GENERATION_IMAGE_MODEL"), "gen4.5", "grok_imagine_1_5_lite"]
          .filter((id): id is string => Boolean(id)),
      ),
    });
  const operations: [string, Layer, string, string, string][] = [
    [
      "edit-file",
      "chat",
      "Verkställa en snabbändring",
      "Alina kan föreslå att text ersätts, en tillåten fil skapas eller en fil tas bort. När du gett medgivande tillämpar Buildern ändringen på rätt version med vanlig kod.",
      "src/lib/gen/quick-edit/apply.ts",
    ],
    [
      "handoff",
      "chat",
      "Beställa ett helt bygge",
      "Agentens byggorder startar byggmotorn. Se Skriva sajtens kod för modellen som faktiskt skapar filerna.",
      "src/lib/openclaw/builder-bridge.ts",
    ],
    [
      "source-page",
      "chat",
      "Hämta en vald webbsida",
      "Sajtmaskin hämtar den publika sidan. Att besvara en fråga om innehållet är en separat lästur.",
      "src/app/api/openclaw/source-page/route.ts",
    ],
    [
      "avatar",
      "chat",
      "Framföra svaret med Alina",
      "Alinas röst och ansikte framför hennes befintliga svar i buildern, på byggkubens Alina-sida eller ovanför inmatningen. Kräver Alinas talserver.",
      "src/components/builder/chat/sajtagent/SajtagentAvatar.tsx",
    ],
    [
      "alina-call",
      "chat",
      "Chatta med Alina",
      "På /alina/chatt svarar Alina med bild och röst när Alinas rösttjänst finns. Samtalsknappen på /demo/builder öppnar ett simulerat samtal utan Alina.",
      "src/app/alina/chatt/page.tsx",
    ],
    [
      "video-proposal",
      "chat",
      "Föreslå en betald video",
      "Agentens förslag lämnar över till mediebanken. Själva videogenereringen har en separat beställning.",
      "src/lib/openclaw/video-proposal.ts",
    ],
    [
      "permissions",
      "chat",
      "Kontrollera ditt medgivande",
      "Chattens befogenheter och den aktuella beställningen avgör om agentens förslag får utföras direkt. Fråga och stopp avgränsar uppdraget.",
      "src/lib/openclaw/agent-action-consent.ts",
    ],
    [
      "assemble",
      "build",
      "Sätta ihop mall, variant och byggblock",
      "Orkestreringen sammanför vald scaffold, stilvariant, dossiers, sidor och tilläggsinstruktioner (addenda). Brief och eventuell sökning med sökvektorer har egna modellval.",
      "src/lib/gen/orchestrate/generation-package.ts",
    ],
    [
      "stock-photo",
      "tools",
      "Hämta foton till bildplatser",
      "Vid aktiverad fotosökning ersätter bildsteget en lokal platshållare med en Unsplash-träff utifrån bildbeskrivningen.",
      "src/lib/gen/post-process/image-materializer.ts",
    ],
    [
      "integrations",
      "build",
      "Ta emot integrationsval och nyckelkrav",
      "Kodmodellen kan föreslå till exempel bokning, betalning eller databas. Byggverktyget registrerar behovet. Du väljer integrationssteget efter designversionen.",
      "src/lib/gen/agent-tools.ts",
    ],
    [
      "browser",
      "quality",
      "Prova mobilmenyn i webbläsaren",
      "Webbläsarprovet kontrollerar faktisk interaktion i preview. Den visuella bedömningen av skärmbilder har en egen modell.",
      "src/lib/gen/verify/product-postcheck.ts",
    ],
    [
      "publicera",
      "build",
      "Kontrollera inför publicering",
      "Buildern kontrollerar den valda versionens paketträd. SEO-text och andra valbara steg syns separat.",
      "src/lib/deploy/package-tree-publish-gate.ts",
    ],
  ];
  for (const [id, layer, title, explanation, path] of operations) {
    if (existsSync(join(root, path)))
      result.push({
        id,
        layer,
        title,
        explanation,
        source: "Utförs av programkod",
        paths: [path],
        kind: "operation",
      });
  }
  return result;
}

export function buildAtlas(root: string) {
  const workloads = getAiModelsManifest().workloads;
  const tasks = [
    ...workloads.map((w) => workloadTask(root, w)),
    ...chatTasks(root),
    ...extraTasks(root, workloads),
  ];
  const tiers = [
    ...SELECTABLE_MODEL_IDS,
    ...CANONICAL_MODEL_IDS.filter(
      (id) => !(SELECTABLE_MODEL_IDS as readonly string[]).includes(id),
    ),
  ].map((id) => ({
    id,
    label: MODEL_LABELS[id],
    hidden: !(SELECTABLE_MODEL_IDS as readonly string[]).includes(id),
  }));
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ tiers, tasks, defaultTier: DEFAULT_MODEL_ID }))
    .digest("hex")
    .slice(0, 10);
  return {
    layers,
    tiers,
    defaultTier: DEFAULT_MODEL_ID,
    workloadCount: workloads.length,
    tasks,
    fingerprint,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
  const root = process.cwd();
  const atlas = buildAtlas(root);
  if (process.argv.includes("--book")) {
    void import("./render-init-atlas").then(({ renderInitAtlas }) => {
      process.stdout.write(JSON.stringify({ ...atlas, initSheetHtml: renderInitAtlas(root) }));
    });
  } else {
    process.stdout.write(JSON.stringify(atlas));
  }
}
