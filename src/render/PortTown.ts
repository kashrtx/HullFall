import * as T from 'three/webgpu';
import { texture, uv, vec3 } from 'three/tsl';
import { rng } from '../core/math';
import { MOLES, quayHeight, type Port } from '../world/Terrain';
import { darkness } from './ship/ShipMaterials';

// One repeating sheet of masonry, lintels, sashes and warm occupied rooms.
// The alpha channel is lamp output. Plain fittings bypass the facade colour.
export function portMaterial() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const c = canvas.getContext('2d')!, random = rng(1908);
  const rect = (color: string, x: number, y: number, w: number, h: number) => {
    c.fillStyle = color; c.fillRect(x,y,w,h);
  };
  rect('#ffffff',0,0,256,256);
  for (let y=0; y<256; y+=4) for (let x=-6; x<256; x+=12) {
    rect(random() < .5 ? '#ebebeb' : '#f6f6f6',x+y%8,y,11,3);
  }
  const lit: number[][] = [];
  for (let y=0; y<256; y+=32) for (let x=0; x<256; x+=32) {
    rect('#929292',x,y,32,2);
    rect('#64605c',x+8,y+5,16,22);
    rect('#fffafa',x+7,y+4,18,2);
    rect('#ffffff',x+6,y+26,20,2);
    const on = random() < .38;
    for (const dx of [9,17]) for (const dy of [7,16]) {
      rect('#343d49',x+dx,y+dy,6,8);
      if (on) lit.push([x+dx,y+dy]);
    }
  }

  const pixels = c.getImageData(0,0,256,256).data;
  for (let i=3; i<pixels.length; i+=4) pixels[i]=0;
  for (const [x,y] of lit) for (let j=y; j<y+8; j++) for (let i=x; i<x+6; i++) pixels[(j*256+i)*4+3]=150;

  const sheet = new T.DataTexture(new Uint8Array(pixels.buffer),256,256);
  sheet.wrapS = sheet.wrapT = T.RepeatWrapping;
  sheet.magFilter = T.LinearFilter;
  sheet.generateMipmaps = true;
  sheet.minFilter = T.LinearMipMapLinearFilter;
  sheet.needsUpdate = true;
  const m = new T.MeshStandardNodeMaterial({vertexColors:true, roughness:.86});
  // Negative UVs mark plain surfaces, so distant roofs never sample window light.
  const facade = texture(sheet,uv());
  const use = uv().y.greaterThanEqual(0);
  m.colorNode = use.select(facade.rgb, vec3(1));
  m.emissiveNode = vec3(1,.56,.23).mul(darkness).mul(use.select(facade.a, uv().x)).mul(1.8);
  return m;
}

const cube = new T.BoxGeometry();
const round = new T.CylinderGeometry(.5,.5,1,12);
const spire = new T.ConeGeometry(.5,1,8);
const roof = new T.CylinderGeometry(.5,.5,1,3).rotateX(-Math.PI/2);
roof.computeBoundingBox();
const bounds = roof.boundingBox!;
roof.translate(0,-(bounds.max.y+bounds.min.y)/2,0).scale(1/(bounds.max.x-bounds.min.x),1/(bounds.max.y-bounds.min.y),1);

