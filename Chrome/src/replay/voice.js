import snappy from './snappy.js';
class Bits {
  constructor(data) {this.data=data;this.pos=0}
  read(n) {
    const i=this.pos>>>3, s=this.pos&7, d=this.data;
    this.pos+=n;
    if(this.pos>d.length*8)throw Error('Short packet');
    return ((d[i]|d[i+1]<<8|d[i+2]<<16|d[i+3]<<24)>>>s)&((1<<n)-1);
  }
  variable(){
    let v=0;
    for(let i=0;i<35;i+=7){
      const b=this.read(8);v|=(b&127)<<i;
      if(b<128)return v>>>0;
    }
    throw Error('Invalid varint');
  }
  bytes(n){
    if(n*8>this.data.length*8-this.pos)throw Error('Invalid length');
    if(!(this.pos&7)){
      const start=this.pos/8;this.pos+=8*n;
      return this.data.subarray(start,start+n);
    }
    return Uint8Array.from({length:n},()=>this.read(8));
  }
}
function fields(data){
  const stream=new Bits(data),obj={};
  while(stream.pos<data.length*8){
    const tag=stream.variable(),key=tag>>>3;
    switch(tag&7){
      case 0:obj[key]=stream.variable();break;
      case 1:obj[key]=stream.bytes(8);break;
      case 2:obj[key]=stream.bytes(stream.variable());break;
      case 5:obj[key]=stream.bytes(4);break;
      default:throw Error('Invalid field');
    }
  }
  return obj;
}
export function* voicePackets(bytes){
  const demo=new Bits(bytes);demo.pos=16*8;
  while(demo.pos<bytes.length*8){
    const cmd=demo.variable(),tick=demo.variable(),size=demo.variable();
    if(!(cmd&63))break;
    let data=demo.bytes(size);
    if((cmd&63)!==7)continue;
    if(cmd&64){
      if(new Bits(data).variable()>16777216)throw Error('Packet too large');
      data=snappy.uncompress(data);
    }
    const payload=fields(data)[3];
    if(!payload)continue;
    const packet=new Bits(payload);
    while(packet.pos+14<=payload.length*8){
      const b=packet.read(6),type=(b&15)|(packet.read([0,4,8,14][b>>4])<<4);
      const n=packet.variable();
      if(type!==47){packet.pos+=n*8;continue}
      const msg=fields(packet.bytes(n));
      if(msg[1])yield {tick,msg,a:fields(msg[1])};
    }
  }
}

import OpusDecoder from './opus.js';
export async function mixVoice(bytes,rounds) {
  const decoders=new Map();
  let index=0, decoded=0;
  try {
    for(const {tick,msg,a} of voicePackets(bytes)) {
      if(a[1]!==2 || !a[2]?.length || tick<rounds[0].start)continue;
      while(index+1<rounds.length && tick>=rounds[index+1].start)index++;
      const r=rounds[index];
      if(tick>r.end+128)continue;
      const slot=msg[8]??msg[2];
      if(!decoders.has(slot)){
        if(decoders.size>=32)continue;
        const decoder=new OpusDecoder({channels:1,sampleRate:16000});
        await decoder.ready;
        decoders.set(slot,{decoder});
      }
      const state=decoders.get(slot);
      const offsets=a[8] && new DataView(a[8].buffer,a[8].byteOffset,a[8].length);
      let begin=0;
      // At 64 ticks/s each tick corresponds to 250 mono samples.
      const target=tick*250;
      if(!state.pos || Math.abs(target-state.pos)>1600)state.pos=target;
      for(let i=0;i<(a[7]||1);i++){
        const end=(a[7]||1)===1 ? a[2].length : offsets?.getUint32(i*4,true) & 0xffffff;
        if(end<=begin || end>a[2].length)break;
        const pcm=state.decoder.decodeFrame(a[2].subarray(begin,end)).channelData[0];
        begin=end;
        if(!pcm?.length)continue;
        r.pcm??=new Float32Array((r.end+130-r.start)*250);
        let pos=state.pos-r.start*250;
        for(let j=0;j<pcm.length && pos<r.pcm.length;j++,pos++)if(pos>=0)r.pcm[pos]+=pcm[j];
        state.pos+=pcm.length;
        decoded++;
      }
    }
  } finally {for(const {decoder} of decoders.values())decoder.free()}
  return decoded;
}

