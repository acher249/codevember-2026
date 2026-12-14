"use client";

import { soundUrl } from "./soundtrack";

import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { output, positionWorld, vec4 } from "three/tsl";
import { SURFACE, sea, underwater } from "@/17-kelp/water";
import { useDispose } from "@/shared/engine/dispose";
import type { Flight } from "./Mission";

import { distancePastLip, descentFraction } from "@/17-kelp/shelf";
import { boatWakes, hullWaterHeight } from "@/17-kelp/sea";

const LEAD_OVERHEAD = 24;
const SPEED = 7.6;
const PASSES = [
  {aft:0, side:0, scale:1},
  {aft:5.8, side:3.2, scale:.86}
];
type Course = {x:number;z:number;angle:number;started:boolean};
type RadioCue={buffer?:AudioBuffer;reached:boolean;played:boolean;unavailable?:boolean};
type BoatAudio={
  fins:ReturnType<typeof finStrokes>;
  context:AudioContext; buffer?:AudioBuffer; callout?:AudioBuffer; announced:boolean;
  cliff:RadioCue; descent:RadioCue; finale:RadioCue; radioFreeAt:number;
  followup?:AudioBuffer; followupAt?:number;
  channels:{gain:GainNode;pan:StereoPannerNode;played:boolean}[];
};

// Share the radio's audio clock and gesture unlock. Only movement starts a
// stroke, so an idle diver never gets a delayed kick from a queued timer.
function finStrokes(context:AudioContext){
  const takes:{buffer:AudioBuffer;level:number}[]=[];
  let last=-1, next=0;
  let playing:{source:AudioBufferSourceNode;gain:GainNode}|undefined;
  function update(swimming:boolean){
    const now=context.currentTime;
    if(!swimming){
      next=0;
      if(playing){
        playing.gain.gain.setTargetAtTime(0,now,.012);
        playing.source.stop(now+.055);
        playing=undefined;
      }
      return;
    }
    if(!takes.length || context.state!=="running" || now<next)return;
    const choices=last<0 ? takes.length : Math.max(1,takes.length-1);
    last=(last+1+Math.floor(Math.random()*choices))%takes.length;
    const {buffer,level}=takes[last];
    const source=context.createBufferSource(), gain=context.createGain();
    source.buffer=buffer;
    source.playbackRate.value=.96+Math.random()*.08;
    gain.gain.value=level*(.94+Math.random()*.12);
    source.connect(gain).connect(context.destination);
    playing={source,gain};
    source.onended=()=>{
      if(playing?.source===source)playing=undefined;
      source.disconnect();gain.disconnect();
    };
    source.start();
    next=now+buffer.duration/source.playbackRate.value+.04+Math.random()*.2;
  }
  return {takes,update};
}

const HALF_PASS = 4;

