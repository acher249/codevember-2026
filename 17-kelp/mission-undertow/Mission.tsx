"use client";

import { soundUrl } from "./soundtrack";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { MathUtils, PerspectiveCamera, Vector3 } from "three/webgpu";
import Stage from "@/shared/engine/Stage";
import { focusBlur, focusDistance } from "@/shared/engine/Post";
import { days } from "@/shared/days";
import kelp, { KelpHabitat } from "@/17-kelp";
import { insideCave, swimHeight, shelfPoint, labCenter, labGround, shelfHeading } from "@/17-kelp/shelf";
import { DiveDepthLighting } from "./DiveDepthLighting";
import { CliffReef } from "./CliffReef";
import { Lab } from "./Lab";
import { SURFACE, motion } from "@/17-kelp/water";
import type { LoadStep } from "@/shared/ui/Loader";
import { paintInstruments } from "./instruments";
import { BoatPass } from "./BoatPass";

const LINK_DELAY_MS=5000;
const hatch = shelfPoint(45.5,0);
const destination=new Vector3(hatch.x,labGround+2.64,hatch.z);
const approach=shelfPoint(43.75,0);
const viewingPoint=new Vector3(approach.x,labGround+2.73,approach.z);
const outward=new Vector3(-Math.sin(shelfHeading),0,Math.cos(shelfHeading));
function flight(finish:()=>void) {
  return { finish, active:false, briefingPlaying:false, radioPlaying:false, yaw:0, pitch:0, swimming:false, speed:0, time:0, beats:0, complete:false, restoredAt:-1, intelAt:-1, scan:0,
    position:new Vector3(), target:destination, distance:0, marker:null as HTMLDivElement|null, readout:null as HTMLSpanElement|null };
}
export type Flight = ReturnType<typeof flight>;

