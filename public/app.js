import {initializeApp} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {getAuth,onAuthStateChanged,signInWithPopup,signOut,GoogleAuthProvider,GithubAuthProvider,OAuthProvider,createUserWithEmailAndPassword,signInWithEmailAndPassword,sendPasswordResetEmail,sendEmailVerification,connectAuthEmulator} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {getFirestore,doc,getDoc,getDocs,setDoc,deleteDoc,collection,query,where,writeBatch,serverTimestamp,Bytes,connectFirestoreEmulator} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore-lite.js";
import {firebaseConfig,signInWith} from "./config.js";

const app=initializeApp(firebaseConfig),auth=getAuth(app),db=getFirestore(app);
// npm run dev uses the local emulators, never the real database
if(firebaseConfig.emulators){connectAuthEmulator(auth,"http://127.0.0.1:9099",{disableWarnings:true});connectFirestoreEmulator(db,"127.0.0.1",8085)}

const $=id=>document.getElementById(id),enc=new TextEncoder(),dec=new TextDecoder();
const PART=700000,MAXPICS=6,ROUNDS=600000;
let user=null,pics=[],busy=false,current="",run=null,seen=0,admin=false,helperOn=false;

// ---------- encryption: the key needs both the PIN and the random code in the link
const b64=u=>{let s="";for(let i=0;i<u.length;i+=32768)s+=String.fromCharCode(...u.subarray(i,i+32768));return btoa(s)};
const un64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const newCode=()=>{let s="";while(s.length<26){const n=crypto.getRandomValues(new Uint8Array(1))[0];if(n<252)s+="abcdefghijklmnopqrstuvwxyz0123456789"[n%36]}return s};
const idOf=async code=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode("letter:"+code)))].slice(0,16).map(b=>b.toString(16).padStart(2,"0")).join("");
async function keyOf(pin,code,salt,keep=false){
  const k=await crypto.subtle.importKey("raw",enc.encode(code+":"+pin.normalize("NFKC")),"PBKDF2",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"PBKDF2",hash:"SHA-256",salt,iterations:ROUNDS},k,{name:"AES-GCM",length:256},keep,["encrypt","decrypt"]);
}
// packed letter = 4-byte length, JSON, then the photo bytes
function pack(o,photos){
  const j=enc.encode(JSON.stringify({...o,sizes:photos.map(p=>p.length)}));
  const out=new Uint8Array(4+j.length+photos.reduce((a,p)=>a+p.length,0));
  new DataView(out.buffer).setUint32(0,j.length);out.set(j,4);
  let at=4+j.length;for(const p of photos){out.set(p,at);at+=p.length}return out;
}
function unpack(u){
  const n=new DataView(u.buffer).getUint32(0),o=JSON.parse(dec.decode(u.subarray(4,4+n)));
  let at=4+n;o.photos=o.sizes.map(s=>u.slice(at,at+=s));return o;
}
async function retry(f){try{return await f()}catch(e){if(e?.code!=="unavailable")throw e;await new Promise(r=>setTimeout(r,600+Math.random()*600));return f()}}

// ---------- views
function show(id){for(const s of["wait","write","read","info"])$(s).hidden=s!==id;$("saved").hidden=id!=="write";const h=id==="write"&&helperOn;$("helper").hidden=!h;document.body.classList.toggle("helped",h)}
function info(h,p){$("ih").textContent=h;$("ip").textContent=p;show("info")}
function route(){
  run?.abort();
  const m=/^#letter-([a-z0-9]{26})$/.exec(location.hash);
  current=m?m[1]:"";
  seen++;clearLetter();
  if(m)return show("read");
  if(location.hash.startsWith("#letter-"))return info("This link looks incomplete","Ask the person who sent it to copy the whole link again.");
  show("write");
}

