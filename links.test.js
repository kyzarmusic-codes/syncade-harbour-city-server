// Protocol coverage with a deterministic city clock. For actual sockets see
// server.test.cjs. No filesystem, external services or player saves are used.
import test from 'node:test';
import assert from 'node:assert/strict';
import {CityRoom,CITY_LIMIT,TICK_MS} from './city-room.js';

const motion = {op:'move',x:43,z:-13,y:2,a:0,v:4,type:-1,hp:100};
const offer = (kind='',job=0,aux=[]) => ({op:'offer',kind,job,aux});
const plot = (plot,home=0) => ({op:'plot',plot,home});
const ask = (host,mode='seat') => ({op:'ask',id:host.id,mode});
const answer = (guest,mode='seat',yes=true) => ({op:'answer',id:guest.id,mode,yes});
const detach = (mode,id=0) => ({op:'detach',id,mode});
function fixture() {
  let now=0;
  const room=new CityRoom({now:()=>now});
  const tick=(ms=TICK_MS)=>{now+=ms;room.tick()};
  function connect() {
    const messages=[],closed=[];
    const peer=room.open({
      send:text=>{
        assert(text.length<=8192,'client receive budget exceeded');
        messages.push(JSON.parse(text));
      },
      close:(code,reason)=>closed.push({code,reason})
    });
    const send=msg=>room.message(peer,JSON.stringify(msg));
    const all=op=>messages.filter(x=>x.op===op);
    const last=op=>all(op).at(-1);
    send({op:'join',name:5,color:1});
    const hello=last('welcome');
    assert.equal(hello.links,1);
    const id=hello.id;
    return {id,peer,send,all,last,closed,leave:()=>room.leave(peer),
      link:(other=id)=>last('links')?.rows.find(row=>row.id===other),
      state:(other=id)=>last('state')?.players.find(row=>row[0]===other),
      code:()=>last('notice')?.code
    };
  }
  return {room,tick,connect};
}

test('seat requires guest request and exact host consent, preserves private movement',()=>{
  const {connect,tick}=fixture();
  const driver=connect(),guest=connect(),outsider=connect();
  driver.send(offer('car'));
  guest.send(motion);
  driver.send(answer(guest));
  assert.equal(driver.code(),'expired');
  guest.send(ask(driver));
  assert.equal(guest.code(),'sent');
  assert.deepEqual(driver.last('ask'),{op:'ask',id:guest.id,mode:'seat'});
  outsider.send(answer(guest));
  assert.equal(outsider.code(),'expired');
  tick();
  assert.equal(guest.link().seat,0);
  assert.equal(guest.state()[8],-1);
  driver.send(answer(guest));
  tick();
  assert.equal(guest.link().seat,driver.id);
  assert.equal(outsider.state(guest.id)[8],-2);
  assert.equal(outsider.state(guest.id).length,11);
  guest.send(offer('bus'));
  assert.equal(guest.code(),'busy');
  outsider.send(detach('seat',guest.id));
  tick();
  assert.equal(guest.link().seat,driver.id);
  guest.send({...motion,x:86});
  driver.send(detach('seat',guest.id));
  tick();
  assert.equal(guest.link().seat,0);
  assert.equal(guest.state()[3],86);
  assert.equal(guest.state()[8],-1);
});

test('stale, refused, cancelled and replaced requests do not board guests',()=>{
  const {connect,tick}=fixture();
  const d=connect(),g=connect(),d2=connect();
  d.send(offer('boat'));d2.send(offer('boat'));
  g.send(ask(d));
  d.send(answer(g,'seat',false));
  assert.equal(g.code(),'declined');
  g.send(ask(d));
  assert.equal(g.code(),'wait');
  tick(1550);g.send(ask(d));g.send(detach('seat'));
  d.send(answer(g));assert.equal(d.code(),'expired');
  tick(1550);g.send(ask(d));d.send(offer('bus'));
  d.send(answer(g));assert.equal(d.code(),'expired');
  tick(1550);g.send(ask(d));tick(1550);g.send(ask(d2));
  d.send(answer(g));assert.equal(d.code(),'expired');
  tick(20000);assert.equal(g.code(),'expired');
  d2.send(answer(g));assert.equal(d2.code(),'expired');
  tick();assert.equal(g.link().seat,0);
});

