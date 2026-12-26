import { initializeApp } from "https://www.gstatic.com/firebasejs/13.0.0/firebase-app.js";
import { getAuth,onAuthStateChanged,GoogleAuthProvider,signInWithPopup } from "https://www.gstatic.com/firebasejs/13.0.0/firebase-auth.js";
import { getFirestore,collection,query,where,getDocs,doc,getDoc } from "https://www.gstatic.com/firebasejs/13.0.0/firebase-firestore.js";

const firebaseApp=initializeApp({apiKey:"AIzaSyBx56x3h9_VGWTxGnKPom3tVh-vO3f3PQk",authDomain:"animal-card-game-ee36b.firebaseapp.com",projectId:"animal-card-game-ee36b",storageBucket:"animal-card-game-ee36b.firebasestorage.app",messagingSenderId:"704030396662",appId:"1:704030396662:web:2e28d6cb4db7efbadd5cd7"});
const auth=getAuth(firebaseApp),db=getFirestore(firebaseApp),$=id=>document.getElementById(id);
const API_URL="https://script.google.com/macros/s/AKfycbwvFRsrFEnoZOE2GAEtv6Ihf51tb61B8Uqk_VaolPgkcH0nHC8dqY3436h7Y5L8EoRd/exec";
const state={user:null,cards:[],territories:[],cardMap:new Map(),instances:[],life:20,selectedDeck:null,dragUid:null,stackZone:null,pointerDrag:null,dragGhost:null,pendingDeckReturn:null,suppressCardClick:false};
const zones=["battle","exile-face","exile-hidden","pile","deck","territoryDeck","territory","grave","hand"];
const stackedZones=new Set(["deck","territoryDeck","pile","grave","exile-face","exile-hidden"]);
const hiddenZones=new Set(["deck","territoryDeck","exile-hidden"]);
const inspectionFaceZones=new Set(["deck","territoryDeck","grave","exile-face","exile-hidden"]);
const zoneLabels={battle:"戦場","exile-face":"表側除外","exile-hidden":"裏側除外",pile:"パイル",deck:"デッキ",territoryDeck:"領土デッキ",territory:"領地",grave:"墓地",hand:"手札"};
const nameOf=item=>item?.card_name||item?.territory_name||item?.name||"カード";
const idParts=id=>{const raw=String(id??"");const m=raw.match(/^(card|territory):(.*)$/);return m?{kind:m[1],id:m[2]}:{kind:"",id:raw}};
const itemKey=item=>item?.territory_id?"territory:"+String(item.territory_id):"card:"+String(item?.card_id??"");
const byItemId=id=>{const p=idParts(id);return state.cardMap.get(p.kind+":"+p.id)||state.cardMap.get("card:"+p.id)||state.cardMap.get("territory:"+p.id)||null};
const setStatus=t=>{$("status").textContent=t};
function requestCardPage(offset,limit){return new Promise((resolve,reject)=>{const cb="soloCardPage_"+Date.now()+"_"+Math.random().toString(36).slice(2),script=document.createElement("script");let done=false;const timer=setTimeout(()=>finish(new Error("カードデータ取得がタイムアウトしました")),30000);function finish(error,data){if(done)return;done=true;clearTimeout(timer);script.remove();try{delete window[cb]}catch{}if(error)reject(error);else resolve(data)}window[cb]=data=>finish(null,data);script.onerror=()=>finish(new Error("GASのカードデータ取得に失敗しました"));const params=new URLSearchParams({resource:"cards",offset:String(offset),limit:String(limit),prefix:cb,_:String(Date.now())});script.src=API_URL+"?"+params.toString();document.body.append(script)})}
function normalizeTerritory(item){return {...item,territory_id:String(item.territory_id||item.card_id||item.id||""),territory_name:String(item.territory_name||item.card_name||item.name||""),territory_type:String(item.territory_type||item.card_type||item.type||"領土")}}
function isTerritory(item){const type=String(item?.card_type||item?.territory_type||item?.type||"").trim();return Boolean(item?.territory_id)||type==="領土"}
function readSharedCardCache(){
  for(const key of ["acgCardDataCache:v3","acgCardDataCache:v2"]){
    try{
      const cache=JSON.parse(localStorage.getItem(key)||"null");
      const data=cache?.data;
      if(cache?.complete===true&&Array.isArray(data?.cards)&&Array.isArray(data?.territories)){
        return {data,savedAt:Number(cache.savedAt)||0};
      }
    }catch{}
  }
  return null;
}
function installCardDatabase(data,sourceLabel){
  state.packLinks=Array.isArray(data.packLinks)?data.packLinks:[];state.userTags=Array.isArray(data.userTags)?data.userTags:[];
  const cards=Array.isArray(data.cards)?data.cards:[];
  const territoryMap=new Map();
  for(const item of cards.filter(isTerritory)){const t=normalizeTerritory(item);if(t.territory_id)territoryMap.set(t.territory_id,t)}
  for(const item of Array.isArray(data.territories)?data.territories:[]){const t=normalizeTerritory(item);if(t.territory_id)territoryMap.set(t.territory_id,t)}
  state.cards=cards.filter(item=>!isTerritory(item));
  state.territories=[...territoryMap.values()];
  state.cardMap=new Map();
  for(const item of state.cards)state.cardMap.set(itemKey(item),item);
  for(const item of state.territories)state.cardMap.set(itemKey(item),item);
  if(window.initSoloCopiedSearch)window.initSoloCopiedSearch({cards:state.cards,territories:state.territories,packLinks:state.packLinks,userTags:state.userTags});
  renderSearch();
  const all=[...state.cards,...state.territories];
  const loaded=all.length,withImages=all.filter(item=>Boolean(item.image_url)).length;
  setStatus("カード情報 "+loaded+"件を取得（画像URLあり "+withImages+"件）。"+sourceLabel+" 能力・タイプ等の全項目を読み込みました。");
  consumeTransferredDeck();
}
async function loadCardDatabase(){
  setStatus("デッキビルダー共通のカードデータを確認中…");
  const cached=readSharedCardCache();
  if(cached){
    installCardDatabase(cached.data,"デッキビルダー共通キャッシュを使用。");
    return;
  }
  setStatus("共通キャッシュがないため、カードデータを取得中…");
  const cards=[],territoryMap=new Map();let offset=0;
  for(let page=0;page<100;page++){
    const data=await requestCardPage(offset,50);
    if(!data||!Array.isArray(data.cards)||!Array.isArray(data.territories))throw Error("カードAPIの返却形式が本体アプリと異なります");
    for(const item of data.cards){if(isTerritory(item)){const t=normalizeTerritory(item);if(t.territory_id)territoryMap.set(t.territory_id,t)}else cards.push(item)}
    for(const item of data.territories){const t=normalizeTerritory(item);if(t.territory_id)territoryMap.set(t.territory_id,t)}
    const loaded=cards.length+territoryMap.size;setStatus("カード情報読込中："+loaded+"件");
    const hasPaging=Object.prototype.hasOwnProperty.call(data,"nextOffset")||Object.prototype.hasOwnProperty.call(data,"totalCount")||Object.prototype.hasOwnProperty.call(data,"offset");
    const next=Number.isFinite(Number(data.nextOffset))?Number(data.nextOffset):null;
    const total=Number.isFinite(Number(data.totalCount))?Number(data.totalCount):loaded;
    const complete=data.complete===true||!hasPaging||(next===null&&loaded>=total);
    if(complete)break;
    if(next===null||next<=offset)throw Error("次ページ位置を確認できないため、カード情報の読み込みを中断しました（途中データは完了扱いにしません）");
    offset=next;
    if(page===99)throw Error("カードデータのページ数が想定上限を超えました");
  }
  installCardDatabase({cards,territories:[...territoryMap.values()]},"GASから直接取得。");
}
async function loadDeckList(){const select=$("deck-select");select.replaceChildren(new Option("デッキを選択してください",""));const snap=await getDocs(query(collection(db,"decks"),where("ownerUid","==",state.user.uid)));snap.forEach(d=>select.add(new Option(d.data().name||"名前のないデッキ",d.id)));setStatus("所有デッキ "+snap.size+"件を取得しました。")}
$("login").addEventListener("click",()=>signInWithPopup(auth,new GoogleAuthProvider()).catch(e=>setStatus("ログイン失敗："+e.message)));
onAuthStateChanged(auth,async user=>{state.user=user;$("login").hidden=!!user;if(user)try{await loadDeckList()}catch(e){setStatus("デッキ一覧の取得に失敗："+e.message)}else setStatus("Googleログイン後、所有デッキを選択できます。")});
$("deck-select").addEventListener("change",()=>{$("load-deck").disabled=!$("deck-select").value;$("quick-start").disabled=true;});
const SOLO_TRANSFER_KEY="animalDeckBuilder.soloPlayTransfer:v1";
function consumeTransferredDeck(){
  const params=new URLSearchParams(window.location.search);
  if(params.get("fromDeck")!=="1")return false;
  let transfer=null;
  try{
    transfer=JSON.parse(localStorage.getItem(SOLO_TRANSFER_KEY)||"null");
    localStorage.removeItem(SOLO_TRANSFER_KEY);
  }catch(error){
    setStatus("デッキ情報の受け取りに失敗しました："+error.message);
    return false;
  }
  if(!transfer||transfer.version!==1||!Array.isArray(transfer.cards)||!Array.isArray(transfer.territoryCards)){
    setStatus("受け渡されたデッキ情報が見つかりません。デッキ確認画面からもう一度移動してください。");
    return false;
  }
  const unresolved=[];
  const check=entries=>{for(const entry of entries||[]){const id=entry.itemId||entry.card_id||entry.territory_id;if(!byItemId(id))unresolved.push({id,name:entry.name})}};
  check(transfer.cards);check(transfer.territoryCards);
  state.instances=[...expandDeckEntries(transfer.cards,"deck"),...expandDeckEntries(transfer.territoryCards,"territoryDeck")];
  state.selectedDeck="preview:"+(transfer.deckId||Date.now());
  state.life=20;state.dragUid=null;$("quick-start").disabled=false;renderBoard();
  const missing=unresolved.length?(" / カード情報未照合："+unresolved.length+"種類（"+unresolved.slice(0,4).map(x=>x.name||x.id).join("、")+"）"):"";
  const reserveCount=(transfer.reserveCards||[]).reduce((n,entry)=>n+Math.max(1,Number(entry.quantity)||1),0);
  setStatus("「"+(transfer.name||"デッキ")+"」を読み込みました。予備デッキは対象外です。カード情報照合 "+(state.instances.length-unresolved.length)+"/"+state.instances.length+missing+(reserveCount?"（予備デッキ "+reserveCount+"枚は現在の1人回し画面では使用しません）":""));
  return true;
}
function expandDeckEntries(entries,zone){const output=[];for(const entry of Array.isArray(entries)?entries:[]){const id=String(entry.itemId||entry.card_id||entry.territory_id||"");const item=byItemId(id);const qty=Math.max(1,Math.min(200,Math.floor(Number(entry.quantity)||1)));for(let n=0;n<qty;n++){output.push({uid:crypto.randomUUID(),itemId:id,name:item?nameOf(item):(entry.name||"カード"),cardData:item?{...item}:null,imageUrl:item?.image_url||"",zone,faceUp:false,rotation:0,order:output.length})}}return output}
$("load-deck").addEventListener("click",async()=>{try{const id=$("deck-select").value;if(!id)return;const summary=await getDoc(doc(db,"decks",id));if(!summary.exists()||summary.data().ownerUid!==state.user?.uid)throw Error("このデッキを読み込む権限がありません");const content=await getDoc(doc(db,"decks",id,"content","data"));const deck={...summary.data(),...(content.exists()?content.data():{})};const unresolved=[];const check=(entries)=>{for(const entry of entries||[]){const id=entry.itemId||entry.card_id||entry.territory_id;if(!byItemId(id))unresolved.push({id,name:entry.name})}};check(deck.cards);check(deck.territoryCards);state.instances=[...expandDeckEntries(deck.cards,"deck"),...expandDeckEntries(deck.territoryCards,"territoryDeck")];state.selectedDeck=id;state.life=20;state.dragUid=null;$("quick-start").disabled=false;renderBoard();const missing=unresolved.length?(" / カード情報未照合："+unresolved.length+"種類（"+unresolved.slice(0,4).map(x=>x.name||x.id).join("、")+"）"):"";setStatus("「"+(deck.name||"デッキ")+"」を読み込みました。予備デッキは対象外です。カード情報照合 "+(state.instances.length-unresolved.reduce((n,x)=>n+1,0))+"/"+state.instances.length+missing)}catch(e){setStatus("デッキ読込失敗："+e.message)}});
function zoneRoot(z){return document.querySelector('[data-zone="'+z+'"]')}
function zoneSpace(z){return zoneRoot(z)?.querySelector(".card-space")||zoneRoot(z)}
function inZone(z){return state.instances.filter(c=>c.zone===z).sort((a,b)=>a.order-b.order)}
function topCard(z){const list=inZone(z);return list[list.length-1]||null}
function fitCardSpace(space,list){
  if(!space||!list.length)return;
  const style=getComputedStyle(space),gap=Math.max(0,parseFloat(style.columnGap)||parseFloat(style.gap)||4);
  const width=Math.max(0,space.clientWidth-(parseFloat(style.paddingLeft)||0)-(parseFloat(style.paddingRight)||0));
  const height=Math.max(0,space.clientHeight-(parseFloat(style.paddingTop)||0)-(parseFloat(style.paddingBottom)||0));
  if(!width||!height)return;
  const isBattleLane=space.classList.contains("battle-lane-space");
  const ratio=isBattleLane?1:63/88,columns=list.length;
  const h=Math.min(height,(width-gap*Math.max(0,columns-1))/(columns*ratio));
  space.style.setProperty("--fit-card-h",Math.max(1,h)+"px");space.style.setProperty("--fit-card-gap",gap+"px");
  space.style.setProperty("--fit-columns",String(columns));space.dataset.fitColumns=String(columns);
}
function fitAllCardSpaces(){
  document.querySelectorAll(".battle-lane-space").forEach((space,row)=>fitCardSpace(space,inZone("battle").filter(c=>(Number(c.battleRow)||0)===row)));
  for(const z of zones){if(z==="battle"||stackedZones.has(z))continue;const space=zoneSpace(z);if(space)fitCardSpace(space,inZone(z));}
}
let fitFrame=0;
function scheduleCardFit(){
  cancelAnimationFrame(fitFrame);
  fitFrame=requestAnimationFrame(()=>fitAllCardSpaces());
}
function renderBoard({fit=true}={}){
  for(const z of zones){
    if(z==="battle"){document.querySelectorAll(".battle-lane-space").forEach((space,row)=>{space.replaceChildren();inZone("battle").filter(c=>(Number(c.battleRow)||0)===row).forEach(c=>space.append(makeCard(c)))});continue;}
    const space=zoneSpace(z);if(!space)continue;space.replaceChildren();const list=inZone(z);
    if(stackedZones.has(z)){if(list.length)space.append(makeStack(z,list))}else list.forEach(c=>space.append(makeCard(c)));
  }
  renderPileItems();
  document.querySelectorAll("[data-count-for]").forEach(el=>el.textContent=inZone(el.dataset.countFor).length+"枚");
  $("life-value").textContent=state.life;$("hand-count").textContent=inZone("hand").length+"枚";if(fit)scheduleCardFit();
}
const boardResizeObserver=new ResizeObserver(scheduleCardFit);
document.querySelectorAll(".card-space").forEach(space=>boardResizeObserver.observe(space));
window.addEventListener("resize",scheduleCardFit);
function cardImage(item){return String(item?.image_url||"").trim()}
function makeCardFace(item,faceUp){if(!faceUp){const back=document.createElement("div");back.className="card-back";back.textContent="ACG";return back}const src=cardImage(item);if(!src){const missing=document.createElement("div");missing.className="no-image";missing.textContent=nameOf(item)+"（画像なし）";return missing}const img=document.createElement("img");img.src=src;img.alt=nameOf(item);img.loading="lazy";img.referrerPolicy="no-referrer";img.addEventListener("error",()=>{img.replaceWith(Object.assign(document.createElement("div"),{className:"no-image",textContent:nameOf(item)+"（画像読込失敗）"}))},{once:true});return img}
function makeCard(c){const el=document.createElement("div");el.setAttribute("role","button");el.setAttribute("tabindex","0");el.setAttribute("aria-label",(c.name||"カード")+"の詳細を開く");el.className="solo-card"+(c.rotation%180?" landscape":"")+(c.isToken?" token-card":"")+(c.zone==="battle"?" battle-hitbox":"");el.dataset.uid=c.uid;el.draggable=true;if(c.isToken){const n=document.createElement("strong");n.className="token-name";n.textContent=c.tokenName||c.name||"トークン";const stats=document.createElement("div");stats.className="token-stats";[["条件",c.tokenCondition],["ATK",c.tokenAtk],["DFN",c.tokenDfn]].forEach(([k,v])=>{const p=document.createElement("div");p.textContent=k+"："+(v||"—");stats.append(p)});el.append(n,stats)}else{const face=makeCardFace(c.cardData||byItemId(c.itemId),c.faceUp);if(c.zone==="battle"){const frame=document.createElement("div");frame.className="battle-card-face";frame.append(face);el.append(frame)}else el.append(face)}const tools=document.createElement("div");tools.className="card-quick-tools";const flip=document.createElement("button");flip.type="button";flip.textContent="表裏";flip.title="表裏を切り替え";flip.addEventListener("click",e=>{e.stopPropagation();flipCard(c)});const rotate=document.createElement("button");rotate.type="button";rotate.textContent="↻";rotate.title="90度回転";rotate.addEventListener("click",e=>{e.stopPropagation();rotateCard(c,90)});tools.append(flip,rotate);el.append(tools);el.addEventListener("dragstart",e=>{state.dragUid=c.uid;e.dataTransfer.setData("text/plain",c.uid);e.dataTransfer.effectAllowed="move";el.classList.add("dragging");const preview=el.cloneNode(true);preview.classList.remove("dragging");preview.style.width="90px";preview.style.position="absolute";preview.style.top="-1000px";document.body.append(preview);e.dataTransfer.setDragImage(preview,45,63);setTimeout(()=>preview.remove(),0)});el.addEventListener("dragend",()=>{state.dragUid=null;el.classList.remove("dragging")});el.addEventListener("dragover",e=>{if(state.dragUid&&state.dragUid!==c.uid)e.preventDefault()});el.addEventListener("drop",e=>{if(!state.dragUid||state.dragUid===c.uid)return;e.preventDefault();e.stopPropagation();if(c.zone==="battle")moveCard(state.dragUid,"battle",undefined,Number(c.battleRow)||0);else moveBefore(state.dragUid,c.uid)});el.addEventListener("pointerdown",e=>pointerDown(e,c,el));el.addEventListener("click",e=>{if(state.suppressCardClick){state.suppressCardClick=false;return}if(e.target.closest(".card-quick-tools"))return;openDetail(c)});el.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();openDetail(c)}});el.addEventListener("contextmenu",e=>{e.preventDefault();rotateCard(c,90)});return el}
function makeStack(z,list){
  const top=list[list.length-1],button=document.createElement("button");
  button.type="button";button.className="stack-display"+(top.rotation%180?" landscape":"");
  button.dataset.stack=z;button.draggable=true;
  button.setAttribute("aria-label",zoneLabels[z]+" "+list.length+"枚。一番上のカードをドラッグして移動");
  const fan=document.createElement("span");fan.className="stack-fan";
  const visible=z==="pile"?list.slice(-Math.min(list.length,8)):[top];
  visible.forEach((card,index)=>{
    const layer=document.createElement("span");layer.className="stack-card-layer";
    layer.style.setProperty("--stack-offset",String(z==="pile"?index:0));
    layer.append(makeCardFace(card.cardData||byItemId(card.itemId),!hiddenZones.has(z)));
    fan.append(layer);
  });
  button.append(fan);
  const count=document.createElement("span");count.className="stack-badge";count.textContent=list.length+"枚";button.append(count);
  button.addEventListener("click",()=>openStack(z));
  button.addEventListener("pointerdown",e=>{const c=topCard(z);if(c)pointerDown(e,c,button)});
  button.addEventListener("dragstart",e=>{const card=topCard(z);if(!card){e.preventDefault();return}state.dragUid=card.uid;e.dataTransfer.setData("text/plain",card.uid);e.dataTransfer.effectAllowed="move"});
  button.addEventListener("dragend",()=>{state.dragUid=null});
  button.addEventListener("dragover",e=>{e.preventDefault();button.classList.add("drag-over")});
  button.addEventListener("dragleave",()=>button.classList.remove("drag-over"));
  button.addEventListener("drop",e=>{button.classList.remove("drag-over");dropOnStack(e,z)});
  return button;
}
function moveCard(uid,z,position,battleRow){const c=state.instances.find(x=>x.uid===uid);if(!c||!zones.includes(z))return;const previousZone=c.zone;if(z==="deck"&&position!=="top"&&position!=="bottom"&&position!=="shuffle"){state.pendingDeckReturn={uid,z};$("deck-position-dialog").showModal();return}c.zone=z;if(z==="battle"&&battleRow!==undefined)c.battleRow=battleRow; if(z==="deck"){const list=inZone("deck").filter(x=>x.uid!==uid);const edge=position==="bottom"?Math.min(0,...list.map(x=>Number(x.order)||0))-1:Math.max(0,...list.map(x=>Number(x.order)||0))+1;c.order=edge}else c.order=Date.now()+Math.random();if(hiddenZones.has(z))c.faceUp=false;else if((z==="territory"&&previousZone==="territoryDeck")||z==="grave"||z==="exile-face"||z==="pile")c.faceUp=true;state.dragUid=null;renderBoard();if(z==="deck"&&position==="shuffle")shuffleZone("deck")}
function moveBefore(uid,targetUid){const moving=state.instances.find(x=>x.uid===uid),target=state.instances.find(x=>x.uid===targetUid);if(!moving||!target||moving===target)return;const previousZone=moving.zone;moving.zone=target.zone;if(target.zone==="battle")moving.battleRow=Number(target.battleRow)||0;if(target.zone==="territory"&&previousZone==="territoryDeck")moving.faceUp=true;const list=inZone(target.zone).filter(c=>c.uid!==uid);const index=list.findIndex(c=>c.uid===targetUid);list.splice(Math.max(0,index),0,moving);list.forEach((c,i)=>c.order=i+1);state.dragUid=null;renderBoard()}
function dropOnStack(e,z){e.preventDefault();e.stopPropagation();const uid=e.dataTransfer?.getData("text/plain")||state.dragUid;if(uid)moveCard(uid,z)}
document.querySelectorAll("[data-zone]").forEach(root=>{root.addEventListener("dragover",e=>{if(!e.target.closest(".solo-card")){e.preventDefault();root.classList.add("drag-over")}});root.addEventListener("dragleave",e=>{if(!root.contains(e.relatedTarget))root.classList.remove("drag-over")});root.addEventListener("drop",e=>{root.classList.remove("drag-over");if(!zones.includes(root.dataset.zone)||e.target.closest(".solo-card,.stack-display"))return;e.preventDefault();e.stopPropagation();const uid=e.dataTransfer?.getData("text/plain")||state.dragUid;if(uid){const targetZone=root.dataset.zone;if(targetZone==="battle"){const lane=e.target.closest(".battle-lane");let row;if(lane)row=Number(lane.dataset.battleRow)||0;else{const lanes=[...root.querySelectorAll(".battle-lane")];row=lanes.findIndex(el=>{const r=el.getBoundingClientRect();return e.clientY>=r.top&&e.clientY<=r.bottom});if(row<0){const upper=lanes[0]?.getBoundingClientRect();row=upper&&e.clientY>upper.bottom?1:0}}moveCard(uid,"battle",undefined,row)}else moveCard(uid,targetZone)}})});
function shuffleZone(z){const list=inZone(z);for(let i=list.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[list[i],list[j]]=[list[j],list[i]]}list.forEach((c,i)=>c.order=i+1);renderBoard();setStatus(zoneLabels[z]+"をシャッフルしました。")}
$("shuffle-deck").addEventListener("click",()=>shuffleZone("deck"));$("shuffle-territory").addEventListener("click",()=>shuffleZone("territoryDeck"));
function shuffleList(list){for(let i=list.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[list[i],list[j]]=[list[j],list[i]]}list.forEach((card,index)=>card.order=index+1)}
function quickStartDraw(){if(!state.selectedDeck)return;for(const card of state.instances){if(card.isToken)continue;const item=card.cardData||byItemId(card.itemId);const territory=idParts(card.itemId).kind==="territory"||isTerritory(item);card.zone=territory?"territoryDeck":"deck";card.faceUp=false;card.rotation=0;delete card.battleRow}shuffleList(inZone("deck"));shuffleList(inZone("territoryDeck"));let drawn=0;for(let i=0;i<7;i++){const deck=inZone("deck");const card=deck[deck.length-1];if(!card)break;card.zone="hand";card.faceUp=true;card.order=Date.now()+i;drawn++}renderBoard();setStatus("全てのカードをデッキおよび領土デッキに戻し、両方をシャッフルしてデッキから"+drawn+"枚引きました。") }
$("quick-start").addEventListener("click",quickStartDraw);
function rotateCard(c,deg){if(c.zone==="battle")c.rotation=c.rotation%180?0:90;else c.rotation=(c.rotation+deg+360)%360;renderBoard({fit:c.zone!=="battle"})}
function flipCard(c){c.faceUp=!c.faceUp;renderBoard()}
function openDetail(c){if(c.isToken){const root=$("detail-content");root.replaceChildren();const h=document.createElement("h2");h.textContent=c.tokenName||c.name;root.append(h);[["条件",c.tokenCondition],["ATK",c.tokenAtk],["DFN",c.tokenDfn]].forEach(([k,v])=>{const p=document.createElement("p");p.textContent=k+"："+(v||"—");root.append(p)});$("card-detail").showModal();return}const item=c.cardData||byItemId(c.itemId)||{};const root=$("detail-content");root.replaceChildren();const image=document.createElement("img");image.className="detail-card-image";const src=cardImage(item);if(src){image.src=src;image.alt=nameOf(item);root.append(image)}const title=document.createElement("h2");title.textContent=item&&nameOf(item)!=="カード"?nameOf(item):c.name;root.append(title);const fields=[["カード番号",item.card_id||item.territory_id],["読み",item.reading],["コスト",item.cost],["タイプ",item.card_type||item.territory_type],["種属",item.species],["ATK",item.atk],["DEF",item.def],["条件",Object.entries(item).filter(([k])=>/condition|条件|コンディション/i.test(k)).map(([,v])=>Array.isArray(v)?v.join("、"):v&&typeof v==="object"?JSON.stringify(v):String(v??"")).filter(Boolean).join("、")],["能力",item.effect_text],["公式キーワード",item.official_keywords]];for(const [label,value] of fields){if(value===undefined||value===null||String(value)==="")continue;const p=document.createElement("p"),b=document.createElement("strong"),span=document.createElement("span");b.textContent=label+"：";span.textContent=String(value);p.append(b,span);root.append(p)}const controls=document.createElement("div");controls.className="detail-actions";const flip=document.createElement("button");flip.textContent="表裏を切り替え";flip.onclick=()=>{flipCard(c);$("card-detail").close()};const rotate=document.createElement("button");rotate.textContent="90°回転";rotate.onclick=()=>{rotateCard(c,90);$("card-detail").close()};controls.append(flip,rotate);root.append(controls);$("card-detail").showModal()}
function createDragGhost(c,x,y){removeDragGhost();const ghost=document.createElement("div");ghost.className="drag-ghost";if(c.isToken)ghost.textContent=c.tokenName||c.name;else ghost.append(makeCardFace(c.cardData||byItemId(c.itemId),c.faceUp));ghost.style.left=x+"px";ghost.style.top=y+"px";document.body.append(ghost);state.dragGhost=ghost}function moveDragGhost(x,y){if(state.dragGhost){state.dragGhost.style.left=x+"px";state.dragGhost.style.top=y+"px"}}function removeDragGhost(){state.dragGhost?.remove();state.dragGhost=null}function pointerDown(e,c,el){if(e.pointerType!=="touch"&&e.pointerType!=="pen")return;state.pointerDrag={uid:c.uid,startX:e.clientX,startY:e.clientY,moved:false}}
function pointerMove(e){const p=state.pointerDrag;if(!p)return;if(Math.hypot(e.clientX-p.startX,e.clientY-p.startY)>9){p.moved=true;state.suppressCardClick=true;state.dragUid=p.uid;document.body.classList.add("touch-dragging");document.querySelector('[data-uid="'+p.uid+'"]')?.classList.add("dragging");const c=state.instances.find(x=>x.uid===p.uid);if(!state.dragGhost&&c)createDragGhost(c,e.clientX,e.clientY);moveDragGhost(e.clientX,e.clientY);const target=document.elementFromPoint(e.clientX,e.clientY)?.closest("[data-zone]");document.querySelectorAll(".drag-over").forEach(el=>el.classList.remove("drag-over"));if(target)target.classList.add("drag-over")}}
function pointerUp(e){const p=state.pointerDrag;if(!p)return;if(p.moved){const target=document.elementFromPoint(e.clientX,e.clientY);const card=target?.closest(".solo-card"),stack=target?.closest(".stack-display"),zone=target?.closest("[data-zone]");if(card&&card.dataset.uid!==p.uid){const targetCard=state.instances.find(x=>x.uid===card.dataset.uid);if(targetCard?.zone==="battle")moveCard(p.uid,"battle",undefined,Number(targetCard.battleRow)||0);else moveBefore(p.uid,card.dataset.uid)}else if(stack)moveCard(p.uid,stack.dataset.stack);else if(zone){const targetZone=zone.dataset.zone;if(targetZone==="battle"){const lane=target?.closest(".battle-lane");let row=lane?Number(lane.dataset.battleRow)||0:0;if(!lane){const lanes=[...zone.querySelectorAll(".battle-lane")];const index=lanes.findIndex(el=>{const r=el.getBoundingClientRect();return e.clientY>=r.top&&e.clientY<=r.bottom});row=index<0?0:index}moveCard(p.uid,"battle",undefined,row)}else moveCard(p.uid,targetZone)}else renderBoard()}state.pointerDrag=null;state.dragUid=null;removeDragGhost();document.querySelectorAll(".drag-over").forEach(el=>el.classList.remove("drag-over"));document.body.classList.remove("touch-dragging")}
function pointerCancel(){state.pointerDrag=null;state.dragUid=null;removeDragGhost();document.querySelectorAll(".drag-over").forEach(el=>el.classList.remove("drag-over"));document.body.classList.remove("touch-dragging")}
document.addEventListener("pointermove",pointerMove);document.addEventListener("pointerup",pointerUp);document.addEventListener("pointercancel",pointerCancel);
$("deck-position-top").addEventListener("click",()=>{const pending=state.pendingDeckReturn;state.pendingDeckReturn=null;$("deck-position-dialog").close();if(pending)moveCard(pending.uid,"deck","top")});$("deck-position-bottom").addEventListener("click",()=>{const pending=state.pendingDeckReturn;state.pendingDeckReturn=null;$("deck-position-dialog").close();if(pending)moveCard(pending.uid,"deck","bottom")});$("deck-position-shuffle").addEventListener("click",()=>{const pending=state.pendingDeckReturn;state.pendingDeckReturn=null;$("deck-position-dialog").close();if(pending)moveCard(pending.uid,"deck","shuffle")});$("deck-position-cancel").addEventListener("click",()=>{state.pendingDeckReturn=null;$("deck-position-dialog").close()});
function openStack(z){state.stackZone=z;$("stack-title").textContent=zoneLabels[z];renderStackItems();$("stack-detail").showModal()}
function renderPileItems(){const root=$("pile-card-list");if(!root)return;root.replaceChildren();for(const c of inZone("pile").slice().reverse()){const row=document.createElement("button");row.type="button";row.className="pile-card-item";row.setAttribute("aria-label",(c.name||"カード")+"の詳細を開く");const item=c.cardData||byItemId(c.itemId);const src=cardImage(item);if(src){const img=document.createElement("img");img.src=src;img.alt=nameOf(item);img.loading="lazy";img.referrerPolicy="no-referrer";row.append(img)}else{const missing=document.createElement("span");missing.className="pile-card-no-image";missing.textContent="画像なし";row.append(missing)}const title=document.createElement("span");title.className="pile-card-name";title.textContent=item?nameOf(item):c.name;row.append(title);row.addEventListener("click",()=>openDetail(c));root.append(row)}}
function renderStackItems(){const root=$("stack-items");root.replaceChildren();const list=inZone(state.stackZone).slice().reverse();for(const c of list){const row=document.createElement("div");row.className="stack-item";row.draggable=true;row.addEventListener("dragstart",e=>{state.dragUid=c.uid;e.dataTransfer.setData("text/plain",c.uid)});row.addEventListener("dragend",()=>state.dragUid=null);const img=document.createElement("img");const item=c.cardData||byItemId(c.itemId);if((inspectionFaceZones.has(state.stackZone)||!hiddenZones.has(state.stackZone))&&cardImage(item))img.src=cardImage(item);else img.className="mini-back";img.alt=item?nameOf(item):c.name;img.title="タップしてカード詳細を表示";img.addEventListener("click",()=>openDetail(c));const title=document.createElement("button");title.type="button";title.className="stack-item-name";title.textContent=item?nameOf(item):c.name;title.addEventListener("click",()=>openDetail(c));const actions=document.createElement("div");actions.className="stack-actions";const move=document.createElement("select");move.setAttribute("aria-label","移動先");zones.filter(z=>z!==state.stackZone).forEach(z=>move.add(new Option(zoneLabels[z],z)));const go=document.createElement("button");go.textContent="移動";go.onclick=()=>{moveCard(c.uid,move.value);renderStackItems()};const detail=document.createElement("button");detail.textContent="詳細";detail.onclick=()=>openDetail(c);const flip=document.createElement("button");flip.textContent="表裏";flip.onclick=()=>{flipCard(c);renderStackItems()};const rotate=document.createElement("button");rotate.textContent="90°";rotate.onclick=()=>{rotateCard(c,90);renderStackItems()};actions.append(move,go,detail,flip,rotate);row.append(img,title,actions);root.append(row)}}
$("hand-draw").addEventListener("click",()=>{const c=topCard("deck");if(c){c.faceUp=true;moveCard(c.uid,"hand")}});
$("add-token").addEventListener("click",()=>{const name=prompt("トークン名を入力してください","トークン");if(!name?.trim())return;const condition=prompt("条件（空欄可）","")??"";const atk=prompt("ATK","")??"";const dfn=prompt("DFN","")??"";state.instances.push({uid:crypto.randomUUID(),itemId:"token:"+crypto.randomUUID(),name:name.trim(),tokenName:name.trim(),tokenCondition:condition,tokenAtk:atk,tokenDfn:dfn,isToken:true,cardData:null,imageUrl:"",zone:"battle",battleRow:0,faceUp:true,rotation:0,order:Date.now()});renderBoard()});
$("share-toggle").addEventListener("click",()=>{document.body.classList.toggle("sharing");$("share-toggle").textContent=document.body.classList.contains("sharing")?"手札を表示":"手札を隠す"});
$("save-state").addEventListener("click",()=>{if(!state.selectedDeck)return setStatus("先にデッキを読み込んでください");const data={instances:state.instances.map(({uid,itemId,name,zone,faceUp,rotation,order,isToken,tokenName,tokenCondition,tokenAtk,tokenDfn,battleRow})=>({uid,itemId,name,zone,faceUp,rotation,order,isToken,tokenName,tokenCondition,tokenAtk,tokenDfn,battleRow})),life:state.life};localStorage.setItem("acgSoloBoard:"+state.selectedDeck,JSON.stringify(data));setStatus("盤面をこのブラウザーに保存しました。")});
$("restore-state").addEventListener("click",()=>{if(!state.selectedDeck)return setStatus("先にデッキを読み込んでください");const raw=localStorage.getItem("acgSoloBoard:"+state.selectedDeck);if(!raw)return setStatus("保存データがありません");try{const data=JSON.parse(raw);state.instances=(data.instances||[]).map(c=>({...c,cardData:byItemId(c.itemId)}));state.life=Number(data.life)||20;renderBoard();setStatus("盤面を復元しました。")}catch(e){setStatus("復元失敗："+e.message)}});
$("clear-board").addEventListener("click",()=>{if(confirm("盤面を初期化しますか？")){state.instances=[];state.life=20;renderBoard()}});
document.querySelectorAll("[data-counter]").forEach(b=>b.addEventListener("click",()=>{state.life=Math.max(0,state.life+Number(b.dataset.counter));renderBoard()}));