// ---------- photos
async function shrink(file){
  const url=URL.createObjectURL(file);
  try{
    const im=new Image();im.src=url;await im.decode();
    const k=Math.min(1,1400/Math.max(im.naturalWidth,im.naturalHeight)),c=document.createElement("canvas");
    c.width=Math.max(1,Math.round(im.naturalWidth*k));c.height=Math.max(1,Math.round(im.naturalHeight*k));
    const x=c.getContext("2d");x.fillStyle="#fff";x.fillRect(0,0,c.width,c.height);x.drawImage(im,0,0,c.width,c.height);
    const b=await new Promise(r=>c.toBlob(r,"image/jpeg",.8));
    return new Uint8Array(await b.arrayBuffer());
  }finally{URL.revokeObjectURL(url)}
}
const picture=(u,alt)=>{const i=new Image();i.src=URL.createObjectURL(new Blob([u],{type:"image/jpeg"}));i.alt=alt;return i};
function drawPics(){
  for(const i of $("pics").querySelectorAll("img"))URL.revokeObjectURL(i.src);
  $("pics").replaceChildren(...pics.map((u,n)=>{
    const f=document.createElement("figure"),b=document.createElement("button");
    b.type="button";b.textContent="Remove";b.setAttribute("aria-label","Remove photo "+(n+1));
    b.onclick=()=>{if(!busy){pics=pics.filter(p=>p!==u);drawPics()}};
    f.append(picture(u,"Photo "+(n+1)),b);return f}));
  $("pickl").hidden=pics.length>=MAXPICS;
}
$("files").onchange=async e=>{
  const fs=[...e.target.files];e.target.value="";let bad=0,over=0;
  $("wmsg").textContent="Adding photos…";
  for(const f of fs){if(pics.length>=MAXPICS){over++;continue}try{const p=await shrink(f);if(pics.length<MAXPICS)pics.push(p)}catch{bad++}}
  drawPics();
  $("wmsg").textContent=bad?"Some photos couldn't be read. Try JPEG or PNG.":over?"A letter holds up to "+MAXPICS+" photos.":"";
};

// ---------- sealing
$("eye").onclick=()=>{const s=$("pin").type==="password";$("pin").type=s?"text":"password";$("eye").textContent=s?"Hide":"Show";$("eye").setAttribute("aria-pressed",s)};
function lock(on){busy=on;for(const e of["to","body","from","files","pin","seal"])$(e).disabled=on}
$("wform").onsubmit=e=>{e.preventDefault();sealLetter()};
async function sealLetter(){
  if(busy||!$("done").hidden)return false;
  const pin=$("pin").value,say=t=>$("wmsg").textContent=t;
  if(!$("body").value.trim()&&!pics.length){say("Write something or add a photo first.");$("body").focus();return false}
  if(pin.trim().length<4){say("Choose a PIN with at least 4 characters.");$("pin").focus();return false}
  if(!user){say("Sign in to save your letter, then press Seal letter again.");askSignIn();return false}
  lock(true);say("Sealing…");let ok=false;
  const code=newCode(),me=user;
  try{
    const id=await idOf(code);
    const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
    const key=await keyOf(pin,code,salt,true),plain=pack({to:$("to").value.trim(),from:$("from").value.trim(),body:$("body").value},pics);
    const data=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},key,plain)),parts=Math.ceil(data.length/PART);
    // one batch: either the whole letter is saved or none of it
    const all=writeBatch(db),raw=b64(new Uint8Array(await crypto.subtle.exportKey("raw",key)));
    all.set(doc(db,"keys",id),{by:me.uid,byName:(me.displayName||me.email||"").slice(0,200),code,key:raw,parts,to:$("to").value.trim(),photos:pics.length,at:Date.now()});
    all.set(doc(db,"letters",id),{v:1,salt:b64(salt),iv:b64(iv),parts});
    for(let i=0;i<parts;i++)all.set(doc(db,"letters",id,"parts","p"+i),{d:Bytes.fromUint8Array(data.subarray(i*PART,(i+1)*PART))});
    await retry(()=>all.commit());refresh();
    $("link").value=linkFor(code);$("sealbox").hidden=true;$("done").hidden=false;$("sheet").hidden=true;$("pin").value="";say("");ok=true;$("doneh").focus();
  }catch(err){
    console.error(err);say(err?.code==="resource-exhausted"?"The site has reached its limit for today. Try again tomorrow.":"The letter couldn't be saved. Check your connection and try again.");
  }
  lock(false);return ok;
}
const hasDraft=()=>!!($("to").value||$("body").value||$("from").value||pics.length);
function reopen(){$("pin").value="";$("pin").type="password";$("eye").textContent="Show";$("eye").setAttribute("aria-pressed",false);$("done").hidden=true;$("sealbox").hidden=false;$("sheet").hidden=false;$("wmsg").textContent=""}
function fresh(){$("wform").reset();pics=[];drawPics();reopen()}
$("again").onclick=()=>{fresh();$("to").focus()};
let sureNew=0;
$("new").onclick=()=>{
  if(busy||run)return;
  if(hasDraft()&&$("done").hidden&&!sureNew){$("new").textContent="Clear this one?";sureNew=setTimeout(()=>{sureNew=0;$("new").textContent="New letter"},4000);return}
  clearTimeout(sureNew);sureNew=0;$("new").textContent="New letter";fresh();$("to").focus()};
