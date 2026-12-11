import * as THREE from './vendor/three.module.js';

const $=id=>document.getElementById(id);
const ui={stage:$('map-stage'),canvas:$('map-canvas'),labels:$('map-labels'),tooltip:$('map-tooltip'),status:$('map-status'),mode:$('mode-select'),sector:$('sector-select'),origin:$('origin-select'),destination:$('destination-select'),background:$('background-select'),count:$('arc-count'),countLabel:$('arc-count-label'),visibleCount:$('visible-count'),detail:$('flow-detail'),list:$('route-list'),routeCount:$('route-count'),matrix:$('matrix-grid'),matrixReadout:$('matrix-readout'),sectorBars:$('sector-bars'),focus:$('territory-focus')};
const short=['Alto Sertão','Médio Sertão','Baixo S. Francisco','Leste','Grande Aracaju','Agreste Central','Centro-Sul','Vale do Rio Real','Sul'];
const codes=['AS','MS','BF','LE','GA','AC','CS','VR','SU'];
const num=new Intl.NumberFormat('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
const percent=new Intl.NumberFormat('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
const fmt=v=>`R$ ${num.format(v)} mi`;
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
let data,territories,scene,camera,renderer,raycaster,landGroup,arcGroup,clock;
let arcs=[],particles=[],markers=[],territoryMeshes=[],territoryEdges=[],labelNodes=[],allFlows=[],visibleFlows=[];
let municipalityMeshes=[],municipalityEdges=[],municipalityBaseLines=[];
let selection=null,paused=false,azimuth=.18,polar=.8,radius=13.5,pointerStart=null,moved=false;
let liveTime=0,lastFrame=0,activeTab='flow';
let territoryHeights=Array(9).fill(0);
const pointer=new THREE.Vector2();
const pos=(lon,lat)=>new THREE.Vector3((lon+37.32)*4.05,0,-(lat+10.55)*4.05);
const point=i=>pos(...territories[i].center);
const pairKey=(i,j)=>`${i}-${j}`;

function components(i,j,k=null){
  const a=data.intermediate[i][j],b=data.finalDemand[i][j];
  if(k===null){return{intermediate:a.reduce((x,y)=>x+y,0),final:b.reduce((x,y)=>x+y,0)};}
  return{intermediate:a[k],final:b[k]};
}
function pair(i,j,k=null){
  const c=components(i,j,k===null?(ui.sector.value==='all'?null:Number(ui.sector.value)):k);
  return{origin:i,destination:j,...c,value:ui.mode.value==='intermediate'?c.intermediate:ui.mode.value==='final'?c.final:c.intermediate+c.final};
}
function validateFlows(flows,territoryData){
  if(!flows?.source?.sha256)throw new Error('Os dados dos fluxos precisam ser atualizados com a planilha do sistema inter-regional.');
  if(flows.regions?.length!==9||flows.sectors?.length!==38||territoryData.length!==9||flows.regions.some((r,i)=>r!==territoryData[i].name))throw new Error('A classificação dos territórios ou setores está inconsistente.');
  for(const block of [flows.intermediate,flows.finalDemand]){
    if(!Array.isArray(block)||block.length!==9||block.some(origem=>!Array.isArray(origem)||origem.length!==9||origem.some(destino=>!Array.isArray(destino)||destino.length!==38||destino.some(v=>!Number.isFinite(v)))))throw new Error('Os dados de fluxo estão incompletos ou contêm valores inválidos.');
  }
}
function matches(i,j){return(ui.origin.value==='all'||Number(ui.origin.value)===i)&&(ui.destination.value==='all'||Number(ui.destination.value)===j);}

function fillControls(){
  data.sectors.forEach((s,i)=>ui.sector.add(new Option(s,String(i))));
  data.regions.forEach((r,i)=>{ui.origin.add(new Option(r,String(i)));ui.destination.add(new Option(r,String(i)));});
}
function activateTab(name){
  activeTab=name;
  for(const n of ['flow','matrix','sectors']){
    const on=n===name;$(`tab-${n}`).setAttribute('aria-selected',String(on));$(`panel-${n}`).hidden=!on;
  }
}
function selectPair(i,j,tab='flow'){
  selection={origin:i,destination:j};
  activateTab(tab);renderData();
}
function renderData(){
  allFlows=[];let internal=0;
  for(let i=0;i<9;i++)for(let j=0;j<9;j++){
    if(!matches(i,j))continue;
    const f=pair(i,j);
    if(i===j)internal+=Math.abs(f.value);
    else if(f.value!==0)allFlows.push(f);
  }
  allFlows.sort((a,b)=>Math.abs(b.value)-Math.abs(a.value));
  // Cover as many origins as the chosen limit permits, then fill with the largest flows.
  const limit=Number(ui.count.value),origins=new Set(),covered=[];
  for(const flow of allFlows){
    if(!origins.has(flow.origin)){origins.add(flow.origin);covered.push(flow);}
  }
  const chosen=new Set(covered.slice(0,limit).map(f=>pairKey(f.origin,f.destination)));
  for(const flow of allFlows){
    if(chosen.size>=limit)break;
    chosen.add(pairKey(flow.origin,flow.destination));
  }
  visibleFlows=allFlows.filter(f=>chosen.has(pairKey(f.origin,f.destination)));
  if(selection && selection.origin!==selection.destination){
    const selected=allFlows.find(f=>pairKey(f.origin,f.destination)===pairKey(selection.origin,selection.destination));
    if(selected&&!visibleFlows.some(f=>pairKey(f.origin,f.destination)===pairKey(selected.origin,selected.destination)))visibleFlows.push(selected);
  }
  if(!selection||!matches(selection.origin,selection.destination)){
    selection=allFlows.length?{origin:allFlows[0].origin,destination:allFlows[0].destination}:null;
  }
  const cross=allFlows.reduce((sum,f)=>sum+Math.abs(f.value),0);
  ui.countLabel.textContent=ui.count.value;
  ui.visibleCount.textContent=`${visibleFlows.length} arcos · ${allFlows.length} ligações no filtro`;
  ui.routeCount.textContent=`${allFlows.length} ligações`;
  renderDetail(cross,internal);renderRanking();renderMatrix();renderSectors();
  if(scene){updateTerritoryView();buildArcs();applyFocus();}
}
function renderDetail(cross,internal){
  if(!selection){ui.detail.innerHTML='<p class="empty-copy">Nenhuma ligação externa para estes filtros. Altere a origem ou o destino para continuar.</p>';return;}
  const f=pair(selection.origin,selection.destination),inside=selection.origin===selection.destination;
  const denominator=inside?internal:cross,share=denominator?Math.abs(f.value)/denominator*100:0;
  ui.detail.innerHTML=`<span class="detail-eyebrow">${inside?'FLUXO INTERNO':'FLUXO DIRIGIDO'} · 2018</span><div class="selected-pair">${esc(data.regions[f.origin])} <span>${inside?'↻':'→'}</span> ${inside?'mesmo recorte':esc(data.regions[f.destination])}</div><div class="big-value">${num.format(f.value)}</div><div class="unit-caption">R$ milhões, conforme a planilha</div><div class="share-line"><i style="width:${clamp(share,0,100)}%"></i></div><div class="share-caption"><span>Participação em valor absoluto ${inside?'nos fluxos internos':'entre recortes'}</span><strong>${percent.format(share)}%</strong></div><div class="components"><div><span>Consumo intermediário</span><strong>${num.format(f.intermediate)}</strong></div><div><span>Demanda final</span><strong>${num.format(f.final)}</strong></div></div>`;
}
function renderRanking(){
  ui.list.replaceChildren();
  allFlows.slice(0,6).forEach((f,n)=>{
    const li=document.createElement('li'),b=document.createElement('button');b.type='button';
    b.className=selection&&pairKey(f.origin,f.destination)===pairKey(selection.origin,selection.destination)?'selected':'';
    b.setAttribute('aria-label',`${data.regions[f.origin]} para ${data.regions[f.destination]}: ${fmt(f.value)}`);
    b.innerHTML=`<span>${String(n+1).padStart(2,'0')}</span><span class="route-text"><b>${esc(short[f.origin])} → ${esc(short[f.destination])}</b><small>${fmt(f.value)}</small></span><span aria-hidden="true">↗</span>`;
    b.addEventListener('click',()=>selectPair(f.origin,f.destination));li.appendChild(b);ui.list.appendChild(li);
  });
}
function renderMatrix(){
  ui.matrix.replaceChildren();
  const add=(text,className,title)=>{const d=document.createElement('div');d.className=className;d.textContent=text;if(title)d.title=title;ui.matrix.appendChild(d);};
  add('O/D','matrix-corner');for(let j=0;j<9;j++)add(codes[j],'matrix-head',data.regions[j]);
  const values=Array.from({length:9},(_,i)=>Array.from({length:9},(_,j)=>pair(i,j).value));
  const max=Math.max(...values.flat().map(Math.abs),1);
  for(let i=0;i<9;i++){
    add(codes[i],'matrix-side',data.regions[i]);
    for(let j=0;j<9;j++){
      const v=values[i][j],level=Math.log1p(Math.abs(v))/Math.log1p(max);
      const b=document.createElement('button');b.type='button';b.className='matrix-cell'+(i===j?' internal':'')+(selection&&selection.origin===i&&selection.destination===j?' selected':'');
      b.style.background=v<0?`hsl(3 70% ${18+level*42}%)`:`hsl(${174-level*15} 55% ${13+level*48}%)`;
      b.style.opacity=matches(i,j)?1:.32;
      b.title=`${data.regions[i]} → ${data.regions[j]}: ${fmt(v)}${i===j?' (interno)':''}`;
      b.setAttribute('aria-label',b.title);b.addEventListener('click',()=>selectPair(i,j,'matrix'));
      ui.matrix.appendChild(b);
    }
  }
  if(selection){const f=pair(selection.origin,selection.destination);ui.matrixReadout.innerHTML=`${esc(data.regions[f.origin])} → ${esc(data.regions[f.destination])}<strong>${fmt(f.value)}</strong><small>${f.origin===f.destination?'Fluxo interno — não aparece como arco.':'Clique em Fluxo para ver a composição.'}</small>`;}
  else ui.matrixReadout.textContent='Selecione uma célula para consultar o valor.';
}
function renderSectors(){
  ui.sectorBars.replaceChildren();if(!selection){ui.sectorBars.innerHTML='<p class="empty-copy">Selecione um par de recortes.</p>';return;}
  const a=Array.from({length:38},(_,k)=>({k,name:data.sectors[k],...pair(selection.origin,selection.destination,k)})).filter(x=>x.value!==0).sort((x,y)=>Math.abs(y.value)-Math.abs(x.value));
  const max=a[0]?Math.abs(a[0].value):1;
  a.slice(0,12).forEach(x=>{const b=document.createElement('button');b.type='button';b.className='sector-bar';b.title=`Filtrar o setor ${x.name}`;b.innerHTML=`<span><b>${esc(x.name)}</b><small>${num.format(x.value)}</small></span><i style="width:${Math.max(2,Math.abs(x.value)/max*100)}%"></i>`;b.addEventListener('click',()=>{ui.sector.value=String(x.k);activateTab('flow');renderData();});ui.sectorBars.appendChild(b);});
}

function polyRings(g){return g.type==='Polygon'?g.coordinates:g.coordinates.flat();}
function polygons(g){return g.type==='Polygon'?[g.coordinates]:g.coordinates;}
function ringPath(ring,PathType){const path=new PathType();ring.forEach(([lon,lat],n)=>{const p=pos(lon,lat);n?path.lineTo(p.x,-p.z):path.moveTo(p.x,-p.z);});return path;}
function initScene(state,municipalities,territoryShapes){
  scene=new THREE.Scene();camera=new THREE.PerspectiveCamera(43,1,.1,100);updateCamera();raycaster=new THREE.Raycaster();clock=new THREE.Clock();
  renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,powerPreference:'high-performance'});renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));renderer.outputColorSpace=THREE.SRGBColorSpace;ui.canvas.appendChild(renderer.domElement);
  scene.add(new THREE.AmbientLight(0xffffff,1.35));const light=new THREE.DirectionalLight(0xffffff,2.1);light.position.set(-3,7,6);scene.add(light);const rim=new THREE.DirectionalLight(0x80a5c8,1.2);rim.position.set(5,3,-5);scene.add(rim);
  landGroup=new THREE.Group();scene.add(landGroup);
  const outline=state.features[0].geometry.coordinates[0],shape=new THREE.Shape();
  outline.forEach(([lon,lat],n)=>{const p=pos(lon,lat);n?shape.lineTo(p.x,-p.z):shape.moveTo(p.x,-p.z);});
  const geometry=new THREE.ExtrudeGeometry(shape,{depth:.23,bevelEnabled:true,bevelSegments:1,steps:1,bevelSize:.013,bevelThickness:.016});geometry.rotateX(-Math.PI/2);
  const land=new THREE.Mesh(geometry,[new THREE.MeshPhongMaterial({color:0x143c47,emissive:0x081e28,shininess:70}),new THREE.MeshPhongMaterial({color:0x123b49,shininess:50})]);land.position.y=.01;landGroup.add(land);
  for(const feature of territoryShapes.features){
    const territory=territories[feature.properties.index],color=new THREE.Color(territory.color);
    for(const polygon of polygons(feature.geometry)){
      const region=ringPath(polygon[0],THREE.Shape);
      for(const hole of polygon.slice(1))region.holes.push(ringPath(hole,THREE.Path));
      const regionGeometry=new THREE.ExtrudeGeometry(region,{depth:.055,bevelEnabled:false,steps:1});regionGeometry.rotateX(-Math.PI/2);
      const top=new THREE.MeshPhongMaterial({color,emissive:color.clone().multiplyScalar(.12),shininess:55,side:THREE.DoubleSide,transparent:true});
      const side=new THREE.MeshPhongMaterial({color:color.clone().multiplyScalar(.45),shininess:40,transparent:true});
      const mesh=new THREE.Mesh(regionGeometry,[top,side]);mesh.position.y=.243;mesh.userData={type:'territory',index:territory.index};landGroup.add(mesh);territoryMeshes.push(mesh);
      const border=polygon[0].map(([lon,lat])=>{const p=pos(lon,lat);p.y=.306;return p;});
      const edgeLine=new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(border),new THREE.LineBasicMaterial({color:color.clone().lerp(new THREE.Color(0xffffff),.35),transparent:true,opacity:.9}));landGroup.add(edgeLine);territoryEdges.push({line:edgeLine,index:territory.index});
    }
  }
  const edge=outline.map(([lon,lat])=>{const p=pos(lon,lat);p.y=.315;return p;});landGroup.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(edge),new THREE.LineBasicMaterial({color:0xd4fff0,transparent:true,opacity:.92})));
  const municipalityTerritory=new Map(territories.flatMap(t=>t.municipalities.map(m=>[String(m.code),t.index])));
  for(const feature of municipalities.features){
    const index=municipalityTerritory.get(String(feature.properties.codarea));
    if(index===undefined)throw new Error('Há município sem território de planejamento.');
    for(const polygon of polygons(feature.geometry)){
      const region=ringPath(polygon[0],THREE.Shape);
      for(const hole of polygon.slice(1))region.holes.push(ringPath(hole,THREE.Path));
      const geom=new THREE.ExtrudeGeometry(region,{depth:.055,bevelEnabled:false,steps:1});geom.rotateX(-Math.PI/2);
      const top=new THREE.MeshBasicMaterial({color:0xffae18,transparent:true});
      const side=new THREE.MeshBasicMaterial({color:0x9a2300,transparent:true});
      const mesh=new THREE.Mesh(geom,[top,side]);mesh.position.y=.243;mesh.userData={type:'territory',index};mesh.visible=false;landGroup.add(mesh);municipalityMeshes.push(mesh);
      for(const ring of polygon){
        const pts=ring.map(([lon,lat])=>{const p=pos(lon,lat);p.y=.309;return p;});
        const outline=new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color:0xe7fff8,transparent:true,opacity:.21}));landGroup.add(outline);municipalityBaseLines.push(outline);
        const border=new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color:0x682017,transparent:true,opacity:.8}));border.visible=false;landGroup.add(border);municipalityEdges.push({line:border,index});
      }
    }
  }
  makeMarkers();arcGroup=new THREE.Group();scene.add(arcGroup);updateTerritoryView();buildArcs();applyFocus();
  resize();new ResizeObserver(resize).observe(ui.canvas);bindPointer();ui.status.textContent='';animate();
}
function makeMarkers(){
  const outgoing=Array.from({length:9},(_,i)=>Array.from({length:9},(_,j)=>{const p=components(i,j);return p.intermediate+p.final;}).reduce((a,b)=>a+b,0));
  const max=Math.max(...outgoing);
  data.regions.forEach((name,i)=>{
    const p=point(i),size=.14+.10*Math.sqrt(outgoing[i]/max),g=new THREE.Group(),color=new THREE.Color(territories[i].color);g.position.set(p.x,0,p.z);landGroup.add(g);
    const beam=new THREE.Mesh(new THREE.CylinderGeometry(.014,.03,.63,8),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.5}));beam.position.y=.57;g.add(beam);
    const base=new THREE.Mesh(new THREE.TorusGeometry(size*1.3,.014,7,36),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.95}));base.rotation.x=-Math.PI/2;base.position.y=.31;g.add(base);
    const glow=new THREE.Mesh(new THREE.SphereGeometry(size*1.75,16,12),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.16,depthWrite:false}));glow.position.y=.93;g.add(glow);
    const shell=new THREE.Mesh(new THREE.SphereGeometry(size*1.36,20,14),new THREE.MeshBasicMaterial({color:0xffffff,wireframe:true,transparent:true,opacity:.24}));shell.position.y=.93;g.add(shell);
    const sphere=new THREE.Mesh(new THREE.SphereGeometry(size,24,18),new THREE.MeshPhongMaterial({color,emissive:color,emissiveIntensity:.65,shininess:95}));sphere.position.y=.93;sphere.userData={type:'marker',index:i};g.add(sphere);markers.push({group:g,sphere,shell,glow,index:i});
    const orbit=new THREE.Mesh(new THREE.TorusGeometry(size*1.55,.012,6,40),new THREE.MeshBasicMaterial({color:0xffffff,transparent:true,opacity:.68}));orbit.rotation.set(.55,.1,.25);orbit.position.y=.93;g.add(orbit);markers[markers.length-1].orbit=orbit;
    g.traverse(o=>{if(o.material){o.material.transparent=true;o.material.userData.baseOpacity=o.material.opacity;}});
    const label=document.createElement('button');label.type='button';label.className='map-label';label.textContent=short[i];label.title=`${name} · ${territories[i].count} municípios`;label.style.setProperty('--territory-color',territories[i].color);label.setAttribute('aria-label',`Destacar ${name}`);label.addEventListener('click',()=>focusTerritory(i));ui.labels.appendChild(label);labelNodes.push({element:label,world:new THREE.Vector3(p.x,1.32,p.z),index:i});
  });
}
function focusTerritory(index){
  ui.origin.value=ui.origin.value===String(index)?'all':String(index);
  ui.destination.value='all';
  renderData();
}
function updateTerritoryView(){
  const elevated=$('view-select').value==='elevation';
  const totals=Array.from({length:9},(_,i)=>Array.from({length:9},(_,j)=>i!==j&&matches(i,j)?Math.abs(pair(i,j).value):0).reduce((a,b)=>a+b,0));
  const max=Math.max(0,...totals);
  territoryHeights=totals.map(v=>elevated&&max>0?1.35*Math.sqrt(v/max):0);
  for(const mesh of territoryMeshes){
    mesh.visible=!elevated;
  }
  for(const mesh of municipalityMeshes){
    const i=mesh.userData.index,ratio=max?totals[i]/max:0;
    const color=new THREE.Color('#ffcf16').lerp(new THREE.Color('#dd1b05'),Math.sqrt(ratio));
    mesh.visible=elevated;mesh.scale.y=1+territoryHeights[i]/.055;
    mesh.material[0].color.copy(color);mesh.material[1].color.copy(color).multiplyScalar(.48);
  }
  for(const line of municipalityBaseLines)line.visible=!elevated;
  for(const edge of territoryEdges)edge.line.visible=!elevated;
  for(const edge of municipalityEdges){edge.line.visible=elevated;edge.line.position.y=territoryHeights[edge.index];}
  for(const label of labelNodes)label.world.y=1.32+territoryHeights[label.index];
  $('elevation-legend').hidden=!elevated;
  $('elevation-range').textContent=`0 a ${fmt(max)}`;
  document.querySelector('.territory-key').hidden=elevated;
}
function applyFocus(){
  const index=ui.origin.value==='all'?-1:Number(ui.origin.value),active=index>=0;
  for(const mesh of territoryMeshes){const bright=!active||mesh.userData.index===index;for(const material of mesh.material)material.opacity=bright?1:.2;}
  for(const mesh of municipalityMeshes){const bright=!active||mesh.userData.index===index;for(const material of mesh.material)material.opacity=bright?1:.2;}
  for(const edge of territoryEdges)edge.line.material.opacity=(!active||edge.index===index)? .9 : .11;
  for(const edge of municipalityEdges)edge.line.material.opacity=(!active||edge.index===index)? .8 : .11;
  for(const marker of markers){const bright=!active||marker.index===index;marker.group.scale.setScalar(active&&bright?1.28:1);marker.group.traverse(o=>{if(o.material)o.material.opacity=o.material.userData.baseOpacity*(bright?1:.22);});}
  for(const label of labelNodes){label.element.classList.toggle('focused',active&&label.index===index);label.element.classList.toggle('dimmed',active&&label.index!==index);}
  ui.focus.hidden=!active;
  if(active){const territory=territories[index];ui.focus.style.setProperty('--focus-color',territory.color);ui.focus.innerHTML=`<i></i><span>${esc(territory.name)} <small>${territory.count} municípios</small></span><b aria-hidden="true">×</b>`;ui.focus.setAttribute('aria-label',`Remover destaque de ${territory.name}`);}
}
function dispose(group){group.traverse(o=>{o.geometry?.dispose();if(o.material)(Array.isArray(o.material)?o.material:[o.material]).forEach(m=>m.dispose());});}
function makeFlowPulse(curve,color,width,phase,speed){
  const head=new THREE.Group(),coreRadius=Math.max(.046,width*.72);
  const glow=new THREE.Mesh(new THREE.SphereGeometry(coreRadius*2.5,12,10),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.16,depthWrite:false,blending:THREE.AdditiveBlending}));head.add(glow);
  const core=new THREE.Mesh(new THREE.SphereGeometry(coreRadius*.72,12,10),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.65,depthWrite:false}));head.add(core);
  const arrow=new THREE.Mesh(new THREE.ConeGeometry(coreRadius*1.4,coreRadius*4.4,7),new THREE.MeshBasicMaterial({color:0xffffff,transparent:true,opacity:.95,depthWrite:false}));arrow.position.y=coreRadius*1.65;head.add(arrow);
  arcGroup.add(head);
  const tail=[];
  for(let k=1;k<=6;k++){
    const size=coreRadius*(1-k*.12),opacity=.56*(1-k/7);
    const mesh=new THREE.Mesh(new THREE.SphereGeometry(size,9,7),new THREE.MeshBasicMaterial({color,transparent:true,opacity,depthWrite:false,blending:THREE.AdditiveBlending}));
    arcGroup.add(mesh);tail.push({mesh,opacity});
  }
  particles.push({curve,head,core,glow,arrow,tail,phase,speed});
}
function buildArcs(){
  if(!arcGroup)return;scene.remove(arcGroup);dispose(arcGroup);arcGroup=new THREE.Group();scene.add(arcGroup);arcs=[];particles=[];
  const max=Math.max(1,...data.regions.flatMap((_,i)=>data.regions.map((_,j)=>i===j?0:Math.abs(pair(i,j).value))));
  visibleFlows.forEach((f,index)=>{
    const a=point(f.origin),b=point(f.destination);a.y=.93+territoryHeights[f.origin];b.y=.93+territoryHeights[f.destination];
    const delta=b.clone().sub(a),dist=Math.hypot(delta.x,delta.z),ratio=Math.sqrt(Math.abs(f.value)/max);
    // Reversing the endpoints reverses the perpendicular, separating opposite directions.
    const lateral=.13+Math.min(.2,dist*.04),perp=new THREE.Vector3(-delta.z/dist,0,delta.x/dist).multiplyScalar(lateral);
    const lift=1.05+dist*.21+ratio*.28;
    const c1=a.clone().lerp(b,.30).add(perp).add(new THREE.Vector3(0,lift,0));
    const c2=a.clone().lerp(b,.70).add(perp).add(new THREE.Vector3(0,lift,0));
    const curve=new THREE.CubicBezierCurve3(a,c1,c2,b),selected=selection&&selection.origin===f.origin&&selection.destination===f.destination;
    const color=f.value<0?0xff6b6b:f.final>f.intermediate?0xffcf9a:0x9af2e4,width=.015+.072*ratio;
    if(selected){const halo=new THREE.Mesh(new THREE.TubeGeometry(curve,56,width*2.2,6,false),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.13,depthWrite:false,blending:THREE.AdditiveBlending}));arcGroup.add(halo);}
    const geometry=new THREE.TubeGeometry(curve,56,width,7,false),vertexColors=[];
    const start=new THREE.Color(color).multiplyScalar(.7),end=new THREE.Color(color).lerp(new THREE.Color(0xffffff),.45);
    for(let segment=0;segment<=56;segment++){const shade=start.clone().lerp(end,segment/56);for(let radial=0;radial<=7;radial++)vertexColors.push(shade.r,shade.g,shade.b);}
    geometry.setAttribute('color',new THREE.Float32BufferAttribute(vertexColors,3));
    const tube=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({vertexColors:true,transparent:true,opacity:selected?.9:.62,depthWrite:false}));
    tube.userData={type:'arc',flow:f};arcGroup.add(tube);arcs.push(tube);
    const pulseCount=selected?2:1;
    for(let p=0;p<pulseCount;p++)makeFlowPulse(curve,color,width,(index*.173+p/pulseCount)%1,.24+.045*ratio);
  });
  labelNodes.forEach(x=>x.element.classList.toggle('selected',ui.origin.value===String(x.index)));
}
function updateCamera(){if(!camera)return;camera.position.set(radius*Math.sin(polar)*Math.sin(azimuth),radius*Math.cos(polar),radius*Math.sin(polar)*Math.cos(azimuth));camera.lookAt(0,.4,0);}
function resize(){if(!renderer)return;const r=ui.canvas.getBoundingClientRect();if(!r.width||!r.height)return;renderer.setSize(r.width,r.height,false);camera.aspect=r.width/r.height;camera.updateProjectionMatrix();}
function projectLabels(){const r=ui.canvas.getBoundingClientRect();for(const x of labelNodes){const p=x.world.clone().project(camera);x.element.style.left=`${(p.x*.5+.5)*r.width}px`;x.element.style.top=`${(-p.y*.5+.5)*r.height}px`;x.element.style.display=(Math.abs(p.x)>1.03||Math.abs(p.y)>1.05||p.z>1)?'none':'';}}
function animate(){
  requestAnimationFrame(animate);const elapsed=clock.getElapsedTime(),dt=lastFrame?Math.min(.06,elapsed-lastFrame):0;lastFrame=elapsed;if(!paused)liveTime+=dt;
  for(const pulse of particles){
    const t=(liveTime*pulse.speed+pulse.phase)%1,fade=Math.min(1,t*12,(1-t)*12);
    pulse.head.position.copy(pulse.curve.getPoint(t));pulse.head.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),pulse.curve.getTangent(t).normalize());
    pulse.core.material.opacity=.65*fade;pulse.glow.material.opacity=.16*fade;pulse.arrow.material.opacity=.95*fade;
    pulse.tail.forEach(({mesh,opacity},k)=>{const behind=t-(k+1)*.014;mesh.visible=behind>0;if(mesh.visible){mesh.position.copy(pulse.curve.getPoint(behind));mesh.material.opacity=opacity*fade;}});
  }
  for(const m of markers){m.group.position.y=territoryHeights[m.index]+(paused?0:Math.sin(liveTime*1.8+m.index)*.04);m.orbit.rotation.z=liveTime*.22+m.index*.2;m.glow.scale.setScalar(1+(paused?0:Math.sin(liveTime*2+m.index)*.07));}
  projectLabels();renderer.render(scene,camera);
}
function hit(e){const r=renderer.domElement.getBoundingClientRect();pointer.set((e.clientX-r.left)/r.width*2-1,-(e.clientY-r.top)/r.height*2+1);raycaster.setFromCamera(pointer,camera);return raycaster.intersectObjects([...arcs,...markers.map(m=>m.sphere),...territoryMeshes.filter(m=>m.visible),...municipalityMeshes.filter(m=>m.visible)],false)[0]?.object;}
function bindPointer(){
  const dom=renderer.domElement;dom.style.cursor='grab';
  dom.addEventListener('pointerdown',e=>{pointerStart={x:e.clientX,y:e.clientY,azimuth,polar};moved=false;dom.setPointerCapture(e.pointerId);dom.style.cursor='grabbing';});
  dom.addEventListener('pointermove',e=>{
    if(pointerStart){const dx=e.clientX-pointerStart.x,dy=e.clientY-pointerStart.y;if(Math.hypot(dx,dy)>4)moved=true;if(moved){azimuth=pointerStart.azimuth-dx*.006;polar=clamp(pointerStart.polar+dy*.006,.38,1.45);updateCamera();ui.tooltip.hidden=true;}return;}
    const obj=hit(e);dom.style.cursor=obj?'pointer':'grab';if(!obj){ui.tooltip.hidden=true;return;}
    if(obj.userData.type==='marker'||obj.userData.type==='territory'){const t=territories[obj.userData.index];ui.tooltip.innerHTML=`${esc(t.name)}<small>${t.count} municípios · clique para destacar</small>`;}
    else{const f=obj.userData.flow;ui.tooltip.innerHTML=`${esc(short[f.origin])} → ${esc(short[f.destination])}<small>${fmt(f.value)}</small>`;}
    const r=ui.stage.getBoundingClientRect();ui.tooltip.style.left=`${clamp(e.clientX-r.left+12,8,r.width-245)}px`;ui.tooltip.style.top=`${clamp(e.clientY-r.top-37,8,r.height-60)}px`;ui.tooltip.hidden=false;
  });
  dom.addEventListener('pointerup',e=>{if(pointerStart&&!moved){const obj=hit(e);if(obj?.userData.type==='arc')selectPair(obj.userData.flow.origin,obj.userData.flow.destination);if(obj?.userData.type==='marker'||obj?.userData.type==='territory')focusTerritory(obj.userData.index);}pointerStart=null;dom.style.cursor='grab';});
  dom.addEventListener('pointercancel',()=>{pointerStart=null;});dom.addEventListener('pointerleave',()=>{if(!pointerStart)ui.tooltip.hidden=true;});
  dom.addEventListener('wheel',e=>{e.preventDefault();radius=clamp(radius+Math.sign(e.deltaY)*.7,8,19);updateCamera();},{passive:false});
}
function downloadCSV(){const rows=[['Origem','Destino','Consumo intermediário (R$ milhões)','Demanda final (R$ milhões)','Valor selecionado (R$ milhões)']];for(let i=0;i<9;i++)for(let j=0;j<9;j++)if(matches(i,j)){const f=pair(i,j);rows.push([data.regions[i],data.regions[j],String(f.intermediate).replace('.',','),String(f.final).replace('.',','),String(f.value).replace('.',',')]);}const q=x=>`"${String(x).replaceAll('"','""')}"`,csv='\ufeff'+rows.map(r=>r.map(q).join(';')).join('\r\n'),url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='matriz_fluxos_sergipe_2018.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function renderTerritoryKey(){const box=$('territory-key-items');box.replaceChildren();territories.forEach(t=>{const b=document.createElement('button');b.type='button';b.className='territory-key-item';b.title=`Destacar ${t.name} (${t.count} municípios)`;b.innerHTML=`<i style="background:${t.color}"></i><span>${esc(short[t.index])}<small>${t.count} municípios</small></span>`;b.addEventListener('click',()=>focusTerritory(t.index));box.appendChild(b);});}
function bindPanel(id,title){const panel=$(`${id}-panel`),button=$(`${id}-toggle`),content=$(`${id}-content`);button.addEventListener('click',()=>{const collapsed=panel.classList.toggle('is-collapsed');content.hidden=collapsed;button.setAttribute('aria-expanded',String(!collapsed));button.setAttribute('aria-label',`${collapsed?'Expandir':'Minimizar'} ${title.toLowerCase()}`);button.querySelector('.panel-toggle-title').textContent=collapsed?`Mostrar ${title.toLowerCase()}`:title;button.querySelector('.panel-toggle-icon').textContent=collapsed?'+':'−';});}
function bindUI(){bindPanel('controls','Filtros');bindPanel('inspector','Análise interativa');ui.focus.addEventListener('click',()=>{ui.origin.value='all';renderData();});for(const el of [ui.mode,ui.sector,ui.origin,ui.destination,$('view-select')])el.addEventListener('change',renderData);$('theme-select').addEventListener('change',()=>{document.querySelector('.experience').dataset.theme=$('theme-select').value;});ui.background.addEventListener('change',()=>{document.querySelector('.experience').dataset.background=ui.background.value;});ui.count.addEventListener('input',renderData);for(const name of ['flow','matrix','sectors'])$(`tab-${name}`).addEventListener('click',()=>activateTab(name));$('clear-filters').addEventListener('click',()=>{ui.mode.value='combined';ui.sector.value='all';ui.origin.value='all';ui.destination.value='all';ui.count.value='12';selection=null;renderData();});$('play-pause').addEventListener('click',e=>{paused=!paused;e.currentTarget.setAttribute('aria-pressed',String(paused));e.currentTarget.innerHTML=paused?'▶ <span>Retomar animação</span>':'Ⅱ <span>Pausar animação</span>';});$('reset-view').addEventListener('click',()=>{azimuth=.18;polar=.8;radius=13.5;updateCamera();});$('download-csv').addEventListener('click',downloadCSV);}
async function start(){try{const [flows,state,municipalities,territoryData,territoryShapes]=await Promise.all([fetch('./data/flows.json?v=9ed3810b').then(r=>r.json()),fetch('./data/sergipe.geojson').then(r=>r.json()),fetch('./data/municipios.geojson').then(r=>r.json()),fetch('./data/territories.json').then(r=>r.json()),fetch('./data/territories.geojson').then(r=>r.json())]);validateFlows(flows,territoryData);data=flows;territories=territoryData;fillControls();bindUI();renderTerritoryKey();renderData();initScene(state,municipalities,territoryShapes);}catch(error){console.error(error);ui.status.textContent=error.message||'Não foi possível carregar a visualização. Atualize a página para tentar novamente.';}}
start();

