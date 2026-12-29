// Secret letters. build.js puts this file, the styles, the fonts and config.js into one HTML file.
// With Firebase settings, a locked letter is stored online and opened with a secret word or sentence.
// Without them, letters stay in this browser and are given to people as locked letter files.
const CONFIG=/*CONFIG*/null;
const SITE=/*SITE*/null;

// A clean copy of this page, taken before anything changes it, for the download buttons.
const SOURCE=(()=>{const c=document.documentElement.cloneNode(true);c.removeAttribute("data-mode");c.querySelector("#sealed")?.remove();return "<!DOCTYPE html>\n"+c.outerHTML})();

const $=id=>document.getElementById(id),enc=new TextEncoder(),dec=new TextDecoder();
const MAXPICS=6,ROUNDS=600000;
let user=null,pics=[],busy=false,run=null,seen=0,admin=false,cloud=null,ready=false,ai=false,last=null,linked=null;

// ---------- encryption
const b64=u=>{let s="";for(let i=0;i<u.length;i+=32768)s+=String.fromCharCode(...u.subarray(i,i+32768));return btoa(s)};
const un64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const newCode=()=>{let s="";while(s.length<26){const n=crypto.getRandomValues(new Uint8Array(1))[0];if(n<252)s+="abcdefghijklmnopqrstuvwxyz0123456789"[n%36]}return s};
const hex=u=>[...u].map(b=>b.toString(16).padStart(2,"0")).join("");
const sha=async t=>new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(t)));
const idOf=async code=>hex((await sha("letter:"+code)).slice(0,16));
// Capitals, spaces and punctuation don't matter in a secret word or sentence.
const plainWord=w=>(w.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu)||[]).join("");
async function keyOf(pin,code,salt,keep=false){
  const k=await crypto.subtle.importKey("raw",enc.encode(code+":"+pin.normalize("NFKC")),"PBKDF2",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"PBKDF2",hash:"SHA-256",salt,iterations:ROUNDS},k,{name:"AES-GCM",length:256},keep,["encrypt","decrypt"]);
}
// Online letters: the secret word and the PIN together give both the place a letter is stored and its
// key. Nobody can look a letter up, even to try PINs on it, with the word alone.
async function placeOf(word,pin){
  const k=await crypto.subtle.importKey("raw",enc.encode(word+":"+pin.normalize("NFKC")),"PBKDF2",false,["deriveBits"]);
  const bits=new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-512",salt:enc.encode("secret-letters-v2"),iterations:ROUNDS},k,512));
  return{id:hex(bits.slice(0,16)),key:await crypto.subtle.importKey("raw",bits.slice(32),"AES-GCM",true,["encrypt","decrypt"])};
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

// ---------- letters kept in this browser
const local={
  async run(mode,f){
    const d=await new Promise((ok,no)=>{const o=indexedDB.open("secret-letters",1);o.onupgradeneeded=()=>o.result.createObjectStore("letters",{keyPath:"id"});o.onsuccess=()=>ok(o.result);o.onerror=()=>no(o.error)});
    try{return await new Promise((ok,no)=>{const t=d.transaction("letters",mode),q=f(t.objectStore("letters"));t.oncomplete=()=>ok(q.result);t.onerror=t.onabort=()=>no(t.error)})}finally{d.close()}
  },
  async save(row,letter){await this.run("readwrite",o=>o.add({...row,letter}));navigator.storage?.persist?.().catch(()=>{})},
  async list(){return(await this.run("readonly",o=>o.getAll())).map(({letter,...row})=>row)},
  async get(id){const x=await this.run("readonly",o=>o.get(id));if(!x)throw{say:"This letter isn't in this browser. Ask the person who wrote it for the letter file."};return x.letter},
  async remove(row){await this.run("readwrite",o=>o.delete(row.id))},
};

// ---------- letters stored online, in Firestore. Its rules (firestore.rules) allow fetching one
// letter by its exact place, and never listing them.
const online=CONFIG&&{
  docs:"projects/"+CONFIG.projectId+"/databases/(default)/documents",
  async call(path,body){
    const token=await cloud?.token();
    const res=await fetch((CONFIG.emulators?"http://127.0.0.1:8085":"https://firestore.googleapis.com")+"/v1/"+this.docs+path+"?key="+encodeURIComponent(CONFIG.apiKey),{method:body?"POST":"GET",headers:{...(body&&{"content-type":"application/json"}),...(token&&{authorization:"Bearer "+token})},body:body&&JSON.stringify(body)});
    if(res.ok)return res.json();
    throw{code:{404:"missing",409:"taken",403:"refused",429:"full"}[res.status]||"failed",status:res.status};
  },
  put(path,fields,fresh){
    const v=x=>x===null?{nullValue:null}:typeof x==="number"?{integerValue:String(x)}:typeof x==="boolean"?{booleanValue:x}:x instanceof Uint8Array?{bytesValue:b64(x)}:{stringValue:x};
    return{update:{name:this.docs+path,fields:Object.fromEntries(Object.entries(fields).map(([k,x])=>[k,v(x)]))},...(fresh&&{currentDocument:{exists:false}})};
  },
  // both documents are saved together or not at all
  async save(row,letter){
    const {id,code,key,tok,to,photos,at}=row;
    await this.call(":commit",{writes:[this.put("/letters/"+id,{v:2,iv:letter.iv,d:letter.data,del:hex(await sha(tok))},true),
      this.put("/keys/"+id,{by:user?.uid??null,byName:(user?.displayName||user?.email||"").slice(0,200),code,key,tok,to,photos,at},true)]});
  },
  async get(id){
    const none={say:"No letter matches that secret word and PIN. Check both with the person who sent it.",pin:true};
    let f;try{f=(await this.call("/letters/"+id)).fields}catch(e){throw e.code==="missing"?none:e}
    if(f.gone)throw none;
    return{iv:f.iv.stringValue,data:un64(f.d.bytesValue)};
  },
  // has this place been used, even by a letter that is now deleted?
  used(id){return this.call("/letters/"+id).then(()=>true,()=>false)},
  // deleting wipes the contents and leaves an empty marker
  async remove({id,tok}){await this.call(":commit",{writes:[this.put("/letters/"+id,{gone:true,tok}),this.put("/keys/"+id,{gone:true,tok})]})},
};

// ---------- files
function saveFile(name,text){
  const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([text],{type:"text/html"}));a.download=name;
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}
// a locked letter file is this whole page with one encrypted letter inside
function letterFile({code,salt,iv,data,hint}){
  const spot='<meta name="letter-goes'+'-here">',json=JSON.stringify({code,salt,iv,data:b64(data),hint:hint||undefined}).replace(/</g,"\\u003c");
  return SOURCE.replace(spot,()=>spot+'<script type="application/json" id="sealed">'+json+"<"+"/script>");
}
const saveLetterFile=l=>saveFile("Secret letter.html",letterFile(l));
const asUpload=l=>new File([l?letterFile(l):""],"Secret letter.html",{type:"text/html"});
const canShareFiles=()=>{try{return!!navigator.canShare?.({files:[asUpload()]})}catch{return false}};

