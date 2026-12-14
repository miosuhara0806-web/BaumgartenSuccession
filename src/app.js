import { defaultContent, contentForRun } from './content/catalog.js';
import { createRun, transition, getCurrentText, getCurrentTextPage, getAvailableConversations, getAvailableChoices,
  isLegalParty, getOpponentParty, getCrisisAssignments, getTotalScore, getTheoRemaining,
  canUseTheo, canManualSave, validateRun, trialWasReached, buildEndingRecord, getMapReturnChatter } from './engine.js';
import { createStorage } from './storage.js';
import { chronicleView, sortChronicles } from './chronicles.js';

let content = defaultContent;
const app = document.querySelector('#app');
const roles = { melee:'近接', ranged:'遠隔', healer:'回復' };
const sourceLabels = { local:'現地の事実', commander:'指揮官の気づき', companion:'同行者の情報', theo:'テオの情報' };
const slotLabels = { auto:'オートセーブ', manual1:'手動セーブ 1', manual2:'手動セーブ 2', manual3:'手動セーブ 3' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const values = object => Object.values(object || {});
const sortedCharacters = () => values(content.characters).sort((a,b) => a.displayOrder-b.displayOrder);
const nameOf = id => content.characters[id]?.name || content.commanders[id]?.name || content.speakers?.[id]?.name || ({'support.theo':'テオ','support.chancellor':'宰相'}[id]) || '記録';
const regionName = id => content.regions[id]?.name || '王都出発前';
const character = id => content.characters[id];
const storage = createStorage({ validateRun:run => validateRun(run, contentForRun(run)), contentStatus:'reviewed' });
let run = null;
let reader = { schemaVersion:1, readTextKeys:[] };
let slots = { auto:null, manual1:null, manual2:null, manual3:null };
let revision;
let slotsRevision;
let title = true;
let showTitleIllustration = true;
let switchingTitle = false;
let ready = false;
let busy = false;
let error = '';
let pending = null;
let modal = null;
let renderedModal = null;
let toast = '';
let toastTimer;
let readingSession = '';
let readingHistory = [];
let readingPreviewIndex = null;
let chronicles = [];
let chronicleScreen = null;
let chronicleError = '';
let chroniclesLoading = false;
let chronicleScroll = 0;

function button(label, action, extra='', kind='') {
  return `<button type="button" class="button ${kind}" data-action="${action}" ${extra}>${label}</button>`;
}
function fixtureNote() {
  if(content.officialEnding)return '';
  return `<div class="fixture-note"><strong>${content.contentStatus === 'partial' ? esc(content.subtitle || 'アルバ章・検収版') : '旧版の仮データ周回'}</strong>${esc(content.fixtureNotice)}</div>`;
}
function readingSessionKey(state) {
  if (!state?.position) return '';
  const p=state.position;
  const suffix=(p.phase==='trial'||p.phase==='trialResult')?p.trialId
    :p.phase==='storyEvent'?p.eventId
    :p.phase==='chapterClosing'?p.regionId
    :p.phase==='conversation'?p.conversationId
    :p.phase==='theoReport'?p.investigationId
    :p.phase==='tutorial'?`${p.stage || ''}:${p.locationId || p.sceneId || ''}`
    :p.phase==='ending'?'ending'
    :p.sceneId || p.phase;
  return `${state.runId}:${p.phase}:${suffix || ''}`;
}
function syncReadingSession(state=run) {
  const key=readingSessionKey(state);
  if(key!==readingSession) {
    readingSession=key;
    readingHistory=[];
    readingPreviewIndex=null;
  }
}
function rememberReadingPage(state) {
  syncReadingSession(state);
  readingHistory.push(structuredClone(state));
  if(readingHistory.length>100) readingHistory.shift();
  readingPreviewIndex=null;
}
function canReadPrevious() {
  return readingPreviewIndex===null ? readingHistory.length>0 : readingPreviewIndex>0;
}
function readPrevious() {
  if(!readingHistory.length) return;
  if(readingPreviewIndex===null) readingPreviewIndex=readingHistory.length-1;
  else if(readingPreviewIndex>0) readingPreviewIndex--;
  render();
}
function readForward() {
  if(readingPreviewIndex===null) return;
  if(readingPreviewIndex<readingHistory.length-1) readingPreviewIndex++;
  else readingPreviewIndex=null;
  render();
}
function previousReadingButton() {
  return readingPreviewIndex===null && readingHistory.length
    ? button('← 前の文章へ','read-prev','','compact')
    : '';
}

function introductionLinks() {
  return values(content.regions).filter(region=>region.implemented).map(region=>{
    const links=region.trialIds.map((id,i)=>content.prologue&&(!run||!trialWasReached(id,run,content))?'':button(`${i<2?`小試練${i+1}`:'大試練'}の導入を読む`,'introduction',`data-id="${id}"`,'compact')).join('');
    return links?`<p class="small muted">${esc(region.name)}</p>${links}`:'';
  }).join('');
}
function introductionBlocks(sceneId) {
  const scene=content.scenes[sceneId];
  if(scene?.contentStatus!=='reviewPending' && scene?.presentation!=='novel') return [];
  return scene.blocks.map((_,blockIndex)=>getCurrentText({...run,position:{phase:'trial',sceneId,blockIndex}},content)).filter(Boolean);
}
// Audited presentation edits only: one-based paragraph -> one-based source newline.
// Keep the reviewed narration contrast and every paragraph boundary. Never edit blocks or read keys.
const introductionWrapJoins = {
  'anchoring.small2.introduction': {
    1:[1], 3:[1,2], 5:[1], 7:[1,2], 8:[1], 11:[1], 13:[1,2,3], 14:[1], 17:[1], 18:[1],
    20:[1], 21:[1], 25:[1,2], 27:[1,2], 28:[2], 29:[1], 31:[1], 33:[1],
    35:[1,2], 37:[1], 38:[1,2],
  },
  'hexerei.major.introduction': {
    1:[1,2], 2:[1], 3:[1], 4:[1,2,3], 6:[1,2,3], 8:[1,2,3], 10:[1,2,3],
    11:[1,2], 13:[1], 14:[1], 15:[1], 16:[1,2], 17:[1], 19:[1],
  },
};
function introductionParagraphText(sceneId, paragraph, paragraphNumber) {
  const joins=introductionWrapJoins[sceneId]?.[paragraphNumber];
  if(!joins) return paragraph;
  return paragraph.split('\n').map((line,index)=>(index&&!joins.includes(index)?'\n':'')+line).join('');
}
function introductionText(sceneId) {
  const paragraphs=introductionBlocks(sceneId).flatMap(block=>block.text.split('\n\n'));
  return `<article class="novel-text" aria-label="小説本文">${paragraphs.map((paragraph,index)=>`<p>${esc(introductionParagraphText(sceneId,paragraph,index+1))}</p>`).join('')}</article>`;
}
function introductionPanel() {
  const blocks=introductionBlocks(run.position.sceneId);
  const allRead=blocks.every(block=>reader.readTextKeys.includes(block.readKey));
  const someRead=blocks.some(block=>reader.readTextKeys.includes(block.readKey));
  const remainingRead=blocks.slice(run.position.blockIndex).every(block=>reader.readTextKeys.includes(block.readKey));
  return `<section class="dialogue-panel"><p class="small muted">導入小説</p>${introductionText(run.position.sceneId)}<div class="dialogue-actions"><span class="read-indicator">${allRead?'既読':someRead?'一部既読':'未読'}</span><div class="button-row"><button class="text-button small" data-action="skip" ${!remainingRead?'disabled':''}>既読スキップ</button>${button('読了して進む →','ack-introduction','','primary')}</div></div></section>`;
}
function introductionModal(trialId) {
  if(content.prologue&&(!run||!trialWasReached(trialId,run,content))) return null;
  const scene=content.scenes[content.trials[trialId]?.introductionSceneId];
  if(!scene) return null;
  return {title:scene.title,body:`<p class="small muted">導入小説<br>閲覧のみ。進行・得点・情報・既読は変更しません。</p>${introductionText(scene.id)}`,footer:button('閉じる','close-modal')};
}

function portrait(person, cls='') {
  const asset = content.portraits?.[person.id];
  if (asset) {
    return `<div class="portrait official-portrait ${cls}" style="--face-position:${esc(asset.position)}"><span class="portrait-fallback" aria-hidden="true">${esc(person.name.slice(0,1))}</span><img src="${esc(asset.src)}" alt="${esc(person.name)}の肖像"></div>`;
  }
  const commanderImages = {
    'commander.alphonse':'./src/assets/portraits/commander-alphonse.png',
    'commander.rosemond':'./src/assets/portraits/commander-rosemond.png'
  };
  if (cls === 'commander' && commanderImages[person.id]) {
    return `<div class="portrait commander has-image"><img src="${commanderImages[person.id]}" alt="${esc(person.name)}の肖像" width="502" height="753"></div>`;
  }
  return `<div class="portrait ${cls}" aria-label="${esc(person.name)}の仮画像枠"><span aria-hidden="true">${esc(person.name.slice(0,1))}</span><small>肖像 準備中</small></div>`;
}
// Shared by dialogue labels and rosters, including future ensemble conversations.
function faceIcon(id, fallback=null) {
  const fixed = {
    'commander.alphonse': {src:'./src/assets/portraits/commander-alphonse.png', commander:true},
    'commander.rosemond': {src:'./src/assets/portraits/commander-rosemond.png', commander:true},
    'support.king': {src:'./src/assets/kingdom-emblem.svg', emblem:true},
  };
  const asset=content.portraits?.[id] || defaultContent.portraits?.[id] || fixed[id] || fallback;
  if(!asset) return '';
  return `<span class="face-icon${asset.emblem?' emblem-icon':asset.commander?' commander-icon':''}" aria-hidden="true"><img src="${esc(asset.src)}" alt=""></span>`;
}
function speakerLabel(id) {
  return `<div class="speaker">${faceIcon(id)}<span>${esc(nameOf(id))}</span></div>`;
}
function member(person) {
  return `<div class="member">${faceIcon(person.id)}<span>${esc(person.name)}</span></div>`;
}
function notify(message) {
  toast=message;
  document.querySelector('#status').textContent=message;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(() => { toast=''; render(); },3500);
}
function positionLabel(state) {
  if (!state?.position) return '保存位置を確認できません';
  const p=state.position;
  const stateContent=contentForRun(state);
  const labels={ intro:'旅の導入',commanderSelection:'指揮官選択',tutorial:'消えた式典の飾り',draft:'同行者選抜',partyConfirmation:'同行者の最終確認',departure:'王都出発',map:'地図ホーム',chapterClosing:'地域の帰還会話',conversation:'同行者との会話',theoReport:'テオの調査報告',trialResult:'判断結果',storyEvent:'物語イベント',ending:'最終章',completed:'物語を読み終えた' };
  if (p.phase==='trial') return `${regionName(p.regionId)} / ${stateContent.trials[p.trialId]?.title || '試練'}`;
  return labels[p.phase] || p.phase;
}
function header() {
  return `<header class="app-header"><button class="brand" data-action="title"><img class="seal" src="./src/assets/icons/life-tree-48.png" width="38" height="38" alt="" aria-hidden="true"><span>バウムガルテン王国の継承戦</span></button><div class="header-tools"><span class="save-light">${busy?'保存中…':pending?'未保存':run?'自動保存済み':content.officialEnding?'BAUMGARTEN':'ALBA / PROTOTYPE'}</span><button class="text-button" data-action="saves" ${!ready?'disabled':''}>${title?'ロード':'セーブ / ロード'}</button></div></header>`;
}
function titleIllustrationPage() {
  return `<main class="title-entry title-illustration">
    <button type="button" class="title-enter" data-action="title-enter" aria-describedby="title-enter-hint">
      <picture>
        <source media="(orientation: portrait)" srcset="./src/assets/title-portrait.png" type="image/png">
        <img src="./src/assets/title-no-buttons.webp" width="1536" height="864" alt="バウムガルテン王国の継承戦">
      </picture>
      <span id="title-enter-hint">画面をタップして進む</span>
    </button>
  </main>`;
}
function titlePage() {
  return `<main class="title-entry title-page">
    <div class="palace-menu">
      <img class="menu-emblem" src="./src/assets/kingdom-emblem.svg" width="360" height="420" alt="">
      <h1 tabindex="-1">バウムガルテン王国の<span>継承戦</span></h1>
      <p class="lead">誰を連れているかで、<br>同じ国でも、見えるものが変わる。</p>
      <nav class="title-menu" aria-label="タイトルメニュー">
        ${button('<span>はじめから</span>','new',!ready?'disabled':'','primary')}
        ${button('<span>つづきから</span><small>オートセーブ</small>','continue',!slots.auto||!ready?'disabled':'')}
        ${button('<span>ロード</span><small>保存した旅を開く</small>','saves',!ready?'disabled':'')}
        ${chronicles.length?button('<span>王国史</span><small>過去の継承を読む</small>','chronicles',!ready?'disabled':''):''}
      </nav>
      ${chronicleError?`<p class="menu-note" role="status">${esc(chronicleError)} ${button('再読込み','chronicles-refresh','','compact')}</p>`:''}
      ${fixtureNote()}
      <p class="menu-note">2人の指揮官、8人の同行候補。<br>編成と情報、現場での判断から紡ぐストラテジーADV。</p>
      <p class="menu-note">名前のカードを開き、詳細から同行者を選びます。</p>
      ${button('タイトルイラストに戻る','title-illustration','','menu-back')}
    </div>
  </main>`;
}
async function switchTitleView(illustration) {
  if(!title || chronicleScreen || modal || switchingTitle || showTitleIllustration===illustration) return;
  switchingTitle=true;
  const animate=!window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const outgoing=app.querySelector('.title-entry');
  let incoming;
  try {
    if(animate && outgoing?.animate) {
      outgoing.inert=true;
      await outgoing.animate([{opacity:1},{opacity:0}],{duration:150,easing:'ease-in',fill:'forwards'}).finished;
    }
    showTitleIllustration=illustration;
    render();
    window.scrollTo({top:0,behavior:'instant'});
    incoming=app.querySelector('.title-entry');
    if(animate && incoming?.animate) {
      incoming.inert=true;
      await incoming.animate([{opacity:0},{opacity:1}],{duration:220,easing:'ease-out'}).finished;
    }
  } finally {
    if(outgoing) outgoing.inert=false;
    if(incoming) incoming.inert=false;
    switchingTitle=false;
  }
  incoming?.querySelector(illustration?'[data-action="title-enter"]':'h1')?.focus({preventScroll:true});
}
function pageHeading(kicker, heading, body='', actions='') {
  return `<div class="page-heading"><div><p class="eyebrow">${kicker}</p><h1>${heading}</h1>${body?`<p class="muted small">${body}</p>`:''}</div>${actions?`<div class="button-row">${actions}</div>`:''}</div>`;
}
function chronicleFacts(view) {
  return `<dl class="chronicle-facts">${[['クリア日時',view.date],['指揮官',view.commander],['即位者',view.sovereign],['最終継承点',view.score],['総合評価',view.rank]].map(([label,value])=>`<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
}
function chronicleText(label, text, turns = null) {
  if (!text) return '';
  const paragraphs=turns ? turns.map(turn=>`<div class="chronicle-turn">${turn.name?`<div class="chronicle-speaker">${esc(turn.name)}</div>`:''}${turn.paragraphs.map(p=>`<p>${esc(p)}</p>`).join('')}</div>`).join('')
    : text.split(/\n\s*\n/).map(p=>`<p>${esc(p)}</p>`).join('');
  return `<details class="panel chronicle-text"><summary>${esc(label)}</summary><div class="chronicle-prose" role="region" aria-label="${esc(label)}" tabindex="0">${paragraphs}</div></details>`;
}
function chroniclesPage() {
  const record=chronicles.find(r=>r.completionKey===chronicleScreen?.key);
  const retry=chronicleError?`<div class="notice" role="status">${esc(chronicleError)}${button('再読込み','chronicles')}</div>`:'';
  const heading=(title,back,action)=>`<div class="page-heading"><div><p class="eyebrow">王国に刻まれた、旅の記録。</p><h1 tabindex="-1">${title}</h1></div>${button(back,action)}</div>`;
  if (!record) {
    return `<main class="page chronicle-page">${heading('王国史','タイトルへ','chronicles-title')}${retry}${chroniclesLoading?'<p class="muted" role="status">王国史を読み込んでいます…</p>':''}<div class="chronicle-list">${chronicles.map(r=>`<article class="panel chronicle-card">${chronicleFacts(chronicleView(r))}${button('記録を読む →','chronicle-detail',`data-id="${esc(r.completionKey)}"`)}</article>`).join('')}</div>${!chronicles.length&&!chroniclesLoading?'<p>保存された完成記録はありません。</p>':''}</main>`;
  }
  const view=chronicleView(record);
  return `<main class="page chronicle-page">${heading('継承の記録','王国史一覧へ','chronicles-back')}<section class="panel">${chronicleFacts(view)}<h2>継承結果</h2><p>${esc(view.outcome)}</p><h2>旅の同行者</h2><ul>${view.party.map(p=>`<li>${esc(p.name)}</li>`).join('')}</ul><h2>各都市で採用した政策</h2><dl class="chronicle-policies">${view.policies.map(p=>`<div><dt>${esc(p.city)}</dt><dd>${esc(p.label)}</dd></div>`).join('')}</dl>${!view.policies.length?'<p class="muted">政策の記録はありません。</p>':''}<h2>統治傾向</h2><p>${esc(view.governance)}</p>${view.counts.length?`<p class="small muted">${view.counts.map(c=>`${esc(c.label)}：${c.count}`).join(' ／ ')}</p>`:''}</section><section class="chronicle-snapshots" aria-label="保存された物語">${chronicleText('終幕・エピローグ（保存本文）',view.epilogue)}${chronicleText('八人の談話（保存本文）',view.ensemble,view.ensembleTurns)}${!view.epilogue&&!view.ensemble?'<p class="muted">本文の記録はありません。</p>':''}</section>${button('王国史一覧へ','chronicles-back')}</main>`;
}
async function refreshChronicles() {
  try { chronicles=sortChronicles(await storage.listChronicles());chronicleError=''; }
  catch(e) { chronicleError=`王国史を読み込めませんでした。${e.message}`; }
}
async function openChronicles() {
  if (!title || chroniclesLoading) return;
  toast='';clearTimeout(toastTimer);
  chronicleScreen={};chroniclesLoading=true;render();
  await refreshChronicles();
  chroniclesLoading=false;render();window.scrollTo({top:0,behavior:'instant'});
  app.querySelector('.chronicle-page h1')?.focus?.({preventScroll:true});
}
function stepStrip(active) {
  return `<div class="step-strip">${['指揮官を選ぶ','同行者を選ぶ','両陣営を確認'].map((x,i)=>`<span class="${i===active?'current':''}">${String(i+1).padStart(2,'0')}　${x}</span>`).join('')}</div>`;
}
function commanderPage() {
  return `<main class="page">${stepStrip(0)}${pageHeading('旅を導く者','指揮官を選ぶ','ふたりは同じ問題を異なる角度から見つめます。能力値や、同じ判断への得点の差はありません。')}<div class="commander-grid">${values(content.commanders).map(c=>`<article class="panel commander-card">${portrait(c,'commander')}<div><p class="eyebrow">${c.id.endsWith('alphonse')?'人の心に、目を向ける':'国の仕組みに、目を向ける'}</p><h2>${esc(c.name)}</h2><p class="small muted">17歳 / ${c.id.endsWith('alphonse')?'聖騎士':'姫騎士'}</p><p class="small">${esc(c.profile)}</p><p class="small muted">${esc(c.perspective || '')}</p>${button('この指揮官で進む','select-commander',`data-id="${c.id}"`,'primary')}</div></article>`).join('')}</div></main>`;
}
function roleCounts() {
  const counts={melee:0,ranged:0,healer:0};
  run.partyIds.forEach(id=>counts[character(id).role]++);
  return counts;
}
function draftPage() {
  if (content.prologue) return `<main class="page prologue-draft">${pageHeading('王国を見るための同行者','同行者を4人選んでください','同行者は新しい視点や情報を伝えます。追加案や意見が常に最善とは限りません。最後に判断するのは主人公自身です。')}<div class="draft-toolbar"><div class="role-counts"><span>選択中 <b>${run.partyIds.length} / 4</b></span></div>${button('この4人で旅立つ','confirm-party',!isLegalParty(run.partyIds,content)?'disabled':'','primary')}</div><div class="card-grid">${sortedCharacters().map(c=>`<button type="button" class="character-card ${run.partyIds.includes(c.id)?'selected':''}" data-action="profile" data-id="${c.id}" aria-label="${esc(c.name)}の詳細${run.partyIds.includes(c.id)?'・選択中':''}">${portrait(c)}<div class="character-card-info"><div><h3>${esc(c.name)}</h3><p class="small muted">出身：${esc(regionName(c.originRegionId))}</p><p class="small">${esc(content.companionProfiles[c.id].summary)}</p><span class="text-button small">詳しく見る</span></div>${run.partyIds.includes(c.id)?'<span class="selected-mark">選択中</span>':''}</div></button>`).join('')}</div><p class="small muted">選ばなかった4人は、もう一方の候補と旅をします。旅の途中で同行者を変更することはできません。</p></main>`;
  const counts=roleCounts();
  return `<main class="page">${stepStrip(1)}${pageHeading('固定パーティの選抜','4人の同行者を選ぶ','カードをタップして人物を知り、詳細の「選ぶ」で編成します。枠が埋まったら、先に選んだ人物を外してください。')}<div class="draft-toolbar"><div class="role-counts">${content.partySelection === 'free' ? `<span>同行者<b>${run.partyIds.length} / 4</b></span><span>8人から自由に選択</span>` : Object.entries(roles).map(([id,label])=>`<span>${label}<b>${counts[id]} / ${id==='melee'?2:1}</b></span>`).join('')}</div>${button('両陣営を確認 →','confirm-party',!isLegalParty(run.partyIds,content)?'disabled':'')}</div><div class="card-grid">${sortedCharacters().map(c=>`<button type="button" class="character-card ${run.partyIds.includes(c.id)?'selected':''}" data-action="profile" data-id="${c.id}" aria-label="${esc(c.name)}のプロフィール${run.partyIds.includes(c.id)?'・選択済み':''}">${portrait(c)}<div class="character-card-info"><div><h3>${esc(c.name)}</h3><span class="role">${roles[c.role]} / ${c.age}歳</span></div>${run.partyIds.includes(c.id)?'<span class="selected-mark">同行</span>':''}</div></button>`).join('')}</div><p class="small muted" style="margin-top:22px">選ばれなかった4人は、もう一方の指揮官と旅立ちます。出発後は同行者を変更できません。</p></main>`;
}
function campPage() {
  if (content.prologue) return `<main class="page">${pageHeading('同行者の最終確認','同行者はこちらの4名でよろしいですか？','この4名と共に、王国各地を巡ります。旅の途中で同行者を変更することはできません。')}<div class="confirmation-grid">${sortedCharacters().filter(c=>run.partyIds.includes(c.id)).map(c=>`<article class="panel">${portrait(c)}<h2>${esc(c.name)}</h2></article>`).join('')}</div><div class="button-row end">${button('選び直す','back-draft')}${button('この4人に決定する','depart','','primary')}</div></main>`;
  const rival=values(content.commanders).find(c=>c.id!==run.commanderId);
  const camp=(label,leader,members)=>`<section class="panel"><p class="eyebrow">${label}</p><h2>${esc(leader.name)}</h2>${members.map(c=>`<div class="member-row">${member(c)}</div>`).join('')}</section>`;
  return `<main class="page">${stepStrip(2)}${pageHeading('出発の前に','両陣営の確認',content.partySelection === 'free' ? '選んだ4人と、残り4人がそれぞれの陣営になります。同行者はこの周回で固定です。' : 'それぞれ近接2人、遠隔1人、回復1人。同行者はこの旅の間、固定されます。')}<div class="camp-grid">${camp('あなたの陣営',content.commanders[run.commanderId],sortedCharacters().filter(c=>run.partyIds.includes(c.id)))}${camp('もう一方の陣営',rival,getOpponentParty(run,content))}</div><div class="button-row end">${button('選抜に戻る','back-draft')}${button('この編成で出発する →','depart','','primary')}</div></main>`;
}
function mapArt() {
  const image='./src/assets/kingdom-map.png';
  const description='バウムガルテン王国地図。中央のエーレンフェルスを環状都市アルバが囲み、西にアンカリング、東にヘクセレイ、南にルード。';
  return `<figure class="kingdom-map"><img class="map-art" src="${image}" width="1004" height="753" alt="${description}"></figure><details class="map-detail"><summary>地図を拡大して見る</summary><div class="map-detail-scroll" role="region" aria-label="原寸の王国地図。上下左右にスクロールできます" tabindex="0"><img src="${image}" width="1004" height="753" alt="${description}"></div></details>`;
}
function chapterStatus(id) { return run.chapterProgress[id]?.status || 'notStarted'; }
function mapReturnChatter() {
  const chatter = getMapReturnChatter(run, content);
  return chatter ? `<section class="map-chatter" aria-label="旅のひと言">${faceIcon(chatter.speakerId)}<div><p class="map-chatter-name">${esc(nameOf(chatter.speakerId))}</p><p class="map-chatter-text">「${esc(chatter.text)}」</p></div></section>` : '';
}
function mapPage() {
  const availableRegions=values(content.regions).filter(region=>region.implemented);
  const allDone=availableRegions.every(region=>chapterStatus(region.id)==='completed');
  const active=Object.entries(run.chapterProgress).find(([,p])=>p.status==='active')?.[0];
  const completed=values(content.regions).filter(r=>r.kind==='normal'&&chapterStatus(r.id)==='completed').length;
  const capitalReady=run.position.phase==='map'&&run.mode==='full'&&completed===4&&content.regions.ehrenfels?.implemented&&chapterStatus('ehrenfels')==='notStarted'&&values(content.storyEvents).filter(event=>event.trigger==='beforeFinal').every(event=>run.storyEvents[event.id]?.status==='completed');
  const regionButtons=values(content.regions).map(r=>{
    const status=chapterStatus(r.id);
    const available=r.implemented && (r.kind!=='final'||completed===4) && (!active||active===r.id||status==='completed');
    const sub=!r.implemented?'準備中':status==='completed'?'完了 · 記録を開く':status==='active'?'攻略中 · 続きへ':'未訪問 · 試練を開始';
    return `<button type="button" class="map-place ${available&&status!=='completed'?'ready':''} ${status==='completed'?'complete':''}" data-region="${r.id}" data-action="${status==='completed'?'record':'region'}" data-id="${r.id}" ${!available?'disabled':''}><strong>${esc(r.name)}</strong><small>${sub}</small></button>`;
  }).join('');
  return `<main class="page">${pageHeading('旅の現在地','王国を見渡す','地図から訪問地へ。旅の記録と、これまでに得た情報を確かめられます。')}${capitalReady?'<section class="notice" aria-label="王都解放のお知らせ"><strong>王都エーレンフェルスへの道が開かれました。</strong><br>四都市での試練を終え、いよいよ王位継承戦は最終局面へ。<br>王都で最後の試練に挑みましょう。</section>':''}${allDone?`<div class="notice"><strong>実装済み地域の試練が終了しました。</strong><br>${esc(content.completionNotice || '地図から各都市の記録を確認できます。セーブ・ロードも引き続き利用できます。王位の判定は行いません。')}</div>`:''}<div class="map-layout"><section class="map-board" aria-label="バウムガルテン王国の五地域">${mapArt()}<nav class="map-destinations" aria-label="訪問地と都市の記録">${regionButtons}</nav>${mapReturnChatter()}</section><aside class="map-sidebar"><section class="panel"><p class="eyebrow">${esc(nameOf(run.commanderId))}の旅</p><div class="stats"><div><div class="stat-label">継承点${content.contentStatus === 'fixture' ? ' · 仮配点' : ''}</div><div class="stat-value">${getTotalScore(run)}<span>/ 100</span></div></div><div><div class="stat-label">テオの調査</div><div class="stat-value">${getTheoRemaining(run)}<span>/ 2 回</span></div></div></div><p class="small muted">通常地域　${completed} / 4 完了</p></section><section class="panel"><h3>旅の同行者</h3>${sortedCharacters().filter(c=>run.partyIds.includes(c.id)).map(c=>`<div class="member-row">${member(c)}<button class="text-button small" data-action="profile" data-id="${c.id}">詳細</button></div>`).join('')}</section><section class="panel"><div class="info-tools">${button('情報メモ','memo')}${button('会話ログ','log')}${button('セーブ / ロード','saves')}</div><p class="small muted">記録された情報は「情報メモ」からいつでも確認できます。</p><h3 class="section-label">導入小説を読む</h3><div class="info-tools">${introductionLinks()}</div>${!content.hideMapRest&&getAvailableConversations(run,content).length?`<p class="section-label">ひと休み</p>${conversationButtons()}`:''}</section></aside></div><div style="margin-top:22px">${fixtureNote()}</div></main>`;
}
function conversationButtons() {
  return getAvailableConversations(run,content).map(c=>`<button class="bubble-button" data-action="conversation" data-id="${c.id}">${faceIcon(c.participantIds[0])}<span class="opinion-name">${esc(c.participantIds.map(nameOf).join('・'))}</span><span class="bubble-icon">話す</span></button>`).join('');
}
function trialSidebar() {
  if(readingPreviewIndex!==null) return '<aside class="trial-sidebar"><section class="panel"><h3>読み返し中</h3><p class="small muted">「次へ」で現在の進行へ戻れます。読み返し中は進行操作を行いません。</p></section></aside>';
  const decision=run.position.phase==='trial'&&run.position.stage==='decision';
  return `<aside class="trial-sidebar"><section class="panel"><h3>同行者の声</h3>${decision?`<div class="opinion-list">${conversationButtons() || '<p class="small muted">この場面で聞ける話はありません。</p>'}</div><p class="small muted">話を聞かずに判断へ進むこともできます。</p>`:`<div class="roster">${run.partyIds.map(id=>member(character(id))).join('')}</div>`}</section><section class="panel"><h3>旅の手帳</h3><div class="info-tools">${button('情報メモ','memo')}${button('会話ログ','log')}${button('導入小説を読む','introduction',`data-id="${run.position.trialId || run.position.returnPosition?.trialId || 'alba.small1'}"`)}</div><p class="small muted">記録された情報は「情報メモ」からいつでも確認できます。</p></section><section class="panel"><h3 class="theo-heading">${faceIcon('support.theo', {src:'./src/assets/portraits/companion-theo.png'})}<span>テオの調査</span></h3><p class="small">テオは王国の密偵。各地の記録や現地の情報を調べ、指揮官の判断を助ける人物です。ただし、政策の正解を教えてくれるわけではありません。</p><p class="small muted">調査は旅全体で合計2回まで、各都市の大試練で最大1回です。</p><p class="small muted">残り ${getTheoRemaining(run)} / 2 回</p>${decision&&content.trials[run.position.trialId]?.kind==='major'?(canUseTheo(run,content)?button('調査を頼む','theo','','wide'):`<p class="small">${run.theoInvestigations[run.position.regionId]?'この地域は調査済みです。報告は情報メモとログから確認できます。':'この旅の調査回数を使い切りました。'}</p>`):''}</section></aside>`;
}
function readingActions(page, nextLabel='次へ →') {
  const allRead=page.every(block=>reader.readTextKeys.includes(block.readKey));
  const someRead=page.some(block=>reader.readTextKeys.includes(block.readKey));
  const preview=readingPreviewIndex!==null;
  return `<div class="dialogue-actions"><span class="read-indicator">${allRead?'既読':someRead?'一部既読':'未読'}</span><div class="button-row"><button type="button" class="button" data-action="read-prev" ${!canReadPrevious()?'disabled':''}>← 前へ</button><button class="text-button small" data-action="skip" ${preview||!allRead?'disabled':''}>既読スキップ</button>${button(preview?'次へ →':nextLabel,preview?'read-forward':'ack-page','','primary')}</div></div>`;
}
function dialoguePanel(blocks, nextLabel='次へ →') {
  const page=Array.isArray(blocks)?blocks:[blocks].filter(Boolean);
  if (content.endingReading && run.position.phase === 'ending') {
    const turns=[];
    for (const block of page) {
      const last=turns.at(-1);
      if (last && last.speakerId===block.speakerId) last.text.push(block.text);
      else turns.push({speakerId:block.speakerId,text:[block.text]});
    }
    const text=turns.map(turn=>`<div class="dialogue-turn${turn.speakerId?'':' narration-turn'}">${turn.speakerId?speakerLabel(turn.speakerId):''}<div class="dialogue-text">${esc(turn.text.join('\n'))}</div></div>`).join('');
    return `<section class="dialogue-panel"><div class="dialogue-turns">${text}</div>${readingActions(page,nextLabel)}</section>`;
  }
  const multipleSpeakers=new Set(page.map(block=>block.speakerId || null)).size>1;
  const text=multipleSpeakers
    ? `<div class="dialogue-turns">${page.map(block=>`<div class="dialogue-turn${block.speakerId?'':' narration-turn'}">${block.speakerId?speakerLabel(block.speakerId):''}<div class="dialogue-text">${esc(block.text)}</div></div>`).join('')}</div>`
    : `${page[0]?.speakerId?speakerLabel(page[0].speakerId):''}<div class="dialogue-text">${page.map(block=>esc(block.text)).join('<br><br>')}</div>`;
  return `<section class="dialogue-panel">${text}${readingActions(page,nextLabel)}</section>`;
}
function conversationBlocks(startIndex=0) {
  const p=run?.position;
  if(p?.phase!=='conversation') return [];
  const conversation=content.conversations[p.conversationId];
  if(conversation?.participantIds.length!==1) return [];
  return conversation.blockIds.slice(startIndex).map((_,i)=>getCurrentText({
    ...run,position:{...p,blockIndex:startIndex+i},
  },content)).filter(Boolean);
}
function conversationPanel() {
  const blocks=conversationBlocks();
  const conversation=content.conversations[run.position.conversationId];
  const manuscript=conversation.presentation==='manuscript';
  const allRead=blocks.every(block=>reader.readTextKeys.includes(block.readKey));
  const remainingRead=conversationBlocks(run.position.blockIndex).every(block=>reader.readTextKeys.includes(block.readKey));
  const speaker=nameOf(manuscript?conversation.participantIds[0]:blocks[0].speakerId);
  const paragraphs=blocks.map(block=>manuscript
    ? `<p class="${block.speakerId?'speech':'narration'}" aria-label="${block.speakerId?esc(nameOf(block.speakerId))+'の台詞':'地の文'}">${esc(block.text)}</p>`
    : `<p>${esc(companionSpeechText(block.text))}</p>`).join('');
  return `<section class="dialogue-panel">${speakerLabel(manuscript?conversation.participantIds[0]:blocks[0].speakerId)}${manuscript?`<h2 class="conversation-title">${esc(conversation.title)}</h2>`:''}<div class="dialogue-text conversation-text${manuscript?' manuscript-text':''}" role="region" aria-label="${esc(speaker)}の会話" tabindex="0" data-conversation-id="${esc(run.position.conversationId)}">${paragraphs}</div><div class="dialogue-actions"><span class="read-indicator">${allRead?'既読':'未読'}</span><div class="button-row"><button class="text-button small" data-action="skip" ${!remainingRead?'disabled':''}>既読スキップ</button>${button('確認して戻る →','ack-conversation','','primary')}</div></div></section>`;
}
function companionSpeechText(text) {
  return text.startsWith('「') && text.endsWith('」') ? text.slice(1,-1) : text;
}
function assignments(choice) {
  const list=getCrisisAssignments(run,choice,content);
  return list.length?`<div class="assignment-list">${list.map(a=>`<div><b>${esc(nameOf(a.characterId))}</b>${esc(a.text)}</div>`).join('')}</div>`:'';
}
function choicesPanel() {
  const trial=content.trials[run.position.trialId];
  const back=previousReadingButton();
  return `<section>${back?`<div class="button-row" style="margin-bottom:14px">${back}</div>`:''}<div class="panel"><h2>${esc(trial.decisionHeading || (trial.interaction==='crisisPlan'?'作戦を組む':'判断を選ぶ'))}</h2><p class="small muted">${trial.interaction==='crisisPlan'?'3つの作戦は、いずれも4人全員が関与します。同行者の情報を確認し、作戦を一つ選んでください。':'同行者の声や情報メモを確認できます。選んだ案は、次の確認画面で確定します。'}</p>${trial.kind==='major'&&canUseTheo(run,content)?'<p class="small muted">大試練では「テオの調査」も利用できます。必要なら判断前に確認してください。</p>':''}${trial.kind==='major'?'<p class="small">ここで選ぶ政策は、現王への提出案です。この場で制度を実施するものではありません。</p>':''}</div><p class="section-label">${trial.interaction==='crisisPlan'?'作戦セット · 3 択':'提出できる案'}</p><div class="choice-list">${getAvailableChoices(run,content).map((c,i)=>`<button class="choice" data-action="choice" data-id="${c.id}"><span class="choice-head"><span class="choice-number">${String(i+1).padStart(2,'0')}</span><span class="choice-title">${esc(c.label)}</span></span>${c.description?`<div class="choice-description">${esc(c.description)}</div>`:''}${trial.interaction==='crisisPlan'?assignments(c):''}</button>`).join('')}</div></section>`;
}
function trialPage() {
  const p=run.position;
  const trial=content.trials[p.trialId || p.returnPosition?.trialId];
  const page=getCurrentTextPage(run,content);
  const block=page[0];
  const regionId=p.regionId || p.returnPosition?.regionId || trial?.regionId;
  const result=run.trialResults[p.trialId];
  const heading=p.phase==='theoReport'?'テオの調査報告':p.phase==='conversation'?'同行者の声':p.phase==='chapterClosing'?`${regionName(regionId)}からの帰還`:trial?.title || '王都からの旅立ち';
  let body='';
  if(p.phase==='theoReport' && content.investigations[p.investigationId]?.title) body+=`<h2>${esc(content.investigations[p.investigationId].title)}</h2>`;
  if(p.phase==='trialResult') {
    body+=`<div class="result-score"><div class="number">${result.awardedPoints}<small> / ${trial.maxPoints}</small></div><div><p>今回の継承点 <span class="small muted">${content.contentStatus === 'fixture' ? '（仮配点）' : '（正式配点）'}</span></p><p class="small muted">旅の合計 ${getTotalScore(run)} / 100 · 確定済み</p></div></div>`;
  }
  if(introductionBlocks(p.sceneId).length) body+=introductionPanel();
  else if(conversationBlocks().length) body+=conversationPanel();
  else if(block) body+=dialoguePanel(page);
  else if(p.phase==='trial'&&p.stage==='decision') body+=choicesPanel();
  else if(p.phase==='trialResult'&&p.stage==='done') {
    body+=`<section class="panel"><h2>判断を記録しました</h2><p class="small muted">評価の再表示で得点が増えることはありません。この区切りでセーブするか、次へ進めます。</p>${trial.interaction==='crisisPlan'?assignments(trial.choices.find(c=>c.id===result.choiceId)):''}<div class="button-row" style="margin-top:24px">${previousReadingButton()}${button(trial.kind==='major'?(content.scenes[content.regions[trial.regionId].closingSceneId]?.blocks.length?'帰還の会話へ →':'地図へ戻る →'):'次の試練へ →','next-trial','','primary')}${button('セーブ / ロード','saves')}</div></section>`;
  }
  if (p.phase==='trialResult') {
    const selected=trial.choices.find(c=>c.id===result.choiceId);
    if(selected.feedbackPending) body+='<div class="notice" data-feedback-pending>この選択の反応本文・評価理由は正式原稿待ちです。選択と正式配点のみ記録しています。</div>';
    if(selected.evaluationReason) body+=`<section class="panel"><h3>評価理由</h3><p class="memo-text">${esc(selected.evaluationReason)}</p></section>`;
  }
  const canReturn=(p.phase==='trial'&&p.stage==='decision')||(p.phase==='trialResult'&&p.stage==='done');
  return `<main class="page">${pageHeading(regionId?`${esc(regionName(regionId))} / 試練の記録`:'旅のはじまり',esc(heading),'',canReturn?button('地図へ一時帰還','return-map','', 'compact'):'')}${trial?`<div class="chapter-path">${content.regions[trial.regionId].trialIds.map((id,i)=>`<span class="${id===trial.id?'active':''}">${i<2?`小試練 ${i+1}`:'大試練'}</span>`).join('')}</div>`:''}<div class="trial-layout"><div class="trial-main">${body}<div style="margin-top:20px">${fixtureNote()}</div></div>${trialSidebar()}</div></main>`;
}
function storyEventCg(page) {
  const cg=content.scenes[run.position.sceneId]?.eventCg;
  if(!cg || !page.some(block=>cg.blockIds.includes(block.id))) return '';
  return `<figure class="event-cg"><img src="${esc(cg.src)}" alt="${esc(cg.alt)}" width="${cg.width}" height="${cg.height}" decoding="async"><p class="event-cg-fallback">序章の挿絵を読み込めませんでした。本文はそのまま読み進められます。</p></figure>`;
}
function endingPage() {
  const page=getCurrentTextPage(run,content),scene=content.scenes[run.position.sceneId];
  const cg=scene?.eventCgBySovereign?.[run.endingResult.sovereignId];
  let art='';
  if(cg) {
    const img=`<img src="${esc(cg.src)}" alt="${esc(cg.alt)}" width="${cg.width}" height="${cg.height}">`;
    const fallback='<p class="comic-fallback">戴冠式の挿絵を読み込めませんでした。本文はそのまま読み進められます。</p>';
    art=`<div class="coronation-reader"><details class="comic-zoom"><summary>拡大して見る</summary><div class="comic-zoom-scroll" role="region" aria-label="戴冠式の原画。上下左右にスクロールできます" tabindex="0"><figure class="comic-figure coronation-original">${img}${fallback}</figure></div></details><figure class="comic-figure coronation-fit">${img}${fallback}</figure></div>`;
  }
  const ensembleCg=scene?.ensembleCg;
  if (ensembleCg && page.some(block=>ensembleCg.blockIds.includes(block.id))) {
    art=`<figure class="event-cg ensemble-cg"><img src="${esc(ensembleCg.src)}" alt="${esc(ensembleCg.alt)}" width="${ensembleCg.width}" height="${ensembleCg.height}" decoding="async"><p class="event-cg-fallback">談話会の挿絵を読み込めませんでした。本文はそのまま読み進められます。</p></figure>`;
  }
  return `<main class="page story-page ending-page${content.endingReading?' ending-reading':''}">${pageHeading('終章',esc(scene?.title||'物語の終わり'))}${art}${page.length?dialoguePanel(page,run.position.sceneId===content.officialEnding.lastSceneId?'物語を閉じる':'次へ →'):'<p>終幕の記録を保存しています。</p>'}<div class="button-row reunion-tools">${button('セーブ / ロード','saves')}${button('会話ログ','log')}</div></main>`;
}
function finPage() {
  const marks=[[52,69],[25,24],[76,23],[22,84],[50,44]];
  return `<main class="fin-page" aria-label="王国年代記の最後の一頁"><div class="fin-map" aria-hidden="true"><img src="./src/assets/kingdom-map.png" alt="">${marks.map(([left,top])=>`<i class="fin-city" style="left:${left}%;top:${top}%"></i>`).join('')}</div><div class="fin-seal" aria-hidden="true"><img src="./src/assets/kingdom-emblem.svg" alt=""></div><div class="fin-copy"><h1>FIN</h1><p>BAUMGARTEN</p></div><div class="fin-actions">${button('タイトルへ戻る','fin-title')}</div><div class="fin-veil" aria-hidden="true"></div></main>`;
}
function storyPage() {
  const page=getCurrentTextPage(run,content);
  const block=page[0];
  const scene=content.scenes[run.position.sceneId];
  if(run.position.phase==='storyEvent' && scene?.reunionStage) return reunionPage(page,scene);
  if (content.prologue) {
    const event = run.position.phase === 'storyEvent';
    const rival=values(content.commanders).find(c=>c.id!==run.commanderId);
    const showParties=event || run.position.phase === 'departure';
    const parties=showParties?`<div class="camp-grid story-parties"><section class="panel"><h3>${esc(nameOf(run.commanderId))}の一行</h3>${run.partyIds.map(id=>member(character(id))).join('')}</section><section class="panel"><h3>${esc(rival.name)}の一行</h3>${getOpponentParty(run,content).map(member).join('')}</section></div>`:'';
    return `<main class="page story-page">${pageHeading(event?'旅の途中で':'継承戦の序章',esc(content.scenes[run.position.sceneId]?.title || '旅のはじまり'))}${parties}${storyEventCg(page)}${block?dialoguePanel(page):''}<div class="button-row">${button('会話ログ','log')}</div></main>`;
  }
  return `<main class="page" style="max-width:850px">${pageHeading('継承戦の序章',run.position.phase==='intro'?'旅のはじまり':'王都を発つ')} ${block?dialoguePanel(page):'<p>次の場面を準備しています。</p>'}<div class="button-row" style="margin-top:18px">${button('会話ログ','log')}</div><div style="margin-top:28px">${fixtureNote()}</div></main>`;
}
function reunionPage(page, scene) {
  const stage=scene.reunionStage;
  let body='';
  if(stage==='parties') {
    const rival=getOpponentParty(run,content);
    const parties=['commander.alphonse','commander.rosemond'].map(id=>content.commanders[id]).map(leader=>{
      const members=leader.id===run.commanderId?run.partyIds.map(character):rival;
      return `<section class="panel"><h2>${esc(leader.name)}の一行</h2>${members.map(member).join('')}</section>`;
    }).join('');
    body=`<p class="dialogue-text">${esc(page[0].text)}</p><div class="camp-grid story-parties">${parties}</div>${readingActions(page,scene.nextLabel)}`;
  } else if(stage==='comic') {
    const cg=scene.comic;
    const image=`<img src="${esc(cg.src)}" width="${cg.width}" height="${cg.height}" alt="${esc(cg.alt)}" decoding="async">`;
    body=`<div class="comic-reader"><details class="comic-zoom"><summary>拡大して読む</summary><div class="comic-zoom-scroll" role="region" aria-label="拡大した再会漫画。上下左右にスクロールできます" tabindex="0"><figure class="comic-figure">${image}<p class="comic-fallback">漫画を読み込めませんでした。次へ進むことができます。</p></figure></div></details><figure class="comic-figure comic-fit">${image}<p class="comic-fallback">漫画を読み込めませんでした。次へ進むことができます。</p></figure></div>${readingActions(page,scene.nextLabel)}`;
  } else body=dialoguePanel(page,scene.nextLabel);
  return `<main class="page story-page reunion-page${stage==='comic'?' comic-page':''}">${pageHeading('双子の再会 ― 街道沿いの宿場',esc(scene.title))}${body}<div class="button-row reunion-tools">${button('セーブ / ロード','saves')}${button('会話ログ','log')}</div></main>`;
}
function tutorialPage() {
  const p=run.position, t=run.tutorial;
  const page=getCurrentTextPage(run,content);
  const block=page[0];
  const locations=values(content.prologue.tutorial.locations);
  const controls=p.stage==='investigate'?`<section class="panel"><h2>調査する場所</h2><div class="button-row">${locations.map(l=>button(`${esc(l.name)}${t.investigatedLocationIds.includes(l.id)?' · 調査済み（再確認）':''}`,'tutorial-location',`data-id="${l.id}"`)).join('')}</div><p class="small muted">3地点をすべて調査した後に判断できます。調査済みの場所も再確認できます。</p><h2>式典飾りはどこにある？</h2><div class="tutorial-choices">${[['a','A. 王城倉庫'],['b','B. 西棟の保管場所'],['c','C. 式典会場']].map(([id,label])=>button(label,'tutorial-choice',`data-id="${id}" ${t.judgmentUnlocked?'':'disabled'}`)).join('')}</div></section>`:'';
  return `<main class="page story-page">${pageHeading('序章の調査','消えた式典の飾り',`調査済み ${t.investigatedLocationIds.length} / 3 地点 · 誤答のペナルティはありません。`)}${block?dialoguePanel(page):controls}<div class="button-row">${button('会話ログ','log')}</div></main>`;
}
function profileModal(id) {
  const c=character(id), selected=run?.partyIds.includes(id);
  const choosing=!title&&run?.position.phase==='draft';
  const full=choosing&&!selected&&(content.partySelection === 'free' ? run.partyIds.length >= 4 : roleCounts()[c.role]>=(c.role==='melee'?2:1));
  const profile=content.companionProfiles?.[id];
  if(profile) return { title:c.name, large:true, body:`<div class="profile-layout official-profile">${portrait(c,'full-portrait')}<div><p class="eyebrow">${c.age}歳 / 出身：${esc(regionName(c.originRegionId))}</p><h3>人物紹介</h3><p class="profile-text">${esc(profile.profile)}</p><h3>旅で活きる視点</h3><p class="profile-text">${esc(profile.perspective)}</p><h3>本人の一言</h3><p class="profile-text">${esc(profile.quote)}</p>${full?'<div class="notice">同行者は4名まで選べます。</div>':''}</div></div>`,footer:choosing?button(selected?'選択を外す':'同行者に選ぶ','toggle-party',`data-id="${id}" ${full?'disabled':''}`,selected?'':'primary'):button('閉じる','close-modal') };
  return { title:c.name, body:`<div class="profile-layout">${portrait(c)}<div><p class="eyebrow">${roles[c.role]} / ${c.age}歳 / ${esc(c.gender)}</p><dl class="profile-meta"><dt>出身</dt><dd>${esc(regionName(c.originRegionId))}</dd><dt>活動地域</dt><dd>${esc(c.activityRegionIds.map(regionName).join('・'))}</dd><dt>得意分野</dt><dd>${esc(c.expertise.join('・'))}</dd></dl></div></div><p class="profile-text">${esc(c.profile)}</p><h3 class="section-label">主な関係性</h3><p class="small">${esc(c.relationships.join(' / '))}</p>${full?'<div class="notice">同行者の枠は埋まっています。先に選択済みの人物を外してください。</div>':''}`, footer:choosing?button(selected?'同行者から外す':'同行者に選ぶ','toggle-party',`data-id="${id}" ${full?'disabled':''}`,selected?'':'primary'):button('閉じる','close-modal') };
}
function memoBody(regionId) {
  const acquired=Object.keys(run?.acquiredInformation || {}).map(id=>content.information[id]).filter(i=>i&&(!regionId||i.regionId===regionId));
  if(!acquired.length) return '<p class="empty">この周回では、まだ情報を取得していません。</p>';
  return Object.entries(sourceLabels).map(([kind,label])=>{
    const items=acquired.filter(i=>i.sourceKind===kind);
    return items.length?`<section class="info-group"><h3>${esc(content.informationSourceLabels?.[kind] || label)}</h3>${items.map(i=>{
      const sources=run.acquiredInformation[i.id].sources || [];
      const sourceNames=sources.map(s=>{
        const convo=content.conversations[s.id];
        const block=content.textBlocks[s.id];
        return convo?convo.participantIds.map(nameOf).join('・'):s.kind==='investigation'?'テオ':block?.speakerId?nameOf(block.speakerId):i.sourceActorId?nameOf(i.sourceActorId):'現地';
      });
      return `<article class="info-item">${i.title?`<strong>${esc(i.title)}</strong><br>`:''}<div class="memo-text">${esc(i.summary)}</div><small>出典：${esc(i.sourceLabel || [...new Set(sourceNames.length?sourceNames:[i.sourceActorId?nameOf(i.sourceActorId):'現地の確認'])].join(' / '))} · ${esc(regionName(i.regionId))}</small></article>`;
    }).join('')}</section>`:'';
  }).join('');
}
function recordModal(id) {
  const region=content.regions[id];
  const major=region.trialIds.map(t=>content.trials[t]).find(t=>t.kind==='major');
  const r=run.trialResults[major.id];
  const policy=major.choices.find(c=>c.id===r.choiceId);
  return { title:`${region.name}の記録`, large:true, body:`${fixtureNote()}<div class="record-summary">${region.trialIds.map((trialId,i)=>`<section class="panel"><h3>${i<2?`小試練 ${i+1}`:'大試練'}</h3><strong>${run.trialResults[trialId].awardedPoints}</strong><span class="muted small"> / ${content.trials[trialId].maxPoints}</span><p class="small" style="margin-top:8px">${esc(content.trials[trialId].choices.find(c=>c.id===run.trialResults[trialId].choiceId).label)}</p></section>`).join('')}</div><section class="record-policy"><h3>現王への提出政策</h3><p>${esc(policy.label)}</p><p class="small muted">政策を提出した記録です。制度の実施や、王位の継承を確定するものではありません。</p></section><h3>この地域で得た情報</h3>${memoBody(id)}`, footer:button('地図に戻る','close-modal') };
}
function logModal() {
  const entries=[...(run?.recentDialogueLog || [])];
  const current=conversationBlocks(run?.position.blockIndex);
  if(!current.length && run) {
    const block=getCurrentText(run,content);
    if(block) current.push(block);
  }
  for(const block of current) if(entries.at(-1)?.readKey!==block.readKey) entries.push({...block,sceneId:run.position.sceneId});
  const groups=[];
  for(const entry of entries.slice(-200)) {
    const id=entry.textId || entry.id;
    const conversation=values(content.conversations).find(c=>c.blockIds.includes(id)&&c.sceneIds.includes(entry.sceneId));
    const index=conversation?.blockIds.indexOf(id);
    const previous=groups.at(-1);
    if(conversation && previous?.conversationId===conversation.id && previous.sceneId===entry.sceneId && previous.speakerId===entry.speakerId && index>previous.lastIndex) {
      previous.entries.push(entry);previous.lastIndex=index;
    } else groups.push({conversationId:conversation?.id,sceneId:entry.sceneId,speakerId:entry.speakerId,lastIndex:index,entries:[entry]});
  }
  const markup=groups.map(group=>{
    const manuscript=content.conversations[group.conversationId]?.presentation==='manuscript';
    const label=manuscript&&!group.speakerId?'地の文':nameOf(group.speakerId);
    const paragraphs=group.entries.map(e=>`<p>${esc(!manuscript && group.conversationId && content.characters[group.speakerId] ? companionSpeechText(e.text) : e.text)}</p>`).join('');
    return `<article class="log-entry"><strong>${esc(label)}</strong>${paragraphs}</article>`;
  }).join('');
  return { title:'会話ログ', body:entries.length?`<p class="small muted">この周回の直近200発言。閲覧では情報の取得や採点を行いません。</p>${markup}`:'<p class="empty">まだ表示された会話はありません。</p>',footer:button('閉じる','close-modal') };
}
function slotSummary(slot) {
  if(!slot) return '<p class="muted">空のスロット</p>';
  try {
    validateRun(slot.run,contentForRun(slot.run));
    const state=slot.run;
    const edition=state.contentVersion===defaultContent.contentVersion ? esc(defaultContent.subtitle) : contentForRun(state).enforceChoiceScores ? '前回検収版・正式配点を保持' : '旧版の仮データ周回・得点を保持';
    return `<p class="small muted">${edition}</p><p>${esc(nameOf(state.commanderId))} / ${esc(positionLabel(state))}</p><p class="muted">同行者：${state.partyIds.length?esc(state.partyIds.map(nameOf).join('・')):'選抜前'}</p><p class="muted">継承点 ${getTotalScore(state)} / 100　·　テオ ${getTheoRemaining(state)} / 2 回</p>`;
  } catch { return '<p class="muted">この保存データは確認が必要です。ロード時に検証します。</p>'; }
}
function savesModal() {
  const canSave=!title&&run&&canManualSave(run,content)&&!pending&&readingPreviewIndex===null;
  return { title:title?'旅の記録をロード':'セーブ / ロード', large:true, body:`<p class="small muted">このブラウザに保存します。手動セーブは地図や試練の区切り、再会漫画のイベント中に使えます。ロードすると選んだ地点へ戻り、オートセーブも更新されます。</p>${Object.entries(slotLabels).map(([id,label])=>`<section class="save-slot"><div class="save-slot-header"><h3>${label} ${id==='auto'?'<span class="save-badge">AUTO</span>':''}</h3><time class="small muted">${slots[id]?.savedAt?esc(new Date(slots[id].savedAt).toLocaleString('ja-JP')):''}</time></div>${slotSummary(slots[id])}<div class="button-row">${id!=='auto'?button('ここに保存','save-slot',`data-id="${id}" ${!canSave?'disabled':''}`,'compact'):''}${button('ロード','load-slot',`data-id="${id}" ${!slots[id]?'disabled':''}`,'compact')}${button('削除','delete-slot',`data-id="${id}" ${!slots[id]?'disabled':''}`,'compact danger')}</div></section>`).join('')}`, footer:button('閉じる','close-modal') };
}
function modalMarkup() {
  if(!modal) return '';
  return `<div class="modal-backdrop"><section role="dialog" aria-modal="true" aria-labelledby="modal-title" class="modal ${modal.large?'large':''}"><header class="modal-header"><h2 id="modal-title">${esc(modal.title)}</h2><button class="modal-close" data-action="close-modal" aria-label="閉じる">×</button></header><div class="modal-body">${modal.body}</div><footer class="modal-footer">${modal.footer||button('閉じる','close-modal')}</footer></section></div>`;
}
function render() {
  const active=document.activeElement;
  const previousConversation=app.querySelector('.conversation-text');
  const conversationScrollId=previousConversation?.dataset?.conversationId;
  const conversationScrollTop=previousConversation?.scrollTop || 0;
  const focusData=active?.dataset?.action?{action:active.dataset.action,id:active.dataset.id}:null;
  const modalScrollTop=modal && modal===renderedModal ? app.querySelector('[role="dialog"]')?.scrollTop || 0 : 0;
  const liveRun=run;
  if(liveRun && !title) syncReadingSession(liveRun);
  const previewRun=readingPreviewIndex===null?null:readingHistory[readingPreviewIndex];
  if(previewRun) run=previewRun;
  let body='';
  if(title&&chronicleScreen) body=chroniclesPage();
  else if(title||!run) body=showTitleIllustration?titleIllustrationPage():titlePage();
  else {
    switch(run.position.phase) {
      case 'commanderSelection': body=commanderPage(); break;
      case 'draft': body=draftPage(); break;
      case 'partyConfirmation': body=campPage(); break;
      case 'map': body=mapPage(); break;
      case 'tutorial': body=tutorialPage(); break;
      case 'storyEvent': body=content.prologue?storyPage():trialPage(); break;
      case 'intro': case 'departure': body=storyPage(); break;
      case 'ending': body=content.officialEnding?endingPage():trialPage(); break;
      case 'completed': body=content.officialEnding?finPage():trialPage(); break;
      default: body=trialPage();
    }
  }
  if(previewRun) run=liveRun;
  const atFin=!title&&run?.position.phase==='completed'&&content.officialEnding;
  const standaloneTitle=title&&!chronicleScreen;
  app.innerHTML=(atFin||standaloneTitle?'':header())+(error?`<div class="error-banner" role="alert"><p>${esc(error)}</p><div class="button-row">${button('再試行','retry','', 'compact')}${ready?button('保存済みをロード','saves','','compact'):''}</div></div>`:'')+body+(!title&&!atFin?`<footer class="footer-note">${content.officialEnding?'バウムガルテン王国の継承戦':'バウムガルテン王国の継承戦 / v0.3 基盤試作 · 正式な王国史は作成されません。'}</footer>`:'')+modalMarkup()+(!atFin&&toast?`<div class="toast" role="status">${esc(toast)}</div>`:'')+(busy?'<div class="busy-corner" role="status">保存しています…</div>':'');
  if(busy) app.querySelectorAll('button').forEach(b=>b.disabled=true);
  const conversationText=app.querySelector('.conversation-text');
  if(conversationScrollId && conversationText?.dataset?.conversationId===conversationScrollId) {
    conversationText.scrollTop=conversationScrollTop;
    if(active===previousConversation) conversationText.focus({preventScroll:true});
  }
  if(modal) {
    app.querySelectorAll(':scope > :not(.modal-backdrop):not(.toast):not(.busy-corner)').forEach(el=>el.inert=true);
    const dialog=app.querySelector('[role="dialog"]');
    dialog.scrollTop=modalScrollTop;
    const selector=focusData?`[data-action="${CSS.escape(focusData.action)}"]${focusData.id?`[data-id="${CSS.escape(focusData.id)}"]`:''}`:'';
    (selector&&dialog.querySelector(selector) || dialog.querySelector('button:not(:disabled)'))?.focus({preventScroll:true});
  } else if(focusData) {
    app.querySelector(`[data-action="${CSS.escape(focusData.action)}"]${focusData.id?`[data-id="${CSS.escape(focusData.id)}"]`:''}`)?.focus({preventScroll:true});
  }
  renderedModal=modal;
}
function confirmDialog(heading,body,onConfirm,label='確定する') {
  const previous=modal;
  modal={title:heading,body,footer:button('取り消す','cancel-confirm')+button(label,'accept-confirm','','primary'),onConfirm,onCancel:()=>{modal=previous;render();}};
  render();
}
async function refreshSlots() {
  // A displayed slot list has its own observed revision. Loading may deliberately
  // replace the active run, but must never silently adopt a newer database on retry.
  const observed=await storage.getRevision();
  const latest=await storage.listSlots();
  slots=latest; slotsRevision=observed;
}
async function transact(work, {after,message}={}) {
  if(busy) return;
  busy=true; error=''; render();
  let result;
  try {
    result=await work();
  } catch(e) {
    error=`保存・読込みを完了できませんでした。${e.message}\n${/revision|conflict|競合|別のタブ/i.test(e.message)||e.code==='REVISION_CONFLICT'?'別のタブで更新された可能性があります。保存済みをロードしてから操作を再開してください。':'画面と進行は保持しています。再試行できます。'}`;
    pending={work,after,message};
    busy=false;render();return;
  }
  // Past this point the write has committed. A view-refresh failure must never
  // turn the completed write into another mutation/retry.
  pending=null;
  try {
    if(result?.revision!==undefined) revision=result.revision;
    if(result?.readerProfile) reader=result.readerProfile;
    if(after) after(result);
    if(message) notify(message);
    await refreshSlots();
    if(!result?.readerProfile) reader=await storage.getReaderProfile();
  } catch(e) {
    error=`保存処理は完了しましたが、一覧・既読の表示更新に失敗しました。${e.message}\n再試行では表示だけを更新します。`;
  } finally { busy=false; render(); }
}
async function perform(action) {
  if(busy||pending||readingPreviewIndex!==null) return;
  const oldPhase=run.position.phase;
  const oldScene=run.position.sceneId;
  const page=action.type==='ACK_PAGE'?getCurrentTextPage(run,content):[];
  const pageSnapshot=action.type==='ACK_PAGE'?structuredClone(run):null;
  const block=action.type==='ACK_TEXT'?getCurrentText(run,content):null;
  const blocks=action.type==='ACK_INTRODUCTION'
    ? introductionBlocks(oldScene).slice(run.position.blockIndex)
    : action.type==='ACK_CONVERSATION' ? conversationBlocks(run.position.blockIndex)
    : action.type==='ACK_PAGE' ? page : block?[block]:[];
  let next;
  try {
    if(action.type==='ACK_PAGE') {
      if(!blocks.length) return;
      next=run;
      for(const entry of blocks) {
        if(getCurrentText(next,content)?.id!==entry.id) throw new Error('文章の表示位置が一致しません。');
        next=transition(next,{type:'ACK_TEXT'},content);
      }
    } else if(action.type==='ACK_INTRODUCTION') {
      if(run.position.phase!=='trial' || run.position.stage!=='intro' || !blocks.length) return;
      next=run;
      for(const entry of blocks) {
        if(getCurrentText(next,content)?.id!==entry.id) throw new Error('導入の読了位置が一致しません。');
        next=transition(next,{type:'ACK_TEXT'},content);
      }
    } else if(action.type==='ACK_CONVERSATION') {
      if(!blocks.length) return;
      next=run;
      for(const entry of blocks) {
        if(getCurrentText(next,content)?.id!==entry.id) throw new Error('会話の確認位置が一致しません。');
        next=transition(next,{type:'ACK_TEXT'},content);
      }
    } else next=transition(run,action,content);
  }
  catch(e) { notify(e.message); render(); return; }
  if(pageSnapshot) rememberReadingPage(pageSnapshot);
  run=next;
  const expectedRevision=revision;
  const readTextKeys=blocks.map(entry=>entry.readKey);
  const finishing=content.officialEnding&&next.position.phase==='ending'&&next.position.sceneId===content.officialEnding.lastSceneId&&!getCurrentText(next,content);
  if(finishing) {
    const record=buildEndingRecord(next,content);
    await transact(()=>storage.recordCompletion(next,record,{expectedRevision,readTextKeys}),{after:result=>{run=result.run;}});
    if (!pending && run.position.phase==='completed') { await refreshChronicles();render(); }
  } else await transact(()=>storage.commitAuto(next,{expectedRevision,readTextKeys}));
  if(oldPhase!==run.position.phase || oldScene!==run.position.sceneId) window.scrollTo({top:0,behavior:'instant'});
}
async function load(id) {
  modal=null;
  const expectedRevision=slotsRevision;
  await transact(()=>storage.loadSlot(id,{expectedRevision}),
    {after:result=>{content=contentForRun(result.run);run=result.run;title=false;chronicleScreen=null;readingSession='';syncReadingSession();},message:'保存した地点から再開しました。'});
}
async function openSaves() {
  try { await refreshSlots(); modal=savesModal(); render(); }
  catch(e) { error=e.message; render(); }
}
async function startNew() {
  modal=null;
  const next=createRun(defaultContent);
  const expectedRevision=slotsRevision;
  await transact(()=>storage.commitAuto(next,{expectedRevision}),
    {after:()=>{content=defaultContent;run=next;title=false;chronicleScreen=null;},message:'新しい旅を記録しました。'});
}
async function skipRead() {
  if(busy||pending||readingPreviewIndex!==null) return;
  const conversation=conversationBlocks(run.position.blockIndex);
  if(conversation.length) {
    if(conversation.every(block=>reader.readTextKeys.includes(block.readKey))) await perform({type:'ACK_CONVERSATION'});
    return;
  }
  const introduction=introductionBlocks(run.position.sceneId).slice(run.position.blockIndex);
  if(introduction.length) {
    if(introduction.every(block=>reader.readTextKeys.includes(block.readKey))) await perform({type:'ACK_INTRODUCTION'});
    return;
  }
  const initialPhase=run.position.phase;
  let skipped=0;
  while(!pending && run.position.phase===initialPhase) {
    const block=getCurrentText(run,content);
    if(!block||!reader.readTextKeys.includes(block.readKey)) break;
    await perform({type:'ACK_TEXT'});
    skipped++;
    if(skipped>=200) break;
  }
  notify('既読の文章を進めました。未読の文章・新しい場面・選択では止まります。'); render();
}
async function handle(action,id) {
  if(busy) return;
  if(pending&&!['saves','load-slot','accept-confirm','cancel-confirm','close-modal','retry','memo','log','profile'].includes(action)) return;
  switch(action) {
    case 'title-enter': await switchTitleView(false); break;
    case 'title-illustration': await switchTitleView(true); break;
    case 'fin-title': if(run?.position.phase==='completed'&&content.officialEnding){title=true;showTitleIllustration=false;modal=null;chronicleScreen=null;readingSession='';readingHistory=[];readingPreviewIndex=null;await refreshChronicles();render();} break;
    case 'chronicles': await openChronicles(); break;
    case 'chronicle-detail':
      if(title&&chronicles.some(r=>r.completionKey===id)) {chronicleScroll=window.scrollY||0;chronicleScreen={key:id};render();window.scrollTo({top:0,behavior:'instant'});app.querySelector('.chronicle-page h1')?.focus?.({preventScroll:true});} break;
    case 'chronicles-back': if(title) {chronicleScreen={};render();window.scrollTo({top:chronicleScroll,behavior:'instant'});} break;
    case 'chronicles-title': if(title) {chronicleScreen=null;render();window.scrollTo({top:0,behavior:'instant'});} break;
    case 'chronicles-refresh': await refreshChronicles();render(); break;
    case 'introduction': modal=introductionModal(id); render(); break;
    case 'ack-introduction': await perform({type:'ACK_INTRODUCTION'}); break;
    case 'ack-conversation': await perform({type:'ACK_CONVERSATION'}); break;
    case 'new':
      await refreshSlots();
      if(slots.auto) confirmDialog('新しい旅をはじめる','<p>現在のオートセーブを、新しい周回で置き換えます。</p><p class="small muted">手動セーブ3枠、周回をまたぐ既読、王国史は保持されます。</p>',startNew,'新しい旅をはじめる');
      else await startNew();
      break;
    case 'continue':
      confirmDialog('つづきから','<p>オートセーブした地点から旅を再開します。</p>',()=>load('auto'),'再開する'); break;
    case 'title':
      if(title&&chronicleScreen) {chronicleScreen=null;render();}
      else if(!title) confirmDialog('タイトルへ戻る','<p>現在の進行はオートセーブされています。タイトルへ戻りますか。</p>',async()=>{modal=null;title=true;showTitleIllustration=false;chronicleScreen=null;await refreshChronicles();render();},'タイトルへ'); break;
    case 'select-commander': await perform({type:'SELECT_COMMANDER',commanderId:id}); break;
    case 'tutorial-location': await perform({type:'INSPECT_TUTORIAL_LOCATION',locationId:id}); break;
    case 'tutorial-choice': await perform({type:'DECIDE_TUTORIAL',choiceId:id}); break;
    case 'profile': modal=profileModal(id); render(); break;
    case 'toggle-party': await perform({type:'TOGGLE_PARTY',characterId:id}); modal=null; render(); break;
    case 'confirm-party': await perform({type:'CONFIRM_PARTY'}); break;
    case 'back-draft': await perform({type:'BACK_TO_DRAFT'}); break;
    case 'depart': await perform({type:'DEPART'}); break;
    case 'ack': await perform({type:'ACK_TEXT'}); break;
    case 'ack-page': await perform({type:'ACK_PAGE'}); break;
    case 'read-prev': readPrevious(); break;
    case 'read-forward': readForward(); break;
    case 'skip': await skipRead(); break;
    case 'region': await perform({type:'START_REGION',regionId:id}); break;
    case 'return-map': await perform({type:'RETURN_MAP'}); break;
    case 'conversation': await perform({type:'OPEN_CONVERSATION',conversationId:id}); break;
    case 'choice': {
      const trialId=run.position.trialId;
      const choice=getAvailableChoices(run,content).find(c=>c.id===id);
      if(!choice) break;
      confirmDialog(content.trials[trialId].kind==='major'?'政策案を提出する':'この判断を確定する',`<p class="choice-confirm">${esc(choice.label)}</p><p class="small muted">確定すると、この試練の判断結果を記録します。確定前なら取り消して情報を確認できます。</p>`,async()=>{modal=null;await perform({type:'RESOLVE_TRIAL',trialId,choiceId:id});},'この案で確定する');
      break;
    }
    case 'theo':
      confirmDialog('テオに調査を頼む',`<p>対象：${esc(regionName(run.position.regionId))}</p><p>残り ${getTheoRemaining(run)} 回のうち、1 回を使います。</p><p class="small muted">取り消した場合は消費しません。調査報告は情報メモにも残ります。</p>`,async()=>{modal=null;await perform({type:'REQUEST_THEO'});},'1 回使って調査する'); break;
    case 'next-trial': await perform({type:'CONTINUE_TRIAL'}); break;
    case 'record': modal=recordModal(id); render(); break;
    case 'memo': modal={title:'情報メモ',body:memoBody(),footer:button('閉じる','close-modal')}; render(); break;
    case 'log': modal=logModal(); render(); break;
    case 'saves': await openSaves(); break;
    case 'save-slot': {
      if(!run||!canManualSave(run,content)||readingPreviewIndex!==null||id==='auto') break;
      const save=async()=>{
        const snapshot=structuredClone(run),expectedRevision=revision;
        modal=null;
        await transact(()=>storage.saveManual(id,snapshot,{expectedRevision}),{message:`${slotLabels[id]}に保存しました。`});
      };
      if(slots[id]) confirmDialog('セーブを上書きする',`<p>${slotLabels[id]}を、現在の旅の記録で置き換えます。</p>`,save,'上書きする');
      else await save();
      break;
    }
    case 'load-slot': confirmDialog('保存した地点へ戻る',`<p>${slotLabels[id]}を読み込みます。現在の進行とオートセーブは、この保存地点の状態に置き換わります。</p>`,()=>load(id),'ロードする'); break;
    case 'delete-slot': confirmDialog('スロットを削除する',`<p>${slotLabels[id]}のデータを削除します。他のスロット、既読、王国史は保持されます。</p>`,async()=>{
      const expectedRevision=revision; modal=null;
      await transact(()=>storage.deleteSlot(id,{expectedRevision}),{message:`${slotLabels[id]}を削除しました。`});
    },'削除する'); break;
    case 'accept-confirm': { const callback=modal?.onConfirm; if(callback) { modal=null; await callback(); } break; }
    case 'cancel-confirm': if(modal?.onCancel) modal.onCancel(); break;
    case 'close-modal': if(modal?.onCancel) modal.onCancel(); else {modal=null;render();} break;
    case 'retry':
      if(pending) {const saved=pending;await transact(saved.work,saved);}
      else if(!ready) await init();
      else { await refreshSlots();reader=await storage.getReaderProfile();error='';render(); }
      break;
  }
}
app.addEventListener('error', event=>{
  if (event.target.matches?.('.official-portrait img, .face-icon img, .event-cg img, .comic-figure img')) event.target.classList.add('image-unavailable');
}, true);
app.addEventListener('click', event=>{
  const target=event.target.closest('button[data-action]');
  if(!target||target.disabled) return;
  handle(target.dataset.action,target.dataset.id).catch(e=>{error=e.message;busy=false;render();});
});
document.addEventListener('keydown',event=>{
  if(!modal && !event.repeat && (event.key==='Enter'||event.key===' ') && document.activeElement===document.body) {
    const enter=app.querySelector('[data-action="title-enter"]');
    if(enter && !enter.disabled) {event.preventDefault();enter.click();}
  }
  if(!modal||busy) return;
  if(event.key==='Escape') {event.preventDefault();handle('close-modal');}
  if(event.key==='Tab') {
    const controls=[...app.querySelectorAll('[role="dialog"] button:not(:disabled),[role="dialog"] a[href]')];
    const first=controls[0],last=controls.at(-1);
    if(event.shiftKey&&document.activeElement===first) {event.preventDefault();last?.focus();}
    else if(!event.shiftKey&&document.activeElement===last) {event.preventDefault();first?.focus();}
  }
});
async function init() {
  try {
    await storage.open();
    revision=await storage.getRevision();
    reader=await storage.getReaderProfile();
    await refreshSlots();
    await refreshChronicles();
    ready=true;error='';
  } catch(e) {error=`保存領域を開けませんでした。${e.message}`;ready=false;}
  render();
}
await init();
