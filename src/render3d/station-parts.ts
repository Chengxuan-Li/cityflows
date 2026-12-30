import {BoxGeometry,CanvasTexture,Color,Group,InstancedBufferAttribute,InstancedMesh,Matrix4,MeshBasicMaterial,MeshLambertMaterial,Object3D,PlaneGeometry,SRGBColorSpace} from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import type {Vec2} from '../geo/vec2';

export type CreateCanvas=(w:number,h:number)=>HTMLCanvasElement;
export const documentCanvas:CreateCanvas=(width,height)=>Object.assign(document.createElement('canvas'),{width,height});
export const hex=(color:number)=>'#'+color.toString(16).padStart(6,'0');
export function canvasTexture(canvas:HTMLCanvasElement){
 const t=new CanvasTexture(canvas);
 t.colorSpace=SRGBColorSpace;
 t.anisotropy=8;
 return t;
}
export type Pose=Vec2 & {heading:number;z:number};
export function shift(b:Pose,u:number,h:number,v=0):Pose{
 const c=Math.cos(b.heading),s=Math.sin(b.heading);
 return {x:b.x+c*u-s*v,y:b.y+s*u+c*v,z:b.z+h,heading:b.heading};
}
function matrix(b:Pose,w:number,h:number,d:number,roll=0,tilt=0){
 const o=new Object3D();
 o.position.set(b.x,b.z,b.y);
 o.rotation.set(roll,-b.heading,tilt,'YXZ');
 o.scale.set(w,h,d);
 o.updateMatrix();
 return o.matrix;
}

/** Steelwork and equipment of all colours share a single draw. */
export class Parts{
 private items:{matrix:Matrix4;color:number}[]=[];
 box(b:Pose,u:number,y:number,v:number,w:number,h:number,d:number,color:number,roll=0,tilt=0){
  this.items.push({matrix:matrix(shift(b,u,y,v),w,h,d,roll,tilt),color});
 }
 build(group:Group,kind:'metal'|'glass'|'light'='metal'){
 const material=kind==='light'?new MeshBasicMaterial():new MeshLambertMaterial(kind==='glass'?{transparent:true,opacity:0.32,depthWrite:false}:{});
 if(kind==='light')material.userData.lit=true;
 const m=new InstancedMesh(new BoxGeometry(),material,this.items.length);
 const color=new Color();
 this.items.forEach((item,i)=>{m.setMatrixAt(i,item.matrix);m.setColorAt(i,color.setHex(item.color));});
 if(m.count){
 m.computeBoundingSphere();
 m.castShadow=kind==='metal';
 m.receiveShadow=kind==='metal';
 group.add(m);
 }
 return m;
 }
}
export const faces=()=>mergeGeometries([new PlaneGeometry().translate(0,0,0.5),new PlaneGeometry().rotateY(Math.PI).translate(0,0,-0.5)]);
export type Painter=(ctx:CanvasRenderingContext2D)=>void;
type Cell={x:number;y:number;w:number;h:number;draw:Painter;instances:Matrix4[]};

/** Shelf packing, guttered for mipmaps. Two back-to-back faces share one atlas rectangle. */
export class Signs{
 private cells=new Map<string,Cell>();
 add(key:string,b:Pose,w:number,h:number,d:number,width:number,height:number,draw:Painter){
 let cell=this.cells.get(key);
 if(!cell)this.cells.set(key,cell={x:0,y:0,w:width,h:height,draw,instances:[]});
 cell.instances.push(matrix(b,w,h,d));
 }
 build(group:Group,create:CreateCanvas){
 const panels:InstancedMesh[]=[];
 const pending=[...this.cells.values()].sort((a,b)=>b.h-a.h);
 while(pending.length){
 let x=0,y=0,row=0,width=0;
 const page:Cell[]=[];
 while(pending.length){
 const c=pending[0]!;
 if(x+c.w+8>2048){x=0;y+=row;row=0;}
 if(y+c.h+8>2048)break;
 c.x=x+4;c.y=y+4;
 page.push(c);pending.shift();
 x+=c.w+8;width=Math.max(width,x);row=Math.max(row,c.h+8);
 }
 const height=y+row, canvas=create(width,height),ctx=canvas.getContext('2d')!;
 const rects:number[]=[],matrices:Matrix4[]=[];
 for(const c of page){
 ctx.save();ctx.translate(c.x,c.y);ctx.beginPath();ctx.rect(0,0,c.w,c.h);ctx.clip();
 c.draw(ctx);ctx.restore();
 for(const m of c.instances){
 matrices.push(m);
 rects.push((c.x+1)/width,1-(c.y+c.h-1)/height,(c.w-2)/width,(c.h-2)/height);
 }
 }
 const geom=faces();
 geom.setAttribute('cell',new InstancedBufferAttribute(new Float32Array(rects),4));
 const mat=new MeshBasicMaterial({map:canvasTexture(canvas),alphaTest:0.45});
 mat.userData.lit=true;
 mat.onBeforeCompile=shader=>{
 shader.vertexShader='attribute vec4 cell;\n'+shader.vertexShader.replace('#include <uv_vertex>','#include <uv_vertex>\nvMapUv = cell.xy + uv * cell.zw;');
 };
 const mesh=new InstancedMesh(geom,mat,matrices.length);
 matrices.forEach((m,i)=>mesh.setMatrixAt(i,m));
 mesh.computeBoundingSphere();
 group.add(mesh);panels.push(mesh);
 }
 return panels;
 }
}
