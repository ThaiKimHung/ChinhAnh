// Samples every tenth of the projected half-span, from sternum to shoulder.
// Keep the broad medial head, narrower shaft and flatter outer end distinct.
const leftShape = {
  ridge: [-.009, -.010, -.008, -.012, -.021, -.033, -.045, -.052, -.055, -.051, -.044],
  weight: [0, .58, .47, .71, .93, .97, .82, .55, .38, .16, 0],
  thickness: [1, 1.13, .89, .78, .75, .81, .93, 1.09, 1.24, 1.27, 1.27]
}
const rightShape = {
  ridge: [-.007, -.008, -.006, -.009, -.016, -.028, -.042, -.054, -.060, -.058, -.053],
  weight: [0, .52, .42, .63, .84, .96, .92, .65, .36, .11, 0],
  thickness: [1, 1.16, .93, .84, .76, .77, .84, 1.03, 1.16, 1.29, 1.29]
}

// Cubic Hermite with zero endpoint slopes to fade into unaffected skin.
function curve(values, i, u) {
  const a = values[i], b = values[i + 1]
  const m = i === 0 ? 0 : (b - values[i - 1]) * .5
  const n = i === 9 ? 0 : (values[i + 2] - a) * .5
  return a + u * (m + u * (3 * (b - a) - 2 * m - n + u * (2 * (a - b) + m + n)))
}

export function profile(t, side) {
  const shape = side < 0 ? leftShape : rightShape
  const p = Math.max(0, Math.min(1, t)) * 10
  const i = Math.min(9, Math.floor(p)), u = p - i
  return {
    ridge: curve(shape.ridge, i, u),
    weight: p === 10 ? 0 : curve(shape.weight, i, u),
    thickness: curve(shape.thickness, i, u)
  }
}
// Smooth, compact lobes keep the gradient flat at the edge of each shadow.
function lobe(x) {
  const k = 1 - x * x
  return k > 0 ? k * k * k : 0
}

