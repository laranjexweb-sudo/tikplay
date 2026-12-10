let nativeSupportReady = false;
let nativeSupportTicketId = null;
let nativeSupportFiles = [];
let nativeSupportPreviewUrls = [];
let nativeSupportAttachmentUrls = [];
let nativeSupportArticleSource = '';
async function nativeSupportInit() {
  if (nativeSupportReady) return;
  nativeSupportReady = true;
  const root = document.getElementById('tab-support');
  const $ = id => document.getElementById(`native${id}`);
  [['TicketForm','TicketCategory'],['SuggestionForm','SuggestionType'],['TicketReplyForm','TicketReply'],['HelpSearchForm','HelpSearch']].forEach(([formId,fieldId])=>{const form=$(formId),button=form?.querySelector('button');if(form){form.noValidate=true;}if(button)button.type='submit';const field=$(fieldId);if(formId==='TicketForm'&&field)field.required=false;});
  const supportToken = localStorage.getItem('token');
  const statusNames = {novo:'Novo',em_atendimento:'Em atendimento',aguardando_usuario:'Aguardando você',resolvido:'Resolvido',fechado:'Fechado',recebida:'Recebida',em_avaliacao:'Em avaliação',planejada:'Planejada',em_desenvolvimento:'Em desenvolvimento',implementada:'Implementada',nao_planejada:'Não planejada'};
  const typeNames = {nova_funcionalidade:'Nova funcionalidade',melhoria:'Melhoria',novo_jogo:'Novo jogo',melhoria_jogo:'Melhoria de jogo',interface:'Interface',integracao:'Integração',outro:'Outro'};
  let nativeSupportGameNames = {};
  const nativeSupportGameName = (id, fallback='Geral') => id ? (nativeSupportGameNames[id] || id) : fallback;
  const escText = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const api = async (url, options = {}, auth = true) => {
    const headers = new Headers(options.headers || {});
    if (auth && supportToken) headers.set('Authorization', `Bearer ${supportToken}`);
    if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type','application/json');
    const response = await fetch(url,{...options,headers});
    if (response.status === 401) throw new Error('Sua sessão expirou. Entre novamente no TikPlay.');
    const data = (response.headers.get('content-type') || '').includes('application/json') ? await response.json() : null;
    if (!response.ok || data?.success === false) throw new Error(data?.error || `Não foi possível concluir (${response.status}).`);
    return data;
  };
  const bindSubmitButton = formId => { const form=$(formId),button=form?.querySelector('button[type="submit"]'); if(!form||!button)return; button.addEventListener('click',event=>{event.preventDefault();form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));}); };
  const notice = (id, message, error = false) => { const el=$(id); if(!el)return; el.textContent=message || ''; el.classList.toggle('tp-help-error',error); };
  const validateForm = (form, id) => { const firstInvalid=form.querySelector(':invalid'); if(!firstInvalid)return true; notice(id,firstInvalid.validationMessage||'Confira os campos obrigatórios antes de enviar.',true); firstInvalid.focus(); return false; };
  const setOptions = (id, values, labels, first) => { const select=$(id); if(!select)return; const old=select.value; select.innerHTML=`<option value="">${first}</option>`+(values||[]).map(v=>`<option value="${escText(v)}">${escText(labels?.[v]||v)}</option>`).join(''); if((values||[]).includes(old))select.value=old; };
  const date = value => { if(!value)return '—'; const d=new Date(String(value).replace(' ','T')+(String(value).includes('Z')?'':'Z')); return Number.isNaN(d.getTime())?String(value):new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(d); };
  const statusBadge = status => `<span class="tp-help-badge" data-status="${escText(status)}">${escText(statusNames[status]||status||'—')}</span>`;
  const setView = (view, extra = {}) => {
    root.querySelectorAll('[data-support-screen]').forEach(el => { el.hidden=el.dataset.supportScreen!==view; });
    root.querySelectorAll('.tp-support-tab').forEach(el => { const active=el.dataset.supportView===view || (view==='article'&&el.dataset.supportView==='articles') || (view.startsWith('new-')&&el.dataset.supportView==='home'); el.classList.toggle('is-active',active); el.setAttribute('aria-current',active?'page':'false'); });
    if(view==='articles') loadArticles(); if(view==='tickets') loadTickets(); if(view==='suggestions')loadSuggestions();
    if(view==='new-ticket') loadTicketOptions(); if(view==='new-suggestion') loadGameOptions();
    if(view==='ticket'&&extra.id) loadTicket(extra.id);
    root.dataset.supportView=view;
  };
  async function loadGameOptions() {
    const data=await api('/api/support/games');
    nativeSupportGameNames={...(data.game_labels||{}),...(data.games||[]).reduce((labels,game)=>{labels[game.slug]=game.name;return labels;},{})};
    ['TicketGame','SuggestionGame'].forEach(id=>{const select=$(id);if(select)select.innerHTML='<option value="">Nenhum / Geral</option>'+(data.games||[]).map(g=>`<option value="${escText(g.slug)}">${escText(g.name)}</option>`).join('');});
    setOptions('TicketStatus',data.ticket_statuses,statusNames,'Todos'); setOptions('SuggestionStatus',data.suggestion_statuses,statusNames,'Todos');
    setOptions('SuggestionType',data.suggestion_types,typeNames,'Selecione um tipo');
    setOptions('TicketPriority',data.ticket_priorities,{baixa:'Baixa',normal:'Normal',alta:'Alta',urgente:'Urgente'},'Selecione');
    return data;
  }
  async function loadTicketOptions() {
    try { const [cats,games]=await Promise.all([api('/api/support/categories'),api('/api/support/games')]);
      $('TicketCategory').innerHTML='<option value="">Selecione uma categoria</option>'+(cats.categories||[]).map(c=>`<option value="${escText(c.id)}">${escText(c.name)}</option>`).join('');
      $('TicketGame').innerHTML='<option value="">Nenhum / Geral</option>'+(games.games||[]).map(g=>`<option value="${escText(g.slug)}">${escText(g.name)}</option>`).join('');
      setOptions('TicketPriority',games.ticket_priorities,{baixa:'Baixa',normal:'Normal',alta:'Alta',urgente:'Urgente'},'Selecione'); $('TicketPriority').value='normal';
    } catch(e) { notice('TicketFormNotice',e.message,true); }
  }
  async function loadArticles() {
    notice('HelpStatus','Carregando artigos…');
    try {
      const [cats, articles]=await Promise.all([api('/api/help/categories',{},false),api('/api/help/articles?page=1&pageSize=200',{},false)]);
      const all=articles.items||[], categoryMap=new Map((cats.categories||[]).map(c=>[String(c.id),c.name]));
      const catSelect=$('HelpCategory'), oldCat=catSelect.value;
      catSelect.innerHTML='<option value="">Todas as categorias</option>'+(cats.categories||[]).map(c=>`<option value="${escText(c.id)}">${escText(c.name)}</option>`).join(''); catSelect.value=oldCat;
      const games=new Map(all.filter(a=>a.game_id).map(a=>[a.game_id,a.game_name||a.game_id])); const gameSelect=$('HelpGame'),oldGame=gameSelect.value;
      gameSelect.innerHTML='<option value="">Todos os jogos</option>'+[...games].map(([id,name])=>`<option value="${escText(id)}">${escText(name)}</option>`).join(''); gameSelect.value=oldGame;
      const query=($('HelpSearch')?.value||'').trim().toLocaleLowerCase('pt-BR'), category=catSelect.value, game=gameSelect.value;
      const filtered=all.filter(a=>(!query||`${a.title} ${a.summary||''}`.toLocaleLowerCase('pt-BR').includes(query))&&(!category||String(a.category_id)===category)&&(!game||a.game_id===game));
      $('HelpArticles').innerHTML=filtered.length?filtered.map(a=>`<button type="button" class="tp-help-row" data-native-article="${escText(a.slug)}"><span><strong>${escText(a.title)}</strong><p>${escText(a.summary||'')}</p><p>${escText(a.category_name||categoryMap.get(String(a.category_id))||'Central de Ajuda')}${a.game_id?` · ${escText(a.game_name||a.game_id)}`:''}</p></span><span aria-hidden="true">›</span></button>`).join(''):'<div class="tp-help-panel"><h2>Nenhum artigo encontrado</h2><p class="tp-help-muted">Tente outros termos ou filtros.</p></div>';
      $('HelpArticles').querySelectorAll('[data-native-article]').forEach(button=>button.addEventListener('click',()=>{void openArticle(button.dataset.nativeArticle);}));
      notice('HelpStatus',`${filtered.length} artigo(s)`);
    } catch(e) { $('HelpArticles').replaceChildren(); notice('HelpStatus',e.message,true); }
  }
  function markdown(source) {
    const safe=escText(source), lines=safe.replace(/\r/g,'').split('\n'), out=[]; let list='';
    const inline=s=>s.replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/\*([^*]+)\*/g,'<em>$1</em>').replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,'<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    const close=()=>{if(list){out.push(`</${list}>`);list='';}};
    for(const line of lines){const h=line.match(/^(#{1,3})\s+(.+)$/),o=line.match(/^\d+\.\s+(.+)$/),b=line.match(/^[-*]\s+(.+)$/);if(h){close();const n=h[1].length;out.push(`<h${n+1}>${inline(h[2])}</h${n+1}>`);}else if(o||b){const type=o?'ol':'ul';if(list!==type){close();list=type;out.push(`<${type}>`);}out.push(`<li>${inline((o||b)[1])}</li>`);}else{close();if(line.trim())out.push(`<p>${inline(line)}</p>`);}}
    close(); return out.join('');
  }
  async function openArticle(slug) {
    setView('article');
    $('ArticleTitle').textContent='Carregando artigo…';$('ArticleSummary').textContent='';$('ArticleCategory').textContent='CENTRAL DE AJUDA';$('ArticleContent').replaceChildren();notice('ArticleStatus','Buscando conteúdo…');
    try {const {article:a}=await api(`/api/help/articles/${encodeURIComponent(slug)}`,{},false);nativeSupportArticleSource=a.slug;$('ArticleTitle').textContent=a.title;$('ArticleSummary').textContent=a.summary||'';$('ArticleCategory').textContent=a.category_name||'CENTRAL DE AJUDA';$('ArticleContent').innerHTML=markdown(a.content||'');notice('ArticleStatus','');}
    catch(e){$('ArticleTitle').textContent='Não foi possível abrir este artigo';$('ArticleSummary').textContent='Tente novamente ou volte à lista de artigos.';$('ArticleContent').replaceChildren();notice('ArticleStatus',e.message,true);}
  }
  async function loadTickets() {
    notice('TicketNotice','Carregando chamados…');
    try { const status=$('TicketStatus').value, data=await api('/api/support/tickets?page=1&pageSize=100'+(status?`&status=${encodeURIComponent(status)}`:''));const items=data.items||[];
      $('TicketList').innerHTML=items.length?items.map(t=>`<button type="button" class="tp-help-row" data-native-ticket="${escText(t.id)}"><span><strong>#${escText(t.id)} · ${escText(t.subject)}</strong><p>${escText(t.category_name||'Geral')} · ${escText(nativeSupportGameName(t.game_id,'Sem jogo'))} · Atualizado ${escText(date(t.updated_at))}</p></span>${statusBadge(t.status)}</button>`).join(''):'<div class="tp-help-panel"><h2>Nenhum chamado encontrado</h2><p class="tp-help-muted">Se precisar, abra um novo chamado.</p></div>';
      $('OpenTicketCount').textContent=`${items.filter(t=>!['resolvido','fechado'].includes(t.status)).length} em aberto`;notice('TicketNotice','');
    }catch(e){notice('TicketNotice',e.message,true);}
  }
  async function loadSuggestions() {
    notice('SuggestionNotice','Carregando sugestões…');
    try {const status=$('SuggestionStatus').value,data=await api('/api/support/suggestions?page=1&pageSize=100'+(status?`&status=${encodeURIComponent(status)}`:'')),items=data.items||[];
      $('SuggestionList').innerHTML=items.length?items.map(s=>`<article class="tp-help-row"><span><strong>${escText(s.title)}</strong><p>${escText(typeNames[s.type]||s.type)} · ${escText(nativeSupportGameName(s.game_id))} · ${escText(date(s.created_at))}</p></span>${statusBadge(s.status)}</article>`).join(''):'<div class="tp-help-panel"><h2>Nenhuma sugestão enviada</h2><p class="tp-help-muted">Sua próxima ideia pode ajudar a melhorar o TikPlay.</p></div>';notice('SuggestionNotice','');
    }catch(e){notice('SuggestionNotice',e.message,true);}
  }
  async function loadTicket(id) {
    nativeSupportTicketId=id; nativeSupportAttachmentUrls.forEach(URL.revokeObjectURL);nativeSupportAttachmentUrls=[];$('TicketTitle').textContent=`Chamado #${id}`;$('TicketMeta').textContent='Carregando…';
    try {const data=await api(`/api/support/tickets/${encodeURIComponent(id)}`),t=data.ticket;$('TicketTitle').textContent=`#${t.id} · ${t.subject}`;$('TicketMeta').textContent=`${t.category_name||'Geral'} · ${nativeSupportGameName(t.game_id,'Sem jogo')} · ${statusNames[t.status]||t.status} · Aberto ${date(t.created_at)}`;
      $('TicketMessages').innerHTML=(data.messages||[]).map(m=>`<article class="tp-help-message" data-sender="${escText(m.sender_type)}"><strong>${m.sender_type==='staff'?'Suporte TikPlay':'Você'}</strong><time class="tp-help-muted tp-help-time">${escText(date(m.created_at))}</time><p>${escText(m.message)}</p></article>`).join('')||'<p class="tp-help-muted">Nenhuma mensagem neste chamado.</p>';$('TicketMessages').scrollTop=$('TicketMessages').scrollHeight;
      const closed=t.status==='fechado';$('TicketReplyForm').hidden=closed;$('CloseTicket').hidden=closed;$('TicketAttachments').replaceChildren();
      for(const item of data.attachments||[]){try{const r=await fetch(`/api/support/attachments/${encodeURIComponent(item.id)}`,{headers:{Authorization:`Bearer ${supportToken}`}});if(!r.ok)continue;const url=URL.createObjectURL(await r.blob());nativeSupportAttachmentUrls.push(url);const img=document.createElement('img');img.src=url;img.alt=`Anexo do chamado #${t.id}`;$('TicketAttachments').append(img);}catch(_){}}
    }catch(e){notice('TicketDetailNotice',e.message,true);}
  }
  function renderPreviews(){nativeSupportPreviewUrls.forEach(URL.revokeObjectURL);nativeSupportPreviewUrls=[];$('TicketPreviews').replaceChildren();nativeSupportFiles.forEach((file,index)=>{const url=URL.createObjectURL(file);nativeSupportPreviewUrls.push(url);const item=document.createElement('div');item.className='tp-help-preview';item.innerHTML=`<img src="${url}" alt="Prévia ${index+1}"><button type="button" aria-label="Remover ${escText(file.name)}" data-native-remove-file="${index}">×</button>`;$('TicketPreviews').append(item);});}
  root.addEventListener('click', async event=>{
    const view=event.target.closest('[data-support-view]')?.dataset.supportView;if(view){event.preventDefault();setView(view);return;}
    const ticket=event.target.closest('[data-native-ticket]');if(ticket){setView('ticket',{id:ticket.dataset.nativeTicket});return;}
    const remove=event.target.closest('[data-native-remove-file]');if(remove){nativeSupportFiles.splice(Number(remove.dataset.nativeRemoveFile),1);renderPreviews();}
  });
  $('HelpSearchForm').addEventListener('submit',e=>{e.preventDefault();setView('articles');});
  ['HelpCategory','HelpGame'].forEach(id=>$(id).addEventListener('change',loadArticles));
  $('TicketStatus').addEventListener('change',loadTickets);$('SuggestionStatus').addEventListener('change',loadSuggestions);
  $('ArticleTicket').addEventListener('click',()=>{setView('new-ticket');setTimeout(()=>{if(nativeSupportArticleSource)$('TicketForm').dataset.sourceArticleSlug=nativeSupportArticleSource;},0);});
  $('TicketFiles').addEventListener('change',()=>{const incoming=Array.from($('TicketFiles').files||[]),combined=[...nativeSupportFiles,...incoming],exts=new Set(['png','jpg','jpeg','gif','webp','bmp','heic','heif']);$('TicketFiles').value='';if(combined.length>5){notice('TicketFormNotice','Selecione no máximo 5 imagens por chamado.',true);return;}const invalid=combined.find(f=>!exts.has(f.name.split('.').pop().toLowerCase())||!f.type.startsWith('image/'));if(invalid){notice('TicketFormNotice',`${invalid.name}: formato de imagem não aceito.`,true);return;}const large=combined.find(f=>f.size>5*1024*1024);if(large){notice('TicketFormNotice',`${large.name} excede o limite de 5 MB.`,true);return;}nativeSupportFiles=combined;notice('TicketFormNotice','');renderPreviews();});
  $('TicketForm').addEventListener('submit',async e=>{e.preventDefault();const button=e.submitter||e.currentTarget.querySelector('button[type="submit"],button:not([type])');if(!button)return;if(!validateForm(e.currentTarget,'TicketFormNotice'))return;button.disabled=true;notice('TicketFormNotice','Enviando chamado…');try{const payload={subject:$('TicketSubject').value.trim(),message:$('TicketMessage').value.trim(),category_id:$('TicketCategory').value||undefined,game_id:$('TicketGame').value||'',priority:$('TicketPriority').value};if(nativeSupportArticleSource)payload.source_article_slug=nativeSupportArticleSource;const {ticket}=await api('/api/support/tickets',{method:'POST',body:JSON.stringify(payload)});let warning='';if(nativeSupportFiles.length){const form=new FormData();nativeSupportFiles.forEach(f=>form.append('files',f));try{await api(`/api/support/tickets/${ticket.id}/attachments`,{method:'POST',body:form});}catch(err){warning=` O chamado foi aberto, mas os anexos falharam: ${err.message}`;}}$('SupportSuccessTitle').textContent='Chamado aberto';$('SupportSuccessText').textContent=`Chamado #${ticket.id} · ${ticket.subject}.${warning}`;nativeSupportFiles=[];nativeSupportArticleSource='';renderPreviews();setView('success');loadTickets();}catch(err){notice('TicketFormNotice',err.message,true);}finally{button.disabled=false;}});
  $('SuggestionForm').addEventListener('submit',async e=>{e.preventDefault();const button=e.submitter||e.currentTarget.querySelector('button[type="submit"],button:not([type])');if(!button)return;if(!validateForm(e.currentTarget,'SuggestionFormNotice'))return;button.disabled=true;notice('SuggestionFormNotice','Enviando sugestão…');try{const {suggestion}=await api('/api/support/suggestions',{method:'POST',body:JSON.stringify({type:$('SuggestionType').value,game_id:$('SuggestionGame').value||'',title:$('SuggestionTitle').value.trim(),description:$('SuggestionDescription').value.trim()})});$('SupportSuccessTitle').textContent='Sugestão enviada';$('SupportSuccessText').textContent=`“${suggestion.title}” · Status: ${statusNames[suggestion.status]||'Recebida'}.`;setView('success');loadSuggestions();}catch(err){notice('SuggestionFormNotice',err.message,true);}finally{button.disabled=false;}});
  $('TicketReplyForm').addEventListener('submit',async e=>{e.preventDefault();const button=e.submitter||e.currentTarget.querySelector('button[type="submit"],button:not([type])');if(!button)return;if(!validateForm(e.currentTarget,'TicketDetailNotice'))return;button.disabled=true;try{await api(`/api/support/tickets/${encodeURIComponent(nativeSupportTicketId)}/messages`,{method:'POST',body:JSON.stringify({message:$('TicketReply').value.trim()})});$('TicketReply').value='';await loadTicket(nativeSupportTicketId);}catch(err){notice('TicketDetailNotice',err.message,true);}finally{button.disabled=false;}});
  ['TicketForm','SuggestionForm','TicketReplyForm'].forEach(bindSubmitButton);
  $('CloseTicket').addEventListener('click',async()=>{if(!confirm('Fechar este chamado? Não será possível enviar novas respostas.'))return;try{await api(`/api/support/tickets/${encodeURIComponent(nativeSupportTicketId)}/close`,{method:'POST',body:'{}'});await loadTicket(nativeSupportTicketId);}catch(e){notice('TicketDetailNotice',e.message,true);}});
  try{const data=await api('/api/support/tickets?page=1&pageSize=100');$('OpenTicketCount').textContent=`${(data.items||[]).filter(t=>!['resolvido','fechado'].includes(t.status)).length} em aberto`;}catch(_){$('OpenTicketCount').textContent='Indisponível';}
  try { await loadGameOptions(); } catch (_) {}
  setView('home');
}

let quizReady = false, quizLoading = null, quizCurrentState = null, quizQuestionPage = 1, quizQuestionPages = 1, quizHistoryPage = 1, quizHistoryPages = 1, quizQuestionRows = [], quizQuestionAllRows = [], quizQuestionCacheLoaded = false, quizQuestionSearchTimer = null, quizTimerHandle = null, quizLoadedThemes = [], quizQuestionBankScope = 'global', quizImportPreviewData = null;
const QUIZ_MATH_CONTENTS = [
  ["adicao_subtracao","Adição e subtração"],["multiplicacao_divisao","Multiplicação e divisão"],["porcentagem","Porcentagem"],
  ["potenciacao","Potenciação"],["raiz_quadrada","Raiz quadrada"],["equacoes","Equações simples"],
  ["expressoes","Expressões numéricas"],["sequencias","Sequências lógicas"],["problemas","Problemas matemáticos"]
];
function quizNotice(message, error=false) { const el=document.getElementById('quizNotice'); if(!el)return; el.textContent=message||''; el.classList.toggle('is-error',!!error); }
async function quizApi(path, options={}) {
  const response=await fetch(path,{...options,headers:{...(options.headers||{}),Authorization:'Bearer '+token,...(options.body?{'Content-Type':'application/json'}:{})}});
  const data=await response.json().catch(()=>({success:false,error:'Resposta inválida do servidor.'}));
  if(response.status===401){logout();throw new Error('Sua sessão expirou.');}
  if(!response.ok||data.success===false)throw new Error(data.error||`Falha HTTP ${response.status}`);
  return data;
}
function switchQuizSection(section) {
  document.querySelectorAll('[data-quiz-section]').forEach(el=>el.hidden=el.dataset.quizSection!==section);
  document.querySelectorAll('[data-quiz-tab]').forEach(el=>{const active=el.dataset.quizTab===section;el.classList.toggle('is-active',active);el.setAttribute('aria-selected',String(active));});
  if(section==='bank'){setQuizBankScope(quizQuestionBankScope);loadQuizQuestions(1);}
  if(section==='history')loadQuizHistory(1);
}
function updateQuizPublicLink() {
  const url=roomCode?`${location.origin}/quiz-live?room=${encodeURIComponent(roomCode)}`:'';
  const text=document.getElementById('quizPublicUrl'),link=document.getElementById('quizOpenPublic');
  if(text)text.textContent=url||'Conecte sua conta para gerar o link.';
  if(link){link.href=url||'#';link.setAttribute('aria-disabled',String(!url));}
}
async function copyQuizPublicLink(){
  updateQuizPublicLink();const value=document.getElementById('quizPublicUrl').textContent;
  if(!value.startsWith('http')){quizNotice('Não foi possível gerar o link público.',true);return;}
  try{await navigator.clipboard.writeText(value);quizNotice('Link público do Quiz copiado.');}catch{quizNotice('O navegador bloqueou a cópia do link.',true);}
}
function renderQuizChoices(hostId,items,selectedIds,namePrefix) {
  const host=document.getElementById(hostId);if(!host)return;
  host.innerHTML=items.map(([id,label])=>`<label><input type="checkbox" name="${namePrefix}" value="${esc(id)}" ${selectedIds.includes(id)?'checked':''}>${namePrefix==='quiz-theme'?'<span class="tp-quiz-choice-mark" aria-hidden="true"></span>':''}<span>${esc(label)}</span></label>`).join('');
}
function quizSelectAllThemes(select){document.querySelectorAll('input[name="quiz-theme"]').forEach(input=>input.checked=select);quizSyncMathControls();quizMarkConfigDirty();}
function quizUpdateThemeCount(){const checked=document.querySelectorAll('input[name="quiz-theme"]:checked').length,total=document.querySelectorAll('input[name="quiz-theme"]').length,el=document.getElementById('quizThemeCount');if(el)el.textContent=checked?`${checked} tema${checked===1?'':'s'} selecionado${checked===1?'':'s'}`:`Todos os temas (${total})`;}
function quizSafePresetFor(safe){if(Number(safe.top??12)===12&&Number(safe.bottom??18)===18&&Number(safe.left??5)===5&&Number(safe.right??5)===5)return'tiktok';if(Number(safe.top??12)===5&&Number(safe.bottom??18)===5&&Number(safe.left??5)===5&&Number(safe.right??5)===5)return'horizontal';return'custom';}
function quizUpdateSafePreview(){const preset=document.getElementById('quizSafePreset').value,safe={top:Number(document.getElementById('quizSafeTop').value)||0,bottom:Number(document.getElementById('quizSafeBottom').value)||0,left:Number(document.getElementById('quizSafeLeft').value)||0,right:Number(document.getElementById('quizSafeRight').value)||0};document.getElementById('quizSafeCustomFields').hidden=preset!=='custom';const frame=document.querySelector('.tp-quiz-safe-preview-frame');if(frame){frame.classList.toggle('is-horizontal',preset==='horizontal');frame.style.setProperty('--safe-top',`${Math.min(40,safe.top)}%`);frame.style.setProperty('--safe-bottom',`${Math.min(40,safe.bottom)}%`);frame.style.setProperty('--safe-left',`${Math.min(25,safe.left)}%`);frame.style.setProperty('--safe-right',`${Math.min(25,safe.right)}%`);}const label=preset==='tiktok'?'TikTok vertical':preset==='horizontal'?'Horizontal':'Personalizado';document.getElementById('quizSafePreviewLabel').textContent=`${label} · topo ${safe.top}% · base ${safe.bottom}% · laterais ${safe.left}% / ${safe.right}%`;}
function quizSetSafePreset(preset){if(preset==='tiktok'){document.getElementById('quizSafeTop').value=12;document.getElementById('quizSafeBottom').value=18;document.getElementById('quizSafeLeft').value=5;document.getElementById('quizSafeRight').value=5;}else if(preset==='horizontal'){document.getElementById('quizSafeTop').value=5;document.getElementById('quizSafeBottom').value=5;document.getElementById('quizSafeLeft').value=5;document.getElementById('quizSafeRight').value=5;}quizUpdateSafePreview();}
function setQuizConfigForm(config={}) {
  renderQuizChoices('quizThemes',quizLoadedThemes.map(x=>[x.id,x.label]),config.themes||[],'quiz-theme');
  renderQuizChoices('quizMathContents',QUIZ_MATH_CONTENTS,config.math_contents||QUIZ_MATH_CONTENTS.map(x=>x[0]),'quiz-math-content');
  const count=Number(config.question_count)||10,select=document.getElementById('quizQuestionCount');
  select.value=[5,10,15,20,30].includes(count)?String(count):'custom';
  document.getElementById('quizCustomCountWrap').hidden=select.value!=='custom';document.getElementById('quizCustomCount').value=count;
  document.getElementById('quizDifficulty').value=config.difficulty||'misto';
  document.getElementById('quizResponseMode').value=config.response_mode||'alternativas';
  document.getElementById('quizQuestionSource').value=config.question_source||'all';
  document.getElementById('quizQuestionTime').value=String(config.question_time||20);
  document.getElementById('quizPauseSeconds').value=Number(config.pause_seconds)||0;
  document.getElementById('quizAutoAdvance').checked=config.auto_advance!==false;
  document.getElementById('quizNarrate').checked=!!config.narrate;
  document.getElementById('quizNarrateOptions').checked=config.narrate_options!==false;
  document.getElementById('quizShowRanking').checked=config.show_ranking!==false;
  document.getElementById('quizSpeedBonus').checked=config.speed_bonus!==false;
  const safe=config.safe_margins||{};
  document.getElementById('quizSafeTop').value=safe.top??12;document.getElementById('quizSafeBottom').value=safe.bottom??18;
  document.getElementById('quizSafeLeft').value=safe.left??5;document.getElementById('quizSafeRight').value=safe.right??5;
  document.getElementById('quizSafePreset').value=quizSafePresetFor(safe);quizUpdateSafePreview();quizUpdateThemeCount();
  quizSyncMathControls();
}
function quizSyncMathControls(){
  const selected=Array.from(document.querySelectorAll('input[name="quiz-theme"]:checked')).map(el=>el.value);
  document.getElementById('quizMathContentsField').hidden=!selected.includes('matematica');
  const mode=document.getElementById('quizResponseMode'),calc=mode.value==='calculo',canCalculate=selected.length===1&&selected[0]==='matematica';
  Array.from(mode.options).find(option=>option.value==='calculo').disabled=!canCalculate;
  if(calc&&!canCalculate)mode.value='alternativas';
  document.getElementById('quizResponseModeHint').textContent=canCalculate?'Cálculo direto disponível para Matemática.':'Para usar cálculo direto, selecione somente Matemática.';
  const narration=document.getElementById('quizNarrate'),options=document.getElementById('quizNarrateOptions'),row=document.getElementById('quizNarrateOptionsRow');options.disabled=!narration.checked;row.classList.toggle('is-disabled',!narration.checked);quizUpdateThemeCount();
}
async function quizInit(){
  updateQuizPublicLink();
  if(quizReady){loadQuizState();return;}
  if(quizLoading)return quizLoading;
  quizLoading=(async()=>{
    try{
      const data=await quizApi('/api/quiz-live/config');quizLoadedThemes=(data.themes||[]).map(item=>Array.isArray(item)?{id:item[0],label:item[1]}:item);setQuizConfigForm(data.config||{});
      document.getElementById('quizQuestionThemeSelect').innerHTML=(quizLoadedThemes.filter(x=>x.id!=='matematica').map(x=>`<option value="${esc(x.id)}">${esc(x.label)}</option>`).join(''));
      document.getElementById('quizQuestionThemeFilter').innerHTML='<option value="">Todos os temas</option>'+quizLoadedThemes.map(x=>`<option value="${esc(x.id)}">${esc(x.label)}</option>`).join('');
      await Promise.all([loadQuizState(),loadQuizWeekly(),loadQuizHistory(1)]);
      quizReady=true;quizNotice('Quiz Live pronto.');
    }catch(error){quizNotice(error.message||'Não foi possível carregar o Quiz Live.',true);}
    finally{quizLoading=null;}
  })();
  return quizLoading;
}
async function loadQuizState(){try{const state=await quizApi('/api/quiz-live/state');renderQuizState(state);}catch(error){quizNotice(error.message,true);}}
function quizStateLabel(state){return({waiting:'Aguardando',preparing:'Preparando pergunta',question_active:'Pergunta ativa',answers_closed:'Respostas encerradas',interval:'Intervalo',paused:'Pausada',finished:'Finalizada'})[state]||'Aguardando';}
function renderQuizState(state={}){
  quizCurrentState=state;const q=state.question||null,config=state.config||{};
  document.getElementById('quizStateBadge').textContent=quizStateLabel(state.state);
  document.getElementById('quizMatchTitle').textContent=state.match_id?(state.state==='finished'?'Partida finalizada':'Partida em andamento'):'Aguardando partida';
  document.getElementById('quizConnectionState').textContent=state.live_connected?'Live conectada':'Conecte à TikTok Live para iniciar';
  document.getElementById('quizQuestionProgress').textContent=q?`${q.number}/${q.total}`:'—';
  document.getElementById('quizParticipants').textContent=Number(state.participant_count||0).toLocaleString('pt-BR');
  document.getElementById('quizResponses').textContent=Number(q?.answers_received||0).toLocaleString('pt-BR');
  document.getElementById('quizCorrect').textContent=Number(q?.correct_count||0).toLocaleString('pt-BR');
  document.getElementById('quizAnswerCount').textContent=Number(q?.answers_received||0).toLocaleString('pt-BR');
  document.getElementById('quizRankCount').textContent=Number((state.all_ranking||[]).length).toLocaleString('pt-BR');
  document.getElementById('quizQuestionTheme').textContent=q?`${(quizLoadedThemes.find(item=>item.id===q.theme)||{}).label||q.theme} · ${({facil:'Fácil',medio:'Médio',dificil:'Difícil'})[q.difficulty]||'Misto'}`:'Quiz Live';
  document.getElementById('quizQuestionPrompt').textContent=q?.prompt||(state.state==='finished'?'A partida terminou. Veja o ranking final.':'Configure o Quiz e conecte a live para começar.');
  const options=document.getElementById('quizQuestionOptions');
  options.innerHTML=q&&q.mode==='alternativas'?Object.entries(q.options||{}).map(([key,value])=>`<div class="tp-quiz-answer-option ${q.revealed&&key===q.answer?'is-correct':''}"><b>${esc(key)}</b><span>${esc(value)}</span></div>`).join(''):q?'<span class="tp-quiz-direct-hint">Cálculo direto · participantes respondem com o resultado numérico.</span>':'';
  const answer=document.getElementById('quizAnswerKey');answer.hidden=!(q&&q.revealed);answer.textContent=q?.revealed?`Resposta correta: ${q.mode==='alternativas'?`${q.answer} — ${(q.options||{})[q.answer]||''}`:q.answer_value||q.answer}${q.explanation?` · ${q.explanation}`:''}`:'';
  renderQuizBreakdown(q);renderQuizLatest(q);renderQuizRanking('quizRanking',state.all_ranking||state.ranking||[]);renderQuizRanking('quizWeeklyRanking',state.weekly_ranking||[]);
  const start=document.getElementById('quizStartButton'),pause=document.getElementById('quizPauseButton'),resume=document.getElementById('quizResumeButton'),reveal=document.getElementById('quizRevealButton'),next=document.getElementById('quizNextButton'),stop=document.getElementById('quizStopButton');
  const active=!!state.match_id&&state.state!=='finished';start.disabled=active||!state.live_connected;pause.disabled=state.state!=='question_active';resume.disabled=state.state!=='paused';reveal.disabled=state.state!=='question_active';next.disabled=!['answers_closed','interval'].includes(state.state);stop.disabled=!active;
  document.getElementById('quizTimerLabel').textContent=state.state==='preparing'?'A pergunta será narrada antes de abrir as respostas.':state.state==='paused'?'Cronômetro pausado.':q?.deadline?`${Math.ceil(Math.max(0,q.remaining_ms)/1000)}s restantes`:'Cronômetro inicia com a pergunta.';
  document.getElementById('quizAnswerLatency').textContent=state.state==='question_active'?'A ordem considera o recebimento no servidor; atrasos de rede podem afetar bônus de velocidade.':'Respostas aceitas apenas durante a pergunta ativa.';
  updateQuizTimer(q);
}
function renderQuizBreakdown(q){
  const host=document.getElementById('quizBreakdown');if(!q){host.innerHTML='<p>As respostas aparecerão quando a pergunta começar.</p>';return;}
  const choices=q.mode==='alternativas'?['A','B','C','D']:['Correta','Incorreta'],counts=q.mode==='alternativas'?(q.answer_counts||{}):{Correta:q.correct_count||0,Incorreta:Math.max(0,(q.answers_received||0)-(q.correct_count||0))},max=Math.max(1,...choices.map(key=>Number(counts[key])||0));
  host.innerHTML=choices.map(key=>{const count=Number(counts[key])||0;return `<div class="tp-quiz-breakdown-row"><b>${esc(key)}</b><span class="tp-quiz-breakdown-track"><i style="width:${Math.round(count/max*100)}%"></i></span><span>${count}</span></div>`;}).join('');
}
function renderQuizLatest(q){const host=document.getElementById('quizLatestAnswers');const items=q?.latest_answers||[];host.innerHTML=items.length?items.map(item=>`<div class="tp-quiz-latest-row ${item.correct?'is-correct':''}"><span><b>${esc(item.nickname||item.username)}</b><small> · ${esc(item.username?`@${item.username}`:'')}</small></span><span class="tp-quiz-answer-label">${esc(item.answer)}${item.correct?' ✓':''}</span></div>`).join(''):'<p>Aguardando respostas válidas da pergunta.</p>';}
function renderQuizRanking(hostId,items){const host=document.getElementById(hostId);host.innerHTML=items.length?items.slice(0,100).map((item,index)=>`<div class="tp-quiz-rank-row"><span><b class="tp-quiz-rank-position">${index+1}º</b> <b>${esc(item.nickname||item.username)}</b><small> · ${esc(item.username?`@${item.username}`:'')}</small></span><span><b>${Number(item.score||0).toLocaleString('pt-BR')} pts</b><small> · ${Number(item.correct_count||0)} acertos</small></span></div>`).join(''):'<p>Ninguém pontuou ainda.</p>';}
function updateQuizTimer(q){
  if(quizTimerHandle)clearInterval(quizTimerHandle);const bar=document.getElementById('quizTimerBar'),label=document.getElementById('quizTimerLabel');
  if(!q?.deadline||quizCurrentState?.state!=='question_active'){bar.style.width='0%';bar.classList.remove('is-low');return;}
  const total=Math.max(1,(Number(quizCurrentState.config?.question_time)||20)*1000),deadline=Number(q.deadline);
  const tick=()=>{const remaining=Math.max(0,deadline-Date.now()),pct=Math.min(100,remaining/total*100);bar.style.width=`${pct}%`;bar.classList.toggle('is-low',remaining<5000);label.textContent=`${Math.ceil(remaining/1000)}s restantes`;if(!remaining){clearInterval(quizTimerHandle);quizTimerHandle=null;}};tick();quizTimerHandle=setInterval(tick,250);
}
async function quizAction(action){
  const start=action==='start',url=start?'/api/quiz-live/start':`/api/quiz-live/${action}`;
  if(action==='stop'&&!confirm('Encerrar esta partida e registrar o ranking atual?'))return;
  try{if(start){if(document.getElementById('quizConfigStatus').textContent.includes('pendentes'))throw new Error('Salve as configurações antes de iniciar para validar a origem e a quantidade corretas.');quizNotice('Conferindo disponibilidade das perguntas…');const saved=await quizApi('/api/quiz-live/config');const availability=await quizApi('/api/quiz-live/availability',{method:'POST',body:JSON.stringify(saved.config||{})});if(!availability.sufficient)throw new Error(`Há ${Number(availability.available)} perguntas disponíveis para esta origem e filtros, mas a partida pede ${Number(availability.requested)}. Amplie os filtros ou cadastre mais perguntas.`);}quizNotice(start?'Preparando a partida…':'Aplicando ação…');const data=await quizApi(url,{method:'POST',body:'{}'});renderQuizState(data.state||{});quizNotice(start?'Partida iniciada.':'Ação aplicada.');}
  catch(error){quizNotice(error.message,true);}
}
function quizConfigPayload(){
  const countSelect=document.getElementById('quizQuestionCount'),count=countSelect.value==='custom'?Number(document.getElementById('quizCustomCount').value):Number(countSelect.value);
  return{themes:Array.from(document.querySelectorAll('input[name="quiz-theme"]:checked')).map(input=>input.value),difficulty:document.getElementById('quizDifficulty').value,
    response_mode:document.getElementById('quizResponseMode').value,question_source:document.getElementById('quizQuestionSource').value,question_count:count,question_time:Number(document.getElementById('quizQuestionTime').value),
    pause_seconds:Number(document.getElementById('quizPauseSeconds').value),auto_advance:document.getElementById('quizAutoAdvance').checked,
    narrate:document.getElementById('quizNarrate').checked,narrate_options:document.getElementById('quizNarrateOptions').checked,
    show_ranking:document.getElementById('quizShowRanking').checked,speed_bonus:document.getElementById('quizSpeedBonus').checked,
    math_contents:Array.from(document.querySelectorAll('input[name="quiz-math-content"]:checked')).map(input=>input.value),
    safe_margins:{top:Number(document.getElementById('quizSafeTop').value),bottom:Number(document.getElementById('quizSafeBottom').value),left:Number(document.getElementById('quizSafeLeft').value),right:Number(document.getElementById('quizSafeRight').value)}};
}
function quizMarkConfigDirty(){const status=document.getElementById('quizConfigStatus');if(status){status.textContent='Há alterações pendentes';status.classList.remove('is-error');}}
document.getElementById('quizQuestionCount').addEventListener('change',event=>document.getElementById('quizCustomCountWrap').hidden=event.target.value!=='custom');
document.getElementById('quizThemes').addEventListener('change',quizSyncMathControls);
document.getElementById('quizResponseMode').addEventListener('change',quizSyncMathControls);
document.getElementById('quizConfigForm').addEventListener('input',quizMarkConfigDirty);
document.getElementById('quizConfigForm').addEventListener('change',event=>{if(event.target.id==='quizSafePreset')quizSetSafePreset(event.target.value);if(event.target.id.startsWith('quizSafe'))quizUpdateSafePreview();quizMarkConfigDirty();});
document.getElementById('quizNarrate').addEventListener('change',quizSyncMathControls);
document.getElementById('quizConfigForm').addEventListener('submit',async event=>{event.preventDefault();const button=event.submitter;button.disabled=true;document.getElementById('quizConfigStatus').textContent='Salvando…';try{const data=await quizApi('/api/quiz-live/config',{method:'PUT',body:JSON.stringify(quizConfigPayload())});setQuizConfigForm(data.config);document.getElementById('quizConfigStatus').textContent='Alterações salvas';}catch(error){document.getElementById('quizConfigStatus').textContent=error.message;document.getElementById('quizConfigStatus').classList.add('is-error');}finally{button.disabled=false;}});
function resetQuizQuestionForm(){document.getElementById('quizQuestionForm').reset();document.getElementById('quizEditId').value='';document.getElementById('quizQuestionMode').value='alternativas';document.getElementById('quizQuestionSave').textContent='Salvar pergunta';document.getElementById('quizQuestionEditorTitle').textContent='Nova pergunta';document.getElementById('quizQuestionStatus').textContent='';document.getElementById('quizQuestionStatus').classList.remove('is-error');}
function openQuizQuestionEditor(){if(quizQuestionBankScope!=='streamer'){quizNotice('Perguntas do Catálogo TikPlay são somente leitura.');return;}resetQuizQuestionForm();const dialog=document.getElementById('quizQuestionEditor');if(!dialog.open)dialog.showModal();document.getElementById('quizQuestionThemeSelect').focus();}
function closeQuizQuestionEditor(){const dialog=document.getElementById('quizQuestionEditor');if(dialog.open)dialog.close();}
function quizQuestionPayload(){return{theme:document.getElementById('quizQuestionThemeSelect').value,difficulty:document.getElementById('quizQuestionDifficulty').value,prompt:document.getElementById('quizQuestionText').value,
  options:{A:document.getElementById('quizOptionA').value,B:document.getElementById('quizOptionB').value,C:document.getElementById('quizOptionC').value,D:document.getElementById('quizOptionD').value},answer:document.getElementById('quizQuestionAnswer').value,explanation:document.getElementById('quizQuestionExplanation').value};}
document.getElementById('quizQuestionForm').addEventListener('submit',async event=>{event.preventDefault();const id=document.getElementById('quizEditId').value,button=document.getElementById('quizQuestionSave');button.disabled=true;document.getElementById('quizQuestionStatus').textContent='Salvando…';try{await quizApi(id?`/api/quiz-live/questions/${id}`:'/api/quiz-live/questions',{method:id?'PUT':'POST',body:JSON.stringify(quizQuestionPayload())});quizNotice(id?'Pergunta atualizada.':'Pergunta adicionada.');closeQuizQuestionEditor();resetQuizQuestionForm();quizQuestionCacheLoaded=false;await loadQuizQuestions(1);}catch(error){document.getElementById('quizQuestionStatus').textContent=error.message;document.getElementById('quizQuestionStatus').classList.add('is-error');}finally{button.disabled=false;}});
function renderQuizQuestionList(data){
  quizQuestionPages=Math.max(1,Math.ceil(data.total/25));document.getElementById('quizBankCount').textContent=Number(data.allTotal??data.total??0).toLocaleString('pt-BR');document.getElementById('quizBankAvailable').textContent=Number(data.available||0).toLocaleString('pt-BR');document.getElementById('quizBankInactive').textContent=Number(data.inactive||0).toLocaleString('pt-BR');
  document.getElementById('quizQuestionPage').textContent=`Página ${data.page||1} de ${quizQuestionPages} · ${Number(data.total||0).toLocaleString('pt-BR')} perguntas`;
  const host=document.getElementById('quizQuestionList');host.innerHTML=data.items.length?data.items.map(row=>{const theme=(quizLoadedThemes.find(x=>x.id===row.theme)||{}).label||row.theme,origin=row.editable?'Personalizada':'Catálogo TikPlay',answer=row.editable?`<p><b>Resposta correta:</b> ${esc(row.answer||'—')} · ${(row.options||{})[row.answer]||''}</p>`:'<p>Gabarito protegido pelo catálogo TikPlay.</p>',options=Object.entries(row.options||{}).map(([key,value])=>`<span><b>${esc(key)}.</b> ${esc(value)}</span>`).join('');return`<article class="tp-quiz-question-row"><details class="tp-quiz-question-detail"><summary><strong title="${esc(row.prompt)}">${esc(row.prompt)}</strong><small>Ver detalhes</small></summary><div class="tp-quiz-question-expanded"><p>${esc(row.prompt)}</p><div>${options}</div>${answer}${row.editable&&row.explanation?`<p><b>Explicação:</b> ${esc(row.explanation)}</p>`:''}</div></details><span>${esc(theme)}</span><span>${({facil:'Fácil',medio:'Média',dificil:'Difícil'})[row.difficulty]||esc(row.difficulty)}</span><span>${row.mode==='calculo'?'Cálculo':'Alternativas'}</span><span>${origin}<small>${Number(row.usage_count||0)} usos</small></span><span class="tp-quiz-question-actions">${row.editable?`<button class="tp-quiz-btn tp-quiz-btn-secondary" type="button" onclick="editQuizQuestion(${Number(row.id)})">Editar</button>${row.status==='active'?`<button class="tp-quiz-btn tp-quiz-btn-danger" type="button" onclick="deactivateQuizQuestion(${Number(row.id)})">Desativar</button>`:''}`:''}<button class="tp-quiz-btn tp-quiz-btn-secondary" type="button" onclick="showQuizQuestionUsage(${Number(row.id)})">Usos</button></span></article>`}).join(''):'<div class="tp-quiz-bank-empty"><strong>Nenhuma pergunta encontrada</strong><p>Ajuste os filtros ou cadastre uma nova pergunta.</p></div>';
  const themes=data.themeCounts||{};document.getElementById('quizBankThemes').innerHTML=Object.entries(themes).map(([id,count])=>`<span>${esc((quizLoadedThemes.find(x=>x.id===id)||{}).label||id)} <b>${Number(count)}</b></span>`).join('')||'<span>Sem perguntas cadastradas.</span>';
}
function filterQuizQuestions(){const search=document.getElementById('quizQuestionSearch').value.trim().toLocaleLowerCase('pt-BR'),theme=document.getElementById('quizQuestionThemeFilter').value,difficulty=document.getElementById('quizQuestionDifficultyFilter').value,mode=document.getElementById('quizQuestionModeFilter').value,status=document.getElementById('quizQuestionFilter').value;return quizQuestionAllRows.filter(row=>row.scope===quizQuestionBankScope&&(!search||row.prompt.toLocaleLowerCase('pt-BR').includes(search))&&(!theme||row.theme===theme)&&(!difficulty||row.difficulty===difficulty)&&(!mode||(row.mode||'alternativas')===mode)&&(!status||row.status===status));}
function setQuizBankScope(scope){quizQuestionBankScope=scope==='streamer'?'streamer':'global';document.querySelectorAll('[data-bank-scope]').forEach(button=>{const active=button.dataset.bankScope===quizQuestionBankScope;button.classList.toggle('is-active',active);button.setAttribute('aria-selected',String(active));});document.getElementById('quizNewQuestionButton').hidden=quizQuestionBankScope!=='streamer';document.getElementById('quizImportDetails').hidden=quizQuestionBankScope!=='streamer';document.getElementById('quizBankScopeHelp').textContent=quizQuestionBankScope==='global'?'Catálogo oficial administrado pelo Super Admin; perguntas somente para consulta.':'Perguntas privadas da sua conta, disponíveis somente nas suas partidas.';if(quizQuestionCacheLoaded)renderQuizQuestionPage(1);}
function renderQuizQuestionPage(page=1){const filtered=filterQuizQuestions(),scoped=quizQuestionAllRows.filter(row=>row.scope===quizQuestionBankScope),themeCounts={};scoped.forEach(row=>themeCounts[row.theme]=(themeCounts[row.theme]||0)+1);quizQuestionPage=Math.min(Math.max(1,page),Math.max(1,Math.ceil(filtered.length/25)));const inactive=scoped.filter(row=>row.status==='inactive').length,available=scoped.filter(row=>row.status==='active').length;renderQuizQuestionList({items:filtered.slice((quizQuestionPage-1)*25,quizQuestionPage*25),total:filtered.length,allTotal:scoped.length,available,inactive,themeCounts,page:quizQuestionPage});}
async function loadQuizQuestions(page=1){const host=document.getElementById('quizQuestionList');try{if(!quizQuestionCacheLoaded){host.innerHTML='<p>Carregando banco de perguntas…</p>';const first=await quizApi('/api/quiz-live/questions?page=1&page_size=100'),items=first.items||[];for(let start=2;start<=first.pages;start+=5){const pages=Array.from({length:Math.min(5,first.pages-start+1)},(_,index)=>start+index),batch=await Promise.all(pages.map(current=>quizApi(`/api/quiz-live/questions?page=${current}&page_size=100`)));batch.forEach(result=>items.push(...(result.items||[])));}quizQuestionAllRows=items;quizQuestionCacheLoaded=true;}renderQuizQuestionPage(page);}catch(error){host.innerHTML=`<div class="tp-quiz-bank-empty tp-quiz-bank-error"><strong>Não foi possível carregar as perguntas.</strong><p>${esc(error.message)}</p><button class="tp-quiz-btn tp-quiz-btn-secondary" type="button" onclick="quizQuestionCacheLoaded=false;loadQuizQuestions(1)">Tentar novamente</button></div>`;}}
function changeQuizQuestionPage(delta){const next=quizQuestionPage+delta;if(next>0&&next<=quizQuestionPages)renderQuizQuestionPage(next);}
function clearQuizQuestionFilters(){['quizQuestionSearch','quizQuestionThemeFilter','quizQuestionDifficultyFilter','quizQuestionModeFilter','quizQuestionFilter'].forEach(id=>document.getElementById(id).value='');loadQuizQuestions(1);}
['quizQuestionThemeFilter','quizQuestionDifficultyFilter','quizQuestionModeFilter','quizQuestionFilter'].forEach(id=>document.getElementById(id).addEventListener('change',()=>renderQuizQuestionPage(1)));
document.getElementById('quizQuestionSearch').addEventListener('input',()=>{clearTimeout(quizQuestionSearchTimer);quizQuestionSearchTimer=setTimeout(()=>renderQuizQuestionPage(1),180);});
async function showQuizQuestionUsage(id){const host=document.getElementById('quizQuestionUsage');host.textContent='Carregando histórico…';try{const data=await quizApi(`/api/quiz-live/questions/${id}/usage`);host.innerHTML=`<strong>Utilizações desta pergunta: ${Number(data.total||0)}</strong>${data.items?.length?data.items.map(item=>`<div>${quizDate(item.used_at)} · Pergunta ${Number(item.question_no)} da partida · <button class="tp-quiz-inline-link" type="button" onclick="switchQuizSection('history');openQuizHistory('${esc(item.match_id)}')">Ver partida</button></div>`).join(''):'<p>Esta pergunta ainda não foi usada em uma partida.</p>'}`;}catch(error){host.textContent=error.message;}}
function editQuizQuestion(id){const row=quizQuestionAllRows.find(item=>Number(item.id)===Number(id));if(!row||!row.editable||row.scope!=='streamer')return;document.getElementById('quizEditId').value=row.id;document.getElementById('quizQuestionThemeSelect').value=row.theme;document.getElementById('quizQuestionDifficulty').value=row.difficulty;document.getElementById('quizQuestionMode').value=row.mode||'alternativas';document.getElementById('quizQuestionText').value=row.prompt;for(const key of ['A','B','C','D'])document.getElementById('quizOption'+key).value=row.options?.[key]||'';document.getElementById('quizQuestionAnswer').value=row.answer||'A';document.getElementById('quizQuestionExplanation').value=row.explanation||'';document.getElementById('quizQuestionSave').textContent='Salvar alterações';document.getElementById('quizQuestionEditorTitle').textContent='Editar pergunta';const dialog=document.getElementById('quizQuestionEditor');if(!dialog.open)dialog.showModal();document.getElementById('quizQuestionText').focus();}
async function deactivateQuizQuestion(id){if(!confirm('Desativar esta pergunta do seu banco? Ela deixa de participar de novos sorteios.'))return;try{await quizApi(`/api/quiz-live/questions/${id}`,{method:'DELETE'});quizNotice('Pergunta desativada.');quizQuestionCacheLoaded=false;loadQuizQuestions(quizQuestionPage);}catch(error){quizNotice(error.message,true);}}
async function previewQuizQuestions(){const status=document.getElementById('quizImportStatus'),text=document.getElementById('quizImportText').value;try{const data=await quizApi('/api/quiz-live/questions/import/preview',{method:'POST',body:JSON.stringify({text})});quizImportPreviewData={text,rows:data.preview||[]};const host=document.getElementById('quizImportPreview'),rows=quizImportPreviewData.rows,valid=rows.filter(row=>row.status==='valid').length,duplicates=rows.filter(row=>row.status==='duplicate').length,invalid=rows.filter(row=>row.status==='invalid').length;host.innerHTML=`<p>${valid} prontas · ${duplicates} duplicadas · ${invalid} inválidas</p>${rows.map(row=>`<label class="tp-quiz-import-preview-row" data-state="${row.status}"><input type="checkbox" value="${row.line}" ${row.status==='valid'?'checked':''} ${row.status!=='valid'?'disabled':''}><span><b>Linha ${row.line} · ${row.status==='valid'?'Pronta':row.status==='duplicate'?'Duplicada':'Inválida'}</b><small>${esc(row.message)}${row.question?` · ${esc(row.question.prompt)}`:''}</small></span></label>`).join('')}<button type="button" class="tp-quiz-btn tp-quiz-btn-primary" onclick="importQuizQuestions()" ${valid?'':'disabled'}>Adicionar selecionadas</button>`;status.textContent='Revise a prévia; somente as linhas válidas selecionadas serão adicionadas.';status.classList.remove('is-error');}catch(error){status.textContent=error.message;status.classList.add('is-error');}}
async function importQuizQuestions(){const status=document.getElementById('quizImportStatus');if(!quizImportPreviewData){status.textContent='Gere a prévia antes de importar.';status.classList.add('is-error');return;}const accept_lines=Array.from(document.querySelectorAll('#quizImportPreview input[type="checkbox"]:checked')).map(input=>Number(input.value));if(!accept_lines.length){status.textContent='Selecione ao menos uma linha válida para adicionar.';status.classList.add('is-error');return;}try{const data=await quizApi('/api/quiz-live/questions/import',{method:'POST',body:JSON.stringify({text:quizImportPreviewData.text,accept_lines})});status.textContent=`${data.created} adicionadas · ${data.duplicate_count} duplicadas · ${data.invalid_count} inválidas · ${data.skipped_count} não selecionadas`;status.classList.remove('is-error');quizImportPreviewData=null;document.getElementById('quizImportPreview').replaceChildren();quizQuestionCacheLoaded=false;await loadQuizQuestions(1);}catch(error){status.textContent=error.message;status.classList.add('is-error');}}
async function loadQuizWeekly(){try{const data=await quizApi('/api/quiz-live/weekly');renderQuizRanking('quizWeeklyRanking',data.ranking||[]);}catch(error){document.getElementById('quizWeeklyRanking').textContent=error.message;}}
function quizDate(value){return value?new Date(Number(value)).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'}):'—';}
async function loadQuizHistory(page=1){quizHistoryPage=Math.max(1,page);try{const data=await quizApi(`/api/quiz-live/history?page=${quizHistoryPage}&page_size=10`);quizHistoryPages=data.pages||1;document.getElementById('quizHistoryPage').textContent=`Página ${data.page||1} de ${quizHistoryPages}`;const host=document.getElementById('quizHistoryList');host.innerHTML=data.items?.length?data.items.map(item=>`<article class="tp-quiz-history-card"><button type="button" onclick="openQuizHistory('${esc(item.id)}')"><strong>${quizDate(item.started_at)} · ${(item.themes||[]).map(t=>esc((quizLoadedThemes.find(x=>x.id===t.theme)||{}).label||t.theme)).join(', ')||'Quiz misto'}</strong><small>${Number(item.question_count)} perguntas</small><small>${Number(item.participants)} participantes</small><small>${item.winner?`${esc(item.winner.nickname)} · ${Number(item.winner.score)} pts`:'Sem vencedor'}</small><span>Detalhes →</span></button></article>`).join(''):'<p>Nenhuma partida finalizada ainda.</p>';}catch(error){document.getElementById('quizHistoryList').textContent=error.message;}}
function changeQuizHistoryPage(delta){const next=quizHistoryPage+delta;if(next>0&&next<=quizHistoryPages)loadQuizHistory(next);}
async function openQuizHistory(id){const host=document.getElementById('quizHistoryDetail');host.textContent='Carregando detalhes…';try{const data=await quizApi('/api/quiz-live/history/'+encodeURIComponent(id));host.innerHTML=`<h3>Ranking completo</h3>${data.ranking.map((item,index)=>`<div class="tp-quiz-rank-row"><span>${index+1}º · <b>${esc(item.nickname)}</b></span><span>${Number(item.score)} pts · ${Number(item.correct_count)} acertos</span></div>`).join('')}<h3 class="mt-3">Perguntas da partida</h3>${data.rounds.map(round=>`<details class="tp-quiz-answer-history"><summary>${round.question_no}. ${esc(round.prompt)} · resposta ${esc(round.mode==='alternativas'?`${round.answer} — ${(round.options||{})[round.answer]||''}`:round.answer_value||round.answer)}</summary><p>${esc(round.explanation||'')}</p><p>${round.responses.length} respostas · ${round.responses.filter(item=>item.is_correct).length} acertos</p></details>`).join('')}`;}catch(error){host.textContent=error.message;}}