// Bake static structures once per map. Local units are metres from the quay face.
export function portTown(site: Port, material: T.Material) {
  const random = rng(site.seed), xyz:number[]=[], colors:number[]=[], tex:number[]=[], index:number[]=[];
  const pt = new T.Vector3(), col = new T.Color();
  const slate=0x41474c, iron=0x333b40, stone=0x888479, cream=0xe2d5b9, red=0x953f32;
  const brick = [0x99624a,0xbd9575,0x975546,0xd4b994,0x75665d,0x9e8171];
  function part(x:number,y:number,z:number,w:number,h:number,d:number,color:number,
                shape:T.BufferGeometry=cube, windows=0, angle=0) {
    const start = xyz.length/3, a=shape.attributes, sin=Math.sin(angle), cos=Math.cos(angle);
    col.setHex(color);
    for(let i=0;i<a.position.count;i++) {
      pt.fromBufferAttribute(a.position,i);
      const u=pt.x*w,v=pt.y*h;
      xyz.push(x+u, y+h/2+v*cos-pt.z*d*sin, z+v*sin+pt.z*d*cos);
      colors.push(col.r,col.g,col.b);
      if(windows>0 && !a.normal.getY(i)) {
        const width=a.normal.getX(i) ? d : w;
        tex.push(a.uv.getX(i)*Math.round(width/3.2)/8, (1-a.uv.getY(i))*windows/8);
      } else tex.push(windows<0 ? 1 : 0,-1);
    }
    const idx=shape.index!;
    for(let i=0;i<idx.count;i++) index.push(start+idx.getX(i));
  }
  function beam(x:number,y:number,z:number,Y:number,Z:number,r:number,color:number) {
    const h=Math.hypot(Y-y,Z-z);
    part(x,(Y+y-h)/2,(Z+z)/2,r,h,r,color,cube,0,Math.atan2(Z-z,Y-y));
  }
  part(0,-22,10,584,26,30,stone);
  part(0,4,10,586,.35,31,cream);
  for(let x=-282;x<=282;x+=12) {
    part(x,-3,-5.4,.8,7,.8,iron);
    part(x,4.35,-3,1,1,1,iron,round);
  }
  for(const x of MOLES) {
    part(x,-22,-85,36,26,180,stone);
    part(x,4,-85,37,.5,181,cream);
    part(x,4.5,-159,10,14,10,cream,round);
    part(x,11,-159,10.2,4,10.2,red,round);
    part(x,18.5,-159,12,1,12,iron,round);
    part(x,19.5,-159,6,4,6,0xffedb1,round,-1);
    part(x,23.5,-159,9,4,9,red,spire);
    // Raised sea wall, cast-iron lamp standards, cargo stacked clear of the bollards.
    const side = Math.sign(x);
    part(x+side*17,4.5,-84,1.6,1.8,178,stone);
    for(let z=-134;z<-10;z+=24) {
      part(x+side*12,4.5,z,.35,6,.35,iron);
      part(x+side*12,10.5,z,1,1.4,1,cream,cube,-1);
      part(x+side*12,11.9,z,1.6,.35,1.6,iron);
      for(let i=0;i<4;i++) {
        const h=1+Math.floor(random()*3);
        part(x-side*(4+3*(i%2)),4.5,z+3*Math.floor(i/2),2.8,h*1.6,2.8,random()<.5?0x856040:0xa68156);
      }
    }
    for(let z=-135;z<-12;z+=10) part(x-Math.sign(x)*18,-3,z,1,7.5,1,iron);
  }
  // Riveted travelling cranes, luffing jibs, stays and hanging hooks.
  for(const x of [-211,-154,-82,82,154,211]) {
    const top=29+random()*9;
    for(const side of [-1,1]) {
      beam(x+side*3,4,0,14,4,1,iron);
      beam(x+side*3,4,9,14,4,1,iron);
    }
    part(x,14,5,9,1,12,iron);
    part(x,15,7,6,4,7,0xa77a3f,cube,1);
    beam(x,15,4,26,6,1,iron);
    beam(x,15,2,top,-22,1.2,iron);
    beam(x,26,6,top,-22,.22,iron);
    beam(x,26,6,15,11,.3,iron);
    beam(x,top,-22,11,-22,.14,iron);
    part(x,10,-22,.8,1,.8,iron);
  }
  // Long transit sheds, streets climbing inland and a civic square.
  const industrial = random() < .5;
  const density = 2 + Math.floor(random()*4);
  for(let row=0;row<6;row++) {
    const z=39+row*35, base=quayHeight(z);
    part(0,quayHeight(z-16)-.3,z-16,552,.62,7,0x595450);
    for(let block=-3;block<=3;block++) {
      if(!block && row<4) continue;
      const n=row ? (industrial && row<3 ? 2 : 3) : 2;
      for(let j=0;j<n;j++) {
        const x=block*78+(j-(n-1)/2)*66/n, w=66/n-1, d=row ? 18 : 23;
        const floors=row ? 2+Math.floor(random()*density) : 2;
        const h=floors*3.6;
        part(x,base-3,z,w,4,d,stone);
        part(x,base+1,z,w,h,d,brick[Math.floor(random()*brick.length)],cube,floors);
        part(x,base+h+1,z,w+.6,.6,d+.6,cream);
        part(x,base+h+1.6,z,w+1,row ? 4 : 6,d+1,random()<.75?slate:0x803d31,roof);
        part(x+w*.27,base+h+3,z+5,1.6,5,1.6,red);
        if(!row) for(const dx of [-9,0,9]) part(x+dx,base,z-d/2,6,5,.5,iron);
      }
    }
  }
  part(0,3,78,54,17,24,cream,cube,4);
  part(0,20,78,56,6,26,slate,roof);
  part(0,4,64,13,34,14,0xba9266,cube,7);
  part(0,38,64,15,2,16,cream);
  part(0,40,64,15,23,15,0x385452,spire);
  const stacks = industrial ? 4 : 1, bank = random() < .5 ? -1 : 1;
  part(bank*250,13,238,61,14,20,brick[0],cube,3);
  for(let i=0;i<stacks;i++) {
    const x=bank*(231+i*12),h=37+random()*25;
    part(x,14,238,6,h,6,red,round);
    part(x,14+h,238,7,2,7,iron,round);
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
  geo.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  geo.setAttribute('uv',new T.Float32BufferAttribute(tex,2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const town=new T.Mesh(geo,material);
  town.name='Harbour';
  town.position.set(site.x,0,site.z);
  town.rotation.y=Math.atan2(site.nx,site.nz);
  town.updateMatrixWorld();
  return town;
}
