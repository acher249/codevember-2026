"use client";

import { useMemo } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three/webgpu";
import { cameraPosition, diffuseColor, exp, lights, mix, mx_noise_float, normalWorld, output, positionWorld, smoothstep, uv, vec3, vec4 } from "three/tsl";
import { haze, sea, submergedEmitter } from "@/17-kelp/water";
import {labGround, shelfFloor, shelfPoint} from "@/17-kelp/shelf";
import { stationLamps } from "@/17-kelp/stationPools";
import type { Flight } from "./Mission";
import { stationLighting } from "./labLighting";
import { displayFace, labDisplays } from "./labDisplays";
import { useDispose } from "@/shared/engine/dispose";

type Point = [number, number, number];
const TAU = Math.PI * 2;

function stationShapes(far: boolean) {
  return {
    survey:displayFace(0), telemetry:displayFace(1), stationId:displayFace(2), warning:displayFace(3),
    collar: new THREE.RingGeometry(.61,1.03,far?28:96),
    block: new THREE.BoxGeometry(1,1,1),
    shell: new THREE.CylinderGeometry(1,1,1,far?20:72),
    skin: new THREE.CylinderGeometry(1,1,1,far?28:96,1,true),
    saddle: new THREE.CylinderGeometry(1,1,1,far?8:18,1,true,-.87,1.74),
    awning: new THREE.CylinderGeometry(1,1,1,far?8:18,1,true,Math.PI-.65,1.3),
    rod: new THREE.CylinderGeometry(1,1,1,far?5:8),
    orb: new THREE.SphereGeometry(1,far?12:40,far?8:24),
    dome: new THREE.SphereGeometry(1,far?32:96,far?12:36,0,TAU,0,Math.PI/2),
    ring: new THREE.TorusGeometry(1,.029,far?5:12,far?28:80),
    flange: new THREE.TorusGeometry(1,.067,far?5:14,far?24:72),
    shaft: new THREE.CylinderGeometry(.14,1,1,far?16:36,1,true),
  };
}

