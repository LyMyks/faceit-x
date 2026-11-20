// FACEIT X — live wallpapers drawn in real time with WebGL (no file to download). One shader per kind:
// a black hole and the FX dot matrix; each scene is a kind and a colour.
// The black hole: its accretion disk. Each pixel's light ray is traced backwards from the camera and bent by gravity on its
// way (the Schwarzschild photon orbit, horizon radius = 1), so the far side of the disk shows up above
// and below the hole and the stars behind it get smeared into an Einstein ring. The disk spins faster
// near the middle, and its approaching side is brighter (Doppler beaming).
// Used by content/wpframe.js (the wallpaper under faceit.com) and by the popup (live previews).
(function (root) {
  'use strict';
  if (root.FXScene) return;

  // colour of the disk's gas; the hottest parts turn white whatever the colour
  const SCENES = {
    gold: { name: 'Чёрная дыра', kind: 'hole', disk: [1.0, 0.52, 0.18] },
    red: { name: 'Красная дыра', kind: 'hole', disk: [1.0, 0.2, 0.08] },
    ice: { name: 'Ледяная дыра', kind: 'hole', disk: [0.3, 0.6, 1.0] },
    // the retrowave, aurora and nebula scenes were taken out on 2026-10-22 (the user didn't like them); a saved
    // choice of one of them falls back to the black hole
    matrix: { name: 'Матрица FX', kind: 'matrix', disk: [1.0, 0.23, 0.19] }
  };

  // pixels per frame: auto ≈ 1190×670 stretched, high ≈ 1080p, 4k = the screen itself up to 3840×2160
  const QUALITY = { auto: 800000, high: 2100000, '4k': 3840 * 2160 };

  const VS = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
  const FS = `precision highp float;
uniform vec2 uR;uniform float uT;uniform vec3 uDisk;uniform float uSide;
float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float h31(vec3 p){p=fract(p*vec3(.1031,.1030,.0973));p+=dot(p,p.yzx+33.33);return fract((p.x+p.y)*p.z);}
// value noise, periodic in y (the disk's angle wraps around)
float vn(vec2 p,float P){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);float y0=mod(i.y,P),y1=mod(i.y+1.,P);
  return mix(mix(h21(vec2(i.x,y0)),h21(vec2(i.x+1.,y0)),u.x),mix(h21(vec2(i.x,y1)),h21(vec2(i.x+1.,y1)),u.x),u.y);}
float fbm(vec2 p,float P){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*vn(p,P);p*=2.;P*=2.;a*=.5;}return s;}
float vn3(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(mix(h31(i),h31(i+vec3(1,0,0)),f.x),mix(h31(i+vec3(0,1,0)),h31(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h31(i+vec3(0,0,1)),h31(i+vec3(1,0,1)),f.x),mix(h31(i+vec3(0,1,1)),h31(i+vec3(1,1,1)),f.x),f.y),f.z);}
const float RIN=2.6,ROUT=12.;
vec4 disk(vec3 q,vec3 rd){
  float r=length(q.xz);
  if(r<RIN||r>ROUT)return vec4(0.);
  float rr=(r-RIN)/(ROUT-RIN);
  float a=atan(q.z,q.x)+uT*2.4/pow(r,1.5);
  float P=14.;
  vec2 c=vec2(r*.75,a/6.2831853*P);
  float n=fbm(c,P),m=fbm(c*vec2(2.,2.)+vec2(5.2,0.),P*2.);
  float prof=smoothstep(0.,.05,rr)*pow(1.-rr,1.5)/(.25+rr*3.2);
  float dens=prof*(.25+1.9*n*n*m);
  vec3 v=-normalize(vec3(-q.z,0.,q.x));
  float beta=clamp(.6/sqrt(r-1.),0.,.62);
  float D=sqrt(1.-beta*beta)/(1.-beta*dot(v,-rd));
  float I=dens*D*D*D*1.25;
  vec3 hot=vec3(1.,.95,.86);
  vec3 col=mix(uDisk*uDisk*1.2,hot,clamp(I*I*.18+(1.-rr)*.12,0.,1.))*I;
  return vec4(col,clamp(dens*1.6,0.,.97));
}
vec3 sky(vec3 d){
  vec3 c=vec3(0.);
  // the Milky Way: a band of glow and dust across the sky, with a coloured nebula here and there
  vec3 gn=normalize(vec3(.35,1.,.25));
  float band=exp(-pow(dot(d,gn),2.)*22.);
  float dust=vn3(d*6.)*.6+vn3(d*13.)*.4;
  c+=band*max(vec3(0.),vec3(.07,.065,.085)*pow(dust,2.)*1.6-vec3(.04,.035,.03)*smoothstep(.55,.8,vn3(d*9.+3.)));
  float neb=vn3(d*2.3)*.6+vn3(d*5.1)*.4;
  c+=vec3(.3,.1,.38)*pow(neb,5.)*.35+vec3(.08,.2,.4)*pow(vn3(d*3.1+21.),5.)*.3+uDisk*pow(vn3(d*3.7+9.),6.)*.1;
  // stars in three sizes; the small ones crowd into the band
  for(int l=0;l<3;l++){
    float s=l==0?55.:l==1?130.:260.;
    vec3 g=d*s,id=floor(g),f=fract(g)-.5;
    float h=h31(id+float(l)*31.7);
    float th=l==2?.9-band*.12:l==1?.935:.955; // more of the small ones: they stay sharp under glass
    if(h>th){
      // small, crisp points: FACEIT's glass panels blur what is behind them, and a big bright star turned
      // into a grey blob the size of a coin there
      float b=pow(max(0.,1.-length(f)*(l==0?3.6:l==1?3.8:3.8)),4.)*(h-th)/(1.-th)*(l==0?3.:l==1?2.2:1.4);
      b*=.7+.3*sin(uT*1.7+h*91.);
      c+=b*mix(vec3(.7,.82,1.),vec3(1.,.83,.65),fract(h*37.));
    }
  }
  return c;
}
void main(){
  vec2 uv=(gl_FragCoord.xy-.5*uR)/uR.y,uv0=uv;
  float az=uT*.012,el=mix(.11,.2,uSide)+.035*sin(uT*.04),dist=mix(23.,26.,uSide);
  vec3 ro=vec3(sin(az)*cos(el),sin(el),-cos(az)*cos(el))*dist;
  vec3 fw=normalize(-ro),rt=normalize(cross(vec3(0.,1.,0.),fw)),up=cross(fw,rt);
  // the hole off the middle and the disk rolled: a little for the straight view, a lot for the side view
  // (there it sits in the right part of the screen, clear of FACEIT's centre column, the disk on a diagonal)
  uv.x-=mix(.08,.5,uSide);uv.y-=mix(0.,.04,uSide);
  float ro_=mix(.12,.62,uSide);uv=mat2(cos(ro_),-sin(ro_),sin(ro_),cos(ro_))*uv;
  vec3 v=normalize(fw*1.35+uv.x*rt+uv.y*up),p=ro;
  vec3 hv=cross(p,v);float h2=dot(hv,hv);
  vec3 col=vec3(0.);float A=0.;bool hole=false;
  for(int i=0;i<220;i++){
    float r2=dot(p,p),r=sqrt(r2);
    if(r<1.){hole=true;break;}
    float dt=clamp(.035+.065*r,.03,1.1);
    vec3 nv=normalize(v-1.5*h2*p/(r2*r2*r)*dt);
    vec3 np=p+nv*dt;
    if(p.y*np.y<0.){vec3 q=mix(p,np,p.y/(p.y-np.y));vec4 d=disk(q,nv);col+=(1.-A)*d.rgb;A+=(1.-A)*d.a;if(A>.98)break;}
    p=np;v=nv;
    if(r>dist*1.5&&dot(p,v)>0.)break;
  }
  if(!hole)col+=(1.-A)*sky(v);
  col=1.-exp(-col*1.35);
  col=pow(col,vec3(.92));
  col*=1.-.22*dot(uv0,uv0); // a soft vignette around the screen's own middle
  gl_FragColor=vec4(col,1.);
}`;

  // ---- the dot matrix (same uniforms: uR size, uT time, uDisk colour, uSide 1 = the view off the middle) ----
  const COMMON = `precision highp float;
  uniform vec2 uR;uniform float uT;uniform vec3 uDisk;uniform float uSide;
  float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
  float vn(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);
    return mix(mix(h21(i),h21(i+vec2(1,0)),u.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),u.x),u.y);}
  float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<5;i++){s+=a*vn(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return s;}
  `;

  // FX matrix: a dot-matrix screen (Nothing style) with waves running across it
  const MATRIX = COMMON + `
  void main(){
    float cell=max(9.,uR.y/64.);
    vec2 id=floor(gl_FragCoord.xy/cell),f=fract(gl_FragCoord.xy/cell)-.5;
    vec2 p=((id+.5)*cell-.5*uR)/uR.y;
    float t=uT*.3;
    float v=fbm(p*1.8+vec2(t*.5,-t*.35));
    float r=0.;
    for(int i=0;i<3;i++){float fi=float(i);
      vec2 c=vec2(sin(t*.6+fi*2.1)*.55+mix(0.,.4,uSide),cos(t*.45+fi*1.7)*.32);
      float d=length(p-c);r+=sin(d*16.-uT*1.8-fi*2.)*exp(-d*2.2);}
    float e=clamp(v*1.9-.62+r*.38,0.,1.);
    float rad=.14+.28*e;
    float dm=smoothstep(rad,rad-.09,length(f));
    vec3 c=mix(vec3(.3,.3,.33),uDisk,smoothstep(.4,.8,e));
    c=mix(c,vec3(1.),smoothstep(.93,1.,e)*.6);
    float tw=h21(id+floor(uT*1.3));
    c+=vec3(.8)*step(.9975,tw)*.7;
    vec3 col=c*dm*(.3+e*1.3);
    col*=1.-.2*dot(p,p);
    gl_FragColor=vec4(col,1.);
  }`;

  const SHADERS = { hole: FS, matrix: MATRIX };

  // draws the scene into a canvas until stop(); budget = how many pixels to compute per frame (the canvas
  // is stretched to its CSS size — the picture is soft anyway), fps = the frame rate cap
  function start(canvas, { scene = 'gold', speed = 1, budget = 'auto', fps = 60, view = 'side' } = {}) {
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, depth: false, preserveDrawingBuffer: true, powerPreference: 'low-power' });
    if (!gl) return null;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    // one program per kind, built the first time it is shown
    const progs = {};
    let uR, uT, uDisk, uSide;
    function use(kind) {
      let p = progs[kind];
      if (!p) {
        p = gl.createProgram();
        gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));
        gl.attachShader(p, sh(gl.FRAGMENT_SHADER, SHADERS[kind] || FS));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return false;
        progs[kind] = p;
      }
      gl.useProgram(p);
      const loc = gl.getAttribLocation(p, 'a');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      uR = gl.getUniformLocation(p, 'uR'); uT = gl.getUniformLocation(p, 'uT'); uDisk = gl.getUniformLocation(p, 'uDisk'); uSide = gl.getUniformLocation(p, 'uSide');
      return true;
    }
    const calm = root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let t = 40, sp = speed, last = 0, raf = 0, sc = SCENES[scene] || SCENES.gold;
    if (!use(sc.kind) && !(sc = SCENES.gold, use('hole'))) return null;
    budget = QUALITY[budget] || budget;
    let side = view === 'straight' ? 0 : 1;

    function draw() {
      const dpr = Math.min(2, root.devicePixelRatio || 1);
      let W = (canvas.clientWidth || canvas.width) * dpr, H = (canvas.clientHeight || canvas.height) * dpr;
      const k = Math.min(1, Math.sqrt(budget / Math.max(1, W * H)));
      W = Math.max(2, Math.round(W * k)); H = Math.max(2, Math.round(H * k));
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      gl.viewport(0, 0, W, H);
      gl.uniform2f(uR, W, H);
      gl.uniform1f(uT, t);
      gl.uniform3fv(uDisk, sc.disk);
      gl.uniform1f(uSide, side);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    function loop(now) {
      raf = requestAnimationFrame(loop);
      // nothing is drawn while the tab is hidden or the canvas isn't on screen
      if (document.hidden || !canvas.offsetParent) { last = now; return; }
      // 120 = as fast as the screen refreshes (a 60 Hz screen stays at 60)
      if (last && fps < 120 && now - last < 1000 / fps - 2) return;
      t += (last ? Math.min(now - last, 100) : 0) / 1000 * sp * (calm ? 0.25 : 1);
      last = now;
      draw();
    }
    raf = requestAnimationFrame(loop);
    return {
      setSpeed(v) { sp = v; },
      setScene(k) { const n = SCENES[k] || SCENES.gold; if (use(n.kind)) sc = n; },
      // how many pixels a frame computes (the canvas is stretched to the screen) and the frame-rate cap
      setQuality(q) { budget = QUALITY[q] || budget; },
      setFps(v) { fps = Number(v) || 60; },
      // 'side': the hole at the right, the disk on a diagonal; 'straight': in the middle
      setView(v) { side = v === 'straight' ? 0 : 1; },
      // one frame as a picture (the popup's preview of what is on)
      snapshot(type = 'image/jpeg', q = 0.82) { draw(); return canvas.toDataURL(type, q); },
      stop() { cancelAnimationFrame(raf); gl.getExtension('WEBGL_lose_context')?.loseContext(); }
    };
  }

  root.FXScene = { SCENES, QUALITY, start };
})(typeof window !== 'undefined' ? window : globalThis);
