import * as T from './three.js';

// CS2 world coordinates are Z-up. The mesh contains indexed triangles, in Hammer units.
export function createWorld(canvas) {
  const renderer=new T.WebGLRenderer({canvas,antialias:true});
  renderer.setPixelRatio(Math.min(1.5,devicePixelRatio));
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(74,1,1,16000);
  camera.up.set(0,0,1);
  scene.background=new T.Color(0x87a3b8);
  scene.fog=new T.FogExp2(0x9caec0,0.00027);
  const sun=new T.DirectionalLight(0xffedcd,2.1);
  sun.position.set(500,-700,950);
  const ambient=new T.HemisphereLight(0xe4f2ff,0xa69b90,1.55);
  ambient.position.set(0,0,1);
  scene.add(sun,ambient,camera);
  const surface=new T.MeshStandardMaterial({color:0xb8b3a5,flatShading:true,side:T.DoubleSide});
  const map=new T.Mesh(new T.BufferGeometry(),surface);
  scene.add(map);
  const box=new T.BoxGeometry(),sphere=new T.SphereGeometry(1,12,10);
  const dark=new T.MeshStandardMaterial({color:0x28303b});
  const teams=[0,0,0xffa32f,0x33b8ff].map(color=>new T.MeshStandardMaterial({color}));
  function part(parent,material,x,y,z,w,h,d,geo=box){
    const obj=new T.Mesh(geo,material);
    obj.position.set(x,y,z);obj.scale.set(w,h,d);parent.add(obj);
    return obj;
  }
  const rifle=new T.Group();
  camera.add(rifle);
  part(rifle,dark,5,-5,-14,3,4,13);
  part(rifle,dark,5,-4,-24,1.5,1.5,10);
  part(rifle,dark,5,-2.5,-15,1,1,4);
  part(rifle,dark,5,-6,-18,2,6,3);
  const models=[];
  function actor(team) {
    const body=new T.Group(), mat=teams[team];
    scene.add(body);
    part(body,mat,0,0,42,16,24,27);
    part(body,dark,-8,0,42,6,19,21);
    part(body,mat,1,0,63,8,8,9,sphere);
    part(body,dark,8,0,63,3,7,3);
    const legs=[];
    for(const side of [-1,1]){
      const leg=new T.Group();
      body.add(leg);leg.position.set(0,side*6,31);
      part(leg,mat,0,0,-14,9,10,28);
      part(leg,dark,3,0,-28,15,10,6);
      legs.push(leg);
      part(body,mat,9,side*12,48,22,7,8);
    }
    part(body,dark,24,-6,51,37,5,6);
    part(body,dark,43,-6,52,14,2,2);
    const ghost=new T.MeshBasicMaterial({color:teams[team].color,transparent:true,opacity:.48,depthFunc:T.GreaterDepth,depthWrite:false});
    const silhouette=body.clone();
    silhouette.traverse(o=>{if(o.isMesh){o.material=ghost;o.renderOrder=2}});
    body.add(silhouette);
    return {body,legs,silhouette,team};
  }
  return {
    load(buffer){
      const [,version,n,m]=new Uint32Array(buffer,0,4);
      if(version!==1 || 16+12*(m+n)!==buffer.byteLength)throw Error('Неизвестная геометрия');
      const geometry=new T.BufferGeometry();
      geometry.setAttribute('position',new T.BufferAttribute(new Float32Array(buffer,16,n*3),3));
      geometry.setIndex(new T.BufferAttribute(new Uint32Array(buffer,16+n*12,m*3),1));
      geometry.computeVertexNormals();
      map.geometry.dispose();map.geometry=geometry;
    },
    draw(players,pov,xray,tick,zoom) {
      const w=canvas.clientWidth,h=canvas.clientHeight;
      if(!w||!h)return;
      if(canvas.width!==Math.floor(w*renderer.getPixelRatio()) || canvas.height!==Math.floor(h*renderer.getPixelRatio()))renderer.setSize(w,h,false);
      camera.aspect=w/h;camera.zoom=zoom;camera.updateProjectionMatrix();
      camera.position.set(pov.x,pov.y,pov.z+64);
      const yaw=pov.yaw*Math.PI/180,pitch=pov.pitch*Math.PI/180;
      camera.lookAt(pov.x+Math.cos(yaw)*Math.cos(pitch),pov.y+Math.sin(yaw)*Math.cos(pitch),pov.z+64-Math.sin(pitch));
      rifle.visible=!!pov.gun && !/knife|grenade|c4/i.test(pov.gun);
      models.forEach(m=>m.body.visible=false);
      for(const p of players){
        if(!p.hp || p.id===pov.id)continue;
        let model=models.find(m=>!m.body.visible && m.team===p.team);
        if(!model){model=actor(p.team);models.push(model)}
        model.body.visible=true;
        model.body.position.set(p.x,p.y,p.z);
        model.body.rotation.z=p.yaw*Math.PI/180;
        model.silhouette.visible=xray;
        model.legs.forEach((leg,i)=>leg.rotation.y=p.moving?Math.sin(tick*.23+i*Math.PI)*.48:0);
      }
      renderer.render(scene,camera);
    }
  };
}
