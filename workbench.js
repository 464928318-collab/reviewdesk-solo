(() => {
  const $ = id => document.getElementById(id);
  function mount({decorateReview,video, loadVideo, chooseVideo, openDemo, active, current, ready, pending, renderNotes, persist, toast, iconButton, formatTime, noteTime, create, visual}) {
    const read = (key, fallback) => {
      try { return JSON.parse(localStorage.getItem('solo:'+key)) ?? fallback; } catch { return fallback; }
    };
    const write = (key,value) => {
      try { localStorage.setItem('solo:'+key,JSON.stringify(value)); } catch { toast('本机空间不足，无法记住这项设置。',true); }
    };
    const small = matchMedia('(max-width: 1120px)');
    const desk = $('desk');
    function setLibrary(show,save=false) {
      desk.classList.toggle('collapsed',!show);
      $('library').hidden = !show;
      $('expand-library').hidden = show;
      if(save && !small.matches) write('files',show);
    }
    const fold = () => setLibrary(!small.matches && read('files',true));
    fold();
    small.addEventListener('change',fold);
    $('collapse-library').onclick = () => setLibrary(false,true);
    $('expand-library').onclick = () => setLibrary(true,true);
    document.addEventListener('pointerdown',event=>{
      if(small.matches && !event.target.closest('#library,#expand-library')) setLibrary(false);
    });
    document.addEventListener('keydown',event=>{
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
      if (event.key === 'Escape' && small.matches && !$('library').hidden) setLibrary(false);
      if(event.target.closest('input,textarea,select,[contenteditable]')) return;
      if(event.key.toLowerCase() === 'f' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        event.preventDefault(); setLibrary($('library').hidden,true);
      }
    });
    const project = $('project-title');
    project.value = read('title','本地审片');
    project.onchange = () => { project.value=project.value.trim() || '本地审片'; write('title',project.value); };
    project.onkeydown = event=>{ if (event.key==='Enter' && !event.isComposing) project.blur(); };
    $('autoplay-next').checked=read('next',false);
    $('autoplay-next').onchange=()=>write('next',$('autoplay-next').checked);
    const queue = read('recents',[]).map(info=>({...info, file:null}));
    const fileKey = (file,demo=false) => demo ? 'example:'+file.name : JSON.stringify([file.name,file.size,file.lastModified]);
    const remember = () => write('recents',queue.filter(item=>!item.demo).slice(0,60).map(({file,thumb,...info})=>info));
    const currentItem = () => queue.find(item=>item.file && item.file===current());
    let sortDirection = 1;
    let selecting = null;
    const select = item => {
      if (small.matches) setLibrary(false);
      if (item.demo) void loadVideo(item.file,{demo:true});
      else if (item.file) void loadVideo(item.file);
      else { selecting = item; toast('请选择原视频「'+item.name+'」，即可接着审片。'); chooseVideo(); }
    };
    function renderFiles() {
      const term=$('file-search').value.trim().toLowerCase();
      const filtered=queue.filter(item=>item.name.toLowerCase().includes(term));
      $('queue-count').textContent=String(queue.length);
      $('order-files').disabled=queue.length<2;
      const rows=filtered.map(item=>{
        const row=create('div','clip-row');
        const here=item===currentItem();
        row.classList.toggle('here',here);
        const btn=create('button','clip-select');
        btn.title=item.name+(item.file?'':' · 重新选择原视频');
        const face=create('span','clip-face');
        if(item.thumb){ const thumb=create('img');thumb.src=item.thumb;thumb.alt='';face.append(thumb); }
        else face.append(visual('film'));
        if(item.count)face.append(create('span','clip-badge',String(item.count)));
        const info=create('span','clip-info');
        info.append(create('strong','',item.name),create('small','',(item.duration?formatTime(item.duration,false)+'  ·  ':'')+
          (here?'审片中':!item.file?'重新选片':item.count?item.count+' 条意见':'未审片')));
        btn.append(face,info);
        btn.onclick=()=>{ if(!here || !ready())select(item); };
        row.append(btn);
        if(!here){
          const remove=iconButton('close','从列表移除，不删除原片及意见');
          remove.onclick=()=>{queue.splice(queue.indexOf(item),1);remember();renderFiles();};
          row.append(remove);
        }
        return row;
      });
      if(!rows.length) {
        const help=create('div','rail-empty');
        help.append(visual('folder'),create('strong','',term?'没有匹配的文件':'添加本地视频'));
        if (!term) help.append(create('span','','可一次选择多个文件，或直接拖入窗口。'));
        rows.push(help);
      }
      $('queue').replaceChildren(...rows);
    }
    $('order-files').onclick=()=>{queue.sort((a,b)=>sortDirection*a.name.localeCompare(b.name,'zh-CN',{numeric:true}));sortDirection*=-1;remember();renderFiles();};
    $('file-search').oninput=renderFiles;
    $('add-files').onclick=()=>{selecting=null;chooseVideo();};
    $('open-video').addEventListener('click',()=>{selecting=null;},true);
    $('file-input').addEventListener('cancel',()=>{selecting=null;});
    video.addEventListener('ended',()=>{
      if(!$('autoplay-next').checked || pending())return;
      const i=queue.indexOf(currentItem());
      const next=i>=0 && queue.slice(i+1).find(item=>item.file);
      if(next) void loadVideo(next.file,{demo:next.demo,autoplay:true});
    });
    function put(file,demo=false) {
      const key=fileKey(file,demo);
      let item=queue.find(item=>item.key===key);
      if(!item){item={key,name:file.name,demo};queue.push(item);}
      if(item.file===current() && ready())return item;
      item.file=file;
      return item;
    }
    function poster(source){
      const c=document.createElement('canvas');c.width=156;c.height=88;
      const scale=Math.max(c.width/source.videoWidth,c.height/source.videoHeight);
      const w=source.videoWidth*scale,h=source.videoHeight*scale;
      c.getContext('2d').drawImage(source,(156-w)/2,(88-h)/2,w,h);
      return c.toDataURL('image/jpeg',0.79);
    }
    // Decode one thumbnail at a time and release the video immediately.
    let previewJobs=Promise.resolve();
    function requestPoster(item){
      previewJobs=previewJobs.then(()=>new Promise(resolve=>{
        if(item.thumb || !queue.includes(item) || !item.file) return resolve();
        const preview=create('video');preview.muted=true;preview.preload='auto';
        const url=URL.createObjectURL(item.file);
        function finish(){
          preview.onloadeddata=preview.onerror=null;
          clearTimeout(timer);
          try{
            if(preview.videoWidth && preview.readyState>=2) {
              item.thumb=poster(preview);item.duration=preview.duration;
              renderFiles();remember();
            }
          }catch{}
          preview.removeAttribute('src');preview.load();URL.revokeObjectURL(url);
          resolve();
        }
        const timer=setTimeout(finish,6500);
        preview.onloadeddata=preview.onerror=finish;
        preview.src=url;
      }));
    }
    function addFiles(input) {
      const files=[...input].filter(f=>f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|ogv|avi|mkv|mpeg|mpg)$/i.test(f.name));
      if (!files.length) return toast('请选择本地视频文件。',true);
      if(selecting && !files.some(file=>file.name===selecting.name)){
        selecting=null;return toast('片名不同，请重新选择原片或通过「打开视频」添加新文件。',true);
      }
      const first=selecting ? files.find(file=>file.name===selecting.name) : files[0];
      selecting=null;
      files.forEach(f=>put(f));
      $('file-search').value='';
      remember();renderFiles();
      if (small.matches) setLibrary(false);
      void loadVideo(first);
      for(const file of files.slice(0,60)) if(file!==first)requestPoster(put(file));
    }
    function syncFiles() {
      if(!current() || !ready())return;
      const item=put(current(),active().media.demo);
      item.duration=video.duration; item.count=active().notes.length;
      if(!item.thumb && video.readyState>=2){
        try{
          item.thumb=poster(video);
        }catch{}
      }
      remember();renderFiles();
    }
    video.addEventListener('loadeddata',syncFiles);
    renderFiles();
    let filter='all';
    for(const value of ['画面','剪辑','字幕','声音','美术','其他']) {
      for(const id of ['note-category','category-filter']) $(id).add(new Option(value,value));
    }
    function filtered() {
      const needle=$('note-search').value.trim().toLowerCase();
      const tag=$('category-filter').value;
      return (active()?.notes||[]).filter(n=>
        (filter==='all'||ReviewState.stage(n)===filter) &&
        (!tag || n.category===tag) &&
        (!needle || [n.text,noteTime(n),n.category,n.reason].join(' ').toLowerCase().includes(needle)));
    }
    function updateFilters() {
      const all=active()?.notes||[];
      const matches=filtered();
      const ids=new Set(matches.map(n=>n.id));
      const done=all.filter(n=>n.status==='done').length;
      const passed=all.filter(n=>ReviewState.stage(n)==='approved').length;
      const pending=all.filter(n=>ReviewState.stage(n)==='done').length;
      const redo=all.filter(n=>ReviewState.stage(n)==='returned').length;
      $('resolution-count').textContent='剪辑已改 '+done+' / '+all.length+'　通过 '+passed;
      $('review-start').disabled=!all.length;
      $('review-start').querySelector('span').textContent='逐条复审'+(pending?' · '+pending:'');
      $('redo-export').hidden=!redo;
      $('redo-export').textContent='导出返修单 · '+redo;
      const meter=$('resolution').querySelector('progress');
      meter.max=all.length||1;meter.value=done;
      $('copy-all').disabled=!matches.length;
      $('note-count').textContent=(ids.size===all.length?'':ids.size+' / ')+all.length;
      for(const el of document.querySelectorAll('#notes-list article')) el.hidden=!ids.has(el.dataset.id);
      $('no-results')?.remove();
      if(all.length&&!ids.size){
        const empty=create('div','notes-empty','没有符合条件的意见');
        empty.id='no-results';
        const reset=create('button','quiet','重置筛选');reset.onclick=resetFilters;empty.append(reset);$('notes-list').append(empty);
      }
      for(const el of document.querySelectorAll('[data-filter]')) el.setAttribute('aria-pressed',String(el.dataset.filter===filter));
    }
    function resetFilters() {
      filter='all';$('category-filter').value=$('note-search').value='';updateFilters();
    }
    for(const el of document.querySelectorAll('[data-filter]')) el.onclick=()=>{filter=el.dataset.filter;updateFilters();};
    $('note-search').oninput=$('category-filter').onchange=updateFilters;
    $('search-toggle').onclick=()=>{
      $('filters').hidden=!$('filters').hidden;
      $('search-toggle').setAttribute('aria-expanded',String(!$('filters').hidden));
      if(!$('filters').hidden)$('note-search').focus();
      else { $('category-filter').value=$('note-search').value='';updateFilters(); }
    };
    const textRow=note=>[noteTime(note),note.category?'【'+note.category+'】':'',note.text||'请查看附图',({approved:'（已通过）',returned:'（需返修）'+(note.reason||''),done:'（待复审）'})[ReviewState.stage(note)]||''].filter(Boolean).join(' ');
    async function copy(text){
      try{
        if (window.soloReview?.copy) await window.soloReview.copy(text);
        else await navigator.clipboard.writeText(text);
        toast('已复制时间码和文字，附图请用「导出意见」。');
      }catch{toast('复制失败，请尝试导出意见。',true);}
    }
    $('copy-all').onclick=()=>copy([active().media.name,...filtered().map(textRow)].join('\n'));
    function decorate(note,card,head,actions,index) {
      const copyButton=iconButton('copy','复制时间码和意见');copyButton.onclick=()=>copy(textRow(note));
      actions.prepend(copyButton);
      const label=create('span','ordinal',String(index+1).padStart(2,'0'));head.prepend(label);
      if(note.references?.length){
        const group=create('div','attached-list');
        const annotated=card.querySelector('.image-preview');
        if (annotated) group.append(annotated);
        for(const file of note.references)group.append(thumbnail(file,'参考图'));
        card.append(group);
      }
      decorateReview(active(),note,card);
    }
    function thumbnail(file,label){
      const btn=create('button','image-preview');btn.type='button';btn.title=label+' · '+file.name;
      const image=create('img');image.src=file.src;image.alt=label;
      btn.append(image,create('span','',label));
      btn.onclick=()=>{$('image-dialog-img').src=file.src;$('image-title').textContent=label;$('image-dialog').showModal();};
      return btn;
    }
    const dialog=$('export-dialog'), form=$('export-form');
    let outgoing=null;
    const subset=()=>{
      const scope=$('export-scope').value;
      if(scope==='visible' && outgoing===active()) return filtered();
      return outgoing.notes.filter(note=> {
        if(scope==='returned')return ReviewState.stage(note)==='returned';
        return scope!=='open'||note.status!=='done';
      });
    };
    let busy=false;
    dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
    function refreshExport(){
      const notes=subset(), type=form.elements.format.value;
      const pics=notes.reduce((sum,n)=>sum+Number(!!n.image)+(n.references?.length||0),0);
      $('export-summary').textContent=outgoing.media.name+'　·　'+notes.length+' 条意见　·　'+(type==='csv'?'纯文字':pics+' 张图片');
      $('save-export').textContent='导出 '+type.toUpperCase();
      $('save-export').disabled=!notes.length;
      $('export-help').textContent=notes.length?'仅包含已保存的本版意见，不含视频、草稿或历史意见。':'当前范围没有意见，请更换导出范围。';
    }
    function openExport(record=active(),scope='all'){
      if (!record?.notes.length || dialog.open) return;
      outgoing=record;
      $('export-scope').querySelector('[value="visible"]').hidden=record!==active();
      video.pause();$('byline').value=read('author','');$('export-scope').value=scope;
      form.elements.format.value=scope==='returned'?'html':'pdf';refreshExport();dialog.showModal();
    }
    form.onchange=refreshExport;
    form.onsubmit=async event=>{
      event.preventDefault();
      const notes=subset(), type=form.elements.format.value;
      if(!notes.length || $('save-export').disabled)return;
      const {demo,...media}=outgoing.media;
      const author=$('byline').value.trim();
      write('author',author);
      const review={
        format:'offline-video-review',version:1,exportedAt:new Date().toISOString(),
        title:outgoing!==active()||project.value.trim()==='本地审片'?'':project.value.trim(),author,
        video:{...media,isExample:demo},
        notes:notes.map(note=> {
          const {id,start,end,text,status,category,image,references,createdAt,updatedAt,decision,reason}=note;
          return {
          revision:ReviewState.revision(note),decision:decision||'pending',reason:decision==='returned'?reason||'':'',
          id,start,end,text,status:status||'open',category,createdAt,updatedAt,
          timecode:formatTime(start),endTimecode:end===null?null:formatTime(end),annotatedImage:image,
          references:(references||[]).map(({name,src})=>({name,src})),
          };
        }),
      };
      busy=true;
      for (const el of dialog.querySelectorAll('button,select,input')) el.disabled=true;
      $('save-export').textContent='正在导出…';
      try {
        const text=type==='json'?JSON.stringify(review,null,2):type==='csv'?OfflineHandoff.csv(review):OfflineHandoff.html(review);
        const base=media.name.replace(/\.[^.]+$/,'').replace(/[<>:"/\\|?*]/g,'_');
        const file=base+($('export-scope').value==='returned'?' · 返修意见.':' · 审阅意见.')+type;
        if(type==='html' && (notes.length>5000 || new Blob([text]).size>128*1024*1024)) {
          $('export-help').textContent='进度副本可能超出导入上限。请按分类筛选后，分批导出当前结果。';return;
        }
        if(window.soloReview?.save) {
          if(!await window.soloReview.save(file,text,type))return;
        } else if(type==='pdf'){
          const frame=$('print-frame');
          frame.onload=()=>frame.contentWindow.print();
          frame.srcdoc=text;dialog.close();return;
        } else{
          const blob=new Blob([text],{type:{html:'text/html',csv:'text/csv',json:'application/json'}[type]});
          const link=create('a');link.href=URL.createObjectURL(blob);link.download=file;document.body.append(link);link.click();link.remove();
          setTimeout(()=>URL.revokeObjectURL(link.href),30000);
        }
        dialog.close();
        if ($('review-dialog').open) $('review-feedback').textContent='已导出 '+notes.length+' 条意见 · '+type.toUpperCase();
        toast('已导出 '+notes.length+' 条意见 · '+type.toUpperCase(),false,!!window.soloReview?.reveal);
      }catch{ $('export-help').textContent='未能保存文件，请检查空间和保存位置后重试。'; }
      finally {
        busy=false;
        for(const el of dialog.querySelectorAll('button,select,input'))el.disabled=false;
        $('save-export').textContent='导出 '+type.toUpperCase(); }
    };
    return {syncFiles,addFiles,updateFilters,resetFilters,decorate,thumbnail,openExport};
  }
  window.OfflineWorkbench={mount};
})();
