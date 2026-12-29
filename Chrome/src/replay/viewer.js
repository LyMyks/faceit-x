import {createWorld} from './world.js';
const $=id=>document.getElementById(id);
const canvas=$('radar'),ctx=canvas.getContext('2d'),base=document.createElement('canvas');
const audio=new AudioContext(), gain=audio.createGain(), limiter=audio.createDynamicsCompressor();
gain.connect(limiter).connect(audio.destination);
let worker,rounds=[],index=0,r,tick=0,playing=false,source,buffer,anchor=0,clock=0;
let layout,world,mesh,three=false,follow,zoom=1,panX=0,panY=0,dirty=true,lastUI=-1;
const colors={2:'#ffba56',3:'#68caff'};
const active=id=>$(id).classList.contains('on');
const speed=()=>parseFloat($('speed').value);
const time=t=>Math.floor(t/3840)+':'+String(Math.floor(t/64)%60).padStart(2,'0');
function stop(){
  playing=false;source?.stop();source=null;$('play').textContent='▶';
}
function run(){
  if(!r)return;
  stop();
  if(tick>=r.end+120)tick=r.start;
  audio.resume();
  clock=audio.currentTime;anchor=tick;playing=true;$('play').textContent='Ⅱ';
  if(buffer){
    source=audio.createBufferSource();source.buffer=buffer;source.playbackRate.value=speed();
    source.connect(gain);source.start(0,(tick-r.start)/64);
  }
}
function seek(t){
  if(!r)return;
  tick=Math.max(r.start,Math.min(r.end+120,t));lastUI=-1;
  if(playing)run();
  draw();
}
function select(i){
  const resume=playing;
  stop();index=i;r=rounds[i];tick=r.start;lastUI=-1;
  $('seek').max=r.end+120-r.start;$('seek').value=0;
  [...$('rounds').children].forEach((el,j)=>el.classList.toggle('on',i===j));
  $('rounds').children[i].scrollIntoView({block:'nearest',inline:'nearest'});
  buffer=null;
  if(r.pcm){
    buffer=audio.createBuffer(1,r.pcm.length,16000);
    buffer.copyToChannel(r.pcm,0);
  }
  draw();if(resume)run();
}
function reset(){
  zoom=1;panX=panY=0;dirty=true;lastUI=-1;
  if(!three)follow=null;
  draw();
}
function mode(enable){
  three=enable;
  $('flat').classList.toggle('on',!three);$('orbit').classList.toggle('on',three);
  $('world').hidden=$('hud').hidden=!three;canvas.hidden=three;$('ray').disabled=!three;
  reset();
}
function status(text){$('status').textContent=text;$('intro').hidden=false}
async function load(file){
  if(!file)return;
  const fileId=matchPattern.exec(file.name)?.[0];
  if(linked && fileId && fileId.toLowerCase()!==matchId.toLowerCase() &&
     !confirm('Имя файла соответствует другому матчу FACEIT. Открыть его?'))return;
  audio.resume();worker?.terminate();stop();r=null;rounds=[];buffer=null;follow=null;mesh=null;
  for(const id of ['left','right','feed','rounds'])$(id).replaceChildren();
  $('map').textContent='ДЕМО';mode(false);controlsReady(false);ctx.clearRect(0,0,canvas.width,canvas.height);
  status('Чтение файла…');
  const current=worker=new Worker('worker.js',{type:'module'});
  current.onerror=e=>{status('Ошибка плеера · '+e.message);current.terminate()};
  current.onmessage=async({data})=>{
    if(current!==worker)return;
    if(data.status)return status(data.status);
    current.terminate();
    if(data.error)return status('Не удалось открыть демку · '+data.error);
    try{
      const key=/^de_[a-z0-9_]+$/.test(data.map)?data.map:'unknown';
      const [nav,geo]=await Promise.all(['json','mesh'].map(ext=>fetch('maps/'+key+'.'+ext).catch(()=>null)));
      const info=nav?.ok?await nav.json():{faces:[],sites:{}};
      const model=geo?.ok?await geo.arrayBuffer():null;
      if(current!==worker)return;
      layout=info;mesh=model;rounds=data.rounds;
      const points=layout.faces.length?layout.faces.flat():rounds.flatMap(a=>a.frames.filter((_,k)=>k%16===0).flatMap(f=>f.players.map(p=>[p.x,p.y,p.z])));
      const bounds=[0,1,2].map(j=>points.reduce(([min,max],v)=>[Math.min(min,v[j]),Math.max(max,v[j])],[Infinity,-Infinity]));
      layout.center=bounds.map(([a,b])=>(a+b)/2);layout.span=bounds.map(([a,b])=>Math.max(1,b-a));
      $('map').textContent=data.map+(mesh?'':' · без схемы');
      controlsReady(true);
      $('ray').disabled=true;
      $('voice').disabled=!data.voice;$('voice').textContent=data.voice?'Голос':'Нет голоса';
      $('orbit').disabled=!mesh;$('orbit').title=mesh?'От первого лица':'Нет модели карты';
      let number=0;
      rounds.forEach((a,i)=>{
        const btn=document.createElement('button');btn.textContent=a.knife?'Ножи':++number;
        btn.title=(a.winner||'')+' · '+time(a.end-a.start);btn.onclick=()=>select(i);
        btn.style.borderBottom='2px solid '+colors[a.winner==='CT'?3:2];
        $('rounds').append(btn);
      });
      $('intro').hidden=true;dirty=true;select(rounds[0].knife&&rounds.length>1?1:0);
    }catch(e){status('Ошибка карты · '+e.message)}
  };
  current.postMessage(file);
}
function radar(players){
  const dpr=Math.min(devicePixelRatio,2);
  const w=Math.round(canvas.clientWidth*dpr),h=Math.round(canvas.clientHeight*dpr);
  if(!w||!h)return;
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;dirty=true}
  const [cx,cy,cz]=layout.center;
  const scale=Math.min(w*.62/layout.span[0],h*.92/layout.span[1])*zoom;
  const target=players.find(p=>p.id===follow);
  if(target)dirty=true;
  const x=v=>w/2+panX*dpr+(v-(target?.x??cx))*scale;
  const y=v=>h/2+panY*dpr-(v-(target?.y??cy))*scale;
  if(dirty){
    base.width=w;base.height=h;const c=base.getContext('2d');
    for(const face of layout.faces){
      c.beginPath();
      for(const [a,b] of face)c.lineTo(x(a),y(b));
      c.closePath();
      c.fillStyle=c.strokeStyle='hsl(235,4%,'+(34+Math.max(-10,Math.min(14,(face[0][2]-cz)*.04)))+'%)';
      c.lineWidth=1.3;c.fill();c.stroke();
    }
    c.textAlign='center';c.font='bold '+22*dpr+'px system-ui';c.fillStyle='#ff9473';
    for(const [site,[a,b]] of Object.entries(layout.sites))c.fillText(site,x(a),y(b));
    dirty=false;
  }
  ctx.clearRect(0,0,w,h);ctx.drawImage(base,0,0);
  for(const p of players){
    ctx.save();ctx.translate(x(p.x),y(p.y));ctx.scale(dpr,dpr);
    ctx.fillStyle=colors[p.team];ctx.strokeStyle='#121722';ctx.lineWidth=2;
    if(p.hp){
      ctx.save();ctx.rotate(-p.yaw*Math.PI/180);
      ctx.beginPath();ctx.moveTo(6,-5);ctx.lineTo(17,0);ctx.lineTo(6,5);ctx.fill();ctx.restore();
      ctx.beginPath();ctx.arc(0,0,8,0,7);ctx.fill();ctx.stroke();
      ctx.font='bold 11px system-ui';ctx.textAlign='center';ctx.strokeText(p.name,0,-13);ctx.fillText(p.name,0,-13);
    }else{ctx.font='bold 17px system-ui';ctx.fillText('×',-5,5)}
    ctx.restore();
  }
}
function panel(players){
  for(const team of [2,3]){
    const side=$(team===2?'left':'right');
    const list=players.filter(p=>p.team===team).sort((a,b)=>a.id.localeCompare(b.id));
    if(side.dataset.ids!==list.map(p=>p.id).join() || !side.childElementCount){
      side.dataset.ids=list.map(p=>p.id).join();side.replaceChildren();
      for(const p of list){
        const btn=document.createElement('button');
        btn.append(document.createElement('span'),document.createTextNode(p.name),document.createElement('small'));
        btn.onclick=()=>{follow=!three&&follow===p.id?null:p.id;panX=panY=0;dirty=true;lastUI=-1;draw()};
        side.append(btn);
      }
    }
    list.forEach((p,i)=>{
      const btn=side.children[i];btn.firstChild.textContent=p.hp;btn.lastChild.textContent=p.gun||'—';
      btn.className=(p.hp?'':'dead ')+(p.id===follow?'active':'');
    });
  }
  $('feed').replaceChildren();
  for(const e of r.events.filter(e=>tick>=e.tick && tick-e.tick<320).slice(-4)){
    const line=document.createElement('div');
    line.textContent=e.event_name==='player_death'?[e.attacker_name,e.weapon,e.user_name].join('  ·  '):
      ({bomb_planted:'Бомба установлена',bomb_defused:'Бомба обезврежена',bomb_exploded:'Взрыв'})[e.event_name];
    $('feed').append(line);
  }
}
function draw(){
  if(!r)return;
  const i=Math.max(0,r.frames.findLastIndex(f=>f.tick<=tick));
  const f=r.frames[i],next=r.frames[i+1];
  const k=next?Math.max(0,(tick-f.tick)/(next.tick-f.tick)):0;
  const players=f.players.map(p=>{
    const q=next?.players.find(a=>a.id===p.id);
    if(!q||!p.hp||!q.hp)return p;
    const mix=key=>p[key]+k*(q[key]-p[key]);
    return {...p,x:mix('x'),y:mix('y'),z:mix('z'),pitch:mix('pitch'),yaw:p.yaw+k*((q.yaw-p.yaw+540)%360-180),moving:Math.hypot(q.x-p.x,q.y-p.y)>2};
  });
  if(three){
    const pov=players.find(p=>p.id===follow&&p.hp)||players.find(p=>p.hp)||players[0];
    if(pov){follow=pov.id;world.draw(players,pov,active('ray'),tick,zoom)}
  }else radar(players);
  if(lastUI!==i){panel(players);lastUI=i}
  $('time').textContent=time(tick-r.start)+' / '+time(r.end+120-r.start);
  $('seek').value=tick-r.start;
}
function loop(){
  requestAnimationFrame(loop);
  if(!playing)return;
  tick=anchor+(audio.currentTime-clock)*64*speed();
  if(tick>=r.end+120){
    if(index+1<rounds.length)return select(index+1);
    stop();tick=r.end+120;
  }
  draw();
}
$('flat').onclick=()=>mode(false);
$('orbit').onclick=()=>{
  if(!mesh||three)return;
  try{world??=createWorld($('world'));world.load(mesh);mode(true)}
  catch(e){mode(false);$('feed').textContent='3D недоступен · '+e.message}
};
$('reset').onclick=reset;
$('ray').onclick=()=>{$('ray').classList.toggle('on');draw()};
$('voice').onclick=()=>{gain.gain.value=$('voice').classList.toggle('on')?1:0};
$('play').onclick=()=>playing?stop():run();
$('speed').onchange=()=>{if(playing)run()};
$('seek').oninput=e=>{if(r)seek(r.start+Number(e.target.value))};
$('file').onchange=e=>{load(e.target.files[0]);e.target.value=''};
window.ondragover=e=>e.preventDefault();
window.ondrop=e=>{e.preventDefault();load(e.dataTransfer.files[0])};
window.onresize=draw;
window.onkeydown=e=>{
  if(!r||e.target.tagName==='SELECT'||!['Space','ArrowLeft','ArrowRight'].includes(e.code))return;
  e.preventDefault();
  if(e.code==='Space')$('play').click();else seek(tick+(e.code==='ArrowLeft'?-320:320));
};
for(const el of [canvas,$('world')])el.onwheel=e=>{
  e.preventDefault();zoom=Math.max(three ? .8 : .45,Math.min(three?3:6,zoom*Math.exp(-e.deltaY*.001)));
  dirty=true;draw();
};
canvas.onpointerdown=e=>canvas.setPointerCapture(e.pointerId);
canvas.onpointermove=e=>{
  if(canvas.hasPointerCapture(e.pointerId)){follow=null;panX+=e.movementX;panY+=e.movementY;dirty=true;lastUI=-1;draw()}
};
mode(false);loop();
const matchId = new URLSearchParams(location.search).get('match');
const matchPattern = /^1-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i;
const linked = matchId && matchPattern.exec(matchId)?.[0] === matchId;
if (linked) {
  $('match').hidden=false;
  $('match').href='https://www.faceit.com/ru/cs2/room/'+matchId;
  $('match').textContent='Комната матча · '+matchId.slice(2,10)+' ↗';
  $('status').textContent='Скачайте демку в комнате матча и перетащите её сюда';
}
$('browse').onclick=$('choose').onclick=()=>$('file').click();
function controlsReady(ready) {
  document.querySelector('footer').hidden=!ready;
  for(const id of ['flat','orbit','reset','voice','ray']) $(id).disabled=!ready;
}
controlsReady(false);