async function copy(text,btn){
  try{await navigator.clipboard.writeText(text);const t=btn.textContent;if(t!=="Copied"){btn.textContent="Copied";setTimeout(()=>btn.textContent=t,1600)}return true}catch{return false}
}
$("copy").onclick=async()=>{if(!await copy($("link").value,$("copy"))){$("link").select();$("wmsg").textContent="Copying was blocked. The link is selected, so copy it by hand."}};

// ---------- your saved letters
const linkFor=code=>location.origin+location.pathname+"#letter-"+code;
async function refresh(){
  const me=user;
  $("listsign").hidden=!!me;$("none").hidden=false;
  if(!me){$("list").replaceChildren();$("none").textContent="Sign in to save letters and see them here.";return}
  $("none").textContent="Sealed letters appear here, so you can open them or copy their links again.";
  try{
    const q=await retry(()=>getDocs(query(collection(db,"keys"),where("by","==",me.uid))));
    if(user!==me)return;
    drawList(q.docs);if(admin)await drawAll();
  }catch(e){console.error(e);if(user===me)$("smsg").textContent="Your letters couldn't be loaded. Reload the page to try again."}
}
function drawList(docs){
  const rows=docs.map(s=>({id:s.id,...s.data()})).filter(r=>r.code).sort((a,b)=>b.at-a.at);
  $("none").hidden=rows.length>0;
  $("list").replaceChildren(...rows.map(r=>{
    const li=document.createElement("li"),d=document.createElement("div"),b=document.createElement("b"),s=document.createElement("small"),c=document.createElement("button"),x=document.createElement("button");
    b.textContent=r.to?"To "+r.to:"Letter with no name";
    s.textContent=new Date(r.at).toLocaleDateString(undefined,{day:"numeric",month:"long",year:"numeric"})+(r.photos?", "+r.photos+(r.photos===1?" photo":" photos"):"");
    c.className="quiet";c.textContent="Copy link";x.className="line";x.textContent="Delete";
    const url=linkFor(r.code);
    c.onclick=async()=>{if(!await copy(url,c))$("smsg").textContent="Copying was blocked. Here's the link: "+url};
    let sure=false;
    x.onclick=async()=>{
      if(!sure){sure=true;x.textContent="Delete for good?";setTimeout(()=>{sure=false;if(!x.disabled)x.textContent="Delete"},4000);return}
      x.disabled=true;x.textContent="Deleting…";
      try{
        const all=writeBatch(db);
        for(let i=0;i<r.parts;i++)all.delete(doc(db,"letters",r.id,"parts","p"+i));
        all.delete(doc(db,"letters",r.id));all.delete(doc(db,"keys",r.id));
        await all.commit();await refresh();$("smsg").textContent="Letter deleted. Its link no longer works.";
      }catch{x.disabled=false;x.textContent="Delete";$("smsg").textContent="That letter couldn't be deleted. Try again."}
    };
    const o=openButton(r,$("smsg"));d.append(b,s);li.append(d,o,c,x);return li}));
}