test('each capacity is enforced on acceptance, and departure frees a seat',()=>{
  for(const [kind,max] of Object.entries({car:1,rocket:3,boat:3,air:3,bus:12})){
    const {connect,tick}=fixture();
    const d=connect(),guests=Array.from({length:max+1},connect);
    d.send(offer(kind));
    for(const g of guests)g.send(ask(d));
    for(const g of guests)d.send(answer(g));
    tick();
    for(const g of guests.slice(0,max))assert.equal(g.link().seat,d.id);
    const spare=guests.at(-1);
    assert.equal(spare.code(),'full');
    assert.equal(spare.link().seat,0);
    guests[0].send(detach('seat'));
    tick(1700);spare.send(ask(d));d.send(answer(spare));tick();
    assert.equal(spare.link().seat,d.id);
    d.send(offer());tick();
    for(const g of guests)assert.equal(g.link().seat,0);
  }
});

test('one driver operates the train, 29 guests, 30 plot claims and full snapshots fit',()=>{
  const {connect,tick}=fixture();
  const [d,...guests]=Array.from({length:CITY_LIMIT},connect);
  const large=Array(10).fill(-999999.999);
  d.send(offer('train',31,large));
  d.send(plot(30,2));
  const next=guests[0];
  next.send(offer('train',1,[12,0]));
  assert.equal(next.code(),'trainBusy');
  for(const [i,g] of guests.entries()){
    g.send(offer('',0,large));
    g.send(plot(i+1,i%3));
    g.send(ask(d));
    d.send(answer(g));
  }
  tick();
  assert.equal(d.last('links').train,d.id);
  assert.equal(d.last('links').rows.length,30);
  assert.equal(new Set(d.last('links').rows.map(l=>l.plot)).size,30);
  for(const g of guests){
    assert.equal(g.link().seat,d.id);
    assert.equal(g.link(d.id).kind,'train');
    assert.equal(g.last('links').train,d.id);
    assert.equal(g.closed.length,0);
  }
  const frames=next.all('links').length;
  for(let n=0;n<7;n++)d.send(offer('train',31,[n+0.12345,20]));
  assert.equal(next.all('links').length,frames);
  tick();
  assert.equal(next.all('links').length,frames+1);
  assert.deepEqual(next.link(d.id).aux,[6.123,20]);
  d.send(offer('train',31,[6.123,20]));tick();
  assert.equal(next.all('links').length,frames+1);
  d.leave();tick();
  assert.equal(next.last('links').train,0);
  for(const g of guests)assert.equal(g.link().seat,0);
  next.send(offer('train',1,[42,10]));tick();
  assert.equal(next.last('links').train,next.id);
  next.send(offer());tick();
  assert.equal(next.last('links').train,0);
});

test('rocket passengers stay seated through launch, orbit and surface coordinates',()=>{
  const {connect,tick}=fixture();
  const pilot=connect(),guest=connect();
  pilot.send(offer('rocket',0,[1,0]));
  guest.send(ask(pilot));
  pilot.send(answer(guest));
  for(const aux of [[2,4.4],[3,21],[4,12.125],[5,32,-12,98,0.5]]){
    pilot.send({...motion,type:-2});
    pilot.send(offer('rocket',0,aux));
    guest.send(offer('',0,[5,32,222.25,-195.5,0.625]));
    tick();
    assert.deepEqual(guest.link(pilot.id).aux,aux);
    assert.deepEqual(pilot.link(guest.id).aux,[5,32,222.25,-195.5,0.625]);
    assert.equal(guest.link().seat,pilot.id);
  }
  const late=connect();tick();
  assert.equal(late.link(guest.id).seat,pilot.id);
  assert.equal(late.link(pilot.id).kind,'rocket');
  pilot.send(offer());guest.send(offer());tick();
  assert.equal(guest.link().seat,0);
  assert.deepEqual(late.link(guest.id).aux,[]);
});

const surface = (world,x,z) => [4,world,1,x,z,0.125,1.25,0,3];

