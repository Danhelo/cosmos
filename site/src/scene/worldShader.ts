/*
 * The world's ground and sky, one full-screen fragment shader. Each pixel casts a ray from the
 * camera (src/scene/camera.ts, same convention): below the horizon it lands on a ground plane whose
 * fbm height is drawn as fwidth-antialiased contour lines (every fifth an index contour), fogged into
 * the horizon; above it, the night sky with stars in angular cells.
 *
 * The horizon is the hero's own. The sky gradient, the dusk wash and band, and the five line-drawn
 * ridges are the hero's formulas (src/components/HorizonShader.tsx) measured from wherever this
 * camera puts the horizon, with the same noise, seeds and drift clock, so the hero's landscape goes
 * on below its edge and the camera tilts down from it. The ridges dissolve (u_ridge) as the camera
 * climbs, and the contour map comes up from under them; at the end tilt they come back.
 *
 * The sky and dusk palette are adapted from 21st.dev "Shader Sky" by radiumcoders:
 * https://21st.dev/@radiumcoders/components/shader-sky (via src/components/HorizonShader.tsx).
 * Literals match the tokens: bg #070a14, accent #afc3ff, amber #f5c66b.
 *
 * Unit "stage" owns and tunes this file.
 */

export const WORLD_UNIFORMS = [
  "u_res",
  "u_px",
  "u_time",
  "u_cam",
  "u_pitch",
  "u_fov",
  "u_shift",
  "u_camps",
  "u_dusk",
  "u_ripple",
  "u_quiet",
  "u_land",
  "u_octaves",
  "u_ridgeT",
  "u_lift",
  "u_ridge",
  "u_veil",
  "u_exit",
  "u_hush",
] as const;

export type WorldUniform = (typeof WORLD_UNIFORMS)[number];

