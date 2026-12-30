// Read a return as data only. Local notes are authoritative for every decision.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const state = window.ReviewState;
  const names = {open:'待修改',done:'已修改 · 待复审',returned:'需返修',approved:'已通过'};
  function mount({video, active, ready, renderNotes, persist, toast, noteTime, create, findSources,
                  getDemoFile, formatTime, exportRecord, reveal}) {
    const preview=$('import-dialog'), reject=$('reject-dialog'), viewer=$('review-dialog');
    const player=$('revision-video'), practice=JSON.parse($('practice-data').textContent);
    const isReport=file=>/\.(?:html|htm)$/i.test(file.name)||file.type==='text/html';
    let intake, target, selected, rejection, originalUrl, revisedUrl, watchingRevision=false;
    let saving=false, readToken=0, revisedName='';
    const pause=()=>{video.pause();$('old-video').pause();player.pause();};
    const button=(label,cls,action)=>{
      const el=create('button',cls,label);el.type='button';el.onclick=action;return el;
    };
    function refresh(record){
      if (record===active()) renderNotes();
      if (viewer.open && record===target) showNote(false);
    }
    async function change(record,note,action,reason) {
      if(saving || !record?.notes.includes(note))return;
      const next=action==='manual'?state.manual(note):state.decide(note,action,reason);
      const previous=record.notes;
      const index=previous.indexOf(note);
      saving=true;
      record.notes=previous.map(n=>n===note?next:n);
      const ok=await persist(record);
      saving=false;
      if(!ok) {
        record.notes=previous;
        if(viewer.open)$('review-feedback').textContent='保存失败，判定未生效。请检查本机空间。';
        else toast('保存失败，判定未生效。请检查本机空间。',true);
        return;
      }
      if(reject.open)reject.close();
      if(record===target && viewer.open) {
        $('review-feedback').textContent='第 '+(index+1)+' 条 · '+names[state.stage(next)]+'，已保存';
      }
      refresh(record);
      if(!viewer.open && action!=='manual')toast(action==='pending'?'已撤销判定，回到待复审。':action==='approved'?'已确认通过。':'已打回，导出返修单后可发给剪辑师。');
    }
    function askReason(record,note){
      pause();
      rejection={record,note};
      $('reason-time').textContent=noteTime(note)+(note.category?'　·　'+note.category:'');
      $('reason-original').textContent=note.text || '请核对这条意见的附图。';
      $('return-reason').value=note.reason||'';
      reject.showModal();$('return-reason').focus();
    }
    $('reason-form').onsubmit=event=>{
      event.preventDefault();
      if (rejection)void change(rejection.record,rejection.note,'returned',$('return-reason').value);
    };
    reject.onclose=()=>{if(!reject.open)rejection=null;};
    function decorate(record,note,card) {
      const stage=state.stage(note);
      card.dataset.stage=stage;
      const foot=create('div','decision-row');
      if(stage==='returned'||stage==='approved'){
        foot.append(create('span','decision-chip',names[stage]));
      }else{
        const toggle=button(names[stage],'note-state'+(stage==='done'?' resolved':''),()=>change(record,note,'manual'));
        toggle.title=stage==='done'?'改回待修改':'手动标为已修改，等待复审';
        foot.append(toggle);
      }
      if(note.category)foot.append(create('span','tag',note.category));
      const group=create('div','director-actions');
      if(stage==='done'){
        group.append(button('打回','reject',()=>askReason(record,note)),button('通过','approve',()=>change(record,note,'approved')));
      }else if(stage==='approved'||stage==='returned'){
        group.append(button('撤销判定','undo-review',()=>change(record,note,'pending')));
      }
      if(note.reason && (stage==='returned'||stage==='done')){
        const reason=create('div','reason-copy');
        reason.append(create('b','',stage==='returned'?'返修说明':'上轮返修'),document.createTextNode(note.reason));
        card.append(reason);
      }
      foot.append(group);
      card.append(foot);
    }

    function block(message){
      intake=null;
      $('return-title').textContent='无法导入这份回传';
      $('return-description').textContent=message;
      $('return-counts').replaceChildren();$('return-items').replaceChildren();
      $('return-hint').textContent='本机记录没有变化。请核对原片和剪辑师保存的进度副本。';
      $('view-existing').hidden=true;
      $('apply-return').disabled=true;
    }
    function describe(record,reply){
      const result=state.plan(record,reply);
      const here=record===active();
      const demo=record.key===practice.key;
      $('return-title').textContent=record.media.name;
      $('return-description').textContent=[
        demo?'独立演练数据':here?'当前视频':'已找到本机审片记录',
        reply.legacy?'旧版回传，按时间码和原文核对':'按原片、意见编号和轮次核对',
      ].join('　·　');
      const counts=$('return-counts');
      counts.replaceChildren();
      for(const [label,value] of [['回传意见',result.entries.length],['新增待复审',result.updates],['保持不变',result.matched-result.updates],['跳过',result.skipped]]){
        const cell=create('div');cell.append(create('b','',String(value)),create('span','',label));counts.append(cell);
      }
      const items=document.createDocumentFragment();
      for(const entry of result.entries){
        const row=create('div','return-item '+entry.action);
        const text=entry.note?.text||entry.row.text||'查看意见配图';
        const line=create('span','',text.slice(0,160));line.title=text.slice(0,500);
        row.append(create('time','',noteTime(entry.row)),line,create('small','',entry.reason));
        items.append(row);
      }
      $('return-items').replaceChildren(items);
      $('return-items').scrollTop=0;
      $('return-hint').textContent=result.updates
        ? '只更新新勾选的进度，保留原意见、截图和导演判定。'+(!here?'导入后将打开这组意见的复审窗口。':'')
        : result.matched?'没有新增完成项。本机已有的进度和判定会保留。':'没有可更新的意见。请核对原始交付单与回传轮次。';
      $('apply-return').disabled=!result.updates;
      $('apply-return').textContent=result.updates?'确认导入 · '+result.updates:'确认导入';
      $('view-existing').hidden=!!result.updates || !result.entries.some(e=>e.note);
      intake={record,reply};
    }
    async function receive(file){
      if(!file || preview.open || saving)return;
      pause();
      intake=null;
      const token=++readToken;
      $('return-title').textContent='正在匹配本机意见…';
      $('return-description').textContent=file.name;
      $('return-counts').replaceChildren();$('return-items').replaceChildren();
      $('return-hint').textContent='';
      $('apply-return').disabled=true;
      $('view-existing').hidden=true;
      preview.showModal();
      try{
        const reply=await OfflineReturns.read(file);
        const candidates=await findSources(reply,structuredClone(practice));
        if(!preview.open || token!==readToken)return;
        if(candidates.length>1)throw Error('找到多份同名、同大小的记录，无法可靠识别。请从对应的原片重新导出新版 HTML。');
        if(!candidates.length || !candidates[0].notes?.length)throw Error('没有找到「'+reply.video.name+'」的原意见。请在导出修改单的这台电脑上核对原片。');
        const match=candidates[0];
        describe(viewer.open && target?.key===match.key?target:match,reply);
      }catch(error){
        if(preview.open && token===readToken)block(error.message||'请使用剪辑师保存的 HTML 进度副本。');
      }
    }
    preview.oncancel=event=>{if(saving)event.preventDefault();};
    // The close event is queued. A second drop may already have opened its own preview.
    preview.onclose=()=>{if(!preview.open){readToken++;intake=null;}};
    $('view-existing').onclick=()=>{
      if (!intake) return;
      const record=intake.record;
      preview.close();
      if(!viewer.open || record!==target) open(record);
    };
    $('apply-return').onclick=async()=>{
      if(!intake || saving)return;
      const {record,reply}=intake;
      const result=state.plan(record,reply);
      if(!result.updates)return describe(record,reply);
      const before=record.notes;
      saving=true;
      for(const btn of preview.querySelectorAll('button'))btn.disabled=true;
      record.notes=state.merge(record,reply);
      const saved=await persist(record);
      for(const btn of preview.querySelectorAll('button'))btn.disabled=false;
      saving=false;
      if(!saved){
        record.notes=before;
        return block('保存失败。请检查本机可用空间后再试。');
      }
      preview.close();
      if(record===active()){
        reveal();
        renderNotes();
        toast('已更新 '+result.updates+' 条进度，请逐条复审。');
      }
      if(viewer.open || record!==active()){
        if(viewer.open && target===record){
          selected=result.entries.find(item=>item.action==='update').note.id;
          $('review-feedback').textContent='已更新 '+result.updates+' 条进度，请逐条复审。';
          showNote(true);
        } else open(record);
      }
    };
    $('import-return').onclick=()=>$('return-file').click();
    $('return-file').onchange=event=>{
      const file=event.target.files[0]; event.target.value=''; void receive(file);
    };

    function move(offset){
      if(!target)return;
      const i=target.notes.findIndex(n=>n.id===selected);
      const note=target.notes[i+offset];
      if(note){selected=note.id;showNote(true);}
    }
    function followNext(){
      if(!target)return;
      const start=target.notes.findIndex(n=>n.id===selected);
      for(let i=1;i<=target.notes.length;i++){
        const note=target.notes[(start+i)%target.notes.length];
        if(state.stage(note)==='done'){selected=note.id;showNote(true);return;}
      }
    }
    function jump() {
      if(!target || !player.hasAttribute('src'))return;
      const note=target.notes.find(n=>n.id===selected);
      if(!note || player.readyState<1)return;
      player.pause();
      const outside=note.start>=player.duration;
      player.currentTime=Math.max(0,Math.min(note.start,player.duration-.04));
      $('review-warning').textContent=outside?'这条意见的时间码超过片长，已定位到结尾，请手动核对。':
        watchingRevision?'按原片时间码定位。若剪辑时长有变化，请手动核对相应画面。':'正在查看原片。选择修订片后，可在这里逐条复核。';
    }
    function playSource(url,label,revised){
      player.pause();
      watchingRevision=revised;
      $('review-playing').textContent=label;
      $('review-playing').title=label;
      $('use-source').hidden=!originalUrl || !revisedUrl;
      $('use-source').textContent=revised?'查看原片':'查看修订片';
      player.hidden=!url;
      $('no-revision').hidden=!!url;
      $('review-warning').textContent=url?'正在打开视频…':'仍可核对原意见和截图。选择视频只影响本次复审，不改写原片记录。';
      if(url){player.src=url;player.load();}
      else{player.removeAttribute('src');player.load();}
    }
    function revision(file){
      if(!file)return;
      if(!file.size || !(file.type.startsWith('video/') || /\.(mov|mp4|webm|m4v|mkv)$/i.test(file.name))){
        $('review-warning').textContent='请选择有效的本地视频文件。';return;
      }
      if(revisedUrl)URL.revokeObjectURL(revisedUrl);
      revisedUrl=URL.createObjectURL(file);
      revisedName=file.name;
      playSource(revisedUrl,'修订片 · '+revisedName,true);
    }
    function showNote(seek){
      const notes=target.notes;
      const index=notes.findIndex(n=>n.id===selected);
      const note=notes[index];
      if(!note)return;
      const totals={done:0,open:0,approved:0,returned:0};
      for(const n of notes)totals[state.stage(n)]++;
      const counters=$('decision-stats');
      counters.replaceChildren();
      for(const [key,label] of [['open','待修改'],['done','待复审'],['returned','返修'],['approved','通过']]){
        const btn=button('',key,()=>{
          const next=notes.slice(index+1).concat(notes.slice(0,index+1)).find(n=>state.stage(n)===key);
          if(next){selected=next.id;showNote(true);}
        });
        btn.title='跳到下一条'+label+'意见';btn.disabled=!totals[key];
        btn.append(create('b','',String(totals[key])),create('span','',label));
        counters.append(btn);
      }
      const card=create('article','review-current');
      const time=button(noteTime(note),'note-time',jump);time.title='按原片时间码定位';
      card.append(time,create('p','',note.text||'请查看配图'));
      const pictures=create('div','review-shots');
      for(const image of [...(note.image?[{name:'标注截图',src:note.image}]:[]),...(note.references||[])]){
        const btn=button('','image-preview',()=>{
          player.pause();
          $('image-title').textContent=image.name;
          $('image-dialog-img').src=image.src;$('image-dialog').showModal();
        });
        const thumb=create('img');thumb.src=image.src;thumb.alt=image.name;
        btn.append(thumb);pictures.append(btn);
      }
      if(pictures.children.length)card.append(pictures);
      decorate(target,note,card);
      $('decision-note').replaceChildren(card);
      $('review-counter').textContent=(index+1)+' / '+notes.length;
      $('previous-review').disabled=index<=0;
      $('next-review').disabled=index===notes.length-1;
      $('jump-review').disabled=!totals.done;
      $('export-redo').disabled=!totals.returned;
      $('export-redo').textContent=totals.returned?'导出返修单 · '+totals.returned:'导出返修单';
      if(seek){$('decision-note').scrollTop=0;jump();}
    }
    function open(record){
      if(!record?.notes.length)return;
      pause();
      if(target)releaseMedia();
      target=record;
      selected=(record.notes.find(n=>state.stage(n)==='done')||record.notes[0]).id;
      $('review-media').textContent=record.media.name;
      $('review-feedback').textContent='核对后点击「通过」或「打回」，判定保存在本机。';
      if(!viewer.open)viewer.showModal();
      let original=record===active()&&ready()?video.currentSrc||video.src:null;
      if(!original && record.media.demo)original=URL.createObjectURL(getDemoFile());
      originalUrl=original;
      playSource(original,'原片 · '+record.media.name,false);
      showNote(false);
    }
    player.onloadedmetadata=jump;
    player.onerror=()=>{if(viewer.open)$('review-warning').textContent='无法播放这个视频，请检查文件或选择 H.264 编码的 MP4。';};
    function releaseMedia(){
      player.pause();player.removeAttribute('src');player.load();
      if(revisedUrl)URL.revokeObjectURL(revisedUrl);
      if(originalUrl && originalUrl!==video.src)URL.revokeObjectURL(originalUrl);
      revisedUrl=originalUrl=null;target=null;
      revisedName='';
      $('decision-note').replaceChildren();
    }
    viewer.addEventListener('close',()=>{if(!viewer.open)releaseMedia();});
    $('pick-revision').onclick=()=>$('revision-file').click();
    $('revision-file').onchange=event=>{revision(event.target.files[0]);event.target.value='';};
    $('use-source').onclick=()=>{
      if(!originalUrl || !revisedUrl)return;
      if(watchingRevision)playSource(originalUrl,'原片 · '+target.media.name,false);
      else playSource(revisedUrl,'修订片 · '+revisedName,true);
    };
    $('previous-review').onclick=()=>move(-1);
    $('next-review').onclick=()=>move(1);
    $('jump-review').onclick=followNext;
    $('review-start').onclick=()=>open(active());
    $('export-redo').onclick=()=>{pause();exportRecord(target,'returned');};
    $('redo-export').onclick=()=>exportRecord(active(),'returned');
    function reviewDrop(file){
      if (preview.open || saving)return;
      if (isReport(file))void receive(file);
      else revision(file);
    }
    return {decorate, receive, isReport, reviewDrop, practiceName:practice.media.name,practiceKey:practice.key,
      practiceRecord:()=>structuredClone(practice)};
  }
  window.OfflineDirector={mount};
})();
