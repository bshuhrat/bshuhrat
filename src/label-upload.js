import { enqueueLabelPhoto, labelZone, readUploadedLabelImage, undoLastLabelPhoto } from "./labels.js";

const enc=new TextEncoder();
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json","cache-control":"no-store"}});
async function hmac(key,body) {
 const k=await crypto.subtle.importKey("raw",key,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return new Uint8Array(await crypto.subtle.sign("HMAC",k,enc.encode(body)));
}
// Telegram Mini App initData authentication. Only the authenticated session owner can upload.
export async function validateLabelInitData(raw,token,now=Date.now()) {
 try {
  const p=new URLSearchParams(raw), hash=p.get("hash")||"";
  if(!/^[a-f0-9]{64}$/i.test(hash))return null;
  const keys=[...p.keys()];if(new Set(keys).size!==keys.length)return null;
  p.delete("hash");
  const check=[...p.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>k+"="+v).join("\n");
  const secret=await hmac(enc.encode("WebAppData"),token);
  const bytes=await hmac(secret,check);
  const actual=[...bytes].map(b=>b.toString(16).padStart(2,"0")).join("");
  let diff=0;for(let i=0;i<64;i++)diff|=actual.charCodeAt(i)^hash.toLowerCase().charCodeAt(i);
  if(diff)return null;
  const date=Number(p.get("auth_date"))*1000;
  if(!Number.isFinite(date)||date>now+60000||now-date>8*3600000)return null;
  const user=JSON.parse(p.get("user")||"null"), match=(p.get("start_param")||"").match(/^label_(\d+)(?:_(camera|gallery))?$/);
  if(!Number.isSafeInteger(user?.id)||!match)return null;
  return {userId:user.id,sessionId:Number(match[1]),mode:match[2]||"gallery"};
 } catch{return null;}
}
async function activeUploadSession(ctx,raw,token){
 const auth=await validateLabelInitData(raw,token);
 if(!auth)return null;
 const s=await ctx.db.one("SELECT s.*,r.items FROM label_sessions s JOIN checklist_runs r ON r.id=s.run_id WHERE s.id=? AND s.user_id=? AND s.status='active' AND r.status='open'",auth.sessionId,auth.userId);
 if(!s||!s.prompt_id||Date.now()-Date.parse(s.created_at)>8*3600000||(ctx.cfg.groupId&&s.chat_id!==ctx.cfg.groupId))return null;
 return {...s,uploadMode:auth.mode};
}
export async function handleLabelUploadStatus(ctx,req,token){
 if(!ctx.cfg.labelMiniApp)return json({error:"Загрузка не подключена."},403);
 let body;try{body=await req.json();}catch{return json({error:"Откройте камеру через кнопку Telegram."},400);}
 const s=await activeUploadSession(ctx,String(body?.initData||""),token);
 if(!s)return json({error:"Проверка закрыта. Откройте новую кнопку в Telegram."},403);
 const count=await ctx.db.one("SELECT COUNT(*) AS n FROM label_photos WHERE session_id=? AND status!='discarded'",s.id);
 const latest=await ctx.db.one("SELECT id,status,result_summary FROM label_photos WHERE session_id=? AND status!='discarded' ORDER BY id DESC LIMIT 1",s.id);
 const item=JSON.parse(s.items)[s.item_index];
 let result=null;try{result=JSON.parse(latest?.result_summary||"null");}catch{}
 return json({ok:true,zone:labelZone(item).name,count:count.n,limit:30,mode:s.uploadMode,latest:latest?{id:latest.id,status:latest.status,result}:null});
}
export async function handleLabelUpload(ctx,req,token){
 if(!ctx.cfg.labelMiniApp)return json({error:"Загрузка не подключена."},403);
 const size=Number(req.headers.get("content-length")||0);
 if(size>9*1024*1024)return json({error:"Фото слишком большое."},413);
 let data;try{data=await req.formData();}catch{return json({error:"Неверный файл."},400);}
 const s=await activeUploadSession(ctx,String(data.get("initData")||""),token);
 if(!s)return json({error:"Проверка закрыта. Откройте новую кнопку в Telegram."},403);
 const file=data.get("photo");
 if(!file||typeof file==="string"||file.size<1||file.size>8*1024*1024||!["image/jpeg","image/png"].includes(file.type))return json({error:"Выберите JPG или PNG до 8 МБ."},400);
 const n=await ctx.db.one("SELECT COUNT(*) AS n FROM label_photos WHERE session_id=? AND status!='discarded'",s.id);
 if(n.n>=30)return json({error:"Лимит 30 фото."},409);
 const form=new FormData();
 form.append("chat_id",String(s.chat_id));
 if(s.thread_id)form.append("message_thread_id",String(s.thread_id));
 form.append("reply_parameters",JSON.stringify({message_id:s.prompt_id,allow_sending_without_reply:true}));
 form.append("document",file,"label."+ (file.type==="image/png"?"png":"jpg"));
 form.append("disable_notification","true");
 // Keep the validated upload bytes for the immediate check. A cron retry can
 // still download the Telegram file if this Worker invocation is interrupted.
 const imageBytes=new Uint8Array(await file.arrayBuffer());
 const zone=labelZone(JSON.parse(s.items)[s.item_index]);
 // Begin OCR while Telegram stores the same photo. The result is committed
 // only after sendDocument succeeds and the photo has a database row.
 const preRead=s.uploadMode==="camera"&&ctx.deferLabelJob?
  readUploadedLabelImage(ctx,zone,imageBytes).catch(error=>{console.warn("Fast label OCR:",String(error));return null;}):null;
 const msg=await ctx.tg.safe("sendDocument",form);
 if(!msg?.document?.file_id)return json({error:"Не удалось отправить фото."},502);
 if(!(await enqueueLabelPhoto(ctx,s,msg,msg.document.file_id,s.uploadMode==="camera"?"mini_camera":"mini_gallery",imageBytes,preRead)))return json({error:"Фото не принято. Проверка закрыта или лимит."},409);
 return json({ok:true,count:n.n+1});
}
export async function handleLabelUploadUndo(ctx,req,token){
 if(!ctx.cfg.labelMiniApp)return json({error:"Загрузка не подключена."},403);
 let body;try{body=await req.json();}catch{return json({error:"Откройте проверку через Telegram."},400);}
 const s=await activeUploadSession(ctx,String(body?.initData||""),token);
 if(!s)return json({error:"Проверка закрыта. Откройте новую кнопку в Telegram."},403);
 const expectedPhotoId=Number.isSafeInteger(body?.expectedPhotoId)&&body.expectedPhotoId>0?body.expectedPhotoId:null;
 const result=await undoLastLabelPhoto(ctx,s,expectedPhotoId);
 return json(result,result.ok?200:409);
}
export function labelUploadPage(){
 const html=`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script src="https://telegram.org/js/telegram-web-app.js"></script><style>
 body{font:17px system-ui;margin:0;padding:16px;background:var(--tg-theme-bg-color,#fff);color:var(--tg-theme-text-color,#222)}
 h1{font-size:22px;margin:0 0 8px}#zone{font-weight:650;margin:0 0 10px}p{line-height:1.35;margin:10px 0}
 .action,button{display:block;width:100%;box-sizing:border-box;padding:17px;margin:10px 0;border:0;border-radius:14px;text-align:center;background:var(--tg-theme-button-color,#268bd2);color:var(--tg-theme-button-text-color,#fff);font:inherit;font-weight:650}
 button:disabled,.action.disabled{opacity:.5}.secondary{background:var(--tg-theme-secondary-bg-color,#e8e8e8);color:var(--tg-theme-text-color,#222)}
 input[type=file]{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}[hidden]{display:none!important}#status{white-space:pre-wrap;padding:12px;border-radius:12px;background:var(--tg-theme-secondary-bg-color,#f3f3f3);min-height:26px}#status.error{color:#b42318}
 #cameraView{position:relative;width:100%;height:min(62vh,600px);overflow:hidden;border-radius:16px;background:#111}#preview,#shot{width:100%;height:100%;object-fit:cover}#shot{object-fit:contain}
 #guide{position:absolute;left:5%;right:5%;top:31%;bottom:31%;border:3px solid #fff;border-radius:12px;box-shadow:0 0 0 100vmax #0008;pointer-events:none}
 #guide.ok{border-color:#28c76f}#guide.bad{border-color:#ed3545}#guide.review{border-color:#ffab2d}
 #scanBadge{position:absolute;left:5%;right:5%;bottom:5%;padding:10px;border-radius:10px;background:#111c;color:#fff;text-align:center;font-weight:700}
 #scanBadge.ok{background:#087d3c}#scanBadge.bad{background:#af1728}#scanBadge.review{background:#9e6100}
 #guide span{position:absolute;top:-37px;left:0;right:0;text-align:center;color:#fff;font-size:15px;text-shadow:0 1px 3px #000}
 .row{display:flex;gap:10px}.row button{flex:1}.hint{font-size:14px;opacity:.8}
 </style></head><body><h1>Фото маркировки</h1><p id="zone">Открываю проверку…</p>
 <section id="cameraPane" hidden><div id="cameraView"><video id="preview" autoplay playsinline muted></video><img id="shot" alt="Снятая маркировка" hidden><div id="guide"><span>Наклейка целиком внутри рамки</span></div><div id="scanBadge">Наведите камеру на маркировку</div></div>
 <button id="shutter" disabled>📷 Снять маркировку</button><div class="row"><button id="retry" class="secondary" hidden>↩️ Переснять</button><button id="send" hidden>Отправить фото</button></div><button id="rescan" class="secondary" hidden>↩️ Переснять маркировку</button>
 <label id="nativeCamera" class="action secondary" hidden>Обычная камера телефона<input id="camera" type="file" accept="image/*" capture="environment" disabled></label>
 <p class="hint">Для двух наклеек на одной ёмкости поместите обе в рамку.</p></section>
 <section id="galleryPane" hidden><p>Выберите фото этикетки. Можно выбрать несколько снимков сразу.</p><label class="action">🖼 Выбрать фото из альбома<input id="gallery" type="file" accept="image/*" multiple disabled></label></section>
 <p id="status" role="status" aria-live="polite">Проверяю доступ…</p><button id="undo" class="secondary" disabled>↩️ Удалить последнее фото</button><button id="close" class="secondary">Вернуться в чат</button><script>
 const app=window.Telegram?.WebApp;app?.ready();app?.expand?.();
 const byId=id=>document.getElementById(id);
 const status=byId("status"),zone=byId("zone"),camera=byId("camera"),gallery=byId("gallery"),inputs=[camera,gallery],close=byId("close"),undo=byId("undo"),rescan=byId("rescan"),preview=byId("preview"),shot=byId("shot"),guide=byId("guide"),shutter=byId("shutter"),retry=byId("retry"),send=byId("send"),scanBadge=byId("scanBadge");
 let ready=false,cameraMode=false,count=0,limit=30,stream=null,captured=null,shotUrl=null,scanTimer=null,scanBusy=false,lastFrame=null,stableFrame=null,needNewFrame=false,lastScanAt=0,latestSeen=0;
 function show(message,error=false){status.textContent=message;status.classList.toggle("error",error);}
 function markScan(kind,message){guide.classList.remove("ok","bad","review");scanBadge.classList.remove("ok","bad","review");if(kind){guide.classList.add(kind);scanBadge.classList.add(kind);}scanBadge.textContent=message;}
 function showResult(latest){
  if(!latest?.result)return false;
  const result=latest.result,kind=result.status;
  const label=kind==="ok"?"🟢 Маркировка в норме":kind==="bad"?"🔴 Маркировка не в норме":"🟠 Маркировка под вопросом";
  const names=(result.items||[]).map(x=>x.name).filter(Boolean).join(", ");
  markScan(kind,label);show(label+(names?" — "+names:"")+(kind==="review"?". Поднесите этикетку ближе: камера проверит новый кадр сама. «Переснять» заменит прежний снимок.":kind==="bad"?". Подробности отправлены в группу.":""));
  rescan.hidden=!cameraMode||kind!=="review";
  latestSeen=latest.id;return true;
 }
 async function checkResult(){
  const r=await fetch("/label-upload/status",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({initData:app.initData})});
  const data=await r.json();if(!r.ok||!data.ok)throw Error(data.error||"Проверка недоступна.");
  count=data.count;allow(!scanBusy);return data.latest;
 }
 async function waitResult(){
  let latest=null;
  for(let n=0;n<36;n++){
   latest=await checkResult();
   if(latest?.status==="done"&&showResult(latest))return;
   await new Promise(resolve=>setTimeout(resolve,n<12?350:1800));
  }
  latestSeen=latest?.id||0;rescan.hidden=!cameraMode||!latestSeen;
  markScan("review","🟠 Обработка продолжается");show("Ответ задержался. Можно переснять маркировку крупнее.");
 }
 function allow(enabled){inputs.forEach(input=>input.disabled=!enabled||count>=limit);shutter.disabled=!enabled||!stream||count>=limit;undo.disabled=!enabled||count<1;}
 async function openSession(){
  if(!app?.initData){show("Откройте камеру кнопкой в Telegram.",true);return;}
  try{
   const res=await fetch("/label-upload/status",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({initData:app.initData})});
   const data=await res.json();if(!res.ok||!data.ok)throw Error(data.error||"Проверка недоступна.");
   zone.textContent=data.zone;count=data.count;limit=data.limit;cameraMode=data.mode==="camera";ready=true;allow(true);
   if(data.mode==="camera"){
    byId("cameraPane").hidden=false;
    if(count<limit)await startCamera();
   }else{
    byId("galleryPane").hidden=false;
    if(count<limit){
     show("Отправлено фото: "+count+". Выберите снимки из альбома.");
     try{if(gallery.showPicker)gallery.showPicker();else gallery.click();}
     catch{try{gallery.click();}catch{}}
    }
   }
   if(data.latest?.status==="done")showResult(data.latest);
   if(count>=limit)show("Достигнут лимит "+limit+" фото. Вернитесь в чат.");
  }catch(error){show(String(error.message),true);}
 }
 function stopCamera(){if(scanTimer)clearInterval(scanTimer);scanTimer=null;stream?.getTracks().forEach(track=>track.stop());stream=null;preview.srcObject=null;shutter.disabled=true;}
 async function startCamera(){
  try{
   if(!navigator.mediaDevices?.getUserMedia)throw Error("Камера недоступна в Telegram на этом телефоне.");
   stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"},width:{ideal:3840},height:{ideal:2160}},audio:false});
   const track=stream.getVideoTracks()[0];
   try{if(track?.getCapabilities?.().focusMode?.includes("continuous"))await track.applyConstraints({advanced:[{focusMode:"continuous"}]});}catch{}
   preview.srcObject=stream;await preview.play();shutter.disabled=false;
   show("Наведите рамку на маркировку. Камера снимет чёткий кадр автоматически. Кнопка съёмки — запасной вариант.");
   scanTimer=setInterval(autoScan,450);
  }catch(error){stopCamera();byId("nativeCamera").hidden=false;show("Не удалось открыть камеру с рамкой. Нажмите «Обычная камера телефона».",true);}
 }
 function resetCapture(){
  if(shotUrl)URL.revokeObjectURL(shotUrl);
  shotUrl=null;captured=null;shot.removeAttribute("src");shot.hidden=true;preview.hidden=false;guide.hidden=false;
  shutter.hidden=false;retry.hidden=true;send.hidden=true;shutter.disabled=!stream||count>=limit;
 }
 function frameRect(){
   const view=preview.getBoundingClientRect(),frame=guide.getBoundingClientRect();
   const scale=Math.max(view.width/preview.videoWidth,view.height/preview.videoHeight);
   const offsetX=(preview.videoWidth*scale-view.width)/2,offsetY=(preview.videoHeight*scale-view.height)/2;
   const x=(frame.left-view.left+offsetX)/scale,y=(frame.top-view.top+offsetY)/scale,w=frame.width/scale,h=frame.height/scale;
   const left=Math.max(0,x-w*.08),top=Math.max(0,y-h*.08),right=Math.min(preview.videoWidth,x+w*1.08),bottom=Math.min(preview.videoHeight,y+h*1.08);
   return {left,top,right,bottom};
 }
 async function captureBlob(){
   if(!stream||!preview.videoWidth||!preview.videoHeight)throw Error("Камера ещё не готова.");
   const {left,top,right,bottom}=frameRect();
   const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(right-left));canvas.height=Math.max(1,Math.round(bottom-top));
   canvas.getContext("2d").drawImage(preview,left,top,right-left,bottom-top,0,0,canvas.width,canvas.height);
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.92));canvas.width=0;canvas.height=0;
   if(!blob)throw Error("Не удалось снять фото.");
   return blob;
 }
 async function takePicture(){
  if(!stream||!preview.videoWidth||!preview.videoHeight||scanBusy)return;
  try{
   const blob=await captureBlob();
   captured=blob;shotUrl=URL.createObjectURL(blob);shot.src=shotUrl;shot.hidden=false;preview.hidden=true;guide.hidden=true;
   shutter.hidden=true;retry.hidden=false;send.hidden=false;show("Проверьте: название и все даты видны. Отправьте фото или переснимите.");
  }catch(error){show(String(error.message),true);}
 }
 function sampleFrame(){
  if(!preview.videoWidth||!preview.videoHeight)return null;
  const {left,top,right,bottom}=frameRect(),canvas=document.createElement("canvas"),width=96,height=64;canvas.width=width;canvas.height=height;
  const context=canvas.getContext("2d",{willReadFrequently:true});context.drawImage(preview,left,top,right-left,bottom-top,0,0,width,height);
  const raw=context.getImageData(0,0,width,height).data,pixels=new Uint8Array(width*height);
  let sum=0,sumSquares=0,edges=0;
  for(let i=0;i<pixels.length;i++){const j=i*4;pixels[i]=(raw[j]*3+raw[j+1]*6+raw[j+2])/10;sum+=pixels[i];sumSquares+=pixels[i]*pixels[i];if(i%width)edges+=Math.abs(pixels[i]-pixels[i-1]);if(i>=width)edges+=Math.abs(pixels[i]-pixels[i-width]);}
  canvas.width=0;canvas.height=0;
  const mean=sum/pixels.length,variance=sumSquares/pixels.length-mean*mean;
  if(mean<30||mean>250||variance<120||edges/pixels.length<6)return null;
  return pixels;
 }
 function frameDifference(a,b){if(!a||!b)return Infinity;let delta=0;for(let i=0;i<a.length;i++)delta+=Math.abs(a[i]-b[i]);return delta/a.length;}
 async function autoScan(){
  if(!ready||!stream||scanBusy||captured||count>=limit||document.visibilityState==="hidden")return;
  let current;try{current=sampleFrame();}catch{return;}if(!current){stableFrame=null;if(!needNewFrame)markScan(null,"Наведите этикетку ближе и держите ровно");return;}
  if(needNewFrame){if(Date.now()-lastScanAt<1500||frameDifference(current,lastFrame)<8)return;needNewFrame=false;stableFrame=null;rescan.hidden=true;markScan(null,"Новая маркировка — держите камеру ровно");}
  if(!stableFrame||frameDifference(current,stableFrame)>6){stableFrame=current;return;}
  scanBusy=true;lastFrame=current;lastScanAt=Date.now();stableFrame=null;needNewFrame=true;allow(false);
  try{markScan(null,"Считываю маркировку…");show("Снимок отправлен на проверку. Ожидаю результат…");
   const blob=await captureBlob();if(await uploadFiles([blob]))await waitResult();
  }catch(error){markScan("review","🟠 Не удалось проверить");show(String(error.message),true);}
  finally{scanBusy=false;allow(true);}
 }
 async function prepare(file){
  const maxBytes=8*1024*1024;
  if(file.size<=maxBytes&&["image/jpeg","image/png"].includes(file.type))return file;
  let img;
  try{
   try{img=await createImageBitmap(file);}
   catch{
    const url=URL.createObjectURL(file);
    try{img=new Image();img.src=url;await img.decode();}
    finally{URL.revokeObjectURL(url);}
   }
  }catch{throw Error("Не удалось открыть снимок. Выберите JPG или PNG.");}
  try{
   const width=img.width,height=img.height,longSide=Math.max(width,height);
   for(const [limit,quality] of [[5000,.9],[4200,.86],[3200,.8]]){
    const ratio=Math.min(1,limit/longSide),canvas=document.createElement("canvas");
    canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
    canvas.getContext("2d").drawImage(img,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",quality));
    canvas.width=0;canvas.height=0;
    if(blob&&blob.size<=maxBytes)return blob;
   }
   throw Error("Снимок больше 8 МБ после обработки. Уменьшите файл.");
  }finally{img.close?.();}
 }
 async function uploadFiles(list){
  if(!ready||!list.length)return false;
  allow(false);send.disabled=true;close.disabled=true;let done=0;
  try{
   for(const f of list){
    if(count>=limit)throw Error("Достигнут лимит "+limit+" фото.");
    show("Отправляю фото "+(done+1)+" из "+list.length+"…");
    const data=new FormData(),photo=await prepare(f);data.append("initData",app.initData);data.append("photo",photo,photo.type==="image/png"?"photo.png":"photo.jpg");
    const r=await fetch("/label-upload",{method:"POST",body:data});const result=await r.json();if(!r.ok||!result.ok)throw Error(result.error||"Ошибка отправки.");
    done++;count=result.count;show("Отправлено фото: "+count+". Можно снять ещё.");
   }
   show("Отправлено: "+done+" фото. Проверяю маркировку…");
  }catch(error){show("Отправлено: "+done+" из "+list.length+". "+String(error.message),true);}
  finally{inputs.forEach(input=>input.value="");allow(ready&&!scanBusy);send.disabled=false;close.disabled=false;}
  return done===list.length;
 }
 inputs.forEach(input=>input.addEventListener("change",async event=>{try{if(await uploadFiles(Array.from(event.target.files||[])))await waitResult();}catch(error){show(String(error.message),true);}}));
 undo.onclick=async()=>{
  if(!ready||count<1)return;
  allow(false);close.disabled=true;
  try{
   const r=await fetch("/label-upload/undo",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({initData:app.initData})});
   const data=await r.json();if(!r.ok||!data.ok)throw Error(data.error||"Не удалось удалить фото.");
   count=data.count;latestSeen=0;rescan.hidden=true;needNewFrame=false;lastFrame=null;stableFrame=null;
   show(data.removed?"Последнее фото и его ответ удалены. Осталось: "+count+".":"Фото исключено из проверки, но Telegram не удалил сообщение. Удалите его вручную.",!data.removed);
  }catch(error){show(String(error.message),true);}
  finally{allow(ready);close.disabled=false;}
 };
 rescan.onclick=async()=>{
  if(!ready||!cameraMode||!latestSeen||scanBusy)return;
  scanBusy=true;rescan.disabled=true;allow(false);close.disabled=true;
  try{
   const r=await fetch("/label-upload/undo",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({initData:app.initData,expectedPhotoId:latestSeen})});
   const data=await r.json();if(!r.ok||!data.ok)throw Error(data.error||"Не удалось удалить предыдущий снимок.");
   count=data.count;latestSeen=0;rescan.hidden=true;needNewFrame=false;lastFrame=null;stableFrame=null;
   markScan(null,"Наведите камеру на маркировку");
   show(data.removed?"Предыдущий снимок удалён. Наведите рамку на маркировку — камера проверит её автоматически.":"Снимок исключён из проверки, но Telegram не удалил сообщение. Удалите его вручную и наведите камеру.",!data.removed);
  }catch(error){show(String(error.message),true);}
  finally{scanBusy=false;rescan.disabled=false;allow(true);close.disabled=false;}
 };
 shutter.onclick=takePicture;retry.onclick=()=>{resetCapture();show("Наведите рамку на маркировку и снимите ещё раз.");};
 send.onclick=async()=>{if(!captured||scanBusy)return;scanBusy=true;try{if(await uploadFiles([captured])){resetCapture();await waitResult();}}catch(error){show(String(error.message),true);}finally{scanBusy=false;allow(true);}};
 close.onclick=()=>{stopCamera();app?.close();};window.addEventListener("pagehide",stopCamera);openSession();
 </script></body></html>`;
 return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","referrer-policy":"no-referrer","x-content-type-options":"nosniff"}});
}
