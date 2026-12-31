import { marks } from './train-atlas'; /** Metre-space enamel, gaskets, shaded bevels and reflective glass. The same
 * coordinates work on a curved loft and across the facets of an angular cab. */

export const trainFinish = /* glsl */ `
uniform int uProduct;
const int ICE=${marks.ice}, SBAHN=${marks.sbahn}, REGIO=${marks.doubledeck}, IC=${marks.intercity};
const int NIGHTJET=${marks.nightjet}, FLIX=${marks.flixtrain}, HLB=${marks.hlb}, VIAS=${marks.vias};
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
  if((uProduct==HLB || uProduct==VIAS) && !selected) {
    if(y>3.24) c=uColours[t*8+3];
    if(uProduct==VIAS && y>2.99 && y<3.07) c=vec3(.006,.13,.31);
    if(uProduct==HLB && (((f&1)!=0 && p.x>front-1.23) || ((f&2)!=0 && p.x<rear+1.23)) && y>.79 && y<3.24) c=vec3(1.,.62,.014);
  }
  if(uProduct==NIGHTJET && y>3.23 && !loco) {
    vec2 cell=vec2(x*3.,y*5.);
    float star=fract(dot(floor(cell),vec2(.618,.39)));
    if(length(fract(cell)-vec2(.23+star*.6, .15+star*.64))<.046 && star>.5) c=vec3(.91);
  }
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
        // An express train's stripe runs across its doors.
        #ifndef TRAIN_EXPRESS
        c=selected?uSelection:uColours[t*8+3];
        #endif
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
    if(!selected && (uProduct==SBAHN || uProduct<0) && y>3.09 && y<3.205) c=vec3(.78);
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
      // Through the sky reflection a dim seat back and the ceiling strip
      // remain visible, especially when the saloon is lit.
      float seat=1.-smoothstep(.14,.19,h+.11*smoothstep(.24,.32,abs(fract(x*1.14)-.5)));
      float rail=1.-smoothstep(.01,.028,abs(h-.865));
      c*=1.-.38*seat;
      c+=.032*rail;
      glow=cabinGlow*(.54+.095*sin(13.*floor((x-left)/pitch))+.2*rail-.33*seat);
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

  #ifdef TRAIN_EXPRESS
    // The stripe narrows and dips below the lamps, round the front. The product name breaks it.
    if (!selected) {
      float dip=1.-smoothstep(.35,4.3,back);
      float band=1.38-.2*dip, wide=.14-.065*dip;
      c=y<band-wide ? uColours[t*8+2] : uColours[t*8];
      if(abs(y-band)<wide && abs(back-5.17)>.72) c=uColours[t*8+1];
    }
    // The windscreen: a wide oval seen from the front, high in the curve below the roof.
    float a=(y-2.93)/.6;
    float rim=length(vec2(z/(1.02-.07*a),a))-1.;
    if(rim<.03) {
      c=rim>-.045 ? rubber : pane(-.18,.46+a*.4,z);
      if(blade(vec2(z,a),vec2(-.5,-.76),vec2(.42,-.5))<.022) c=rubber;
      return;
    }
    // The lounge's side window, its top falling to a point beside the windscreen.
    if(back>2.62 && y>1.86 && y<3. && az>.8) {
      float u=clamp((back-2.66)/3.02,0.,1.);
      float top=1.97+.93*u*(2.-u);
      float d=max(max(1.96-y,y-top),back-5.68);
      if(d<0.) {
        c=pane(d,(y-1.96)/.97,back);
        if(abs(fract((back-2.98)/.9)-.5)>.474) c=rubber;
        return;
      }
    }
    float third=length(vec2(z,y-2.19));
    if(third<.085) {
      c=third>.056 ? rubber : vec3(.8,.81,.74);
      if(head && third<.056) glow=vec3(1.8,1.76,1.6);
      return;
    }
    if(y<1.9) {
      // Joints of the nose cone and of the coupler doors.
      if(abs(back-1.25)<.012 || (az<.008 && y<1.5)) c*=.55;
    }
    if(y<.64) c*=mix(1.,.56,smoothstep(0.,.6,uCar.w-back));
    // The lamps: dark slanted wedges, tops outwards, ribbed above the lenses.
    vec2 wedge=vec2(az-lamp.y-.45*(y-lamp.x),y-lamp.x);
    float edge=frame(wedge,vec2(.165,.165),.035);
    if(back>1.3 || edge>.012) return;
    c=edge>0. ? vec3(.33) : rubber;
    if(edge<-.02 && wedge.y>.02 && fract(wedge.y*21.)<.3) c=vec3(.13);
    if(length(wedge-vec2(-.055,-.062))<lamp.z) {
      c=vec3(.9,.91,.84);
      if(head) glow=vec3(2.4,2.3,2.);
    } else if(length(wedge-vec2(.082,-.066))<.046) {
      c=vec3(.2,.012,.012);
      if(tail) glow=vec3(1.8,.06,.025);
    }
    return;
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
    if((uProduct==HLB || uProduct==VIAS) && !selected) {
      if(y>.79) c=uProduct==HLB?vec3(1.,.62,.014):uColours[t*8];
      if(y>3.24 || (y>1.13 && az<.45+.39*(y-1.) && face>.45)) c=uColours[t*8+3];
    }
    if(y>glass.x-.14 && y<glass.y+.16 && back>uCar.w-.98 && az>uWidth*.79) {
      float a=back-uCar.w+.57+.14*h;
      float d=frame(vec2(a,h-.5),vec2(.455,.492),.095);
      if(d<.045){ c=d>0.?rubber:pane(d,h,back);return; }
    }
    #endif
    if(loco && y<.79) discard;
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
      float upper=length(vec2(z,y-3.655));
      if(upper<.089) {
        c=upper<.055?vec3(.83,.84,.78):rubber;
        if(head && upper<.055) glow=vec3(2.);
        return;
      }
      if(y>1.71 && y<1.96 && az<.99) c=vec3(.08,.094,.111);
    #endif

    #ifdef TRAIN_IC
      if (!loco && y>1.94 && y<3.64 && az<1.16-.08*(y-2.)) c=rubber;
    #endif
    if(loco && (uProduct==IC || uProduct==REGIO) && y>1.78 && y<2.08 && az<1.19) c=vec3(.82);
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
uniform sampler2D uAtlas;
void decal(inout vec3 c,vec2 p,vec2 size,int mark) {
  if(uProduct<0 && mark<${marks.second}) return;
  vec2 uv=p/size+.5;
  if(any(greaterThan(abs(uv-.5),vec2(.5)))) return;
  vec2 cell=vec2(mark%4,mark/4);
  vec4 ink=texture2D(uAtlas,vec2(0.,1.)+(cell+uv)*vec2(.25,-.03125));
  c=mix(c,ink.rgb,ink.a);
}
void led(inout vec3 c,inout vec3 glow,vec2 p,vec2 size) {
  vec2 uv=p/size+.5;
  if(any(greaterThan(abs(uv-.5),vec2(.5)))) return;
  vec2 cell=vec2(mod(vSign,4.),floor(vSign*.25));
  vec4 ink=texture2D(uAtlas,vec2(0.,.875)+(cell+uv)*vec2(.25,-.015625));
  c=mix(vec3(.003,.007,.009),ink.rgb,ink.a);
  glow=ink.rgb*ink.a*1.55;
}
void cabMarks(inout vec3 c,inout vec3 glow,int t,bool front) {
  vec3 p=vCar;
  float x=front?-p.z:p.z, back=vHalf-(front?p.x:-p.x);
  bool loco=uLivery[t].w<.5;
  #ifdef TRAIN_EXPRESS
    if(back<.8) decal(c,vec2(x,1.5-p.y),vec2(1.12,.238),0);
    if(back>3.8 && abs(p.z)>1.1) decal(c,vec2((5.17-back)*sign(-x),1.4-p.y),vec2(2.35,.62),uProduct);
    return;
  #endif
  if(abs(vCarNormal.x)<.45) return;
  if(loco) {
    decal(c,vec2(x,1.93-p.y),vec2(1.32,.286),uProduct==IC||uProduct==REGIO?0:uProduct);
    if(vSign>.5) led(c,glow,vec2(x,3.666-p.y),vec2(1.48,.208));
    return;
  }
  if(uDisplay.w>.5) led(c,glow,vec2(x,.5*(uDisplay.x+uDisplay.y)-p.y),vec2(2.*uDisplay.z,uDisplay.y-uDisplay.x));
  #if defined(TRAIN_STREET) || defined(TRAIN_METRO)
    decal(c,vec2(x+.39,uLamps.x+.095-p.y),vec2(.65,.158),uProduct);
  #elif defined(TRAIN_COMMUTER)
    if(uProduct==HLB && abs(x)<.236 && abs(p.y-1.394)<.106) c=vec3(1.);
    decal(c,vec2(x,1.394-p.y),vec2(1.13,.265),uProduct==SBAHN?0:uProduct);
  #else
    decal(c,vec2(x,1.411-p.y),vec2(1.16,.241),uProduct==REGIO||uProduct==IC?0:uProduct);
  #endif
}
void sideMarks(inout vec3 c,inout vec3 glow,int t,int f) {
  vec3 p=vCar;
  float x=p.x*sign(p.z);
  bool loco=uLivery[t].w<.5;
  if(loco) {
    if(uProduct==NIGHTJET || uProduct==FLIX) decal(c,vec2(x,2.275-p.y),vec2(8.51,1.85),uProduct);
    else decal(c,vec2(x,2.17-p.y),vec2(2.34,.56),0);
    if(vSign>.5) led(c,glow,vec2(x-5.11,3.06-p.y),vec2(1.58,.21));
    return;
  }
  // Name below the glazing, LED board in the cant rail or the inter-deck panel.
  #if defined(TRAIN_STREET) || defined(TRAIN_METRO)
    #ifdef TRAIN_METRO
      float signX=5.1;
    #else
      float signX=(f&1)!=0?vHalf-4.9:2.1;
    #endif
    led(c,glow,vec2(x-signX*sign(p.z),uWindows.y+.159-p.y),vec2(1.61,.215));
    decal(c,vec2(x-signX*sign(p.z),uWindows.x-.239-p.y),vec2(1.08,.279),uProduct);
  #elif defined(TRAIN_COMMUTER)
    led(c,glow,vec2(x-3.32,(uProduct==SBAHN || uProduct<0?2.76:2.61)-p.y),vec2(1.73,.238));
    decal(c,vec2(x+3.76,uProduct==SBAHN?1.36-p.y:1.037-p.y),vec2(1.31,.372),uProduct);
    if(uProduct==SBAHN) decal(c,vec2(x-3.28,1.36-p.y),vec2(1.14,.272),0);
  #elif defined(TRAIN_REGIONAL)
    led(c,glow,vec2(x-4.36,2.55-p.y),vec2(1.76,.24));
    decal(c,vec2(x+.27,2.55-p.y),vec2(1.89,.43),uProduct);
    decal(c,vec2(x+1.69,2.55-p.y),vec2(1.3,.32),0);
  #else
    #ifdef TRAIN_EXPRESS
      // Use the first entrance, which is aft on the cab car and forward on coaches.
      vec3 entry=uDoors[t*6];
      float signX=entry.x*(vHalf-1.59)+entry.y;
      led(c,glow,vec2(x-signX*sign(p.z),uWindows.y-.19-p.y),vec2(1.68,.235));
    #else
      led(c,glow,vec2(x-3.17,1.717-p.y),vec2(1.91,.244));
    #endif
    if(uProduct==ICE || uProduct==IC) decal(c,vec2(x+2.91,1.36-p.y),vec2(1.33,.34),0);
    if(uProduct==NIGHTJET || uProduct==FLIX) decal(c,vec2(x,1.356-p.y),vec2(4.26,.733),uProduct);
    else if(uProduct!=ICE || (f&3)==0) decal(c,vec2(x,1.075-p.y),vec2(2.46,.469),uProduct);
  #endif
  #if !defined(TRAIN_STREET) && !defined(TRAIN_METRO)
    vec3 entrance=uDoors[t*6];
    float door=entrance.x*vHalf+entrance.y+(entrance.z>1.2?.35:0.);
    float classY=uCar.y-.253;
    if(entrance.z>0. && abs(p.x-door)<.142 && abs(p.y-classY)<.164) {
      c=rubber;
      glow=vec3(0.);
      decal(c,vec2(x-door*sign(p.z),classY-p.y),vec2(1.1,.339),(f&8192)!=0?${marks.first}:${marks.second});
    }
  #endif
}
`;
