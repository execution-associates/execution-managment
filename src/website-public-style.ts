export const websiteStyles = `
  :root {
    color-scheme: light;
    --background: #fcfaf5;
    --surface: #f3ece0;
    --ink: #2b211e;
    --soft: #6d5349;
    --line: #d7c8bb;
    --hero: #332320;
    --hero-ink: #fff7eb;
    --accent: #ffad93;
    --accent-ink: #381e18;
    --display: Georgia, serif;
    --heading-weight: 400;
    --radius: .35rem;
    --wrap: 75rem;
    background: var(--background);
    color: var(--ink);
    font-family: system-ui, sans-serif;
    font-size: 16px;
    line-height: 1.6;
  }
  :root[data-template="local"] {
    --background: #fbfaf2;
    --surface: #eeefdf;
    --ink: #213328;
    --soft: #5a6352;
    --line: #c7cdb6;
    --hero: #2e4636;
    --hero-ink: #fbfbeb;
    --accent: #e9e6ad;
    --accent-ink: #293628;
    --radius: 1rem;
  }
  :root[data-template="professional"] {
    --background: #fafcfe;
    --surface: #edf2f7;
    --ink: #172539;
    --soft: #465b73;
    --line: #ccd6e1;
    --hero: #142743;
    --hero-ink: #f4f9ff;
    --accent: #a9d4fb;
    --accent-ink: #102943;
    --display: system-ui, sans-serif;
    --heading-weight: 650;
    --radius: .6rem;
  }
  * { box-sizing: border-box; }
  body { margin: 0; overflow-wrap: anywhere; }
  h1, h2, h3, p { margin: 0; }
  a { color: inherit; }
  a:focus-visible, button:focus-visible, input:focus-visible, textarea:focus-visible {
    outline: .18rem solid currentColor;
    outline-offset: .2rem;
  }
  .wrap { width: min(var(--wrap), 100% - clamp(2rem, 8vw, 8rem)); margin-inline: auto; }
  .masthead { border-bottom: 1px solid var(--line); }
  .nav, .footer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: .65rem 1.6rem;
    padding-block: 1.15rem;
  }
  .nav nav { display: flex; gap: .45rem 1.3rem; flex-wrap: wrap; font-size: .875rem; }
  .nav a, .footer a { text-decoration: none; }
  .nav a:hover, .footer a:hover { text-decoration: underline; text-underline-offset: .25em; }
  .brand, .footer a:first-child { font-weight: 700; letter-spacing: -.035em; }
  .hero {
    position: relative;
    overflow: hidden;
    background: var(--hero);
    color: var(--hero-ink);
    isolation: isolate;
  }
  .hero::before, .hero::after {
    content: "";
    position: absolute;
    z-index: -1;
    width: clamp(17rem, 60vw, 58rem);
    aspect-ratio: 1;
    right: -16%;
    top: -45%;
    border: 1px solid var(--accent);
    border-radius: 50%;
    box-shadow: 0 0 0 1.75rem var(--hero), 0 0 0 calc(1.75rem + 1px) var(--accent),
      0 0 0 3.5rem var(--hero), 0 0 0 calc(3.5rem + 1px) var(--accent);
    opacity: .18;
  }
  .hero::after { top: auto; right: -24%; bottom: -110%; opacity: .10; }
  [data-template="professional"] .hero::before,
  [data-template="professional"] .hero::after { border-radius: 1rem; transform: rotate(-22deg); }
  .hero-inner { padding-block: clamp(3.5rem, 10vw, 8rem); }
  .hero-copy { max-width: 57rem; }
  .location {
    margin-bottom: 1.25rem;
    color: var(--accent);
    font-size: .86rem;
    font-weight: 650;
    letter-spacing: .07em;
  }
  h1, h2 { font-family: var(--display); font-weight: var(--heading-weight); letter-spacing: -.05em; }
  h1 { font-size: clamp(2.8rem, 8vw, 6.8rem); line-height: .99; text-wrap: balance; }
  h2 { font-size: clamp(2rem, 4.8vw, 3.9rem); line-height: 1.08; }
  h3 { font-size: clamp(1rem, 3vw, 1.4rem); line-height: 1.2; letter-spacing: -.035em; }
  .intro { max-width: 37rem; margin-top: 1.35rem; font-size: clamp(1rem, 2vw, 1.2rem); }
  .button {
    min-height: 2.9rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: .75rem;
    padding: .65rem 1.1rem;
    border: 0;
    border-radius: var(--radius);
    background: var(--hero);
    color: var(--hero-ink);
    font: inherit;
    font-weight: 650;
    line-height: 1.3;
    text-decoration: none;
    cursor: pointer;
  }
  .button:hover { text-decoration: underline; text-underline-offset: .2em; }
  .hero .button { margin-top: 1.7rem; background: var(--accent); color: var(--accent-ink); }
  .hero .button:focus-visible { outline-color: var(--accent); }
  .section { padding-block: clamp(2.65rem, 7vw, 6.2rem); }
  .services {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
    gap: 1rem;
    margin-top: 1.35rem;
  }
  .services article {
    padding: 1.2rem;
    border: 1px solid var(--line);
    border-radius: var(--radius);
  }
  .services p { margin-top: .6rem; color: var(--soft); }
  .about { background: var(--surface); }
  .about-inner, .contact-inner { display: grid; grid-template-columns: 1fr 1.55fr; gap: 1.5rem 4rem; }
  .about p { white-space: pre-line; }
  .contact { border-top: 1px solid var(--line); }
  .contact h2 + p { margin-top: .7rem; color: var(--soft); }
  .contact-form, fieldset { display: grid; justify-items: start; gap: 1rem; min-width: 0; }
  fieldset { width: 100%; border: 0; padding: 0; margin: 0; }
  fieldset p { color: var(--soft); font-size: .9rem; }
  legend { padding: 0; margin-bottom: .45rem; font-weight: 650; }
  label { display: grid; gap: .2rem; width: 100%; font-weight: 650; }
  label span, legend span { font-weight: 400; color: var(--soft); }
  label span { display: inline; }
  .paired { display: grid; grid-template-columns: 1fr 1fr; gap: .75rem; width: 100%; }
  input, textarea {
    width: 100%;
    min-width: 0;
    min-height: 2.75rem;
    padding: .45rem .65rem;
    font: inherit;
    font-weight: 400;
    color: var(--ink);
    background: var(--background);
    border: 1px solid var(--line);
    border-radius: var(--radius);
  }
  textarea { resize: vertical; }
  .privacy { color: var(--soft); font-size: .85rem; }
  .notice { width: 100%; background: var(--surface); border-radius: var(--radius); padding: .7rem .9rem; }
  .notice.error { color: #8a222a; }
  .footer { border-top: 1px solid var(--line); font-size: .875rem; }
  @media (max-width: 42rem) {
    .about-inner, .contact-inner { grid-template-columns: 1fr; }
  }
  @media (max-width: 25rem) {
    .paired { grid-template-columns: 1fr; }
  }
`