// ---------- opening
function openButton(r,msg){
  const o=document.createElement("button");o.className="quiet";o.textContent="Open";
  o.onclick=async()=>{
    if(run||busy)return;
    o.disabled=true;msg.textContent="Opening…";const mine=++seen;
    try{
      const k=await crypto.subtle.importKey("raw",un64(r.key),"AES-GCM",false,["decrypt"]),l=await load(r.id,async()=>k);
      if(mine!==seen)return;
      msg.textContent="";clearLetter();show("read");$("locked").hidden=true;$("back").hidden=false;reveal(l);scrollTo(0,0);
    }catch(e){msg.textContent=e?.say||"That letter couldn't be opened. Try again."}
    finally{o.disabled=false}
  };return o;
}
async function load(id,getKey){
  const h=await retry(()=>getDoc(doc(db,"letters",id)));
  if(!h.exists())throw{say:"This letter isn't here. It may have been deleted, or the link is incomplete."};
  const {salt,iv,parts}=h.data();
  const got=await Promise.all(Array.from({length:parts},(_,i)=>retry(()=>getDoc(doc(db,"letters",id,"parts","p"+i)))));
  if(got.some(g=>!g.exists()))throw{say:"Part of this letter is missing. Ask the sender for a new one."};
  const key=await getKey(un64(salt));let plain;
  try{plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:un64(iv)},key,new Uint8Array(await new Blob(got.map(g=>g.data().d.toUint8Array())).arrayBuffer()))}
  catch{throw{say:"That PIN doesn't match. Check it with the person who sent the letter.",pin:true}}
  return unpack(new Uint8Array(plain));
}
function clearLetter(){
  for(const i of $("opics").querySelectorAll("img"))URL.revokeObjectURL(i.src);
  $("opics").replaceChildren();for(const x of["oto","obody","ofrom","rmsg"])$(x).textContent="";
  $("opened").hidden=true;$("back").hidden=true;$("locked").hidden=false;$("rpin").value="";
}
function reveal(o){
  $("oto").textContent=o.to?"To "+o.to:"";$("obody").textContent=o.body;$("obody").hidden=!o.body.trim();$("ofrom").textContent=o.from?"From "+o.from:"";
  $("opics").replaceChildren(...o.photos.map((u,i)=>picture(u,"Photo "+(i+1)+" in this letter")));
  $("locked").hidden=true;$("opened").hidden=false;$("opened").classList.add("open");$("opened").focus();
}
$("back").onclick=()=>route();
$("rform").onsubmit=async e=>{
  e.preventDefault();if($("openb").disabled)return;
  const pin=$("rpin").value,code=current,say=t=>$("rmsg").textContent=t;
  if(!pin){say("Enter the PIN you were given.");return}
  $("openb").disabled=true;say("Opening…");
  try{
    const mine=seen,o=await load(await idOf(code),salt=>keyOf(pin,code,salt));
    if(mine!==seen)return;
    $("rpin").value="";say("");reveal(o);
  }catch(e){if(code===current){say(e?.say||"The letter couldn't be loaded. Check your connection and try again.");if(e?.pin)$("rpin").select()}}
  finally{$("openb").disabled=false}
};