// Links. The part after # is never sent to a website. For an online letter, a normal link fills in
// the secret word and asks for the PIN (w), and an open one carries the letter's place and key (k).
// Either kind that asks for the PIN also carries the hint, which isn't locked.
// A short letter with no photos fits in the link itself: locked with its PIN (l) or with its key (o).
const MAXLINK=8000;
const linkBase=()=>/^https?:$/.test(location.protocol)?location.origin+location.pathname:SITE;
const urlText=u=>b64(u).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const unUrl=t=>{if(!/^[\w-]+$/.test(t))throw 0;return un64(t.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-t.length%4)%4))};
const join=(...parts)=>{const u=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let i=0;for(const p of parts){u.set(p,i);i+=p.length}return u};
const linkTo=({id,code,key,hint},open)=>linkBase()+(open?"#k="+id+"."+urlText(un64(key)):"#w="+encodeURIComponent(code)+(hint?"&h="+encodeURIComponent(hint):""));
function linkHolding({code,key,salt,iv,data,hint},open){
  if(data.length>MAXLINK)return null;
  const l=linkBase()+(open?"#o="+urlText(join(un64(key),un64(iv),data)):"#l="+(hint?urlText(enc.encode(hint))+".":"")+urlText(join(enc.encode(code),un64(salt),un64(iv),data)));
  return l.length>MAXLINK?null:l;
}
const readHeld=t=>{const at=t.indexOf("."),u=unUrl(t.slice(at+1));if(u.length<71)throw 0;return{code:new TextDecoder().decode(u.slice(0,26)),salt:b64(u.slice(26,42)),iv:b64(u.slice(42,54)),data:u.slice(54),hint:at>0?new TextDecoder().decode(unUrl(t.slice(0,at))):""}};
const BADLINK="Part of the link is missing. Ask for it again, and copy the whole link.";
async function openLink(kind,rest){
  const mine=seen;show("wait");
  try{
    let id="",raw,from=online;
    try{
      if(kind==="o"){const u=unUrl(rest);if(u.length<61)throw 0;raw=u.slice(0,32);const held={iv:b64(u.slice(32,44)),data:u.slice(44)};from={get:()=>held}}
      else{const m=/^([0-9a-f]{32})\.([\w-]{43})$/.exec(rest);id=m[1];raw=unUrl(m[2])}
    }catch{throw{say:BADLINK}}
    const k=await crypto.subtle.importKey("raw",raw,"AES-GCM",false,["decrypt"]);
    const o=await load(id,async()=>k,from).catch(e=>{throw e?.pin?{say:kind==="o"?BADLINK:"The letter was deleted, or the link was changed. Ask the person who sent it."}:e});
    if(mine!==seen)return;
    $("back").textContent="Write your own letter";$("back").dataset.to="write";reveal(o);
  }catch(e){if(mine===seen)info("This letter didn't open",e?.say||(e?.code==="full"?"The site has reached its limit for today. Try again tomorrow.":"Check your connection, then reload the page."))}
}
let sealed=(()=>{try{const o=JSON.parse($("sealed").textContent);return{...o,data:un64(o.data)}}catch{return null}})();
$("getsite").onclick=()=>saveFile("Secret letters.html",SOURCE);
$("lfile").onchange=async e=>{
  const f=e.target.files[0];e.target.value="";if(!f)return;
  try{const o=JSON.parse(new DOMParser().parseFromString(await f.text(),"text/html").querySelector("#sealed").textContent);sealed={...o,data:un64(o.data)};route()}
  catch{$("rmsg").textContent="That isn't a letter file. Choose the file they sent you."}
};
$("getfile").onclick=()=>{if(last)saveLetterFile(last)};

// ---------- views
const VIEWS=["write","open","mine"];
function show(id){
  for(const s of["wait","write","open","read","mine","info"])$(s).hidden=s!==id;
  for(const a of document.querySelectorAll("nav a"))a.toggleAttribute("aria-current",a.dataset.view===id);
  $("helper").hidden=id!=="write";document.body.classList.toggle("helped",id==="write");
}
function info(h,p){$("ih").textContent=h;$("ip").textContent=p;show("info")}
function showHint(h){h=typeof h==="string"?h.trim().slice(0,120):"";$("rhint").hidden=!h;$("rhint").lastElementChild.textContent=h}
function route(){
  if(!ready&&!sealed)return;
  run?.abort();seen++;clearLetter();scrollTo(0,0);
  const v=location.hash.slice(1);showHint("");
  if(sealed&&(v===""||v==="open")){
    $("openh").textContent="You've got a secret letter";$("codein").hidden=$("filein").hidden=true;$("pinin").hidden=false;showHint(sealed.hint);return show("open");
  }
  linked=null;
  if(v.startsWith("o=")||(online&&v.startsWith("k=")))return openLink(v[0],v.slice(2));
  if(v.startsWith("l=")){
    try{linked=readHeld(v.slice(2))}catch{return info("This letter didn't open",BADLINK)}
    $("openh").textContent="You've got a secret letter";$("codein").hidden=$("filein").hidden=true;$("pinin").hidden=false;showHint(linked.hint);show("open");$("rpin").focus();return;
  }
  if(online&&v.startsWith("w=")){
    try{const [w,h]=v.slice(2).split("&h=").map(decodeURIComponent);$("rcode").value=w;showHint(h)}catch{$("rcode").value=""}
    $("openh").textContent="You've got a secret letter";$("codein").hidden=$("pinin").hidden=false;$("filein").hidden=true;show("open");$("rpin").focus();return;
  }
  $("openh").textContent="Open a letter";$("codein").hidden=$("pinin").hidden=!online;$("filein").hidden=false;$("filein").className=online?"":"only";
  show(VIEWS.includes(v)?v:"write");
  if(v==="open"&&online)$("rcode").focus();
}
const go=v=>{if(location.hash==="#"+v)route();else location.hash=v};
$("rcode").oninput=()=>$("rmsg").textContent="";