test('all rockets and individual passengers share live surface positions across flights',()=>{
  const {connect,tick}=fixture();
  const a=connect(),b=connect(),alice=connect(),bob=connect(),orbit=connect();
  for (const p of [a,b,orbit]) p.send({...motion,type:-2});
  orbit.send(offer('rocket',10,[2,0,1]));
  a.send(offer('rocket',10,surface(7,41,9)));
  b.send(offer('rocket',10,surface(7,-18,7)));
  alice.send(ask(a)); a.send(answer(alice));
  bob.send(ask(b)); b.send(answer(bob));
  alice.send(offer('',0,surface(7,42,8)));
  bob.send(offer('',0,surface(7,-15,1)));
  tick();

  const positions = (player,world) => player.last('links').rows
    .filter(r=>r.aux[0]===4 && r.aux[1]===world && r.aux.length>=9)
    .map(r=>[r.id,r.aux[3],r.aux[4]]);
  const expected=[[a.id,41,9],[b.id,-18,7],[alice.id,42,8],[bob.id,-15,1]];
  for(const p of [a,b,alice,bob,orbit]) assert.deepEqual(positions(p,7),expected);
  const previousState=orbit.last('state');
  b.send(offer('rocket',10,surface(7,-16.821,8)));
  alice.send(offer('',0,surface(7,39.625,8)));
  tick();
  assert.equal(orbit.last('state'),previousState);
  assert.deepEqual(a.link(b.id).aux,surface(7,-16.821,8));
  assert.deepEqual(bob.link(alice.id).aux,surface(7,39.625,8));
  assert.deepEqual(orbit.link(alice.id).aux,surface(7,39.625,8));

  // The pilot takes off before a delayed passenger packet arrives.
  b.send(offer('rocket',10,[2,0,1]));
  bob.send(offer('',0,surface(7,3,1)));
  tick();
  assert.deepEqual(orbit.link(bob.id).aux,[2,0,1]);
  assert.equal(bob.link().seat,b.id);
  b.send(offer('rocket',10,[3,24,1,5,0,0,0]));
  tick();
  assert.deepEqual(a.link(bob.id).aux,[3,24,1]);
  b.send(offer('rocket',10,surface(24,28,9)));
  bob.send(offer('',0,surface(7,1,1)));
  tick();
  assert.deepEqual(a.link(bob.id).aux,[4,24,1]);
  bob.send(offer('',0,surface(24,25,3)));
  const late=connect();
  tick();
  for (const p of [a,b,alice,bob,orbit,late]) {
    assert.deepEqual(positions(p,7),[[a.id,41,9],[alice.id,39.625,8]]);
    assert.deepEqual(positions(p,24),[[b.id,28,9],[bob.id,25,3]]);
  }
  b.leave();tick();
  assert.equal(bob.link().seat,0);
  assert.deepEqual(orbit.link(bob.id).aux,[]);
  assert.equal(orbit.link(b.id),undefined);
  assert.equal(alice.link().seat,a.id);
});

test('an Earth visitor can request a seat in orbit or on a distant body with pilot consent',()=>{
  for(const location of [[2,0,0],surface(32,90,-155)]) {
    const {connect,tick}=fixture();
    const pilot=connect(),visitor=connect(),observer=connect();
    pilot.send({...motion,type:-2});
    pilot.send(offer('rocket',10,location));
    visitor.send({...motion,x:-240,z:154});
    visitor.send(ask(pilot));
    tick();
    assert.equal(visitor.state()[8],-1);
    assert.equal(visitor.link().seat,0);
    assert.deepEqual(pilot.last('ask'),{op:'ask',mode:'seat',id:visitor.id});
    pilot.send(answer(visitor));
    tick();
    assert.equal(visitor.link().seat,pilot.id);
    assert.equal(observer.state(visitor.id)[8],-2);
    assert.deepEqual(observer.link(visitor.id).aux,location.slice(0,3));
    assert.deepEqual(visitor.link(pilot.id).aux,location);
    if(location[0]===2) {
      visitor.send(offer('',0,[-1,0,0]));tick();
      assert.deepEqual(observer.link(visitor.id).aux,[2,0,0]);
    } else {
      visitor.send(offer('',0,surface(32,88,-155)));tick();
      assert.deepEqual(observer.link(visitor.id).aux,surface(32,88,-155));
    }
    visitor.send(detach('seat'));tick();
    assert.equal(visitor.state()[8],-1);
    assert.deepEqual(observer.link(visitor.id).aux,[]);
    assert.deepEqual(observer.link(pilot.id).aux,location);
  }
});