// Local +X is forward. Keep the painted panels, chines and outdrive in one indexed draw.
function hullGeometry(detailed:boolean) {
  const parts:THREE.BufferGeometry[]=[];
  function panel(g:THREE.BufferGeometry,paint:string){
    const c=new THREE.Color(paint), n=g.getAttribute("position").count;
    const colors=new Float32Array(n*3);
    for(let i=0;i<n;i++)c.toArray(colors,3*i);
    g.setAttribute("color",new THREE.BufferAttribute(colors,3));
    g.deleteAttribute("uv");
    parts.push(g);
  }
  // Interpolate beam and draft independently of the V-shaped cross section.
  const stations=new THREE.CatmullRomCurve3([
    [-2.9,.94,.51],[-2.48,1.03,.58],[-1.5,1.09,.66],[0,1.08,.69],
    [1.2,.95,.64],[2.1,.65,.52],[2.8,.27,.31],[3.1,.032,.09]
  ].map(v=>new THREE.Vector3(...v)));
  const rows=stations.getPoints(detailed?42:14);
  const profile=[[-1,.34],[-.99,-.28],[-.93,-.49],[-.86,-.51],[-.49,-.77],
    [0,-1],[.49,-.77],[.86,-.51],[.93,-.49],[.99,-.28],[1,.34]];
  const point=(v:THREE.Vector3,col:number)=>{
    const [w,h]=profile[col];
    return new THREE.Vector3(v.x,v.z*h,v.y*w);
  };
  // Separate strips keep the hard knuckles of a planing hull sharply lit.
  for(let col=0;col<profile.length;col++){
    const vertices:THREE.Vector3[]=[],indices:number[]=[];
    rows.forEach((row,i)=>{
      vertices.push(point(row,col),point(row,(col+1)%profile.length));
      const k=i*2;
      if(i>0)indices.push(k-2,k,k-1,k-1,k,k+1);
    });
    const strip=new THREE.BufferGeometry().setFromPoints(vertices);
    strip.setIndex(indices);strip.computeVertexNormals();
    panel(strip,col===2 || col===7?"#697775":col===0 || col===9?"#1b2627":"#374644");
  }
  for(const end of [0,rows.length-1]){
    const face=new THREE.BufferGeometry().setFromPoints(profile.map((_,i)=>point(rows[end],i)));
    const indices:number[]=[];
    for(let i=1;i<profile.length-1;i++)indices.push(0,i,i+1);
    face.setIndex(end?indices.reverse():indices);face.computeVertexNormals();
    panel(face,"#263031");
  }
  if(detailed){
    for(const col of [1,4,5,6,9]){
      const rail=new THREE.CatmullRomCurve3(rows.slice(0,-3).map(row=>point(row,col)));
      panel(new THREE.TubeGeometry(rail,36,(col===1 || col===9) ? .061 : .033,6),
        col===5?"#839088":col===4 || col===6?"#526463":"#18201f");
    }
    // Anti-ventilation plate, skeg and tapered gear case around the prop shaft.
    panel(new THREE.BoxGeometry(.54,.03,.39).translate(-3,-.55,0),"#283738");
    panel(new THREE.SphereGeometry(1,14,10).scale(.11,.24,.023).rotateZ(-.39).translate(-2.99,-1.05,0),"#233433");
    panel(new THREE.SphereGeometry(1,20,12).scale(.32,.105,.105).translate(-2.92,-.89,0),"#64706b");
  }
  panel(new THREE.SphereGeometry(1,detailed?20:8,detailed?16:6)
    .scale(.18,.58,.10).rotateZ(-.19).translate(-2.91,-.40,0),"#253232");
  return mergeGeometries(parts);
}

function propellerGeometry(){
  const pieces:THREE.BufferGeometry[]=[
    new THREE.CylinderGeometry(.084,.075,.21,20).rotateZ(Math.PI/2)
  ];
  // Swept hydrofoils with a thicker root and decreasing pitch toward the tip.
  for(let i=0;i<3;i++){
    const blade=new THREE.SphereGeometry(1,18,14);
    const p=blade.attributes.position;
    for(let j=0;j<p.count;j++){
      const t=p.getY(j)*.5+.5, chord=p.getZ(j)*(.06+.054*t), pitch=1.04-.58*t;
      p.setXYZ(j,p.getX(j)*.013+chord*Math.sin(pitch)-.045*t,
        .045+.264*t,chord*Math.cos(pitch)+.11*t*t);
    }
    blade.computeVertexNormals();
    pieces.push(blade.rotateX(i*2*Math.PI/3));
  }
  return mergeGeometries(pieces);
}

