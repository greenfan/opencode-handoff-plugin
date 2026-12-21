const server = { url: location.origin },
  sid = () => location.pathname.match(/\/session\/(ses_[\w-]+)/)?.[1],
  api = (u) => serverFetchJson(server, "GET", "/api/" + u),
  editor = () => document.querySelector("[data-component=composer-editor]");
async function handoff() {
  const id = sid();
  if (!id) return alert("Open a session first.");
  if (document.querySelector("#ocdraft")) return;
  const d = document.createElement("dialog");
  d.id = "ocdraft";
  d.style =
    "margin:auto;padding:20px;border-radius:14px;background:Canvas;color:CanvasText;width:min(740px,94vw)";
  d.setAttribute("aria-label","Session handoff");
  d.innerHTML = `<style>
  #ocdraft{max-height:92dvh;overflow:auto;border:1px solid #8885;box-shadow:0 20px 80px #0004;font-size:14px;--accent:#0b8277}
  #ocdraft::backdrop{background:#1118;backdrop-filter:blur(4px)}
  #ocdraft :is(input,textarea,select,button){box-sizing:border-box;color:inherit;background:Canvas;border:1px solid #8886;border-radius:8px;padding:9px;font:inherit}
  #ocdraft :is(input,textarea,select){display:block;width:100%;margin-top:6px}
  #ocdraft label{display:block;margin-top:15px;font-weight:550}
  #ocdraft :is(small,p){opacity:.78;font-size:13px;font-weight:400}
  #ocdraft input[type=range]{accent-color:var(--accent);padding:0;appearance:auto}
  #ocdraft button{cursor:pointer;padding:8px 14px}
  #ocdraft button:hover{border-color:var(--accent)}
  #ocdraft button:disabled{opacity:.5;cursor:default}
  #ocdraft button.primary{background:var(--accent);color:white;font-weight:600}
  #ocdraft [hidden]{display:none!important}
  #ocdraft footer{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:14px}
  </style><strong style="font-size:19px">Session handoff</strong>
  <fieldset style="border:0;padding:0;min-width:0">
  <label>Additional instructions <small>· Optional</small>
  <textarea autofocus rows="2" placeholder="What should the next session focus on?"></textarea></label>
  <label>Generation model<select><option value="">Current session model</option></select></label>
  <input type="search" aria-label="Filter models" placeholder="Search models or providers…">
  <label>Comprehensiveness <output style="float:right"></output>
  <input type="range" min="1" max="5" step="1"></label>
  <small style="display:flex;justify-content:space-between"><span>Fast · Brief</span><span>Slower · Thorough</span></small>
  <p style="margin-top:8px"></p></fieldset>
  <p role="status" style="margin:12px 0"></p>
  <textarea hidden aria-label="Editable handoff" style="height:30dvh;font:14px/1.5 monospace"></textarea>
  <footer><button style="margin-right:auto">Cancel</button><button hidden>Stop</button><button class="primary">Generate handoff</button><button hidden class="primary">Save & continue</button><button hidden>Copy</button></footer>`;
  document.body.append(d);
  d.showModal();
  const [cancel, stop, regen, save, copy] = d.querySelectorAll("button"),
    [notes,area] = d.querySelectorAll("textarea"),
    [search,depth] = d.querySelectorAll("input"),
    select = d.querySelector("select"), fields=d.querySelector("fieldset"),
    [hint,status] = d.querySelectorAll("p");
  const levels=[
    ["Quick","Keep only the goal, blockers and immediate next action. Aim for 120 words."],
    ["Concise","Include key decisions, changed files and next steps. Aim for 250 words."],
    ["Balanced","Cover decisions, implementation, verified state and next steps. Aim for 500 words."],
    ["Detailed","Include dependencies, rationale, verification results and failed approaches. Aim for 900 words."],
    ["Comprehensive","Include technical context, exact commands, edge cases, unresolved risks and recovery steps. Use up to 1600 words as needed."]
  ];
  let recent=[];
  try {
    depth.value=localStorage.ocDepth || "3";
    recent=JSON.parse(localStorage.ocRecent || "[]");
    if(!Array.isArray(recent)) recent=[];
  } catch {}
  depth.oninput=()=>{
    const [name,desc]=levels[depth.value-1];
    d.querySelector("output").textContent=name;
    depth.setAttribute("aria-valuetext",name);
    hint.textContent=desc;
  };
  depth.oninput();
  const key=m=>m?.providerID+"/"+m?.id, models=new Map();
  let current="Current session model", history=[];
  function populate(){
    const prev=select.value, q=search.value.trim().toLowerCase();
    select.replaceChildren(new Option(current,""));
    const groups=new Map();
    function add(id,group){
      const m=models.get(id);
      if(!m || (id!==prev && !`${m.name} ${id}`.toLowerCase().includes(q))) return;
      if(!groups.has(group)){
        const g=document.createElement("optgroup");g.label=group;groups.set(group,g);select.append(g);
      }
      groups.get(group).append(new Option((m.name||m.id)+" · "+id,id));
    }
    const top=[...new Set([...recent,...history])].filter(id=>models.has(id)).slice(0,6);
    top.forEach(id=>add(id,"Recently used"));
    [...models.keys()].sort().filter(id=>!top.includes(id)).forEach(id=>add(id,models.get(id).providerID));
    select.value=models.has(prev)?prev:"";
  }
  search.oninput=populate;
  Promise.all([api("model"),api("session/"+id),api("session?limit=30").catch(()=>({data:[]}))])
    .then(([list,session,sessions])=>{
      for(const m of list.data) if(!m.type||m.type==="chat") models.set(key(m),m);
      if(session.data.model) current="Current · "+key(session.data.model);
      history=(sessions.data?.items||sessions.data||[]).map(s=>key(s.model));
      populate();
    }).catch(()=>{populate();search.placeholder="Model history unavailable";});
  let ctl, info, fresh, files;
  d.onclose = () => {
    ctl?.abort();
    d.remove();
  };
  cancel.onclick = () => d.close();
  stop.onclick = () => ctl.abort();
  async function run() {
    ctl = new AbortController();
    files = undefined;
    const previous=area.value, model=models.get(select.value);
    const [name,desc]=levels[depth.value-1];
    try {
      localStorage.ocDepth=depth.value;
      if(model) localStorage.ocRecent=JSON.stringify(recent=[...new Set([select.value,...recent])].slice(0,6));
    } catch {}
    fields.disabled=regen.hidden=copy.hidden=save.hidden=true;
    stop.hidden=area.hidden=false;
    area.value = "";
    const start=Date.now(),timer=setInterval(()=>{
      status.textContent=`Generating · ${name} · ${Math.floor((Date.now()-start)/1000)}s · ${area.value.length} characters`;
    },500);
    area.readOnly = regen.disabled = save.disabled = true;
    stop.disabled = false;
    status.textContent = "Preparing summary…";
    try {
      info = (await api("session/" + id)).data;
      area.value = await streamSummary({
        server,
        sid: id,
        model:model && {providerID:model.providerID,id:model.id},
        guidance:`Detail level: ${name}. ${desc}\nPreserve critical blockers at every length. Omit secrets. Do not use tools.\nAdditional handoff preferences: ${notes.value.trim() || "None"}`,
        signal: ctl.signal,
        onDelta: (_, v) => {
          area.value = v;
          area.scrollTop = area.scrollHeight;
        },
      });
      if(!area.value.trim()) throw Error("No summary returned.");
      status.textContent = `Ready in ${Math.ceil((Date.now()-start)/1000)}s · Review and edit before continuing.`;
    } catch (e) {
      if(previous) area.value=previous;
      status.textContent = (ctl.signal.aborted ? "Stopped" : e.message)+(previous?" · Previous draft restored.":"");
    } finally {
      clearInterval(timer);
      fields.disabled=regen.hidden=area.readOnly=regen.disabled=false;
      stop.hidden=stop.disabled=true;
      area.hidden=save.hidden=copy.hidden=!area.value.trim();
      regen.textContent=area.hidden?"Generate handoff":"Regenerate";
      regen.classList.toggle("primary",area.hidden);
      save.disabled = !info || area.hidden;
    }
  }
  regen.onclick = run;
  area.oninput=()=>{
    files = undefined;
    save.disabled=!area.value.trim();
  };
  copy.onclick=async()=>{
    try{await navigator.clipboard.writeText(area.value);status.textContent="Copied."}
    catch{area.select();status.textContent="Press Ctrl+C to copy."}
  };
  save.onclick = async () => {
    const text = area.value.trim();
    if (!text) return;
    save.disabled = cancel.disabled = regen.disabled = area.readOnly = true;
    d.oncancel = (e) => e.preventDefault();
    try {
      status.textContent = "Saving archive…";
      const dir = info.location.directory;
      if (!files) {
        const t = await fetchSessionTranscript(server, id);
        if (!t.messages.length) throw Error("Empty transcript");
        files = await serverFetchJson(server, "POST", "/_oc/save", {
          sid: id,
          archive: renderPlainTextArchive(t, { sid: id, dir }),
          text,
        });
      }
      fresh ??= await createFreshSession(
        null,
        server,
        dir,
        deriveSessionTitle(info.title, new Date().toISOString()),
      );
      await sendPrompt(
        null,
        server,
        fresh,
        `Continue from the following handoff. Archive: ${files.file}\nHandoff: ${files.note}\n\n${text}`,
      );
      location.assign(location.pathname.replace(id, fresh));
    } catch (e) {
      status.textContent = e.message;
      save.disabled = cancel.disabled = false;
      d.oncancel = null;
    }
  };
}
async function gauge(button) {
  const id = sid();
  if (!id) return;
  try {
    const msgs = (await api("session/" + id + "/message?limit=12")).data;
    const a = msgs
      .filter((m) => m.type === "assistant" && m.tokens)
      .sort((x, y) => y.time.created - x.time.created)[0];
    if (!a) return;
    const models = (await api("model")).data,
      limit = models.find(
        (m) => m.providerID === a.model.providerID && m.id === a.model.id,
      )?.limit.context,
      t = a.tokens,
      n = t.input + t.output + t.cache.read + t.cache.write;
    if (limit && Number.isFinite(n) && id === sid()) {
      button.textContent = `◴ ${Math.round((n * 100) / limit)}% · Handoff`;
      button.title = `Last response: ${n} / ${limit} tokens`;
    }
  } catch {}
}
let last;
function mount() {
  const form = editor()?.closest("form");
  if (!form) return;
  let bar = form.querySelector("#octools");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "octools";
    bar.style =
      "display:flex;gap:18px;padding:6px 14px 0;font-size:12px;align-items:center";
    bar.innerHTML =
      '<button type="button" title="/handoff">◴ Handoff</button>';
    bar.lastChild.onclick = handoff;
    form.prepend(bar);
    last = null;
  }
  if (last !== location.pathname) {
    last = location.pathname;
    bar.lastChild.textContent = "◴ Handoff";
    gauge(bar.lastChild);
  }
}
setInterval(mount, 500);
setInterval(() => {
  const b = document.querySelector("#octools");
  if (b && !document.hidden) gauge(b.lastChild);
}, 60000);
window.addEventListener(
  "keydown",
  (e) => {
    if (!editor() || document.querySelector("#ocdraft")) return;
    const cmd = editor().innerText.trim();
    if (e.key === "Enter" && editor().contains(e.target) && cmd === "/handoff") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      if (e.key === "Enter") {
        getSelection().selectAllChildren(editor());
        document.execCommand("delete");
      }
      handoff();
    }
  },
  true,
);