test('helper pay requires an assisted job, cannot be replayed and has a cooldown',()=>{
  const {connect,tick}=fixture();
  const d=connect(),g=connect(),b=connect();
  d.send(offer('bus',5));b.send(offer('',3));
  g.send(ask(d));d.send(answer(g));tick();
  g.send(ask(d,'team'));d.send(answer(g,'team'));tick();
  assert.equal(g.link().seat,d.id);
  assert.equal(g.link().team,d.id);
  d.send({op:'finish'});assert.equal(g.last('bonus'),undefined);
  g.send({op:'assist'});g.send({op:'assist'});tick();
  assert.equal(d.link(g.id).assisted,true);
  b.send({op:'finish'});assert.equal(g.last('bonus'),undefined);
  d.send({op:'finish'});d.send({op:'finish'});tick();
  assert.equal(g.link().assisted,false);
  assert.deepEqual(g.all('bonus'),[{op:'bonus',amount:25,job:5}]);
  g.send({op:'assist'});d.send({op:'finish'});
  assert.equal(g.code(),'wait');
  tick(10000);
  g.send({op:'assist'});d.send({op:'finish'});
  assert.equal(g.all('bonus').length,2);
  d.send(offer('bus',4));tick();
  assert.equal(g.link().team,0);
  assert.equal(g.link().seat,d.id);
  g.send({op:'assist'});assert.equal(g.code(),'unavailable');
});

test('plots transfer atomically, with one owned plot per connected player',()=>{
  const {connect,tick}=fixture();
  const a=connect(),b=connect();
  a.send(plot(30,1));b.send(plot(2,2));a.send(plot(2));tick();
  assert.equal(a.code(),'plotBusy');
  assert.equal(a.last('notice').free,30);
  assert.equal(a.link().plot,30);
  assert.equal(a.link().home,1);
  b.send(plot(0));a.send(plot(2,0));tick();
  assert.equal(a.link().plot,2);
  assert.equal(b.link().plot,0);
  a.send(plot(2,2));tick();
  assert.equal(b.link(a.id).home,2);
  a.leave();b.send(plot(2,1));tick();
  assert.equal(b.link().home,1);
  assert.equal(b.link().plot,2);
  assert.equal(b.link(a.id),undefined);
});

test('simultaneous returning players get distinct free lot suggestions before a snapshot',()=>{
  const {connect,tick}=fixture();
  const [a,...others]=Array.from({length:CITY_LIMIT},connect);
  a.send(plot(1,1));
  for (const p of others) p.send(plot(1,2));
  const free = others.map(p=>p.last('notice').free);
  assert.equal(new Set(free).size,CITY_LIMIT-1);
  assert(free.every(n=>n>=2 && n<=30));
  for (const p of others.reverse()) p.send(plot(p.last('notice').free,2));
  tick();
  assert.equal(a.link().plot,1);
  for (const p of others) {
    assert.equal(p.link().plot,p.last('notice').free);
    assert.equal(p.link().home,2);
  }
});

test('blocking severs links, clears requests and redacts references to hidden players',()=>{
  const {connect,tick}=fixture();
  const d=connect(),g=connect(),other=connect();
  d.send(offer('train',7));
  g.send(ask(d));d.send(answer(g));
  other.send(ask(d));d.send(answer(other));tick(1550);
  g.send(ask(d,'team'));d.send(answer(g,'team'));g.send({op:'assist'});
  g.send({op:'block',id:d.id});tick();
  assert.equal(g.link(d.id),undefined);
  assert.equal(d.link(g.id),undefined);
  assert.equal(g.link(other.id).seat,0);
  assert.equal(g.last('links').train,0);
  assert.equal(g.link().seat,0);assert.equal(g.link().team,0);
  assert.equal(g.link().assisted,false);
  assert.equal(other.link().seat,d.id);
  d.send({op:'finish'});assert.equal(g.last('bonus'),undefined);
  tick(1600);
  g.send(ask(d));assert.equal(g.code(),'unavailable');
  other.send(ask(d,'team'));
  d.send({op:'report',id:other.id});
  d.send(answer(other,'team'));assert.equal(d.code(),'expired');
});

test('the new protocol rejects invalid keys, values and fabricated payouts',()=>{
  for(const m of [
    offer('submarine'),offer('toString'),offer('__proto__'),offer('car',32),offer([],1,[]),
    offer('train',0,[1,'2']),offer('train',0,[1000001]),offer('',0,Array(11).fill(0)),
    {...offer('car'),id:9},{...offer(),aux:{}},ask({id:1},'inherit'),ask({id:-1}),
    answer({id:'7'}),answer({id:1},'team',1),detach('team',-3),detach('__proto__'),
    plot(31),plot(1,3),plot(0,1),plot(0.5),{...plot(1),name:'x'},
    {op:'bonus',amount:25},{op:'finish',amount:25},{op:'assist',job:4}
  ]){
    const {connect,room}=fixture();
    const p=connect();p.send(m);
    assert.equal(p.closed[0]?.code,4002,JSON.stringify(m));
    assert.equal(room.size,0);
  }
});
