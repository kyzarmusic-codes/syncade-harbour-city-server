import test from 'node:test'
import assert from 'node:assert/strict'
import {CityRoom, CITY_LIMIT} from './city-room.js'

function build(){
  let time=0
  const room=new CityRoom({now:()=>time})
  function join(){
    const messages=[],closed=[]
    const peer=room.open({send:s=>messages.push(JSON.parse(s)),close:(code,reason)=>closed.push(reason)})
    const send=m=>room.message(peer,JSON.stringify(m))
    const last=op=>messages.findLast(m=>m.op===op)
    const cave=(plot=0,home=0)=>send({op:'cave',plot,home})
    send({op:'join',name:0,color:3})
    assert.equal(last('welcome').caves,1)
    return {peer,send,cave,last,closed,messages,id:peer.id}
  }
  return {room,join,tick:(dt=125)=>{time+=dt;room.tick()}}
}

test('cave claims are separate from surface plots and invisible to older clients',()=>{
  const {join,tick}=build(),a=join(),b=join(),old=join()
  a.send({op:'plot',plot:4,home:2});a.cave(4,1);b.cave();tick()
  assert.deepEqual(a.last('caves').rows,[])
  assert.deepEqual(b.last('caves').rows,[[a.id,4,1]])
  assert.equal(old.last('caves'),undefined)
  assert.equal(old.last('links').rows.find(r=>r.id===a.id).home,2)
  const count=b.messages.length
  a.cave(4,1);tick()
  assert.equal(b.messages.length,count)
  a.cave(4,2);tick()
  assert.deepEqual(b.last('caves').rows,[[a.id,4,2]])
  a.cave();tick()
  assert.deepEqual(b.last('caves').rows,[])
  b.cave(4,1);tick()
  assert.deepEqual(a.last('caves').rows,[[b.id,4,1]])
  assert.equal(a.peer.link.plot,4)
})

test('all 30 concurrent reservations are unique, move with the home and release on departure',()=>{
  const {room,join,tick}=build()
  const batch=Array.from({length:CITY_LIMIT},()=>join())
  for(const p of batch)p.cave(9,2)
  tick()
  assert.deepEqual(new Set(batch.map(p=>p.peer.cave.plot)),new Set(batch.map((p,i)=>i+1)))
  for(const p of batch){
    assert.equal(p.last('caves').rows.length,CITY_LIMIT-1)
    assert(!p.last('caves').rows.find(([id])=>id===p.id))
    if(p.peer.cave.plot!==9)assert.deepEqual(p.last('caveMoved'),{op:'caveMoved',requested:9,plot:p.peer.cave.plot,home:2})
  }
  const [a,b]=batch
  const prev=b.peer.cave.plot
  b.cave(9,1);tick()
  assert.deepEqual(b.peer.cave,{plot:prev,home:1})
  room.leave(a.peer);tick()
  assert(!b.last('caves').rows.some(([id])=>id===a.id))
  const next=join();next.cave(9,2);tick()
  assert.equal(next.peer.cave.plot,9)
  assert.equal(next.last('caveMoved'),undefined)
  const other=build().join()
  other.cave(9,1);assert.equal(other.peer.cave.plot,9)
})

test('blocks hide cave rosters and movement without allowing overlapping homes',()=>{
  const {join,tick}=build(),a=join(),b=join(),c=join()
  a.cave(13,2);b.cave(14,1);c.cave();tick()
  b.send({op:'move',x:1792,z:100,y:3,a:1,v:7,type:-1,hp:100})
  a.send({op:'block',id:b.id});tick()
  assert.deepEqual(a.last('caves').rows,[]);assert.deepEqual(b.last('caves').rows,[])
  assert.equal(c.last('caves').rows.length,2)
  assert.equal(a.last('state').players.some(row=>row[0]===b.id),false)
  assert.equal(c.last('state').players.find(row=>row[0]===b.id)[3],1792)
  a.cave(14,2);tick()
  assert.equal(a.last('caveMoved').plot,13)
})

test('invalid cave claims are rejected and stale reservations expire',()=>{
  const {join,tick}=build()
  for(const invalid of [{plot:0,home:2},{plot:31},{plot:-1},{plot:.5},{plot:'4'},{home:3},{home:-1},{text:'extra'}]){
    const p=join()
    p.send({op:'cave',plot:1,home:1,...invalid})
    assert.deepEqual(p.closed,['cave'])
  }
  const a=join(),b=join()
  a.cave(8,1);b.cave();tick(30000)
  b.send({op:'ping'});tick(15000)
  assert.deepEqual(a.closed,['timeout'])
  assert.deepEqual(b.last('caves').rows,[])
  b.cave(8,1);assert.equal(b.peer.cave.plot,8)
})
