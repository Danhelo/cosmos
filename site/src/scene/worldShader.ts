/*
 * The world's ground, one full-screen fragment shader. It draws ground only, never sky: the page has one
 * sky canvas (src/components/HorizonShader.tsx) behind everything, and this canvas lies over it.
 *
 * Each pixel casts a ray from the camera (src/scene/camera.ts, same convention) onto a ground plane whose
 * fbm height is drawn as fwidth-antialiased contour lines (every fifth an index contour), fogged into the
 * horizon. A ravine (world.ts RAVINE, written into this source) is carved as a dark trough between
 * {Bob, Carol} and Dave.
 *
 * Output is premultiplied (the canvas is created with premultipliedAlpha: true): vec4(col * a, a), with
 *   a = u_groundIn * (1 - u_fade) * smoothstep(0, FEATHER, distance below the horizon) * (1 - fog).
 * So above the horizon the canvas is clear, the ground comes in over a long soft feather below it (never a
 * line), it is fully clear while the stage slides in under the hero (u_groundIn = 0), and again at the
 * ending (u_fade = 1), when the sky has gone to the page colour. The distance haze is never painted here:
 * fog makes the ground transparent, so what shows through far off is the sky canvas's own colour below its
 * horizon. This canvas never paints a sky colour, so two skies can never meet at any edge.
 *
 * Literals match the tokens: bg #070a14, accent #afc3ff, amber #f5c66b.
 */
import { VALLEY_LIGHT_N, valleyLight, valleyLightAt } from "./beats/study-light";
import type { Frame } from "./frame";
import { RAVINE, RAVINE_WIDTH } from "./world";

/** The feather below the horizon over which the ground comes in, in viewport heights. */
export const FEATHER = 0.12;

export const WORLD_UNIFORMS = [
  "u_res",
  "u_px",
  "u_time",
  "u_cam",
  "u_pitch",
  "u_yaw",
  "u_fov",
  "u_shift",
  "u_camps",
  "u_ripple",
  "u_quiet",
  "u_land",
  "u_octaves",
  "u_hush",
  "u_groundIn",
  "u_fade",
  "u_beam",
  "u_plain",
  "u_valleys",
] as const;

const f = (n: number) => (Number.isInteger(n) ? `${n}.` : String(n));
/** The ravine's distance function, unrolled from world.ts RAVINE (GLSL ES 1.0 has no const arrays). */
const RAVINE_GLSL = RAVINE.slice(1)
  .map((b, i) => {
    const a = RAVINE[i]!;
    return `d=min(d,seg(p,vec2(${f(a[0])},${f(a[1])}),vec2(${f(b[0])},${f(b[1])})));`;
  })
  .join("");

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
// the land's slow drift clock (frozen under reduced motion)
uniform float u_time;
uniform vec3 u_cam;
uniform float u_pitch;
uniform float u_yaw;
uniform float u_fov;
uniform vec2 u_shift;
// xy: camp position, z: warmth 0..1 (the claim: lines turn amber around the camp)
uniform vec3 u_camps[4];
// xy: centre, z: radius of the front, w: strength
uniform vec4 u_ripple;
// the copy column in device px: x, y (from bottom), w, h. Lines quiet down under it.
uniform vec4 u_quiet;
// 0..1 how much of the map shows
uniform float u_land;
// 4 or 5: weak GPUs drop one octave
uniform float u_octaves;
// 0..1 how present the copy column is: the hush under it follows the copy in
uniform float u_hush;
// 0..1 the ground comes in (0 while the stage slides in under the hero)
uniform float u_groundIn;
// 0..1 the ending: the ground goes clear
uniform float u_fade;
// the rover's headlights on the ground: xy position, z heading, w strength (lights the lines ahead, white)
uniform vec4 u_beam;
// 0..1 the study: the ground quiets to a dark plain under the overlay's valleys (the beams still light it)
uniform float u_plain;
// the study: each valley's centre (xy) and its light (z), lifting the land's lines round it as the car arrives
uniform vec3 u_valleys[${VALLEY_LIGHT_N}];