// Deck-builder-equivalent search filters (kept local to the solo-play page).
const soloFilterIds=["card-type","species","cost","condition","card-keyword","territory-keyword","card-effect","territory-effect"];
function soloSplit(v){return String(v||"").split(/[,、|｜\n]/).map(x=>x.trim()).filter(Boolean)}
function soloNorm(v){return String(v||"").toLowerCase().trim().replace(/\u3000/g," ")}
function soloCondition(item){return item.condition??item.conditions??item.card_condition??""}
function soloSelected(id){return [...document.querySelectorAll("#solo-"+id+"-filter input:checked")].map(x=>x.value)}
function soloCreateFilter(id,values){const root=$("solo-"+id+"-filter");if(!root)return;root.replaceChildren();[...new Set(values.map(String).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"ja",{numeric:true})).forEach(value=>{const label=document.createElement("label");const cb=document.createElement("input");cb.type="checkbox";cb.value=value;const span=document.createElement("span");span.textContent=value;label.append(cb,span);root.append(label)})}
function initSoloFilters(){const all=[...state.cards,...state.territories];soloCreateFilter("card-type",[...state.cards.map(x=>x.card_type),...state.territories.map(x=>x.territory_type)].flatMap(soloSplit));soloCreateFilter("pack",state.packLinks.map(row=>row.product_name??row["商品名"]??row["パック名"]??row["デッキ名"]??"").filter(v=>v&&v!=="アニマルカードゲーム公式プレイマット"&&v!=="領土セット"));soloCreateFilter("user-tag",state.userTags.map(x=>({id:x.id??x.tag_id,name:x.name??x.tag_name??x.label??""})).filter(x=>x.id&&x.name).map(x=>x.id+"::"+x.name));soloCreateFilter("species",all.flatMap(x=>soloSplit(x.species)));soloCreateFilter("cost",all.map(x=>x.cost));soloCreateFilter("condition",all.flatMap(x=>soloSplit(soloCondition(x))));soloCreateFilter("card-keyword",state.cards.flatMap(x=>soloSplit(x.official_keywords)));soloCreateFilter("territory-keyword",state.territories.flatMap(x=>soloSplit(x.official_keywords)));soloCreateFilter("card-effect",state.cards.flatMap(x=>soloSplit(x.official_effects)));soloCreateFilter("territory-effect",state.territories.flatMap(x=>soloSplit(x.official_effects)))}
function applySoloFilters(data){const q=$("card-search").value.trim().replace(/\u3000/g," ").split(/\s+/).filter(Boolean);const include=q.filter(x=>!x.startsWith("-")).map(soloNorm),exclude=q.filter(x=>x.startsWith("-")).map(x=>soloNorm(x.slice(1)));const types=soloSelected("card-type"),packs=soloSelected("pack"),userTags=soloSelected("user-tag").map(x=>x.split("::")[0]),species=soloSelected("species"),costs=soloSelected("cost"),conditions=soloSelected("condition"),ck=soloSelected("card-keyword"),tk=soloSelected("territory-keyword"),ce=soloSelected("card-effect"),te=soloSelected("territory-effect");const atkMode=$("solo-atk-condition").value,atkVal=$("solo-atk-value").value,defMode=$("solo-def-condition").value,defVal=$("solo-def-value").value;const condMode=$("solo-condition-match").value,keyMode=$("solo-keyword-match").value,effectMode=$("solo-effect-match").value;return data.filter(item=>{const territory=Boolean(item.territory_id);const type=territory?item.territory_type:item.card_type;const text=soloNorm([nameOf(item),item.reading,item.effect_text,soloCondition(item)].join(" "));if(!include.every(t=>text.includes(t))||!exclude.every(t=>!text.includes(t)))return false;if(types.length&&!soloSplit(type).some(v=>types.includes(v)))return false;if(packs.length){const id=String(item.card_id??"");const matched=state.packLinks.some(row=>{const name=String(row.product_name??row["商品名"]??row["パック名"]??row["デッキ名"]??"");const ids=String(row.card_ids??row["収録カードID"]??row["収録カードID（カンマ区切り）"]??row["カードID一覧"]??"").split(/[,，、;；\s]+/).filter(Boolean);return packs.includes(name)&&ids.includes(id)});if(territory||!matched)return false;}if(userTags.length){const ids=Array.isArray(item.user_tag_ids)?item.user_tag_ids.map(String):[];if(!userTags.some(id=>ids.includes(id)))return false;}if(species.length&&!soloSplit(item.species).some(v=>species.includes(v)))return false;if(costs.length&&!costs.includes(String(item.cost??"")))return false;const ctext=soloNorm(soloCondition(item));if(conditions.length){const hits=conditions.map(v=>ctext.includes(soloNorm(v)));if(condMode==="and"?!hits.every(Boolean):!hits.some(Boolean))return false}const keywords=soloSplit(item.official_keywords),effects=soloSplit(item.official_effects),sk=territory?tk:ck,se=territory?te:ce;if((ck.length||tk.length)&&!(territory?tk.length:ck.length))return false;if((ce.length||te.length)&&!(territory?te.length:ce.length))return false;if(sk.length&&(keyMode==="and"?!sk.every(v=>keywords.includes(v)):!sk.some(v=>keywords.includes(v))))return false;if(se.length&&(effectMode==="and"?!se.every(v=>effects.includes(v)):!se.some(v=>effects.includes(v))))return false;if(atkMode&&atkVal!==""&&(territory||!(atkMode==="gte"?Number(item.atk||0)>=Number(atkVal):Number(item.atk||0)<=Number(atkVal))))return false;if(defMode&&defVal!==""&&(territory||!(defMode==="gte"?Number(item.def||0)>=Number(defVal):Number(item.def||0)<=Number(defVal))))return false;return true})}
function sortSoloResults(data,value){if(!value||value==="source")return data;const [field,direction]=value.split("-");const key=item=>({id:item.card_id??item.territory_id??"",name:nameOf(item),type:item.card_type??item.territory_type??"",species:item.species??"",cost:item.cost,atk:item.atk,def:item.def}[field]??"");return data.map((item,index)=>({item,index})).sort((a,b)=>{const x=key(a.item),y=key(b.item);let n;if(["cost","atk","def"].includes(field)){const xm=x===""||x==null||!Number.isFinite(Number(x)),ym=y===""||y==null||!Number.isFinite(Number(y));if(xm||ym)n=xm===ym?0:(xm?1:-1);else n=Number(x)-Number(y)}else n=String(x).localeCompare(String(y),"ja",{numeric:true,sensitivity:"base"});if(!n)return a.index-b.index;return direction==="desc"?-n:n}).map(x=>x.item)}

