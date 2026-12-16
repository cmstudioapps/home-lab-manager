import { createButton } from "./button.js";
import { showToast } from "./toast.js";

function statusLabel(m) {
  if (!m.enabled) return "Pausado";
  if (m.lastStatus === "on") return "No ar";
  if (m.lastStatus === "off") return "Fora do ar";
  return "Aguardando";
}

export function createUrlMonitorsSection() {
  const section = document.createElement("section");
  section.className = "card";
  const title = document.createElement("h2");
  title.textContent = "Monitoramento de URL";
  const note = document.createElement("p");
  note.className = "text-muted";
  note.textContent = "O programa verifica a URL no intervalo escolhido e avisa quando cair ou voltar. As verificacoes rodam enquanto o app estiver aberto.";
  const form = document.createElement("form");
  form.className = "manual-command-form"; form.noValidate = true;
  const urlField = createField({ label: "URL", hint: "Ex.: http://localhost:3000" });
  const urlInput = document.createElement("input");
  urlInput.className = "field__input field__input--mono"; urlInput.placeholder = "http://localhost:3000";
  urlField.append(urlInput);
  const intervalField = createField({ label: "Intervalo (segundos)", hint: "Padrao: 30" });
  const intervalInput = document.createElement("input");
  intervalInput.className = "field__input"; intervalInput.type = "number"; intervalInput.min = "5"; intervalInput.value = "30";
  intervalField.append(intervalInput);
  const error = document.createElement("p"); error.className = "field__error"; error.hidden = true;
  const submit = createButton({ label: "Monitorar URL", variant: "primary", type: "submit" });
  form.append(urlField, intervalField, error, submit);
  const list = document.createElement("div");
  const eventsBox = document.createElement("div");
  section.append(title, note, form, list, eventsBox);

  function render(data) {
    list.replaceChildren();
    if (!data.monitors.length) { const p=document.createElement("p"); p.className="text-muted"; p.textContent="Nenhuma URL monitorada ainda."; list.append(p); }
    for (const m of data.monitors) {
      const row=document.createElement("div"); row.className="monitor-row";
      const dot=document.createElement("span"); dot.textContent = !m.enabled ? "⚪" : m.lastStatus==="on" ? "🟢" : m.lastStatus==="off" ? "🔴" : "🟡";
      const main=document.createElement("div");
      const name=document.createElement("strong"); name.textContent=m.url;
      const meta=document.createElement("div"); meta.className="text-muted";
      const checked=m.lastCheckedAt ? new Date(m.lastCheckedAt).toLocaleTimeString("pt-BR") : "nunca";
      meta.textContent=statusLabel(m)+" · a cada "+m.intervalSeconds+"s · ultima verificacao: "+checked+(m.lastHttpStatus?" · HTTP "+m.lastHttpStatus:"")+(m.lastResponseMs!=null?" · "+m.lastResponseMs+" ms":"")+(m.lastError?" · "+m.lastError:"");
      main.append(name, meta);
      const toggle=createButton({ label: m.enabled?"Pausar":"Retomar", variant:"ghost" });
      toggle.addEventListener("click", async()=>{ render(await window.api.monitors.setEnabled(m.id, !m.enabled)); });
      const check=createButton({ label:"Verificar agora", variant:"ghost" });
      check.addEventListener("click", async()=>{ render(await window.api.monitors.checkNow(m.id)); });
      const del=createButton({ label:"Excluir", variant:"ghost" });
      del.addEventListener("click", async()=>{ render(await window.api.monitors.delete(m.id)); showToast("Monitoramento excluido.","success"); });
      row.append(dot, main, check, toggle, del); list.append(row);
    }
    eventsBox.replaceChildren();
    if (data.events.length) {
      const h=document.createElement("h3"); h.textContent="Alertas recentes"; eventsBox.append(h);
      for (const ev of data.events) { const p=document.createElement("p"); p.className="text-muted"; p.textContent=new Date(ev.createdAt).toLocaleString("pt-BR")+" — "+ev.message; eventsBox.append(p); }
    }
  }
  async function reload() { try { render(await window.api.monitors.list()); } catch { /* view pode ter saido */ } }
  form.addEventListener("submit", async(event)=>{
    event.preventDefault();
    const url=urlInput.value.trim();
    if (!url) { error.textContent="Informe a URL para monitorar, ex.: http://localhost:3000"; error.hidden=false; urlInput.focus(); return; }
    error.hidden=true; submit.disabled=true;
    try { render(await window.api.monitors.create({ url, intervalSeconds: Number(intervalInput.value)||30 })); urlInput.value=""; showToast("Monitoramento criado.","success"); }
    catch(err){ error.textContent=err&&err.message?err.message:"Nao foi possivel criar o monitoramento."; error.hidden=false; }
    finally { submit.disabled=false; }
  });
  reload();
  const timer=setInterval(reload, 5000);
  section.__dispose=()=>clearInterval(timer);
  return section;
}

function createField({ label, hint }) {
  const wrap=document.createElement("label"); wrap.className="field";
  const span=document.createElement("span"); span.className="field__label"; span.textContent=label; wrap.append(span);
  if (hint) { const h=document.createElement("span"); h.className="field__hint"; h.textContent=hint; wrap.append(h); }
  return wrap;
}
