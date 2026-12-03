import test from 'node:test';
import assert from 'node:assert/strict';
import {labelCrops, labelRegion} from '../src/label-image.js';
import {readLabelImage} from '../src/reports.js';
const bytes=new Uint8Array([0xff,0xd8,0xff]);
function service({fail=false}={}) {
 const transforms=[];
 return {transforms,info:async()=>({width:1000,height:2000}),input:()=>{
  const chain={transform: options=>{transforms.push(options);return chain;},output:async()=>{
   if(fail)throw Error('Images unavailable');
   return {response:()=>new Response(new Uint8Array([0xff,0xd8,1]))};
  }};return chain;
 }};
}
test('invalid geometry cannot crop away the image',async()=>{
 for(const value of [null,{box:[0,0,1001,800]},{box:[200,200,100,100]},{box:[0,0,NaN,500]},{box:[1,1,2,2]}])assert.equal(labelRegion(value),null);
 const images=service();
 assert.equal((await labelCrops(images,bytes,[{region:{box:[0,0,1001,800]}}])).length,2);
 assert.equal(images.transforms.length,6);
});
test('crop preserves margins, clips at edges, then rotates; at most three views',async()=>{
 const images=service();
 const crops=await labelCrops(images,bytes,[
  {region:{box:[0,500,500,1000],rotate:270}},
  {region:{box:[0,500,500,1000],rotate:270}},
  {region:{box:[500,0,1000,400],rotate:0}},
  {region:{box:[200,0,500,400],rotate:0}},
  {region:{box:[100,100,200,200],rotate:0}},
 ]);
 assert.equal(crops.length,3);
 assert.deepEqual(images.transforms[0],{trim:{left:0,top:920,right:460,bottom:0}});
 assert.deepEqual(images.transforms[1],{rotate:270});
 assert.deepEqual(images.transforms[2],{width:1600,height:1600,fit:'scale-down'});
});
test('image service failure and missing binding preserve original-only fallback',async()=>{
 const labels=[{region:{box:[0,0,900,900]}}];
 assert.deepEqual(await labelCrops(null,bytes,labels),[]);
 assert.deepEqual(await labelCrops(service({fail:true}),bytes,labels),[]);
});
test('recheck sends original plus cropped pixels without candidate dates',async()=>{
 const label={name:'Соус сырный',state:'ok',dateRows:['30.11.26, 11:13','03.12.26, 11:13'],temperature:'+2 +27',region:{box:[200,450,900,750],rotate:0}};
 const calls=[];
 const ctx={cfg:{aiModels:['vision']},images:service(),tg:{download:async()=>bytes},ai:{run:async(_,request)=>{
  calls.push(request);return JSON.stringify({items:[label]});
 }}};
 const [result]=await readLabelImage(ctx,'id','Прочитай этикетку','Фото');
 assert.equal(result.dateRowsAgreed,true);
 assert.equal(calls.length,2);
 const first=calls[0].messages[1].content,second=calls[1].messages[1].content;
 assert.equal(first.length,2);
 assert.equal(second.length,3);
 assert.deepEqual(second[1],first[1]);
 assert.notEqual(second[1].image_url.url,second[2].image_url.url);
 assert.match(second[0].text,/Не дублируй этикетки/);
 assert.doesNotMatch(second[0].text,/30\.11|03\.12/);
 assert.match(calls[0].messages[0].content,/переноситься на следующую строку/);
});
test('Gemini receives both views in its native image format',async()=>{
 const previous=globalThis.fetch,requests=[];
 const label={name:'Куриный поп корн',state:'ok',dateRows:['01.12.26, 18:12','03.12.26, 18:12'],temperature:'+2 +6',region:{box:[300,200,700,800],rotate:270}};
 globalThis.fetch=async(_,options)=>{
  requests.push(JSON.parse(options.body));
  return Response.json({candidates:[{content:{parts:[{text:JSON.stringify({items:[label]})}]}}]});
 };
 try {
  await readLabelImage({cfg:{geminiKey:'test',geminiModel:'test'},images:service(),tg:{download:async()=>bytes}},'id','','');
  assert.equal(requests.length,2);
  assert.equal(requests[1].contents[0].parts.length,3);
  assert.deepEqual(requests[1].contents[0].parts[1],requests[0].contents[0].parts[1]);
  assert.equal(requests[1].contents[0].parts[2].inline_data.mime_type,'image/jpeg');
 } finally {globalThis.fetch=previous;}
});

test('regions from another successful read remain available when the first has none',async()=>{
 const label={name:'Соус',state:'ok',dateRows:['30.11.26, 11:13','03.12.26, 11:13'],temperature:'+2 +6'};
 let first=0,second=0,images=service(),count=0;
 const ctx={cfg:{aiModels:['a','b']},images,tg:{download:async()=>bytes},ai:{run:async(model,request)=>{
  count++;
  if(model==='a'){first++;return JSON.stringify({items:[label]});}
  second++;return JSON.stringify({items:[{...label,temperature:'+2 +27',region:{box:[200,450,900,750]}}]});
 }}};
 await readLabelImage(ctx,'id','','');
 assert.equal(first,2);
 assert.equal(second,1);
 assert.equal(count,3);
 assert.ok(images.transforms.length);
});

test('no detected label uses overlapping portrait tiles; small images stay whole',async()=>{
 const images=service();
 assert.equal((await labelCrops(images,bytes,[])).length,2);
 assert.deepEqual(images.transforms[0],{trim:{left:0,top:0,right:0,bottom:704}});
 const small=service();small.info=async()=>({width:200,height:300});
 assert.deepEqual(await labelCrops(small,bytes,[]),[]);
});

test('provider rejecting multiple images retries the original photo',async()=>{
 const label={name:'Соус',state:'ok',dateRows:['30.11.26, 11:13','03.12.26, 11:13'],temperature:'+2 +6',region:{box:[200,400,850,700]}};
 const views=[];
 const ctx={cfg:{aiModels:['vision']},images:service(),tg:{download:async()=>bytes},ai:{run:async(_,request)=>{
  const count=request.messages[1].content.filter(part=>part.type==='image_url').length;views.push(count);
  if(count>1)throw Error('multiple images unsupported');
  return JSON.stringify({items:[label]});
 }}};
 const previous=console.warn;console.warn=()=>{};
 try {
  const [result]=await readLabelImage(ctx,'id','','');
  assert.deepEqual(views,[1,2,1]);
  assert.equal(result.dateRowsAgreed,true);
 } finally {console.warn=previous;}
});