export function BoatPass({state}:{state:Flight}){
  const models=useMemo(()=>({near:hullGeometry(true),far:hullGeometry(false),prop:propellerGeometry()}),[]);
  useDispose(models.near,models.far,models.prop);
  const audio=useRef<BoatAudio|null>(null);
  const course=useRef<Course>({x:0,z:0,angle:0,started:false}).current;
  useFrame(()=>{
    audio.current?.fins.update(state.active && state.swimming && !document.hidden);
    if(!state.active || state.time<LEAD_OVERHEAD-18)return;
    const sun=sea.toSun.value;
    if(!course.started){course.angle=Math.atan2(-sun.x,-sun.z);course.started=true;}
    if(state.time<=LEAD_OVERHEAD){
      const rayLength=Math.max(0,SURFACE-.45-state.position.y)/Math.max(.07,sun.y);
      course.x=state.position.x+sun.x*rayLength;
      course.z=state.position.z+sun.z*rayLength;
    }
    const bus=audio.current;
    if(bus?.callout && !bus.announced && bus.context.state==="running" &&
      state.time>=LEAD_OVERHEAD-HALF_PASS && state.time<=LEAD_OVERHEAD){
      const voice=bus.context.createBufferSource();
      voice.buffer=bus.callout;voice.connect(bus.context.destination);
      const start=Math.max(bus.context.currentTime,bus.radioFreeAt);
      voice.start(start);bus.announced=true;
      bus.radioFreeAt=start+bus.callout.duration;
      bus.followupAt=bus.radioFreeAt+5;
    }
    if(bus?.followup && bus.followupAt!==undefined){
      const voice=bus.context.createBufferSource();
      voice.buffer=bus.followup;voice.connect(bus.context.destination);
      const start=Math.max(bus.context.currentTime,bus.followupAt,bus.radioFreeAt);
      voice.start(start);bus.radioFreeAt=start+bus.followup.duration;
      bus.followupAt=undefined;
    }
    if(bus && !bus.finale.played){
      const {x,y,z}=state.position;
      bus.cliff.reached ||= distancePastLip(x,z)>=-8;
      const progress=descentFraction(x,y,z);
      bus.descent.reached ||= progress>=1/3;
      bus.finale.reached ||= progress>=.70;
      const cue=(!bus.cliff.played && !bus.cliff.unavailable)?bus.cliff:
        (!bus.descent.played && !bus.descent.unavailable)?bus.descent:bus.finale;
      if(cue.reached && cue.buffer && bus.context.state==="running" && !document.hidden &&
        !state.briefingPlaying && bus.context.currentTime>=bus.radioFreeAt &&
        (bus.followupAt===undefined || bus.context.currentTime+cue.buffer.duration<=bus.followupAt)){
        const voice=bus.context.createBufferSource();
        voice.buffer=cue.buffer;voice.connect(bus.context.destination);
        voice.start();cue.played=true;
        bus.radioFreeAt=bus.context.currentTime+cue.buffer.duration;
      }
    }
    // Keep the music low across the short gap between the two boat messages.
    state.radioPlaying=!!bus && bus.context.currentTime<bus.radioFreeAt;
  },-.25);
  useEffect(()=>{
    if(!window.AudioContext)return;
    const context=new AudioContext();
    const channels=PASSES.map(()=>{
      const gain=context.createGain(),pan=context.createStereoPanner();
      gain.gain.value=0;gain.connect(pan).connect(context.destination);
      return {gain,pan,played:false};
    });
    const bus:BoatAudio={context,channels,fins:finStrokes(context),announced:false,cliff:{reached:false,played:false},descent:{reached:false,played:false},finale:{reached:false,played:false},radioFreeAt:0};
    audio.current=bus;
    const abort=new AbortController();
    const load=(name:string)=>fetch(soundUrl(name),{signal:abort.signal})
      .then(r=>r.arrayBuffer()).then(bytes=>context.decodeAudioData(bytes));
    for(const [name,cue] of [["cliff-callout",bus.cliff],["cliff-descent",bus.descent],["final-transmission",bus.finale]] as const){
      void load(name).then(buffer=>{cue.buffer=buffer;}).catch(()=>{cue.unavailable=true;});
    }
    // Match the three recordings to just below the breathing track.
    [1.5,2.05,2.45].forEach((level,i)=>{
      void load(`fin-${i+1}`).then(buffer=>bus.fins.takes.push({buffer,level})).catch(()=>{});
    });
    void load("boat-pass").then(buffer=>{bus.buffer=buffer;}).catch(()=>{});
    void load("boat-callout").then(buffer=>{bus.callout=buffer;}).catch(()=>{});
    void load("boat-followup").then(buffer=>{bus.followup=buffer;}).catch(()=>{});
    const resume=()=>{if(!document.hidden && context.state==="suspended")void context.resume().catch(()=>{});};
    const visibility=()=>{
      if(document.hidden){bus.fins.update(false);void context.suspend().catch(()=>{});}
      else resume();
    };
    window.addEventListener("keydown",resume);window.addEventListener("pointerdown",resume);window.addEventListener("pointerup",resume);
    document.addEventListener("visibilitychange",visibility);resume();
    return ()=>{
      abort.abort();audio.current=null;
      window.removeEventListener("keydown",resume);window.removeEventListener("pointerdown",resume);window.removeEventListener("pointerup",resume);
      document.removeEventListener("visibilitychange",visibility);
      void context.close().catch(()=>{});
    };
  },[]);
  return <>{PASSES.map((_,index)=><Boat key={index} index={index} state={state} models={models} audio={audio} course={course}/>)}</>;
}