function buildLab() {
  const lighting=stationLighting();
  const shapes = stationShapes(false);
  const distant = stationShapes(true);
  const metal = new THREE.MeshStandardNodeMaterial({ roughness:.53, metalness:.34 });
  const wear = mx_noise_float(positionWorld.mul(5.5)).mul(.12);
  metal.roughnessNode = wear.add(.45);
  // Cool diffuse skylight, broken up by the brushed coating. Keep the
  // silvery grazing reflection separate from pigment and corrosion.
  const sky=normalWorld.dot(vec3(-.32,.84,.43)).mul(.48).add(.52);
  const view=cameraPosition.sub(positionWorld).normalize();
  const grazing=normalWorld.dot(view).abs().saturate().oneMinus().pow(3);
  const coating=mx_noise_float(positionWorld.mul(37)).mul(.16).add(.94);
  const skylight=vec3(.23,.43,.56).mul(sky.mul(.88).add(.12)).mul(coating);
  const reflected=vec3(.14,.29,.39).mul(grazing).mul(sky.mul(.7).add(.3));
  // Interior surfaces receive the local colour of the closest fixtures.
  const cabin=new THREE.MeshStandardNodeMaterial({roughness:.67,metalness:.08});
  const glass = new THREE.MeshStandardNodeMaterial({color:"#91c6bb",transparent:true,opacity:.14,depthWrite:false,roughness:.18,metalness:.24});
  // At grazing angles a pressurized dome reflects the blue water. Keep the face
  // clear so desks and instrument panels remain legible through the glass.
  const facing=normalWorld.dot(view).abs().saturate();
  const rim=facing.oneMinus().pow(4);
  glass.opacityNode=rim.mul(.37).add(.16);
  const pane=uv().x.mul(37.699).cos().mul(.15).add(.85);
  const ceiling=smoothstep(.55,1,uv().y);
  const glint=normalWorld.dot(vec3(-.34,.91,.23)).max(0).pow(36);
  glass.emissiveNode=vec3(.19,.54,.73).mul(rim.add(glint.mul(1.8)))
    .add(vec3(.39,.28,.15).mul(pane).mul(ceiling.mul(.7).add(.23)).mul(facing))
    .add(lighting.spill.mul(.38));
  const overhead=normalWorld.y.max(0);
  cabin.emissiveNode=lighting.spill.mul(overhead.mul(.46).add(.16));
  const atlas=labDisplays();
  const readout=new THREE.MeshBasicNodeMaterial({map:atlas});
  const lamp = new THREE.MeshBasicNodeMaterial();
  const panel = new THREE.MeshBasicNodeMaterial();
  const pulse = new THREE.MeshBasicNodeMaterial();
  for(const material of [metal,cabin,glass,lamp,panel,pulse,readout]){
    const isLight=material===readout || material===lamp || material===panel || material===pulse;
    const sightline=positionWorld.sub(cameraPosition);
    // Keep hull contrast low from the rim. The fixtures carry through the
    // thermocline a little farther, with full water extinction still applied.
    const verticalPath=cameraPosition.y.sub(positionWorld.y).max(0);
    const transmission=exp(verticalPath.mul(-.044));
    const stain=smoothstep(-.25,.5,mx_noise_float(positionWorld.mul(2.3)));
    const finish=material===metal?mix(vec3(1,1,1),vec3(.56,.72,.62),stain.mul(.60)):vec3(1,1,1);
    const radiance=material===metal
      ? output.rgb.add(skylight.add(lighting.spill.mul(1.8)).mul(diffuseColor.rgb))
          .mul(finish).add(reflected).mul(lighting.contact)
      : material===cabin ? output.rgb.mul(lighting.contact) : output.rgb;
    const lit=radiance.mul(material===readout?1.52:isLight?2.38:material===cabin?.96:.94);
    const throughWater=submergedEmitter(lit,positionWorld);
    // Powered fixtures retain the water extinction but skip the hull's
    // secondary depth fade, so the station reads as lights in the haze.
    material.outputNode=vec4((isLight||material===cabin||material===glass)?throughWater:mix(haze(sightline),throughWater,transmission),output.a);
  }
  // One translucent batch for scattering between the fixtures and their
  // baked pools. Fade the silhouette, the bottom and the edge of each lamp.
  const beam=new THREE.MeshBasicNodeMaterial({
    transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,side:THREE.DoubleSide
  });
  beam.forceSinglePass=true;
  const height=uv().y;
  const scatter=smoothstep(0,.52,height).mul(smoothstep(.91,1,height).oneMinus());
  const path=positionWorld.sub(cameraPosition).length();
  beam.opacityNode=scatter.mul(facing.pow(1.25)).mul(exp(path.mul(-.052))).mul(.46);
  const paints={metal,cabin,glass,lamp,panel,pulse,beam,readout};
  type Shape=keyof typeof shapes;
  type Paint=keyof typeof paints;
  const frame=new THREE.Object3D();
  const up=new THREE.Vector3(0,1,0);
  const direction=new THREE.Vector3();
  const station=new THREE.Group();
  const vehicle=new THREE.Group();
  let parent=station;
  // Append small hardware last in each existing batch. The distant view
  // can drop that suffix by changing count without uploading new matrices.
  const details:Array<()=>void>=[];
  let fine=false;
  let deskIndex=0;
  const batches=new Map<string,{shape:Shape;paint:Paint;parent:THREE.Group;coarse:number;matrices:THREE.Matrix4[];colors:THREE.Color[]}>();
  function append(shape:Shape,paint:Paint,tone:string) {
    const key=parent.id+"/"+shape+"/"+paint;
    let batch=batches.get(key);
    if(!batch){batch={shape,paint,parent,coarse:0,matrices:[],colors:[]};batches.set(key,batch);}
    frame.updateMatrix();
    if(!fine)batch.coarse++;
    batch.matrices.push(frame.matrix.clone());
    batch.colors.push(new THREE.Color(tone));
  }
  function part(shape:Shape,point:Point,scale:Point,tone:string,rotation:Point=[0,0,0],paint:Paint="metal") {
    frame.position.set(...point);frame.scale.set(...scale);frame.rotation.set(...rotation);
    append(shape,paint,tone);
  }
  function pipe(from:Point,to:Point,radius:number,tone:string,paint:Paint="metal"){
    direction.set(to[0]-from[0],to[1]-from[1],to[2]-from[2]);
    frame.position.set((from[0]+to[0])/2,(from[1]+to[1])/2,(from[2]+to[2])/2);
    frame.scale.set(radius,direction.length(),radius);
    frame.quaternion.setFromUnitVectors(up,direction.normalize());
    append("rod",paint,tone);
  }
  const paint="#a1aaa0", seam="#536667", iron="#253a3d", rubber="#142528", alloy="#a8b9b4";
  const warm="#ffdaa0", cool="#8ae2f6", orange="#e9a453", red="#fa6954";
  function support(x:number,z:number,top:number){
    part("shell",[x,-.20,z],[.49,.28,.49],seam);
    pipe([x,-1.6,z],[x,top,z],.17,iron);
    part("shell",[x,.36,z],[.25,.74,.25],seam);
    for(const height of [.12,.68,top-.25])part("shell",[x,height,z],[.23,.09,.23],alloy);
  }
  function desk(x:number,y:number,z:number,turn:number){
    const at=(a:number,b:number,c:number):Point=>[x+a*Math.cos(turn)+c*Math.sin(turn),y+b,z-a*Math.sin(turn)+c*Math.cos(turn)];
    lighting.fixture(...at(0,.91,-.05),1.36,warm,.58);
    lighting.fixture(...at(0,.73,.04),.82,cool,.53);
    lighting.shadow(x,y,z,.84);
    lighting.shadow(...at(0,0,.53),.45);
    part("block",at(0,.45,0),[.98,.08,.51],paint,[0,turn,0],"cabin");
    // The work light faces the desk, with a narrow illuminated diffuser.
    part("block",at(0,1.02,-.11),[.72,.055,.16],iron,[0,turn,0]);
    part("block",at(0,.988,-.075),[.66,.014,.1],warm,[0,turn,0],"lamp");
    part("block",at(.355,.55,.095),[.13,.12,.15],alloy,[0,turn,0],"cabin");
    part("block",at(-.34,.505,.095),[.17,.022,.16],cool,[0,turn,0],"panel");
    for(const side of [-.37,.37])part("block",at(side,.23,0),[.07,.46,.38],seam,[0,turn,0]);
    part("block",at(0,.74,-.15),[.68,.43,.065],rubber,[0,turn,0]);
    const screen=deskIndex++%2?"survey":"telemetry";
    part(screen,at(0,.75,-.114),[.61,.33,1],"#ffffff",[0,turn,0],"readout");
    details.push(()=>{
      // Key rows, diagnostic lights, a support arm and a specimen vial.
      for(let i=0;i<5;i++){
        part("block",at(0,.522,.034+i*.028),[i===4?.26:.39,.009,.016],seam,[0,turn,0]);
        part("block",at(.16+i*.022,.554,-.114),[.014,.007,.006],i===4?orange:cool,[0,turn,0],"panel");
      }
      pipe(at(0,.48,-.19),at(0,1.01,-.19),.023,seam);
      pipe(at(.355,.61,.095),at(.355,.78,.095),.041,"#6bb5a7","cabin");
      pipe(at(.355,.78,.095),at(.355,.81,.095),.047,iron);
      for(const side of [-1,1])pipe(at(side*.135,.24,.68),at(side*.135,.51,.72),.016,seam);
      part("block",at(0,.52,.72),[.38,.18,.05],rubber,[0,turn,0]);
    });
    part("block",at(0,.51,.09),[.43,.018,.17],iron,[0,turn,0]);
    part("shell",at(0,.22,.53),[.22,.10,.22],rubber);
    part("rod",at(0,.12,.53),[.05,.24,.05],seam);
  }
  function hub(x:number,z:number,r:number,phase:number){
    const floor=1.54,belt=3.57,rise=r*.63;
    lighting.fixture(x,floor+1.31,z,1.74,cool,.74,.91);
    lighting.shadow(x,floor+.27,z,1.42);
    part("shell",[x,floor,z],[r,.51,r],seam);
    part("shell",[x,floor+.26,z],[r*.94,.045,r*.94],paint,undefined,"cabin");
    part("shell",[x,floor-.3,z],[r*.86,.21,r*.86],rubber);
    part("skin",[x,(floor+belt)/2,z],[r-.045,belt-floor,r-.045],"#e7ffff",undefined,"glass");
    part("dome",[x,belt,z],[r,rise,r],"#d3fafa",undefined,"glass");
    for(const y of [floor+.27,floor+.44,belt-.14,belt+.05])part("ring",[x,y,z],[r,r,r],alloy,[Math.PI/2,0,0]);
    // A double gasket and a dark structural skirt make the glass read
    // as separate pressurised panes rather than a bright open platform.
    part("skin",[x,belt-.045,z],[r+.014,.19,r+.014],iron);
    part("skin",[x,floor+.39,z],[r+.01,.24,r+.01],seam);
    for(const u of [.27,.58,.85]){
      const a=u*Math.PI/2,rr=r*Math.cos(a);
      part("ring",[x,belt+Math.sin(a)*rise,z],[rr,rr,rr],paint,[Math.PI/2,0,0]);
    }
    part("shell",[x,belt+rise-.035,z],[r*.19,.15,r*.19],paint);
    // Recessed task lighting inside the domes, visible through the skylights.
    // Radial light strips inside the glass roof stay visible from the rim.
    for(let i=0;i<8;i++){
      const a=phase+TAU*(i+.5)/8,dx=Math.cos(a),dz=Math.sin(a);
      pipe([x+dx*r*.28,belt+rise*.59,z+dz*r*.28],
        [x+dx*r*.72,belt+rise*.31,z+dz*r*.72],.057,warm,"lamp");
    }
    const rail=r*.77;
    part("ring",[x,belt-.31,z],[rail,rail,rail],warm,[Math.PI/2,0,0],"lamp");
    for(let i=0;i<12;i++){
      const azimuth=i*TAU/12+phase,dx=Math.sin(azimuth),dz=Math.cos(azimuth);
      const arc=(theta:number):Point=>[x+dx*r*Math.cos(theta),belt+rise*Math.sin(theta),z+dz*r*Math.cos(theta)];
      pipe([x+r*dx,floor,z+r*dz],arc(0),.058,seam);
      for(let k=0;k<12;k++)pipe(arc(k*Math.PI/24),arc((k+1)*Math.PI/24),.041,alloy);
      const cap=arc(.27*Math.PI/2);
      if(i%3===0)pipe(cap,[cap[0]+dx*.11,cap[1]+.08,cap[2]+dz*.11],.047,cool,"lamp");
      details.push(()=>{
        // Gasket, bolted glazing shoes and paired mullion caps.
        pipe([x+dx*(r-.055),floor+.4,z+dz*(r-.055)],arc(0),.075,rubber);
        for(const h of [floor+.48,belt-.18]){
          part("block",[x+dx*(r+.055),h,z+dz*(r+.055)],[.17,.23,.063],alloy,[0,azimuth,0]);
          for(const dy of [-.066,.066])
            pipe([x+dx*(r+.086),h+dy,z+dz*(r+.086)],[x+dx*(r+.108),h+dy,z+dz*(r+.108)],.022,iron);
        }
        // A double gasket and a dark structural skirt make the glass read
    // as separate pressurised panes rather than a bright open platform.
    part("skin",[x,belt-.045,z],[r+.014,.19,r+.014],iron);
    part("skin",[x,floor+.39,z],[r+.01,.24,r+.01],seam);
    for(const u of [.27,.58,.85]){
          const joint=arc(u*Math.PI/2);
          pipe(joint,[joint[0]+dx*.065,joint[1]+.06,joint[2]+dz*.065],.073,seam);
        }
      });
      if(i%2===0){
        const px=x+dx*r*.83,pz=z+dz*r*.83;
        support(px,pz,floor);
        const next=azimuth+TAU/6;
        pipe([px,.30,pz],[x+Math.sin(next)*r*.83,floor-.30,z+Math.cos(next)*r*.83],.055,iron);
        desk(x+dx*r*.58,floor+.27,z+dz*r*.58,azimuth+Math.PI);
        lighting.fixture(x+dx*r*.62,belt-.52,z+dz*r*.62,2.42,warm,.54);
        lighting.fixture(x+dx*r*.81,belt-.30,z+dz*r*.81,1.16,warm,.46,1.36);
        // Suspended lights above each console, tucked below the glazing.
        part("block",[x+dx*r*.60,belt-.28,z+dz*r*.60],[.96,.12,.34],seam,[0,azimuth,0]);
        part("block",[x+dx*r*.60,belt-.355,z+dz*r*.60],[.88,.044,.32],warm,[0,azimuth,0],"lamp");
        part("orb",[x+dx*r*.81,belt-.30,z+dz*r*.81],[.10,.055,.10],warm,undefined,"lamp");
      }
    }
    for(const side of [-1,1]){
      const mast:Point=[x+side*.31,belt+rise+.08,z];
      pipe(mast,[mast[0],mast[1]+.62,mast[2]],.032,seam);
      pipe([mast[0],mast[1]+.62,mast[2]],[mast[0],mast[1]+.72,mast[2]],.039,side>0?red:cool,side>0?"pulse":"lamp");
    }
    part("shell",[x,floor+.65,z],[.66,.65,.66],seam);
    part("shell",[x,floor+1.01,z],[.84,.09,.84],paint);
    // Central sample carousel, recessed lights and hanging power feeds.
    details.push(()=>{
      for(let i=0;i<12;i++){
        const a=i*TAU/12,px=x+.59*Math.cos(a),pz=z+.59*Math.sin(a);
        pipe([px,floor+1.05,pz],[px,floor+1.24,pz],.053,i%3?alloy:orange,"cabin");
        pipe([px,floor+1.24,pz],[px,floor+1.28,pz],.056,iron);
        if(i%3===0)pipe([px,belt+.24,pz],[px,belt+rise-.15,pz],.018,iron);
      }
      part("ring",[x,belt+.24,z],[.62,.62,.62],cool,[Math.PI/2,0,0],"lamp");
    });
    part("orb",[x,floor+1.15,z],[.37,.16,.37],cool,undefined,"panel");
  }
  function passage(ax:number,az:number,bx:number,bz:number,r:number){
    const dx=bx-ax,dz=bz-az,span=Math.hypot(dx,dz),heading=Math.atan2(dx,dz),y=2.67;
    const point=(u:number,h:number,lateral=0):Point=>[ax+dx*u+dz/span*lateral,h,az+dz*u-dx/span*lateral];
    part("skin",point(.5,y),[r,span,r],"#e0ffff",[Math.PI/2,0,-heading],"glass");
    part("block",point(.5,y-r*.68),[1.23*r,.14,span],seam,[0,heading,0],"cabin");
    for(const side of [-1,1]){
      pipe(point(0,y-r*.18,r*side*.77),point(1,y-r*.18,r*side*.77),.038,alloy);
      pipe(point(0,y-r*.6,r*side*.49),point(1,y-r*.6,r*side*.49),.029,warm,"lamp");
    }
    const count=Math.ceil(span/1.5);
    details.push(()=>{
      for(let i=1;i<count*5;i++)
        part("block",point(i/(count*5),y-r*.68+.073),[1.17*r,.009,.022],rubber,[0,heading,0]);
      for(const side of [-1,1]){
        pipe(point(0,y+r*.46,r*.81*side),point(1,y+r*.46,r*.81*side),.027,orange);
        for(let i=0;i<count;i++){
          const t=(i+.5)/count;
          pipe(point(t,y-r*.61,r*.56*side),point(t,y-r*.18,r*.77*side),.021,seam);
          part("block",point(t,y-r*.49,r*.72*side),[.038,.064,.17],cool,[0,heading,0],"panel");
        }
      }
    });
    for(let i=0;i<count;i++){
      lighting.fixture(...point((i+.5)/count,y+r*.51),1.88,i%2?cool:warm,.51,.95);
      part("block",point((i+.5)/count,y+r*.74),[.38*r,.055,span/count*.7],warm,[0,heading,0],"lamp");
    }
    for(let i=0;i<=count;i++)part("flange",point(i/count,y),[r,r,r],i%2===0?paint:seam,[0,heading,0]);
  }
  function barrel(x:number,z:number,span:number,r:number){
    const y=2.94;
    const axial:Point=[Math.PI/2,0,0];
    part("saddle",[x,y,z],[r,span,r],seam,axial);
    part("awning",[x,y,z],[r,span,r],paint,axial);
    part("skin",[x,y,z],[r*.985,span,r*.985],"#cbecde",axial,"glass");
    part("block",[x,y-r*.69,z],[r*1.36,.12,span*.94],paint,undefined,"cabin");
    for(const end of [-1,1]){
      const cap=z+end*span/2;
      part("orb",[x,y,cap],[r,r,.26],paint);
      part("flange",[x,y,cap+end*.16],[r*.95,r*.95,r*.95],alloy);
      part("shell",[x,y,cap+end*.27],[r*.63,.13,r*.63],rubber,axial);
      part("ring",[x,y,cap+end*.35],[r*.55,r*.55,r*.55],warm,undefined,"lamp");
      details.push(()=>{
        // Raised seal, mechanical dogs and stamped panel on each end cap.
        const face=cap+end*.35;
        part("shell",[x,y,face],[r*.48,.064,r*.48],seam,axial);
        part("stationId",[x,y,face+end*.034],[r*.67,r*.335,1],"#ffffff",[0,end>0?0:Math.PI,0],"readout");
        for(let i=0;i<12;i++){
          const a=i*TAU/12;
          part("block",[x+r*.69*Math.cos(a),y+r*.69*Math.sin(a),cap+end*.24],
            [.27,.085,.18],i%3?seam:orange,[0,0,a]);
        }
      });
      for(let i=0;i<16;i++){
        const angle=i*TAU/16;
        part("rod",[x+Math.cos(angle)*r*.9,y+Math.sin(angle)*r*.9,cap+end*.20],[.042,.075,.042],iron,axial);
      }
    }
    for(let bay=0;bay<=4;bay++){
      const zz=z+span*(bay/4-.5);
      part("ring",[x,y,zz],[r*1.014,r*1.014,r*1.014],seam);
      if(bay===4)continue;
      const centre=zz+span/8;
      details.push(()=>{
        for(const side of [-1,1]){
          const edge=x+side*r*.36;
          // Louvred heat exchanger on the curved dorsal cowling.
          const roll=-side*.37;
          part("block",[edge,y+r*.942,centre],[.43,.044,span*.177],rubber,[0,0,roll]);
          for(let k=-4;k<=4;k++)
            part("block",[edge,y+r*.942+.032,centre+k*span*.0175],[.39,.028,.038],alloy,[.22,0,roll]);
          for(const h of [-.56,.61])
            pipe([x+side*r*.82,y+r*h,zz],[x+side*r*.82,y+r*h,zz+span/4],.044,seam);
        }
      });
      if(bay%2===0)desk(x+r*.35,y-r*.65,centre,-Math.PI/2);
      else {
        part("block",[x-.3,y-.14,centre],[.48,1.35,.55],seam);
        for(let shelf=0;shelf<5;shelf++)part("block",[x-.055,y-.62+shelf*.22,centre],[.018,.055,.34],shelf%2?cool:alloy,undefined,shelf%2?"panel":"metal");
      }
      lighting.fixture(x,y+r*.43,centre,2.1,bay%2?warm:cool,.82,1.44);
      // Broad ceiling lights and a lit service wall behind each window.
      part("block",[x,y+r*.64,centre],[r*.98,.085,span*.18],bay%2?warm:"#fff1cc",undefined,"lamp");
      part("block",[x,y+r*.67,centre],[r*1.06,.09,span*.20],seam);
      for(const side of [-1,1]){
        part("block",[x+side*r*.66,y-r*.47,centre],[.09,.28,span*.21],paint,undefined,"cabin");
        part("block",[x+side*r*.66,y-r*.305,centre],[.095,.04,span*.20],warm,undefined,"lamp");
      }
    }
    for(const side of [-1,1]){
      for(const zz of [z-span*.32,z+span*.32])support(x+side*r*.65,zz,y-r*.66);
      pipe([x+side*r*.65,.35,z-span*.32],[x+side*r*.65,y-r*.64,z+span*.32],.065,seam);
      pipe([x+side*r*.48,y+r*.91,z-span*.45],[x+side*r*.48,y+r*.91,z+span*.45],.074,alloy);
    }
    // A paired service umbilical sags between clamps along the pressure hull.
    for(const height of [.18,.30]){
      const run=(t:number):Point=>[x+r*1.02,y+height-.085*Math.abs(Math.sin(t*3*Math.PI)),z+(t-.5)*span*.88];
      for(let i=0;i<12;i++)pipe(run(i/12),run((i+1)/12),.033,rubber);
      for(let i=0;i<=3;i++)part("block",run(i/3),[.13,.105,.055],alloy);
    }
    // Spine and service conduits run across the crown of each module.
    for(const side of [-1,1]){
      const a=x+side*r*.68,h=y+r*.75;
      pipe([a,h,z-span*.49],[a,h,z+span*.49],.059,seam);
      for(let i=0;i<5;i++){
        const zz=z+(i/4-.5)*span;
        part("block",[a,h,zz],[.19,.15,.085],alloy,[0,0,-side*.7]);
        if(i%2===0)part("block",[a+side*.056,h+.065,zz],[.09,.028,.068],cool,[0,0,-side*.7],"lamp");
      }
    }
    part("shell",[x,y+r+.05,z-.6],[.42,.16,.42],seam);
    pipe([x,y+r+.12,z-.6],[x,y+r+1.55,z-.6],.032,seam);
    part("orb",[x,y+r+1.56,z-.6],[.065,.075,.065],red,undefined,"pulse");
  }

  hub(0,-.9,3.15,.10);
  hub(6.5,-4.9,2.34,.32);
  passage(-2.72,-.6,-6.8,.7,.86);
  passage(2.75,-2.0,5.01,-3.58,.82);
  passage(7.15,-3.10,8.0,.05,.74);
  passage(.10,-3.5,0,-7.3,.80);
  barrel(-7.2,.2,6.4,1.48);
  barrel(8.15,2.2,4.8,1.31);
  barrel(-.25,-8.4,4.3,1.38);
  passage(0,1.75,0,5.65,1.01);
  // Open collar with a recessed, illuminated pressure chamber behind the wet door.
  const axial:Point=[Math.PI/2,0,0];
  part("skin",[0,2.67,5.86],[1.03,.48,1.03],paint,axial);
  part("collar",[0,2.67,6.1],[1,1,1],seam);
  part("shell",[0,2.67,5.76],[.69,.04,.69],rubber,axial);
  for(const z of [5.8,5.94,6.065]){
    part("flange",[0,2.67,z],[.6,.6,.6],iron);
    part("ring",[0,2.67,z+.024],[.56,.56,.56],z===5.8?warm:cool,undefined,"lamp");
  }
  part("orb",[0,2.67,5.79],[.35,.35,.02],"#163642");
  part("ring",[0,2.67,5.82],[.35,.35,.35],warm,undefined,"lamp");
  part("flange",[0,2.67,6.10],[.77,.77,.77],alloy);
  // Recessed iris bolts, a locator strip and twin handles around the wet hatch.
  for(let i=0;i<12;i++){
    const theta=i*TAU/12;
    const x=.76*Math.cos(theta),y=2.67+.76*Math.sin(theta);
    part("rod",[x,y,6.154],[.037,.08,.037],iron,[Math.PI/2,0,0]);
    part("rod",[x,y,6.199],[.02,.013,.02],alloy,[Math.PI/2,0,0]);
  }
  const hinge=new THREE.Group(), door=new THREE.Group(), wheel=new THREE.Group();
  hinge.position.set(-.68,2.67,6.21);
  door.position.set(.68,0,-.04);
  wheel.position.z=.11;
  station.add(hinge);
  hinge.add(door);
  door.add(wheel);
  pipe([-.68,2.39,6.21],[-.68,2.95,6.21],.056,alloy);
  parent=door;
  part("shell",[0,0,0],[.654,.11,.654],iron,axial);
  part("orb",[0,0,.046],[.6,.6,.032],"#485a59");
  part("ring",[0,0,.061],[.6,.6,.6],alloy);
  part("warning",[0,-.42,.08],[.36,.16,1],"#ffffff",undefined,"readout");
  for(const side of [-1,1]){
    const x=side*.44;
    pipe([x,-.17,.165],[x,.17,.165],.024,alloy);
    for(const y of [-.17,.17])pipe([x,y,.05],[x,y,.165],.023,iron);
    part("block",[-.56,side*.19,.056],[.24,.085,.075],seam);
  }
  for(let i=-2;i<=2;i++)part("block",[i*.085,.53,.08],[.059,.026,.04],cool,undefined,"lamp");
  parent=wheel;
  part("flange",[0,0,0],[.25,.25,.25],orange);
  part("rod",[0,0,0],[.071,.1,.071],iron,axial);
  part("rod",[0,0,.055],[.042,.02,.042],alloy,axial);
  for(let i=0;i<3;i++){
    const a=i*TAU/3;
    pipe([0,0,0],[Math.cos(a)*.25,Math.sin(a)*.25,0],.019,alloy);
  }
  part("block",[.25,0,.012],[.045,.065,.03],warm,undefined,"lamp");
  parent=station;
  for(let i=0;i<5;i++){
    const h=1.79-i*.24, z=6.22+i*.31;
    part("block",[0,h,z],[1.27,.095,.36],seam);
    for(const side of [-1,1])pipe([side*.59,h,z],[side*.59,h+.65,z],.025,alloy);
    part("block",[0,h+.054,z+.136],[1.12,.012,.042],orange);
  }
  for(const side of [-1,1]){
    pipe([side*.59,2.44,6.22],[side*.59,1.48,7.46],.035,alloy);
    lighting.fixture(side*.71,3.07,6.18,1.82,warm,.72,1.36);
    part("orb",[side*.71,3.07,6.13],[.072,.072,.04],warm,undefined,"lamp");
    for(let i=0;i<6;i++)part("block",[side*.77,2.69+(i-2.5)*.10,6.12],[.09,.053,.03],i%2?rubber:orange);
  }

  // The destination is identifiable through the mask even with the HUD off.
  part("block",[0,3.68,6.04],[1.28,.54,.13],rubber);
  part("stationId",[0,3.68,6.107],[1.21,.49,1],"#ffffff",undefined,"readout");
  details.push(()=>{
    for(let i=0;i<24;i++){
      const a=i*TAU/24;
      part("block",[.915*Math.cos(a),2.67+.915*Math.sin(a),6.114],
        [.134,.082,.044],i%3===0?orange:seam,[0,0,a]);
    }
    for(const side of [-1,1]){
      pipe([side*.48,3.4,5.96],[side*.48,3.88,5.96],.039,alloy);
      for(let i=0;i<5;i++){
        const h=1.79-i*.24,z=6.22+i*.31;
        pipe([side*.59,h+.04,z],[side*.59,h+.124,z],.048,iron);
        for(let j=0;j<4;j++)
          part("block",[side*.28,h+.052,z-.114+j*.052],[.54,.011,.024],rubber);
      }
    }
    for(let i=0;i<12;i++){
      const a=i*TAU/12;
      part("block",[.70*Math.cos(a),2.67+.70*Math.sin(a),6.11],[.065,.09,.046],seam,[0,0,a]);
    }
  });
  for(const [x,z] of stationLamps){
    lighting.fixture(x,1.08,z,2.15,"#ffdea3",.94,2.1);
    part("shell",[x,1.24,z],[.25,.17,.25],iron);
    part("orb",[x,1.15,z],[.27,.075,.27],warm,undefined,"lamp");
    part("ring",[x,1.16,z],[.22,.22,.22],alloy,[Math.PI/2,0,0]);
    part("shaft",[x,.46,z],[2.18,1.36,2.18],"#ffe3be",undefined,"beam");
  }

  fine=true;
  for(const add of details)add();
  fine=false;
  const halos=lighting.halos();
  station.add(halos);
  parent=vehicle;
  const yellow="#d9a736";
  for(const side of [-1,1]){
    part("orb",[side*.43,.14,0],[.19,.19,.65],yellow);
    pipe([side*.43,-.31,-.59],[side*.43,-.31,.60],.045,alloy);
    for(const zz of [-.42,.42])pipe([side*.43,-.31,zz],[side*.43,.14,zz],.034,seam);
    for(const z of [-.35,.35]){
      part("flange",[side*.43,.14,z],[.17,.17,.17],iron);
    }
    part("orb",[side*.44,.29,-.31],[.048,.045,.048],side<0?red:cool,undefined,"lamp");
    part("flange",[side*.43,.16,-.51],[.18,.18,.18],iron);
    part("orb",[side*.43,.13,.54],[.135,.135,.13],"#e1faff",undefined,"lamp");
  }
  // A pair of forward beams and a raised amber locator on each patrol.
  for(const side of [-1,1]){
    part("shaft",[side*.43,-.88,2.56],[.83,4.45,.83],"#a6ebff",[-1.10,0,0],"beam");
  }
  part("orb",[0,.53,0],[.16,.115,.16],"#ff9f39",undefined,"pulse");
  part("block",[0,.05,0],[.69,.15,.75],iron);
  part("orb",[0,.24,.18],[.22,.22,.24],rubber);
  part("orb",[0,.24,.38],[.12,.12,.05],cool,undefined,"panel");
  const instances:THREE.InstancedMesh[]=[];
  const trim=new Map<THREE.InstancedMesh,number>();
  for(const batch of batches.values()){
    const mesh=new THREE.InstancedMesh(shapes[batch.shape],paints[batch.paint],batch.matrices.length);
    batch.matrices.forEach((matrix,i)=>{mesh.setMatrixAt(i,matrix);mesh.setColorAt(i,batch.colors[i]);});
    if(batch.coarse<mesh.count)trim.set(mesh,batch.coarse);
    mesh.computeBoundingSphere();
    if(batch.paint==="glass")mesh.renderOrder=2;
    batch.parent.add(mesh);instances.push(mesh);
  }
  const entryLight=new THREE.PointLight("#ffdfad",12,6.5,2);
  entryLight.position.set(.5,3.0,6.45);station.add(entryLight);
  const researchLight=new THREE.PointLight("#e2f6ed",21,8,2);
  researchLight.position.set(0,3.84,-.9);station.add(researchLight);
  // The interior lights only affect station materials. Empty layer masks keep
  // Three from including them in the light loop on every fish, blade and rock.
  const cabinFill=new THREE.AmbientLight("#b1ceeb",1.12);
  const cabinLights=[entryLight,researchLight,cabinFill];
  for(const light of cabinLights)light.layers.disableAll();
  station.add(cabinFill);
  metal.lightsNode=glass.lightsNode=cabin.lightsNode=lights(cabinLights);
  const headlight=new THREE.SpotLight("#dceef2",22,9,.47,.68,1.7);
  headlight.position.set(0,.11,.51);
  headlight.target.position.set(0,-1.9,4.6);vehicle.add(headlight,headlight.target);
  // Offset the patrols by half a lap around the outermost hulls and landing.
  const perimeter=new THREE.Path();
  perimeter.moveTo(-8,10);perimeter.lineTo(9,10);perimeter.quadraticCurveTo(13,10,13,6);
  perimeter.lineTo(13,-10);perimeter.quadraticCurveTo(13,-14,9,-14);
  perimeter.lineTo(-8,-14);perimeter.quadraticCurveTo(-12,-14,-12,-10);
  perimeter.lineTo(-12,6);perimeter.quadraticCurveTo(-12,10,-8,10);

  const wing=vehicle.clone(true);
  // SpotLight targets are object references, reconnect the cloned light to the cloned target.
  const secondLamp=wing.children[vehicle.children.indexOf(headlight)] as THREE.SpotLight;
  secondLamp.target=wing.children[vehicle.children.indexOf(headlight.target)];
  station.add(vehicle,wing);
  const vehicles=[vehicle,wing],point=new THREE.Vector2(),tangent=new THREE.Vector2();
  const profiles=new Map<THREE.BufferGeometry,THREE.BufferGeometry>();
  for(const shape of Object.keys(shapes) as Shape[]){
    profiles.set(shapes[shape],distant[shape]);
    profiles.set(distant[shape],shapes[shape]);
  }
  // Both cuts share one instance buffer. Keep the high-detail silhouettes at
  // close range and give the patrols their own independent transitions.
  const components=[station,...vehicles].map((root,index)=>({
    root,near:true,range:index===0?21:7,
    parts:root.children.filter((m):m is THREE.InstancedMesh=>m instanceof THREE.InstancedMesh)
  }));
  const centre=new THREE.Vector3();
  function setDetail(eye: THREE.Vector3){
    for(const component of components){
      component.root.getWorldPosition(centre);
      const range=component.range+(component.near?2:0);
      const near=eye.distanceToSquared(centre)<range*range;
      if(near===component.near)continue;
      for(const mesh of component.parts){
        mesh.geometry=profiles.get(mesh.geometry)!;
        const coarse=trim.get(mesh);
        if(coarse!==undefined){
          mesh.count=near?mesh.instanceMatrix.count:coarse;
          mesh.visible=mesh.count>0;
        }
      }
      component.near=near;
    }
  }
  function patrol(t:number){
    vehicles.forEach((rov,i)=>{
      const u=(t*.0125+i*.5+.08)%1;
      point.copy(perimeter.getPoint(u));perimeter.getTangent(u,tangent);
      const world=shelfPoint(52-point.y,point.x);
      const y=Math.max(1.75,shelfFloor(world.x,world.z)-labGround+1.2);
      rov.position.set(point.x,y+.13*Math.sin(t*.73+i),point.y);
      const target=shelfPoint(52-point.y-tangent.y*4.1,point.x+tangent.x*4.1);
      sea.roverSpots[i].value.set(target.x,target.z);
      rov.rotation.set(.035*Math.sin(t*.65+i),Math.atan2(tangent.x,tangent.y),.035*Math.sin(t*.41+i),"YXZ");
    });
  }
  function openHatch(elapsed:number){
    const {smootherstep}=THREE.MathUtils;
    wheel.rotation.z=-TAU*.82*smootherstep(elapsed,.55,2.05);
    door.position.z=-.04+.06*smootherstep(elapsed,1.94,2.38);
    hinge.rotation.y=-1.68*smootherstep(elapsed,2.3,4.35);
  }
  return {station,openHatch,patrol,setDetail,panel,pulse,researchLight,lamp,lighting,owned:[lighting.field,halos.geometry,halos.material,atlas,...wing.children.filter(c=>c instanceof THREE.InstancedMesh),secondLamp,cabinFill,...Object.values(distant),...instances,...Object.values(shapes),...Object.values(paints),entryLight,researchLight,headlight]};
}

export function Lab({state}:{state:Flight}){
  const lab=useMemo(buildLab,[]);
  useDispose(...lab.owned);
  useFrame(({clock,camera})=>{
    const t=clock.elapsedTime;
    lab.patrol(t);
    lab.setDetail(camera.position);
    const dip=Math.pow(Math.max(0,Math.sin(t*.89)*Math.cos(t*.44)),22);
    const power=state.complete?THREE.MathUtils.smoothstep(state.time-state.restoredAt,0,1.65):0;
    if(state.complete)lab.openHatch(state.time-state.restoredAt);
    lab.lighting.power.value=power;
    lab.lamp.color.setScalar(.79+.53*power-.09*dip*(1-power));
    lab.researchLight.intensity=12+16*power-4*dip*(1-power);
    lab.panel.color.setScalar(.83+.04*Math.sin(t*1.2)+.38*power-.12*dip*(1-power));
    lab.pulse.color.setScalar(.32+(1-power)*2.2*Math.pow(Math.max(0,Math.cos(t*2.4)),12));
  });
  return <primitive object={lab.station}/>;
}
