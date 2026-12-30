/** Metre-space enamel, gaskets, shaded bevels and reflective glass. The same
 * coordinates work on a curved loft and across the facets of an angular cab. */
export const trainFinish = /* glsl */ `
uniform vec2 uUpper;
uniform vec3 uLocoGlass;
uniform vec3 uLocoLamps;
uniform float uWidth;
float frame(vec2 p, vec2 size, float radius) {
  vec2 q = abs(p) - size + radius;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}
float blade(vec2 p, vec2 a, vec2 b) {
  vec2 d = b-a;
  return length(p-a-d*clamp(dot(p-a,d)/dot(d,d),0.0,1.0));
}
const vec3 rubber = vec3(.009,.014,.021);
vec3 pane(float d, float h, float x) {
  if (d > -.017) return h < .42 ? vec3(.39,.43,.46) : vec3(.045,.057,.068);
  if (d > -.053) return rubber;
  float horizon = smoothstep(.38,.52,h + .04*sin(2.2*x));
  vec3 sky = mix(vec3(.034,.067,.086),vec3(.14,.242,.32),horizon);
  sky *= 1.0-.55*smoothstep(.63,1.,h);
  sky += .024*smoothstep(.6,.78,sin(3.*x-1.9*h));
  return sky * .78 * (.48+.52*smoothstep(.05,.1,-d));
}
void sideFinish(inout vec3 c, inout vec3 glow, int t, int f, bool selected) {
  vec3 p = vCar;
  float y = p.y, x = p.x;
  bool loco = uLivery[t].w < .5;
  float front = vHalf - ((f&1)!=0 ? uCar.w : 0.);
  float rear = -vHalf + ((f&2)!=0 ? uCar.w : 0.);
  float left = rear + uCar.z, right = front - uCar.z;
  #ifdef TRAIN_REGIONAL
    if(!loco && y<.87 && abs(x)>7.45) {
      if(y<.8) discard;
      c=vec3(.12);
    }
  #endif
  #ifdef TRAIN_METRO
    if(x>0.) left=.42; else right=-.42;
  #endif
  if (loco) {
    if(y<.79) discard;
    if(y<1.22 && abs(y-1.08)<.016) c*=.35;
    float ax = abs(x);
    if(y > 3.41) {
      c = uColours[t*8+4];
      if (ax < 6.3 && y < 3.81 && mod(ax+.18,3.2)<2.85)
        c *= mix(.18,.7,step(.5,fract(24.*y)));
    } else if (ax < 6.0 && y>1.36 && y<3.26) {
      c *= .95+.05*smoothstep(.0,.04,abs(fract(x*.58)-.5));
    }
  }
  for (int i=0;i<6;i++) {
    vec3 door = uDoors[t*6+i];
    if(door.z<=0.) continue;
    float centre=door.x*vHalf+door.y, dx=abs(x-centre), w=door.z*.5;
    #ifdef TRAIN_REGIONAL
      if (!loco && y>uCar.y+.1 && abs(x)<7.38) {left=-7.38;right=7.38;continue;}
    #endif
    if (x<centre) right=min(right,centre-w-.13);
    else left=max(left,centre+w+.13);
    float base=loco?1.24:uCar.x, top=loco?3.31:uCar.y;
    if(dx<w+.06 && y>base-.1 && y<top+.06) {
      float d=frame(vec2(dx,y-(top+base)*.5),vec2(w,(top-base)*.5),.07);
      bool twin=door.z>1.2;
      if(d<.037) {
        c=selected?uSelection:uColours[t*8+3];
        if(d>-.025 || (twin && dx<.022)) c=rubber;
        else if(y<base+.06) c=vec3(.34);
        else {
          float a=twin ? dx-.5*w : dx, b=twin ? .5*w : w;
          float low=base+(twin?.52:.91), high=top-.13;
          float glass=frame(vec2(a,y-(low+high)*.5),vec2(b-.067,(high-low)*.5),.085);
          if(glass<0.) {
            c=pane(glass,(y-low)/(high-low),x);
            if(!loco && glass<-.055) glow=.68*cabinGlow;
          }
          if(abs(dx-(twin?.067:w-.12))<.026 && abs(y-base-.88)<.135)
            c=vec3(.58,.61,.63);
          if(twin && abs(length(vec2(dx-.099,y-base-.96))-.049)<.017) c=vec3(.42,.78,.12);
        }
      }
      if(loco && abs(dx-w+.05)<.017 && y<2.52 && y>1.35) c=vec3(.58);
      if(y<base-.03 && dx<w) c=vec3(.14);
      return;
    }
  }
  #ifdef TRAIN_COMMUTER
    if(!selected && y>3.09 && y<3.205) c=vec3(.78);
  #endif
  #if defined(TRAIN_STREET) || defined(TRAIN_METRO)
    if(abs(y-uCar.x-.033)<.013 || abs(y-uWindows.y-.23)<.012) c*=.48;
    if(y<uWindows.x && abs(fract(x*.52)-.5)<.004) c*=.68;
  #endif
  if(loco) return;
  float sill=uWindows.x, head=uWindows.y;
  #ifdef TRAIN_REGIONAL
    if (abs(x)>7.38) {
      sill=1.86; head=2.93;
      if(x>0.) left=max(left,7.38); else right=min(right,-7.38);
    }
    else if(abs(x)>7.07 && y<2.8) return;
    else if (y>uUpper.x-.1) { sill=uUpper.x; head=uUpper.y; }
  #endif
  if(y<sill || y>head) return;
  if(uLivery[t].z>.5) c=uColours[t*8+6];
  float span=right-left;
  if(x<left || x>right || span<.54) return;
  float pitch=span/max(1.,floor(span/uWindows.z+.5));
  float dx=(fract((x-left)/pitch)-.5)*pitch;
  float d=frame(vec2(dx,y-(sill+head)*.5),vec2(.5*(pitch-uWindows.w),.5*(head-sill)-.026),.115);
  if(d<0.) {
    float h=(y-sill)/(head-sill);
    c=pane(d,h,x);
    if(d<-.056) {
      glow=cabinGlow*(.72+.12*sin(13.*floor((x-left)/pitch)));
      #if defined(TRAIN_STREET) || defined(TRAIN_METRO) || defined(TRAIN_COMMUTER)
        if(abs(h-.78)<.012) {c=rubber;glow=vec3(0.);}
      #endif
    }
  }
}
void cabFinish(inout vec3 c,inout vec3 glow,int t,int f,bool selected,bool front) {
  vec3 p=vCar;
  float y=p.y, z=front?-p.z:p.z, az=abs(z);
  float back=vHalf-(front?p.x:-p.x);
  bool loco=uLivery[t].w<.5;
  vec3 glass=loco?uLocoGlass:uGlass.xyz;
  vec3 lamp=loco?uLocoLamps:uLamps.xyz;
  float h=(y-glass.x)/(glass.y-glass.x);
  bool head=(f&(front?16:64))!=0, tail=(f&(front?32:128))!=0;
  float face=abs(normalize(vCarNormal).x);
  vec2 uv=vec2(z,y);
  #ifdef TRAIN_EXPRESS
    if (!selected) {
      float band=1.39-.395*(1.-smoothstep(.38,3.95,back));
      c=abs(y-band)<.127 ? uColours[t*8+1] : uColours[t*8];
    }
    // Swept black visor seen from above, narrowing towards the hatch.
    float a=(back-4.45)/1.62;
    float rim=length(vec2(z/(1.065+.19*a),a))-1.;
    if(y>2.14 && rim<.08) {
      c=rim>-.025 ? rubber : pane(-.18,.48+a*.45,z);
      if(abs(a+.62)<.012 || blade(vec2(z,a),vec2(-.67,-.61),vec2(.48,-.47))<.023) c=rubber;
      return;
    }
    if(y>1.82 && y<3.18 && back>4.45 && az>.87) {
      float d=frame(vec2(back-6.15,y-2.39-.22*clamp(back-5.9,-.95,.95)),vec2(1.11,.4),.17);
      if(d<0.) {c=pane(d,(y-2.)/.97,back);return;}
    }
    if(back<2.4) {
      float seam=back-.52-.36*pow(abs(y-1.24),2.);
      if(abs(seam)<.014 || (abs(y-1.02)<.012 && back<.56)) c*=.36;
    }
    if(y<.66) c*=.56;
    if(back>1.68 || az<.46) return;
    uv=vec2((back-.71)*1.19+.89,y);
    az=uv.x;
  #else
    #ifdef TRAIN_REGIONAL
      if(!loco && y<.80 && back>1.21) discard;
    #endif
    #if defined(TRAIN_STREET) || defined(TRAIN_METRO)
      if(y<.32) c=rubber;
      if(face<.52 && y>glass.x-.06 && y<glass.y+.04 && back>.3) c=rubber;
      if(y>glass.x && y<glass.y && back>.59+.37*h && az>uWidth*.83) {
        float d=frame(vec2(back-uCar.w+.72-.15*h,h-.5),vec2(.65-.15*h,.49),.05);
        if(d<0.) { c=pane(d,h,back);return; }
      }
    #else
    if(y>glass.x-.14 && y<glass.y+.16 && back>uCar.w-.98 && az>uWidth*.79) {
      float a=back-uCar.w+.57+.14*h;
      float d=frame(vec2(a,h-.5),vec2(.455,.492),.095);
      if(d<.045){ c=d>0.?rubber:pane(d,h,back);return; }
    }
    #endif
    if(face<.18) return;
    float halfGlass=glass.z*(1.-.095*h);
    float d=frame(vec2(z,h-.5),vec2(halfGlass,.5),loco?.055:.145);
    #if defined(TRAIN_STREET) || defined(TRAIN_METRO) || defined(TRAIN_COMMUTER)
      if(y>glass.x-.135+.075*az && y<uDisplay.y+.105 && az<halfGlass+.17) c=rubber;
    #endif
    #ifdef TRAIN_REGIONAL
      if(!loco && az<1.05-.05*(y-2.) && y>1.61) c=y<3.95 ? rubber : vec3(.12);
    #endif
    if(d<.045) {
      c=d>0.?rubber:pane(d,h,z);
      if(loco && az<.036) c=rubber;
      float w=loco?az:z;
      #ifdef TRAIN_STREET
      if(blade(vec2(z,h),vec2(-.21,.035),vec2(.47,.38))<.019 ||
         blade(vec2(z,h),vec2(-.07,.045),vec2(.58,.39))<.014) c=rubber;
    #else
      if(blade(vec2(w,h),vec2(.69,.04),vec2(loco?.43:-.25,.19))<.018 ||
         blade(vec2(w,h),vec2(loco?.21:-.66,.23),vec2(loco?.74:.34,.14))<.016) c=rubber;
      #endif
      return;
    }
    if(uDisplay.w>.5 && !loco && y>uDisplay.x-.03 && y<uDisplay.y+.03 && az<uDisplay.z+.055) {
      c=vec3(.005);
      return;
    }
    #ifdef TRAIN_COMMUTER
      if(y>3.55 && az<.128 && y<3.72) {c=vec3(.64);if(head) glow=vec3(2.);return;}
      if(y>1.71 && y<1.96 && az<.99) c=vec3(.08,.094,.111);
    #endif
    if(loco && y<.79) discard;
    #ifdef TRAIN_IC
      if (!loco && y>1.94 && y<3.64 && az<1.16-.08*(y-2.)) c=rubber;
    #endif
    if(loco && y>1.78 && y<2.08 && az<1.19) c=vec3(.82);
    if(abs(y-lamp.x+.37)<.018) c*=.4;
    #ifdef TRAIN_METRO
      if(y<.89 && az<.78) c=rubber;
      if(y>.9 && y<1.38 && abs(az-.72-.49*(y-.9))<.016) c*=.25;
      if(abs(y-1.12)<.011 && az<.85) c*=.35;
    #endif
    #ifdef TRAIN_STREET
      if(abs(y-.247)<.069 && abs(az-.71)<.068) c=vec3(.61,.009,.01);
      if(abs(z)<.009 && y<.92 && y>.32) c*=.5;
    #else
      #ifndef TRAIN_METRO
        if(y<1.14 && az<.39 && y>.5) c=rubber;
      #endif
    #endif
    
    if(loco && az<.123 && abs(y-glass.x+.098)<.059) {
      c=vec3(.65); if(head)glow=vec3(2.);return;
    }
  #endif
  vec2 lens=vec2(az-lamp.y,y-lamp.x);
  float r=lamp.z;
  #ifdef TRAIN_EXPRESS
    lens.x-=.83*lens.y; lens.y*=.81;
  #endif
  #ifdef TRAIN_METRO
    lens=vec2(-lens.y,lens.x-.44*lens.y);
  #endif
  #ifdef TRAIN_STREET
    lens.x=-lens.x-.14;
    lens.y*=1.47;
  #endif
  float surround=frame(lens+vec2(.99*r,0.),vec2(2.38*r,1.38*r),loco?.024:r*.83);
  if(surround<.022) {
    c=surround>0.?vec3(.27):loco?vec3(.06):rubber;
    float main=length(lens)/r, red=length(lens+vec2(1.99*r,0.))/r;
    if(main<1.) {
      c=main>.82?vec3(.26):vec3(.91,.92,.84);
      if(head)glow=vec3(2.4,2.3,2.);
    } else if(red<.78) {
      c=vec3(.45,.012,.009);
      if(tail)glow=vec3(1.8,.06,.025);
    }
  }
}
`;
