const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const browser = process.env.LEE_BROWSER_EXECUTABLE || [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(filename => fs.existsSync(filename));

test("detached story map synchronizes selection and edits without resetting manuscript typing", {
  skip: !browser && "set LEE_BROWSER_EXECUTABLE for real browser verification", timeout: 30000,
}, t => {
  const root = path.resolve(__dirname, "../..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "leeroboer-map-windows-"));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const source = fs.readFileSync(path.join(root, "frontend/app.js"), "utf8");
  const startup = /\nboot\(\)\.catch\(failStartupScreen\);\s*$/;
  assert.match(source, startup);
  fs.writeFileSync(path.join(temporary, "app.js"), source.replace(startup, "\n") + `
    window.probe = { state, selectChapter, selectNodeForActions, setLinkedFocus, linkedChapterIds,
      renderAll, renderMap, switchView, receiveWorkspaceMessage, refreshWorkspaceFromPeer,
      queueDocumentSave, flushPendingProjectEdits, flushPeerMapWindow, closeWorkspaceWindow,
      detachStoryMap, focusNodeOnMap, setNodeChapterLink, initializeWorkspaceWindows, toggleMapWindowPin, renderMapWindowPin,
      get revision() { return workspaceMutationRevision; }, get writes() { return workspaceWrites.size; },
      get focus() { return state.linkedFocus; }, get closing() { return workspaceClosing; },
      get frameId() { return workspaceWindowId; },
      async setup(project) {
        await window.MotuI18n.init();
        state.project = structuredClone(project); state.activeMapId = 'm1'; state.activeChapterId = 'c1';
        toast = message => parent.toasts.push(message); setSaveState = () => {};
        bindEvents(); await initializeWorkspaceWindows(); renderAll(); switchView('write');
        document.querySelector('#desktopTitlebar').hidden = false;
        document.querySelector('#app').inert = false;
      }
    };
  `);
  fs.copyFileSync(path.join(root, "frontend/i18n.js"), path.join(temporary, "i18n.js"));
  const catalogs = Object.fromEntries(["zh-CN", "en-US"].map(language => [language,
    JSON.parse(fs.readFileSync(path.join(root, `frontend/locales/${language}.json`), "utf8"))]));
  fs.writeFileSync(path.join(temporary, "catalogs.js"), `window.catalogs=${JSON.stringify(catalogs)};`);
  const styles = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
  const markup = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "").replace(/<link\b[^>]*>/g, "")
    .replace('class="startup-loading"', 'class="startup-ready"')
    .replace("</head>", `<style>${styles}</style></head>`)
    .replace("</body>", `<script>
      const detached = location.search.includes('story-map');
      window.__TAURI__ = {core:{invoke:async(command,args)=>parent.nativeCall(detached,command,args)},
        event:{listen:async(name,handler)=>{parent.listeners.push({detached,name,handler});return()=>{}},
          emit:async(name,payload)=>{parent.messages.push(payload);for(const l of parent.listeners.filter(x=>x.name===name))await l.handler({payload});}}};
      window.fetch = async (url,options={}) => String(url).startsWith('./locales/')
        ? {ok:true,json:async()=>parent.catalogs[String(url).includes('en-US')?'en-US':'zh-CN']}
        : parent.backend(url,options,detached);
      Element.prototype.setPointerCapture = () => {};
      Element.prototype.hasPointerCapture = () => false;
      Element.prototype.releasePointerCapture = () => {};
    </script><script src="i18n.js"></script><script src="app.js"></script></body>`);
  fs.writeFileSync(path.join(temporary, "view.html"), markup);
  fs.writeFileSync(path.join(temporary, "run.html"), String.raw`<!doctype html><meta charset="utf-8">
    <style>iframe{width:1440px;height:900px;border:0}pre{white-space:pre-wrap}</style>
    <pre id="result">pending</pre><script src="catalogs.js"></script><script>
    window.listeners=[];window.messages=[];window.toasts=[];window.calls=[];window.writes=[];
    let failWrites=false,failClose=false,failPin=false,releaseWrite=null,mapOpen=false,pinned=false;
    window.nativeCall=async(detached,command,args)=>{
      calls.push({detached,command,args});
      if(failClose&&command==='close_window')throw new Error('test native close failure');
      if(command==='get_map_window_pinned')return pinned;
      if(command==='set_map_window_pinned'){
        if(failPin)throw new Error('test pin failure');
        if(!detached)throw new Error('main cannot be pinned');
        pinned=args.pinned;return pinned;
      }
      if(command==='map_window_is_open')return mapOpen;
      if(command==='open_map_window')mapOpen=true;
      if(command==='close_map_window')mapOpen=false;
    };
    const shapes=['rectangle','rounded','ellipse','circle','diamond','parallelogram','hexagon','cylinder','document'];
    const project={id:'p1',title:'Isolated test',volumes:[{id:'v1',title:'Volume',position:0}],notes:[],edges:[],
      maps:[{id:'m1',title:'Map 1'},{id:'m2',title:'Map 2'}],
      chapters:[{id:'c1',title:'Chapter 1',content:'Original manuscript',volume_id:'v1',position:0},
        {id:'c2',title:'Chapter 2',content:'Second chapter',volume_id:'v1',position:1}],
      nodes:shapes.map((shape,i)=>({id:'n'+i,map_id:'m1',label:shape,shape,node_type:'plot',color:'rose',chapter_id:'c1',x:30+i*180,y:80}))
        .concat([{id:'other',map_id:'m2',label:'Other map',shape:'hexagon',color:'green',node_type:'plot',chapter_id:'c2',x:100,y:100},
          {id:'free',map_id:'m1',label:'Unlinked',shape:'rectangle',color:'blue',node_type:'plot',chapter_id:null,x:100,y:300}])};
    window.backend=async(url,options,detached)=>{
      if(options.method&&options.method!=='GET'){
        const payload=JSON.parse(options.body);writes.push({url,payload,detached});
        if(failWrites)return{ok:false,status:500,json:async()=>({detail:'test save failure'})};
        if(releaseWrite)await new Promise(resolve=>{releaseWrite.resolve=resolve});
        const id=url.split('/').pop(),entity=url.includes('/chapters/')?project.chapters:project.nodes;
        const item=entity.find(x=>x.id===id);Object.assign(item,payload);
        return{ok:true,status:200,json:async()=>structuredClone(item)};
      }
      return{ok:true,status:200,json:async()=>structuredClone(project)};
    };
    const pause=ms=>new Promise(r=>setTimeout(r,ms));
    const results=[];const check=(name,ok,actual)=>results.push({name,passed:!!ok,actual});
    const frame=src=>new Promise(resolve=>{const f=document.createElement('iframe');f.src=src;f.onload=()=>resolve(f.contentWindow);document.body.append(f)});
    (async()=>{
      const main=await frame('view.html'),map=await frame('view.html?window=story-map&project=p1&map=m1');
      const a=main.probe,b=map.probe;
      await a.setup(project);await b.setup(project);a.state.mapDetached=true;
      const node=(w,id)=>w.document.querySelector('.story-node[data-node-id="'+id+'"]');
      const chapter=id=>main.document.querySelector('.chapter-item[data-chapter-id="'+id+'"]');
      check('main detach affordance is visible',!main.document.querySelector('#detachMapButton').hidden);
      const arrow=main.document.querySelector('#detachMapButton'),group=arrow.closest('.map-view-tab');
      const mapTab=main.document.querySelector('[data-view="map"]'),writeTab=main.document.querySelector('[data-view="write"]');
      check('detach arrow belongs to story map not writing',group.contains(mapTab)&&!group.contains(writeTab)&&group.nextElementSibling===writeTab);
      for(const language of ['zh-CN','en-US'])for(const night of [false,true])for(const zoom of [1,.75]){
        main.localStorage.setItem('motu.language',language);await main.MotuI18n.init();
        main.document.body.classList.toggle('night-mode',night);main.document.documentElement.style.zoom=zoom;
        for(const active of ['map','write']){
          mapTab.classList.toggle('active',active==='map');writeTab.classList.toggle('active',active==='write');
          const gr=group.getBoundingClientRect(),ar=arrow.getBoundingClientRect(),mr=mapTab.getBoundingClientRect(),wr=writeTab.getBoundingClientRect();
          check('arrow stays inside map frame before writing '+language+' '+night+' '+zoom+' '+active,
            ar.left>=mr.right-1&&ar.right<=gr.right+1&&ar.top>=gr.top-1&&ar.bottom<=gr.bottom+1&&gr.right<=wr.left+1&&Math.abs(ar.top-mr.top)<1);
          if(active==='map')check('map label and arrow share a single selected surface '+language+' '+night+' '+zoom,
            main.getComputedStyle(group).backgroundColor==='rgb(255, 255, 255)'&&main.getComputedStyle(mapTab).boxShadow==='none');
          const hit=main.document.elementFromPoint(ar.left+ar.width/2,ar.top+ar.height/2);
          check('arrow remains independently clickable '+language+' '+night+' '+zoom+' '+active,hit===arrow);
        }
      }
      main.document.documentElement.style.zoom='';a.switchView('write');
      check('pin control is hidden in main',main.getComputedStyle(main.document.querySelector('#titlebarPinButton')).display==='none');
      const pin=map.document.querySelector('#titlebarPinButton');
      check('pin control appears before detached minimize button',!pin.hidden&&pin.nextElementSibling.id==='titlebarMinimizeButton');
      check('new map starts unpinned',pin.getAttribute('aria-pressed')==='false'&&!pinned);
      for(const language of ['zh-CN','en-US']){
        map.localStorage.setItem('motu.language',language);await map.MotuI18n.init();b.renderMapWindowPin(pinned);
        check('pin tooltip is localized '+language,pin.title===catalogs[language].messages.mapWindow.pin);
        const beforePin=calls.filter(c=>c.command==='set_map_window_pinned').length;
        pin.click();pin.click();await pause(0);
        check('pin updates actual state and blocks repeat requests '+language,pinned&&pin.getAttribute('aria-pressed')==='true'&&!pin.disabled&&calls.filter(c=>c.command==='set_map_window_pinned').length===beforePin+1);
        check('unpin tooltip is localized '+language,pin.title===catalogs[language].messages.mapWindow.unpin&&pin.getAttribute('aria-label')===pin.title);
        for(const night of [false,true]){
          map.document.body.classList.toggle('night-mode',night);
          check('pinned control has visible active background '+language+' '+night,map.getComputedStyle(pin).boxShadow!=='none'&&map.getComputedStyle(pin).backgroundColor!=='rgba(0, 0, 0, 0)');
        }
        failPin=true;pin.click();await pause(0);
        check('pin failure keeps actual pressed state and restores button '+language,pinned&&pin.getAttribute('aria-pressed')==='true'&&!pin.disabled&&toasts.includes('test pin failure'));
        failPin=false;pin.click();await pause(0);
        check('pin can be cancelled '+language,!pinned&&pin.getAttribute('aria-pressed')==='false');
      }
      check('web-only detached controls do not occupy main header',main.getComputedStyle(main.document.querySelector('.detached-map-actions')).display==='none');
      check('detached view has no editable manuscript',map.getComputedStyle(map.document.querySelector('#writeView')).display==='none'&&map.document.querySelector('#chapterContent').contentEditable==='false');
      check('detached map fills workspace',map.getComputedStyle(map.document.querySelector('.chapter-panel')).display==='none');
      const editor=main.document.querySelector('#chapterContent');
      editor.innerHTML='<p>Unsaved manuscript 输入中</p>';a.queueDocumentSave();
      const textNode=editor.firstChild.firstChild,selection=main.getSelection(),range=main.document.createRange();
      range.setStart(textNode,4);range.collapse(true);selection.removeAllRanges();selection.addRange(range);
      const identity=a.state.project.chapters[0];
      a.selectChapter('c1'); // use real selection action, then create a fresh typing range
      const selectedText=editor.firstChild.firstChild;range.setStart(selectedText,4);range.collapse(true);selection.removeAllRanges();selection.addRange(range);
      await pause(0);
      check('chapter selection highlights every associated node remotely',shapes.every((_,i)=>node(map,'n'+i).classList.contains('chapter-linked')));
      check('unlinked node has no association border',!node(map,'free').classList.contains('chapter-linked'));
      for(const night of [false,true])for(const language of ['zh-CN','en-US']){
        map.document.body.classList.toggle('night-mode',night);map.document.documentElement.lang=language;
        for(let i=0;i<shapes.length;i++){
          const el=node(map,'n'+i),shape=shapes[i],pseudo=shape==='hexagon'||shape==='parallelogram'?'::before':null;
          const css=map.getComputedStyle(el,pseudo);
          check('association border is visible '+shape+' '+language+' '+night,shape==='hexagon'?css.backgroundColor==='rgb(59, 130, 246)':css.borderTopColor==='rgb(59, 130, 246)');
        }
      }
      const before=messages.length;b.selectNodeForActions('n0');await pause(0);
      check('node selection highlights its chapter in main',chapter('c1').classList.contains('map-linked')&&!chapter('c2').classList.contains('map-linked'));
      check('selection does not switch the writing view',main.document.querySelector('#writeView').classList.contains('active'));
      check('selection does not rebuild editor DOM',editor.firstChild.firstChild===selectedText&&selection.anchorNode===selectedText&&selection.anchorOffset===4);
      check('selection events do not echo indefinitely',messages.length-before===1,messages.length-before);
      b.selectNodeForActions('free');await pause(0);
      check('unlinked node clears chapter outlines',!chapter('c1').classList.contains('map-linked')&&!chapter('c2').classList.contains('map-linked'));
      b.setLinkedFocus('nodes',['n0','other']);await pause(0);
      check('multi selection highlights all related chapters',chapter('c1').classList.contains('map-linked')&&chapter('c2').classList.contains('map-linked'));
      a.state.collapsedVolumeIds.add('v1');b.selectNodeForActions('n0');await pause(0);
      check('associated chapter volume expands',!a.state.collapsedVolumeIds.has('v1'));
      await a.receiveWorkspaceMessage({type:'selection',source:'outside',projectId:'wrong',server:'http://127.0.0.1:17832',focus:{kind:'chapter',chapterIds:['c2']}});
      check('other projects cannot change this selection',a.focus.kind==='nodes'&&a.focus.nodeIds[0]==='n0');
      a.selectChapter('c2');await pause(0);
      check('chapter selects associated story map across windows',b.state.activeMapId==='m2'&&node(map,'other').classList.contains('chapter-linked'));
      a.focusNodeOnMap('n0');await pause(10);
      check('explicit node focus is not overwritten by an old map id',b.state.activeMapId==='m1'&&b.state.selectedNodeId==='n0');
      a.selectChapter('c1');editor.innerHTML='<p>Still typing, keep this DOM</p>';a.queueDocumentSave();
      const liveText=editor.firstChild.firstChild;range.setStart(liveText,3);range.collapse(true);selection.removeAllRanges();selection.addRange(range);
      project.nodes[0].label='Remote node rename';await a.refreshWorkspaceFromPeer();
      check('peer refresh updates map data',a.state.project.nodes[0].label==='Remote node rename');
      check('peer refresh keeps chapter object identity',a.state.project.chapters[0]===identity);
      check('peer refresh preserves pending manuscript and selection',a.state.project.chapters[0].content.includes('Still typing')&&editor.firstChild.firstChild===liveText&&selection.anchorNode===liveText&&selection.anchorOffset===3);
      await a.flushPendingProjectEdits();
      check('pending manuscript reaches server after peer refresh',project.chapters[0].content.includes('Still typing'));
      b.state.selectedNodeId='n0';await b.setNodeChapterLink('c2');await pause(150);
      check('link changes propagate to main',a.state.project.nodes[0].chapter_id==='c2');
      b.selectNodeForActions('n0');await pause(0);
      check('newly linked chapter gets border',chapter('c2').classList.contains('map-linked'));
      await b.setNodeChapterLink(null);await pause(150);
      check('unlink clears old chapter border',!chapter('c2').classList.contains('map-linked'));
      // Each gesture is a single click; no timing-sensitive second click is allowed.
      b.state.project.nodes.find(n=>n.id==='n1').chapter_id='c2';
      project.nodes.find(n=>n.id==='n1').chapter_id='c2';
      const pointer=(w,target,type,x=200,y=200,extra={})=>target.dispatchEvent(new w.PointerEvent(type,{
        bubbles:true,cancelable:true,button:0,pointerId:12,clientX:x,clientY:y,...extra}));
      for(const zoom of [.25,1,2.5])for(const [id,chapterId,dx,dy] of [['n1','c2',0,0],['n2','c1',4,3]]){
        b.state.canvasZoom=zoom;b.renderMap();
        const target=node(map,id),position={...b.state.project.nodes.find(n=>n.id===id)},writesBefore=writes.length;
        pointer(map,target,'pointerdown');
        if(dx||dy)pointer(map,target,'pointermove',200+dx,200+dy);
        pointer(map,target,'pointerup',200+dx,200+dy);await pause(0);
        check('one click switches chapter immediately at zoom '+zoom+' '+id,a.state.activeChapterId===chapterId&&chapter(chapterId).classList.contains('active'));
        check('single click keeps detached map visible '+zoom+' '+id,map.document.querySelector('#mapView').classList.contains('active'));
        const after=b.state.project.nodes.find(n=>n.id===id);
        check('click jitter never moves or saves a node '+zoom+' '+id,after.x===position.x&&after.y===position.y&&writes.length===writesBefore);
        await pause(480); // Deliberately slower than the previous double-click threshold.
      }
      const sameChapterText=editor.firstChild.firstChild;
      const sameChapterRange=main.document.createRange();sameChapterRange.setStart(sameChapterText,2);sameChapterRange.collapse(true);
      selection.removeAllRanges();selection.addRange(sameChapterRange);
      let target=node(map,'n2');pointer(map,target,'pointerdown');pointer(map,target,'pointerup');await pause(0);
      check('clicking the already open chapter does not rebuild manuscript or move cursor',editor.firstChild.firstChild===sameChapterText&&selection.anchorNode===sameChapterText&&selection.anchorOffset===2);
      target=node(map,'free');pointer(map,target,'pointerdown');pointer(map,target,'pointerup');await pause(0);
      check('unlinked click does not switch chapter',a.state.activeChapterId==='c1'&&b.state.selectedNodeId==='free');
      b.state.canvasZoom=1;b.renderMap();target=node(map,'n1');
      const dragWrites=writes.length,origin={...b.state.project.nodes.find(n=>n.id==='n1')};
      pointer(map,target,'pointerdown');pointer(map,target,'pointermove',220,212);pointer(map,target,'pointerup',220,212);await pause(0);
      check('real dragging does not open a linked chapter',a.state.activeChapterId==='c1');
      check('real dragging still moves and saves node',b.state.project.nodes.find(n=>n.id==='n1').x===origin.x+20&&writes.length>dragWrites);
      target=node(map,'n1');pointer(map,target,'pointerdown');pointer(map,target,'pointercancel');pointer(map,target,'pointerup');await pause(0);
      check('cancelled gesture cannot open a chapter',a.state.activeChapterId==='c1');
      a.state.mapDetached=false;a.switchView('map');
      a.state.project.nodes.find(n=>n.id==='n1').chapter_id='c2';a.renderMap();
      target=node(main,'n1');pointer(main,target,'pointerdown');pointer(main,target,'pointerup');await pause(0);
      check('docked map also opens chapter on the first click',a.state.activeChapterId==='c2'&&main.document.querySelector('#writeView').classList.contains('active'));
      a.state.mapDetached=true;
      const tab=main.document.querySelector('[data-view="map"]'),rect=tab.getBoundingClientRect();
      const count=calls.filter(c=>c.command==='open_map_window').length;
      tab.dispatchEvent(new main.PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:6,clientX:rect.left+10,clientY:rect.top+10}));
      main.dispatchEvent(new main.PointerEvent('pointerup',{bubbles:true,button:0,pointerId:6,clientX:rect.left+50,clientY:rect.bottom+70,screenX:600,screenY:500}));
      await pause(10);
      check('dragging tab out invokes independent native window',calls.filter(c=>c.command==='open_map_window').length===count+1);
      b.state.pendingNodeSave={node:b.state.project.nodes[0],payload:{label:'Pending map edit'}};
      await a.flushPeerMapWindow();
      check('main flush handshake waits for detached pending edit',project.nodes[0].label==='Pending map edit');
      failWrites=true;b.state.pendingNodeSave={node:b.state.project.nodes[0],payload:{label:'Do not lose'}};
      const closedBefore=calls.filter(c=>c.command==='close_window').length;
      await a.closeWorkspaceWindow();
      check('failed peer save prevents closing both windows',calls.filter(c=>c.command==='close_window').length===closedBefore&&!!b.state.pendingNodeSave);
      check('failed close restores editable UI',!main.document.querySelector('#app').inert&&!map.document.querySelector('#app').inert);
      failWrites=false;failClose=true;await a.closeWorkspaceWindow();
      check('native close failure resumes map editing',!map.document.querySelector('#app').inert&&!main.document.querySelector('#app').inert);
      failClose=false;await b.closeWorkspaceWindow({dock:true});
      check('dock saves map and returns it to main window',!a.state.mapDetached&&main.document.querySelector('#mapView').classList.contains('active')&&project.nodes[0].label==='Do not lose');
      check('map window never writes a chapter',!writes.some(w=>w.detached&&w.url.includes('/chapters/')));
      check('main app never owns a second backend',!calls.some(c=>/start_backend|spawn/.test(c.command)));
      document.querySelector('#result').textContent=JSON.stringify({results,writes:writes.length});
    })().catch(error=>document.querySelector('#result').textContent=JSON.stringify({error:error.stack,results}));
    </script>`);
  const result = spawnSync(browser, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions",
    "--allow-file-access-from-files", `--user-data-dir=${path.join(temporary, "profile")}`, "--window-size=1600,1000",
    "--virtual-time-budget=12000", "--dump-dom", pathToFileURL(path.join(temporary, "run.html")).href],
  { encoding: "utf8", timeout: 25000, windowsHide: true, maxBuffer: 3 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const output = result.stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1];
  assert.ok(output && output !== "pending", "two real application views must report their results");
  const report = JSON.parse(output.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
  assert.equal(report.error, undefined, report.error);
  assert.deepEqual(report.results.filter(item => !item.passed), []);
  assert.ok(report.results.length > 60, report.results.length);
});