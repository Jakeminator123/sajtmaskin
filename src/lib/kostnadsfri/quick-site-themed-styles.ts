// Fristående CSS för de branschtemade snabbförslagen. Samma text används i
// förhandsvisningen, den nedladdade HTML-filen och byggarens globals.css.
// Bara systemtypsnitt och CSS-mönster: sidans CSP släpper inte in något utifrån.

type ThemedStyleInput = {
  /** papper, bläck, dämpad text, linje, djup yta, accent, ljus accent */
  palette: readonly string[];
  display: string;
  weight: number;
  pattern: string;
};

const base = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font-family:"Segoe UI","Helvetica Neue",Arial,sans-serif;font-size:16px;line-height:1.6;--tint:color-mix(in srgb,var(--accent) 18%,transparent)}
a{color:inherit;text-decoration:none}
a:focus-visible{outline:3px solid var(--accent);outline-offset:4px}
h1,h2,h3,p,ol,dl,dd{margin:0}
ol{padding:0;list-style:none}
h1,h2,h3,.intro,.about-text,.wordmark,.footbrand{overflow-wrap:break-word}
.wrap{width:min(calc(100% - 48px),1180px);margin-inline:auto}
.skip{position:absolute;top:6px;left:10px;z-index:3;padding:.55em 1em;background:var(--paper);color:var(--ink);transform:translateY(-160%)}
.skip:focus{transform:none}
.mast{border-bottom:1px solid var(--line)}
.headrow{min-height:74px;display:flex;align-items:center;gap:12px}
.mono{flex:none;display:grid;place-items:center;min-width:40px;height:40px;padding-inline:8px;border-radius:11px;background:var(--deep);color:var(--soft);font-family:var(--display);font-weight:var(--weight);font-size:.95rem;letter-spacing:.02em}
.wordmark{font-family:var(--display);font-weight:var(--weight);font-size:clamp(1.1rem,1.7vw,1.4rem);letter-spacing:-.02em;line-height:1.15;max-width:52%}
.headrow nav{margin-left:auto;display:flex;gap:clamp(14px,2.6vw,36px);font-size:.9rem;font-weight:600;flex-shrink:0}
.headrow nav a:hover,.footrow>a:hover{text-decoration:underline;text-underline-offset:.3em}
.eyebrow{font-size:.72rem;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--accent);line-height:1.5}
h1,h2,.footbrand{font-family:var(--display);font-weight:var(--weight)}
h1{font-size:clamp(2.6rem,6vw,5.3rem);line-height:1.03;letter-spacing:-.035em;margin-top:18px}
h1 em{font-style:normal;color:var(--accent)}
h2{font-size:clamp(1.9rem,3.6vw,3.1rem);line-height:1.1;letter-spacing:-.03em;margin-top:12px}
.upper h1,.upper h2,.upper .wordmark,.upper .footbrand{text-transform:uppercase;letter-spacing:.01em}
.long-name .named{font-size:clamp(1.5rem,2.7vw,2.4rem)}
.long-name h1.named{font-size:clamp(1.9rem,4.4vw,3.6rem)}
.intro{font-size:clamp(1.02rem,1.25vw,1.2rem);color:var(--muted);max-width:34rem;margin-top:22px}
.actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:30px}
.action,.ghost{display:inline-flex;align-items:center;gap:14px;padding:13px 22px;border-radius:999px;font-weight:650;font-size:.92rem;line-height:1.4}
.action{background:var(--accent);color:#fff}
.ghost{border:1.5px solid var(--line)}
.hero{padding-block:clamp(36px,6vw,84px)}
.hero-grid{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,.9fr);gap:clamp(28px,5vw,72px);align-items:center}
.hero-copy{min-width:0}
.art{--tint:color-mix(in srgb,var(--soft) 30%,transparent);position:relative;min-height:clamp(290px,36vw,460px);border-radius:26px;overflow:hidden;display:grid;place-items:center;background:var(--pattern),var(--deep)}
.seal{font-family:var(--display);font-weight:var(--weight);font-size:clamp(4rem,9vw,7.4rem);line-height:1;letter-spacing:-.03em;color:var(--soft);padding:.26em .4em;border-radius:22px;background:color-mix(in srgb,var(--deep) 86%,transparent);border:1.5px solid color-mix(in srgb,var(--soft) 45%,transparent)}
.art-tag{position:absolute;left:18px;bottom:16px;padding:6px 12px;border-radius:999px;font-size:.7rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--soft);background:color-mix(in srgb,var(--deep) 84%,transparent)}
.l1 .hero{background:var(--deep);color:var(--paper)}
.l1 .hero .eyebrow,.l1 h1 em{color:var(--soft)}
.l1 .intro{color:color-mix(in srgb,var(--paper) 82%,transparent)}
.l1 .action{background:var(--soft);color:var(--deep)}
.l1 .ghost{border-color:color-mix(in srgb,var(--paper) 38%,transparent)}
.l1 .art{background:var(--pattern);border:1.5px solid color-mix(in srgb,var(--soft) 32%,transparent)}
.l1 .mast{border-bottom:0}
.l2 .hero-grid{grid-template-columns:1fr;gap:clamp(28px,4vw,48px)}
.l2 h1{font-size:clamp(2.9rem,7.6vw,6.6rem);max-width:16ch}
.l2 .art{min-height:clamp(150px,18vw,230px);place-items:center end;padding-right:clamp(20px,5vw,60px)}
.l2 .seal{font-size:clamp(2.8rem,6vw,4.8rem)}
.offer{padding-block:clamp(48px,7vw,96px)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px;margin-top:34px}
.cards li{display:flex;flex-direction:column;gap:10px;min-height:104px;padding:22px 22px 24px;border-radius:18px;border:1px solid var(--line);background:color-mix(in srgb,var(--paper) 45%,#fff)}
.num{font-family:var(--display);font-size:.85rem;font-weight:700;letter-spacing:.08em;color:var(--accent)}
.cards h3{font-size:1.12rem;line-height:1.3;font-weight:650}
.cards p{color:var(--muted);font-size:.93rem}
.steps{background:var(--deep);color:var(--paper);padding-block:clamp(48px,7vw,92px)}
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
.about{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);gap:clamp(24px,5vw,80px);padding-block:clamp(48px,7vw,96px)}
.about>div{min-width:0}
.about-text{font-size:clamp(1.05rem,1.4vw,1.3rem);line-height:1.6}
.facts{display:flex;flex-wrap:wrap;gap:14px 38px;margin-top:28px;padding-top:22px;border-top:1px solid var(--line)}
.facts dt{font-size:.7rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}
.facts dd{margin-top:3px;font-weight:600}
.contact{padding-bottom:clamp(48px,7vw,96px)}
.contact-box{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:24px;align-items:center;padding:clamp(26px,4.5vw,56px);border-radius:26px;background:color-mix(in srgb,var(--accent) 9%,var(--paper));border:1px solid color-mix(in srgb,var(--accent) 24%,var(--line))}
.contact-box>div{min-width:0}
.placeholder{padding:18px 20px;border-radius:16px;border:1.5px dashed color-mix(in srgb,var(--accent) 55%,var(--line));background:color-mix(in srgb,var(--paper) 60%,#fff);color:var(--muted);font-size:.95rem}
footer{background:var(--deep);color:var(--paper)}
.footrow{display:flex;flex-wrap:wrap;gap:18px 28px;align-items:center;justify-content:space-between;padding-block:34px}
.footrow>div{min-width:0}
.footbrand{font-size:1.3rem;line-height:1.2}
.footrow p+p{margin-top:6px;font-size:.85rem;opacity:.82}
.footrow>a{display:flex;gap:10px;align-items:center;font-size:.85rem}
@media(max-width:740px){
.wrap{width:calc(100% - 36px)}
.headrow{min-height:64px}
.headrow nav{font-size:.8rem;gap:14px}
.headrow nav a,.wordmark,.footrow>a{display:flex;align-items:center;min-height:44px}
.headrow nav a:nth-child(2){display:none}
.wordmark{max-width:46%}
.hero-grid,.about,.contact-box{grid-template-columns:1fr}
.art,.l2 .art{min-height:190px;place-items:center}
.l2 .art{padding-right:0}
.seal,.l2 .seal{font-size:3.4rem}
.steps ol{grid-template-columns:1fr}
h1,.l2 h1{font-size:clamp(2.4rem,11vw,3.6rem)}
}
@media(max-width:420px){.headrow nav a:first-child{display:none}.wordmark{max-width:60%}.action,.ghost{padding:12px 18px}}
@media(prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
@media print{.headrow nav,.actions,.footrow>a{display:none}.art,.cards li{break-inside:avoid}body{print-color-adjust:exact}}
`;

export function themedSiteStyles({ palette, display, weight, pattern }: ThemedStyleInput): string {
  const [paper, ink, muted, line, deep, accent, soft] = palette;
  return `
body{--paper:${paper};--ink:${ink};--muted:${muted};--line:${line};--deep:${deep};--accent:${accent};--soft:${soft};--display:${display};--weight:${weight};--pattern:${pattern}}${base}`;
}
