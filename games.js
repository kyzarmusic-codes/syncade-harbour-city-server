// Multiplayer games share the existing city connection. Positions come from
// normal movement packets. Only the room advances checkpoints or awards time.
export const GATES = [[-128,0],[-128,-128],[0,-128],[128,-128],[128,0],[128,128],[0,128],[-128,128],[-128,80]]
export const ARENA = [263,-292]
const cap={tag:12,race:8}
const distance=(p,x,z)=>Math.hypot(p.row[3]-x,p.row[4]-z)
const modeNames=Object.keys(cap)
const commands=['sync','join','leave','start','rematch']
const countIn=5000, tickTime=180, resultsTime=45000
export class Games {
  constructor(room){
    this.room=room
    this.matches=new Map()
    this.next=1
    this.revision=1
  }
  send(p,m){ this.room.send(p,JSON.stringify(m)) }
  fail(p,reason){ this.send(p,{op:'matchError',reason}) }
  summary(){
    const data={op:'matches'}
    for(const mode of modeNames){
      const a=this.matches.get(mode)
      data[mode]={count:a?.list.size||0,phase:a?.phase||'lobby'}
    }
    return data
  }
  sync(p){
    p.matchRev=this.revision
    this.send(p,this.summary())
  }
  snapshot(a,now){
    const players=[...a.list.values()].map(({id,team,slot,gate,finish,score})=>({id,team,slot,gate,finish,score:a.mode==='tag'?Math.floor(score/100)/10:gate}))
    return {op:'match',mode:a.mode,phase:a.phase,round:a.round,host:a.host,left:Math.max(0,Math.ceil(a.end-now)),
      players,score:a.score.map(v=>Math.floor(v/100)/10),cooldown:Math.max(0,Math.ceil(a.lock-now)),crown:a.crown}
  }
  refresh(a,now){
    a.last=now
    const data=JSON.stringify(this.snapshot(a,now))
    for(const {p} of Array.from(a.list.values()))if(p.match===a)this.room.send(p,data)
  }
  set(a,phase,end,now){
    a.phase=phase
    a.end=end
    this.revision++
    this.refresh(a,now)
  }
  clean(a){
    a.score=[0,0];a.lock=a.crown=0
    let index=0
    for(const m of a.list.values()){
      m.slot=index++
      m.team=m.slot%2
      m.gate=m.finish=m.score=m.lastHit=0
    }
  }
  done(a,now){
    a.lock=0
    this.set(a,'done',now+resultsTime,now)
  }
  leave(p,notify=false){
    const a=p.match, now=this.room.now()
    if(a){
      a.list.delete(p.id)
      p.match=null
      this.revision++
      if(a.list.size===0)this.matches.delete(a.mode)
      else{
        const players=[...a.list.values()]
        if(a.host===p.id)a.host=players[0].id
        if(a.phase==='lobby'||a.phase==='count'){
          this.clean(a)
          this.set(a,'lobby',0,now)
        }else{
          if(a.crown===p.id){a.crown=players[0].id;a.lock=now+1600}
          if(a.phase==='play'&&(a.mode==='tag'?players.every(m=>m.team===players[0].team):players.every(m=>m.finish)))this.done(a,now)
          else this.refresh(a,now)
        }
      }
    }
    if(notify)this.send(p,{op:'match',phase:'out'})
  }
  command(p,m){
    if(!commands.includes(m.cmd)||Object.keys(m).length!==(m.cmd==='join'?3:2))return this.fail(p,'phase')
    const now=this.room.now()
    p.watchesGames=true
    if(m.cmd==='sync'){
      this.sync(p)
      if(p.match)this.send(p,this.snapshot(p.match,now))
      return
    }
    if(m.cmd==='leave')return this.leave(p,true)
    if(m.cmd==='join'){
      if(!modeNames.includes(m.mode))return this.fail(p,'mode')
      const {kind,job,seat,team}=p.link
      if(p.match||kind||seat||job||team)return this.fail(p,'busy')
      let a=this.matches.get(m.mode)
      if(!a){
        a={mode:m.mode,round:this.next++,host:p.id,list:new Map(),phase:'lobby',end:0,last:now}
        this.matches.set(m.mode,a)
      }
      if(a.phase!=='lobby')return this.fail(p,'running')
      if(a.list.size>=cap[a.mode])return this.fail(p,'full')
      for(const id of a.list.keys())if(p.hidden.has(id))return this.fail(p,'blocked')
      p.requests.seat=p.requests.team=null
      p.match=a
      a.list.set(p.id,{p,id:p.id})
      this.clean(a)
      this.revision++
      this.refresh(a,now)
      return
    }
    const a=p.match
    if(!a||a.host!==p.id)return this.fail(p,'host')
    if(m.cmd==='rematch'&&a.phase==='done'){
      a.round=this.next++
      this.clean(a)
      this.set(a,'lobby',0,now)
      return
    }
    if(m.cmd!=='start'||a.phase!=='lobby')return this.fail(p,'phase')
    if(a.list.size<2)return this.fail(p,'players')
    this.clean(a)
    if(a.mode==='tag')a.crown=Array.from(a.list.keys())[(a.round-1)%a.list.size]
    a.start=now+countIn
    this.set(a,'count',a.start,now)
  }
  tag(a,now){
    const eligible=m=>m.p.row[8]===-1&&m.p.row[9]>0&&Math.abs(m.p.row[5])<=2.2&&distance(m.p,...ARENA)<=14
    let king=a.list.get(a.crown)
    if(!king||!eligible(king)){
      const other=[...a.list.values()].find(eligible)
      if(other&&now>=a.lock){a.crown=other.id;a.lock=now+2000}
      a.step=now
      return
    }
    const elapsed=Math.max(0,Math.min(500,now-a.step))
    a.step=now
    king.score+=elapsed
    a.score[king.team]+=elapsed
    if(now<a.lock)return
    let best=2.2,thief
    for(const m of a.list.values()){
      if(m.team===king.team||!eligible(m))continue
      const d=distance(m.p,king.p.row[3],king.p.row[4])
      if(d<=best){best=d;thief=m}
    }
    if(thief){a.crown=thief.id;a.lock=now+2000}
  }
  cars(a,now){
    for(const m of a.list.values()){
      const r=m.p.row
      if(m.finish||r[8]!==2||r[9]<=0||Math.abs(r[5])>1.7||Math.abs(r[7])>55)continue
      const [x,z]=GATES[m.gate], [u,w]=GATES[m.gate-1]||[-128,80]
      if(distance(m.p,x,z)>10)continue
      if(now-(m.lastHit||a.start)<1000*(Math.hypot(u-x,w-z)-20)/54)continue
      m.gate++;m.lastHit=now
      if(m.gate===GATES.length){
        m.finish=now-a.start
        a.end=Math.min(a.end,now+35000)
      }
    }
  }
  tick(now){
    for(const a of this.matches.values()){
      if(a.phase==='count'&&now>=a.start){
        a.step=a.start
        a.lock=a.mode==='tag'?a.start+2000:0
        this.set(a,'play',a.start+(a.mode==='tag'?90000:150000),now)
      }
      if(a.phase==='play'){
        if(a.mode==='tag')this.tag(a,Math.min(now,a.end))
        else if(now<=a.end)this.cars(a,now)
        if(now>=a.end||a.mode==='race'&&[...a.list.values()].every(m=>m.finish))this.done(a,now)
      }
      if(a.phase==='done'&&now>=a.end){
        this.matches.delete(a.mode)
        for(const {p} of a.list.values()){
          p.match=null
          this.send(p,{op:'match',phase:'out'})
        }
        this.revision++
        continue
      }
      if(now-a.last>=(a.phase==='lobby'||a.phase==='done'?1500:tickTime))this.refresh(a,now)
    }
    for(const p of this.room.members.values())if(p.watchesGames&&p.matchRev!==this.revision)this.sync(p)
  }
}