float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x),u.y);}
float fbm(vec2 p){
  float v=0.,a=.5;mat2 m=mat2(1.6,1.2,-1.2,1.6);
  for(int i=0;i<5;i++){ if(float(i)>=u_octaves) break; v+=a*noise(p);p=m*p;a*=.5;}
  return v;
}
float seg(vec2 p,vec2 a,vec2 b){vec2 pa=p-a,ba=b-a;float h=clamp(dot(pa,ba)/dot(ba,ba),0.,1.);return length(pa-ba*h);}
// Distance to the ravine's centre line, ground units.
float ravine(vec2 p){float d=1e4;${RAVINE_GLSL}return d;}
const float RW=${f(RAVINE_WIDTH)};
float ground(vec2 p){
  float h=fbm(p*0.075+vec2(3.1,7.7));
  // A broad basin under the camps, and the ravine's trough.
  vec2 bq=(p-vec2(0.,7.))/vec2(10.,9.);
  float basin=exp(-dot(bq,bq));
  float rv=ravine(p)/RW;
  return h-0.16*basin-0.3*exp(-rv*rv);
}
float hash21(vec2 p){vec3 p3=fract(vec3(p.xyx)*0.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}

void main(){
  vec2 fc=gl_FragCoord.xy;
  vec2 uv=(fc-0.5*u_res)/u_res.y-u_shift;
  float cp=cos(u_pitch),sp=sin(u_pitch);
  // The horizon on screen, in viewport heights from the (shifted) centre; how far below it this pixel is.
  float vh=clamp(sp/max(cp,1e-3)/u_fov,-50.,50.);
  float below=vh-uv.y;
  float a=u_groundIn*(1.-u_fade)*smoothstep(0.,${f(FEATHER)},below);
  if(a<=0.){gl_FragColor=vec4(0.);return;}

  vec3 fwd=vec3(0.,cp,-sp),up=vec3(0.,sp,cp),rt=vec3(1.,0.,0.);
  vec3 d=normalize(fwd+u_fov*(uv.x*rt+uv.y*up));
  // The camera's heading (camera.ts project turns ground points the other way).
  float cy=cos(u_yaw),sy=sin(u_yaw);
  d.xy=vec2(d.x*cy-d.y*sy,d.x*sy+d.y*cy);
  float el=min(d.z,-1e-4);

  vec3 zenith=vec3(0.027,0.039,0.078);
  vec3 amber=vec3(0.961,0.776,0.42);
  vec3 fgc=vec3(.925,.937,.98);

  // The copy column, feathered over about 48 px so it is never a box.
  float fe=48.*u_px;
  vec2 qa=smoothstep(u_quiet.xy-fe,u_quiet.xy+fe*.25,fc)*(1.-smoothstep(u_quiet.xy+u_quiet.zw-fe*.25,u_quiet.xy+u_quiet.zw+fe,fc));
  float quiet=qa.x*qa.y*step(1.,u_quiet.z)*u_hush;
  // Desktop: the whole copy side (left of the column's right edge, top to bottom) is hushed too.
  float side=u_hush*step(.05,u_shift.x)*step(1.,u_quiet.z)*(1.-smoothstep(u_quiet.x+u_quiet.z-40.*u_px,u_quiet.x+u_quiet.z+160.*u_px,fc.x));

  float t=u_cam.z/(-el);
  // Thin air: the ground keeps its lines far out, so while the camera tilts the land reads in perspective.
  float fog=clamp(1.-exp(-t*0.009),0.,1.);
  // The ground's own colour: the same dark the sky canvas paints below its horizon (HorizonShader LAND).
  vec3 g=zenith*1.1;
  if(fog<0.985){
    vec2 p=u_cam.xy+t*d.xy;
    float h=ground(p);
    // The land breathes: the contour levels creep upward very slowly (one level in about a minute).
    float n=h*26.+u_time*.016;
    float w=fwidth(n);
    float dist=abs(fract(n-.5)-.5)/max(w,1e-4);
    float major=step(abs(mod(floor(n+.5),5.)),.5);
    float hw=mix(.75,1.,major)*u_px*.5;
    float l=clamp(hw+.5-dist,0.,1.)*min(1.,hw*2.);
    // Lines closer than about a pixel and a half fade out instead of shimmering.
    float fade=clamp(1.-w*mix(1.25,.3,major),0.,1.);
    // Terrain is the quietest ink on the page: fg at 12% for contours, 18% for index contours.
    float ink=mix(.12,.18,major);
    float warm=0.;
    for(int i=0;i<4;i++){vec3 c=u_camps[i];vec2 dc=p-c.xy;warm+=c.z*exp(-dot(dc,dc)/5.);}
    float rd=length(p-u_ripple.xy);
    warm=clamp(warm+u_ripple.w*exp(-pow((rd-u_ripple.z)/0.6,2.)),0.,1.);
    vec3 lineCol=mix(fgc,amber,warm*.9);
    ink=mix(ink,.42,warm*.8);
    // The plain: the land's own lines sink to a whisper, so the valleys drawn over it read as objects.
    ink*=1.-.82*u_plain;
    // The study's visited valleys: their land comes up in soft light, white (amber is only ever the claim).
    float vl=0.;
    for(int i=0;i<${VALLEY_LIGHT_N};i++){vec3 c=u_valleys[i];vec2 dv=p-c.xy;vl+=c.z*exp(-dot(dv,dv)/70.);}
    ink=mix(ink,.34,clamp(vl,0.,1.)*u_plain);
    // The rover's beams: the lines ahead of it lift, in white light (amber is only ever the claim).
    vec2 bd=p-u_beam.xy;
    vec2 bh=vec2(cos(u_beam.z),sin(u_beam.z));
    float ahead=dot(bd,bh);
    float lat=abs(bd.x*bh.y-bd.y*bh.x);
    float cone=smoothstep(0.,.4,ahead)*exp(-ahead/3.2)*(1.-smoothstep(.1+ahead*.32,.3+ahead*.5,lat));
    ink=mix(ink,mix(.55,.3,u_plain),clamp(cone*u_beam.w,0.,1.));
    // The ravine: a dark trough, its lines sunk in shadow.
    float rv=ravine(p)/RW;
    // Seen from high over the plain (the study) the trough's shadow would read as a stain: it goes with the plain.
    float trough=exp(-rv*rv*1.6)*(1.-u_plain);
    ink*=1.-.75*trough;
    vec2 fq=uv*vec2(.75,1.);
    float focus=1.-.45*smoothstep(.25,.9,length(fq));
    float q=(1.-.9*quiet)*(1.-.55*side);
    g=mix(g,lineCol,min(1.,l*fade*ink*q*focus*mix(1.8,1.,u_land)));
    g*=1.-.45*trough;
  }
  // Far off the ground thins into the sky canvas below it (fog is transparency here, never a colour).
  vec3 col=g;
  a*=1.-fog;

  // The page's light vignette (the sky canvas has the same one, so the two agree).
  vec2 vg=fc/u_res-.5;
  col*=1.-dot(vg,vg)*.22;

  // Static triangular dither of one 8-bit step.
  vec2 dp=mod(floor(fc),1024.);
  col+=(hash21(dp)+hash21(dp+71.3)-1.)*(1./255.);

  col=clamp(col,0.,1.);
  gl_FragColor=vec4(col*a,a);
}`;


/**
 * Ground uniforms the stage does not know about, set after its own (Stage's gl.draw calls this last). The
 * study's per-valley light goes through here, so the stage never needs to change for a new uniform.
 */
export function setExtraUniforms(
  g: WebGLRenderingContext,
  u: Record<string, WebGLUniformLocation | null>,
  f: Frame,
): void {
  // The study writes the valleys' light each frame it runs; any other frame sends them dark.
  if (valleyLightAt.s !== f.s) valleyLight.fill(0);
  g.uniform3fv(u.u_valleys ?? null, valleyLight);
}
