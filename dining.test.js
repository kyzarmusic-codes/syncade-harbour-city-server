import test from 'node:test'
import assert from 'node:assert/strict'
import {CityRoom} from './city-room.js'

const places=[[-48,-76],[48,-76],[-48,84],[48,84]]
function fixture(){
  let time=0
  const room=new CityRoom({now:()=>time})
  const tick=(ms=125)=>{time+=ms;room.tick()}
  function guest(v=0){
    const messages=[],closed=[]
    const peer=room.open({send:t=>messages.push(JSON.parse(t)),close:(code,reason)=>closed.push(reason)})
    const send=m=>room.message(peer,JSON.stringify(m))
    const last=op=>messages.findLast(m=>m.op===op)
    const move=(venue=v,patch={})=>send({op:'move',x:places[venue][0],z:places[venue][1],
      y:0,v:0,a:0,type:-1,hp:100,...patch})
    const dine=(act,number=1,venue=v)=>send(['leave','sync'].includes(act)?
      {op:'dine',act}:{op:'dine',act,venue,number})
    send({op:'join',name:3,color:2})
    assert.equal(last('welcome').dining,1)
    move()
    return {peer,send,move,dine,last,closed,messages,tables:()=>last('tables'),
      paid:()=>messages.filter(m=>m.op==='mealPaid').length*100}
  }
  return {guest,room,tick}
}

test('each of four players has to eat at one table to earn $100 each',()=>{
  const {guest,tick}=fixture(),a=guest(),b=guest(),c=guest(),d=guest(),e=guest(),old=guest()
  const four=[a,b,c,d]
  for(const p of [a,b]){p.dine('join');p.dine('drink')}
  tick()
  assert.deepEqual(a.tables().people.map(row=>row.slice(2)),[[false,true],[false,true]])
  assert.equal(old.tables(),undefined)
  a.dine('eat');a.dine('drink');a.dine('eat');b.dine('eat')
  c.dine('join');c.dine('eat');d.dine('join');d.dine('drink')
  tick()
  assert.equal(d.tables().counts[0],4)
  assert.equal(a.paid(),0)
  e.dine('join')
  assert.equal(e.last('tableError').reason,'full')
  e.dine('eat')
  assert.equal(e.last('tableError').reason,'seat')
  d.dine('eat');d.dine('eat')
  tick()
  for(const p of four){
    assert.equal(p.paid(),100)
    assert.equal(p.tables().rewarded,true)
    assert.equal(p.tables().people.filter(q=>q[2]).length,4)
    p.dine('leave');p.dine('join');p.dine('eat')
  }
  tick()
  assert.equal(a.tables().rewarded,false)
  assert.equal(e.paid(),0)
  for(let j=0;j<4;j++){
    for(const p of four)p.send({op:'ping'})
    tick(30000)
  }
  assert.deepEqual(a.tables().waits,[])
  assert(a.tables().people.every(q=>!q[2]&&!q[3]))
  for(const p of four){assert.equal(p.paid(),100);p.dine('eat')}
  for(const p of four)assert.equal(p.paid(),200)
})

test('a bonus stays in one city, one venue and one numbered table',()=>{
  const one=fixture(),two=fixture()
  const diners=places.map((_,i)=>one.guest(i)),other=two.guest()
  for(const p of [...diners,other]){p.dine('join',8);p.dine('eat',8)}
  const same=one.guest()
  same.dine('join',7);same.dine('eat',7)
  one.tick();two.tick()
  for(const [i,p] of diners.entries()){
    assert.equal(p.tables().key,i*8+7)
    assert.equal(p.tables().people.length,1)
    assert.equal(p.paid(),0)
    assert.deepEqual(places.map((_,j)=>p.tables().counts[j*8+7]),[1,1,1,1])
  }
  assert.equal(other.tables().counts.reduce((x,y)=>x+y),1)
  assert.equal(same.paid(),0)
})

test('walking away, riding, going underground and disconnecting release the seat immediately',()=>{
  const {guest,room,tick}=fixture(),a=guest(),b=guest(),c=guest(),d=guest(),e=guest()
  for(const p of [a,b,c,d])p.dine('join')
  a.move(0,{x:-58})
  a.dine('eat')
  b.move(0,{x:-58.1})
  b.dine('eat')
  assert.equal(b.last('tableError').reason,'distance')
  c.move(0,{type:0});d.move(0,{x:1952})
  e.dine('join')
  tick()
  assert.equal(a.tables().people.length,2)
  assert.equal(a.tables().people[0][2],true)
  room.leave(e.peer)
  c.move();c.dine('join')
  tick()
  assert.deepEqual(a.tables().people.map(row=>row[0]),[a.peer.id,c.peer.id])
  tick(30000);a.send({op:'ping'});tick(15000)
  assert.equal(a.tables().people.length,1)
})

test('players blocking each other cannot share a table or see each other dining',()=>{
  const {guest,tick}=fixture(),a=guest(),b=guest(),c=guest()
  for(const p of [a,b,c])p.dine('join')
  a.send({op:'block',id:b.peer.id});tick()
  assert.equal(a.tables().key,-1)
  assert.equal(a.tables().counts[0],1)
  assert.equal(c.tables().people.length,2)
  a.dine('join')
  assert.equal(a.last('tableError').reason,'unavailable')
  a.dine('join',2);tick()
  assert.equal(b.tables().counts[1],0)
  assert.equal(c.tables().counts[1],1)
})

test('unknown commands, bonus claims and malformed seat numbers are rejected',()=>{
  for(const patch of [{act:'reward'},{number:0},{number:9},{venue:4},{venue:-1},{number:'2'},{amount:100}]){
    const p=fixture().guest()
    p.send({op:'dine',act:'join',venue:0,number:1,...patch})
    assert.deepEqual(p.closed,['dine'])
    assert.equal(p.paid(),0)
  }
})