function Boat({index,state,models,audio,course}:{index:number;state:Flight;models:Record<"near"|"far"|"prop",THREE.BufferGeometry>;audio:{current:BoatAudio|null};course:Course}){
  const pass=PASSES[index],wake=boatWakes[index];
  const submerged=useMemo(()=>vec4(underwater(output.rgb,positionWorld),1),[]);
  useEffect(()=>()=>{wake.strength.value=0;},[wake]);
  const boat=useRef<THREE.Group>(null);
  const hull=useRef<THREE.Mesh>(null);
  const propeller=useRef<THREE.Mesh>(null);
  useFrame((_,delta)=>{
    const group=boat.current;
    if(!group)return;
    const t=state.time-LEAD_OVERHEAD-pass.aft/SPEED;
    group.visible=state.active && course.started;
    if(!group.visible){wake.strength.value=0;return;}
    const run=t*SPEED,cos=Math.cos(course.angle),sin=Math.sin(course.angle);
    const x=course.x+run*cos+pass.side*sin,z=course.z-run*sin+pass.side*cos;
    const distance=Math.hypot(x-state.position.x,z-state.position.z,SURFACE-state.position.y);
    // Allow the wake to linger for its entire length after the hull recedes into haze.
    wake.strength.value=1-THREE.MathUtils.smoothstep(distance,94,122);
    wake.course.value.set(x,z,cos,-sin);
    group.visible=distance<90;
    if(group.visible){
      const halfLength=2.4*pass.scale,halfBeam=.85*pass.scale;
      const bow=hullWaterHeight(x+halfLength*cos,z-halfLength*sin);
      const stern=hullWaterHeight(x-halfLength*cos,z+halfLength*sin);
      const port=hullWaterHeight(x-halfBeam*sin,z-halfBeam*cos);
      const starboard=hullWaterHeight(x+halfBeam*sin,z+halfBeam*cos);
      const heave=(bow+stern+port+starboard)*.25;
      group.position.set(x,SURFACE-.06+heave,z);
      const pitch=.038+Math.atan2(bow-stern,2*halfLength);
      const roll=Math.atan2(port-starboard,2*halfBeam);
      group.rotation.set(THREE.MathUtils.damp(group.rotation.x,roll,8,delta),course.angle,
        THREE.MathUtils.damp(group.rotation.z,pitch,9,delta),"YZX");
      if(hull.current && propeller.current){
        const detailed=distance<(hull.current.geometry===models.near?27:23);
        hull.current.geometry=detailed?models.near:models.far;
        propeller.current.visible=detailed;
        propeller.current.rotation.x=state.time*42;
      }
    }
    const bus=audio.current;
    if(!bus || t < -HALF_PASS || t > HALF_PASS+.15)return;
    const offset=t+HALF_PASS;
    const channel=bus.channels[index];
    if(!channel.played && bus.buffer && bus.context.state==="running" && offset>=0 && offset<Math.min(2*HALF_PASS,bus.buffer.duration)){
      const source=bus.context.createBufferSource();source.buffer=bus.buffer;source.connect(channel.gain);
      source.start(0,offset);channel.played=true;
    }
    const envelope=Math.max(0,1-Math.abs(t)/HALF_PASS);
    channel.gain.gain.setTargetAtTime(.65*pass.scale*envelope*envelope*(3-2*envelope),bus.context.currentTime,.045);
    const lateral=(x-state.position.x)*Math.cos(state.yaw)-(z-state.position.z)*Math.sin(state.yaw);
    channel.pan.pan.setTargetAtTime(.8*Math.tanh(lateral/7),bus.context.currentTime,.06);
  });
  return <group ref={boat} scale={pass.scale} visible={false}>
    <mesh ref={hull} geometry={models.far}>
      <meshStandardNodeMaterial outputNode={submerged} vertexColors roughness={.48}/>
    </mesh>
    <mesh ref={propeller} geometry={models.prop} position={[-3.23,-.89,0]}>
      <meshStandardNodeMaterial outputNode={submerged} color="#99a89d" metalness={.48} roughness={.31}/>
    </mesh>
  </group>;
}