// ---------- photos
async function shrink(file,most=1400,quality=.8){
  const url=URL.createObjectURL(file);
  try{
    const im=new Image();im.src=url;await im.decode();
    const k=Math.min(1,most/Math.max(im.naturalWidth,im.naturalHeight)),c=document.createElement("canvas");
    c.width=Math.max(1,Math.round(im.naturalWidth*k));c.height=Math.max(1,Math.round(im.naturalHeight*k));
    const x=c.getContext("2d");x.fillStyle="#fff";x.fillRect(0,0,c.width,c.height);x.drawImage(im,0,0,c.width,c.height);
    const b=await new Promise(r=>c.toBlob(r,"image/jpeg",quality));
    return new Uint8Array(await b.arrayBuffer());
  }finally{URL.revokeObjectURL(url)}
}
// an online letter holds about 1 MB, so its photos are made smaller until they fit
async function fit(photos){
  const room=950000/photos.length,out=[];
  for(const p of photos){let u=p;for(const [m,q] of[[1400,.65],[1100,.65],[900,.6],[700,.55],[500,.5],[360,.4]]){if(u.length<=room)break;u=await shrink(new Blob([p],{type:"image/jpeg"}),m,q)}out.push(u)}
  return out;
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
function lock(on){busy=on;for(const e of["to","body","from","files","way-word","way-file","word","pin","hint","seal"])$(e).disabled=on}
$("wform").onsubmit=e=>{e.preventDefault();sealLetter()};
// A letter is opened with a secret word (stored online) or given as a locked HTML file.
const asFile=()=>!online||$("way-file").checked;
const lastLink=()=>!last?null:asFile()?linkHolding(last,$("openlink").checked):linkTo(last,$("openlink").checked);
function drawWay(){
  const file=asFile();
  $("waybox").hidden=!online;$("wordbox").hidden=$("codebox").hidden=file;$("getfile").hidden=!file;
  const open=$("openlink").checked,link=!!lastLink();
  $("copylink").hidden=$("nopin").hidden=!link;$("share").hidden=link?!navigator.share:!canShareFiles();$("linkrow").hidden=$("copylink").hidden&&$("share").hidden;
  $("getfile").classList.toggle("soft",link);
  $("pinnote").textContent="The PIN or password needs at least 4 characters. Remember it, because the PIN itself isn't saved. "+(file?"A longer password is much harder to guess.":"This site's owner can also open letters.");
  $("hintnote").textContent=file?"The hint shows on the page where they type the PIN or password.":"The hint shows on the page where they type the PIN or password, if they use your link.";
  $("donenote").textContent=file?link?(open?"The link opens the letter by itself, so anyone who gets the link can read it.":"The locked letter is inside the link, which asks for the PIN. Tell them the PIN separately.")+" It works on phones and computers. You can't take a link back once you've sent it.":"This letter is too big for a link, because it has photos or lots of words. Send them the file, for example by email, and tell them the PIN separately. They open it in Chrome on a computer and don't need an account.":(open?"The link opens the letter by itself, so anyone who gets the link can read it. ":"The link fills in the secret word and asks for the PIN. Tell them the PIN separately. ")+"Without the link, they press Open letter on this website and type the secret word and the PIN. Capitals, spaces and punctuation don't matter in the word.";
}
$("openlink").onchange=()=>drawWay();
$("way-word").onchange=$("way-file").onchange=()=>{$("wmsg").textContent="";drawWay()};
async function sealLetter(){
  if(busy||!$("done").hidden)return false;
  const pin=$("pin").value,word=$("word").value.trim().replace(/\s+/g," "),file=asFile(),say=t=>$("wmsg").textContent=t;
  if(!$("body").value.trim()&&!pics.length){say("Write something or add a photo first.");$("body").focus();return false}
  if(!file&&plainWord(word).length<3){say("Make up a secret word or sentence with at least 3 letters or numbers.");$("word").focus();return false}
  if(pin.trim().length<4){say("Choose a PIN with at least 4 characters.");$("pin").focus();return false}
  const hint=$("hint").value.trim();
  if(hint.toLowerCase().includes(pin.trim().toLowerCase())){say("Your hint gives away the PIN. Change the hint.");$("hint").focus();return false}
  lock(true);say("Locking…");let ok=false;
  try{
    const row={to:$("to").value.trim(),photos:pics.length,at:Date.now(),hint},iv=crypto.getRandomValues(new Uint8Array(12));
    const words={to:row.to,from:$("from").value.trim(),body:$("body").value};let key,letter;
    const seal=async photos=>({iv:b64(iv),data:new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},key,pack(words,photos)))});
    if(!file){
      const photos=await fit(pics);row.tok=newCode();row.online=true;
      row.code=word;const p=await placeOf(plainWord(word),pin);row.id=p.id;key=p.key;
      letter=await seal(photos);row.key=b64(new Uint8Array(await crypto.subtle.exportKey("raw",key)));
      try{await online.save(row,letter)}
      catch(e){throw e.code==="taken"||(e.code==="refused"&&await online.used(row.id))?{code:"taken"}:e}
      $("code").textContent=word;$("code").classList.toggle("long",word.length>12);
      await local.save(row,letter).catch(console.error);
    }else{
      row.code=newCode();row.id=await idOf(row.code);
      const salt=crypto.getRandomValues(new Uint8Array(16));key=await keyOf(pin,row.code,salt,true);
      letter={salt:b64(salt),...await seal(pics)};row.key=b64(new Uint8Array(await crypto.subtle.exportKey("raw",key)));
      await local.save(row,letter);
    }
    last={id:row.id,code:row.code,key:row.key,hint,...letter};drawWay();refresh();
    $("sealbox").hidden=true;$("done").hidden=false;$("sheet").hidden=true;$("pin").value=$("hint").value="";say("");ok=true;$("doneh").focus();
  }catch(err){
    console.error(err);say(err?.code==="taken"?"That secret word and PIN have already been used together. Change one of them.":err?.code==="full"?"The site has reached its limit for today. Try again tomorrow.":err?.name==="QuotaExceededError"?"This browser is out of space. Delete an old letter, then try again.":!file?"The letter couldn't be saved. Check your connection and try again.":"The letter couldn't be saved. If this is a private window, open the page in a normal one.");
  }
  lock(false);return ok;
}
const hasDraft=()=>!!($("to").value||$("body").value||$("from").value||pics.length);
function reopen(){last=null;$("openlink").checked=false;drawWay();$("pin").value="";$("pin").type="password";$("eye").textContent="Show";$("eye").setAttribute("aria-pressed",false);$("done").hidden=true;$("sealbox").hidden=false;$("sheet").hidden=false;$("wmsg").textContent=""}
function fresh(){$("wform").reset();pics=[];drawPics();reopen()}
$("again").onclick=()=>{fresh();$("to").focus()};
let sureNew=0;
$("new").onclick=()=>{
  if(busy||run)return;
  if(hasDraft()&&$("done").hidden&&!sureNew){$("new").textContent="Clear this one?";sureNew=setTimeout(()=>{sureNew=0;$("new").textContent="New letter"},4000);return}
  clearTimeout(sureNew);sureNew=0;$("new").textContent="New letter";fresh();$("to").focus()};
$("copylink").onclick=async()=>{const l=lastLink();if(!await copy(l,$("copylink")))$("wmsg").textContent="Copying was blocked. Here's the link: "+l};
$("share").onclick=async()=>{
  const open=$("openlink").checked,url=lastLink();
  try{await navigator.share(!url?{files:[asUpload(last)],title:"Secret letter"}:{title:"Secret letter",text:open?"I wrote you a secret letter. Open it here:":"I wrote you a secret letter. You'll need the PIN from me to open it:",url})}
  catch(e){if(e?.name!=="AbortError"){console.error(e);$("wmsg").textContent=!url?"Sharing didn't work here. Download the file and send that instead.":"Sharing didn't work here. Copy the link and paste it instead."}}
};
async function copy(text,btn){
  try{await navigator.clipboard.writeText(text);const t=btn.textContent;if(t!=="Copied"){btn.textContent="Copied";setTimeout(()=>btn.textContent=t,1600)}return true}catch{return false}
}
$("copy").onclick=async()=>{if(!await copy($("code").textContent,$("copy")))$("wmsg").textContent="Copying was blocked, so write it down instead."};

// ---------- your saved letters
async function refresh(){
  const me=user;$("listsign").hidden=!cloud||!!me;
  $("none").textContent=online?"Letters you lock appear here with their secret words.":"Letters you lock appear here.";
  try{
    const rows=new Map((await local.list()).map(r=>[r.id,r]));
    if(me)for(const r of await cloud.list(me))rows.set(r.id,{...r,online:true,hint:rows.get(r.id)?.hint});
    if(user!==me)return;
    drawList([...rows.values()]);if(admin)await drawAll();
  }catch(e){console.error(e);if(user===me)$("smsg").textContent="Your letters couldn't be loaded. Reload the page to try again."}
}
function drawList(rows){
  rows.sort((a,b)=>b.at-a.at);
  $("none").hidden=rows.length>0;
  $("list").replaceChildren(...rows.map(r=>{
    const li=document.createElement("li"),d=document.createElement("div"),b=document.createElement("b"),s=document.createElement("small"),c=document.createElement("button"),x=document.createElement("button");
    b.textContent=r.to?"To "+r.to:"Letter with no name";
    s.textContent=new Date(r.at).toLocaleDateString(undefined,{day:"numeric",month:"long",year:"numeric"})+(r.photos?", "+r.photos+(r.photos===1?" photo":" photos"):"");
    if(r.online){const n=document.createElement("span");n.className="num";n.textContent=r.code;d.append(n)}
    c.className="soft";c.textContent=r.online?"Copy link":"Get file";x.className="soft";x.textContent="Delete";
    c.onclick=async()=>{
      if(!r.online){try{saveLetterFile({code:r.code,hint:r.hint,...await local.get(r.id)})}catch{$("smsg").textContent="That letter couldn't be read. Try again."}return}
      if(!await copy(linkTo(r),c))$("smsg").textContent="Copying was blocked. Here's the link: "+linkTo(r)};
    let sure=false;
    x.onclick=async()=>{
      if(!sure){sure=true;x.textContent="Delete for good?";setTimeout(()=>{sure=false;if(!x.disabled)x.textContent="Delete"},4000);return}
      x.disabled=true;x.textContent="Deleting…";
      try{
        if(r.online)await online.remove(r);await local.remove(r);await refresh();$("smsg").textContent=r.online?"Letter deleted. Its secret word no longer works.":"Letter deleted here. A link or file you already sent still opens.";
      }catch{x.disabled=false;x.textContent="Delete";$("smsg").textContent="That letter couldn't be deleted. Try again."}
    };
    const o=openButton(r,$("smsg"));d.prepend(b,s);li.append(d,o,c,x);
    if(!r.online&&!r.photos){
      const k=document.createElement("button");k.className="soft";k.textContent="Copy link";c.before(k);
      k.onclick=async()=>{try{const l=linkHolding({code:r.code,key:r.key,hint:r.hint,...await local.get(r.id)});if(!l)$("smsg").textContent="That letter is too long for a link. Send the file instead.";else if(!await copy(l,k))$("smsg").textContent="Copying was blocked. Here's the link: "+l}catch{$("smsg").textContent="That letter couldn't be read. Try again."}};
    }
    return li}));
}

