import test from 'node:test';
import assert from 'node:assert/strict';
import { CityRoom, originAllowed } from './city-room.js';

const move = {op:'move',x:-50,z:10,y:5,a:0,v:20,type:-1,hp:100};
function environment() {
  let time=0;
  const reports=[];
  const room=new CityRoom({now:()=>time, onReport:e=>reports.push(e)});
  const advance=elapsed=>{time+=elapsed;room.tick()};
  function connect(join=true) {
    const received=[], closed=[];
    let buffered=0, pings=0;
    const peer=room.open({
      send:msg=>received.push(JSON.parse(msg)),
      close:(code,why)=>closed.push({code,why}),
      ping:()=>pings++,
      buffered:()=>buffered
    });
    const send=m=>room.message(peer,JSON.stringify(m));
    if(join)send({op:'join',name:63,color:1});
    return {
      peer, received, closed, send, state:()=>received.at(-1).players, pings:()=>pings,
      queue:bytes=>buffered=bytes
    };
  }
  return {advance,reports,room,connect};
}

test('avatar packets only carry validated styles and respect player blocks',()=>{
  const {advance,connect}=environment();
  const a=connect(), b=connect(), c=connect();
  a.send({op:'look',code:0});
  b.send({op:'look',code:3071});
  advance(125);
  assert.deepEqual(c.received.at(-1).looks,[0,3071,2]);
  a.send({op:'block',id:b.peer.id});
  advance(125);
  assert.deepEqual(a.received.at(-1).looks,[0,2]);
  assert.deepEqual(b.received.at(-1).looks,[3071,2]);
  assert.deepEqual(c.received.at(-1).looks,[0,3071,2]);
  b.send({op:'look',code:6143});
  advance(125);
  assert.equal(a.received.at(-1).styles,undefined);
  assert.deepEqual(c.received.at(-1).styles,[0,6143,2]);
  assert.deepEqual(c.received.at(-1).looks,[0,3071,2]);
  for(const packet of [{code:-1},{code:6144},{code:4.5},{code:'3'},{code:5,text:'unknown'}]){
    const d=connect();
    d.send({op:'look',...packet});
    assert.equal(d.closed[0].why,'look');
  }
});

test('joins must finish within eight seconds and idle players release their slot',()=>{
  const {advance,room,connect}=environment();
  const idle=connect(), online=connect(), silent=connect(false);
  advance(8000);
  assert.equal(silent.closed[0].why,'timeout');
  assert.equal(room.pending,0);
  advance(4000);
  assert.equal(online.pings(),1);
  room.pong(online.peer);
  advance(33000);
  assert.equal(room.size,1);
  assert.equal(idle.closed[0].why,'timeout');
  online.send({op:'ping'});
  assert.equal(online.received.at(-1).op,'pong');
  advance(44000);
  assert.equal(room.size,1);
  advance(1000);
  assert.equal(room.size,0);
});

test('only new states broadcast, emotes cool down and expire',()=>{
  const {advance,connect}=environment();
  const a=connect(), b=connect();
  a.send(move);
  advance(125);
  assert.deepEqual(b.state()[0],[1,63,1,-50,10,5,0,20,-1,100,0]);
  assert.equal(b.state()[1][1],0);
  const first=b.received.length;
  a.send(move);
  advance(125);
  assert.equal(b.received.length,first);
  a.send({op:'say',code:3});
  a.send({op:'say',code:5});
  advance(125);
  assert.equal(b.state()[0][10],3);
  advance(2875);
  assert.equal(b.state()[0][10],0);
  a.send({op:'say',code:6});
  advance(125);
  assert.equal(b.state()[0][10],6);
});

test('reports produce anonymous events, are throttled and hide players in both directions',()=>{
  const {advance,connect,reports,room}=environment();
  const a=connect(), b=connect(), c=connect();
  b.send({op:'say',code:5});
  a.send({op:'report',id:b.peer.id});
  a.send({op:'report',id:b.peer.id});
  advance(125);
  assert.deepEqual(reports,[{at:0,reporter:1,target:2,code:5}]);
  assert.deepEqual(a.state().map(r=>r[0]),[1,3]);
  assert.deepEqual(b.state().map(r=>r[0]),[2,3]);
  assert.equal(c.state().length,3);
  const n=a.received.length;
  b.send(move);
  advance(125);
  assert.equal(a.received.length,n);
  room.leave(b.peer);
  assert.equal(a.peer.hidden.size,0);
  const d=connect();
  advance(125);
  assert.ok(a.state().some(r=>r[0]===d.peer.id));
});

test('drop malformed, oversized, binary, injected and out-of-range messages',()=>{
  const {room,connect}=environment();
  for(const raw of ['', 'x'.repeat(513), '[1,2]', 'null', '{', new Uint8Array(1)]) {
    const a=connect();
    room.message(a.peer,raw);
    assert.equal(a.closed.length,1);
  }
  for(const message of [
    {op:'join',name:'foo',color:3}, {op:'join',name:64,color:2}, {op:'join',name:1,color:-1},
    {op:'join',name:1,color:1,email:'foo'}, move, {op:'ping'}
  ]) {
    const a=connect(false);
    a.send(message);
    assert.equal(a.closed.length,1);
  }
  for(const message of [
    {...move,hp:-1},{...move,type:16},{...move,a:null},{...move,v:99999},{...move,id:2},
    {...move,y:'0'},{...move,x:Infinity},{...move,z:-5000},{op:'say',code:9},{op:'say',code:0},
    {op:'say',code:4,text:'foo'},{op:'report',id:'2'}, {op:'join',name:1,color:1}, {op:'gift'}
  ]) {
    const a=connect();
    a.send(message);
    assert.equal(a.closed.length,1);
  }
  assert.equal(room.connections.size,0);
});

test('transport limits protect the remaining users',()=>{
  const {room,connect,advance}=environment();
  const abusive=connect(), slow=connect(), normal=connect();
  for(let i=0;i<80;i++) abusive.send(move);
  assert.equal(abusive.closed[0].why,'rate');
  slow.queue(65537);
  advance(125);
  assert.equal(slow.closed[0].why,'slow');
  for(let i=0;i<100;i++){
    normal.send({...move,x:i});
    advance(50);
  }
  assert.equal(room.size,1);
  assert.equal(normal.state().length,1);
});

test('browser origin allowlist requires an exact match',()=>{
  assert.equal(originAllowed('https://games.syncadesystems.com','server.test'),true);
  assert.equal(originAllowed('http://localhost:3333','127.0.0.1:8080'),true);
  assert.equal(originAllowed('https://play.test','play.test'),true);
  assert.equal(originAllowed('https://play.test','play2.test',['https://play.test']),true);
  for(const origin of [undefined,null,'null','https://games.syncadesystems.com.fake.test',
    'http://games.syncadesystems.com','https://user@games.syncadesystems.com',
    'http://localhost:3333','https://games.syncadesystems.com/path']) {
    assert.equal(originAllowed(origin,'server.test'),false);
  }
});

test('local Wi-Fi hosting accepts only same-host HTTP via explicit opt-in',()=>{
  const h='192.168.10.11:8080', origin='http://'+h;
  assert.equal(originAllowed(origin,h),false);
  assert.equal(originAllowed(origin,h,[],true),true);
  assert.equal(originAllowed(origin,h,[],'true'),false);
  for(const other of [
    'http://192.168.10.11','http://192.168.10.111:8080','https://192.168.10.11:8000',
    'http://test@'+h,'http://localhost:8080',origin+'/city','file://'+h
  ]) assert.equal(originAllowed(other,h,[],true),false);
});
