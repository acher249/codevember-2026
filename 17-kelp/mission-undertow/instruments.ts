import { shelfFloor } from "@/17-kelp/shelf";
import { boatWakes } from "@/17-kelp/sea";
import { SURFACE } from "@/17-kelp/water";
import type { Flight } from "./Mission";

const cyan="#8de9ec", green="#92efc0", amber="#ffd68e";
const bearing=(n:number)=>(n%360+360)%360;

export function paintInstruments(ctx:CanvasRenderingContext2D,w:number,h:number,s:Flight,reducedMotion=false){
  ctx.clearRect(0,0,w,h);
  const compact=w<650, short=h<450, pad=w*(compact?.077:.052), cx=w/2, cy=h*.46;
  const size=short?12:compact?Math.min(17,Math.max(14,w*.039)):Math.max(15,Math.min(24,w*.015,h*.032));
  const heading=bearing(-s.yaw*180/Math.PI), depth=SURFACE-s.position.y;
  function text(value:string,x:number,y:number,color=cyan,align:CanvasTextAlign="left",scale=1){
    ctx.font=`600 ${size*scale}px "Arial Narrow",system-ui,sans-serif`;ctx.textAlign=align;
    ctx.fillStyle=color;ctx.fillText(value,x,y);
  }
  function line(x:number,y:number,u:number,v:number,color=cyan){
    ctx.beginPath();ctx.strokeStyle=color;ctx.moveTo(x,y);ctx.lineTo(u,v);ctx.stroke();
  }
  function pointer(x:number,y:number,rotation:number,length:number){
    ctx.save();ctx.translate(x,y);ctx.rotate(rotation);
    ctx.beginPath();ctx.moveTo(0,0);ctx.lineTo(-length*.6,length);ctx.lineTo(length*.6,length);ctx.closePath();
    ctx.fillStyle="#fff";ctx.fill();ctx.restore();
  }
  ctx.lineWidth=compact?1:1.5;
  const top=Math.max(compact?43:34,h*.072), interval=Math.min(w*.0048,8);
  for(let tick=Math.floor(heading/5)*5-40;tick<=heading+40;tick+=5){
    const x=cx+(tick-heading)*interval;
    const major=tick%15===0;
    ctx.lineWidth=major?3.8:2.4;
    line(x,top+10,x,top+(major?33:23),major?"#f1fffd":"#c9edef");
  }
  text(`${String(Math.round(heading)%360).padStart(3,"0")}°   ${["N","NE","E","SE","S","SW","W","NW"][Math.round(heading/45)%8]}`,cx,top,cyan,"center",1.15);
  pointer(cx,top+35,0,compact?9:13);
  const navX=pad+52;
  const navY=short?99:compact?top+76:Math.max(h*.15,108);
  const breath=reducedMotion?1:.5-.5*Math.cos(s.time*1.82);
  ctx.save();
  ctx.globalAlpha=.68+.32*breath;
  ctx.shadowColor="#46fbbd";
  ctx.shadowBlur=2+breath*6;
  text(s.complete?"POWER RESTORED":"NAV LOCK",navX,navY,green,"left",.82);
  ctx.restore();
  if(!s.complete){
    const baseline=navY+size*1.15;
    if(s.active){
      ctx.beginPath();ctx.arc(navX+size*.16,baseline-size*.24,size*(.23+.12*breath),0,Math.PI*2);
      ctx.fillStyle="#69f39c44";ctx.fill();
      ctx.beginPath();ctx.arc(navX+size*.16,baseline-size*.24,size*.16,0,Math.PI*2);
      ctx.fillStyle="#69f39c";ctx.fill();
    }
    text(s.active?"SURVEY LINK ACTIVE":"ACQUIRING LINK",navX+(s.active?size*.56:0),baseline,"#c5e6df","left",.64);
  }
  const right=w-pad, telemetryY=compact?navY:Math.max(45,h*.15);
  const temperature=11.8-depth*.085+.13*Math.sin(s.time*.14);
  const telemetryEnd=w*(compact?.92:.89);
  const panelX=telemetryEnd-size*7.8;
  const tint=ctx.createLinearGradient(panelX,0,telemetryEnd+8,0);
  tint.addColorStop(0,"#092b327d");tint.addColorStop(1,"#092b3233");
  ctx.fillStyle=tint;ctx.fillRect(panelX,telemetryY-size*1.25,size*8.3,size*4.65);
  ctx.lineWidth=2;line(panelX,telemetryY-size*1.25,panelX+size*1.25,telemetryY-size*1.25,cyan);
  [["DEPTH",depth.toFixed(1),"m"],["TEMP",temperature.toFixed(1),"°C"],["TRIM",String(Math.round(s.pitch*180/Math.PI)),"°"]].forEach(([label,value,unit],i)=>{
    const y=telemetryY+i*size*1.45;
    text(label,panelX+size*.48,y,cyan,"left",.68);
    text(value,telemetryEnd-size*1.13,y,"#edfffc","right",i===0?1.24:1.04);
    text(unit,telemetryEnd-size*.85,y,"#b2d7d8","left",.7);
    if(i<2){ctx.lineWidth=1;line(panelX+size*.48,y+size*.34,telemetryEnd,y+size*.34,"#96cdd34f");}
  });
  const gauge=h*.14;
  for(let i=-8;i<=8;i++){
    const y=cy+i*gauge/8,x=right+7-9*(i/8)**2, major=i%4===0;
    ctx.lineWidth=major?4:2.5;
    line(x-(major?23:11),y,x,y,major?"#effffd":"#c5e8e9");
    ctx.lineWidth=2.5;
    if(i<8)line(x,y,right+7-9*((i+1)/8)**2,y+gauge/8,"#c7e7e7db");
  }
  const pitchFraction=s.pitch/1.35;
  pointer(right-19-9*pitchFraction**2,cy-pitchFraction*gauge,Math.PI/2,compact?10:14);
  ctx.lineWidth=1;
  const mapW=compact?Math.min(w*.36,h*.32):Math.min(w*.214,h*.37);
  const mapH=short?Math.min(mapW*.63,Math.max(36,h*.89-185)):mapW*.69;
  const mapX=w*(compact?.059:.045),mapY=short?124:compact?h*.43:h*.354;
  ctx.save();

  const glow=ctx.createRadialGradient(mapX+mapW*.5,mapY+mapH*.64,0,mapX+mapW*.5,mapY+mapH*.64,mapW*.68);
  glow.addColorStop(0,"#104957b0");glow.addColorStop(.55,"#05293483");glow.addColorStop(1,"#03292e00");
  ctx.fillStyle=glow;ctx.fillRect(mapX,mapY,mapW,mapH);
  for(let row=1;row<=4;row++)line(mapX,mapY+mapH*row/5,mapX+mapW,mapY+mapH*row/5,"#95e6de20");
  for(let col=1;col<=6;col++)line(mapX+mapW*col/7,mapY,mapX+mapW*col/7,mapY+mapH,"#95e6de20");
  // A heading-up oblique survey. Only the return pulse moves independently of the diver.
  const cos=Math.cos(s.yaw),sin=Math.sin(s.yaw);
  const range=56, aft=8, span=52, rows=compact?20:34, cols=compact?18:32;
  const mapU=(lateral:number,v:number)=>.5+lateral/span*(.68+.24*Math.max(0,Math.min(1,v)));
  // Fit both the shelf and the ~34 m drop within the glass, including
  // terrain behind the diver after turning back toward the cliff.
  const mapV=(height:number,v:number)=>.073+.668*v-height*.00565;
  const sweepPhase=(s.time*.40)%1;
  const previous=new Float32Array((cols+1)*2);
  for(let row=0;row<=rows;row++){
    const v=row/rows, forward=range-v*(range+aft);
    const strength=reducedMotion?0:Math.exp(-Math.pow(((1-v)-sweepPhase)/.055,2));
    ctx.beginPath();
    let prevX=0,prevY=0;
    for(let col=0;col<=cols;col++){
      const lateral=(col/cols-.5)*span;
      const height=shelfFloor(s.position.x+lateral*cos-forward*sin,s.position.z-lateral*sin-forward*cos);
      const x=mapX+mapW*mapU(lateral,v),y=mapY+mapH*mapV(height,v);
      if(col){ctx.moveTo(prevX,prevY);ctx.lineTo(x,y);}
      if(row){ctx.moveTo(previous[col*2],previous[col*2+1]);ctx.lineTo(x,y);}
      previous[col*2]=prevX=x;previous[col*2+1]=prevY=y;
    }
    ctx.strokeStyle=`rgba(${Math.round(104+134*strength)},240,222,${.28+.16*v+.52*strength})`;
    ctx.lineWidth=.72+.85*strength;
    ctx.stroke();
  }
  const ownRow=range/(range+aft), ownX=mapX+.5*mapW;
  const ownY=mapY+mapH*mapV(s.position.y,ownRow);

  if(s.active && !s.complete){
    const dx=s.target.x-s.position.x,dz=s.target.z-s.position.z;
    const lateral=dx*cos-dz*sin, forward=-dx*sin-dz*cos;
    const row=1-(forward+aft)/(range+aft);
    const u=mapU(lateral,row), v=mapV(s.target.y,row);
    // Intersect the bearing line with the frame for a contact beyond the scan.
    const du=u-.5,dv=v-(ownY-mapY)/mapH;
    const extent=Math.min(1,.45/Math.max(.0001,Math.abs(du)),dv<0?((ownY-mapY)/mapH-.09)/-dv:(.95-(ownY-mapY)/mapH)/Math.max(.0001,dv));
    const x=ownX+du*extent*mapW,y=ownY+dv*extent*mapH;
    ctx.save();ctx.setLineDash([3,4]);ctx.lineWidth=1.2;
    ctx.lineDashOffset=reducedMotion?0:s.time*8;
    line(ownX,ownY,x,y,amber);ctx.restore();
    const ping=reducedMotion?.35:(s.time/2.25)%1;
    ctx.save();ctx.globalAlpha=1-ping;
    ctx.beginPath();ctx.arc(x,y,5+ping*10,0,Math.PI*2);
    ctx.strokeStyle=amber;ctx.stroke();ctx.restore();
    ctx.beginPath();ctx.moveTo(x,y-4);ctx.lineTo(x+4,y);ctx.lineTo(x,y+4);ctx.lineTo(x-4,y);ctx.closePath();
    ctx.strokeStyle=amber;ctx.lineWidth=1.6;ctx.stroke();
    const alignRight=x>mapX+mapW*.5;
    const labelX=x+(alignRight?-1:1)*Math.min(size,mapW*.085);
    const labelY=Math.max(mapY+size*.79,y-size*1.22);
    ctx.lineWidth=1;
    line(x,y-4,labelX,labelY+2,amber);
    ctx.shadowColor="#001b20";ctx.shadowBlur=4;
    text("ECHO 02",labelX,labelY,amber,alignRight?"right":"left",.64);
  }
  // Read the same position and velocity used by the wake shader. Plot
  // contacts on the surface layer even when the diver is looking down.
  const alert="#ff9975";
  let contacts=0, closest=Infinity;
  for(const {course,strength} of boatWakes){
    if(!s.active || strength.value<=0)continue;
    const boat=course.value, dx=boat.x-s.position.x, dz=boat.y-s.position.z;
    const distance=Math.hypot(dx,dz,depth);
    if(distance>range)continue;
    if(distance<32){contacts++;closest=Math.min(closest,distance);}
    const lateral=dx*cos-dz*sin, forward=-dx*sin-dz*cos;
    const row=(range-forward)/(range+aft);
    const x=mapX+mapW*mapU(lateral,row),y=mapY+mapH*mapV(SURFACE,row);
    const headingX=boat.z*cos-boat.w*sin,headingY=boat.z*sin+boat.w*cos;
    // Keep the contact at the bearing edge if it passes behind the diver.
    const factor=Math.max(1,Math.abs(x-ownX)/(.455*mapW),
      (ownY-y)/Math.max(1,ownY-mapY-.07*mapH),(y-ownY)/Math.max(1,mapY+.93*mapH-ownY));
    ctx.save();
    ctx.translate(ownX+(x-ownX)/factor,ownY+(y-ownY)/factor);
    ctx.rotate(Math.atan2(headingY*.668*mapH/(range+aft),headingX*mapW*.86/span));
    ctx.globalAlpha=Math.min(1,(range-distance)/15);
    const r=Math.max(3.6,Math.min(7,mapW*.024));
    ctx.lineWidth=1.3;
    for(const side of [-1,1])line(-r*.65,side*r*.42,-r*2.8,side*r*.94,"#ffb990bd");
    ctx.beginPath();ctx.moveTo(r*1.35,0);ctx.lineTo(.14*r,-r*.55);ctx.lineTo(-r,-r*.52);
    ctx.lineTo(-r,r*.52);ctx.lineTo(.14*r,r*.55);ctx.closePath();
    ctx.strokeStyle="#351820";ctx.lineWidth=2.5;ctx.stroke();
    ctx.fillStyle=alert;ctx.fill();
    ctx.restore();
  }
  if(contacts){
    const y=(compact && !short ? navY+size*4.8 : top+size+49)+10;
    const pulse=reducedMotion?1:.5+.5*Math.cos(s.time*6);
    const half=size*5.1;
    ctx.save();
    ctx.fillStyle="#27151db5";
    ctx.fillRect(cx-half,y-size,half*2,size*2.12);
    ctx.lineWidth=1.6;
    line(cx-half,y-size,cx-half+size,y-size,alert);
    line(cx+half-size,y-size,cx+half,y-size,alert);
    ctx.globalAlpha=.52+.48*pulse;
    ctx.shadowColor="#ff6637";ctx.shadowBlur=5;
    const ax=cx-half+size*.93;
    for(const dy of [-.16,.21]){
      const ay=y+size*dy;
      line(ax-.38*size,ay,ax,ay-.35*size,alert);
      line(ax,ay-.35*size,ax+.38*size,ay,alert);
    }
    ctx.restore();
    text("POTENTIAL THREAT",cx+size*.6,y-size*.14,alert,"center",.72);
    text(`${contacts} ABOVE   /   ${Math.round(closest)} m`,cx+size*.6,y+size*.68,"#ffddbd","center",.63);
  }
  ctx.restore();
  pointer(ownX,ownY-3,0,7);
  ctx.lineWidth=1.4;
  for(const x of [mapX,mapX+mapW])for(const y of [mapY,mapY+mapH]){
    line(x,y,x+(x===mapX?9:-9),y);line(x,y,x,y+(y===mapY?9:-9));
  }
  const baseline=mapY+mapH+size*1.12;
  text("SONAR",mapX,baseline,cyan,"left",.72);
  text("56 m",mapX+mapW,baseline,"#ccfffa","right",.69);
  if(mapW>size*7){
    const a=mapX+size*3.25,b=mapX+mapW-size*2.24;
    line(a,baseline-size*.23,b,baseline-size*.23,"#72e0de66");
    const x=a+(b-a)*(reducedMotion?.5:sweepPhase);
    line(x,baseline-size*.39,x,baseline-size*.07);
  }
  if(s.complete){
    text("ECHO 02   /   SYSTEMS ONLINE",cx,h*.29,green,"center",.88);
  }else if(s.distance<6){
    text(s.scan>0?"HOLD POSITION":"APPROACH AIRLOCK",cx,h*.29,amber,"center",.82);
    text("Restore station power",cx,h*.29+size*1.15,"#edfffc","center",.72);
  }else if(s.time<13){
    text("RESCUE   /   ECHO 02",cx,h*.36,amber,"center",.85);
    text("Find the lab and restore power",cx,h*.36+size*1.2,"#edfffc","center",.76);
  }else if(s.intelAt>=0 && s.time-s.intelAt<8){
    text("WATCH OUT — NEW INTEL",cx,h*.75,amber,"center",.67);
    text("ROVs guarding the perimeter.",cx,h*.75+size*1.2,"#edfffc","center",.81);
  }
  const pulseY=h*(short?.914:.87)-10,beat=s.beats,pulseW=w*(compact?.31:.17), pulseX=w*.054;
  text("REBREATHER",pulseX,pulseY-size*3.15);
  ctx.strokeStyle="#9bced1";ctx.lineWidth=1;ctx.strokeRect(pulseX,pulseY-size*2.65,pulseW,7);
  ctx.fillStyle=green;ctx.fillRect(pulseX+2,pulseY-size*2.65+2,(pulseW-4)*(.68+.21*Math.sin(s.time*1.4)),3);
  ctx.save();
  ctx.translate(pulseX+size*.52,pulseY);
  const heartScale=size*(1+.10*Math.exp(-Math.pow(((beat%1)-.35)/.09,2)));
  ctx.scale(heartScale,heartScale);
  ctx.beginPath();ctx.moveTo(0,.42);
  ctx.bezierCurveTo(-.13,.30,-.49,.06,-.49,-.19);
  ctx.bezierCurveTo(-.49,-.46,-.18,-.53,0,-.28);
  ctx.bezierCurveTo(.18,-.53,.49,-.46,.49,-.19);
  ctx.bezierCurveTo(.49,.06,.13,.30,0,.42);
  ctx.closePath();ctx.lineWidth=.078;ctx.strokeStyle=green;ctx.stroke();
  ctx.beginPath();ctx.moveTo(-.54,0);ctx.lineTo(-.16,0);ctx.lineTo(-.07,-.14);ctx.lineTo(.05,.13);ctx.lineTo(.15,-.02);ctx.lineTo(.54,-.02);ctx.stroke();
  ctx.restore();
  ctx.beginPath();ctx.strokeStyle=green;
  for(let i=0;i<=200;i++){
    const sample=beat-3+i*.015, cycle=Math.floor(sample), t=sample-cycle;
    const amplitude=.78+.22*Math.sin(cycle*8.27)+.12*Math.cos(cycle*3.87);
    const peak=(at:number,width:number)=>Math.exp(-Math.pow((t-at)/width,2));
    const signal=.14*peak(.14,.045)-.22*peak(.30,.02)+amplitude*peak(.35,.021)-.34*peak(.397,.027)+.26*peak(.64,.076);
    const y=pulseY-size*(signal+.039*Math.sin(sample*26));
    const x=pulseX+size*1.4+i*(pulseW-size*1.4)/200;if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
  }
  ctx.lineWidth=1.7;
  ctx.stroke();
}
