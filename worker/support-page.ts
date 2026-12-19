import { newToken } from './http'

const voiceControls = `
 <div id="voice" hidden>
   <small id="voice-notice">Your browser may send audio or reply text to its speech service. Review dictated text before sending.</small>
   <div class="voice-actions">
     <button type="button" id="dictate" aria-describedby="voice-notice" hidden>Tap to speak</button>
     <button type="button" id="speak" aria-describedby="voice-notice" hidden disabled>Read last reply</button>
     <button type="button" id="stop-voice" hidden>Stop</button>
   </div>
   <small id="voice-status" role="status"></small>
 </div>`

// Keep browser speech separate from the chat transport. Only a submitted text
// message enters support history. Ignore late events from canceled sessions.
const voiceScript = `
 function setupVoice(){
   const Recognizer=window.isSecureContext&&(window.SpeechRecognition||window.webkitSpeechRecognition)
   const synth=window.speechSynthesis
   const canRead=!!(synth&&window.SpeechSynthesisUtterance)
   const dictate=get('#dictate'),speak=get('#speak'),stop=get('#stop-voice'),info=get('#voice-status')
   let listener=null,reading=null,reply='',timeout
   function refresh(note){
     dictate.hidden=!Recognizer||!!listener||!!reading
     speak.hidden=!canRead||!!listener||!!reading
     speak.disabled=!reply
     stop.hidden=!listener&&!reading
     if(note!==undefined)info.textContent=note
   }
   function reset(note=''){
     const mic=listener,voice=reading
     listener=null
     reading=null
     clearTimeout(timeout)
     refresh(note)
     if(mic)try{mic.abort()}catch{}
     if(voice)try{synth.cancel()}catch{}
   }
   dictate.onclick=()=>{
     if(listener||reading||sending)return
     try{
       const mic=new Recognizer()
       listener=mic
       mic.lang=navigator.language||'en-US'
       mic.continuous=false
       mic.interimResults=false
       mic.onresult=e=>{
         if(listener!==mic)return
         const words=e.results[e.resultIndex]?.[0]?.transcript?.trim()
         if(!words)return reset('No speech detected. Try again or type your message.')
         const text=[input.value.trimEnd(),words].filter(Boolean).join(' ')
         if(text.length>input.maxLength)return reset('That would exceed the message limit. Try a shorter phrase.')
         input.value=text
         reset('Review or edit your message, then select Send.')
         input.focus()
       }
       mic.onerror=e=>{
         if(listener===mic)reset(e.error==='not-allowed'?'Microphone access denied. You can still type.':'Speech unavailable. Try again or type your message.')
       }
       mic.onend=()=>{if(listener===mic)reset('Listening ended. Try again or type your message.')}
       stop.textContent='Cancel dictation'
       refresh('Listening…')
       timeout=setTimeout(()=>{if(listener===mic)reset('Listening timed out. Try again or type your message.')},30000)
       mic.start()
     }catch{reset('Speech unavailable. You can still type.')}
   }
   speak.onclick=()=>{
     if(listener||reading||!reply)return
     try{
       const voice=new SpeechSynthesisUtterance(reply)
       reading=voice
       voice.onend=()=>{if(reading===voice){reading=null;refresh('')}}
       voice.onerror=()=>{if(reading===voice)reset('Read aloud unavailable.')}
       stop.textContent='Stop reading'
       refresh('Reading the latest reply…')
       synth.speak(voice)
     }catch{reset('Read aloud unavailable.')}
   }
   stop.onclick=()=>reset(listener?'Dictation canceled.':'')
   get('#clear').addEventListener('click',()=>reset())
   window.addEventListener('pagehide',()=>reset())
   document.addEventListener('visibilitychange',()=>{if(document.hidden)reset()})
   form.addEventListener('submit',()=>reset())
   get('#voice').hidden=!Recognizer&&!canRead
   refresh('')
   return list=>{
     reply=list.slice().reverse().find(m=>m.role==='assistant'||m.role==='agent')?.text||''
     refresh()
   }
 }
 let updateVoice=()=>{}
 try{updateVoice=setupVoice()}catch{get('#voice').hidden=true}
`

