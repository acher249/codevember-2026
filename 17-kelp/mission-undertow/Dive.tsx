"use client";

import dynamic from "next/dynamic";
import { useCallback, useState } from "react";
import type { LoadStep } from "@/shared/ui/Loader";
import { LinkedInIcon, LINKEDIN_URL, SITE, XIcon, X_URL } from "@/shared/ui/social";
import { DiveChart } from "./DiveChart";
import "./undertow.css";

const Mission = dynamic(() => import("./Mission"), { ssr:false });
const missionUrl=`${SITE}/experiments/undertow/`;

function Profiles(){
  return <div className="ut-profiles">
    <a href={X_URL} target="_blank" rel="noopener noreferrer" aria-label="Follow Adam on X" title="Follow Adam on X"><XIcon size={16}/></a>
    <a href={LINKEDIN_URL} target="_blank" rel="noopener noreferrer" aria-label="Follow Adam on LinkedIn" title="Follow Adam on LinkedIn"><LinkedInIcon size={18}/></a>
  </div>;
}

function Rescue(){
  const [result,setResult]=useState<"idle"|"copied"|"manual">("idle");
  async function share(){
    if(navigator.share){
      try{
        await navigator.share({title:"Mission: Undertow",text:"Can you save Echo 02?",url:missionUrl});
        return;
      }catch(error){
        if(error instanceof Error && error.name==="AbortError")return;
      }
    }
    try{
      await navigator.clipboard.writeText(missionUrl);
      setResult("copied");
    }catch{
      setResult("manual");
    }
  }
  return <div className="ut-rescue">
    <span className="ut-restored">Power restored</span>
    <strong role="status">Echo 02 saved</strong>
    <button className="ut-share" type="button" onClick={share}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 15V3m-5 5 5-5 5 5M5 12H3v9h18v-9h-2"/>
      </svg>
      <span aria-live="polite">{result==="copied"?"Link copied":"Share mission"}</span>
    </button>
    {result==="manual" && <input readOnly aria-label="Copy mission link" value={missionUrl} onFocus={event=>event.target.select()}/>}
    <div className="ut-follow">Follow Adam <Profiles/></div>
  </div>;
}

export default function Dive({musicUrl}:{musicUrl?:string}={}) {
  const [step,setStep]=useState<LoadStep>("engine");
  const [ending,setEnding]=useState(false),[finished,setFinished]=useState(false);
  const finish=useCallback(()=>setEnding(true),[]);
  const ready=step==="done";
  const progress={swap:0,engine:.14,scene:.48,shaders:.94,done:1}[step];
  const label={swap:"Preparing dive",engine:"Starting renderer",scene:"Loading reef",shaders:"Loading shaders",done:"Dive ready"}[step];
  return <>
    {!finished && <Mission musicUrl={musicUrl} onStep={setStep} onFinish={finish}/>}
    {ready && !ending && <div className="ut-corner"><Profiles/></div>}
    <div className={`ut-ending${ending?" ut-ending-active":""}`} aria-hidden={!ending}
      onTransitionEnd={event=>{if(ending && event.target===event.currentTarget && event.propertyName==="opacity")setFinished(true);}}>
      {ending && <Rescue/>}
    </div>
    <div className={`ut-boot ${ready?"ut-boot-done":""}`} aria-hidden={ready} role="status">
      {!ready && <DiveChart/>}
      <div className="ut-ping" aria-hidden="true"><i/><b/><em/></div>
      <strong>Mission: Undertow</strong>
      <div className="ut-progress" role="progressbar" aria-label="Dive preparation" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress*100)} aria-valuetext={label}>
        <i style={{transform:`scaleX(${progress})`,transitionDuration:step==="shaders"?"14s":ready?".25s":"1.4s"}}/>
      </div>
      <span className="ut-load-label">
        {!ready && <span className="ut-shader-dots" aria-hidden="true"><i/><i/><i/></span>}
        {label}
      </span>
    </div>
  </>;
}
