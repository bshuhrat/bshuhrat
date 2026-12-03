import test from 'node:test';
import assert from 'node:assert/strict';
import {readLabelImage} from '../src/reports.js';
import {evaluateLabel,displayLabel} from '../src/labels.js';
const cold={role:'cold',dateRows:['01.12.26, 10:07','06.12.26, 10:07'],temperature:'+2 +6'};
const working={role:'working',dateRows:['02.12.26, 09:48','03.12.26, 09:48'],temperature:'+2 +27'};
const base={name:'Пицца-соус «Меркурий»',state:'ok',observedZone:'dough',productMatch:'unknown',visibleProduct:'',measuredTemp:null};
const separate=[{...base,dateRows:cold.dateRows,temperature:cold.temperature,region:{box:[100,300,500,700]}},{...base,dateRows:working.dateRows,temperature:working.temperature,region:{box:[500,300,900,700]}}];
const nested={...base,dateRows:[],temperature:'',sauceLabels:[working,cold]};
const now=Date.parse('2026-12-02T07:00:00Z'),zone={key:'dough',kind:'working'};
const ctxFor=run=>({cfg:{aiModels:['first','second']},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},ai:{run:async model=>JSON.stringify({items:run(model)})}});
test('two separate sauce stickers and a paired read reconcile into one product',async()=>{
 const reads=await readLabelImage(ctxFor(model=>model==='first'?separate:[nested]),'photo','','',{zoneKey:'dough'});
 assert.equal(reads.length,1);
 assert.deepEqual(reads[0].sauceLabels.map(label=>label.role),['cold','working']);
 assert.equal(reads[0].dateRowsAgreed,true);
 assert.equal(reads[0].temperatureAgreed,true);
 const result=evaluateLabel(reads[0],'Europe/Moscow',now,zone,now,null);
 assert.equal(result.sauceColdExpires,'2026-12-06T07:07:00Z');
 assert.equal(result.expires,'2026-12-03T06:48:00Z');
 assert.match(displayLabel(result,'Europe/Moscow',now),/🟢.*ПРОХОДИТ/);
});
test('an unconfirmed single sauce reading never becomes green or creates alarm',async()=>{
 const ctx=ctxFor(()=>[nested]);ctx.cfg.aiModels=['only'];
 let count=0;ctx.ai.run=async()=>JSON.stringify({items:[count++?{...nested,sauceLabels:[cold,{...working,dateRows:['02.12.26, 09:48','04.12.26, 09:48']}]}:nested]});
 const [read]=await readLabelImage(ctx,'photo','','',{zoneKey:'dough'});
 const result=evaluateLabel(read,'Europe/Moscow',now,zone,now,null);
 assert.equal(read.state,'unclear');
 assert.equal(result.alarm,null);
 assert.doesNotMatch(displayLabel(result,'Europe/Moscow',now),/🟢/);
});
test('a confirmed working expiry after cold expiry is red',async()=>{
 const late={...working,dateRows:['02.12.26, 09:48','07.12.26, 09:48']};
 const read={...nested,sauceLabels:[cold,late],dateRowsAgreed:true,expiryRowAgreed:true,temperatureAgreed:true};
 const result=evaluateLabel(read,'Europe/Moscow',now,zone,now,null);
 assert.equal(result.status,'critical');
 assert.equal(result.alarm,null);
 assert.match(displayLabel(result,'Europe/Moscow',now),/🔴.*НЕ ПРОХОДИТ/);
 assert.match(displayLabel(result,'Europe/Moscow',now),/Срок на раскатке .* позже холодильного/);
});
test('the same two stickers outside dough are left separate',async()=>{
 const reads=await readLabelImage(ctxFor(()=>separate),'photo','','',{zoneKey:'topping'});
 assert.equal(reads.length,2);
});
test('sauce pair is grouped beside another dough product',async()=>{
 const dough={name:'Тесто 30 см',state:'ok',dateRows:['01.12.26, 10:00','04.12.26, 10:00'],temperature:'+2 +27'};
 const reads=await readLabelImage(ctxFor(()=>[dough,...separate]),'photo','','',{zoneKey:'dough'});
 assert.equal(reads.length,2);
 assert.equal(reads[0].name,dough.name);
 assert.equal(reads[1].sauceLabels.length,2);
});
test('four same-name sauce stickers are not paired across containers',async()=>{
 const reads=await readLabelImage(ctxFor(()=>[...separate,...separate]),'photo','','',{zoneKey:'dough'});
 assert.equal(reads.length,4);
 assert.ok(reads.every(item=>!item.sauceLabels?.length));
});
test('distant stickers on different containers remain separate',async()=>{
 const far=[
  {...separate[0],region:{box:[0,0,180,180]}},
  {...separate[1],region:{box:[700,700,900,900]}},
 ];
 const reads=await readLabelImage(ctxFor(()=>far),'photo','','',{zoneKey:'dough'});
 assert.equal(reads.length,2);
 assert.ok(reads.every(item=>!item.sauceLabels?.length));
});
test('explicit shared-container observation allows pairing without boxes',async()=>{
 const visible=separate.map(({region,...item})=>({...item,sameContainer:true}));
 const reads=await readLabelImage(ctxFor(()=>visible),'photo','','',{zoneKey:'dough'});
 assert.equal(reads.length,1);
 assert.equal(reads[0].sauceLabels.length,2);
});
test('temperature printed in each sauce name does not split one product',async()=>{
 const named=separate.map((item,index)=>({
  ...item,name:`Пицца-соус «Меркурий» (${index?'+2 +27':'+2 +6'})`,temperature:''
 }));
 const reads=await readLabelImage(ctxFor(()=>named),'photo','','',{zoneKey:'dough'});
 assert.equal(reads.length,1);
 assert.equal(reads[0].name,'Пицца-соус «Меркурий»');
 assert.deepEqual(reads[0].sauceLabels.map(label=>label.role),['cold','working']);
});
test('duplicated root fields in a nested pair agree with two separate stickers',async()=>{
 const duplicated={...nested,dateRows:working.dateRows,temperature:working.temperature,
  unlabeledDates:false,expires:'2026-12-03 09:48',labelType:'working',
  name:'Пицца-соус «Меркурий» (+2 +27)'};
 const reads=await readLabelImage(ctxFor(model=>model==='first'?[duplicated]:separate),'photo','','',{zoneKey:'dough'});
 assert.equal(reads.length,1);
 assert.equal(reads[0].state,'ok');
 assert.equal(reads[0].dateRowsAgreed,true);
 assert.equal(reads[0].name,'Пицца-соус «Меркурий»');
 const result=evaluateLabel(reads[0],'Europe/Moscow',now,zone,now,null);
 assert.match(displayLabel(result,'Europe/Moscow',now),/🟢.*ПРОХОДИТ/);
});
test('one paired reading reconciles two unboxed stickers from another reader',async()=>{
 const unboxed=separate.map(({region,...item})=>item);
 const reads=await readLabelImage(ctxFor(model=>model==='first'?[nested]:unboxed),'photo','','',{zoneKey:'dough'});
 assert.equal(reads.length,1);
 assert.equal(reads[0].dateRowsAgreed,true);
 assert.equal(reads[0].temperatureAgreed,true);
 assert.match(displayLabel(evaluateLabel(reads[0],'Europe/Moscow',now,zone,now,null),'Europe/Moscow',now),/🟢.*ПРОХОДИТ/);
});
test('one paired reading cannot override visibly distant split stickers',async()=>{
 const far=[
  {...separate[0],region:{box:[0,0,180,180]}},
  {...separate[1],region:{box:[700,700,900,900]}},
 ];
 const reads=await readLabelImage(ctxFor(model=>model==='first'?[nested]:far),'photo','','',{zoneKey:'dough'});
 assert.equal(reads[0].state,'unclear');
});
test('two agreeing split readings still trigger a focused pair check',async()=>{
 const split=separate.map(({region,...item})=>item);
 const calls=[];
 const ctx={cfg:{aiModels:['first','second']},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},ai:{run:async model=>{
  calls.push(model);
  return JSON.stringify({items:calls.length===3?[nested]:split});
 }}};
 const reads=await readLabelImage(ctx,'photo','','',{zoneKey:'dough'});
 assert.deepEqual(calls,['first','second','first']);
 assert.equal(reads.length,1);
 assert.equal(reads[0].dateRowsAgreed,true);
 assert.match(displayLabel(evaluateLabel(reads[0],'Europe/Moscow',now,zone,now,null),'Europe/Moscow',now),/🟢.*ПРОХОДИТ/);
});
test('two split readings do not falsely confirm the sauce pair if recheck is also split',async()=>{
 const split=separate.map(({region,...item})=>item);
 let calls=0;
 const ctx={cfg:{aiModels:['first','second']},tg:{download:async()=>new Uint8Array([0xff,0xd8,0xff])},ai:{run:async()=>{calls++;return JSON.stringify({items:split});}}};
 const reads=await readLabelImage(ctx,'photo','','',{zoneKey:'dough'});
 assert.equal(calls,3);
 assert.equal(reads.length,2);
 assert.ok(reads.every(item=>!item.sauceLabels?.length));
 assert.ok(reads.every(item=>!displayLabel(evaluateLabel(item,'Europe/Moscow',now,zone,now,null),'Europe/Moscow',now).includes('🟢')));
});