// z is signed distance from the crest in shoulder widths, positive down.
// Shape and skin masks are applied separately by the compositing pass.
export function lighting(z, t, side, soft, light, dark) {
  const blur = 0.68 + soft * 0.006
  const medial = lobe((t - 0.19) / 0.29)
  const shaft = lobe((t - 0.48 - side * 0.035) / 0.48)
  const tip = lobe((t - 0.79) / 0.27)

  // The hollow broadens toward the neck, then closes over the shoulder.
  const depth = 0.027 + 0.022 * shaft + 0.008 * medial
  const d = z + depth
  const hollow = lobe(d / ((d < 0 ? 0.098 : 0.044) * blur + 0.022 * shaft))
  const shade = hollow * (0.065 + 0.30 * shaft + 0.19 * medial + 0.08 * tip)

  // Soft reflected light rolls farther down the chest than toward the neck.
  const u = z + 0.003 * shaft - 0.004 * medial
  const crest = lobe(u / (blur * ((u < 0 ? 0.026 : 0.046) + 0.011 * medial)))
  const shine = crest * (0.105 + 0.21 * medial + 0.17 * shaft + 0.075 * tip)
  const underside = lobe((z - 0.041 + 0.013 * tip) / (0.058 * blur))
  const bounce = underside * (0.088 * medial + 0.075 * shaft + 0.19 * tip)

  return light * shine * (1 - 0.09 * side) - dark * (shade + bounce)
}
const $=id=>document.getElementById(id), ctx=c=>c.getContext('2d',{willReadFrequently:true})
const left=$('before'),right=$('after'),v={},defaults={}
let img,poses,base,x,y,w,view,source,frame,mode='move',drag,full=false,strokes=[],model,filename
for(const [key,title,d,min,max] of [
 ['amount','Độ nổi',64,0,100],['width','Độ rộng',100,40,160],['height','Chiều cao',100,40,200],
 ['offset','Vị trí dọc',0,-40,40],['angle','Góc nghiêng (°)',0,-60,60],['soft','Độ mềm',55,0,100],
 ['spanL','Chiều dài bên trái',100,35,125],['spanR','Chiều dài bên phải',100,35,125],
 ['balance','Cân sáng trái / phải',0,-80,80],['bend','Độ cong',0,-12,12],['light','Vùng sáng',55,0,100],['dark','Bóng đổ',62,0,100],['size','Cỡ cọ',10,1,40]]){
 const label=document.createElement('label')
 label.innerHTML=title+'<output></output><input type=range id="'+key+'" min="'+min+'" max="'+max+'">'
 $(key==='size'?'brush':'controls').append(label)
 defaults[key]=d
 $(key).oninput=()=>{label.firstChild.nextSibling.value=v[key]=+$(key).value;schedule()}
}
function schedule(){frame??=requestAnimationFrame(()=>{frame=null;if(source)render()})}
function crop(){
 const width=full?img.width:Math.min(img.width,w*1.65),height=full?img.height:Math.min(img.height,w*1.35)
 const clamp=(a,max)=>Math.max(0,Math.min(max,a))
 view={x:clamp(x-width/2,img.width-width),y:clamp(y-height*.59,img.height-height),s:Math.min(1,660/width,990/height)}
 for(const c of [left,right]){c.width=Math.round(width*view.s);c.height=Math.round(height*view.s)}
 ctx(left).drawImage(img,view.x,view.y,width,height,0,0,left.width,left.height)
 source=ctx(left).getImageData(0,0,left.width,left.height)
 $('zoom').textContent=full?'Cận cảnh':'Toàn ảnh'
 schedule()
}
let segment=null,placed=false
const instruction='Kéo trên ảnh sau từ mép vai vào phía chân cổ, dừng ngay dưới dây chuyền.'
function reset(){
 segment=null;placed=false;drag=null
 base=poses[+$('person').value];({x,y,w}=base)
 strokes=[]
 $(base.manual?'single':'move').click()
 $('hint').textContent=base.manual?instruction:(base.score<10?'Ít da vai lộ ra. Kiểm tra người và vị trí trước khi lưu. ':'')+'Kéo trên ảnh sau để căn vị trí. Nhấp đúp để đặt tâm giữa hai vai.'
 for(const k in defaults){$(k).value=defaults[k];$(k).oninput()}
 crop()
}
$('reset').onclick=$('person').onchange=reset
$('zoom').onclick=()=>{full=!full;crop()}
async function load(url,name){
 $('save').disabled=true
 $('status').textContent='Đang nhận diện vai…'
 const next=new Image();next.src=url
 await next.decode()
 if(url.startsWith('blob:'))URL.revokeObjectURL(url)
 const c=document.createElement('canvas'),scale=Math.min(1,1200/Math.max(next.width,next.height))
 c.width=next.width*scale;c.height=next.height*scale;ctx(c).drawImage(next,0,0,c.width,c.height)
 try{
 const {FilesetResolver,PoseLandmarker}=await import('./vision_bundle.mjs')
 model??=await PoseLandmarker.createFromOptions(await FilesetResolver.forVisionTasks('/wasm'),{baseOptions:{modelAssetPath:'./local/pose.task'},numPoses:4})
 poses=model.detect(c).landmarks.map(a=>{
 const [l,r]=[a[11],a[12]].sort((a,b)=>a.x-b.x)
 const dx=(r.x-l.x)*next.width,dy=(r.y-l.y)*next.height,w=Math.hypot(dx,dy)
 const turn=(r.z-l.z)*next.width/w
 const kind=Math.abs(turn)<.42?'front':Math.abs(turn)<1.65?(turn>0?'right':'left'):(turn>0?'sideR':'sideL')
 let score=0
 const tones=[[],[]]
 for(let i=-4;i<=4;i++)for(let j=-1;j<=2;j++){
 const u=(l.x+r.x)*.5*c.width+i*dx*scale*.075-j*dy*scale*.04
 const q=(l.y+r.y)*.5*c.height+i*dy*scale*.075+j*dx*scale*.04
 const [red,green,blue]=ctx(c).getImageData(u,q,1,1).data
 if(red>green+9&&green>blue+3&&red-blue>25&&green>48){score++;tones[+(i>0)].push(green)}
 }
 const exposure=tones.map(samples=>{
 samples.sort((a,b)=>a-b)
 const mid=samples.length>=4?samples[samples.length>>1]:165
 return Math.min(1.42,Math.max(.9,1.12+(165-mid)/220))
 })
 return {kind,turn,score,exposure,x:(l.x+r.x)*next.width/2+.056*dy,y:(l.y+r.y)*next.height/2-.056*dx,w,angle:Math.atan2(dy,dx)}
 }).filter(p=>p.w>next.width*.04).sort((a,b)=>a.x-b.x)
 }catch(e){console.warn(e);poses=[]}
 img=next;filename=name;full=!poses.length
 $('status').textContent=name+' · '+(full?'Không nhận diện được vai':'AI nhận diện '+poses.length+' người')
 if(full)poses=[{manual:true,x:img.width/2,y:img.height/2,w:img.width*.38,angle:0}]
 $('person').replaceChildren(...poses.map((_,i)=>new Option(full?'Thủ công':'Người '+(i+1)+' từ trái',i)))
 $('person').selectedIndex=poses.indexOf(poses.reduce((a,b)=>a.score>=b.score?a:b))
 reset();$('save').disabled=false
}
$('openFile').onclick=()=>$('file').click()
$('file').onchange=async e=>{
 const f=e.target.files[0];if(!f)return
 $('openFile').disabled=true
 try{await load(URL.createObjectURL(f),f.name)}catch{$('status').textContent='Không đọc được ảnh';$('save').disabled=!img}
 finally{$('openFile').disabled=false;e.target.value=''}
}
// Coordinates and brush paths stay in original image pixels at every zoom level.
const profiles=[-1,1].map(side=>Array.from({length:1025},(_,i)=>profile(i/1024,side)))
// Cache the generated luminance relief. Mask out the pearl strands and dress edges.
const relief=$('relief')
await relief.decode()
const tile=document.createElement('canvas')
tile.width=800;tile.height=240
const surface=ctx(tile)
surface.drawImage(relief,0,0)
const raw=surface.getImageData(0,0,800,240)
for(let i=0;i<800*240;i++){
 const u=i%800,row=Math.floor(i/800)
 const boundary=Math.max(16, u<210?58-u*.11:0,u>398&&u<626?Math.min(112,106-(u-486)*.50):0)
 const f=Math.max(0,Math.min(1,(row-boundary)/18,(212-row)/28,u/70,(800-u)/70))
 raw.data[4*i]=128+(raw.data[4*i]-128)*f*f*(3-2*f)
}
surface.putImageData(raw,0,0)
await $('atlas').decode()
const names={front:'Chính diện',left:'Chếch trái',right:'Chếch phải',sideL:'Nghiêng trái',sideR:'Nghiêng phải'}
const tiles={ai:tile}
for(const [i,key] of ['front','left','sideL'].entries()){
 const canvas=document.createElement('canvas');canvas.width=800;canvas.height=240
 const a=ctx(canvas),atlas=$('atlas'),height=atlas.height/3
 a.drawImage(atlas,0,i*height,atlas.width,height,0,0,800,240)
 const pixels=a.getImageData(0,0,800,240)
 for(let j=0;j<192000;j++){
 const x=j%800,y=Math.floor(j/800)
 const edge=Math.min(1,x/95,(799-x)/95,y/55,(239-y)/50)
 pixels.data[4*j]=128+(pixels.data[4*j]-121)*1.65*edge*edge*(3-2*edge)
 }
 a.putImageData(pixels,0,0);tiles[key]=canvas
}
// Layers are generated once, then slider changes interpolate in memory.
const levels=new Map()
let field=new Float32Array(192000),cachedKey,cachedSoft
function layer(key,step){
 const id=key+step
 if(levels.has(id))return levels.get(id)
 const c=document.createElement('canvas');c.width=800;c.height=240
 const a=ctx(c);a.fillStyle='#808080';a.fillRect(0,0,800,240)
 a.filter='blur('+(step*step*.90625)+'px)'
 a.drawImage(tiles[key],0,0)
 const pixels=a.getImageData(0,0,800,240).data
 const result=new Float32Array(field.length)
 for(let i=0;i<result.length;i++)result[i]=(pixels[4*i]-128)/3.5
 levels.set(id,result)
 return result
}
function updateField(key){
 if(key===cachedKey&&cachedSoft===v.soft)return
 cachedKey=key;cachedSoft=v.soft
 const step=v.soft/25,n=Math.floor(step),a=layer(key,n),b=layer(key,Math.ceil(step))
 for(let i=0;i<field.length;i++)field[i]=a[i]+(b[i]-a[i])*(step-n)
}
for(let i=0;i<=4;i++)layer('ai',i)
$('styleMode').onchange=()=>{if(segment||mode==='single'){reset();$('move').click()}schedule()}
// Scan a small fixed-resolution sample from the original so preview and export
// use identical endpoint estimates, independent of zoom and brush strokes.
const sampler=document.createElement('canvas')
sampler.width=256;sampler.height=48
let spanKey,spanImg,spanResult
function visibleSpans(angle,shift,length,height){
 const key=[x,y,w,v.offset,angle,shift,length,height,v.bend].join()
 if(spanImg===img&&spanKey===key)return spanResult
 spanImg=img;spanKey=key
 const a=ctx(sampler)
 a.resetTransform();a.clearRect(0,0,256,48)
 a.translate(128,24);a.scale(120/length,120/height)
 a.rotate(-angle);a.translate(-x,-y-w*v.offset/100)
 a.drawImage(img,0,0)
 const pixels=a.getImageData(0,0,256,48).data
 spanResult=[-1,1].map(side=>{
 let blocked=0
 for(let n=8;n<=40;n++){
 const t=n/40,u=shift+side*t*(1-side*shift)
 const col=Math.round(128+120*u)
 const row=Math.round(24+120*(.09-.065*t-v.bend*.01*t*t))
 let clear=0
 for(let i=-5;i<=5;i++){
 const k=((row+i)*256+col)*4,r=pixels[k],g=pixels[k+1],b=pixels[k+2]
 if(r-g>7&&r-b>23&&g>59&&g<238&&g>=b-3)clear++
 }
 blocked=clear<5?blocked+1:0
 if(blocked>=3)return Math.max(.46,t-.035)
 }
 return 1
 })
 return spanResult
}
function shade(out,view){
 const choice=$('styleMode').value
 const compact=choice==='compact'
 const natural=compact||choice==='natural'
 const adapt=natural&&Math.abs(base.turn||0)<1.65
 const turn=Math.max(-1,Math.min(1,(base.turn||0)*.46))
 const chosen=adapt?'ai':(choice==='auto'||natural)?base.kind||'front':choice
 const ai=chosen!=='classic'
 const flip=chosen==='right'||chosen==='sideR'
 const key=flip?(chosen==='right'?'left':'sideL'):chosen
 if(ai)updateField(key)
 const title=base.manual?'V6 · Thủ công':'V6 · '+names[base.kind||'front']
 if($('styleMode').options[0].textContent!==title)$('styleMode').options[0].textContent=title
 if(segment)return shadeSegment(out,view)
 if(base.manual&&!placed)return out
 const {s}=view,W=w*s,cx=(x-view.x)*s,cy=(y-view.y)*s+v.offset*W/100
 const angle=base.angle*(compact&&Math.abs(base.angle)<.24 ? .57:1)+v.angle*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle)
 const length=W*(compact ? .355:.45)*v.width/100,h=W*v.height/100*(compact ? .87:1)
 const {data,width,height}=out
 const shift=adapt?turn*(compact ? .26:.34):0
 const limits=compact?visibleSpans(angle,shift,length/s,h/s):[1,1]
 const spanLeft=limits[0]*v.spanL/100,spanRight=limits[1]*v.spanR/100
 const reach=length*Math.max(1,spanLeft*(1+shift)-shift,spanRight*(1-shift)+shift)
 const extentX=reach*Math.abs(cos)+h*.42*Math.abs(sin)+2
 const extentY=reach*Math.abs(sin)+h*.42*Math.abs(cos)+2
 const mask=strokes.length?paintMask(width,height,view):null
 for(let j=Math.max(0,Math.floor(cy-extentY));j<Math.min(height,cy+extentY);j++){
 for(let i=Math.max(0,Math.floor(cx-extentX));i<Math.min(width,cx+extentX);i++){
 const dx=i-cx,dy=j-cy,along=(dx*cos+dy*sin)/length
 const side=along<shift?-1:1,t=Math.abs(along-shift)/((1-side*shift)*(side<0?spanLeft:spanRight))
 if(t>=1)continue
 const vertical=(dy*cos-dx*sin)/h+v.bend*.01*t*t-(adapt ? .094-(compact ? .012:.046)*turn*along : 0)
 if(ai&&(vertical<-.19||vertical>.21))continue
 const k=4*(j*width+i),r=data[k],g=data[k+1],b=data[k+2]
 const skin=Math.max(0,Math.min(1,(r-b-4)/26,(r-g)/9,(g-40)/65,(255-g)/25))
 if(!skin)continue
 const strength=skin*v.amount/100*(1-(mask?.[k+3]||0)/255)
 if(ai){
 const u=key==='ai'?371.5+side*t*(side<0?371:427):399.5+side*t*399*(flip?-1:1)-(key==='left'?87:0)*(1-t*t),row=key==='ai'?144+vertical*790:137+(vertical-.085)*875
 if(row<0||row>=239)continue
 const l=Math.floor(u),m=Math.floor(row),p=m*800+l,fx=u-l,fy=row-m
 const value=(field[p]*(1-fx)+field[p+1]*fx)*(1-fy)+(field[p+800]*(1-fx)+field[p+801]*fx)*fy
 const protect=adapt?Math.max(0,Math.min(1,(g-48)/46,(g-b+5)/19,(250-g)/32)):1
 const gain=adapt?(value>0 ? .94 : 1.05)*(1-.17*side*turn)*(base.exposure?.[+(side>0)]??1):1
 const taper=compact?Math.min(1,(1-t)/.53):1
 const rolloff=taper*taper*(3-2*taper)
 const naturalGain=compact?(value>0 ? .68:.77)*(1-.19*Math.abs(turn))*rolloff:1
 const delta=value*naturalGain*strength*protect*gain*(1+v.balance*.01*side*t)*(key==='ai'?1:1.22)*Math.min(1,Math.max(0,(r-b-20)/22))*(value>0?v.light:v.dark)/54
 for(let n=k;n<k+3;n++)data[n]+=delta*(.52+.48*data[n]/190)
 continue
 }
 const {ridge,weight,thickness}=profiles[side<0?0:1][Math.round(t*1024)]
 const z=(vertical-ridge)/thickness
 // Small depression between the medial heads, independent of shaft lighting.
 const hollow=t<.21 ? Math.exp(-((t/.089)**2)-((vertical+.026)/.036)**2) : 0
 const diff=strength*(weight*lighting(z,t,side,v.soft,v.light,v.dark)-v.dark*.24*hollow)
 for(let n=k;n<k+3;n++)data[n]+=diff*(.52+.48*data[n]/190) }}
 return out
}
let outPreview
function render(){
 if(!outPreview||outPreview.width!==source.width||outPreview.height!==source.height)outPreview=new ImageData(source.width,source.height)
 const out=outPreview;out.data.set(source.data)
 ctx(right).putImageData(shade(out,view),0,0)
}
let cachedMask,maskKey
function paintMask(width,height,{x,y,s}){
 const key=[width,height,x,y,s,strokes.length,strokes.at(-1).points.length].join()
 if(maskKey===key)return cachedMask
 const c=document.createElement('canvas');c.width=width;c.height=height
 const a=ctx(c);a.setTransform(s,0,0,s,-x*s,-y*s)
 for(const stroke of strokes){
 a.globalCompositeOperation=stroke.mode==='erase'?'source-over':'destination-out'
 for(const [u,v] of stroke.points){
 const r=stroke.r,g=a.createRadialGradient(u,v,0,u,v,r)
 g.addColorStop(.6,'black');g.addColorStop(1,'transparent');a.fillStyle=g;a.fillRect(u-r,v-r,2*r,2*r)
 }}
 maskKey=key
 return cachedMask=a.getImageData(0,0,width,height).data
}
// The visible bone is bounded by the user's stroke. Sample only the near
// half of the photographic relief, with zero opacity at both endpoints.
function shadeSegment(out,view){
 updateField('ai')
 const {s}=view,{data,width,height}=out
 const cx=(x-view.x)*s,cy=(y-view.y)*s+v.offset*w*s/100
 const theta=segment.angle+v.angle*Math.PI/180,c=Math.cos(theta),sn=Math.sin(theta)
 const len=segment.length*s*v.width/100,thick=len*.56*v.height/100
 const radius=len*.5+thick*.62
 const mask=strokes.length?paintMask(width,height,view):null
 for(let j=Math.max(0,Math.floor(cy-radius));j<Math.min(height,cy+radius);j++){
 for(let i=Math.max(0,Math.floor(cx-radius));i<Math.min(width,cx+radius);i++){
 const dx=i-cx,dy=j-cy,t=.5+(dx*c+dy*sn)/len
 if(t<=0||t>=1)continue
 const d=(dy*c-dx*sn)*segment.sign/thick
 const u=60+300*t,row=92+49*t+215*d+v.bend*1.6*4*t*(1-t)
 if(row<1||row>=239)continue
 const k=4*(j*width+i),r=data[k],g=data[k+1],b=data[k+2]
 const skin=Math.max(0,Math.min(1,(r-b-19)/31,(r-g-4)/15,(g-60)/65,(245-g)/40))
 if(!skin)continue
 const p=Math.floor(row)*800+Math.floor(u),fx=u%1,fy=row%1
 const light=(field[p]*(1-fx)+field[p+1]*fx)*(1-fy)+(field[p+800]*(1-fx)+field[p+801]*fx)*fy
 const fade=Math.min(1,t*3,(1-t)*3)
 const delta=light*skin*fade*fade*(3-2*fade)*v.amount/100*(light>0?v.light:v.dark)/85*(1-(mask?.[k+3]||0)/255)
 for(let n=k;n<k+3;n++)data[n]+=delta*(.52+.48*data[n]/190)
 }}
 return out
}
for(const id of ['single','move','erase','restore'])$(id).onclick=()=>{
 for(const k of ['spanL','spanR','balance'])$(k).parentElement.hidden=id==='single'||!!segment
 $(mode).classList.remove('on');mode=id;$(mode).classList.add('on');$('hint').textContent=id==='single'?instruction:id==='move'?'Kéo để di chuyển. Nhấp đúp để đặt tâm.':'Kéo cọ trên vùng cần chỉnh.'
 right.style.cursor=id==='move'?'move':'crosshair'
}
$('undo').onclick=()=>{maskKey=null;strokes.pop();schedule()}
function point(e){
 const r=right.getBoundingClientRect()
 return [view.x+(e.clientX-r.left)*right.width/r.width/view.s,view.y+(e.clientY-r.top)*right.height/r.height/view.s]
}
right.ondblclick=e=>{if(view&&mode==='move'){placed=true;[x,y]=point(e);y-=w*v.offset/100;schedule()}}
right.onpointerdown=e=>{
 if(!source)return
 maskKey=null
 right.setPointerCapture(e.pointerId)
 const [u,t]=point(e);drag={u,t,x,y}
 if(mode==='erase'||mode==='restore')strokes.push({mode,r:w*v.size/200,points:[[u,t]]})
 schedule()
}
right.onpointermove=e=>{
 if(!drag)return
 const [u,t]=point(e)
 if(mode==='single'){
 const length=Math.hypot(t-drag.t,u-drag.u)
 if(length<8/view.s)return
 segment={length,angle:Math.atan2(t-drag.t,u-drag.u),sign:u>=drag.u?1:-1}
 x=(drag.u+u)/2;y=(drag.t+t)/2;w=length*2.4;placed=true
 }else if(mode==='move'){placed=true;x=drag.x+u-drag.u;y=drag.y+t-drag.t}
 else{
 const {points,r}=strokes.at(-1),[a,b]=points.at(-1),count=Math.ceil(Math.hypot(u-a,t-b)/(r*.4))
 for(let i=1;i<=count;i++)points.push([a+(u-a)*i/count,b+(t-b)*i/count])
 }
 schedule()
}
right.onlostpointercapture=()=>{
 if(drag&&mode==='single'&&segment)$('hint').textContent='Kéo lại để đổi chiều dài. Chọn Di chuyển để dịch cả đoạn. Đặt lại tất cả để bỏ đoạn này.'
 drag=null
}
$('save').onclick=()=>{
 const c=document.createElement('canvas');c.width=img.width;c.height=img.height
 const a=ctx(c);a.drawImage(img,0,0)
 const r=w*(1.7+Math.abs(v.offset)/100),l=Math.max(0,Math.floor(x-r)),t=Math.max(0,Math.floor(y-r))
 const out=a.getImageData(l,t,Math.min(c.width-l,Math.ceil(2*r)),Math.min(c.height-t,Math.ceil(2*r)))
 a.putImageData(shade(out,{x:l,y:t,s:1}),l,t)
 const link=document.createElement('a');link.download=filename.replace(/\.[^.]+$/,'')+'-quai-xanh.jpg'
 c.toBlob(blob=>{link.href=URL.createObjectURL(blob);link.click();setTimeout(()=>URL.revokeObjectURL(link.href),60000)},'image/jpeg',.97)
}
load('./local/sample.jpg','DSC_6930.JPG').catch(()=>$('status').textContent='Mở ảnh để bắt đầu')