export const WORLD_FRAG = `
#extension GL_OES_standard_derivatives : enable
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 u_res;
// device px per CSS px
uniform float u_px;
// star twinkle clock (frozen under reduced motion)
uniform float u_time;
uniform vec3 u_cam;
uniform float u_pitch;
uniform float u_fov;
uniform vec2 u_shift;
// xy: camp position, z: warmth 0..1
uniform vec3 u_camps[4];
uniform float u_dusk;
// xy: centre, z: radius of the front, w: strength
uniform vec4 u_ripple;
// the copy column in device px: x, y (from bottom), w, h. Lines and stars quiet down under it.
uniform vec4 u_quiet;
// 0..1 how much of the map shows
uniform float u_land;
// 4 or 5: weak GPUs drop one octave
uniform float u_octaves;
// the hero's drift clock, so its ridges and these are the same ridges
uniform float u_ridgeT;
// the hero's camera lift: nearer ridges sink as it rises
uniform float u_lift;
// 0..1 how much of the hero's ridges shows: 1 at the handoff and the last horizon, 0 over the map
uniform float u_ridge;
// device-px rows (from the bottom) where the stage goes from clear (x) to opaque (y), over the hero's foot
uniform vec2 u_veil;
uniform float u_exit;
// 0..1 how present the copy column is: the hush under it (lines, ridges, stars) follows the copy in
uniform float u_hush;

float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x),u.y);}
float fbm(vec2 p){
  float v=0.,a=.5;mat2 m=mat2(1.6,1.2,-1.2,1.6);
  for(int i=0;i<5;i++){ if(float(i)>=u_octaves) break; v+=a*noise(p);p=m*p;a*=.5;}
  return v;
}
float ground(vec2 p){
  float h=fbm(p*0.075+vec2(3.1,7.7));
  float valley=exp(-pow(p.x/6.5,2.))*smoothstep(-70.,-5.,p.y);
  return h-0.22*valley;
}

// The hero's ridge noise, unchanged (HorizonShader.tsx: hash11, noise1, dune).
float hash11(float n){n=fract(n*0.1031);n*=n+33.33;n*=n+n;return fract(n);}
float hash21(vec2 p){vec3 p3=fract(vec3(p.xyx)*0.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
float noise1(float x){float i=floor(x);float f=fract(x);f=f*f*f*(f*(f*6.-15.)+10.);return mix(hash11(i),hash11(i+1.),f);}
float dune(float x,float seed){
  return noise1(x+seed)*.64+noise1(x*2.13+seed*1.7+4.)*.26+noise1(x*4.31+seed*2.3+9.)*.10;
}

void main(){
  vec2 fc=gl_FragCoord.xy;
  // Over the hero's foot, rows above the veil's clear edge are fully see-through: shade nothing there.
  if(fc.y>u_veil.x){gl_FragColor=vec4(0.);return;}
  vec2 uv=(fc-0.5*u_res)/u_res.y-u_shift;
  float aspect=u_res.x/max(u_res.y,1.);
  float cp=cos(u_pitch),sp=sin(u_pitch);
  vec3 fwd=vec3(0.,cp,-sp),up=vec3(0.,sp,cp),rt=vec3(1.,0.,0.);
  vec3 d=normalize(fwd+u_fov*(uv.x*rt+uv.y*up));
  float el=d.z;

  vec3 zenith=vec3(0.027,0.039,0.078);
  vec3 low=vec3(0.066,0.094,0.208);
  vec3 amber=vec3(0.961,0.776,0.42);
  vec3 ember=vec3(0.92,0.43,0.13);
  vec3 mauve=vec3(0.30,0.22,0.44);
  vec3 lineCool=vec3(0.686,0.765,1.0);

  // The horizon on screen, in viewport heights from the (shifted) centre, and the hero's measures from it.
  float vh=clamp(sp/max(cp,1e-3)/u_fov,-50.,50.);
  float sy=uv.y-vh;
  float alt=max(sy,0.);
  float gx=min(.17*aspect,.32);
  float gdx=(uv.x-gx)*max(1.,.85/aspect);

  // The copy column, feathered over about 48 px so it is never a box.
  float fe=48.*u_px;
  vec2 qa=smoothstep(u_quiet.xy-fe,u_quiet.xy+fe*.25,fc)*(1.-smoothstep(u_quiet.xy+u_quiet.zw-fe*.25,u_quiet.xy+u_quiet.zw+fe,fc));
  float quiet=qa.x*qa.y*step(1.,u_quiet.z)*u_hush;
  // Desktop: the whole copy side (left of the column's right edge, top to bottom) is hushed too.
  float side=u_hush*step(.05,u_shift.x)*step(1.,u_quiet.z)*(1.-smoothstep(u_quiet.x+u_quiet.z-40.*u_px,u_quiet.x+u_quiet.z+160.*u_px,fc.x));

  // Sky: the hero's zenith navy easing into the lighter blue at the horizon, and its dusk.
  vec3 col=mix(low,zenith,1.-exp(-alt*3.4));
  vec2 gd=vec2(gdx*.7,sy*2.6);
  float wash=exp(-dot(gd,gd)*7.5);
  float band=exp(-alt*13.)*exp(-gdx*gdx*1.1);
  col*=1.-.55*wash*u_dusk;
  col+=(mauve*exp(-alt*4.5)*exp(-gdx*gdx*.4)*.07+ember*wash*.22+amber*band*.40)*u_dusk;

  if(el>=0.){
    // Stars in angular cells, so they stay put while the camera tilts. Dimmed by the air near the
    // horizon, drowned by the dusk, and quiet under the copy like the lines.
    vec2 sc=vec2(atan(d.x,d.y),asin(clamp(el,-1.,1.)))*90.;
    vec2 ci=floor(sc);float r=hash(ci);
    if(r>.972){
      vec2 off=vec2(hash(ci+7.1),hash(ci+3.3))-.5;
      float sd=length(fract(sc)-.5-off*.6);
      float mag=pow(hash(ci+5.9),4.);
      float tw=.78+.22*sin(u_time*(.5+1.9*r)+r*40.);
      float star=smoothstep(.09+.05*mag,.0,sd)*tw*(.5+.9*mag);
      float clear=smoothstep(0.,.2,alt)*(1.-.8*u_dusk*wash)*(1.-.85*quiet);
      col+=star*clear*mix(vec3(.76,.84,1.),vec3(1.,.9,.76),step(.7,hash(ci+1.7)));
    }
  } else {
    float t=u_cam.z/(-el);
    // Thin air: the ground keeps its lines far out, so while the camera tilts the land reads in
    // perspective all the way to the horizon instead of a blank band.
    float fog=clamp(1.-exp(-t*0.009),0.,1.);
    // Far off, the ground goes to the colour the sky has at the horizon, so the two meet without an edge.
    vec3 far=mix(zenith*1.25,col,smoothstep(-.12,0.,el));
    vec3 g=zenith*1.1;
    if(fog<0.985){
      vec2 p=u_cam.xy+t*d.xy;
      float h=ground(p);
      // The land breathes: the contour levels creep upward very slowly (one level in about a minute),
      // so a resting map is never a still image. Frozen under reduced motion (u_time stays 0).
      float n=h*26.+u_time*.016;
      float w=fwidth(n);
      // Distance to the nearest contour in device px, and a stroke of a set width in CSS px:
      // 0.75 px for the contours, 1 px for every fifth (the index contours).
      float dist=abs(fract(n-.5)-.5)/max(w,1e-4);
      float major=step(abs(mod(floor(n+.5),5.)),.5);
      float hw=mix(.75,1.,major)*u_px*.5;
      float l=clamp(hw+.5-dist,0.,1.)*min(1.,hw*2.);
      // Lines closer than about a pixel and a half fade out instead of shimmering; the index contours,
      // five times as far apart, hold on five times as far, so in the distance only they remain.
      float fade=clamp(1.-w*mix(1.25,.3,major),0.,1.);
      // Terrain is the quietest ink on the page: fg at 10% for contours, 16% for index contours, so the
      // story's strokes (roads, trails, camps) always carry at least three times its contrast.
      // (12% and 18%: at the 1.5 DPR cap a 0.75 px line covers one device pixel at most.)
      vec3 fgc=vec3(.925,.937,.98);
      float ink=mix(.12,.18,major);
      float warm=0.;
      for(int i=0;i<4;i++){vec3 c=u_camps[i];vec2 dc=p-c.xy;warm+=c.z*exp(-dot(dc,dc)/5.);}
      // The rumour's front: a thin warm band travelling outward through the land.
      float rd=length(p-u_ripple.xy);
      warm=clamp(warm+u_ripple.w*exp(-pow((rd-u_ripple.z)/0.6,2.)),0.,1.);
      // Warmth turns the lines amber and lifts them, so a camp that took the claim up glows in its land.
      vec3 lineCol=mix(fgc,amber,warm*.9);
      ink=mix(ink,.42,warm*.8);
      // Relief: the lines are strongest where the camera looks and ease off toward the edges.
      vec2 fq=uv*vec2(.75,1.);
      float focus=1.-.45*smoothstep(.25,.9,length(fq));
      // Under the copy the land nearly goes quiet, and the copy side stays hushed, so no index
      // contour runs through a headline.
      float q=(1.-.9*quiet)*(1.-.55*side);
      // While the camera tilts (the map not yet down) the land is lit a little brighter, so it is the
      // ground the eye follows from the ridges to the map; it settles to terrain ink as the map lands.
      g=mix(g,lineCol,min(1.,l*fade*ink*q*focus*mix(1.8,1.,u_land)));
    }
    col=mix(g,far,fog);
  }

  // The hero's ridges, far to near, hung from the horizon.
  float pxh=1./u_res.y;
  float aa=.75/u_px;
  float widen=pow(max(1.,1.3/aspect),.7);
  vec3 warmCol=amber;
  float warmth=exp(-gdx*gdx*2.2)*u_dusk;
  if(u_ridge>.002&&sy<.2){
    for(int i=0;i<5;i++){
      float fi=float(i);
      float k=fi/4.;
      float base=vh-.03-k*k*.25-u_lift*k*.55;
      float amp=mix(.05,.13,k);
      float freq=mix(3.,1.,k)*widen;
      float shift=u_ridgeT*mix(.004,.034,k*k)+fi*17.3;
      float seed=fi*31.7;
      float r=dune(uv.x*freq+shift,seed);
      float r2=dune((uv.x+pxh)*freq+shift,seed);
      float slope=(r2-r)*amp/pxh;
      float hh=base+amp*r;
      float dd=(uv.y-hh)/sqrt(1.+slope*slope)*u_res.y/u_px;
      vec3 fill=vec3(.020,.028,.058);
      fill=mix(fill,vec3(.050,.068,.150),(1.-k)*.55);
      fill+=ember*warmth*(1.-k)*(1.-k)*.07;
      // Solid like the hero's while the ridges are whole; as they dissolve, each fill also thins out
      // below its crest, so the map comes up from the foot of the frame rather than all at once.
      float below=max(hh-uv.y,0.);
      // The fills go in the first third of the dissolve (five stacked fills, even faint, hide the land);
      // the lines linger, so for most of the tilt the ridges' lines and the contours share the ground.
      float fillK=smoothstep(.86,1.,u_ridge);
      float cover=(1.-smoothstep(-aa,aa,dd))*fillK*exp(-below*(1.-fillK)*10.);
      col=mix(col,fill,cover);
      vec3 lc=mix(lineCool,warmCol,warmth*.85);
      float strength=mix(.20,.42,k);
      float half_w=mix(.5,.7,k);
      float line=1.-smoothstep(half_w-aa,half_w+aa,abs(dd));
      float bloom=exp(-abs(dd)/mix(3.,6.,k))*.08;
      col+=lc*(line+bloom)*strength*u_ridge*(1.-.8*quiet)*(1.-.4*side);
    }
  }

  // The hero's light vignette.
  vec2 vg=fc/u_res-.5;
  col*=1.-dot(vg,vg)*.22;

  // As the stage unpins into the cosmos section, the land under the last horizon goes to the page
  // colour, so the sky carries on into the star field with no edge.
  float top=fc.y/u_res.y;
  col=mix(col,zenith,u_exit*smoothstep(.15,0.,top));

  // Static triangular dither of one 8-bit step (no clock: an idle frame stays the same frame).
  vec2 dp=mod(floor(fc),1024.);
  col+=(hash21(dp)+hash21(dp+71.3)-1.)*(1./255.);

  // Over the hero's foot the stage is see-through, so the two pictures of one horizon cross-fade.
  float a=1.-smoothstep(u_veil.y,u_veil.x,fc.y);
  gl_FragColor=vec4(clamp(col,0.,1.),a);
}`;