// ---------- helper: Claude plans the letter, then the mouse carries the plan out
const calm=matchMedia("(prefers-reduced-motion:reduce)"),turns=[];let before=null;
const say=(t,you)=>{const p=document.createElement("p");p.textContent=t;if(you)p.className="you";$("log").append(p);$("log").scrollTop=1e6;return p};
const wait=(ms,sig)=>new Promise((ok,no)=>{if(sig.aborted)return no({code:"cancelled"});const t=setTimeout(()=>{sig.removeEventListener("abort",stop);ok()},ms),stop=()=>{clearTimeout(t);no({code:"cancelled"})};sig.addEventListener("abort",stop,{once:true})});
const label=t=>{$("mouse").lastElementChild.textContent=t};
let held=null;const hold=el=>{held?.classList.remove("held");held=el;el?.classList.add("held")};
async function point(el,text,sig){
  label(text);hold(null);
  el.scrollIntoView({block:"center",behavior:calm.matches?"auto":"smooth"});
  let y=NaN;for(let i=0;i<25;i++){const n=el.getBoundingClientRect().top;if(n===y)break;y=n;await wait(60,sig)}
  const b=el.getBoundingClientRect(),x=b.left+Math.min(b.width*.5,160),h=Math.min(b.height*.5,60);
  $("mouse").classList.toggle("left",x>innerWidth-240);
  $("mouse").style.transition=calm.matches?"none":"";
  $("mouse").style.transform=`translate(${x}px,${b.top+h}px)`;
  await wait(calm.matches?150:760,sig);
  $("mouse").classList.add("press");await wait(140,sig);$("mouse").classList.remove("press");hold(el);await wait(120,sig);
}
async function type(el,text,sig){
  const c=[...text];el.value="";
  if(calm.matches){el.value=text;return}
  const step=Math.max(1,Math.ceil(c.length/170));
  for(let i=0;i<c.length;i+=step){el.value+=c.slice(i,i+step).join("");el.scrollTop=el.scrollHeight;await wait(28,sig)}
  await wait(200,sig);
}
async function draw(what,sig){
  const {text}=await askClaude({kind:"draw",what},sig);
  const svg=new DOMParser().parseFromString(text,"text/html").querySelector("svg");
  if(!svg)throw{code:"no_picture"};
  if(!svg.getAttribute("viewBox"))svg.setAttribute("viewBox","0 0 800 600");
  svg.setAttribute("width","1200");svg.setAttribute("height","900");
  return shrink(new Blob([new XMLSerializer().serializeToString(svg)],{type:"image/svg+xml"}));
}
async function askClaude(body,signal){
  const me=auth.currentUser;if(!me)throw{code:"not_signed_in"};
  const res=await fetch("/api/helper",{method:"POST",signal,headers:{"content-type":"application/json",authorization:"Bearer "+await me.getIdToken()},body:JSON.stringify(body)});
  const out=await res.json().catch(()=>({}));
  if(!res.ok)throw{code:out.error||"failed"};
  return out;
}
const failed=e=>({not_signed_in:"Sign in first, then ask me again.",daily_limit:"You've used all of today's helper requests. Try again tomorrow, or write the letter yourself.",busy:"Claude is busy right now. Try again in a minute.",refused:"I can't help with that one. Try asking for something different."}[e?.code]||"That didn't work. Try sending it again.");
const str=(v,n)=>typeof v==="string"||typeof v==="number"?String(v).slice(0,n):null;
function restoreDraft(d){fresh();$("to").value=d.to;$("body").value=d.body;$("from").value=d.from;pics=d.pics;drawPics()}
$("undo").onclick=()=>{if(run||busy||!before)return;restoreDraft(before);before=null;$("undo").hidden=true;say("Your old draft is back.")};
$("stop").onclick=()=>run?.abort();
for(const b of $("egs").children)b.onclick=()=>{$("ask").value=b.textContent;$("ask").focus()};
$("ask").onkeydown=e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing){e.preventDefault();$("hform").requestSubmit()}};
$("hform").onsubmit=async e=>{
  e.preventDefault();const ask=$("ask").value.trim();if(!ask||run||busy)return;
  if(!user){askSignIn("Sign in to use the letter helper.");return}
  const ctl=run=new AbortController(),sig=ctl.signal;
  $("ask").value="";$("egs").hidden=true;$("send").disabled=true;$("stop").hidden=false;$("undo").hidden=true;$("wform").inert=true;
  say(ask,true);const note=say("Thinking…");
  const was={to:$("to").value,body:$("body").value,from:$("from").value,pics:[...pics]},hadDraft=hasDraft()&&$("done").hidden;
  let touched=false,pinTyped=false;
  try{
    const state={to:was.to,body:was.body.slice(0,8000),from:was.from,pictures:pics.length,alreadySealed:!$("done").hidden,pinFilledIn:!!$("pin").value};
    turns.push({role:"user",content:"Current letter: "+JSON.stringify(state)+"\n\nRequest: "+ask});
    let plan;
    try{({plan}=await askClaude({kind:"plan",turns:turns.slice(-9)},sig))}
    catch(err){turns.pop();throw err}
    if(!plan||typeof plan!=="object")throw{code:"invalid_json"};
    turns.push({role:"assistant",content:JSON.stringify(plan)});
    note.textContent=str(plan.reply,600)||"Here goes.";
    const fields=[["to","Who it's for",80],["body","Writing the letter",20000],["from","Signing it",80]].map(([k,t,n])=>[k,t,str(plan[k],n)]).filter(f=>f[2]!==null&&(plan.new||f[2]!==was[f[0]]));
    const pin=str(plan.pin,64),wants=(Array.isArray(plan.pictures)?plan.pictures:[]).map(w=>str(w,400)).filter(Boolean).slice(0,3);
    if(!plan.new&&!fields.length&&!pin&&!wants.length&&!plan.clearPictures&&!plan.seal)return;
    touched=true;
    const drawings=wants.map(w=>{const d=draw(w,sig);d.catch(()=>{});return d});
    $("mouse").style.transition="none";$("mouse").style.transform=`translate(${innerWidth/2}px,${innerHeight-60}px)`;$("mouse").hidden=false;$("mouse").getBoundingClientRect();
    if(plan.new){await point($("new"),"New letter",sig);fresh();await wait(300,sig)}
    else if(!$("done").hidden){await point($("again"),"Opening a copy",sig);reopen();await wait(300,sig)}
    for(const [k,t,v] of fields){await point($(k),t,sig);await type($(k),v,sig)}
    if(plan.clearPictures&&pics.length){await point($("pics"),"Removing pictures",sig);pics=[];drawPics()}
    let missed=0;
    for(let i=0;i<drawings.length;i++){
      if(pics.length>=MAXPICS){missed++;continue}
      await point($("pickl"),"Drawing the picture…",sig);
      try{const u=await drawings[i];if(sig.aborted)throw{code:"cancelled"};pics.push(u);drawPics();await point($("pics").lastElementChild,"There it is",sig);await wait(700,sig)}
      catch(err){if(sig.aborted)throw{code:"cancelled"};missed++}
    }
    if(pin&&pin.trim().length>=4){await point($("pin"),"Setting the PIN",sig);await type($("pin"),pin,sig);pinTyped=true}
    if(missed){say("I couldn't add "+(missed===1?"a picture":"some pictures")+", so I haven't sealed the letter. Ask me to try the picture again, or press Seal letter.");return}
    if(plan.seal&&$("pin").value){
      await point($("seal"),"Sealing it",sig);hold(null);
      $("stop").hidden=true;
      if(await sealLetter()){await point($("copy"),"Your link",sig);say("Sealed. Copy the link and give it to them, and tell them the PIN separately.")}
      else say("I couldn't seal it. The note under the button says why.");
    }else if(pinTyped)say("It's ready. Read it through, then press Seal letter.");
  }catch(err){
    if(sig.aborted){if(touched)say("Stopped. Everything so far is still in the letter.");else note.textContent="Stopped."}
    else if(touched)say(failed(err));else note.textContent=failed(err);
  }finally{
    if(!sig.aborted)ctl.abort();
    hold(null);run=null;$("mouse").hidden=true;$("mouse").classList.remove("press");$("wform").inert=false;$("send").disabled=false;$("stop").hidden=true;
    before=touched&&hadDraft?was:null;$("undo").hidden=!before;
  }
};

