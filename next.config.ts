import type { NextConfig } from "next";
import path from "path";
import { PERMISSIONS_POLICY } from "./src/lib/security/permissions-policy";

const nextConfig: NextConfig = {
  // Next 16 blocks /_next/* from any host that is not the listen hostname.
  // Cloud/local browsers often open 127.0.0.1 while the server advertises the
  // container IP, which 403:s the client bundles and kills /analys hydration.
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  // playwright/@sparticuz/chromium: native browser launchers for the project
  // thumbnail capture — must stay external so the bundler doesn't inline them
  // (NFT traces the chromium binary into the function instead).
  serverExternalPackages: ["esbuild", "pg", "playwright", "playwright-core", "@sparticuz/chromium"],
  // Monorepo tracing root: use cwd (project root at build time), not __dirname, to avoid NFT
  // pulling next.config into odd dependency graphs with Turbopack.
  outputFileTracingRoot: path.join(/* turbopackIgnore: true */ process.cwd(), "./"),
  // Playwright-core >=1.60 loads browsers.json via dynamic path resolution, which
  // NFT may miss in serverless traces. Force-include runtime assets for the
  // thumbnail capture route so Chromium can launch on Vercel.
  outputFileTracingIncludes: {
      // Runtime-lästa repo-assets som varje funktion behöver. Laddarna
      // (`tier3-sdk-deny.ts`, `static-core-loader.ts`, `dossiers/registry.ts`,
      // scaffold-ui-läsarna) gömmer avsiktligt sina fs-vägar för Turbopack
      // (turbopackIgnore) så bundlern inte union-scannar repot — men då MÅSTE
      // filerna force-inkluderas här. Före #1222 råkade embeddings-/event-bus-
      // spårningen dra med hela repot i bundlarna och dolde att posterna
      // saknades; när #1222 stängde läckan 500:ade `/api/engine/chats/stream`
      // i prod med "Missing tier-3 deny list at /var/task/..." (2026-09-01).
      // Totalt ~3 MB text/JSON — försumbart mot Chromium-posterna nedan.
      "*": [
        "./config/**",
        "./data/dossiers/**",
        "./src/components/ui/**",
      ],
      "/api/projects/*/thumbnail": [
        "./node_modules/playwright-core/browsers.json",
        "./node_modules/@sparticuz/chromium/bin/**",
      ],
      "/api/kostnadsfri": [
        "./node_modules/playwright-core/browsers.json",
        "./node_modules/@sparticuz/chromium/bin/**",
      ],
      // Inspector-capture och inspector-element-map startar samma Chromium som
      // miniatyrerna och är EGNA serverless-funktioner — de behöver därför
      // varsin spårningspost.
      // Utan den tappar NFT binären och funktionen dör vid browser-launch, med
      // 502 i prod trots grönt bygge (Codex P1 på #729). Enhetstesten mockar
      // `executablePath` och kan inte fånga det.
      "/api/inspector-capture": [
        "./node_modules/playwright-core/browsers.json",
        "./node_modules/@sparticuz/chromium/bin/**",
      ],
      "/api/inspector-element-map": [
        "./node_modules/playwright-core/browsers.json",
        "./node_modules/@sparticuz/chromium/bin/**",
      ],
      // Product Postcheck startar samma Chromium och är också en egen
      // serverless-funktion. Nyckeln är en glob: "[chatId]" literalt skulle
      // tolkas som en teckenklass och aldrig matcha.
      "/api/engine/chats/*/product-postcheck": [
        "./node_modules/playwright-core/browsers.json",
        "./node_modules/@sparticuz/chromium/bin/**",
      ],
      // Generering (create och följdprompt) och postchecks-cronen kör
      // produktkontrollen i sin egen funktion via runVersionPostchecks, så
      // Chromium måste spåras in även här.
      "/api/engine/chats/stream": [
        "./node_modules/playwright-core/browsers.json",
        "./node_modules/@sparticuz/chromium/bin/**",
      ],
      "/api/engine/chats/*/stream": [
        "./node_modules/playwright-core/browsers.json",
        "./node_modules/@sparticuz/chromium/bin/**",
        // Accepted registry blocks are read directly from disk by this follow-up route.
        "./src/lib/sajtmaskin-registry/blocks/**",
        "./src/lib/utils.ts",
      ],
      "/api/openclaw/chat": ["./src/lib/sajtmaskin-registry/blocks/**", "./src/lib/utils.ts"],
      // propose_components läser blockkällan och utils.ts från disk (turbopackIgnore).
      "/api/engine/chats/*/component-proposals": [
        "./src/lib/sajtmaskin-registry/blocks/**",
        "./src/lib/utils.ts",
      ],
      // search_components läser samma katalog (@sajtmaskin i processen).
      "/api/engine/chats/*/component-search": [
        "./src/lib/sajtmaskin-registry/blocks/**",
        "./src/lib/utils.ts",
      ],
      // Bläddra läser @sajtmaskin i processen (buildRegistryItem → fs).
      "/api/shadcn/community/item": ["./src/lib/sajtmaskin-registry/blocks/**"],
      "/api/engine/postchecks": [
        "./node_modules/playwright-core/browsers.json",
        "./node_modules/@sparticuz/chromium/bin/**",
      ],
    // @sajtmaskin registry route reads committed block TSX files at request
    // time (same fs pattern as loadScaffoldFiles); force-include them so NFT
    // never drops them from the serverless trace. Key is a glob — "/r/*"
    // matches the "/r/[name]" route id ("[name]" literally would be parsed
    // as a character class and never match).
    "/r/*": ["./src/lib/sajtmaskin-registry/blocks/**"],
  },
  outputFileTracingExcludes: {
    "*": [
      "./templates_v0/**",
      "./archive/**",
      "./output/**",
      // Event-bus run NDJSON (dev write target; /tmp on Vercel). Without this,
      // the dynamic path.join in event-bus.ts made NFT trace the whole project
      // into every route importing the bus ("matches 10194 files" warning).
      "./data/runs/**",
    ],
  },
  experimental: {
    optimizePackageImports: ["lucide-react"],
  },
  images: {
    remotePatterns: [
      // DiceBear avatars
      {
        protocol: "https",
        hostname: "api.dicebear.com",
        pathname: "/**",
      },
      // QuickChart (QR codes & charts)
      {
        protocol: "https",
        hostname: "quickchart.io",
        pathname: "/**",
      },
      // Lorem Picsum (legacy; prompt now uses /placeholder.svg pipeline instead)
      {
        protocol: "https",
        hostname: "picsum.photos",
        pathname: "/**",
      },
      // Google user images (OAuth avatars)
      {
        protocol: "https",
        hostname: "lh3.googleusercontent.com",
        pathname: "/**",
      },
      // Google favicon service (used in audit report header)
      {
        protocol: "https",
        hostname: "www.google.com",
        pathname: "/s2/favicons",
      },
      // Vercel Blob Storage
      {
        protocol: "https",
        hostname: "**.public.blob.vercel-storage.com",
        pathname: "/**",
      },
      {
        protocol: "https",
        hostname: "**.blob.vercel-storage.com",
        pathname: "/**",
      },
      // Vercel Next.js image proxy (used in some v0 outputs)
      {
        protocol: "https",
        hostname: "vercel.com",
        pathname: "/_next/image",
      },
      // Contentful CDN (seen in v0 template assets)
      {
        protocol: "https",
        hostname: "images.ctfassets.net",
        pathname: "/**",
      },
      // Unsplash stock photos (used in generated sites)
      {
        protocol: "https",
        hostname: "images.unsplash.com",
        pathname: "/**",
      },
      // Pexels stock photos
      {
        protocol: "https",
        hostname: "images.pexels.com",
        pathname: "/**",
      },
      // v0 user content assets (used in some template previews)
      {
        protocol: "https",
        hostname: "**.vusercontent.net",
        pathname: "/**",
      },
    ],
  },
  async redirects() {
    return [
      {
        source: "/pricing",
        destination: "/priser",
        permanent: true,
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: "/placeholder.svg",
        destination: "/api/placeholder",
      },
    ];
  },
  // Cross-Origin Isolation headers required for WebContainer (SharedArrayBuffer)
  // ONLY applied to /project/* routes where WebContainer is used (after takeover)
  // NOT applied to /builder/* where preview iframes may point at sandbox/runtime surfaces
  // See: https://webcontainers.io/guides/configuring-headers
  async headers() {
    // CSP report-only: surface unexpected egress without breaking the page.
    // Mixpanel client SDK posts to https://api-js.mixpanel.com — must be in
    // connect-src, otherwise DevTools floods the Issues panel with violations.
    const cspReportOnly = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.googletagmanager.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://www.google.com https://www.google.se https://bzrcdn.openai.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "img-src 'self' data: blob: https: https://bzr.openai.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "connect-src 'self' https: wss: https://api-js.mixpanel.com https://bzrcdn.openai.com https://bzr.openai.com",
      "frame-src 'self' https: blob:",
      "worker-src 'self' blob:",
      "media-src 'self' blob: https:",
      "object-src 'none'",
      "base-uri 'self'",
    ].join("; ");

    return [
      {
        source: "/bimi.svg",
        headers: [
          { key: "Content-Type", value: "image/svg+xml" },
          { key: "Cache-Control", value: "public, max-age=86400" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
      {
        // Only apply to project pages (where WebContainer runs after takeover)
        source: "/project/:path*",
        headers: [
          {
            key: "Cross-Origin-Embedder-Policy",
            value: "require-corp",
          },
          {
            key: "Cross-Origin-Opener-Policy",
            value: "same-origin",
          },
        ],
      },
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy-Report-Only",
            value: cspReportOnly,
          },
          {
            key: "Permissions-Policy",
            value: PERMISSIONS_POLICY,
          },
        ],
      },
    ];
  },
};

export default nextConfig;
