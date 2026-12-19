// Keep this page independent of the signed-in app and its data.
const sections = {
  Overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  Inbox: 'M3 13l3-9h12l3 9v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z M3 13h5l2 3h4l2-3h5',
  Pipeline: 'M3 4h4v16H3z M10 4h4v10h-4z M17 4h4v13h-4z',
}
export const demoSection = (value) => (Object.hasOwn(sections, value) ? value : 'Overview')

function icon(path, size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`
}

export function gate(message = '', selected = 'Overview') {
  const notice = String(message).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const choices = Object.entries(sections)
    .map(
      ([name, path]) => `
    <label class="choice"><input type="radio" name="section" value="${name}"${name === demoSection(selected) ? ' checked' : ''}>
      <span>${icon(path, 21)}${name}</span>
    </label>`,
    )
    .join('')
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>Harborlight demo · Execution Managment</title>
  <link rel="icon" href="/mark.png">
  <link rel="preload" as="image" href="/coast.webp">
  <style>
    @font-face{font-family:Geist;src:url('/geist-latin-wght-normal.woff2');font-weight:100 900;font-display:swap}
    @font-face{font-family:Newsreader;src:url('/newsreader-latin-wght-normal.woff2');font-weight:200 800;font-display:swap}
    @font-face{font-family:Newsreader;src:url('/newsreader-latin-wght-italic.woff2');font-weight:200 800;font-style:italic;font-display:swap}
    *{box-sizing:border-box}
    body,h1,h2,p,dl,dd,fieldset,legend{margin:0;padding:0}
    body{color:#fffaf4;background:#180f27;font:16px/1.5 Geist,Arial,sans-serif;-webkit-font-smoothing:antialiased}
    body::before{content:"";position:fixed;inset:0;background:linear-gradient(180deg,#160d2aa6,transparent 40%,#180c24b8),linear-gradient(90deg,#140a25a8,#19082520 72%),url('/coast.webp') center 60%/cover;z-index:-1}
    .scene{width:min(86%,1340px);margin:auto;min-height:100vh;min-height:100svh;display:flex;flex-direction:column}
    header,header div,a,button,.eyebrow,.note{display:flex;align-items:center}
    header{justify-content:space-between;padding:clamp(20px,3.5vh,40px) 0;border-bottom:1px solid #ffffff42}
    header img{width:164px;height:auto;display:block}
    header span{margin-left:26px;padding-left:26px;border-left:1px solid #ffffff54;letter-spacing:-.02em;font-weight:500}
    a{color:inherit;gap:9px;font-size:14px;font-weight:500;text-decoration:none;padding:10px 0}
    a:hover{text-decoration:underline;text-underline-offset:4px}
    main{flex:1;display:grid;grid-template-columns:1fr min(43%,460px);align-items:center;gap:5%;padding:clamp(42px,7vh,90px) 0 clamp(48px,11vh,125px)}
    .eyebrow{gap:12px;font:600 12px/1.4 ui-monospace,monospace;text-transform:uppercase;letter-spacing:.13em;color:#ffdaa8}
    .eyebrow::before{content:"";width:34px;height:1px;background:currentColor}
    .eyebrow .mobile{display:none}
    h1,h2,dd{font:430 1em/1 Newsreader,Georgia,serif;letter-spacing:-.045em}
    h1{font-size:clamp(64px,7.65vw,124px);line-height:1.02;margin:26px 0 14px}
    h1 em{font-weight:400;color:#ffda9f}
    .story>p{font-size:clamp(16px,1.38vw,20px);max-width:43ch;line-height:1.55;text-wrap:pretty;text-shadow:0 1px 8px #12091d9c}
    dl{display:flex;gap:clamp(22px,3vw,54px);margin-top:40px}
    dl div{display:flex;flex-direction:column-reverse;gap:4px}
    dl div+div{border-left:1px solid #ffffff58;padding-left:clamp(22px,3vw,54px)}
    dt{font-size:14px;color:#fff0e2}
    dd{font-size:39px;line-height:.88}
    .panel{background:#fffaf1;color:#32271f;padding:clamp(28px,3vw,44px);border-radius:24px;box-shadow:0 24px 90px #170a2452,0 2px 4px #18092333}
    h2{font-size:clamp(36px,3.3vw,48px);margin-bottom:8px}
    .panel p{font-size:15px;color:#66574d;line-height:1.55}
    form{margin:25px 0 21px;display:grid;gap:20px}
    fieldset{border:none;min-width:0;display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
    legend,.password{font-size:14px;font-weight:570}
    legend{margin-bottom:9px}
    .choice{position:relative;cursor:pointer}
    .choice input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
    .choice span{display:flex;align-items:center;justify-content:center;gap:7px;flex-direction:column;padding:12px 2px;border:1px solid #dacdbd;border-radius:12px;font-size:13px;font-weight:500;background:#fffdf9}
    .choice:hover span{border-color:#a26034}
    .choice input:checked+span{border-color:#965024;box-shadow:inset 0 0 0 1px #965024;color:#763e1a;background:#fce9d4}
    .password div{position:relative;margin-top:8px}
    .password svg{position:absolute;top:50%;left:15px;transform:translateY(-50%);color:#705e50;pointer-events:none}
    input[type=password]{width:100%;font:400 16px/1.4 Geist,Arial,sans-serif;color:inherit;padding:13px 12px 13px 44px;border:1px solid #bba996;border-radius:11px;background:#fffefb}
    input::placeholder{color:#776a61}
    button{font:550 16px/1.4 Geist,Arial,sans-serif;cursor:pointer;border:none;border-radius:100px;background:#33251f;color:#fffaf1;min-height:52px;gap:13px;justify-content:center}
    button:hover{background:#57392a}
    .choice input:focus-visible+span,input[type=password]:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid #ac663a;outline-offset:3px}
    a:focus-visible{outline-color:white}
    [role=alert]{padding:9px 12px;font-size:14px;background:#f9e7df;color:#872e24;border-radius:8px}
    .panel .note{font-size:13px;gap:10px;border-top:1px solid #e5d9ca;padding-top:17px}
    .note svg{flex-shrink:0;color:#915122}
    @media(max-width:960px){.scene{width:91%}main{grid-template-columns:1fr 365px;gap:4%}h1{font-size:7.6vw}.panel{padding:25px}header img{width:138px}}
    @media(min-width:761px) and (max-height:800px){
      header{padding:17px 0}header img{width:138px}
      main{padding:22px 0 35px}.panel{padding:28px 32px}dl{margin-top:30px}
      h1{font-size:min(7.6vw,98px)}
    }
    @media(max-width:760px){
      .scene{max-width:510px;width:calc(100% - 36px)}
      header{padding:18px 0}header img{width:120px}header span{display:none}a{font-size:13px}
      main{display:flex;align-items:stretch;flex-direction:column;justify-content:center;gap:24px;padding:28px 0}
      .eyebrow{font-size:10px;letter-spacing:.1em}.eyebrow::before{width:20px}
      .eyebrow .mobile{display:inline}.eyebrow .desktop{display:none}
      h1{font-size:clamp(50px,14vw,72px);margin:16px 0 10px}
      .story>p{font-size:15px;line-height:1.45}
      dl{display:none}
      .panel{border-radius:19px;padding:24px}h2{font-size:clamp(30px,8.6vw,36px)}
      .panel p{font-size:14px}form{gap:16px;margin:17px 0}
      .choice span{font-size:12px;padding:9px 1px;gap:4px}
      .panel .note{padding-top:13px;font-size:12px}
      input[type=password]{padding-block:11px}
    }
    @media(max-width:760px) and (max-height:790px){
      header{padding:10px 0}main{padding:12px 0;gap:18px}.panel{padding:19px}.story>p{display:none}h1{margin-bottom:0}
      form{margin:13px 0;gap:12px}.panel .note{padding-top:10px}
    }
    @media(max-width:760px) and (max-height:665px){
      .story h1{font-size:clamp(26px,8vw,40px);margin:8px 0 0}.story br{display:none}
      main{gap:12px;padding:12px 0}header{padding:8px 0}.panel{padding:16px}
      h2{font-size:28px}.choice span{padding:6px 1px}.panel p{font-size:13px}button{min-height:45px}
    }
  </style>
</head>
<body>
  <div class="scene">
    <header>
      <div><img src="/lockup.png" alt="Execution Associates" width="1074" height="332"><span>Execution Managment</span></div>
      <a href="https://execution.associates/crm/#tour">Product tour ${icon('M6 18 18 6M6 6h12v12', 17)}</a>
    </header>
    <main>
      <div class="story">
        <div class="eyebrow"><span class="desktop">Interactive demo</span><span class="mobile">Execution Managment · Demo</span></div>
        <h1>A day at <br><em>Harborlight.</em></h1>
        <p>You’re running Harborlight Events Co. Follow up on a client inquiry, move a deal forward or help the team plan the holiday gala.</p>
        <dl aria-label="Inside the sample company">
          <div><dt>Contacts</dt><dd>24</dd></div>
          <div><dt>Deals</dt><dd>18</dd></div>
          <div><dt>Projects</dt><dd>4</dd></div>
        </dl>
      </div>
      <section class="panel" aria-labelledby="title">
        <h2 id="title">Try the workspace</h2>
        <p>Sign in to your own copy of the sample company. Use fictional details only.</p>
        <form method="post" action="/demo/login">
          <fieldset><legend>Where would you like to start?</legend>${choices}</fieldset>
          <div class="password">
            <label for="password">Demo password</label>
            <div>${icon('M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM8 10V7a4 4 0 1 1 8 0v3', 18)}
              <input id="password" type="password" name="password" autocomplete="current-password" placeholder="Enter demo password" required${notice ? ' aria-describedby="notice" aria-invalid="true"' : ''}>
            </div>
          </div>
          ${notice ? '<div id="notice" role="alert">' + notice + '</div>' : ''}
          <button type="submit">Open demo ${icon('M5 12h14m-7-7 7 7-7 7', 19)}</button>
        </form>
        <p class="note">${icon('M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2', 18)}8-hour session · Outbound messages off</p>
      </section>
    </main>
  </div>
</body>
</html>`
}