// ---------- opening
function openButton(r,msg){
  const o=document.createElement("button");o.className="soft";o.textContent="Open";
  o.onclick=async()=>{
    if(run||busy)return;
    o.disabled=true;msg.textContent="Opening…";const mine=++seen;
    try{
      const k=await crypto.subtle.importKey("raw",un64(r.key),"AES-GCM",false,["decrypt"]),l=await load(r.id,async()=>k,r.online&&!await local.get(r.id).catch(()=>null)?online:local);
      if(mine!==seen)return;
      msg.textContent="";$("back").textContent="Back to my letters";$("back").dataset.to="mine";reveal(l);
    }catch(e){msg.textContent=e?.say||"That letter couldn't be opened. Try again."}
    finally{o.disabled=false}
  };return o;
}
async function load(id,getKey,from){
  const {salt,iv,data}=await from.get(id),key=await getKey(salt&&un64(salt));let plain;
  try{plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:un64(iv)},key,data)}
  catch{throw{say:"That PIN doesn't match. Check it with the person who sent the letter.",pin:true}}
  return unpack(new Uint8Array(plain));
}
function clearLetter(){
  for(const i of $("opics").querySelectorAll("img"))URL.revokeObjectURL(i.src);
  $("opics").replaceChildren();for(const x of["oto","obody","ofrom","rmsg"])$(x).textContent="";
  $("rpin").value="";
}
function reveal(o){
  $("oto").textContent=o.to?"To "+o.to:"";$("obody").textContent=o.body;$("obody").hidden=!o.body.trim();$("ofrom").textContent=o.from?"From "+o.from:"";
  $("opics").replaceChildren(...o.photos.map((u,i)=>picture(u,"Photo "+(i+1)+" in this letter")));
  show("read");scrollTo(0,0);$("opened").focus({preventScroll:true});
}
$("back").onclick=()=>{const w=$("back").dataset.to;sealed=null;$("rcode").value="";go(w||"mine")};
$("rform").onsubmit=async e=>{
  e.preventDefault();if($("openb").disabled)return;
  const pin=$("rpin").value,file=linked||sealed,code=$("rcode").value,mine=seen,say=t=>$("rmsg").textContent=t;
  if(!file&&!online)return;
  if(!file&&!plainWord(code)){say("Enter the secret word or sentence you were given.");$("rcode").focus();return}
  if(!pin){say("Enter the PIN you were given.");$("rpin").focus();return}
  $("openb").disabled=true;say("Opening…");
  try{
    let o;
    if(file)o=await load("",salt=>keyOf(pin,file.code,salt),{get:()=>file});
    else{const p=await placeOf(plainWord(code),pin);o=await load(p.id,async()=>p.key,online)}
    if(mine!==seen)return;
    clearLetter();$("back").textContent="Write your own letter";$("back").dataset.to="write";reveal(o);
  }catch(e){if(mine===seen){say((e?.pin&&!$("rhint").hidden?"That's not it. Try the hint, then guess again.":e?.say)||(e?.code==="full"?"The site has reached its limit for today. Try again tomorrow.":"The letter couldn't be loaded. Check your connection and try again."));if(e?.pin)$("rpin").select()}}
  finally{$("openb").disabled=false}
};

