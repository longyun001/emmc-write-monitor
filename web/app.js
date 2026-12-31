'use strict'
const el=id=>document.getElementById(id), H=3600,D=86400, shift=8*H
const iso=t=>new Date((t+shift)*1000).toISOString().slice(0,16).replace('T',' ')
const floor=(t,s)=>Math.floor((t+shift)/s)*s-shift
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
const pretty=n=>n==null?'—':n.toLocaleString('en-US',{maximumFractionDigits:3})
const amount=n=>n===null?'—':n>=1e9?pretty(n/1e9)+' GB':n>=1e6?pretty(n/1e6)+' MB':pretty(n/1e3)+' KB'
const live=location.protocol==='http:'&&location.hostname==='127.0.0.1'&&location.pathname==='/'
let state,channel,range=7,page=0,rank=false,limit=10,api=null,imported=false
try{limit=Number(localStorage.limit)||10;document.body.classList.toggle('dark',localStorage.dark==='true')}catch{}
const notify=s=>{el('notice').textContent=s;el('notice').hidden=!s}
function demo(){
 const end=floor(Date.now()/1000,H), data={mmcblk0:[],mmcblk0p2:[],mmcblk0p3:[]}
 for(let i=719;i>=0;i--){
  const t=end-i*H,h=(t/H+7)%24
  if(i===65||i===66)continue
  const w=Math.round(1e6*(48+18*Math.cos(i*.4)+65*(1+Math.cos(i*.7))+(h===3?500:0)+(i===37?2700:0))*(1.25+.48*Math.sin(i/22)))
  Object.keys(data).forEach((k,j)=>data[k].push([t-H,t,Math.round(w*[1,.22,.73][j]),H]))
 }
 return {data,end,kind:'模拟演示',health:{model:'Demo MMC',source:'模拟寄存器',at:end,a:3,b:4,eol:1}}
}
function num(v){
 if(v==null||String(v).trim()===''||!Number.isFinite(+v)||+v<0)throw Error('数字字段异常')
 return +v
}
function fromRows(rows,kind,health){
 const data={},last={}
 let end=0
 for(const [stamp,id,status,seconds,,bytes] of rows){
  const t=Date.parse(stamp)/1000
  if(!/^mmcblk\d+(p\d+)?$/.test(id)||!Number.isFinite(t)||t<=0||t<=last[id])throw Error('设备名或采样时间异常')
  data[id]??=[]
  if(status==='sample'){
   const s=num(seconds)
   if(!s||s>D*2||t-s<last[id]-.1)throw Error('采样区间异常')
   data[id].push([t-s,t,num(bytes),s])
  }else if(!['baseline','counter_reset','gap'].includes(status))throw Error('无法识别采样状态')
  last[id]=t
  end=Math.max(end,t)
 }
 if(!end)throw Error('暂无采样数据')
 return {data,end,kind,health}
}
function daily(days,health){
 const data={'整盘':[],'系统分区':[],'根分区':[]}
 let end=0,hourly=true
 for(const d of [...days].sort((a,b)=>String(a.date).localeCompare(String(b.date)))){
  const start=Date.parse(d.date+'T00:00:00+08:00')/1000
  const length=num(d.expected),covered=num(d.covered)
  if(!Number.isFinite(start)||start<end||length>D||covered>length+1)throw Error('日期或覆盖字段异常')
  end=start+length
  if(!covered)continue
  const fine=Array.isArray(d.hours)&&d.hours.length===24
  hourly=hourly&&fine
  const items=fine?d.hours:[[covered,d.w,d.z,d.r]]
  items.forEach(([s,...values],j)=>{
   if(!num(s))return
   const a=start+j*H,b=fine?Math.min(end,a+H):end
   if(b<=a||s>b-a+1)throw Error('覆盖时长异常')
   Object.keys(data).forEach((k,i)=>data[k].push([a,b,num(values[i]),+s]))
  })
 }
 if(!end||!data['整盘'].length)throw Error('未找到有效日报')
 return {data,end,kind:'Z4S 快照',health,daily:!hourly}
}
function parseFile(text){
 text=text.replace(/^\uFEFF/,'').trim()
 if(text.startsWith('{')){
  const {details}=JSON.parse(text)
  return daily(details.days,details.health)
 }
 const [head,...rows]=text.split(/\r?\n/).filter(Boolean).map(l=>l.split(',').map(x=>x.trim().replace(/^"|"$/g,'')))
 if(head[0]==='日期'&&head[3]==='已记录写入字节')return daily(rows.map(([date,covered,expected,w,z,r])=>({date,covered,expected,w,z,r})))
 if(head[0]==='timestamp_utc'&&head[5]==='write_bytes')return fromRows(rows,'CSV 导入')
 if(head[0]==='timestamp'&&head[4]==='emmc_write_bytes'){
  const channels=['mmcblk0','mmcblk0p3','mmcblk0p2']
  return fromRows(rows.flatMap(r=>channels.map((k,i)=>[r[0],k,r[1]==='sample'&&+r[2]>900?'gap':r[1],r[2],0,r[4+i]])),'旧版 CSV')
 }
 throw Error('请选择监控程序生成的 CSV 或 Z4S 导出的 CSV、JSON')
}
function buckets(){
 const step=range===1?H:D,count=range===1?24:range
 const start=floor(state.end-.001,step)-(count-1)*step
 const list=Array.from({length:count},(_,i)=>({t:start+i*step,s:0,w:0,expected:Math.min(step,state.end-start-i*step)}))
 for(const [a,b,w,s] of state.data[channel]){
  if(b<=start)continue
  for(let k=Math.max(0,Math.floor((a-start)/step));k<count&&list[k].t<b;k++){
   const r=list[k],ratio=(Math.min(b,r.t+step)-Math.max(a,r.t))/(b-a)
   r.s+=s*ratio;r.w+=w*ratio
  }
 }
 return list.map(r=>({...r,label:iso(r.t).slice(0,range===1?16:10),full:r.s>=step-.001,pct:Math.min(100,100*r.s/r.expected)}))
}
const status=r=>!r.s?'缺测':r.pct<99.999?'部分覆盖':r.full?'完整':'未结束'
function draw(){
 if(!state)return
 const list=buckets(),seen=list.filter(x=>x.s),sum=seen.reduce((a,b)=>a+b.w,0),sec=seen.reduce((a,b)=>a+b.s,0)
 const peak=[...seen].sort((a,b)=>b.w-a.w)[0],complete=seen.filter(r=>r.full)
 const avg=complete.length?complete.reduce((a,b)=>a+b.w,0)/complete.length:null
 const latest=list.at(-1),unit=range===1?'小时':'日'
 const cards=[
  ['区间写入',sec?amount(sum):'—',seen.length+' 个时段有记录'],
  [range===1?'完整小时均值':'完整日均值',amount(avg),complete.length+' 个完整'+unit+'参与'],
  ['峰值写入',peak?amount(peak.w):'—',peak?.label||'暂无记录'],
  [range===1?'最近一小时段':'最近一天',latest.s?amount(latest.w):'—',status(latest)+' · '+latest.label.slice(5)]
 ]
 el('stats').innerHTML=cards.map(([title,num,desc])=>'<div class="stat"><div class="label">'+title+'</div><strong>'+num.replace(' ','<span>')+(num.includes(' ')?'</span>':'')+'</strong><div class="muted">'+desc+'</div></div>').join('')
 el('mode').textContent=state.kind
 el('mode').className=state.kind==='实时采样'?'':'warn'
 el('stamp').textContent='数据截至 '+iso(state.end)+'（UTC+8）'+(state.kind==='模拟演示'?' · 未连接设备':'')
 el('coverage').textContent='采样覆盖 '+Math.min(100,100*sec/list.reduce((a,b)=>a+b.expected,0)).toFixed(1)+'%'
 el('tabs').innerHTML=[1,7,30].filter(x=>x!==1||!state.daily).map(x=>'<button data-n="'+x+'" class="'+(range===x?'on':'')+'">'+(x===1?'24 小时':x+' 天')+'</button>').join('')
 el('info').textContent=(range===1?'按整点划分的 24 个小时段':'按自然日统计')+' · 缺测不计为零 · 跨界按时长分摊'+(range!==1&&seen.some(x=>x.w>=limit*1e9)?' · 已触发单日阈值':'')
 chart(list);showHealth();table(list)
}
function chart(list){
 const plot=el('plot'), width=plot.clientWidth,height=plot.clientHeight,ph=height-41,step=(width-49)/list.length
 const highest=Math.max(...list.map(r=>r.w)),scale=highest>=1e9?1e9:highest>=1e6?1e6:1e3
 el('chartUnit').textContent=scale===1e9?'GB':scale===1e6?'MB':'KB'
 const max=Math.max(1,highest/scale)
 const base=10**Math.floor(Math.log10(max)),top=Math.ceil(max/base*2)*base/2
 let svg='<svg role="img" aria-label="各时段写入量，详情见下表"><defs><linearGradient id="mint" x2="0" y2="1"><stop stop-color="#13ac99"/><stop offset="1" stop-color="#77ddc5"/></linearGradient></defs>'
 for(let i=0;i<5;i++){
  const y=12+ph*i/4
  svg+='<path stroke="var(--line)" stroke-dasharray="3 4" d="M40 '+y+'H'+width+'"/><text x="35" y="'+(y+4)+'" text-anchor="end">'+Number((top*(4-i)/4).toPrecision(3))+'</text>'
 }
 list.forEach((r,i)=>{
  const x=43+step*i,h=r.s?Math.max(2,ph*r.w/scale/top):3,bw=Math.min(42,step*.69)
  const label=range===1?r.label.slice(11,13)+'时':r.label.slice(5).replace('-','/')
  svg+='<g data-i="'+i+'" tabindex="0"><rect fill="transparent" x="'+x+'" y="0" width="'+step+'" height="'+height+'"/><rect class="bar" x="'+(x+(step-bw)/2)+'" y="'+(ph+12-h)+'" width="'+bw+'" height="'+h+'" rx="'+Math.min(5,bw*.22)+'" fill="'+(!r.s?'var(--line)':range!==1&&r.w>=limit*1e9?'#e9a052':'url(#mint)')+'"/>'
  if(i%Math.ceil(44/step)===0)svg+='<text x="'+(x+step/2)+'" y="'+(height-6)+'" text-anchor="middle">'+label+'</text>'
  svg+='</g>'
 })
 plot.innerHTML=svg+'</svg>'
 const tip=el('tip')
 plot.querySelectorAll('g').forEach((g,i)=>{
  const r=list[i]
  const show=()=>{tip.textContent=r.label+' · '+(r.s?amount(r.w):'缺测')+' · '+r.pct.toFixed(1)+'%';tip.style.display='block';tip.style.left=Math.max(5,Math.min(width-tip.offsetWidth+10,43+i*step-tip.offsetWidth/2))+'px';tip.style.top='60px'}
  g.onpointerenter=g.onfocus=show
  g.onpointerleave=g.onblur=()=>tip.style.display='none'
 })
 tip.style.display='none'
}
function showHealth(){
 const h=state.health||{},code=v=>Number.isInteger(v)&&v>0&&v<=11
 let html='<div class="model"><b>'+esc(h.model||'未提供健康数据')+'</b><div class="muted">'+esc(h.source||'可导入 Z4S JSON 快照')+(h.at&&Number.isFinite(+h.at)&&+h.at>0&&+h.at<253402300800?' · '+iso(+h.at):'')+'</div></div>'
 for(const [label,v] of [['A',h.a],['B',h.b]]){
  const valid=code(v),high=valid&&v>=9
  html+='<div class="level"><div class="flex"><span>已用寿命 '+label+(valid?' · 0x'+v.toString(16).padStart(2,'0').toUpperCase():'')+'</span><b>'+(valid?(v===11?'超出标称':(v-1)*10+'–'+v*10+'%'):'未知')+'</b></div><div class="segs">'+Array.from({length:10},(_,i)=>'<span class="'+(valid&&i<v?high?'hot':'fill':'')+'"></span>').join('')+'</div></div>'
 }
 html+='<div class="flex">备用块状态 <span class="pill '+(h.eol===1?'':'warn')+'">'+(['未知','正常','预警','紧急'][Number(h.eol)]||'未知')+'</span></div>'
 html+='<div class="foot">'+(h.source==='sysfs'?'sysfs 可能保留较早的读数。':'')+([h.a,h.b].some(x=>code(x)&&x>=9)||[2,3].includes(h.eol)?'请优先核对备份与恢复方案。':'')+'寿命档位是估计区间，无法预测失效日期。</div>'
 el('health').innerHTML=html
}
function table(list){
 list=[...list].reverse()
 if(rank)list.sort((a,b)=>(b.s?b.w:-1)-(a.s?a.w:-1))
 el('rows').innerHTML=list.slice(page*7,page*7+7).map(r=>'<tr><td>'+r.label+'</td><td>'+(r.s?amount(r.w):'—')+'</td><td>'+(r.s?pretty(r.w/r.s/1000)+' KB/s':'—')+'</td><td>'+r.pct.toFixed(1)+'%</td><td><span class="pill '+(!r.full?'warn':'')+'">'+status(r)+'</span></td></tr>').join('')
 el('page').textContent='第 '+(page+1)+' / '+Math.ceil(list.length/7)+' 页'
 el('prev').disabled=page===0;el('next').disabled=(page+1)*7>=list.length
}
function set(data){
 state=data
 if(!Object.hasOwn(data.data,channel))channel=Object.keys(data.data)[0]
 el('device').replaceChildren(...Object.keys(data.data).map(k=>new Option(k,k)))
 el('device').value=channel
 if(data.daily&&range===1)range=7
 draw()
}
el('device').onchange=e=>{channel=e.target.value;page=0;draw()}
el('tabs').onclick=e=>{if(e.target.dataset.n){range=+e.target.dataset.n;page=0;draw()}}
el('prev').onclick=()=>{page--;draw()}
el('next').onclick=()=>{page++;draw()}
el('order').onclick=e=>{rank=!rank;page=0;e.target.textContent=rank?'按时间排序 ↓':'按写入量排序 ↓';draw()}
el('export').onclick=()=>{
 const a=document.createElement('a')
 a.href=URL.createObjectURL(new Blob(['\uFEFF时段UTC+8,覆盖秒数,写入字节,状态\r\n'+buckets().map(r=>[r.label,Math.round(r.s),r.s?Math.round(r.w):'',status(r)].join(',')).join('\r\n')],{type:'text/csv'}))
 a.download='emmc-'+channel+'-'+range+'d.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500)
}
el('import').onclick=()=>el('file').click()
el('file').onchange=async e=>{
 try{
  const file=e.target.files[0];if(!file)return
  if(file.size>32*1024*1024)throw Error('文件请控制在 32 MB 内')
  const data=parseFile(await file.text())
  page=0;imported=true;set(data);notify('已导入本地文件，仅在当前页面分析。'+(live?'后台采样状态保持不变。':''))
 }catch(err){notify('导入失败 · '+err.message)}
 e.target.value=''
}
function modal(title,html){el('title').textContent=title;el('body').innerHTML=html;el('modal').showModal()}
el('close').onclick=()=>el('modal').close()
el('about').onclick=()=>modal('如何理解这些数据','<p>寿命 A / B 是设备报告的两组磨损估计。每格代表 10% 的区间，填充到该档的上界。0x00 或未提供读数均显示未知。</p><p>PRE_EOL 描述备用块消耗状态，与寿命档位分别查看。分区共享整盘健康读数。</p><p>主机写入量包含系统和应用写入，不能据此推断 NAND 的实际擦写量。整盘已经包含分区写入，请勿重复相加。</p>')
el('settings').onclick=()=>{
 const connected=live&&api&&!imported
 modal('管理面板','<label>单日写入提示阈值（GB）<input id="limit" type="number" min=".001" step="any" value="'+limit+'"></label><p class="muted">达到阈值的日柱显示为橙色。此设置只保存在本浏览器。</p><label>外观<select id="theme"><option>浅色</option><option>深色</option></select></label>'+
 (connected?'<label>采样间隔（5–3600 秒）<input type="number" id="interval" min="5" max="3600" value="'+api.interval+'"></label><label>采集状态<select id="active"><option>运行</option><option>暂停</option></select></label><p>更改间隔或恢复采样会重新建立基线，保留已有历史。</p>':'<p>支持导入采样 CSV、Z4S 每日 CSV 或 JSON。实时控制仅在 Linux 采样服务页面可用。</p>')+'<button class="primary" id="save">保存设置</button><p id="error" role="alert"></p>')
 el('theme').selectedIndex=+document.body.classList.contains('dark')
 if(connected)el('active').selectedIndex=+!api.active
 el('save').onclick=async()=>{
  const v=el('limit').valueAsNumber
  try{
   if(!(v>=.001))throw Error('阈值必须至少为 0.001 GB')
   if(connected){
    const interval=el('interval').valueAsNumber
    if(!Number.isInteger(interval)||interval<5||interval>3600)throw Error('请输入 5 到 3600 之间的整数')
    const res=await fetch('/api',{method:'POST',headers:{'X-Panel-Key':api.token,'Content-Type':'application/json'},body:JSON.stringify({interval,active:!el('active').selectedIndex})})
    if(!res.ok)throw Error('采样配置未保存，请刷新页面')
    await refresh()
   }
   limit=v;document.body.classList.toggle('dark',!!el('theme').selectedIndex)
   try{localStorage.limit=v;localStorage.dark=!!el('theme').selectedIndex}catch{}
   el('modal').close();draw()
  }catch(err){el('error').textContent=err.message}
 }
}
let etag='',requestId=0
async function refresh(){
 const id=++requestId
 try{
  const headers=etag&&api?{'If-None-Match':etag,'X-Panel-Key':api.token}:{}
  const response=await fetch('/api',{cache:'no-store',headers})
  if(response.status===304)return
  const result=await response.json()
  if(imported||id!==requestId)return
  api=result
  if(!api.groups.length)throw Error('等待有效采样，请检查设备和输出目录')
  set(fromRows(api.groups.flat(),api.active?'实时采样':'已暂停',api.health))
  etag=response.headers.get('ETag')
  notify(api.error?'采样中断，请检查设备与输出目录后恢复。':'')
 }catch{if(!imported&&id===requestId){etag='';notify('未取得实时采样，请检查服务、设备和输出目录。');el('mode').textContent='连接中断'}}
}
el('home').onclick=()=>{page=0;channel=null;etag='';imported=false;notify('');if(live)refresh();else set(demo())}
window.onresize=()=>{if(state)chart(buckets())}
if(live){el('home').textContent='实时数据';refresh();setInterval(()=>{if(!document.hidden&&!imported)refresh()},5000)}
else set(demo())
