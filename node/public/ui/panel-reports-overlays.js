const REPORT_TYPE_LABELS={like:'Curtidas',gift:'Presentes',comment:'Comentários',follow:'Novos seguidores',share:'Compartilhamentos',join:'Entradas',guess:'Palpites',hint:'Dicas',winner:'Vitórias',level_up:'Subidas de nível',size_reveal:'Revelação de tamanho',letter_reveal:'Revelação de letra'};
let stableOverlayLinks = null;
async function loadStableOverlayLinks(){
  const data=await apiFetch('/api/overlay-links');
  if(!data?.success||!data.links)throw new Error(data?.error||'Não foi possível carregar os links permanentes.');
  stableOverlayLinks=data.links;renderOverlayMigrationNotice(!!data.migration_notice_pending);return data.links;
}
function renderOverlayMigrationNotice(pending){const notice=document.getElementById('overlayLinkMigrationNotice');if(notice)notice.hidden=!pending;}
async function initOverlayLinkMigration(){try{await loadStableOverlayLinks();}catch(error){renderOverlayMigrationNotice(true);const status=document.getElementById("overlayLinkMigrationStatus");if(status)status.textContent=error.message||"Não foi possível carregar os links permanentes.";}}
async function acknowledgeOverlayLinkMigration(){const button=document.getElementById('overlayLinkMigrationAck');if(button)button.disabled=true;try{await apiFetch('/api/overlay-links/ack',{method:'POST'});renderOverlayMigrationNotice(false);}catch(error){const status=document.getElementById('overlayLinkMigrationStatus');if(status)status.textContent=error.message||'Não foi possível confirmar.';}finally{if(button)button.disabled=false;}}
async function rotateOverlayPublicLinks(){if(!confirm('Isso revoga os links públicos atuais. Será necessário substituir todas as fontes de sobreposição no OBS/Live Studio. Continuar?'))return;const button=document.getElementById('overlayLinkMigrationRotate');if(button)button.disabled=true;try{const data=await apiFetch('/api/overlay-links/rotate',{method:'POST'});if(!data?.success)throw new Error(data?.error||'Não foi possível renovar os links.');stableOverlayLinks=data.links;renderOverlayMigrationNotice(true);const status=document.getElementById('overlayLinkMigrationStatus');if(status)status.textContent='Links renovados. Copie os novos links de cada sobreposição.';}catch(error){const status=document.getElementById('overlayLinkMigrationStatus');if(status)status.textContent=error.message||'Não foi possível renovar os links.';}finally{if(button)button.disabled=false;}}
async function stableOverlayUrl(id){const links=stableOverlayLinks||await loadStableOverlayLinks(),url=links[id];if(!url)throw new Error('Link desta sobreposição indisponível.');return url;}
let reportRequestRevision=0,reportAutoReloadTimer=0,reportEventCursor=null,reportSeriesPoints=[],reportSeriesMetric='all',reportEventsCache=[],reportEventsFilter='all',reportEventsExpanded=false,reportKnownProfiles=new Map();
function reportDateValue(id){const value=document.getElementById(id).value;if(!value)return null;const [y,m,d]=value.split('-').map(Number);return new Date(y,m-1,d,id==='reportTo'?23:0,id==='reportTo'?59:0,id==='reportTo'?59:0,id==='reportTo'?999:0).getTime();}
function reportQuery({includeType=true}={}){const params=new URLSearchParams(),from=reportDateValue('reportFrom'),to=reportDateValue('reportTo'),room=document.getElementById('reportRoom').value,type=document.getElementById('reportType').value;if(from!=null)params.set('from',String(from));if(to!=null)params.set('to',String(to));if(room)params.set('room_id',room);if(includeType&&type){params.set('type',type);if(type==='level_up'){const axis=document.getElementById('reportAxis').value;if(axis)params.set('axis',axis);}}return params;}
function reportEventsQuery(){const params=reportQuery();if(reportEventsFilter!=='all')params.set('type',reportEventsFilter);return params;}
function reportDateLabel(value){const n=Number(value),date=new Date(Number.isFinite(n)&&n>0?(n<1e11?n*1000:n):String(value||''));return Number.isNaN(date.getTime())?'—':new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(date);}
function reportNumber(value){return Math.max(0,Number(value)||0).toLocaleString('pt-BR');}
function reportNotice(message,error=false){const node=document.getElementById('reportNotice');node.textContent=message||'';node.dataset.error=String(error);}
function scheduleReportReload(){clearTimeout(reportAutoReloadTimer);const from=document.getElementById('reportFrom').value,to=document.getElementById('reportTo').value;if(!from||!to||to<from){reportNotice('Selecione um período válido para atualizar os relatórios.',true);return;}reportNotice('Filtros alterados · atualizando…');reportAutoReloadTimer=setTimeout(loadStreamerReports,250);}
function reportInputDate(date){return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;}
function setReportPreset(preset){document.querySelectorAll('[data-report-preset]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.reportPreset===preset)));if(preset==='custom'){document.getElementById('reportFrom').focus();return;}const end=new Date();end.setHours(0,0,0,0);const start=new Date(end);if(preset==='yesterday'){start.setDate(start.getDate()-1);end.setDate(end.getDate()-1);}else if(preset==='7')start.setDate(start.getDate()-6);else if(preset==='30')start.setDate(start.getDate()-29);document.getElementById('reportFrom').value=reportInputDate(start);document.getElementById('reportTo').value=reportInputDate(end);loadStreamerReports();}
function reportLevelQuery(){const params=new URLSearchParams(),room=document.getElementById('reportRoom').value;if(room)params.set('room_id',room);params.set('limit','100');return params;}
function reportParticipant(item){const id=String(item.user_id||''),profile=reportKnownProfiles.get(id)||{},known=item.nickname||profile.nickname||item.username||'';return {name:known?(String(known).startsWith('@')?String(known):item.nickname||profile.nickname?String(known):`@${known}`):'Participante',id,avatar:item.avatar||profile.avatar||''};}
function reportAddCell(row,value,{className='',title=''}={}){const cell=document.createElement('td');cell.textContent=String(value??'—');if(className)cell.className=className;if(title)cell.title=title;row.append(cell);return cell;}
function reportAddParticipantCell(row,item){const participant=reportParticipant(item),cell=document.createElement('td'),view=document.createElement('span'),avatar=document.createElement('span'),name=document.createElement('span'),initial=Array.from(participant.name.replace(/^@/,'').trim())[0]?.toLocaleUpperCase('pt-BR')||'?';cell.className='tp-report-participant';view.className='tp-report-participant-view';avatar.className='tp-report-avatar';avatar.setAttribute('aria-hidden','true');avatar.textContent=initial;if(participant.avatar){const image=document.createElement('img');image.src=participant.avatar;image.alt='';image.loading='lazy';image.referrerPolicy='no-referrer';image.addEventListener('error',()=>{avatar.textContent=initial;},{once:true});avatar.append(image);}name.className='tp-report-participant-name';name.textContent=participant.name;view.append(avatar,name);cell.append(view);if(participant.id)cell.title=`ID TikTok: ${participant.id}`;row.append(cell);return cell;}
function renderReportLevels(rows){const body=document.getElementById('reportLevels');body.replaceChildren();if(!rows.length){const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=5;cell.className='report-empty';cell.textContent='Nenhum nível registrado para estes participantes.';row.append(cell);body.append(row);return;}for(let index=0;index<rows.length;index++){const item=rows[index],row=document.createElement('tr');reportAddCell(row,String(index+1));reportAddParticipantCell(row,item);for(const level of [item.fan_club_level,item.gifter_level]){const cell=document.createElement('td');if(Number(level)>0){const badge=document.createElement('span');badge.className='tp-report-level-badge';badge.textContent=`Nível ${reportNumber(level)}`;cell.append(badge);}else cell.textContent='—';row.append(cell);}reportAddCell(row,reportDateLabel(item.updated_at));body.append(row);}}
async function loadReportSessions(revision){const params=reportQuery({includeType:false});params.set('limit','100');const data=await apiFetch('/api/live-sessions?'+params);if(revision!==reportRequestRevision)return;const select=document.getElementById('reportRoom'),selected=select.value,sessions=Array.isArray(data.sessions)?data.sessions:[];select.innerHTML='<option value="">Todas as lives</option>'+sessions.map(session=>{const label=[reportDateLabel(session.started_at),session.username?'@'+session.username:'Live',session.ended_at?'Encerrada':'Em andamento'].join(' · ');return `<option value="${esc(session.room_id)}">${esc(label)}</option>`;}).join('');if(sessions.some(session=>String(session.room_id)===selected))select.value=selected;}
function reportSeriesValue(point,metric=reportSeriesMetric){const byType=point.by_type||{};if(metric==='comment')return Number(byType.comment?.count)||0;if(metric==='like')return Number(byType.like?.value_sum??byType.like?.count)||0;if(metric==='gift')return Number(byType.gift?.count)||0;return Number(point.count)||0;}
function renderReportSeries(points=reportSeriesPoints){reportSeriesPoints=Array.isArray(points)?points:[];const root=document.getElementById('reportSeries');root.replaceChildren();const list=reportSeriesPoints.slice(-48);if(!list.length){root.innerHTML='<div class="tp-report-series-empty">Sem interações neste período.</div>';return;}const values=list.map(point=>reportSeriesValue(point)),maximum=Math.max(1,...values),bucket=document.getElementById('reportBucket').value;for(let index=0;index<list.length;index++){const point=list[index],value=values[index],byType=point.by_type||{},comments=Number(byType.comment?.count)||0,likes=Number(byType.like?.value_sum??byType.like?.count)||0,gifts=Number(byType.gift?.count)||0,date=new Date(Number(point.t)),timeText=new Intl.DateTimeFormat('pt-BR',bucket==='day'?{day:'2-digit',month:'2-digit'}:{hour:'2-digit',minute:'2-digit'}).format(date),item=document.createElement('div');item.className='tp-report-bar';item.tabIndex=0;item.setAttribute('role','img');item.title=`${reportDateLabel(point.t)}\n${reportNumber(Number(point.count)||0)} interações\n${reportNumber(comments)} comentários\n${reportNumber(likes)} curtidas\n${reportNumber(gifts)} presentes`;item.setAttribute('aria-label',item.title);const track=document.createElement('div');track.className='tp-report-bar-track';const fill=document.createElement('div');fill.className='tp-report-bar-fill';fill.style.height=`${Math.max(2,value/maximum*100)}%`;track.append(fill);const time=document.createElement('time');time.dateTime=date.toISOString();time.textContent=timeText;item.append(track,time);root.append(item);}}
function reportEventDetails(item){let meta={};try{meta=typeof item.meta==='string'?JSON.parse(item.meta||'{}'):(item.meta||{});}catch{}if(item.type==='level_up'){const axis=(item.axis||meta.axis)==='fanclub'?'Comunidade':(item.axis||meta.axis)==='gifter'?'Presenteador':'usuário',before=item.before??meta.before,after=item.after??meta.after;if(after!=null&&before==null)return `Nível anterior não identificado · ${axis}: ${reportNumber(after)}`;if(before!=null&&after!=null)return `${axis}: ${reportNumber(before)} → ${reportNumber(after)}`;}return meta.text||meta.gift_name||meta.gift||meta.word||meta.hint_word||meta.label||'—';}
function renderReportRows(id,rows,kind){const body=document.getElementById(id);body.replaceChildren();if(!rows.length){const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=kind==='events'?5:4;cell.className='report-empty';cell.textContent='Nenhum registro para estes filtros.';row.append(cell);body.append(row);return;}for(let index=0;index<rows.length;index++){const item=rows[index],row=document.createElement('tr');if(kind==='events'){reportAddCell(row,reportDateLabel(item.ts));reportAddCell(row,REPORT_TYPE_LABELS[item.type]||item.type);reportAddParticipantCell(row,item);const details=reportEventDetails(item);reportAddCell(row,details,{className:'tp-report-event-detail',title:details});reportAddCell(row,reportNumber(item.value));}else{reportAddCell(row,String(index+1));reportAddParticipantCell(row,item);reportAddCell(row,reportNumber(item.count));reportAddCell(row,reportNumber(item.value_sum));}body.append(row);}}
function renderReportRecentEvents(){const search=document.getElementById('reportEventsSearch').value.trim().toLocaleLowerCase('pt-BR'),filtered=reportEventsCache.filter(item=>{const matchesType=reportEventsFilter==='all'||item.type===reportEventsFilter;if(!matchesType)return false;if(!search)return true;const participant=reportParticipant(item).name,details=reportEventDetails(item);return `${participant} ${details} ${REPORT_TYPE_LABELS[item.type]||item.type}`.toLocaleLowerCase('pt-BR').includes(search);}),visible=reportEventsExpanded?filtered:filtered.slice(0,12);renderReportRows('reportEvents',visible,'events');const more=document.getElementById('reportLoadMore');more.hidden=!reportEventCursor;more.textContent=reportEventsExpanded?'Carregar mais interações':'Ver todas as interações';}
async function loadReportEvents({append=false,revision=reportRequestRevision}={}){const button=document.getElementById('reportLoadMore'),params=reportEventsQuery();button.disabled=true;button.textContent='Carregando…';try{params.set('limit',append?'50':'12');if(append&&reportEventCursor)params.set('cursor',String(reportEventCursor));const data=await apiFetch('/api/reports/events?'+params);if(revision!==reportRequestRevision)return;const items=Array.isArray(data.events)?data.events:[];reportEventsCache=append?[...reportEventsCache,...items]:items;reportEventCursor=data.next_cursor||null;}catch(error){reportNotice('Não foi possível carregar mais interações agora. Tente novamente.',true);}finally{button.disabled=false;renderReportRecentEvents();}}
function previousReportRange(){const from=reportDateValue('reportFrom'),to=reportDateValue('reportTo');if(from==null||to==null||to<from)return null;const fromDate=new Date(from),days=Math.max(1,Math.round((to-from)/86400000)+1);return {from:from-days*86400000,to:from-1};}
function renderReportComparison(current,previous){const node=document.getElementById('reportComparison');if(!previous){node.textContent='Selecione um período válido para comparar';return;}const before=Number(previous.events)||0,now=Number(current.events)||0,delta=now-before;if(!before){node.textContent=now?`+${reportNumber(delta)} · novo volume no período`:'Sem interações nos períodos';node.dataset.direction=now?'new':'flat';return;}const change=(delta/before)*100,direction=change>0?'up':change<0?'down':'flat',arrow=change>0?'▲':change<0?'▼':'•',amount=delta>0?`+${reportNumber(delta)}`:delta<0?`−${reportNumber(Math.abs(delta))}`:'0';node.dataset.direction=direction;node.textContent=`${amount} · ${arrow} ${Math.abs(change).toLocaleString('pt-BR',{maximumFractionDigits:1})}% vs. período anterior`;}
async function loadStreamerReports(){clearTimeout(reportAutoReloadTimer);const revision=++reportRequestRevision;reportNotice('Carregando relatórios…');try{const fromInput=document.getElementById('reportFrom'),toInput=document.getElementById('reportTo');if(!fromInput.value&&!toInput.value){const today=new Date(),start=new Date(today);start.setDate(start.getDate()-6);fromInput.value=reportInputDate(start);toInput.value=reportInputDate(today);}if(!fromInput.value||!toInput.value||toInput.value<fromInput.value){reportNotice('Selecione um período válido para atualizar os relatórios.',true);return;}await loadReportSessions(revision);if(revision!==reportRequestRevision)return;const params=reportQuery(),seriesParams=reportQuery({includeType:false}),rankingParams=new URLSearchParams(params),levelParams=reportLevelQuery(),previousRange=previousReportRange(),comparisonParams=previousRange?new URLSearchParams(params):null;seriesParams.set('bucket',document.getElementById('reportBucket').value);rankingParams.set('limit','10');if(comparisonParams){comparisonParams.set('from',String(previousRange.from));comparisonParams.set('to',String(previousRange.to));}reportEventsExpanded=false;const eventsParams=reportEventsQuery();eventsParams.set('limit','12');const requests=[apiFetch('/api/reports/summary?'+params),apiFetch('/api/reports/series?'+seriesParams),apiFetch('/api/reports/ranking?'+rankingParams),apiFetch('/api/reports/events?'+eventsParams),apiFetch('/api/reports/levels?'+levelParams),comparisonParams?apiFetch('/api/reports/summary?'+comparisonParams):Promise.resolve(null)];const [summary,series,ranking,events,levels,previous]=await Promise.all(requests);if(revision!==reportRequestRevision)return;const types=summary.by_type||{},likes=types.like||{},gifts=types.gift||{},comments=types.comment||{},levelUps=summary.level_up||{};document.getElementById('reportTotal').textContent=reportNumber(summary.events);document.getElementById('reportPeople').textContent=reportNumber(summary.people);document.getElementById('reportLikes').textContent=reportNumber(likes.value_sum??likes.count);document.getElementById('reportGifts').textContent=reportNumber(gifts.value_sum);document.getElementById('reportComments').textContent=reportNumber(comments.count);document.getElementById('reportLevelUps').textContent=reportNumber(levelUps.total);document.getElementById('reportLevelUpsByAxis').textContent=`Presenteador ${reportNumber(levelUps.gifter)} · Comunidade ${reportNumber(levelUps.fanclub)}`;renderReportComparison(summary,previous);reportSeriesPoints=series.points||[];renderReportSeries(reportSeriesPoints);document.getElementById('reportRankingCaption').textContent=document.getElementById('reportType').value?`Por ${REPORT_TYPE_LABELS[document.getElementById('reportType').value]||'interação'}.`:'Destaques por interação.';reportKnownProfiles=new Map((levels.levels||[]).filter(item=>item.user_id).map(item=>[String(item.user_id),{nickname:item.nickname||'',avatar:item.avatar||''}]));reportEventsCache=Array.isArray(events.events)?events.events:[];for(const item of reportEventsCache){if(!item.user_id)continue;const id=String(item.user_id),profile=reportKnownProfiles.get(id)||{};reportKnownProfiles.set(id,{nickname:profile.nickname||item.nickname||item.username||'',avatar:profile.avatar||item.avatar||''});}renderReportRows('reportRanking',ranking.ranking||[],'ranking');renderReportLevels(levels.levels||[]);reportEventCursor=events.next_cursor||null;renderReportRecentEvents();reportNotice(`${reportNumber(summary.events)} interações · ${summary.room_id?'live selecionada':'período selecionado'}`);}catch(error){if(revision===reportRequestRevision)reportNotice(`Não foi possível carregar os relatórios: ${error.message}`,true);}}
function reportCsvCell(value){return `"${String(value??'').replace(/"/g,'""')}"`;}
async function exportReportCsv(){const button=document.getElementById('reportExport');button.disabled=true;button.textContent='Exportando…';const all=[],params=reportQuery(),search=document.getElementById('reportEventsSearch').value.trim().toLocaleLowerCase('pt-BR'),MAX_ROWS=10000;try{let cursor=null,hasMore=true;while(hasMore&&all.length<MAX_ROWS){params.set('limit','200');if(cursor)params.set('cursor',String(cursor));else params.delete('cursor');const data=await apiFetch('/api/reports/events?'+params);const page=Array.isArray(data.events)?data.events:[];all.push(...page.slice(0,MAX_ROWS-all.length));cursor=data.next_cursor;hasMore=Boolean(cursor)&&page.length>0;}const filtered=all.filter(item=>{const matchesQuick=reportEventsFilter==='all'||item.type===reportEventsFilter;if(!matchesQuick)return false;const participant=reportParticipant(item).name,details=reportEventDetails(item);return !search||`${participant} ${details} ${REPORT_TYPE_LABELS[item.type]||item.type}`.toLocaleLowerCase('pt-BR').includes(search);}),header=['Horário','Tipo','Participante','Detalhes','Valor'],lines=[header,...filtered.map(item=>[reportDateLabel(item.ts),REPORT_TYPE_LABELS[item.type]||item.type,reportParticipant(item).name,reportEventDetails(item),reportNumber(item.value)])].map(row=>row.map(reportCsvCell).join(';')),blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=`tikplay-relatorios-${document.getElementById('reportFrom').value}-${document.getElementById('reportTo').value}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);reportNotice(hasMore?`CSV exportado com ${reportNumber(filtered.length)} interações. Limite de 10.000 registros; reduza o período para exportar tudo.`:`CSV exportado com ${reportNumber(filtered.length)} interações.`);}catch(error){reportNotice('Não foi possível exportar os relatórios agora. Tente reduzir o período e exportar novamente.',true);}finally{button.disabled=false;button.textContent='Exportar CSV';}}
document.querySelectorAll('[data-report-preset]').forEach(button=>button.addEventListener('click',()=>setReportPreset(button.dataset.reportPreset)));
document.getElementById('reportFrom').addEventListener('change',()=>{setReportPreset('custom');scheduleReportReload();});
document.getElementById('reportTo').addEventListener('change',()=>{setReportPreset('custom');scheduleReportReload();});

document.getElementById('reportBucket').addEventListener('change',scheduleReportReload);
document.getElementById('reportRoom').addEventListener('change',scheduleReportReload);
document.querySelectorAll('[data-report-series]').forEach(button=>button.addEventListener('click',()=>{reportSeriesMetric=button.dataset.reportSeries;document.querySelectorAll('[data-report-series]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));renderReportSeries();}));
document.querySelectorAll('[data-report-event-filter]').forEach(button=>button.addEventListener('click',()=>{reportEventsFilter=button.dataset.reportEventFilter;document.querySelectorAll('[data-report-event-filter]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));reportEventsCache=[];reportEventCursor=null;void loadReportEvents();}));
document.getElementById('reportEventsSearch').addEventListener('input',renderReportRecentEvents);
document.getElementById('reportType').addEventListener('change',()=>{const isLevelUp=document.getElementById('reportType').value==='level_up';document.getElementById('reportAxisFilter').hidden=!isLevelUp;if(!isLevelUp)document.getElementById('reportAxis').value='';document.getElementById('reportFilters').classList.toggle('has-report-axis',isLevelUp);scheduleReportReload();});
document.getElementById('reportAxis').addEventListener('change',scheduleReportReload);
document.getElementById('reportLoadMore').addEventListener('click',()=>{reportEventsExpanded=true;loadReportEvents({append:Boolean(reportEventCursor)});});
document.getElementById('reportExport').addEventListener('click',exportReportCsv);
document.getElementById('reportExport').addEventListener('click',()=>{document.querySelector('.tp-report-export-menu').open=false;});

const presenterLevelPreviewFrames=[...document.querySelectorAll('.tp-presenter-level-preview-frame')];
const presenterLevelV2PreviewFrames=[...document.querySelectorAll('.tp-presenter-level-v2-preview-frame')];

const presenterLevelDefaults={x:50,y:50,scale:1};
const presenterLevelLayout={...presenterLevelDefaults};
let presenterLevelLayoutReady=false;
let presenterLevelLayoutTimer=0;
let presenterLevelLayoutRevision=0;
let presenterLevelSaveQueue=Promise.resolve();
function paintPresenterLevelLayout(){
  const panel=document.querySelector('[data-presenter-level-controls]');
  if(!panel)return;
  const readout=panel.querySelector('[data-presenter-readout]');
  if(readout)readout.textContent=`X: ${presenterLevelLayout.x}% · Y: ${presenterLevelLayout.y}% · Escala: ${Math.round(presenterLevelLayout.scale*100)}%`;
  presenterLevelPreviewFrames.forEach(frame=>frame.contentWindow?.postMessage({type:'presenter-level-layout',layout:{...presenterLevelLayout}},location.origin));
}
function setPresenterLevelLayout(next,save=true){
  presenterLevelLayout.x=Math.round(Math.max(0,Math.min(100,Number(next.x)||0)));
  presenterLevelLayout.y=Math.round(Math.max(0,Math.min(100,Number(next.y)||0)));
  presenterLevelLayout.scale=Math.round(Math.max(.5,Math.min(2,Number(next.scale)||1))*100)/100;
  paintPresenterLevelLayout();
  if(save&&presenterLevelLayoutReady){
    const status=document.querySelector('[data-presenter-status]');
    status.textContent='Salvando ajustes…';
    const revision=++presenterLevelLayoutRevision;
    clearTimeout(presenterLevelLayoutTimer);
    presenterLevelLayoutTimer=setTimeout(()=>savePresenterLevelLayout(revision),120);
  }
}
async function savePresenterLevelLayout(revision){
  const snapshot={...presenterLevelLayout};
  presenterLevelSaveQueue=presenterLevelSaveQueue.catch(()=>{}).then(async()=>{
    try{
      const data=await apiFetch('/api/presenter-level/layout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({layout:snapshot})});
      if(!data?.success)throw Error(data?.error||'Não foi possível salvar.');
      if(revision===presenterLevelLayoutRevision)document.querySelector('[data-presenter-status]').textContent='Ajustes salvos para esta conta e aplicados à fonte.';
    }catch{
      if(revision===presenterLevelLayoutRevision)document.querySelector('[data-presenter-status]').textContent='Não foi possível salvar. Verifique a conexão com o servidor.';
    }
  });
  return presenterLevelSaveQueue;
}
async function loadPresenterLevelLayout(){
  const status=document.querySelector('[data-presenter-status]');
  try{
    const data=await apiFetch('/api/presenter-level/layout');
    if(!data?.success)throw Error(data?.error||'Não foi possível carregar.');
    setPresenterLevelLayout({...presenterLevelDefaults,...data.defaults,...data.layout},false);
    presenterLevelLayoutReady=true;
    status.textContent='Ajustes salvos para esta conta e aplicados à fonte.';
  }catch{
    status.textContent='Ajustes indisponíveis. Verifique a conexão com o servidor.';
  }
}
const presenterLevelV2Defaults={x:50,y:50,scale:1};
const presenterLevelV2Layout={...presenterLevelV2Defaults};
let presenterLevelV2LayoutReady=false;
let presenterLevelV2LayoutTimer=0;
let presenterLevelV2LayoutRevision=0;
let presenterLevelV2SaveQueue=Promise.resolve();
function paintPresenterLevelV2Layout(){
  const panel=document.querySelector('[data-presenter-level-v2-controls]');
  if(!panel)return;
  const readout=panel.querySelector('[data-presenter-v2-readout]');
  if(readout)readout.textContent=`X: ${presenterLevelV2Layout.x}% · Y: ${presenterLevelV2Layout.y}% · Escala: ${Math.round(presenterLevelV2Layout.scale*100)}%`;
  presenterLevelV2PreviewFrames.forEach(frame=>frame.contentWindow?.postMessage({type:'presenter-level-v2-layout',layout:{...presenterLevelV2Layout}},location.origin));
}
function setPresenterLevelV2Layout(next,save=true){
  presenterLevelV2Layout.x=Math.round(Math.max(0,Math.min(100,Number(next.x)||0)));
  presenterLevelV2Layout.y=Math.round(Math.max(0,Math.min(100,Number(next.y)||0)));
  presenterLevelV2Layout.scale=Math.round(Math.max(.5,Math.min(2,Number(next.scale)||1))*100)/100;
  paintPresenterLevelV2Layout();
  if(save&&presenterLevelV2LayoutReady){
    const status=document.querySelector('[data-presenter-v2-status]');
    status.textContent='Salvando ajustes…';
    const revision=++presenterLevelV2LayoutRevision;
    clearTimeout(presenterLevelV2LayoutTimer);
    presenterLevelV2LayoutTimer=setTimeout(()=>savePresenterLevelV2Layout(revision),120);
  }
}
async function savePresenterLevelV2Layout(revision){
  const snapshot={...presenterLevelV2Layout};
  presenterLevelV2SaveQueue=presenterLevelV2SaveQueue.catch(()=>{}).then(async()=>{
    try{
      const data=await apiFetch('/api/presenter-level-v2/layout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({layout:snapshot})});
      if(!data?.success)throw Error(data?.error||'Não foi possível salvar.');
      if(revision===presenterLevelV2LayoutRevision)document.querySelector('[data-presenter-v2-status]').textContent='Ajustes salvos para a segunda sobreposição.';
    }catch{
      if(revision===presenterLevelV2LayoutRevision)document.querySelector('[data-presenter-v2-status]').textContent='Não foi possível salvar os ajustes da segunda sobreposição.';
    }
  });
  return presenterLevelV2SaveQueue;
}
async function loadPresenterLevelV2Layout(){
  const status=document.querySelector('[data-presenter-v2-status]');
  try{
    const data=await apiFetch('/api/presenter-level-v2/layout');
    if(!data?.success)throw Error(data?.error||'Não foi possível carregar.');
    setPresenterLevelV2Layout({...presenterLevelV2Defaults,...data.defaults,...data.layout},false);
    presenterLevelV2LayoutReady=true;
    status.textContent='Ajustes independentes carregados.';
  }catch{
    status.textContent='Ajustes da segunda sobreposição indisponíveis.';
  }
}
function nudgePresenterLevelV2Position(direction){
  const next={...presenterLevelV2Layout};
  if(direction==='left')next.x-=1;
  if(direction==='right')next.x+=1;
  if(direction==='up')next.y-=1;
  if(direction==='down')next.y+=1;
  setPresenterLevelV2Layout(next);
}
const presenterLevelV2Controls=document.querySelector('[data-presenter-level-v2-controls]');
if(presenterLevelV2Controls){
  presenterLevelV2Controls.querySelectorAll('[data-presenter-v2-move]').forEach(button=>{
    let repeatTimer=0;
    const stopMoving=()=>{clearInterval(repeatTimer);repeatTimer=0;};
    button.addEventListener('pointerdown',event=>{
      if(event.button!==0&&event.pointerType==='mouse')return;
      event.preventDefault();button.setPointerCapture(event.pointerId);
      nudgePresenterLevelV2Position(button.dataset.presenterV2Move);
      repeatTimer=setInterval(()=>nudgePresenterLevelV2Position(button.dataset.presenterV2Move),90);
    });
    button.addEventListener('pointerup',stopMoving);
    button.addEventListener('pointercancel',stopMoving);
    button.addEventListener('lostpointercapture',stopMoving);
    button.addEventListener('click',event=>{if(event.detail===0)nudgePresenterLevelV2Position(button.dataset.presenterV2Move);});
  });
  presenterLevelV2Controls.querySelector('[data-presenter-v2-scale="down"]').addEventListener('click',()=>setPresenterLevelV2Layout({...presenterLevelV2Layout,scale:presenterLevelV2Layout.scale-.05}));
  presenterLevelV2Controls.querySelector('[data-presenter-v2-scale="up"]').addEventListener('click',()=>setPresenterLevelV2Layout({...presenterLevelV2Layout,scale:presenterLevelV2Layout.scale+.05}));
  presenterLevelV2Controls.querySelector('[data-presenter-v2-reset]').addEventListener('click',()=>setPresenterLevelV2Layout(presenterLevelV2Defaults));
  presenterLevelV2PreviewFrames.forEach(frame=>frame.addEventListener('load',paintPresenterLevelV2Layout));
  void loadPresenterLevelV2Layout();
}
function nudgePresenterLevelPosition(direction){
  const next={...presenterLevelLayout};
  if(direction==='left')next.x-=1;
  if(direction==='right')next.x+=1;
  if(direction==='up')next.y-=1;
  if(direction==='down')next.y+=1;
  setPresenterLevelLayout(next);
}
const presenterLevelControls=document.querySelector('[data-presenter-level-controls]');
if(presenterLevelControls){
  presenterLevelControls.querySelectorAll('[data-presenter-move]').forEach(button=>{
    let repeatTimer=0;
    const stopMoving=()=>{clearInterval(repeatTimer);repeatTimer=0;};
    button.addEventListener('pointerdown',event=>{
      if(event.button!==0&&event.pointerType==='mouse')return;
      event.preventDefault();button.setPointerCapture(event.pointerId);
      nudgePresenterLevelPosition(button.dataset.presenterMove);
      repeatTimer=setInterval(()=>nudgePresenterLevelPosition(button.dataset.presenterMove),90);
    });
    button.addEventListener('pointerup',stopMoving);
    button.addEventListener('pointercancel',stopMoving);
    button.addEventListener('lostpointercapture',stopMoving);
    button.addEventListener('click',event=>{if(event.detail===0)nudgePresenterLevelPosition(button.dataset.presenterMove);});
  });
  presenterLevelControls.querySelector('[data-presenter-scale="down"]').addEventListener('click',()=>setPresenterLevelLayout({...presenterLevelLayout,scale:presenterLevelLayout.scale-.05}));
  presenterLevelControls.querySelector('[data-presenter-scale="up"]').addEventListener('click',()=>setPresenterLevelLayout({...presenterLevelLayout,scale:presenterLevelLayout.scale+.05}));
  presenterLevelControls.querySelector('[data-presenter-reset]').addEventListener('click',()=>setPresenterLevelLayout(presenterLevelDefaults));
  presenterLevelPreviewFrames.forEach(frame=>frame.addEventListener('load',paintPresenterLevelLayout));
  void loadPresenterLevelLayout();
}

async function presenterLevelOverlayLink(copy) {
  const status=document.getElementById('presenterLevelOverlayStatus');
  const opened=copy?null:window.open('about:blank','_blank');if(opened)opened.opener=null;
  status.textContent='Preparando link público…';
  try {
    const url=await stableOverlayUrl('presenter-level');
    if(copy){await navigator.clipboard.writeText(url);status.textContent='Link permanente copiado. Cole na fonte de navegador.';}
    else if(opened){opened.location.href=url;status.textContent='Sobreposição aberta.';}
    else status.textContent='Permita abrir a janela ou use Copiar link público.';
  }catch(error){if(opened)opened.close();status.textContent=error.message;}
}
async function presenterLevelV2OverlayLink(copy) {
  const status=document.querySelector('[data-presenter-v2-status]');
  const opened=copy?null:window.open('about:blank','_blank');if(opened)opened.opener=null;
  status.textContent='Preparando link da segunda sobreposição…';
  try {
    const url=await stableOverlayUrl('presenter-level-v2');
    if(copy){await navigator.clipboard.writeText(url);status.textContent='Link permanente da segunda sobreposição copiado.';}
    else if(opened){opened.location.href=url;status.textContent='Segunda sobreposição aberta.';}
    else status.textContent='Permita abrir a janela ou copie o link para o OBS.';
  }catch(error){if(opened)opened.close();status.textContent=error.message;}
}
async function testPresenterLevelOverlay(scenario,axis='gifter') {
  const sameTier=scenario==='same-tier';
  const prefix=axis==='fanclub'?'communityLevel':'presenterLevel';
  const button=document.getElementById(`${prefix}${sameTier?'SameTier':'TierChange'}TestButton`);
  const status=document.getElementById(`${prefix}${sameTier?'SameTier':'TierChange'}Status`);
  button.disabled=true;status.textContent='Enviando teste visual…';
  try {
    const data=await apiFetch('/api/presenter-level/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scenario,axis})});
    if(!data.success)throw Error(data.error||'Não foi possível enviar o teste.');
    const transition=sameTier?'23 → 24':'29 → 30';
    const description=axis==='fanclub'
      ? (sameTier?`Subida na comunidade sem trocar capítulo (${transition})`:`Novo capítulo da comunidade (${transition})`)
      : (sameTier?`Subida sem troca de diamante (${transition})`:`Subida com troca de diamante (${transition})`);
    status.textContent=`${description} enviada para ${data.delivered} fonte(s). Confira o OBS.`;
  }catch(error){status.textContent=error.message;}
  finally{button.disabled=false;}
}
async function testPresenterLevelV2Overlay(scenario,axis='gifter') {
  const status=document.getElementById(axis==='fanclub'?'presenterLevelV2FanclubStatus':'presenterLevelV2GifterStatus');
  status.textContent='Enviando teste para a segunda sobreposição…';
  try {
    const data=await apiFetch('/api/presenter-level/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scenario,axis})});
    if(!data.success)throw Error(data.error||'Não foi possível enviar o teste.');
    status.textContent=`Teste enviado. Confira a fonte da segunda sobreposição no OBS.`;
  }catch(error){status.textContent=error.message;}
}
const likesOverlayOpenedWindows={};
window.addEventListener('message',event=>{
  if(event.origin!==location.origin||event.data?.type!=='likes-overlay-connection-status')return;
  const {version,state}=event.data;
  if(version!=='fountain'||likesOverlayOpenedWindows[version]!==event.source)return;
  const status=document.getElementById('likesOverlayFountainStatus');
  if(!status)return;
  const labels={connecting:'Prévia aberta; conectando à fonte…',connected:'Prévia conectada; curtidas chegando pelo WebSocket.',retrying:'Token com sufixo detectado; tentando novamente com o token limpo…',reconnecting:'Conexão interrompida; tentando reconectar…',closed:'Prévia encerrada.','token-missing':'Token ausente no link da prévia.',failed:'Não foi possível abrir a conexão da prévia.','auth-failed':'A autenticação da prévia falhou. Gere um novo link para atualizar o token.'};
  status.textContent=labels[state]||'Estado da conexão da prévia atualizado.';
});
async function likesOverlayLink(version,copy) {
  const statusId={v2:'likesOverlayV2Status',v3:'likesOverlayV3Status',fountain:'likesOverlayFountainStatus'}[version];
  const status=document.getElementById(statusId);
  const opened=copy?null:window.open('about:blank','_blank');
  status.textContent='Preparando link público…';
  try {
    const url=await stableOverlayUrl(version==='fountain'?'likes-fountain':`likes-${version}`);
    if(copy){await navigator.clipboard.writeText(url);status.textContent='Link permanente copiado. Cole na fonte de navegador.';}
    else if(opened){opened.opener=null;opened.location.href=url;status.textContent='Sobreposição aberta.';}
    else status.textContent='Permita abrir a janela ou use Copiar link público.';
  }catch(err){if(opened)opened.close();status.textContent=err.message;}
}
function likesColorToHsv(hex){const value=parseInt(String(hex||'#ffffff').slice(1),16),r=((value>>16)&255)/255,g=((value>>8)&255)/255,b=(value&255)/255,max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min;let h=0;if(delta){if(max===r)h=60*(((g-b)/delta)%6);else if(max===g)h=60*((b-r)/delta+2);else h=60*((r-g)/delta+4);}return{h:(h+360)%360,s:max===0?0:delta/max,v:max};}
function likesHsvToHex(h,s,v){const c=v*s,x=c*(1-Math.abs((h/60)%2-1)),m=v-c;let rgb=h<60?[c,x,0]:h<120?[x,c,0]:h<180?[0,c,x]:h<240?[0,x,c]:h<300?[x,0,c]:[c,0,x];return'#'+rgb.map(channel=>Math.round((channel+m)*255).toString(16).padStart(2,'0')).join('');}
function updateLikesColorFromPicker(panel,version,s,v){const input=panel.querySelector('[data-overlay-setting="font_color"]'),h=Number(panel.querySelector('[data-color-hue]').value);setLikesOverlayLayout(version,{...likesOverlayLayouts[version],font_color:likesHsvToHex(h,Math.max(0,Math.min(1,s)),Math.max(0,Math.min(1,v)))});}
const likesOverlayDefaults={x:0,y:0,scale:1,count:5,photo_position:'left',font_color:'#ffffff',shadow:'soft',animation:'float',heart_colors:['#ff4d6d']};
const likesOverlayOptions={};
const likesOverlayLayouts={v2:{...likesOverlayDefaults},v3:{...likesOverlayDefaults,heart_colors:likesOverlayDefaults.heart_colors.slice()}};
const likesOverlayLayoutReady={v2:false,v3:false};
const likesOverlayLayoutTimers={v2:0,v3:0},likesOverlaySaveRevisions={v2:0,v3:0};
const likesOverlaySaveQueues={v2:Promise.resolve(),v3:Promise.resolve()};
function paintLikesOverlayLayout(version) {
  const layout=likesOverlayLayouts[version];
  const panel=document.querySelector(`[data-overlay-controls="${version}"]`);
  if(!panel||!layout)return;
  const countSelect=panel.querySelector('[data-overlay-count]');
  if(countSelect&&countSelect.value!==String(layout.count))countSelect.value=String(layout.count);
  const preview=panel.closest('.tp-overlay-row')?.querySelector('.tp-overlay-preview iframe');
  if(preview)preview.parentElement.style.height='280px';
  const readout=panel.querySelector('[data-overlay-layout-readout]');
  if(readout)readout.textContent=`X: ${layout.x}% · Y: ${layout.y}% · Escala: ${Math.round(layout.scale*100)}%`;
  panel.querySelectorAll('[data-overlay-setting]').forEach(input=>{const key=input.dataset.overlaySetting;if(layout[key]!==undefined&&input.value!==String(layout[key]))input.value=layout[key];});const colorPreview=panel.querySelector('[data-color-preview]'),colorPicker=panel.querySelector('[data-color-picker]');if(colorPreview&&colorPicker){const hsv=likesColorToHsv(layout.font_color);colorPreview.style.setProperty('--tp-color-swatch',layout.font_color);colorPicker.style.setProperty('--tp-picker-hue',`hsl(${hsv.h} 100% 50%)`);colorPicker.querySelector('[data-color-hue]').value=String(Math.round(hsv.h));const area=colorPicker.querySelector('[data-color-sv]');area.style.setProperty('--tp-color-saturation',`${hsv.s*100}%`);const cursor=colorPicker.querySelector('[data-color-cursor]');cursor.style.left=`${hsv.s*100}%`;cursor.style.top=`${(1-hsv.v)*100}%`;}
  const previewFrame=panel.closest('.tp-overlay-row')?.querySelector('.tp-overlay-card iframe');
  if(previewFrame)previewFrame.contentWindow?.postMessage({type:'likes-overlay-preview-config',layout:{...layout,count:4}},location.origin);
  if(version==='v3')paintFloatingLikesPreview(layout);
}
function setLikesOverlayLayout(version,next,save=true) {
  const layout=likesOverlayLayouts[version];if(!layout)return;
  layout.x=Math.round(Math.max(0,Math.min(100,Number(next.x)||0)));
  layout.y=Math.round(Math.max(0,Math.min(100,Number(next.y)||0)));
  layout.scale=Math.round(Math.max(.5,Math.min(2,Number(next.scale)||1))*100)/100;
  layout.count=Math.round(Math.max(1,Math.min(10,Number(next.count??layout.count)||4)));
  for(const key of ['photo_position','font_color','shadow','animation'])if(next[key]!==undefined)layout[key]=next[key];
  if(Array.isArray(next.heart_colors))layout.heart_colors=next.heart_colors.filter(color=>/^#[0-9a-f]{6}$/i.test(color)).slice(0,5);
  paintLikesOverlayLayout(version);
  if(save&&likesOverlayLayoutReady[version]){const panel=document.querySelector(`[data-overlay-controls="${version}"]`),status=panel.querySelector('[data-overlay-layout-status]');status.textContent='Salvando ajustes…';const revision=++likesOverlaySaveRevisions[version];clearTimeout(likesOverlayLayoutTimers[version]);likesOverlayLayoutTimers[version]=setTimeout(()=>saveLikesOverlayLayout(version,revision),100);}
}
function nudgeOverlayPosition(version,direction) {
  const next={...likesOverlayLayouts[version]};
  if(direction==='left')next.x-=1;
  if(direction==='right')next.x+=1;
  if(direction==='up')next.y-=1;
  if(direction==='down')next.y+=1;
  setLikesOverlayLayout(version,next);
}
async function saveLikesOverlayLayout(version,revision) {
  const panel=document.querySelector(`[data-overlay-controls="${version}"]`),status=panel.querySelector('[data-overlay-layout-status]');
  const snapshot={...likesOverlayLayouts[version],heart_colors:[...likesOverlayLayouts[version].heart_colors]};
  likesOverlaySaveQueues[version]=likesOverlaySaveQueues[version].catch(()=>{}).then(async()=>{try{const data=await apiFetch(`/api/likes-overlay/layout?version=${version}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({layout:snapshot})});if(!data||!data.success)throw new Error(data&&data.error||'Não foi possível salvar.');if(revision===likesOverlaySaveRevisions[version])status.textContent='Atualizado na fonte e salvo para esta conta.';}
  catch(error){if(revision===likesOverlaySaveRevisions[version])status.textContent='Não foi possível salvar. Verifique a conexão com o servidor.';}});
  return likesOverlaySaveQueues[version];
}
async function loadLikesOverlayLayout(version) {
  const panel=document.querySelector(`[data-overlay-controls="${version}"]`),status=panel.querySelector('[data-overlay-layout-status]');
  try{const data=await apiFetch(`/api/likes-overlay/layout?version=${version}`);if(!data||!data.success)throw new Error(data&&data.error||'Não foi possível carregar.');likesOverlayOptions[version]=data.options||{};populateLikesOverlayOptions(version,data);setLikesOverlayLayout(version,{...(data.defaults||likesOverlayDefaults),...(data.layout||{})},false);if(version==='v3')paintHeartColorInputs(likesOverlayLayouts.v3.heart_colors);likesOverlayLayoutReady[version]=true;status.textContent='Ajustes salvos para esta conta e aplicados à prévia.';}
  catch(error){status.textContent='Ajustes indisponíveis. Verifique a conexão com o servidor.';}
}
const likesOverlayOptionLabels={photo_position:{left:'Foto à esquerda',right:'Foto à direita',top:'Foto acima',bottom:'Foto abaixo'},shadow:{none:'Sem sombra',soft:'Suave',medium:'Média',strong:'Forte'},animation:{float:'Flutuação suave',rise:'Subida',pop:'Pulsar',sway:'Balanço'} };
function fillOverlaySelect(select,values,labels){const current=select.value;select.replaceChildren(...values.map(value=>{const option=document.createElement('option');option.value=value;option.textContent=labels?.[value]||value;return option;}));if(values.includes(current))select.value=current;}
function populateLikesOverlayOptions(version,data){const panel=document.querySelector(`[data-overlay-controls="${version}"]`);for(const select of panel.querySelectorAll('[data-overlay-setting]')){const key=select.dataset.overlaySetting;fillOverlaySelect(select,data.options?.[key]||[],likesOverlayOptionLabels[key]);}if(version==='v3'){const animation=document.querySelector('[data-floating-setting="animation"]');fillOverlaySelect(animation,data.options?.animation||[],likesOverlayOptionLabels.animation);paintHeartColorInputs(likesOverlayLayouts.v3.heart_colors);}}
function paintLikesOverlayPreviewFrame(frame,layout){if(!frame||!layout)return;const isRankingPreview=Boolean(frame.closest('.tp-overlay-row'));frame.contentWindow?.postMessage({type:'likes-overlay-preview-config',layout:{...layout,...(isRankingPreview?{count:4}:{})}},location.origin);}
function paintFloatingLikesPreview(layout){const frame=document.querySelector('[data-floating-likes] .tp-overlay-preview iframe');paintLikesOverlayPreviewFrame(frame,layout);}
function paintHeartColorInputs(colors){
  const root=document.getElementById('floatingHeartColors');if(!root)return;root.replaceChildren();
  const presets=['#ffffff','#22d3ee','#38bdf8','#8b5cf6','#34d399','#f472b6','#fbbf24','#f87171'];
  (colors||[]).forEach((color,index)=>{
    const item=document.createElement('div');item.className='tp-heart-color';
    const title=document.createElement('span');title.className='tp-heart-color-title';title.textContent=`Coração ${index+1}`;item.append(title);
    const picker=document.createElement('div');picker.className='tp-color-picker';picker.dataset.colorPicker='';
    const control=document.createElement('div');control.className='tp-color-control';
    const toggle=document.createElement('button');toggle.type='button';toggle.className='tp-color-preview';toggle.dataset.colorToggle='';toggle.setAttribute('aria-label',`Selecionar cor do coração ${index+1}`);toggle.setAttribute('aria-expanded','false');control.append(toggle);
    const popover=document.createElement('div');popover.className='tp-color-popover';popover.dataset.colorPopover='';popover.hidden=true;
    const area=document.createElement('div');area.className='tp-color-sv';area.dataset.colorSv='';area.setAttribute('role','slider');area.tabIndex=0;area.setAttribute('aria-label',`Saturação e brilho da cor do coração ${index+1}`);
    const cursor=document.createElement('span');cursor.dataset.colorCursor='';area.append(cursor);popover.append(area);
    const hueWrap=document.createElement('label');hueWrap.className='tp-color-hue-label';const hueText=document.createElement('span');hueText.textContent='Matiz';const hue=document.createElement('input');hue.type='range';hue.min='0';hue.max='359';hue.dataset.colorHue='';hue.setAttribute('aria-label',`Matiz da cor do coração ${index+1}`);hueWrap.append(hueText,hue);popover.append(hueWrap);
    const hexWrap=document.createElement('label');hexWrap.className='tp-color-hex-row';const hexLabel=document.createElement('span');hexLabel.textContent='HEX';const hex=document.createElement('input');hex.className='form-control';hex.type='text';hex.inputMode='text';hex.maxLength=7;hex.pattern='^#[0-9a-fA-F]{6}$';hex.placeholder='#FFFFFF';hex.value=color;hex.setAttribute('aria-label',`Cor do coração ${index+1} em hexadecimal`);hexWrap.append(hexLabel,hex);popover.append(hexWrap);
    const swatches=document.createElement('span');swatches.className='tp-color-presets';swatches.setAttribute('role','group');swatches.setAttribute('aria-label','Cores sugeridas');presets.forEach(preset=>{const button=document.createElement('button');button.type='button';button.dataset.heartColor=preset;button.title=preset;button.setAttribute('aria-label',`Selecionar ${preset}`);button.style.setProperty('--tp-color-swatch',preset);swatches.append(button);});popover.append(swatches);
    picker.append(control,popover);item.append(picker);
    const updatePicker=(nextColor,save=true)=>{
      if(!/^#[0-9a-f]{6}$/i.test(nextColor))return;
      const hsv=likesColorToHsv(nextColor);toggle.style.setProperty('--tp-color-swatch',nextColor);picker.style.setProperty('--tp-picker-hue',`hsl(${hsv.h} 100% 50%)`);hue.value=String(Math.round(hsv.h));area.style.setProperty('--tp-color-saturation',`${hsv.s*100}%`);cursor.style.left=`${hsv.s*100}%`;cursor.style.top=`${(1-hsv.v)*100}%`;hex.value=nextColor;
      if(save){const next=likesOverlayLayouts.v3.heart_colors.slice();next[index]=nextColor;setLikesOverlayLayout('v3',{...likesOverlayLayouts.v3,heart_colors:next});}
    };
    toggle.addEventListener('click',()=>{popover.hidden=!popover.hidden;toggle.setAttribute('aria-expanded',String(!popover.hidden));});
    const updateFromArea=event=>{const rect=area.getBoundingClientRect(),hsv=likesColorToHsv(hex.value);updatePicker(likesHsvToHex(hsv.h,(event.clientX-rect.left)/rect.width,1-(event.clientY-rect.top)/rect.height));};
    area.addEventListener('pointerdown',event=>{area.setPointerCapture(event.pointerId);updateFromArea(event);});area.addEventListener('pointermove',event=>{if(event.buttons)updateFromArea(event);});
    area.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();const hsv=likesColorToHsv(hex.value);updatePicker(likesHsvToHex(hsv.h,hsv.s+(event.key==='ArrowRight'?.04:event.key==='ArrowLeft'?-.04:0),hsv.v+(event.key==='ArrowUp'?.04:event.key==='ArrowDown'?-.04:0)));});
    hue.addEventListener('input',()=>{const hsv=likesColorToHsv(hex.value);updatePicker(likesHsvToHex(Number(hue.value),hsv.s,hsv.v));});
    hex.addEventListener('change',()=>{if(/^#[0-9a-f]{6}$/i.test(hex.value))updatePicker(hex.value.toLowerCase());else hex.value=likesOverlayLayouts.v3.heart_colors[index]||color;});
    swatches.querySelectorAll('[data-heart-color]').forEach(button=>button.addEventListener('click',()=>{updatePicker(button.dataset.heartColor);popover.hidden=true;toggle.setAttribute('aria-expanded','false');}));
    updatePicker(color,false);
    if(index>0){const remove=document.createElement('button');remove.type='button';remove.className='tp-heart-color-remove';remove.textContent='×';remove.title=`Remover cor ${index+1}`;remove.setAttribute('aria-label',remove.title);remove.addEventListener('click',()=>{const next=likesOverlayLayouts.v3.heart_colors.filter((_,i)=>i!==index);setLikesOverlayLayout('v3',{...likesOverlayLayouts.v3,heart_colors:next});paintHeartColorInputs(next);});item.append(remove);}
    root.append(item);
  });
}
function initLikesOverlayLayout() {
  const overlayNames={v2:'Ranking Neon Compacto',v3:'Ranking Pódio Neon'};
  for(const panel of document.querySelectorAll('[data-overlay-controls]')){
    const version=panel.dataset.overlayControls;
    const displayName=overlayNames[version];
    const row=panel.closest('.tp-overlay-row');
    const preview=row?.querySelector('.tp-overlay-card');
    if(displayName&&preview){preview.querySelector('h3').textContent=displayName;const iframe=preview.querySelector('iframe');if(iframe)iframe.title=`Prévia de ${displayName}`;}
    const title=panel.querySelector('h3');
    if(displayName&&title)title.textContent=`Posição e escala · ${displayName}`;
    const movementName=displayName||`ranking ${version}`;
    const dpad=panel.querySelector('.tp-overlay-dpad');
    if(dpad)dpad.setAttribute('aria-label',`Mover ${movementName}`);
    panel.querySelectorAll('[data-overlay-move]').forEach(button=>button.setAttribute('aria-label',`${button.getAttribute('aria-label').replace(/Mover ranking .+ para/,`Mover ${movementName} para`)}`));
    const resetButton=panel.querySelector('[data-overlay-reset]');
    const stepButton=panel.querySelector('[data-overlay-step]');
    if(stepButton)stepButton.remove();
    if(resetButton){resetButton.classList.remove('btn-warning');resetButton.classList.add('btn-dark');panel.querySelector('.tp-overlay-controls-toolbar').append(resetButton);}
    panel.querySelectorAll('[data-overlay-move]').forEach(button=>{
      let repeatTimer=0;
      const stopMoving=()=>{clearInterval(repeatTimer);repeatTimer=0;};
      button.addEventListener('pointerdown',event=>{
        if(event.button!==0&&event.pointerType==='mouse')return;
        event.preventDefault();
        button.setPointerCapture(event.pointerId);
        nudgeOverlayPosition(version,button.dataset.overlayMove);
        repeatTimer=setInterval(()=>nudgeOverlayPosition(version,button.dataset.overlayMove),90);
      });
      button.addEventListener('pointerup',stopMoving);
      button.addEventListener('pointercancel',stopMoving);
      button.addEventListener('lostpointercapture',stopMoving);
      button.addEventListener('click',event=>{if(event.detail===0)nudgeOverlayPosition(version,button.dataset.overlayMove);});
    });
    panel.querySelector('[data-overlay-scale="down"]').addEventListener('click',()=>setLikesOverlayLayout(version,{...likesOverlayLayouts[version],scale:likesOverlayLayouts[version].scale-.05}));
    panel.querySelector('[data-overlay-scale="up"]').addEventListener('click',()=>setLikesOverlayLayout(version,{...likesOverlayLayouts[version],scale:likesOverlayLayouts[version].scale+.05}));
    panel.querySelector('[data-overlay-count]').addEventListener('change',event=>setLikesOverlayLayout(version,{...likesOverlayLayouts[version],count:Number(event.currentTarget.value)}));
    panel.querySelectorAll('[data-overlay-setting]').forEach(input=>input.addEventListener('change',()=>{const key=input.dataset.overlaySetting;if(key==='font_color'&&!/^#[0-9a-f]{6}$/i.test(input.value)){input.value=likesOverlayLayouts[version].font_color;return;}setLikesOverlayLayout(version,{...likesOverlayLayouts[version],[key]:input.value});}));const colorPicker=panel.querySelector('[data-color-picker]'),colorToggle=colorPicker.querySelector('[data-color-toggle]'),colorPopover=colorPicker.querySelector('[data-color-popover]'),colorArea=colorPicker.querySelector('[data-color-sv]'),hueInput=colorPicker.querySelector('[data-color-hue]');colorToggle.addEventListener('click',()=>{colorPopover.hidden=!colorPopover.hidden;colorToggle.setAttribute('aria-expanded',String(!colorPopover.hidden));});const updateColorArea=event=>{const rect=colorArea.getBoundingClientRect();updateLikesColorFromPicker(panel,version,(event.clientX-rect.left)/rect.width,1-(event.clientY-rect.top)/rect.height);};colorArea.addEventListener('pointerdown',event=>{colorArea.setPointerCapture(event.pointerId);updateColorArea(event);});colorArea.addEventListener('pointermove',event=>{if(event.buttons)updateColorArea(event);});hueInput.addEventListener('input',()=>{const hsv=likesColorToHsv(panel.querySelector('[data-overlay-setting="font_color"]').value);updateLikesColorFromPicker(panel,version,hsv.s,hsv.v);});colorArea.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();const hsv=likesColorToHsv(panel.querySelector('[data-overlay-setting="font_color"]').value);updateLikesColorFromPicker(panel,version,hsv.s+(event.key==='ArrowRight'?0.04:event.key==='ArrowLeft'?-0.04:0),hsv.v+(event.key==='ArrowUp'?0.04:event.key==='ArrowDown'?-0.04:0));});colorPicker.querySelectorAll('[data-overlay-color]').forEach(button=>button.addEventListener('click',()=>{colorPopover.hidden=true;colorToggle.setAttribute('aria-expanded','false');setLikesOverlayLayout(version,{...likesOverlayLayouts[version],font_color:button.dataset.overlayColor});}));
    panel.querySelector('[data-overlay-reset]').addEventListener('click',()=>setLikesOverlayLayout(version,{x:0,y:0,scale:1}));
    paintLikesOverlayLayout(version);
  }
  const floatingAnimation=document.querySelector('[data-floating-setting="animation"]');
  floatingAnimation.addEventListener('change',()=>setLikesOverlayLayout('v3',{...likesOverlayLayouts.v3,animation:floatingAnimation.value}));
  document.getElementById('addHeartColor').addEventListener('click',()=>{const colors=likesOverlayLayouts.v3.heart_colors,maximum=likesOverlayOptions.v3?.heart_colors_max||5;if(colors.length>=maximum)return;const next=[...colors,'#26d9ff'];setLikesOverlayLayout('v3',{...likesOverlayLayouts.v3,heart_colors:next});paintHeartColorInputs(next);});
  document.addEventListener('pointerdown',event=>{if(!event.target.closest('[data-color-picker]'))document.querySelectorAll('[data-color-popover]').forEach(popover=>{popover.hidden=true;popover.parentElement.querySelector('[data-color-toggle]')?.setAttribute('aria-expanded','false');});});document.addEventListener('keydown',event=>{if(event.key==='Escape')document.querySelectorAll('[data-color-popover]').forEach(popover=>{popover.hidden=true;popover.parentElement.querySelector('[data-color-toggle]')?.setAttribute('aria-expanded','false');});});document.querySelectorAll('.tp-overlay-preview iframe,[data-floating-likes] iframe').forEach(frame=>frame.addEventListener('load',()=>{const version=frame.closest('[data-floating-likes]')?'v3':frame.closest('.tp-overlay-row')?.querySelector('[data-overlay-controls]')?.dataset.overlayControls;if(version)paintLikesOverlayPreviewFrame(frame,likesOverlayLayouts[version]);}));
  paintHeartColorInputs(likesOverlayLayouts.v3.heart_colors);
  Promise.all([loadLikesOverlayLayout('v2'),loadLikesOverlayLayout('v3')]).then(()=>{const fountainStatus=document.getElementById('floatingConfigStatus');if(fountainStatus)fountainStatus.textContent='Preferências salvas nesta conta.';});
}
initLikesOverlayLayout();
const giftRankingDefaults={x:0,y:0,scale:1,count:10};
let giftRankingLayoutReady=false,giftRankingSaveTimer=0,giftRankingSaveRevision=0,giftRankingSaveQueue=Promise.resolve();
function giftRankingStorageKey(){
  try{const payload=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));return `tikplay.gift-ranking.v3.${payload.sub||payload.id||'account'}`;}catch{return 'tikplay.gift-ranking.v3.account';}
}
let giftRankingLayout={...giftRankingDefaults};
function paintGiftRankingLayout(){
  const panel=document.querySelector('[data-gift-ranking]');if(!panel)return;
  const frames=document.querySelectorAll('[data-gift-ranking-preview="v3"]'),readout=panel.querySelector('[data-gift-ranking-readout]'),count=panel.querySelector('#giftRankingCount');
  readout.textContent=`X: ${Math.round(giftRankingLayout.x)}% · Y: ${Math.round(giftRankingLayout.y)}% · Escala: ${Math.round(giftRankingLayout.scale*100)}%`;
  count.value=String(giftRankingLayout.count);
  frames.forEach(frame=>frame.contentWindow?.postMessage({type:'gift-ranking-preview-config',layout:giftRankingLayout},location.origin));
  try{localStorage.setItem(giftRankingStorageKey(),JSON.stringify(giftRankingLayout));}catch{}
}
function saveGiftRankingLayout(){
  const panel=document.querySelector('[data-gift-ranking]'),status=panel.querySelector('[data-gift-ranking-status]');
  const revision=++giftRankingSaveRevision,snapshot={...giftRankingLayout};
  status.textContent='Salvando ajustes…';
  giftRankingSaveQueue=giftRankingSaveQueue.catch(()=>{}).then(async()=>{
    try{
      const data=await apiFetch('/api/gift-ranking/layout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({layout:snapshot})});
      if(!data?.success)throw new Error(data?.error||'Não foi possível salvar.');
      try{localStorage.setItem(`${giftRankingStorageKey()}.migrated`,'1');}catch{}
      if(revision===giftRankingSaveRevision)status.textContent='Ajustes salvos para esta conta e aplicados à fonte.';
    }catch(error){if(revision===giftRankingSaveRevision)status.textContent='Não foi possível salvar os ajustes. Verifique a conexão.';}
  });
}
function updateGiftRankingLayout(next){
  giftRankingLayout={x:Math.max(0,Math.min(100,Number(next.x)||0)),y:Math.max(0,Math.min(100,Number(next.y)||0)),scale:Math.max(.5,Math.min(2,Number(next.scale)||1)),count:Math.max(1,Math.min(10,Number(next.count)||10))};
  paintGiftRankingLayout();
  if(giftRankingLayoutReady){clearTimeout(giftRankingSaveTimer);giftRankingSaveTimer=setTimeout(saveGiftRankingLayout,150);}
}
function giftRankingPublicUrl(data,version='v3'){
  return stableOverlayUrl(version==='v4'?'gifts-v4':'gifts-v3');
}
async function giftRankingLink(copy,version='v3'){
  const panel=document.querySelector('[data-gift-ranking]'),vertical=version==='v4';
  const status=vertical?document.querySelector('[data-gift-ranking-v4-link-status]'):panel.querySelector('[data-gift-ranking-status]');
  const opened=copy?null:window.open('about:blank','_blank');if(opened)opened.opener=null;
  status.textContent='Preparando link público…';
  try{
    const url=await giftRankingPublicUrl(null,version);
    if(copy){await navigator.clipboard.writeText(url);status.textContent='Link permanente copiado. Cole na fonte de navegador.';}
    else if(opened){opened.location.href=url;status.textContent='Sobreposição aberta.';}
    else status.textContent='Permita abrir a janela ou use Copiar link público.';
  }catch(error){if(opened)opened.close();status.textContent=error.message;}
}
function initGiftRankingOverlay(){
  const panel=document.querySelector('[data-gift-ranking]');if(!panel)return;
  try{const saved=JSON.parse(localStorage.getItem(giftRankingStorageKey())||'null');if(saved)giftRankingLayout={...giftRankingDefaults,...saved};}catch{}
  panel.querySelector('[data-gift-ranking-open]').addEventListener('click',()=>giftRankingLink(false));
  panel.querySelector('[data-gift-ranking-copy]').addEventListener('click',()=>giftRankingLink(true));
  document.querySelector('[data-gift-ranking-v4-open]')?.addEventListener('click',()=>giftRankingLink(false,'v4'));
  document.querySelector('[data-gift-ranking-v4-copy]')?.addEventListener('click',()=>giftRankingLink(true,'v4'));
  panel.querySelector('#giftRankingCount').addEventListener('change',event=>updateGiftRankingLayout({...giftRankingLayout,count:Number(event.currentTarget.value)}));
  panel.querySelectorAll('[data-gift-ranking-move]').forEach(button=>{
    let timer=0;const move=()=>{const delta=button.dataset.giftRankingMove==='left'?{x:-1}:button.dataset.giftRankingMove==='right'?{x:1}:button.dataset.giftRankingMove==='up'?{y:-1}:{y:1};updateGiftRankingLayout({...giftRankingLayout,...delta,x:giftRankingLayout.x+(delta.x||0),y:giftRankingLayout.y+(delta.y||0)});};
    const stop=()=>{clearInterval(timer);timer=0;};
    button.addEventListener('pointerdown',event=>{if(event.button!==0&&event.pointerType==='mouse')return;event.preventDefault();button.setPointerCapture(event.pointerId);move();timer=setInterval(move,90);});
    button.addEventListener('pointerup',stop);button.addEventListener('pointercancel',stop);button.addEventListener('lostpointercapture',stop);button.addEventListener('click',event=>{if(event.detail===0)move();});
  });
  panel.querySelector('[data-gift-ranking-scale="down"]').addEventListener('click',()=>updateGiftRankingLayout({...giftRankingLayout,scale:giftRankingLayout.scale-.05}));
  panel.querySelector('[data-gift-ranking-scale="up"]').addEventListener('click',()=>updateGiftRankingLayout({...giftRankingLayout,scale:giftRankingLayout.scale+.05}));
  panel.querySelector('[data-gift-ranking-reset]').addEventListener('click',()=>updateGiftRankingLayout(giftRankingDefaults));
  document.querySelectorAll('[data-gift-ranking-preview="v3"]').forEach(frame=>frame.addEventListener('load',paintGiftRankingLayout));
  paintGiftRankingLayout();
  const status=panel.querySelector('[data-gift-ranking-status]');status.textContent='Carregando ajustes salvos…';
  apiFetch('/api/gift-ranking/layout').then(async data=>{
    if(!data?.success)throw new Error(data?.error||'Não foi possível carregar.');
    const saved=JSON.parse(localStorage.getItem(giftRankingStorageKey())||'null');
    const migrated=localStorage.getItem(`${giftRankingStorageKey()}.migrated`)==='1';
    const serverLayout={...giftRankingDefaults,...(data.layout||{})};
    if(!migrated&&saved&&!data.configured){
      giftRankingLayout={...giftRankingDefaults,...saved};
      paintGiftRankingLayout();
      giftRankingLayoutReady=true;
      saveGiftRankingLayout();
      return;
    }
    giftRankingLayout=serverLayout;paintGiftRankingLayout();giftRankingLayoutReady=true;
    try{localStorage.setItem(`${giftRankingStorageKey()}.migrated`,'1');}catch{}
    status.textContent='Ajustes salvos para esta conta e aplicados à prévia.';
  }).catch(()=>{giftRankingLayoutReady=true;status.textContent='Ajustes locais ativos. Não foi possível sincronizar com a fonte.';});
}
initGiftRankingOverlay();
const giftRankingVerticalDefaults={x:0,y:0,scale:1};
let giftRankingVerticalLayout={...giftRankingVerticalDefaults};
let giftRankingVerticalReady=false,giftRankingVerticalSaveTimer=0,giftRankingVerticalRevision=0,giftRankingVerticalSaveQueue=Promise.resolve();
function giftRankingVerticalStorageKey(){
  try{const payload=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));return `tikplay.gift-ranking.v4.${payload.sub||payload.id||'account'}`;}catch{return 'tikplay.gift-ranking.v4.account';}
}
function paintGiftRankingVerticalLayout(){
  const frame=document.querySelector('[data-gift-ranking-preview="v4"]'),readout=document.querySelector('[data-gift-ranking-v4-readout]');
  if(!readout)return;
  readout.textContent=`X: ${Math.round(giftRankingVerticalLayout.x)}% · Y: ${Math.round(giftRankingVerticalLayout.y)}% · Escala: ${Math.round(giftRankingVerticalLayout.scale*100)}%`;
  if(frame){
    const layout={...giftRankingVerticalLayout};
    let applied=false;
    try{
      const position=frame.contentDocument?.querySelector('[data-gift-position]');
      if(position){position.style.left=`${layout.x}%`;position.style.top=`${layout.y}%`;position.style.transform=`scale(${layout.scale})`;applied=true;}
    }catch{}
    if(!applied)frame.contentWindow?.postMessage({type:'gift-ranking-vertical-preview-config',layout},'*');
  }
  try{localStorage.setItem(giftRankingVerticalStorageKey(),JSON.stringify(giftRankingVerticalLayout));}catch{}
}
function saveGiftRankingVerticalLayout(){
  const status=document.querySelector('[data-gift-ranking-v4-layout-status]');
  const revision=++giftRankingVerticalRevision,snapshot={...giftRankingVerticalLayout};
  status.textContent='Salvando ajustes independentes…';
  giftRankingVerticalSaveQueue=giftRankingVerticalSaveQueue.catch(()=>{}).then(async()=>{
    try{
      const data=await apiFetch('/api/gift-ranking/vertical-layout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({layout:snapshot})});
      if(!data?.success)throw new Error(data?.error||'Não foi possível salvar.');
      try{localStorage.setItem(`${giftRankingVerticalStorageKey()}.migrated`,'1');}catch{}
      if(revision===giftRankingVerticalRevision)status.textContent='Posição e escala do V4 salvas separadamente.';
    }catch{if(revision===giftRankingVerticalRevision)status.textContent='Não foi possível salvar os ajustes do V4.';}
  });
}
function updateGiftRankingVerticalLayout(next){
  giftRankingVerticalLayout={x:Math.max(0,Math.min(100,Number(next.x)||0)),y:Math.max(0,Math.min(100,Number(next.y)||0)),scale:Math.max(.5,Math.min(2,Number(next.scale)||1))};
  paintGiftRankingVerticalLayout();
  if(giftRankingVerticalReady){clearTimeout(giftRankingVerticalSaveTimer);giftRankingVerticalSaveTimer=setTimeout(saveGiftRankingVerticalLayout,150);}
}
function initGiftRankingVerticalLayout(){
  const panel=document.querySelector('[data-gift-ranking-v4-controls]');if(!panel)return;
  try{const saved=JSON.parse(localStorage.getItem(giftRankingVerticalStorageKey())||'null');if(saved)giftRankingVerticalLayout={...giftRankingVerticalDefaults,...saved};}catch{}
  panel.querySelectorAll('[data-gift-ranking-v4-move]').forEach(button=>{
    let timer=0;const move=()=>{const direction=button.dataset.giftRankingV4Move;const delta=direction==='left'?{x:-1}:direction==='right'?{x:1}:direction==='up'?{y:-1}:{y:1};updateGiftRankingVerticalLayout({...giftRankingVerticalLayout,x:giftRankingVerticalLayout.x+(delta.x||0),y:giftRankingVerticalLayout.y+(delta.y||0)});};
    const stop=()=>{clearInterval(timer);timer=0;};
    button.addEventListener('pointerdown',event=>{if(event.button!==0&&event.pointerType==='mouse')return;event.preventDefault();button.setPointerCapture(event.pointerId);move();timer=setInterval(move,90);});
    button.addEventListener('pointerup',stop);button.addEventListener('pointercancel',stop);button.addEventListener('lostpointercapture',stop);button.addEventListener('click',event=>{if(event.detail===0)move();});
  });
  panel.querySelector('[data-gift-ranking-v4-scale="down"]').addEventListener('click',()=>updateGiftRankingVerticalLayout({...giftRankingVerticalLayout,scale:giftRankingVerticalLayout.scale-.05}));
  panel.querySelector('[data-gift-ranking-v4-scale="up"]').addEventListener('click',()=>updateGiftRankingVerticalLayout({...giftRankingVerticalLayout,scale:giftRankingVerticalLayout.scale+.05}));
  panel.querySelector('[data-gift-ranking-v4-reset]').addEventListener('click',()=>updateGiftRankingVerticalLayout(giftRankingVerticalDefaults));
  document.querySelectorAll('[data-gift-ranking-preview="v4"]').forEach(frame=>frame.addEventListener('load',paintGiftRankingVerticalLayout));
  paintGiftRankingVerticalLayout();
  const status=panel.querySelector('[data-gift-ranking-v4-layout-status]');status.textContent='Carregando ajustes independentes…';
  apiFetch('/api/gift-ranking/vertical-layout').then(async data=>{
    if(!data?.success)throw new Error(data?.error||'Não foi possível carregar.');
    const saved=JSON.parse(localStorage.getItem(giftRankingVerticalStorageKey())||'null');
    if(!data.configured){
      // Mantém a posição anterior do ranking compartilhado no primeiro uso;
      // depois desse salvamento, o V4 passa a ter preferências próprias.
      giftRankingVerticalLayout={...giftRankingVerticalDefaults,...(saved||data.layout||{})};paintGiftRankingVerticalLayout();giftRankingVerticalReady=true;saveGiftRankingVerticalLayout();return;
    }
    giftRankingVerticalLayout={...giftRankingVerticalDefaults,...(data.layout||{})};paintGiftRankingVerticalLayout();giftRankingVerticalReady=true;
    try{localStorage.setItem(`${giftRankingVerticalStorageKey()}.migrated`,'1');}catch{}
    status.textContent='Ajustes independentes do V4 carregados.';
  }).catch(()=>{giftRankingVerticalReady=true;status.textContent='Ajustes locais ativos; não foi possível sincronizar o V4.';});
}
initGiftRankingVerticalLayout();
initOverlayLinkMigration();
