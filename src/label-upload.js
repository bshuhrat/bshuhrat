import { enqueueLabelPhoto } from "./labels.js";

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
  const user=JSON.parse(p.get("user")||"null"), match=(p.get("start_param")||"").match(/^label_(\d+)$/);
  if(!Number.isSafeInteger(user?.id)||!match)return null;
  return {userId:user.id,sessionId:Number(match[1])};
 } catch{return null;}
}
export async function handleLabelUpload(ctx,req,token){
 if(!ctx.cfg.labelMiniApp)return json({error:"Загрузка не подключена."},403);
 const size=Number(req.headers.get("content-length")||0);
 if(size>9*1024*1024)return json({error:"Фото слишком большое."},413);
 let data;try{data=await req.formData();}catch{return json({error:"Неверный файл."},400);}
 const auth=await validateLabelInitData(String(data.get("initData")||""),token);
 if(!auth)return json({error:"Откройте загрузку через кнопку Telegram."},403);
 const s=await ctx.db.one("SELECT s.* FROM label_sessions s JOIN checklist_runs r ON r.id=s.run_id WHERE s.id=? AND s.user_id=? AND s.status='active' AND r.status='open'",auth.sessionId,auth.userId);
 if(!s||!s.prompt_id||Date.now()-Date.parse(s.created_at)>8*3600000||(ctx.cfg.groupId&&s.chat_id!==ctx.cfg.groupId))return json({error:"Проверка закрыта."},403);
 const file=data.get("photo");
 if(!file||typeof file==="string"||file.size<1||file.size>8*1024*1024||!["image/jpeg","image/png"].includes(file.type))return json({error:"Выберите JPG или PNG до 8 МБ."},400);
 const n=await ctx.db.one("SELECT COUNT(*) AS n FROM label_photos WHERE session_id=?",s.id);
 if(n.n>=30)return json({error:"Лимит 30 фото."},409);
 const form=new FormData();
 form.append("chat_id",String(s.chat_id));
 if(s.thread_id)form.append("message_thread_id",String(s.thread_id));
 form.append("reply_parameters",JSON.stringify({message_id:s.prompt_id,allow_sending_without_reply:true}));
 form.append("document",file,"label."+ (file.type==="image/png"?"png":"jpg"));
 const msg=await ctx.tg.safe("sendDocument",form);
 if(!msg?.document?.file_id)return json({error:"Не удалось отправить фото."},502);
 if(!(await enqueueLabelPhoto(ctx,s,msg,msg.document.file_id)))return json({error:"Фото не принято. Проверка закрыта или лимит."},409);
 return json({ok:true});
}
export function labelUploadPage(){
 const html=`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script src="https://telegram.org/js/telegram-web-app.js"></script><style>body{font:17px system-ui;margin:20px;background:var(--tg-theme-bg-color,#fff);color:var(--tg-theme-text-color,#222)}button,label{display:block;width:100%;box-sizing:border-box;padding:16px;margin:12px 0;border:0;border-radius:12px;text-align:center;background:var(--tg-theme-button-color,#268bd2);color:var(--tg-theme-button-text-color,#fff);font:inherit}input{display:none}button:disabled{opacity:.5}#status{white-space:pre-wrap}</style></head><body><h3>Маркировки</h3><p>Для мелкого текста используйте крупный снимок одной этикетки. Фото отправляется файлом без сжатия Telegram.</p><label>📷 Камера<input id="camera" type="file" accept="image/*" capture="environment"></label><label>🖼 Выбрать фото<input id="gallery" type="file" accept="image/*" multiple></label><p id="status"></p><button id="close">Вернуться в чат</button><script>
 const app=window.Telegram?.WebApp;app?.ready();const status=document.getElementById("status"),inputs=[document.getElementById("camera"),document.getElementById("gallery")];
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
 async function upload(e){const list=Array.from(e.target.files||[]);if(!app?.initData){status.textContent="Откройте через кнопку в Telegram.";return;}inputs.forEach(i=>i.disabled=true);document.getElementById("close").disabled=true;let done=0;try{for(const f of list){const data=new FormData(),photo=await prepare(f);data.append("initData",app.initData);data.append("photo",photo,photo.type==="image/png"?"photo.png":"photo.jpg");const r=await fetch("/label-upload",{method:"POST",body:data});const result=await r.json();if(!r.ok||!result.ok)throw Error(result.error||"Ошибка");done++;status.textContent="Загружено: "+done+" / "+list.length;}}catch(err){status.textContent=String(err.message);}finally{inputs.forEach(i=>{i.disabled=false;i.value="";});document.getElementById("close").disabled=false;}}
 inputs.forEach(i=>i.addEventListener("change",upload));document.getElementById("close").onclick=()=>app?.close();
 </script></body></html>`;
 return new Response(html,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","referrer-policy":"no-referrer","x-content-type-options":"nosniff"}});
}