function Diver({ state, report, night }: { night:boolean; state:Flight; report:(complete:boolean)=>void }) {
  const {camera,gl,size} = useThree();
  const direction=useMemo(()=>new Vector3(),[]);
  const roll=useRef({from:0,to:0,elapsed:0,duration:0}).current;
  const swellOffset=useMemo(()=>new Vector3(),[]);
  const projection=useMemo(()=>new Vector3(),[]);
  const keys=useRef(new Set<string>());
  const touchSwim=useRef(false);
  useLayoutEffect(()=>{
    const view=(window.matchMedia("(max-width: 700px)").matches && kelp.camera.phone) || kelp.camera;
    camera.position.set(-.10,2.34,7.29);
    camera.rotation.set(MathUtils.degToRad(2.2),MathUtils.degToRad(-23),0,"YXZ");
    state.yaw=camera.rotation.y; state.pitch=camera.rotation.x;
    const lens=camera as PerspectiveCamera;
    lens.fov=view.fov ?? 56; lens.updateProjectionMatrix();
    motion.strength=.3;
  },[camera,state]);
  useEffect(()=>{
    const canvas=gl.domElement;
    let pointer:number|null=null, lastX=0,lastY=0;
    const down=(e:PointerEvent)=>{if(pointer!==null || !state.active)return; pointer=e.pointerId;lastX=e.clientX;lastY=e.clientY;
      const bounds=canvas.getBoundingClientRect();
      touchSwim.current=e.pointerType==="touch" && e.clientX<bounds.left+bounds.width/2;
      canvas.setPointerCapture(pointer);};
    const move=(e:PointerEvent)=>{if(pointer!==e.pointerId || state.complete)return;
      state.yaw-=(e.clientX-lastX)*.006;
      state.pitch=MathUtils.clamp(state.pitch-(e.clientY-lastY)*.005,-1.35,1.35);
      lastX=e.clientX;lastY=e.clientY;};
    const up=(e:PointerEvent)=>{if(pointer===e.pointerId){pointer=null;touchSwim.current=false;}};
    const key=(e:KeyboardEvent)=>{if(!state.active || !["KeyW","KeyS","KeyA","KeyD","KeyE","KeyQ","ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.code))return;
      e.preventDefault(); if(e.type==="keydown")keys.current.add(e.code);else keys.current.delete(e.code);};
    const stop=()=>{state.swimming=false;keys.current.clear();pointer=null;touchSwim.current=false;};
    canvas.addEventListener("pointerdown",down);canvas.addEventListener("pointermove",move);canvas.addEventListener("lostpointercapture",up);
    window.addEventListener("keydown",key);window.addEventListener("keyup",key);window.addEventListener("blur",stop);
    return ()=>{stop();canvas.removeEventListener("pointerdown",down);canvas.removeEventListener("pointermove",move);canvas.removeEventListener("lostpointercapture",up);
      window.removeEventListener("keydown",key);window.removeEventListener("keyup",key);window.removeEventListener("blur",stop);};
  },[gl,state]);
  useFrame((_,raw)=>{
    if(!state.active && state.time>0)return;
    const dt=Math.min(raw,.08);
    if(state.active)state.time+=dt;
    const held=(code:string)=>Number(!state.complete && keys.current.has(code));
    if(state.complete){
      const delta=-shelfHeading-state.yaw;
      state.yaw+=Math.atan2(Math.sin(delta),Math.cos(delta))*(1-Math.exp(-5*dt));
      state.pitch=MathUtils.damp(state.pitch,-.03,5,dt);
    }
    state.yaw+=(held("ArrowLeft")-held("ArrowRight"))*dt;
    state.pitch=MathUtils.clamp(state.pitch+(held("ArrowUp")-held("ArrowDown"))*dt,-1.35,1.35);
    camera.position.sub(swellOffset);
    camera.rotation.set(state.pitch,state.yaw,0,"YXZ");
    camera.getWorldDirection(direction);
    const forward=Math.max(held("KeyW"),Number(!state.complete && touchSwim.current))-held("KeyS");
    const side=held("KeyD")-held("KeyA");
    const vertical=held("KeyE")-held("KeyQ");
    const movement=Math.hypot(forward,side,vertical);
    state.speed=MathUtils.damp(state.speed,Math.min(1,movement),4,dt);
    if(state.active)state.beats+=dt*(.83+.22*state.speed+.025*Math.sin(state.time*.54));
    const stride=dt*1.35/Math.max(1,movement);
    const oldX=camera.position.x,oldY=camera.position.y,oldZ=camera.position.z;
    camera.position.addScaledVector(direction,forward*stride);
    camera.position.x+=Math.cos(state.yaw)*side*stride;
    camera.position.z-=Math.sin(state.yaw)*side*stride;
    const requestedY=camera.position.y+vertical*stride;
    let height=swimHeight(camera.position.x,requestedY,camera.position.z,SURFACE-.4);
    if(insideCave(oldX,oldY,oldZ) && Math.abs(height-oldY)>.45){
      camera.position.x=oldX;camera.position.z=oldZ;
      height=swimHeight(oldX,requestedY,oldZ,SURFACE-.4);
    }
    // Measure travel before adding passive swell. Looking around or pushing
    // against a depth limit should not trigger kicks.
    state.swimming=movement>0 && (camera.position.x-oldX)**2+(height-oldY)**2+(camera.position.z-oldZ)**2>1e-10;
    camera.position.y=height;
    // Stay outside the seal while charging, then drift back to frame the swing.
    if(state.complete){
      camera.position.lerp(viewingPoint,1-Math.exp(-4*dt));
    }else if(camera.position.distanceToSquared(destination)<2.4){
      const clearance=direction.subVectors(camera.position,destination).dot(outward);
      if(clearance<.36)camera.position.addScaledVector(outward,.36-clearance);
    }
    const wave=state.time*.93, fin=state.time*2.55;
    const sway=.082*Math.sin(wave)+.038*Math.sin(wave*.46)+.025*state.speed*Math.sin(fin);
    swellOffset.set(sway*Math.cos(state.yaw),.05*Math.sin(wave*1.31)+.018*state.speed*Math.sin(fin*2),-sway*Math.sin(state.yaw));
    const swayedY=swimHeight(camera.position.x+swellOffset.x,camera.position.y+swellOffset.y,camera.position.z+swellOffset.z,SURFACE-.4);
    if(Math.abs(swayedY-camera.position.y)>.35)swellOffset.set(0,0,0);
    else swellOffset.y=swayedY-camera.position.y;
    camera.position.add(swellOffset);
    // Ease between small alternating banks, independent of frame rate.
    if(roll.elapsed>=roll.duration){
      roll.from=roll.to;
      const side=roll.from===0 ? (Math.random()<.5?-1:1) : -Math.sign(roll.from);
      roll.to=side*MathUtils.degToRad(1.15+Math.random()*1.04);
      roll.duration=3.5+Math.random()*2.7;
      roll.elapsed=0;
    }
    if(state.active)roll.elapsed+=dt;
    const bank=MathUtils.lerp(roll.from,roll.to,MathUtils.smoothstep(roll.elapsed,0,roll.duration));
    camera.rotation.z=bank+.009*Math.sin(wave)+.006*state.speed*Math.sin(fin);
    camera.rotation.x+=.007*Math.sin(wave*1.31);
    state.position.copy(camera.position);
    const site=state.target;
    state.distance=camera.position.distanceTo(site);
    if(state.active && state.intelAt<0 && state.distance<21)state.intelAt=state.time;
    camera.updateMatrixWorld();
    if(state.marker){
      const visible=state.active && !state.complete;
      state.marker.style.visibility=visible?"visible":"hidden";
      if(visible){
        projection.copy(site).applyMatrix4(camera.matrixWorldInverse);
        const behind=projection.z>=0;
        projection.z=-Math.max(.01,Math.abs(projection.z));
        projection.applyMatrix4((camera as PerspectiveCamera).projectionMatrix);
        let x=projection.x,y=projection.y;
        if(behind && Math.hypot(x,y)<.001)y=-1;
        // Reserve the nose bridge in the centre of the visor for downward contacts.
        const slope=Math.abs(x)/Math.max(.001,-y);
        const lowerLimit=.36+.33*MathUtils.smoothstep(slope,.22,.86);
        const edge=Math.max(Math.abs(x)/.76,Math.abs(y)/(y<0?lowerLimit:.69),.00001);
        const clipped=behind || edge>1;
        if(clipped){x/=edge;y/=edge;}
        state.marker.dataset.edge=String(clipped);
        state.marker.style.setProperty("--bearing",`${Math.atan2(x*size.width,y*size.height)}rad`);
        state.marker.style.transform=`translate3d(${(1+x)*size.width*.5}px,${(1-y)*size.height*.5}px,0)`;
        state.marker.dataset.leftLabel=String(x>.45);
        const label=state.scan>0?`POWER  ${Math.floor(state.scan*100)}%`:`${state.distance.toFixed(1)} m`;
        if(state.readout && state.readout.textContent!==label)state.readout.textContent=label;
      }
    }
    if(state.active && !state.complete){
      state.scan=state.distance<1.55?Math.min(1,state.scan+dt/1.8):0;
      if(state.scan===1){state.restoredAt=state.time;state.complete=true;state.scan=0;report(true);}
    }
    if(state.active && state.complete && state.time-state.restoredAt>=5)state.finish();
    // Keep nearby polyps within the sharp part of the dive lens.
    focusDistance.value=2.6;focusBlur.value=.56;
  },-1);
  return <><KelpHabitat endless night={night}/><DiveDepthLighting/><CliffReef/>
    <group position={[labCenter.x,labGround,labCenter.z]} rotation={[0,-shelfHeading,0]}><Lab state={state}/></group><BoatPass state={state}/></>;
}

export default function Mission({onStep,onFinish,musicUrl}:{musicUrl?:string;onStep:(step:LoadStep)=>void;onFinish:()=>void}){
  const state=useMemo(()=>flight(onFinish),[onFinish]), hud=useRef<HTMLCanvasElement>(null);
  const tracks=useRef<{track:HTMLAudioElement;volume:number}[]>([]);
  const music=useRef<HTMLAudioElement|null>(null);
  const bubble=useRef<HTMLAudioElement|null>(null);
  const fadeStart=useRef<number|null>(null);
  const [step,setStep]=useState<LoadStep>("engine"),[complete,setComplete]=useState(false);
  const [online,setOnline]=useState(false);
  const [night,setNight]=useState(()=>new URLSearchParams(window.location.search).get("light")!=="day");
  const diver=useMemo(()=><Diver state={state} report={setComplete} night={night}/>,[state,night]);
  useEffect(()=>{
    const shortcut=(event:KeyboardEvent)=>{
      if(event.code==="KeyN" && !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey)setNight(value=>!value);
    };
    window.addEventListener("keydown",shortcut);
    return ()=>window.removeEventListener("keydown",shortcut);
  },[]);
  useEffect(()=>{
    const url=new URL(window.location.href);
    if(night)url.searchParams.delete("light");
    else url.searchParams.set("light","day");
    if(url.href!==window.location.href)window.history.replaceState(null,"",url);
  },[night]);
  useEffect(()=>{
    state.finish=()=>{
      if(fadeStart.current!==null)return;
      fadeStart.current=performance.now();
      state.active=false;
      onFinish();
    };
  },[state,onFinish]);
  useEffect(()=>onStep(step),[step,onStep]);
  useEffect(()=>{
    if(!online)return;
    const canvas=hud.current!;
    const context=canvas.getContext("2d");
    if(!context)return;
    const motionPreference=window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame=0,last=0,musicGain=1;
    const draw=(now:number)=>{
      if(now-last>=50){
        const dt=Math.min(.1,(now-last)/1000);
        last=now;
        // The file is already attenuated 12 dB, even on devices with fixed media volume.
        if(music.current && fadeStart.current===null){
          const speaking=state.briefingPlaying || state.radioPlaying;
          musicGain=MathUtils.damp(musicGain,speaking?.4:1,speaking?20:2.5,dt);
          music.current.volume=musicGain;
        }
        const width=canvas.clientWidth,height=canvas.clientHeight,ratio=Math.min(devicePixelRatio,2);
        if(canvas.width!==Math.round(width*ratio)||canvas.height!==Math.round(height*ratio)){canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);}
        context.setTransform(ratio,0,0,ratio,0,0);paintInstruments(context,width,height,state,motionPreference.matches);
        if(fadeStart.current!==null){
          const gain=MathUtils.clamp(1-(now-fadeStart.current)/1500,0,1);
          for(const {track,volume} of tracks.current)track.volume=volume*gain*(track===music.current?musicGain:1);
        }
      }
      frame=requestAnimationFrame(draw);
    };
    frame=requestAnimationFrame(draw);
    return ()=>cancelAnimationFrame(frame);
  },[state,online]);
  useEffect(()=>{
    if(step!=="done")return;
    state.active=true;
    const clips=[
      {name:"water",loop:true,volume:.32},
      {name:"breath-swim",loop:true,volume:1},
      {name:"bubbles",loop:false,volume:.55},
      {name:"opening-briefing",loop:false,volume:1},
      {name:"opening-signal",loop:false,volume:.42},
      {name:"distant-drone",loop:true,volume:.10}
    ].map(({name,loop,volume})=>{
      const track=new Audio(soundUrl(name));
      track.loop=loop;track.volume=volume;
      if(name==="opening-briefing"){
        track.onplay=()=>{state.briefingPlaying=true;};
        track.onended=track.onpause=track.onerror=()=>{state.briefingPlaying=false;};
      }
      if(name==="breath-swim"){track.playbackRate=1.45;track.preservesPitch=true;}
      if(name==="bubbles")bubble.current=track;
      return {track,volume,delayed:name==="opening-briefing"};
    });
    // Reuse the audio already buffered while the shaders were compiling.
    const score=music.current;
    if(score)clips.unshift({track:score,volume:1,delayed:false});
    tracks.current=clips;
    // Count only visible dive time. Bring the visor online even when the
    // browser requires a gesture before it will let the radio play.
    let linked=false, remaining=LINK_DELAY_MS, since=0, timer=0;
    function play(){
      if(document.hidden)return;
      for(const {track,delayed} of clips)if((!delayed || linked) && track.paused && (track.loop || !track.ended))void track.play().catch(()=>{});
    }
    function visibility(){
      if(document.hidden){
        if(timer){
          window.clearTimeout(timer);
          timer=0;
          remaining=Math.max(0,remaining-(performance.now()-since));
        }
        clips.forEach(({track})=>track.pause());
        return;
      }
      play();
      if(!linked && !timer){
        since=performance.now();
        timer=window.setTimeout(()=>{
          timer=0;
          linked=true;
          setOnline(true);
          play();
        },remaining);
      }
    }
    visibility();
    window.addEventListener("keydown",play);
    window.addEventListener("pointerdown",play);window.addEventListener("pointerup",play);
    document.addEventListener("visibilitychange",visibility);
    return ()=>{
      window.clearTimeout(timer);
      state.active=false;window.removeEventListener("keydown",play);window.removeEventListener("pointerdown",play);window.removeEventListener("pointerup",play);
      document.removeEventListener("visibilitychange",visibility);
      for(const {track} of clips){
        track.pause();
        if(track!==score){track.removeAttribute("src");track.load();}
      }
      tracks.current=[];bubble.current=null;
    };
  },[state,step,musicUrl]);
  useEffect(()=>{
    if(complete && bubble.current){
      bubble.current.currentTime=0;
      void bubble.current.play().catch(()=>{});
    }
  },[complete]);
  return <section className="undertow">
    {musicUrl && <audio ref={music} src={musicUrl} loop preload="auto"/>}
    <Stage day={days[16]} onStep={setStep}>{diver}</Stage>
    <div className={online?"ut-link ut-online":"ut-link"} aria-hidden="true">
      <svg className="ut-rails" viewBox="0 0 1000 600" preserveAspectRatio="none" fill="none">
        {[false,true].map(right=><g key={String(right)} transform={right?"translate(1000 0) scale(-1 1)":undefined}>
          <path className="ut-trace" pathLength="1" d="M282 30H190L179 41H102L65 75V103L29 142V201L21 212V375L29 387V423L42 436M74 540L91 557H205L218 565H290"/>
          <path className="ut-accent" d="M207 30H190L179 41H156M29 172V201L21 212V237M21 353V375L29 387V405M185 557H205L218 565H239"/>
          <path className="ut-runner" pathLength="1" d="M29 142V201L21 212V375L29 387V439"/>
          <path d="M132 47h17m4 0h5m4 0h5M27 265v12m0 4v4m0 4v4M102 550h37"/>
        </g>)}
      </svg>
      <canvas className="ut-optics" ref={hud} aria-hidden="true"/>
      <div className="ut-waypoint" ref={node=>{state.marker=node;}}>
        <i className="ut-target"/><span className="ut-contact">ECHO 02<span ref={node=>{state.readout=node;}}/></span>
      </div>
    </div>
    <svg className="ut-mask" viewBox="0 0 1435 799" preserveAspectRatio="none" aria-hidden="true">
      <defs><clipPath id="undertow-rim"><path clipRule="evenodd" d="M0 0H1435V799H0Z M36 335 Q34 155 153 69 Q226 34 344 35 L350 56 441 55 448 25 504 23 Q518 56 548 55 L885 55 Q919 54 931 22 L977 25 976 47 1095 57 1098 34 Q1250 42 1318 113 Q1408 202 1393 398 Q1383 596 1303 688 Q1223 783 1010 789 Q965 787 917 714 Q828 560 723 560 Q613 549 515 681 Q443 787 375 790 Q195 789 107 711 Q31 636 36 335 Z"/></clipPath></defs>
      <image href="/assets/mission-undertow/visor-reference.png" width="1435" height="799" clipPath="url(#undertow-rim)"/>
    </svg>
    {online && <div className="ut-light" role="group" aria-label="Dive lighting" title="Switch lighting (N)">
      <button type="button" aria-label="Day" aria-pressed={!night} onClick={()=>setNight(false)}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="4"/><path d="M10 1v2m0 14v2M1 10h2m14 0h2M3.6 3.6 5 5m10 10 1.4 1.4M3.6 16.4 5 15M15 5l1.4-1.4"/></svg>
      </button>
      <button type="button" aria-label="Night" aria-pressed={night} onClick={()=>setNight(true)}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M17.5 12A7.8 7.8 0 0 1 8 2.5a7.8 7.8 0 1 0 9.5 9.5Z"/></svg>
      </button>
    </div>}
    <span className="ut-status" role="status">{step!=="done"?"Initializing dive systems":complete?"Power restored at Echo 02":"Find Echo 02 and hold position at the airlock to restore power. Swim with WASD, ascend with E and descend with Q."}</span>
  </section>;
}
