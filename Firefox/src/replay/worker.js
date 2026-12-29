import {mixVoice} from './voice.js';
import init, {parseHeader, parseEvents, ChunkParser} from './demoparser.js';
import {Decompress} from './fzstd.js';

const limit = 768 * 1024 * 1024;
async function unpack(file) {
  if (file.size > limit) throw Error('Размер файла превышает 768 МБ');
  const magic = new Uint8Array(await file.slice(0,4).arrayBuffer());
  const zst = magic.join() === '40,181,47,253';
  const gzip = magic[0] === 31 && magic[1] === 139;
  if (!zst && !gzip) return new Uint8Array(await file.arrayBuffer());
  const parts = [];
  let size = 0;
  function collect(chunk) {
    size += chunk.length;
    if (size > limit) throw Error('Распакованная демка превышает 768 МБ');
    parts.push(chunk.slice());
  }
  const stream = gzip ? file.stream().pipeThrough(new DecompressionStream('gzip')) : file.stream();
  const reader = stream.getReader();
  const decoder = zst && new Decompress(collect);
  while (true) {
    const {value,done} = await reader.read();
    if (decoder) decoder.push(value || new Uint8Array(),done);
    else if (value) collect(value);
    if (done) break;
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { result.set(part,offset); offset += part.length; }
  return result;
}

self.onmessage = async ({data:file}) => {
  try {
    await init();
    const bytes = await unpack(file);
    if (new TextDecoder().decode(bytes.subarray(0,8)) !== 'PBDEMS2\0') throw Error('Нужна запись CS2 в формате .dem, .dem.zst или .dem.gz');
    postMessage({status:'Поиск раундов и событий…'});
    const map = parseHeader(bytes).get('map_name');
    const events = parseEvents(bytes,['round_freeze_end','round_end','player_death','bomb_planted','bomb_defused','bomb_exploded'])
      .map(row=>Object.fromEntries(row)).sort((a,b)=>a.tick-b.tick);
    const rounds = [];
    let start;
    for (const e of events) {
      if (e.event_name==='round_freeze_end') start=e.tick;
      if (e.event_name==='round_end' && start!=null && e.tick>start) {
        rounds.push({start,end:e.tick,winner:e.winner});
        start=undefined;
      }
    }
    if (!rounds.length) throw Error('В записи не найдено завершённых раундов');
    // FACEIT often records a knife round before the pistol round.
    if (rounds.length>1 && rounds[0].end<6400) {
      const first=events.filter(e=>e.tick>=rounds[0].start && e.tick<=rounds[0].end && e.event_name==='player_death');
      if (first.length && first.every(e=>e.weapon?.includes('knife'))) rounds[0].knife=true;
    }
    const ticks=[];
    for (const [i,r] of rounds.entries()) {
      r.events=events.filter(e=>e.tick>=r.start && e.tick<=r.end && !e.event_name.startsWith('round_'));
      r.frames=[];
      const stop=Math.min(r.end+128,rounds[i+1]?.start??Infinity);
      if (stop-r.start>64*900 || ticks.length>120000) throw Error('Слишком длинная запись');
      for (let t=r.start;t<stop;t+=8) ticks.push(t);
    }
    const parser=new ChunkParser(bytes,'ticks',ticks,{wantedProps:['X','Y','Z','pitch','yaw','health','team_num','active_weapon_name']});
    const frames=new Map();
    for(let i=0;;i++) {
      const rows=parser.nextChunk();
      if (!rows) break;
      for(const row of rows) {
        const {tick,steamid,name,X,Y,Z,pitch,yaw,health,team_num,active_weapon_name}=Object.fromEntries(row);
        if (![2,3].includes(team_num) || ![X,Y,Z].every(Number.isFinite)) continue;
        if (!frames.has(tick)) frames.set(tick,{tick,players:[]});
        frames.get(tick).players.push({id:steamid||name,name,x:X,y:Y,z:Z,pitch:pitch||0,yaw:yaw||0,hp:health||0,team:team_num,gun:active_weapon_name||''});
      }
      postMessage({status:'Позиции игроков · '+Math.min(100,Math.round(100*(i+1)/parser.chunkCount))+'%'});
    }
    parser.free();
    let index=0;
    for(const t of ticks) {
      while(rounds[index+1]?.start<=t) index++;
      if(frames.has(t)) rounds[index].frames.push(frames.get(t));
    }
    const valid=rounds.filter(r=>r.frames.length);
    if (!valid.length) throw Error('В записи нет координат игроков');
        postMessage({status:'Декодирование голоса…'});
    let voice=0;
    try { voice=await mixVoice(bytes,valid); } catch(e) {console.warn(e)}
    postMessage({map,rounds:valid,voice},valid.filter(r=>r.pcm).map(r=>r.pcm.buffer));
  } catch(e) { postMessage({error:String(e.message||e).slice(0,220)}); }
};

