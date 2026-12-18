// Standalone Pacific entrance. Visitors have no access to the CRM bundle before sign-in.
export function gate(message = '') {
  const notice = String(message).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>Demo sign in · Execution Managment</title>
  <link rel="icon" href="/mark.png">
  <style>
    *{box-sizing:border-box}
    body,h1,h2,p{margin:0}
    body{background:#fbf6ed;color:#30281f;font:14px/1.5 Arial,sans-serif}
    main{display:grid;grid-template-columns:1fr 1fr;min-height:100vh;min-height:100dvh}
    .poster{display:grid;place-items:center;position:relative;color:white;background:linear-gradient(180deg,#15142133,#10091e44),url(/coast.webp) 50% 62% / cover}
    .poster img{position:absolute;left:38px;top:36px;width:165px;height:auto}
    h1{font:normal clamp(55px,6.7vw,135px)/.95 Georgia,serif;letter-spacing:-.055em}
    em{color:#f4d59e}
    section{display:grid;place-items:center;padding:75px 8% 50px;min-width:0}
    .entry{width:min(430px,100%);min-width:0}
    .kicker{font:500 11px/1.3 monospace;text-transform:uppercase;letter-spacing:1.4px;color:#88542f}
    h2{font:normal 43px/1.05 Georgia,serif;letter-spacing:-1.7px;margin:18px 0 12px}
    p{color:#6b6051}
    form{display:grid;gap:17px;margin:27px 0 18px}
    label{display:grid;gap:7px;min-width:0;font-size:13px;font-weight:600}
    input{width:100%;min-width:0;padding:10px 12px;font:normal 16px/1.45 Arial,sans-serif;background:#fffdf9;border:1px solid #978875;border-radius:8px;color:inherit}
    button,a{display:flex;align-items:center;gap:8px;font-weight:600}
    button{cursor:pointer;justify-content:center;min-height:48px;background:#34291f;color:#fffaf3;font-size:15px;border:none;border-radius:100px}
    button:hover{background:#53402f}
    :focus-visible{outline:2px solid #88542f;outline-offset:3px}
    [role="alert"]{padding:10px 12px;background:#f9e7df;color:#913b31;border-radius:8px;overflow-wrap:anywhere}
    .note{font-size:13px;line-height:1.75;text-wrap:balance}
    a{color:inherit;margin-top:30px;border-top:1px solid #e2d9cb;padding:20px 0;text-decoration:none}
    a:hover{text-decoration:underline;text-underline-offset:3px}
    @media(max-width:780px){
      main{display:block}
      .poster{height:160px;background-position:50% 67%}
      .poster img{width:100px;top:15px;left:20px}
      h1{font-size:39px;margin-top:36px}
      section{padding:33px 20px}
      h2{font-size:35px}
    }
  </style>
</head>
<body>
  <main>
    <header class="poster">
      <img src="/lockup.png" alt="Execution Associates" width="1074" height="332">
      <h1>Execution<br><em>Managment</em></h1>
    </header>
    <section aria-labelledby="title">
      <div class="entry">
        <span class="kicker">Guest access</span>
        <h2 id="title">Explore the demo</h2>
        <p>Enter the demo password to open your own sample workspace.</p>
        <form method="post" action="/demo/login">
          <label>Demo password
            <input type="password" name="password" autocomplete="current-password" required${notice ? ' aria-describedby="notice" aria-invalid="true"' : ''}>
          </label>
          ${notice ? '<div id="notice" role="alert">' + notice + '</div>' : ''}
          <button type="submit">Sign in <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14m-7-7 7 7-7 7"/></svg></button>
        </form>
        <p class="note">Synthetic data · Isolated workspace · Expires in 8 hours</p>
        <a href="https://execution.associates/crm/"><span aria-hidden="true">←</span> Back to the CRM guide</a>
      </div>
    </section>
  </main>
</body>
</html>`
}