// ---------- settings
$("gear").onclick=()=>$("settings").showModal();
$("setx").onclick=()=>$("settings").close();
for(const i of document.querySelectorAll("[name=mode]")){
  i.checked=i.value===(document.documentElement.dataset.mode||"");
  i.onchange=()=>{if(i.value)document.documentElement.dataset.mode=i.value;else delete document.documentElement.dataset.mode;try{localStorage.setItem("letters-mode",i.value)}catch{}};
}
// ---------- admin mode: the database checks the account and the passcode, not this page
function adminOff(){admin=false;$("all").hidden=true;$("alist").replaceChildren();$("aform").hidden=false;$("aoff").hidden=true;$("amsg").textContent=""}
$("aoff").onclick=()=>{if(user)deleteDoc(doc(db,"adminSessions",user.uid)).catch(()=>{});adminOff()};
$("aform").onsubmit=async e=>{
  e.preventDefault();const passcode=$("acode").value,me=user;$("acode").value="";
  if(!me||!passcode)return;
  $("ago").disabled=true;$("amsg").textContent="Checking…";
  try{
    await retry(()=>setDoc(doc(db,"adminSessions",me.uid),{passcode,at:serverTimestamp()}));
    if(user!==me)return;
    admin=true;await drawAll();
    $("amsg").textContent="Admin mode is on. Everyone's letters are listed below your own.";$("aform").hidden=true;$("aoff").hidden=false;
  }catch(err){adminOff();$("amsg").textContent=err?.code==="permission-denied"?"That passcode isn't right, or this isn't the owner's account.":"The passcode couldn't be checked. Try again."}
  finally{$("ago").disabled=false}
};
async function drawAll(){
  let q;try{q=await retry(()=>getDocs(collection(db,"keys")))}
  catch(e){if(e?.code==="permission-denied"&&!$("aoff").hidden){adminOff();$("smsg").textContent="Admin mode has turned off. Turn it on again in Settings.";return}throw e}
  if(!admin)return;
  const rows=q.docs.map(x=>({id:x.id,...x.data()})).sort((a,b)=>b.at-a.at);
  $("all").hidden=false;$("anone").hidden=rows.length>0;
  $("alist").replaceChildren(...rows.map(x=>{
    const li=document.createElement("li"),d=document.createElement("div"),b=document.createElement("b"),s=document.createElement("small");
    b.textContent=x.to?"To "+x.to:"Letter with no name";
    s.textContent="By "+(x.by===user?.uid?"you":x.byName||"someone")+", "+new Date(x.at).toLocaleDateString(undefined,{day:"numeric",month:"long",year:"numeric"});
    d.append(b,s);li.append(d,openButton(x,$("smsg")));return li}));
}

