// Standalone CSS shared by the inline preview and downloaded HTML.
// The framed full-width photograph, warm palette and italic title are from
// Björk & Bord; Lilla Ro contributes the split hero and rounded portrait;
// Äng & Vik contributes the forest palette and layered image gradients.
export const quickSiteStyles = `
:root{color-scheme:light;font-family:"Segoe UI",Arial,sans-serif}
*{box-sizing:border-box}
body{--paper:#fbf7ef;--ink:#302b25;--muted:#62594e;--accent:#984b35;--soft:#d8b889;--line:#ded4c6;--deep:#302b25;--display:Georgia,"Times New Roman",serif;margin:0;background:var(--paper);color:var(--ink);font-size:16px;line-height:1.55}
body.barber{--paper:#faf8f4;--ink:#26362e;--muted:#526055;--accent:#486354;--soft:#ddd9c8;--line:#d4dbce;--deep:#26362e}
body.wilderness{--paper:#f7f3ea;--ink:#243028;--muted:#505c53;--accent:#244936;--soft:#e0d2b6;--line:#d9d6c8;--deep:#193826;--display:"Trebuchet MS","Segoe UI",Arial,sans-serif}
a{color:inherit;text-decoration:none}
a:focus-visible{outline:3px solid #3586ab;outline-offset:5px}
a:hover{text-decoration:underline;text-underline-offset:.27em}
.wrap{width:min(calc(100% - 64px),1260px);margin-inline:auto}
h1,h2,h3,p{margin:0}
h1,h2,h3,.intro,.offer li p,.footbrand{overflow-wrap:break-word}
.hero-copy,.offer-copy,.footrow>div{min-width:0}
h1,h2,.wordmark,.footbrand{font-family:var(--display);font-weight:400}
.skip{position:absolute;top:6px;left:10px;z-index:3;padding:.55em 1em;background:var(--paper);color:var(--ink);transform:translateY(-160%)}
.skip:focus{transform:none}
.mast{border-bottom:1px solid var(--line)}
.headrow{min-height:77px;display:flex;align-items:center;gap:18px}
.wordmark,.footbrand{font-size:clamp(1.45rem,2.2vw,2.04rem);letter-spacing:-.062em;line-height:1.08}
.wordmark{max-width:66%;overflow-wrap:break-word}
.cafe .wordmark{color:#81412f}
.barber .wordmark{color:#304a38}
.wilderness .wordmark,.wilderness .footbrand{font-weight:650}
.headrow nav{display:flex;align-items:center;gap:clamp(16px,3vw,46px);margin-left:auto;flex-shrink:0;font-size:.9rem;font-weight:550}
.demo{font-size:.69rem;font-weight:650;letter-spacing:.04em;color:var(--accent);border:1px solid #a8b8a7;padding:3px 9px;border-radius:20px}
.hero{width:min(calc(100% - 44px),1540px);margin:22px auto 0}
.hero-frame{min-height:clamp(535px,49vw,715px);isolation:isolate;position:relative;overflow:hidden;border-radius:22px;display:flex;align-items:flex-end;background:var(--deep);color:#fffaf3}
.hero-media,.hero-media::after,.photo{position:absolute;inset:0;width:100%;height:100%}
.hero-media{z-index:-1}
.photo{object-fit:cover;display:block}
.hero-media::after{content:"";background:linear-gradient(88deg,rgba(32,25,19,.80) 0%,rgba(30,23,18,.56) 34%,rgba(29,24,20,.07) 82%),linear-gradient(0deg,rgba(25,18,15,.35),transparent 65%)}
.hero-copy{max-width:min(800px,79%);padding:clamp(38px,5.6vw,92px)}
.eyebrow{display:flex;align-items:center;gap:12px;font-size:.71rem;font-weight:650;letter-spacing:.17em;text-transform:uppercase;line-height:1.4}
.eyebrow::before{content:"";width:29px;height:1px;background:currentColor;opacity:.8;flex:none}
h1{font-size:clamp(3.6rem,6.7vw,6.75rem);line-height:.99;letter-spacing:-.067em;margin-top:25px;overflow-wrap:break-word}
h1 em{color:var(--soft);font-weight:400}
.intro{font-size:clamp(1rem,1.2vw,1.15rem);line-height:1.64;max-width:455px;margin-top:25px}
.action{display:inline-flex;align-items:center;gap:26px;margin-top:30px;padding:13px 21px;border-radius:30px;background:#fff8e8;color:#302b25;font-weight:650;font-size:.9rem;line-height:1.4}
.action span,.footrow>a span{font-size:1.2em}
.wilderness .hero-frame{align-items:center}
.wilderness .hero-media::after{background:linear-gradient(90deg,rgba(23,59,40,.94),rgba(27,65,43,.68) 44%,rgba(24,63,37,.10) 88%),linear-gradient(0deg,rgba(19,51,35,.38),transparent 55%)}
.wilderness h1{font-weight:600}
.wilderness h1 em{font-style:normal;font-weight:600}
.barber .hero{width:min(calc(100% - 64px),1260px);margin-top:0}
.barber .hero-frame{display:grid;grid-template-columns:1.05fr 1fr;gap:clamp(30px,7vw,110px);align-items:center;overflow:visible;background:transparent;color:var(--ink);padding-block:clamp(40px,5.4vw,82px);border-radius:0}
.barber .hero-media{position:relative;inset:auto;order:2;z-index:0;aspect-ratio:1/.97;height:auto;overflow:hidden;border-radius:48% 48% 13px 13px}
.barber .hero-media::after{display:none}
.barber .hero-media .photo{object-position:center 40%}
.barber .hero-copy{max-width:none;padding:0}
.barber h1{font-size:clamp(3.5rem,6.3vw,6.55rem)}
.barber h1 em,.barber .eyebrow{color:var(--accent)}
.barber .intro{color:var(--muted)}
.barber .action{background:var(--accent);color:white}
.offer{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:clamp(32px,7vw,115px);align-items:center;margin-block:clamp(60px,7.5vw,112px)}
.offer-photo{position:relative;align-self:stretch;min-height:410px;margin:0;border-radius:15px;overflow:hidden;background:var(--line)}
.offer-copy .eyebrow{color:var(--accent)}
h2{font-size:clamp(2.4rem,4.4vw,4.4rem);line-height:1.08;letter-spacing:-.06em;margin:16px 0 27px}
.offer ul{list-style:none;padding:0;margin:0;border-top:1px solid var(--line)}
.offer li{padding:15px 0;border-bottom:1px solid var(--line)}
.offer h3{font-weight:600;font-size:1.04rem;line-height:1.4}
.offer li p{margin-top:4px;color:var(--muted);font-size:.93rem;line-height:1.5}
.barber .offer{border-top:1px solid var(--line);padding-top:clamp(42px,6vw,82px);margin-top:6px}
.barber .offer-photo{order:2;border-radius:10px}
.wilderness .offer-photo{border-radius:18px}
.wilderness h2{font-weight:550}
footer{background:var(--deep);color:var(--paper)}
.footrow{display:flex;gap:25px;align-items:center;justify-content:space-between;min-height:145px;padding-block:32px}
.footrow p+p{margin-top:9px;font-size:.85rem;opacity:.82}
.footrow>a{font-size:.85rem;display:flex;gap:10px;align-items:center}
@media(max-width:740px){
.wrap,.barber .hero{width:calc(100% - 36px)}
.headrow{min-height:66px;gap:8px}
.headrow nav{font-size:.78rem;gap:14px}
.headrow nav a,.wordmark,.footrow>a{display:flex;align-items:center;min-height:44px}
.wordmark{max-width:58%;font-size:1.45rem}
.hero{width:calc(100% - 20px);margin-top:10px}
.hero-frame{min-height:clamp(510px,120vw,630px);border-radius:15px}
.hero-copy{max-width:100%;padding:44px 23px 35px}
.hero-media .photo{object-position:60% center}
.hero-media::after{background:linear-gradient(0deg,rgba(31,23,18,.90),rgba(33,24,18,.68) 49%,rgba(29,22,16,.15) 100%)}
.eyebrow{font-size:.66rem}
h1,.barber h1{font-size:clamp(3.02rem,11vw,4.45rem)}
h1{margin-top:19px}
.intro{font-size:1rem;margin-top:19px}
.action{margin-top:24px;padding:12px 19px}
.barber .hero-frame{grid-template-columns:1fr;gap:30px;padding:35px 0 0}
.barber .hero-media{aspect-ratio:1.35;height:auto;max-height:410px;border-radius:48% 48% 9px 9px}
.barber .intro{max-width:32rem}
.wilderness .hero-frame{align-items:flex-end}
.wilderness .hero-media::after{background:linear-gradient(0deg,rgba(19,54,34,.96),rgba(23,59,39,.72) 56%,rgba(17,45,30,.20))}
.offer{grid-template-columns:1fr;gap:27px;margin-block:48px}
.offer-copy{order:0}
.offer-photo,.barber .offer-photo{order:1;min-height:0;aspect-ratio:1.5}
.barber .offer{padding-top:36px;margin-top:32px}
h2{margin:13px 0 21px}
.footrow{min-height:121px}
.demo{font-size:.59rem;padding:2px 6px}
}
@media(max-width:505px){.headrow nav a:last-child{display:none}.wilderness .wordmark{max-width:54%}.action{gap:16px}}
@media(max-width:365px){.headrow nav{gap:4px}.headrow .wordmark{font-size:1.25rem}.wilderness .headrow{flex-wrap:wrap}.wordmark{max-width:60%}}
@media(prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
@media print{.hero{width:100%}.headrow nav,.action,.footrow>a{display:none}.hero-frame,.offer-photo{break-inside:avoid}body{print-color-adjust:exact}}
`;