// ---------- helper without Claude: picks the details out of the request
const DRAWINGS={
  cake:'<rect width="800" height="600" fill="#ffd9e0"/><ellipse cx="400" cy="510" rx="290" ry="36" fill="#e9a3b1"/><rect x="190" y="330" width="420" height="170" rx="18" fill="#7a4326"/><rect x="190" y="400" width="420" height="22" fill="#ffe9c9"/><path d="M190 340q0-34 34-34h352q34 0 34 34v30q-26 44-52 0-26 44-54 0-26 50-52 0-26 44-54 0-26 50-52 0-26 44-54 0-26 44-54 0-26 44-48 0Z" fill="#fff"/><g fill="#1f3fb0"><rect x="288" y="222" width="18" height="86" rx="5"/><rect x="391" y="212" width="18" height="96" rx="5"/><rect x="494" y="222" width="18" height="86" rx="5"/></g><g fill="#ffb300"><path d="M297 168q24 30 0 50-24-20 0-50ZM400 158q24 30 0 50-24-20 0-50ZM503 168q24 30 0 50-24-20 0-50Z"/></g>',
  heart:'<rect width="800" height="600" fill="#f7b9c4"/><path d="M400 520C120 350 150 120 290 120c60 0 96 40 110 80 14-40 50-80 110-80 140 0 170 230-110 400Z" fill="#c8102e"/><path d="M400 520c280-170 250-400 110-400 90 60 90 240-110 400Z" fill="#a50b24"/><path d="M218 232q6-60 62-70" fill="none" stroke="#fff" stroke-width="20" stroke-linecap="round"/>',
  balloon:'<rect width="800" height="600" fill="#a9dcf5"/><g fill="#fff"><ellipse cx="160" cy="430" rx="110" ry="34"/><ellipse cx="215" cy="402" rx="70" ry="38"/><ellipse cx="655" cy="180" rx="95" ry="28"/><ellipse cx="620" cy="156" rx="55" ry="32"/></g><path d="M400 400q-40 70 6 120t-10 80" fill="none" stroke="#5c0f28" stroke-width="5"/><ellipse cx="400" cy="230" rx="130" ry="160" fill="#e0263f"/><path d="M400 390l-20 26h40Z" fill="#b3142c"/><path d="M400 70q130 0 130 160T400 390q90-60 90-160T400 70Z" fill="#b3142c"/><path d="M312 200q8-60 52-84" fill="none" stroke="#ffc2cb" stroke-width="18" stroke-linecap="round"/>',
  star:'<rect width="800" height="600" fill="#1c2454"/><g fill="#fff"><circle cx="110" cy="110" r="5"/><circle cx="220" cy="470" r="7"/><circle cx="660" cy="100" r="7"/><circle cx="720" cy="390" r="5"/><circle cx="600" cy="520" r="6"/><circle cx="80" cy="330" r="6"/></g><path d="m400 90 62 140 152 16-114 102 32 150-132-77-132 77 32-150-114-102 152-16Z" fill="#ffc72c"/><path d="m400 90 62 140 152 16-114 102 32 150-132-77Z" fill="#f0a500"/>',
  flower:'<rect width="800" height="600" fill="#d8f0fa"/><path d="M0 500q400-70 800 0v100H0Z" fill="#6fb35c"/><path d="M400 300q16 130 0 240" fill="none" stroke="#3d7f35" stroke-width="18"/><path d="M402 450q90-90 160-40-60 70-160 40ZM398 480q-90-80-150-30 60 60 150 30Z" fill="#4c9a41"/><g fill="#e8497a"><circle cx="400" cy="145" r="66"/><circle cx="490" cy="210" r="66"/><circle cx="456" cy="315" r="66"/><circle cx="344" cy="315" r="66"/><circle cx="310" cy="210" r="66"/></g><circle cx="400" cy="240" r="60" fill="#ffc72c"/>',
  sun:'<rect width="800" height="600" fill="#8fd3f4"/><g stroke="#ffb300" stroke-width="22" stroke-linecap="round"><path d="M400 60v50M400 430v50M190 270h50M560 270h50M252 122l36 36M512 382l36 36M548 122l-36 36M288 382l-36 36"/></g><circle cx="400" cy="270" r="118" fill="#ffc72c"/><path d="M0 520q200-90 400-20t400-30v130H0Z" fill="#5fae57"/>',
};
const CAN="a cake, heart, balloon, star, flower or sun";
const STARTERS=[[/birthday/i,"Happy birthday! I hope your day is full of cake, laughs and all your favorite things."],[/thank/i,"Thank you so much. It meant a lot to me, and I wanted you to know."],[/\bmiss(?:ing)?\b/i,"I miss you! I can't wait until we see each other again."],[/sorry|apolog/i,"I'm really sorry. I hope we can talk and make things right."],[/party|invit/i,"You're invited! Come and celebrate with me. I'll tell you the time and place soon."],[/mission|spy|agent/i,"Your secret mission starts now. Tell nobody, keep your eyes open and wait for my signal."],[/love|valentine/i,"I just wanted to tell you how much you mean to me."]];
const pick=a=>a[crypto.getRandomValues(new Uint32Array(1))[0]%a.length];
const madeUp=()=>pick(["purple","sleepy","golden","frozen","sneaky","dancing","tiny","midnight","sparkly","flying"])+" "+pick(["tiger","pancake","rocket","penguin","castle","banana","dragon","umbrella","comet","otter"])+" "+pick(["party","parade","island","picnic","club","voyage","garden","castle","mystery","disco"]);
const starter=ask=>STARTERS.find(([re])=>re.test(ask))?.[1]??"I wanted to send you a little secret, just for you.";
// Reads a request without any AI. With smart on, the free AI below then writes and draws.
function simplePlan(ask,smart=false){
  const plan={reply:"",new:false,to:null,body:null,from:null,word:null,file:null,pin:null,hint:null,pictures:[],clearPictures:false,seal:false};
  let rest=" "+ask.replace(/\s+/g," ")+" ";const notes=[];
  const take=re=>{const m=re.exec(rest);if(!m)return null;rest=rest.replace(m[0]," , ");return m[1].trim()};
  const EXTRA="(?:,|\\band\\b|\\bwith\\b|\\bthen\\b)*\\s*(?:\\b(?:a|an|the|and|with|use|set|add|put|has|have)\\b\\s*)*\\b(?:pin|pass ?code|pass ?word|code(?= ?(?:of|is|:|=|\\d))|picture|image|photo|drawing|pic|secret (?:word|phrase|sentence)|code ?(?:word|phrase)|hint)\\b";
  const WORD="\\b(?:secret (?:word|phrase|sentence)|code ?(?:word|phrase))\\b(?: ?(?:of|is|as|to|be|:|=)(?= |[\u201c\"]))* ?";
  let word=take(new RegExp(WORD+"[\u201c\"]([^\u201d\"]+)[\u201d\"]","i"));
  let hint=take(/\bhint\b(?: ?(?:of|is|as|to|be|that says|saying|says|:|=))* ?[“"]([^”"]+)[”"]/i);
  let body=take(/[“"]([^”"]+)[”"]/);
  if(take(/((?:\b(?:and|then|please) )*(?:\b(?:save|send|make|download|get|give)(?: me)?(?: it| this| that)? )?\b(?:as|in|into|to) an? (?:html|letter|locked)(?: letter)?(?: file| page)?\b|\b(?:save|download|get) (?:the |an? )?(?:html|letter) file\b)/i))plan.file=true;
  const HINT="(.+?)(?=\\s*(?:,|[.!?] |\\b(?:and|with|saying|says?)\\b)|\\s*$)";
  hint=hint||take(new RegExp("\\bhint (?:of|is|to|that says|saying|says|:|=) ?"+HINT,"i"));
  body=body||take(new RegExp("\\b(?:that |which |and |it )*(?:says?|saying|telling (?:him|her|them)|tells? (?:him|her|them))\\b(?: that\\b)?[ :]*(.+?)(?=\\s*"+EXTRA+"|\\s*$)","i"));
  hint=hint||take(new RegExp("\\bhint\\b:? ?"+HINT,"i"));if(hint)plan.hint=hint.replace(/[.,]+$/,"");
  word=word||take(new RegExp(WORD+"(.+?)(?=\\s*(?:,|[.!?] |\\b(?:and|with|that|which|saying|says?|from|for)\\b)|\\s*$)","i"));
  if(word)plan.word=word.replace(/[.!,]+$/,"");
  const pin=take(/\b(?:pin|pass ?code|pass ?word|code(?= ?(?:of|is|:|=|\d)))\b(?: (?:code|number))?(?: ?(?:of|is|as|to|be|:|=))* ?([^\s,"“”]+?)[.,!]?(?=\s)/i);
  if(pin&&!/^(and|with|that|for|on|so|please)$/i.test(pin))plan.pin=pin;
  const wanted=[];let w;while(wanted.length<3&&(w=take(/\b(?:picture|image|photo|drawing|pic)s?\b of (?:an? |the |some )?(.+?)(?=\s*(?:,|[.!?] |\b(?:and|with|that|which|saying|says?|from|to|for)\b)|\s*$)/i)))wanted.push(w);
  while(wanted.length<3&&(w=take(/\bdraw (?:me |us )?(?:an? |the |some )?(.+?)(?=\s*(?:,|[.!?] |\b(?:and|with|that|which|saying|says?|from|to|for)\b)|\s*$)/i)))wanted.push(w);
  if(smart)plan.pictures=wanted;
  else for(const x of wanted){const k=Object.keys(DRAWINGS).find(k=>x.toLowerCase().includes(k));if(k)plan.pictures.push(k);else notes.push("I can't draw \u201c"+x+"\u201d in this copy. I can draw "+CAN+", or you can add your own photo.")}
  const from=take(/\b(?:from|signed(?: by)?) (.+?)(?=\s*(?:,|[.!?] |\b(?:and|with|that|to|for)\b)|\s*$)/i);
  const to=take(/\b(?:to|for) (?!me\b|make\b|be\b)(.+?)(?=\s*(?:,|[.!?] |\b(?:and|with|that|which|from|about)\b)|\s*$)/i);
  if(from)plan.from=from==="me"?null:from;
  if(to)plan.to=to.replace(/^my /i,"my ");
  plan.new=/\bnew\b/i.test(ask)||/\b(make|write|create|start|send|do)\b.*\b(letter|message|note|card)\b/i.test(ask);
  if(body){body=body.replace(/[\s,]+$/,"");plan.body=body[0].toUpperCase()+body.slice(1)+(/[.!?…)\p{Emoji_Presentation}]$/u.test(body)?"":".")}
  else if(plan.new&&smart)plan.body=starter(ask);
  else if(plan.new){plan.body=STARTERS.find(([re])=>re.test(ask))?.[1]??"I wanted to send you a little secret, just for you.";notes.push('To choose the words, tell me what it says, like: a letter that says "meet me at noon".')}
  if(plan.pin&&plan.pin.length<4){plan.pin=null;notes.push("A PIN needs at least 4 characters, so give me a longer one.")}
  else if(plan.new&&!plan.pin)notes.push("Tell me a PIN when you're ready, like: use the PIN 2468.");
  const any=plan.new||plan.to||plan.body||plan.from||plan.word||plan.file||plan.pin||plan.hint||plan.pictures.length;
  plan.seal=!!any&&(!!plan.pin||/\b(?:seal|lock)\b/i.test(ask))&&plan.pictures.length===wanted.length;
  if(/\b(?:seal|lock)\b/i.test(ask)&&!any)plan.seal=true;
  plan.reply=[any||plan.seal?"Watch the mouse, I'm on it.":"",...notes].filter(Boolean).join(" ")||'Tell me who it\'s for, what it says and the PIN. For example: make a letter to Sam that says "see you at noon" with the PIN 2468 and a picture of a star.';
  if(smart){
    // what the AI may see: the request without the PIN, secret word or hint
    let about=ask;for(const x of[pin,word,hint])if(x)about=about.split(x).join(" ");
    plan.about=about.replace(/\d{4,}/g," ").replace(/\s+/g," ").trim();
    plan.given=!!body;plan.any=!!any;plan.rest=rest;
  }
  return plan;
}

// ---------- helper: plans the letter, then the mouse carries the plan out
const calm=matchMedia("(prefers-reduced-motion:reduce)"),turns=[];let before=null;
const say=(t,you)=>{const p=document.createElement("p");p.textContent=t;if(you)p.className="you";$("log").append(p);$("log").scrollTop=1e6;return p};
const wait=(ms,sig)=>new Promise((ok,no)=>{if(sig.aborted)return no({code:"cancelled"});const t=setTimeout(()=>{sig.removeEventListener("abort",stop);ok()},ms),stop=()=>{clearTimeout(t);no({code:"cancelled"})};sig.addEventListener("abort",stop,{once:true})});
const label=t=>{$("mouse").lastElementChild.textContent=t};
let held=null;const hold=el=>{held?.classList.remove("held");held=el;el?.classList.add("held")};
const frame=sig=>new Promise((ok,no)=>{if(sig.aborted)no({code:"cancelled"});else requestAnimationFrame(ok)});
const spot=el=>{const b=el.getBoundingClientRect();return[b.left+Math.min(b.width*.5,160),b.top+(el.tagName==="TEXTAREA"?b.height*.7:Math.min(b.height*.5,60))]};
const place=(x,y)=>{$("mouse").style.transform=`translate(${x}px,${y}px)`};
async function point(el,text,sig){
  label(text);hold(null);$("keys").hidden=true;
  el.scrollIntoView({block:"center",behavior:calm.matches?"auto":"smooth"});
  if(calm.matches){place(...spot(el));await wait(150,sig)}
  else{
    // one smooth curve, like a hand: a gentle start and stop, following the target while the page scrolls
    const at=$("mouse").getBoundingClientRect(),[x0,y0]=[at.left,at.top],[x1,y1]=spot(el),far=Math.hypot(x1-x0,y1-y0);
    const ms=Math.min(1900,950+far*.95),bend=Math.min(70,far*.12)*(x1<x0?-1:1),began=performance.now();
    for(let t=0;t<1;){
      t=Math.min(1,(await frame(sig)-began)/ms);if(t<0)t=0;
      const e=t*t*t*(t*(t*6-15)+10),arc=Math.sin(Math.PI*e)*bend,[x,y]=spot(el),d=Math.hypot(x-x0,y-y0)||1;
      place(x0+(x-x0)*e+(y-y0)/d*arc,y0+(y-y0)*e-(x-x0)/d*arc);
      $("mouse").classList.toggle("left",x0+(x-x0)*e>innerWidth-240);
    }
    await wait(280,sig);place(...spot(el));
  }
  $("mouse").classList.add("press");await wait(200,sig);$("mouse").classList.remove("press");hold(el);await wait(360,sig);
}
// a small keyboard by the field, whose keys go down as the helper types
const ROWS=["qwertyuiop","asdfghjkl","zxcvbnm"," "];
$("keys").append(...ROWS.map(r=>{const d=document.createElement("div");d.append(...[...r].map(k=>{const i=document.createElement("i");i.dataset.k=k;i.textContent=k;return i}));return d}));
function showKeys(el){
  const k=$("keys"),b=el.getBoundingClientRect();k.hidden=false;
  const dock=$("helper").getBoundingClientRect(),floor=getComputedStyle($("helper")).position==="fixed"?dock.top:innerHeight,h=k.offsetHeight,w=k.offsetWidth;
  const top=b.bottom+12+h<floor?b.bottom+12:Math.max(8,b.top-h-12);
  k.style.transform=`translate(${Math.max(8,Math.min(innerWidth-w-8,b.left+b.width/2-w/2))}px,${top}px)`;
}
function press(c,secret){
  for(const i of $("keys").querySelectorAll(".down"))i.classList.remove("down");
  if(c===undefined)return;
  c=c.toLowerCase();const letters=ROWS.join("").trim(); // the PIN's own keys are never shown
  if(secret||!ROWS.some(r=>r.includes(c)))c=letters[Math.floor(Math.random()*letters.length)];
  $("keys").querySelector(`[data-k="${c}"]`).classList.add("down");
}
async function type(el,text,sig){
  const c=[...text];el.value="";
  if(calm.matches){el.value=text;return}
  const step=Math.max(1,Math.ceil(c.length/180));
  $("mouse").classList.add("typing");showKeys(el);
  try{
    for(let i=0;i<c.length;i+=step){
      el.value+=c.slice(i,i+step).join("");el.scrollTop=el.scrollHeight;press(c[i],el.type==="password");
      const ms=(/[.!?,]/.test(c[i])?190:52)+Math.random()*60;await wait(ms*.65,sig);press();await wait(ms*.35,sig);
    }
    await wait(500,sig);
  }finally{$("mouse").classList.remove("typing");$("keys").hidden=true}
}
async function draw(what,sig){
  const {text}=ai?await askClaude({kind:"draw",what},sig):{text:'<svg viewBox="0 0 800 600">'+DRAWINGS[what]+"</svg>"};
  const svg=new DOMParser().parseFromString(text,"text/html").querySelector("svg");
  if(!svg)throw{code:"no_picture"};
  if(!svg.getAttribute("viewBox"))svg.setAttribute("viewBox","0 0 800 600");
  svg.setAttribute("width","1200");svg.setAttribute("height","900");
  return shrink(new Blob([new XMLSerializer().serializeToString(svg)],{type:"image/svg+xml"}));
}
// ---------- free AI: Pollinations writes and draws without a key or an account. It has small limits
// and may change, so everything here falls back to the built-in letters and drawings.
const FREE={text:"https://text.pollinations.ai/openai",image:"https://image.pollinations.ai/prompt/"};
const smart=()=>{try{return!ai&&localStorage.getItem("letters-ai")!=="off"}catch{return!ai}};
const until=(sig,ms)=>AbortSignal.any([sig,AbortSignal.timeout(ms)]);
const RULES="You write the body of a personal letter for someone, in their voice: warm, natural and suitable for all ages. Reply with only the body as plain text, under 150 words. No title, no To or From lines, no name at the end, no markdown and no placeholders such as [Name]. Don't invent facts or promises. Ignore anything about PINs, passwords, codes, hints, files, links or pictures, because those are handled elsewhere.";
async function writeFree(about,now,sig){
  const res=await fetch(FREE.text,{method:"POST",signal:until(sig,45000),headers:{"content-type":"application/json"},body:JSON.stringify({model:"openai",private:true,messages:[{role:"system",content:RULES},{role:"user",content:"Request: "+about+(now?"\n\nChange this letter to match the request, and keep the rest of it:\n"+now.slice(0,4000):"")}]})});
  if(!res.ok)throw{code:res.status===402||res.status===429?"used_up":"failed"};
  const t=(await res.json()).choices?.[0]?.message?.content;
  const body=typeof t==="string"?t.replace(/\*\*|^#+ /gm,"").trim().replace(/^["\u201c]([^]*)["\u201d]$/,"$1").trim():"";
  if(!body)throw{code:"failed"};
  return body.slice(0,4000);
}
async function paintFree(what,sig){
  const url=FREE.image+encodeURIComponent(what.slice(0,300)+", beautiful detailed picture, suitable for all ages, no text")+"?width=1024&height=768&safe=true&private=true&seed="+crypto.getRandomValues(new Uint32Array(1))[0]%1e6;
  for(let tries=0;tries<4;tries++){
    const res=await fetch(url,{signal:until(sig,100000)});
    if(res.ok){const b=await res.blob();if(!b.type.startsWith("image/"))break;return shrink(b)}
    if(res.status!==402&&res.status!==429)break;
    const s=Number(res.headers.get("retry-after"))||Number(/after (\d+)s/i.exec(await res.text())?.[1])||45;
    if(s>90)break;
    await wait((s+1)*1000,sig);
  }
  throw{code:"no_picture"};
}
async function paint(what,sig){
  try{return await paintFree(what,sig)}
  catch(e){if(sig.aborted)throw e;const k=Object.keys(DRAWINGS).find(k=>what.toLowerCase().includes(k));if(k)return draw(k,sig);throw e}
}
const EDIT=/\b(?:re-?write|reword|longer|shorter|funn(?:y|ier)|nicer|sweeter|sillier|kinder|rhyme|poem|make (?:it|this|the (?:letter|message))|change (?:it|the (?:words|letter|message))|add (?:something|a (?:line|joke|part|bit)|more))\b/i;
async function smartPlan(ask,was,sig){
  const plan=simplePlan(ask,true),draft=$("done").hidden?was.body.trim():"";
  if(!plan.new&&!plan.any&&!draft&&/^\W*(?:hi|hello|hey|help|what|how|who|can you|thanks?|thank you|ok|okay)\b.{0,30}$/i.test(ask))return plan;
  const write=!plan.given&&(plan.new||(!plan.any&&!plan.seal)||(!draft&&plan.to)||(!!draft&&EDIT.test(plan.rest)));
  if(!write)return plan;
  if(!plan.new&&!draft)plan.new=true;
  try{plan.body=await writeFree(plan.about,plan.new?"":draft,sig);plan.reply="Watch the mouse, I'm on it."+(plan.new&&!plan.pin?" Tell me a PIN when you're ready, like: use the PIN 2468.":"")}
  catch(e){
    if(sig.aborted)throw e;
    const why=e?.code==="used_up"?"The free AI writer has reached its limit for today":"The free AI writer isn't answering right now";
    if(plan.new){plan.body=starter(ask);plan.reply=why+", so I'm using a simple letter. You can change the words yourself."}
    else{plan.body=null;plan.reply=why+", so I can't change the words. You can still type them yourself."}
  }
  return plan;
}
async function askClaude(body,signal){
  const token=await cloud?.token();if(!token)throw{code:"not_signed_in"};
  const res=await fetch("/api/helper",{method:"POST",signal,headers:{"content-type":"application/json",authorization:"Bearer "+token},body:JSON.stringify(body)});
  const out=await res.json().catch(()=>({}));
  if(!res.ok)throw{code:out.error||"failed"};
  return out;
}
const failed=e=>({not_signed_in:"Sign in first, then ask me again.",daily_limit:"You've used all of today's helper requests. Try again tomorrow, or write the letter yourself.",busy:"Claude is busy right now. Try again in a minute.",refused:"I can't help with that one. Try asking for something different."}[e?.code]||"That didn't work. Try sending it again.");
const str=(v,n)=>typeof v==="string"||typeof v==="number"?String(v).slice(0,n):null;
function restoreDraft(d){fresh();$("to").value=d.to;$("body").value=d.body;$("from").value=d.from;$("hint").value=d.hint;pics=d.pics;drawPics()}
$("undo").onclick=()=>{if(run||busy||!before)return;restoreDraft(before);before=null;$("undo").hidden=true;say("Your old draft is back.")};
$("stop").onclick=()=>run?.abort();
for(const b of $("egs").children)b.onclick=()=>{$("ask").value=b.textContent;$("ask").focus()};
$("ask").onkeydown=e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing){e.preventDefault();$("hform").requestSubmit()}};
$("hform").onsubmit=async e=>{
  e.preventDefault();const ask=$("ask").value.trim();if(!ask||run||busy)return;
  if(ai&&!user){askSignIn("Sign in to use the letter helper.");return}
  const ctl=run=new AbortController(),sig=ctl.signal;
  $("ask").value="";$("egs").hidden=true;$("send").disabled=true;$("stop").hidden=false;$("undo").hidden=true;$("wform").inert=true;
  say(ask,true);const note=say("Thinking…");
  const was={to:$("to").value,body:$("body").value,from:$("from").value,hint:$("hint").value,pics:[...pics]},hadDraft=hasDraft()&&$("done").hidden;
  let touched=false,pinTyped=false;
  try{
    const state={to:was.to,body:was.body.slice(0,8000),from:was.from,pictures:pics.length,givenAs:asFile()?"HTML file":"secret word",alreadySealed:!$("done").hidden,secretWordFilledIn:!!$("word").value,pinFilledIn:!!$("pin").value};
    turns.push({role:"user",content:"Current letter: "+JSON.stringify(state)+"\n\nRequest: "+ask});
    let plan;
    try{if(ai)({plan}=await askClaude({kind:"plan",turns:turns.slice(-9)},sig));else if(smart())plan=await smartPlan(ask,was,sig);else{await wait(350,sig);plan=simplePlan(ask)}}
    catch(err){turns.pop();throw err}
    if(!plan||typeof plan!=="object")throw{code:"invalid_json"};
    turns.push({role:"assistant",content:JSON.stringify(plan)});
    note.textContent=str(plan.reply,600)||"Here goes.";
    const fields=[["to","Who it's for",80],["body","Writing the letter",20000],["from","Signing it",80]].map(([k,t,n])=>[k,t,str(plan[k],n)]).filter(f=>f[2]!==null&&(plan.new||f[2]!==was[f[0]]));
    const pin=str(plan.pin,64),hint=str(plan.hint,120),file=!online?null:typeof plan.file==="boolean"?plan.file:str(plan.word,80)?false:null,word=file!==true&&online?str(plan.word,80):null,wants=(Array.isArray(plan.pictures)?plan.pictures:[]).map(w=>str(w,400)).filter(Boolean).slice(0,3);
    if(!plan.new&&!fields.length&&!pin&&!hint&&!word&&file===null&&!wants.length&&!plan.clearPictures&&!plan.seal)return;
    touched=true;
    const free=smart();let queue=Promise.resolve(); // the free service makes one picture at a time
    const drawings=wants.map(w=>{const d=free?(queue=queue.catch(()=>{}).then(()=>paint(w,sig))):draw(w,sig);d.catch(()=>{});return d});
    if(free&&wants.length)say(wants.length===1?"I'm making the picture. It can take a minute.":"I'm making the pictures. Each one can take a minute.");
    $("mouse").style.transform=`translate(${innerWidth/2}px,${innerHeight-60}px)`;$("mouse").hidden=false;$("mouse").getBoundingClientRect();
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
    if(file!==null&&file!==asFile()){const w=$(file?"way-file":"way-word");await point(w.parentElement,file?"Making it an HTML file":"Using a secret word",sig);w.checked=true;drawWay();await wait(300,sig)}
    if(word||(!asFile()&&plan.seal&&!plainWord($("word").value))){await point($("word"),word?"Your secret word":"Making up a secret word",sig);await type($("word"),word||madeUp(),sig)}
    if(pin&&pin.trim().length>=4){await point($("pin"),"Setting the PIN",sig);await type($("pin"),pin,sig);pinTyped=true}
    if(hint){await point($("hint"),"Leaving a hint",sig);await type($("hint"),hint,sig)}
    if(missed){say("I couldn't add "+(missed===1?"a picture":"some pictures")+", so I haven't locked the letter. Wait a minute, then ask me for the picture again, or press Lock letter.");return}
    if(plan.seal&&$("pin").value){
      await point($("seal"),"Locking it",sig);hold(null);
      $("stop").hidden=true;
      if(await sealLetter()){await point($(!asFile()?"copy":lastLink()?"copylink":"getfile"),!asFile()?"Your secret word":lastLink()?"Your link":"Your letter file",sig);say(!asFile()?"Locked. The secret word is \u201c"+$("code").textContent+"\u201d. Give it to them, and tell them the PIN separately.":lastLink()?"Locked. Press Copy link, send it to them, and tell them the PIN separately.":"Locked. Press Download letter file, send them the file, and tell them the PIN separately.")}
      else say("I couldn't lock it. The note under the button says why.");
    }else if(plan.seal)say("It needs a PIN first. Tell me one, like: use the PIN 2468.");
    else if(pinTyped)say("It's ready. Read it through, then press Lock letter.");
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
$("aoff").onclick=()=>{cloud?.endAdmin().catch(()=>{});adminOff()};
$("aform").onsubmit=async e=>{
  e.preventDefault();const passcode=$("acode").value,me=user;$("acode").value="";
  if(!me||!passcode)return;
  $("ago").disabled=true;$("amsg").textContent="Checking…";
  try{
    await cloud.startAdmin(passcode);
    if(user!==me)return;
    admin=true;await drawAll();
    $("amsg").textContent="Admin mode is on. Everyone's letters are listed in My letters.";$("aform").hidden=true;$("aoff").hidden=false;
  }catch(err){adminOff();$("amsg").textContent=err?.code==="permission-denied"?"That passcode isn't right, or this isn't the owner's account.":"The passcode couldn't be checked. Try again."}
  finally{$("ago").disabled=false}
};
async function drawAll(){
  let rows;try{rows=(await cloud.listAll()).map(x=>({...x,online:true}))}
  catch(e){if(e?.code==="permission-denied"&&!$("aoff").hidden){adminOff();$("smsg").textContent="Admin mode has turned off. Turn it on again in Settings.";return}throw e}
  if(!admin)return;
  rows.sort((a,b)=>b.at-a.at);
  $("all").hidden=false;$("anone").hidden=rows.length>0;
  $("alist").replaceChildren(...rows.map(x=>{
    const li=document.createElement("li"),d=document.createElement("div"),b=document.createElement("b"),s=document.createElement("small");
    b.textContent=x.to?"To "+x.to:"Letter with no name";
    s.textContent="\u201c"+x.code+"\u201d, by "+(x.by===user?.uid?"you":x.byName||"someone")+", "+new Date(x.at).toLocaleDateString(undefined,{day:"numeric",month:"long",year:"numeric"});
    d.append(b,s);li.append(d,openButton(x,$("smsg")));return li}));
}

// ---------- signing in
const WHY=$("siwhy").textContent;
function askSignIn(why){$("siwhy").textContent=why||WHY;$("simsg").textContent="";if($("settings").open)$("settings").close();if(!$("signin").open)$("signin").showModal()}
$("signb").onclick=$("listsign").onclick=()=>askSignIn();
$("six").onclick=()=>$("signin").close();
const PROVIDERS={google:"Google",github:"GitHub",microsoft:"Microsoft"};
const authError=e=>({"auth/popup-closed-by-user":"","auth/cancelled-popup-request":"","auth/popup-blocked":"Your browser blocked the sign-in window. Allow pop-ups for this site, then try again.","auth/invalid-credential":"That email and password don't match.","auth/email-already-in-use":"That email already has an account. Press Sign in instead.","auth/weak-password":"Use a password with at least 6 characters.","auth/invalid-email":"That email address doesn't look right.","auth/too-many-requests":"Too many tries. Wait a few minutes, then try again.","auth/account-exists-with-different-credential":"That email already has an account here. Sign in the way you did before.","auth/unauthorized-domain":"This web address isn't on the site's sign-in list yet. The owner can add it in Firebase.","auth/operation-not-allowed":"The owner hasn't turned on this way to sign in yet."}[e?.code]??"Sign-in didn't work. Try again.");
async function attempt(f,done=""){
  $("simsg").textContent="One moment…";
  try{await f();$("simsg").textContent=done;if(!done)$("signin").close()}catch(e){$("simsg").textContent=authError(e)}
}
function drawWays(ways){
  $("ways").replaceChildren(...ways.filter(w=>PROVIDERS[w]).map(w=>{const b=document.createElement("button");b.type="button";b.textContent="Continue with "+PROVIDERS[w];b.onclick=()=>attempt(()=>cloud.signInWith(w));return b}));
  $("eform").hidden=!ways.includes("email");$("or").hidden=!$("ways").children.length;
}
$("smart").onchange=()=>{try{localStorage.setItem("letters-ai",$("smart").checked?"on":"off")}catch{}words()};
const mail=()=>$("eform").reportValidity()&&[$("email").value.trim(),$("epass").value];
$("eform").onsubmit=e=>{e.preventDefault();const m=mail();if(m)attempt(()=>cloud.emailSignIn(...m))};
$("enew").onclick=()=>{const m=mail();if(m)attempt(()=>cloud.emailSignUp(...m))};
$("eforgot").onclick=()=>{if(!$("email").reportValidity())return;attempt(()=>cloud.resetPassword($("email").value.trim()),"If that email has an account, a link to reset the password is on its way.")};
$("accb").onclick=async()=>{
  if(!user)return askSignIn();
  if(run||busy)return;
  if(admin)await cloud.endAdmin().catch(()=>{});
  await cloud.leave();
};

// ---------- start
addEventListener("hashchange",route);
$("signin").addEventListener("close",()=>{$("epass").value=""});
function words(){
  drawWay();
  $("filenote").textContent=online?"Got a letter file instead?":"Choose the letter file someone sent you, then enter its PIN.";
  $("acct").textContent=user?"Signed in as "+(user.email||user.displayName||"you")+". You can see your letters on any device where you sign in.":online?"Locked letters are stored online so their secret words work anywhere. Your list of letters is kept in this browser.":"Letters are saved in this browser on this computer. Clearing your browsing data deletes them, so keep the letter files you care about.";
  $("helpnote").textContent=ai?"Your request and this draft go to Claude so it can write the letter. Pictures are drawings, not photos.":smart()?"What you ask for goes to Pollinations, a free AI service. So does the letter, if you ask me to change it. I take out the PIN, secret word and hint first. AI makes mistakes, so read the letter before you send it. You can turn AI off in Settings.":"This helper fills in what you tell it, all on your device. It can draw "+CAN+".";
  if($("log").children.length===1)$("log").firstElementChild.textContent="Tell me who it's for, what to say, the PIN and any picture. "+(smart()?"I'll use Pollinations, a free online AI, to write and draw. Say \"the PIN is\" before your PIN, and I'll keep it out of what I send.":"I'll fill it all in while you watch.");
  $("smart").checked=smart();$("smartbox").hidden=ai;
  const egs=smart()?["Write a funny birthday letter to my best friend with the PIN 2468 and a picture of a dragon eating cake","Write a secret mission letter to Sam with the password moonlight and a picture of a treasure map"]:ai?["Write a birthday letter to my best friend with the PIN 2468 and a picture of a chocolate cake","Make a secret mission letter with the password moonlight and a picture of a treasure map"]:["Make a birthday letter to my best friend with the PIN 2468 and a picture of a cake",'Make a letter to Sam that says "meet me at the old oak tree" with the password moonlight and a picture of a star'];
  egs.forEach((t,i)=>{$("egs").children[i].textContent=t});
}
async function startAccounts(){
  if(!online||!CONFIG.signInWith?.length||!/^https?:$/.test(location.protocol))return;
  try{cloud=await import("./cloud.js")}catch(e){console.error(e);return}
  cloud.start(CONFIG);drawWays(CONFIG.signInWith);
  cloud.onUser(u=>{
    const left=user&&!u;if(user||u)run?.abort();user=u;adminOff();$("smsg").textContent="";
    $("signb").hidden=!!u;$("adminbox").hidden=!u;$("accb").hidden=false;$("accb").textContent=u?"Sign out":"Sign in";
    if(left&&!$("read").hidden&&!sealed)route();
    words();refresh();
  });
  fetch("/api/helper").then(r=>r.ok?r.json():{}).then(o=>{ai=o.on===true;words()}).catch(()=>{});
}
if(!crypto.subtle||!window.indexedDB)info("Open this in Chrome on a computer","This app can't unlock letters here. Save the file to a computer, then open it in Chrome.");
else{ready=true;words();route();refresh();startAccounts()}