// ---------- signing in
const WHY=$("siwhy").textContent;
function askSignIn(why){$("siwhy").textContent=why||WHY;$("simsg").textContent="";if($("settings").open)$("settings").close();if(!$("signin").open)$("signin").showModal()}
$("signb").onclick=$("listsign").onclick=()=>askSignIn();
$("six").onclick=()=>$("signin").close();
const PROVIDERS={google:["Google",()=>new GoogleAuthProvider()],github:["GitHub",()=>new GithubAuthProvider()],microsoft:["Microsoft",()=>new OAuthProvider("microsoft.com")]};
const authError=e=>({"auth/popup-closed-by-user":"","auth/cancelled-popup-request":"","auth/popup-blocked":"Your browser blocked the sign-in window. Allow pop-ups for this site, then try again.","auth/invalid-credential":"That email and password don't match.","auth/email-already-in-use":"That email already has an account. Press Sign in instead.","auth/weak-password":"Use a password with at least 6 characters.","auth/invalid-email":"That email address doesn't look right.","auth/too-many-requests":"Too many tries. Wait a few minutes, then try again.","auth/account-exists-with-different-credential":"That email already has an account here. Sign in the way you did before.","auth/unauthorized-domain":"This web address isn't on the site's sign-in list yet. The owner can add it in Firebase.","auth/operation-not-allowed":"The owner hasn't turned on this way to sign in yet."}[e?.code]??"Sign-in didn't work. Try again.");
async function attempt(f,done=""){
  $("simsg").textContent="One moment…";
  try{await f();$("simsg").textContent=done;if(!done)$("signin").close()}catch(e){$("simsg").textContent=authError(e)}
}
for(const w of signInWith){
  if(!PROVIDERS[w])continue;const b=document.createElement("button");b.type="button";b.textContent="Continue with "+PROVIDERS[w][0];
  b.onclick=()=>attempt(()=>signInWithPopup(auth,PROVIDERS[w][1]()));$("ways").append(b);
}
$("eform").hidden=!signInWith.includes("email");$("or").hidden=!$("ways").children.length;
const mail=()=>$("eform").reportValidity()&&[$("email").value.trim(),$("epass").value];
$("eform").onsubmit=e=>{e.preventDefault();const m=mail();if(m)attempt(()=>signInWithEmailAndPassword(auth,...m))};
$("enew").onclick=()=>{const m=mail();if(m)attempt(async()=>{const c=await createUserWithEmailAndPassword(auth,...m);sendEmailVerification(c.user).catch(()=>{})})};
$("eforgot").onclick=()=>{if(!$("email").reportValidity())return;attempt(()=>sendPasswordResetEmail(auth,$("email").value.trim()),"If that email has an account, a link to reset the password is on its way.")};
$("accb").onclick=async()=>{
  if(!user)return askSignIn();
  if(run||busy)return;
  if(admin)await deleteDoc(doc(db,"adminSessions",user.uid)).catch(()=>{});
  await signOut(auth);
};

// ---------- start
$("home").onclick=e=>{e.preventDefault();location.hash="";route()};
addEventListener("hashchange",route);
$("signin").addEventListener("close",()=>{$("epass").value=""});
if(firebaseConfig.projectId.startsWith("PASTE_")){
  info("Almost ready","This site still needs its Firebase settings. Follow the steps in README.md, then reload.");$("gear").hidden=true;
}else{
  onAuthStateChanged(auth,u=>{
    run?.abort();user=u;adminOff();$("smsg").textContent="";
    $("signb").hidden=!!u;$("adminbox").hidden=!u;$("accb").hidden=false;$("accb").textContent=u?"Sign out":"Sign in";
    $("acct").textContent=u?"Signed in as "+(u.email||u.displayName||"you")+". Your letters are saved to this account.":"You aren't signed in. Sign in to save letters. Opening a letter someone sent you doesn't need an account.";
    if(!u&&!$("back").hidden)route();
    refresh();
  });
  route();
  fetch("/api/helper").then(r=>r.ok?r.json():{}).then(o=>{helperOn=o.on===true;if(helperOn&&!$("write").hidden)show("write")}).catch(()=>{});
}
