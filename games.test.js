import assert from 'node:assert/strict'
import test from 'node:test'
import {CityRoom} from './city-room.js'
import {GATES} from './games.js'
function harness(){
 let now=0
 const room=new CityRoom({now:()=>now})
 const tick=(ms=250)=>{now+=ms;room.tick()}
 function client(mode){
   const data=[]
   const p=room.open({send:text=>data.push(JSON.parse(text)),close(){}})
   const send=m=>room.message(p,JSON.stringify(m)),last=op=>data.filter(d=>d.op===op).at(-1)
   const cmd=(cmd,m)=>send({op:'match',cmd,mode:m})
   const move=(x,z,type=-1,y=0)=>send({op:'move',x,z,y,a:0,v:0,type,hp:100})
   send({op:'join',name:0,color:2})
   assert.equal(last('welcome').sports,1)
   cmd('sync')
   if(mode)cmd('join',mode)
   return {p,send,move,cmd,last,game:()=>last('match'),error:()=>last('matchError')?.reason,id:p.id}
 }
 return {client,tick,room}
}
test('separate lobbies, caps, membership, host migration, and blocking',()=>{
 const {room,client,tick}=harness()
 const t=Array.from({length:12},()=>client('tag')),r=Array.from({length:8},()=>client('race')),v=client()
 tick()
 assert.equal(v.last('matches').tag.count,12)
 assert.equal(v.last('matches').race.count,8)
 v.cmd('join','race');assert.equal(v.error(),'full')
 v.cmd('join','tag');assert.equal(v.error(),'full')
 v.cmd('join','wrong');assert.equal(v.error(),'mode')
 t[1].cmd('join','race');assert.equal(t[1].error(),'busy')
 t[1].cmd('start');assert.equal(t[1].error(),'host')
 room.leave(t[0].p);assert.equal(t[1].game().host,t[1].id)
 t[1].send({op:'block',id:t[2].id});tick()
 assert.equal(t[1].game().phase,'out')
 assert.equal(t[2].game().host,t[2].id)
 t[1].cmd('join','tag');assert.equal(t[1].error(),'blocked')
 assert.equal(r[0].game().players.length,8)
 assert.equal(t[2].game().players.length,10)
})
test('run a timed, server-scored tag game, recover crown, replay and leave',()=>{
 const {client,tick}=harness()
 const a=client('tag');a.cmd('start');assert.equal(a.error(),'players')
 const b=client('tag'),c=client('tag')
 a.cmd('start');assert.equal(a.game().left,5000)
 c.cmd('leave');assert.equal(a.game().phase,'lobby')
 a.cmd('start')
 const d=client('tag');assert.equal(d.error(),'running')
 a.move(258,-292);b.move(265,-292)
 tick(5000);assert.equal(b.game().phase,'play')
 for(let i=0;i<10;i++)tick()
 assert.equal(b.game().score[0],2.5)
 b.move(258,-293,2);tick();assert.equal(a.game().crown,a.id)
 b.move(258,-293);tick();assert.equal(a.game().crown,b.id)
 assert.equal(a.game().cooldown,2000)
 tick();assert.equal(a.game().crown,b.id)
 b.move(234,-310);for(let i=0;i<9;i++)tick()
 assert.equal(a.game().crown,a.id)
 for(let i=0;i<360;i++){if(i%65===0){a.cmd('sync');b.cmd('sync')}tick()}
 assert.equal(a.game().phase,'done')
 assert.ok(a.game().score[0]>80)
 const id=b.game().round
 a.cmd('rematch');assert.ok(b.game().round>id);assert.equal(b.game().phase,'lobby')
 assert.deepEqual(b.game().score,[0,0])
 a.cmd('start');tick(5000);b.cmd('leave')
 assert.equal(a.game().phase,'done')
 tick(30000);a.cmd('sync');tick(16000);assert.equal(a.game().phase,'out')
})
test('race progress needs correct gates in order, proper car and elapsed time',()=>{
 const {client,tick}=harness()
 const a=client('race'),b=client('race')
 a.cmd('start')
 const progress=()=>a.game().players[0]
 a.move(-128,80,2);b.move(-128,80,2);tick(5000)
 assert.equal(progress().gate,0)
 a.move(...GATES[0],2);tick();assert.equal(progress().gate,0)
 a.move(...GATES[0],-1);tick(2000);assert.equal(progress().gate,0)
 a.move(...GATES[1],2);tick(3500);assert.equal(progress().gate,0)
 for(const [i,pt] of GATES.entries()){
   a.move(...pt,2);tick(3400);assert.equal(progress().gate,i+1)
   if(i===3)b.cmd('sync')
 }
 assert.ok(progress().finish>26000)
 assert.equal(a.game().left,35000)
 a.cmd('sync');b.cmd('sync')
 tick(35000);assert.equal(b.game().phase,'done')
 assert.equal(b.game().players[1].finish,0)
})
test('riders and players on shift are not enrolled, competitors cannot carry guests',()=>{
 const {client,tick}=harness()
 const a=client('race'),b=client('race'),c=client(),d=client()
 a.send({op:'offer',kind:'car',job:0,aux:[]});assert.equal(a.last('notice').code,'busy')
 c.send({op:'offer',kind:'car',job:4,aux:[]})
 c.cmd('join','race');assert.equal(c.error(),'busy')
 d.send({op:'ask',id:c.id,mode:'seat'});c.send({op:'answer',id:d.id,mode:'seat',yes:true})
 d.cmd('join','tag');assert.equal(d.error(),'busy')
 a.send({op:'ask',id:c.id,mode:'seat'});assert.equal(a.last('notice').code,'busy')
 a.cmd('start');tick(2000);a.cmd('leave')
 assert.equal(b.game().host,b.id);assert.equal(b.game().phase,'lobby')
})