// No third-party code or tracking. Conversation credentials stay in this browser tab.
export function chatPage(name: string, voice = false) {
  const nonce = newToken()
  const safe = name.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>${safe} · Support</title><style>
 ${voice ? '#voice{font-size:.9rem}.voice-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}.voice-actions button{background:#efefea;padding:10px 12px}#voice-status{display:block}#voice-status:empty{display:none}main section{min-height:5rem}' : ''}
 *{box-sizing:border-box}body{margin:0;background:#efefea;color:#21221d;font:16px/1.5 system-ui}main{margin:auto;max-width:620px;display:flex;flex-direction:column;height:100dvh;background:white;padding:clamp(16px,4vw,32px);gap:14px}header,form{display:flex;gap:10px;align-items:center}h1{font:normal 2rem Georgia;margin:0;flex:1;overflow-wrap:anywhere}small{color:#64655d}section{overflow:auto;flex:1;border-block:1px solid #deded8;padding:1rem 0}p{white-space:pre-wrap;overflow-wrap:anywhere;width:fit-content;max-width:85%;border-radius:16px 16px 16px 3px;padding:.7em 1em;background:#efefea;margin:.6rem 0}.user{margin-left:auto;background:#22231d;color:white;border-radius:16px 16px 3px 16px}b{display:block;font-size:12px}button,input{font:inherit;padding:12px;border-radius:12px;border:1px solid #aaa}input{min-width:0;flex:1}button{cursor:pointer;border:none;background:#ed5026;color:#19130e;font-weight:650}header button{background:#efefea;font-size:.8rem}button:disabled{opacity:.6}</style></head>
 <body><main><header><h1>${safe}</h1><button id="clear">New chat</button></header>
 <small>Replies may be AI-assisted. Type “human” to reach the team. Please leave out passwords, payment details and sensitive information.</small>
 <section aria-live="polite" aria-label="Conversation"></section><small role="status">How can we help?</small>
 ${voice ? voiceControls : ''}
 <form><input required autocomplete="off" aria-label="Message" placeholder="Write a message…" maxlength="1800"><button>Send</button></form></main>
 <script nonce="${nonce}">
 const get=s=>document.querySelector(s),log=get('section'),form=get('form'),input=get('input'),statusLine=get('[role=status]')
 function fresh(){return Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('')}
 const key='support-token',token=sessionStorage.getItem(key)||fresh()
 sessionStorage.setItem(key,token)
 let last='',sending=false,seq=0,active=false,pending={}
 ${voice ? voiceScript : ''}
 get('#clear').onclick=()=>{sessionStorage.removeItem(key);location.reload()}
 async function sync(text){
 const n=++seq
 try{
 if(text&&pending.text!==text)pending={text,nonce:fresh()}
 const r=await fetch('/support/chat',{method:'POST',credentials:'omit',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,...(text?pending:{})})})
 const data=await r.json()
 if(n!==seq)return
 if(!r.ok){statusLine.textContent=data.error||'Chat unavailable.';return}
 if(text){pending={};if(input.value.trim()===text)input.value=''}
 const list=data.messages
 ${voice ? 'updateVoice(list)' : ''}
 active=list.length>0
 const state=JSON.stringify(list)
 if(last!==state){
 last=state;log.replaceChildren()
 for(const m of list){const p=document.createElement('p'),label=document.createElement('b')
 label.textContent=m.role==='user'?'You':m.role==='assistant'?'AI assistant':'Team'
 p.className=m.role;p.append(label,document.createTextNode(m.text));log.append(p)}
 log.scrollTop=log.scrollHeight
 }
 statusLine.textContent=data.paused?'The team is handling this chat.':list.at(-1)?.role==='user'?'Message received. Replies may take a few minutes.':'How can we help?'
 }catch{statusLine.textContent='Connection interrupted. Try again.'}
 }
 form.onsubmit=async e=>{e.preventDefault();const text=input.value.trim();if(sending||!text)return;sending=true;form.querySelector('button').disabled=true;await sync(text);sending=false;form.querySelector('button').disabled=false}
 sync();setInterval(()=>{if(!document.hidden&&active&&!sending)sync()},6000)
 </script></body></html>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-" +
          nonce +
          "'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff',
      },
    },
  )
}
