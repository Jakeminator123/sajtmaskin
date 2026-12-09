// Fristående CSS för de branschtemade snabbförslagen. Samma text används i
// förhandsvisningen, den nedladdade HTML-filen och byggarens globals.css.
// Bara systemtypsnitt och CSS-mönster: sidans CSP släpper inte in något utifrån.
// Temats egen CSS (`QuickThemeDefinition.css`) läggs sist och skriver över.

type ThemedStyleInput = {
  /** papper, bläck, dämpad text, linje, djup yta, accent, ljus accent */
  palette: readonly string[];
  display: string;
  weight: number;
  pattern: string;
  /** Temats egen CSS; varje selektor börjar med `.t-<id>`. */
  css?: string;
};

const base = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font-family:"Segoe UI","Helvetica Neue",Arial,sans-serif;font-size:16px;line-height:1.6;-webkit-font-smoothing:antialiased;--tint:color-mix(in srgb,var(--accent) 18%,transparent);--card:color-mix(in srgb,var(--paper) 40%,#fff);--section:clamp(56px,8vw,112px)}
a{color:inherit;text-decoration:none}
a:focus-visible{outline:3px solid var(--accent);outline-offset:4px}
h1,h2,h3,p,ol,ul,dl,dd,figure{margin:0}
ol,ul{padding:0;list-style:none}
h1,h2,h3,.intro,.about-text,.wordmark,.footbrand,.cards li,.art{overflow-wrap:break-word}
h1,h2,h3{text-wrap:balance}
p{text-wrap:pretty}
.wrap{width:min(calc(100% - 48px),1180px);margin-inline:auto}
.skip{position:absolute;top:6px;left:10px;z-index:3;padding:.55em 1em;background:var(--paper);color:var(--ink);transform:translateY(-160%)}
.skip:focus{transform:none}
.mast{border-bottom:1px solid var(--line)}
.headrow{min-height:74px;display:flex;align-items:center;gap:12px;padding-block:10px}
.mono,.seal,.wordmark,h1,h2,.footbrand,.art-list,.art-field{font-family:var(--display);font-weight:var(--weight);font-synthesis:none}
.mono{flex:none;display:grid;place-items:center;min-width:40px;height:40px;padding-inline:8px;border-radius:11px;background:var(--deep);color:var(--soft);font-size:.95rem;letter-spacing:.02em}
.wordmark{font-size:clamp(1.1rem,1.7vw,1.4rem);letter-spacing:-.02em;line-height:1.15;max-width:52%}
.headrow nav{margin-left:auto;display:flex;gap:clamp(14px,2.6vw,36px);font-size:.9rem;font-weight:600;flex-shrink:0}
.headrow nav a:hover,.footrow>a:hover{text-decoration:underline;text-underline-offset:.3em}
.eyebrow{font-size:.76rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--accent);line-height:1.5}
h1{font-size:clamp(2.5rem,5.4vw,4.8rem);line-height:1.04;letter-spacing:-.035em;margin-top:16px}
h1 em{font-style:normal;color:var(--accent)}
h2{font-size:clamp(1.8rem,3.2vw,2.8rem);line-height:1.1;letter-spacing:-.03em;margin-top:10px}
.upper h1,.upper h2,.upper .wordmark,.upper .footbrand,.upper .art-list,.upper .art-field{text-transform:uppercase;letter-spacing:.01em}
.long-name .named{font-size:clamp(1.5rem,2.7vw,2.4rem)}
.long-name h1.named{font-size:clamp(1.9rem,4.4vw,3.6rem)}
.section-head{max-width:46rem}
.intro{font-size:clamp(1.02rem,1.25vw,1.18rem);color:var(--muted);max-width:34rem;margin-top:20px}
.actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:28px}
.action,.ghost{display:inline-flex;align-items:center;gap:14px;padding:13px 22px;border-radius:999px;font-weight:650;font-size:.92rem;line-height:1.4}
.action{background:var(--accent);color:#fff}
.ghost{border:1.5px solid var(--line)}
.hero{padding-block:clamp(36px,6vw,80px)}
.hero-grid{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,.9fr);gap:clamp(28px,5vw,72px);align-items:center}
.hero-copy{min-width:0}
.art{--tint:color-mix(in srgb,var(--soft) 28%,transparent);position:relative;min-height:clamp(300px,34vw,440px);border-radius:24px;overflow:hidden;display:flex;flex-direction:column;justify-content:space-between;gap:24px;padding:clamp(22px,2.6vw,34px);background:var(--pattern),var(--deep);color:var(--soft)}
.seal{align-self:flex-start;display:grid;place-items:center;min-width:60px;height:60px;padding-inline:12px;border-radius:16px;font-size:1.5rem;line-height:1;letter-spacing:-.01em;color:var(--deep);background:var(--soft)}
.art-list{display:grid;padding:16px 20px;border-radius:16px;background:color-mix(in srgb,var(--deep) 82%,transparent);border:1px solid color-mix(in srgb,var(--soft) 26%,transparent)}
.art-list li{padding-block:10px;font-size:clamp(1.15rem,1.9vw,1.6rem);line-height:1.15;letter-spacing:-.015em;color:var(--paper)}
.art-list li+li{border-top:1px solid color-mix(in srgb,var(--soft) 24%,transparent)}
.art-field{padding:16px 20px;border-radius:16px;background:color-mix(in srgb,var(--deep) 82%,transparent);font-size:clamp(1.5rem,2.6vw,2.3rem);line-height:1.1;color:var(--paper)}
.art-tag{position:absolute;top:clamp(22px,2.6vw,34px);right:clamp(22px,2.6vw,34px);padding:6px 12px;border-radius:999px;font-size:.72rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--soft);background:color-mix(in srgb,var(--deep) 84%,transparent);border:1px solid color-mix(in srgb,var(--soft) 30%,transparent)}
.l1 .hero{background:var(--deep);color:var(--paper)}
.l1 .hero .eyebrow,.l1 h1 em{color:var(--soft)}
.l1 .intro{color:color-mix(in srgb,var(--paper) 82%,transparent)}
.l1 .action{background:var(--soft);color:var(--deep)}
.l1 .ghost{border-color:color-mix(in srgb,var(--paper) 38%,transparent)}
.l1 .art{background:var(--pattern);border:1.5px solid color-mix(in srgb,var(--soft) 32%,transparent)}
.l1 .mast{border-bottom:0}
.l2 .hero-grid{grid-template-columns:1fr;gap:clamp(26px,3.6vw,44px)}
.l2 h1{font-size:clamp(2.6rem,6vw,4.6rem);max-width:18ch}
.l2 .art{min-height:0;flex-direction:row;flex-wrap:wrap;align-items:center;justify-content:flex-start;gap:16px 28px;padding:22px clamp(22px,3vw,34px)}
.l2 .art-list{display:flex;flex-wrap:wrap;gap:8px 28px;padding:0;background:none;border:0}
.l2 .art-list li{padding:0;font-size:clamp(1.05rem,1.6vw,1.35rem)}
.l2 .art-list li+li{border:0}
.l2 .art-field{padding:0;background:none;font-size:clamp(1.2rem,2vw,1.6rem)}
.l2 .art-tag{position:static;margin-left:auto}
.offer{padding-block:var(--section)}
.cards{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:16px;margin-top:clamp(28px,4vw,44px)}
.cards li{grid-column:span 2;display:flex;flex-direction:column;gap:8px;padding:24px 24px 26px;border-radius:18px;border:1px solid var(--line);background:var(--card)}
.cards li::before{content:"";flex:none;width:28px;height:3px;margin-bottom:8px;border-radius:2px;background:var(--accent)}
.cards li.w3{grid-column:span 3}
.cards li.w6{grid-column:1/-1}
.cards li.bare{align-self:start}
.cards h3{font-size:1.14rem;line-height:1.3;font-weight:650}
.cards li.long h3{font-size:1.02rem}
.cards p{color:var(--muted);font-size:.94rem;line-height:1.55}
.cards .add-card{background:transparent;border:1.5px dashed color-mix(in srgb,var(--accent) 40%,var(--line))}
.cards .add-card::before{background:var(--line)}
.cards .add-card h3{color:var(--muted)}
.feature{padding-block:var(--section)}
.feature-body{margin-top:clamp(24px,3.6vw,40px)}
.chips{display:flex;flex-wrap:wrap;gap:10px}
.chips li{padding:8px 16px;border-radius:999px;border:1px solid var(--line);background:var(--card);font-weight:600;font-size:.92rem}
.checks{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:10px 28px}
.checks li{position:relative;padding:10px 0 10px 34px;border-bottom:1px solid var(--line)}
.checks li::before{content:"";position:absolute;left:4px;top:15px;width:14px;height:8px;border-left:2.5px solid var(--accent);border-bottom:2.5px solid var(--accent);transform:rotate(-45deg)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:16px}
.tiles li{display:flex;flex-direction:column;gap:6px;padding:22px;border-radius:18px;border:1.5px dashed color-mix(in srgb,var(--accent) 40%,var(--line));background:color-mix(in srgb,var(--accent) 5%,var(--paper))}
.tiles h3{font-size:1.08rem;line-height:1.3;font-weight:650}
.tiles p{color:var(--muted);font-size:.92rem}
.rows{display:grid;border-top:1px solid var(--line)}
.rows div{display:flex;justify-content:space-between;gap:16px;padding:14px 0;border-bottom:1px solid var(--line)}
.rows dt{font-weight:600}
.rows dd{color:var(--muted);text-align:right}
.steps{background:var(--deep);color:var(--paper);padding-block:var(--section)}
.steps .eyebrow{color:var(--soft)}
.steps ol{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:clamp(18px,3vw,40px);margin-top:36px;counter-reset:steg}
.steps li{counter-increment:steg;padding-top:18px;border-top:1.5px solid color-mix(in srgb,var(--soft) 55%,transparent)}
.steps li::before{content:"0" counter(steg);display:block;margin-bottom:10px;font-family:var(--display);font-size:.85rem;font-weight:700;letter-spacing:.08em;color:var(--soft)}
.steps h3{font-size:1.15rem;line-height:1.3;font-weight:650}
.steps p{margin-top:6px;font-size:.95rem;color:color-mix(in srgb,var(--paper) 80%,transparent)}
.l1 .steps{background:color-mix(in srgb,var(--accent) 9%,var(--paper));color:var(--ink)}
.l1 .steps .eyebrow,.l1 .steps li::before{color:var(--accent)}
.l1 .steps li{border-top-color:color-mix(in srgb,var(--accent) 45%,var(--line))}
.l1 .steps p{color:var(--muted)}
.about{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);gap:clamp(24px,5vw,80px);padding-block:var(--section)}
.about>div{min-width:0}
.about-text{font-size:clamp(1.05rem,1.4vw,1.25rem);line-height:1.6}
.facts{display:flex;flex-wrap:wrap;gap:14px 38px;margin-top:26px;padding-top:22px;border-top:1px solid var(--line)}
.facts dt{font-size:.72rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}
.facts dd{margin-top:3px;font-weight:600}
.contact{padding-bottom:var(--section)}
.contact-box{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:clamp(24px,4vw,56px);align-items:center;padding:clamp(26px,4.5vw,56px);border-radius:26px;background:color-mix(in srgb,var(--accent) 8%,var(--paper));border:1px solid color-mix(in srgb,var(--accent) 22%,var(--line))}
.contact-box>div{min-width:0}
.placeholder{padding:18px 20px;border-radius:16px;border:1.5px dashed color-mix(in srgb,var(--accent) 55%,var(--line));background:var(--card);color:var(--muted);font-size:.95rem}
footer{background:var(--deep);color:var(--paper)}
.footrow{display:flex;flex-wrap:wrap;gap:18px 28px;align-items:center;justify-content:space-between;padding-block:34px}
.footrow>div{min-width:0}
.footbrand{font-size:1.3rem;line-height:1.2}
.footrow p+p{margin-top:6px;font-size:.85rem;opacity:.82}
.footrow>a{display:flex;gap:10px;align-items:center;font-size:.85rem}
@media(max-width:900px){.cards li,.cards li.w3{grid-column:span 3}.cards li.w6,.cards li:last-child:nth-child(odd){grid-column:1/-1}}
@media(max-width:740px){
.wrap{width:calc(100% - 36px)}
.headrow{min-height:64px}
.headrow nav{font-size:.8rem;gap:14px}
.headrow nav a,.wordmark,.footrow>a{display:flex;align-items:center;min-height:44px}
.headrow nav a:nth-child(2){display:none}
.wordmark{max-width:46%}
.hero-grid,.about,.contact-box{grid-template-columns:1fr}
.art,.l2 .art{min-height:0;flex-direction:row;flex-wrap:wrap;align-items:center;justify-content:flex-start;gap:12px 16px;padding:18px;border-radius:20px}
.seal{min-width:48px;height:48px;font-size:1.15rem;border-radius:12px}
.art-list,.l2 .art-list{display:flex;flex-wrap:wrap;gap:4px 16px;padding:0;background:none;border:0}
.art-list li,.l2 .art-list li{padding:0;font-size:1rem}
.art-list li+li{border:0}
.art-field,.l2 .art-field{padding:0;background:none;font-size:1.15rem}
.art-tag,.l2 .art-tag{position:static;margin-left:auto}
.cards{grid-template-columns:1fr;gap:10px}
.cards li,.cards li.w3,.cards li.w6{grid-column:auto;padding:18px 18px 20px}
.steps ol{grid-template-columns:1fr}
.facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
h1,.l2 h1{font-size:clamp(2.3rem,10.5vw,3.4rem)}
}
@media(max-width:420px){.headrow nav a:first-child{display:none}.wordmark{max-width:60%}.action,.ghost{padding:12px 18px}}
@media(prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
@media print{.headrow nav,.actions,.footrow>a{display:none}.art,.cards li{break-inside:avoid}body{print-color-adjust:exact}}
`;

export function themedSiteStyles({ palette, display, weight, pattern, css }: ThemedStyleInput): string {
  const [paper, ink, muted, line, deep, accent, soft] = palette;
  return `
body{--paper:${paper};--ink:${ink};--muted:${muted};--line:${line};--deep:${deep};--accent:${accent};--soft:${soft};--display:${display};--weight:${weight};--pattern:${pattern}}${base}${css ? `${css.trim()}\n` : ""}`;
}