function foldSoloSearchFilters(){document.querySelectorAll("#search-modal .filter").forEach(filter=>{if(filter.tagName==="DETAILS")return;const title=filter.querySelector(".filter-title");const summary=document.createElement("summary");summary.textContent=title?.textContent.trim()||"検索条件";const details=document.createElement("details");details.className="filter";details.open=false;details.append(summary);[...filter.childNodes].forEach(node=>{if(node!==title)details.append(node)});filter.replaceWith(details);});}
function renderSearch(){
  const root=$("card-results");
  root.replaceChildren();
  const results=window.runSoloCopiedSearch?window.runSoloCopiedSearch():[];
  const iconView=root.classList.contains("icon-view");
  const fragment=document.createDocumentFragment();
  results.forEach(item=>{
    const button=document.createElement("button");
    button.type="button";
    button.className="card-result";
    const src=cardImage(item);
    if(src){
      const img=document.createElement("img");
      img.src=src;img.alt=nameOf(item);img.loading="lazy";img.referrerPolicy="no-referrer";
      button.append(img);
    }else{
      const noImage=document.createElement("span");noImage.className="card-result-no-image";noImage.textContent="画像なし";button.append(noImage);
    }
    if(!iconView){
      const info=document.createElement("span");
      info.className="card-result-info";
      const title=document.createElement("strong");title.textContent=nameOf(item);
      const fields=[
        ["読み",item.reading],["コスト",item.cost],["タイプ",item.card_type||item.territory_type],
        ["種属",item.species],...(item.territory_id?[]:[["ATK",item.atk],["DEF",item.def]])
      ].filter(([,value])=>value!==undefined&&value!==null&&String(value)!=="");
      const detail=document.createElement("small");
      detail.textContent=fields.map(([label,value])=>label+"："+value).join(" ｜ ");
      const effect=document.createElement("small");
      effect.className="card-result-effect";
      effect.textContent=item.effect_text||"";
      info.append(title,detail);
      if(effect.textContent)info.append(effect);
      button.append(info);
    }
    button.onclick=()=>{
      const add=(position="battle")=>{
        const zone=position==="top"||position==="bottom"?"deck":"battle",list=inZone(zone);
        const order=position==="bottom"?Math.min(0,...list.map(x=>Number(x.order)||0))-1:Math.max(0,...list.map(x=>Number(x.order)||0))+1;
        state.instances.push({uid:crypto.randomUUID(),itemId:itemKey(item),name:nameOf(item),cardData:{...item},imageUrl:src,zone,faceUp:zone==="battle",rotation:0,order});
        renderBoard();
      };
      state.pendingSearchAdd=add;$("search-add-position").showModal();
    };
    fragment.append(button);
  });
  root.append(fragment);
  const count=$("card-result-count");
  if(count)count.textContent=results.length+"件";
}
foldSoloSearchFilters();$("card-search").addEventListener("input",renderSearch);$("card-sort").addEventListener("change",renderSearch);$("solo-grid-toggle").addEventListener("click",()=>{$("card-results").classList.toggle("icon-view");renderSearch()});$("solo-search-open").addEventListener("click",()=>$("search-modal").style.display="block");$("search-close-button").addEventListener("click",()=>$("search-modal").style.display="none");$("reset-button").addEventListener("click",()=>{$("search-modal").querySelectorAll("input[type=checkbox]").forEach(x=>x.checked=false);$("search-modal").querySelectorAll("select").forEach(x=>x.selectedIndex=0);$("search-modal").querySelectorAll("input[type=number]").forEach(x=>x.value="");renderSearch()});$("search-modal").addEventListener("change",e=>{if(e.target.matches("input,select"))renderSearch()});
$("search-add-top").addEventListener("click",()=>{const fn=state.pendingSearchAdd;state.pendingSearchAdd=null;$("search-add-position").close();if(fn)fn("top")});$("search-add-bottom").addEventListener("click",()=>{const fn=state.pendingSearchAdd;state.pendingSearchAdd=null;$("search-add-position").close();if(fn)fn("bottom")});$("search-add-battle").addEventListener("click",()=>{const fn=state.pendingSearchAdd;state.pendingSearchAdd=null;$("search-add-position").close();if(fn)fn("battle")});$("search-add-cancel").addEventListener("click",()=>{state.pendingSearchAdd=null;$("search-add-position").close()});
$("detail-close").addEventListener("click",()=> $("card-detail").close());$("stack-close").addEventListener("click",()=> $("stack-detail").close());

// Close native dialogs when the user clicks their backdrop, not their contents.
["deck-position-dialog","search-add-position","card-detail","stack-detail"].forEach(id=>{
  const dialog=$(id);
  if(!dialog)return;
  dialog.addEventListener("click",event=>{
    if(event.target===dialog)dialog.close();
  });
});

// The card search is a custom overlay rather than a native dialog.
$("search-modal").addEventListener("click",event=>{
  if(event.target.id==="search-modal")$("search-modal").style.display="none";
});
loadCardDatabase().catch(e=>setStatus("カード情報取得失敗："+e.message));
