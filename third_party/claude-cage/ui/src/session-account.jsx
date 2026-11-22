import React, { useEffect, useRef, useState } from "react";
import { InlineSelect } from "./inline-select";
import "./session-account.css";

const failures = {rate_limit:"Заявление на ограничение потока, после проверки количества выберите ожидание или продолжение",authentication_failed:"Недействительная регистрация, пожалуйста, перезарегистрируйтесь",account_on_hold:"Ограниченные счета, автоматическое продолжение прекращено",overloaded:"Служба временно перегружается и сохраняет оригинальные счета",server_error:"Временные нарушения в обслуживании, сохранение первоначального счета"};

// Desktop and mobile use the same session operation and durable request ID.
export function SessionAccount({ id, request, onChanged, compact = false }) {
  const [open,setOpen]=useState(false), [view,setView]=useState(null), [busy,setBusy]=useState(false), [error,setError]=useState("");
  const [target,setTarget]=useState(""), [confirmed,setConfirmed]=useState(false), [continueTask,setContinueTask]=useState(false);
  const pending=useRef(null), current=useRef({request,onChanged}); current.current={request,onChanged};
  const terminalID=useRef(null);
  const path="/sessions/"+id+"/account";
  useEffect(() => {
    let live=true,timer;
    const load=async()=>{
      try {
        const result=await current.current.request(path,{body:{action:"inspect"}});
        if(live) {
          setView(result); setTarget(previous=>result.candidates.some(a=>a.id===previous)?previous:(result.candidates[0]?.id || ""));
          const next=result.session.desktop_terminal_id;
          if(terminalID.current && next && next!==terminalID.current)current.current.onChanged?.(result.session);
          terminalID.current=next;
        }
      } catch(e) { if(live && open) setError(e.message); }
      if(live) timer=setTimeout(load,open?2000:10000);
    };
    void load(); return()=>{live=false;clearTimeout(timer);};
  },[id,path,open]);
  const change=async(body)=>{
    if(busy)return; setBusy(true);setError("");
    try {
      const result=await current.current.request(path,{body}); setView(result);current.current.onChanged?.(result.session);
      if(body.action==="switch") {pending.current=null;setConfirmed(false);}
    } catch(e){setError(e.message);} finally{setBusy(false);}
  };
  if(!view?.supported)return null;
  const session=view.session, sw=session.account_switch;
  const switching=sw && sw.phase!=="completed";
  return <section className={`session-account ${compact?"session-account--compact":""}`} aria-label={"Счет встреч"}>
    <button type="button" className="quiet-button" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>
      {session.account_label || "Аккаунт Claude"} · {session.account_failure?"Необходимо обрабатывать":switching?"Включается":"Завязывание встречи"}
    </button>
    {open && <div className="session-account-options">
      <p>{"Текущие счета:"}{session.account_label || session.account_id}{"В этом случае, если вы не хотите, чтобы это было так, то вы должны быть готовы."}</p>
      {session.account_failure && <p role="status">{failures[session.account_failure] || "В этом раунде произошла ошибка, первоначальное заседание было сохранено."}</p>}
      {sw && <p role="status">{sw.phase==="completed"?"Продолжается":"Следующие цели:"}{sw.target_label}{sw.error && ` · ${sw.error}`}</p>}
      <label>{"Это сеанс обмена полномочиями"}<InlineSelect aria-label={"Это сеанс обмена полномочиями"} disabled={busy || switching} value={view.switch_policy} onValueChange={policy=>change({action:"policy",policy})}>
        <option value="ask">{"Каждый вопрос"}</option><option value="allow">{"Автоматическое продолжение после исчерпания"}</option><option value="wait">{"Всегда ждать, когда они получат свой счет."}</option>
      </InlineSelect></label>
      {!switching && <>
        <label>{"Продолжительные счета"}<InlineSelect aria-label={"Продолжительные счета"} value={target} disabled={busy || !view.candidates.length} onValueChange={value=>{setTarget(value);setConfirmed(false);pending.current=null;}}>
          {view.candidates.length?view.candidates.map(a=><option key={a.id} value={a.id}>{a.label}</option>):<option value="">{"Нет доступных аккаунтов"}</option>}
        </InlineSelect></label>
        {!view.candidates.length && <p>{"В настройках учетной записи учетные записи, которые позволяют делиться историей сеансов, будут объединены в одну и ту же последовательную группу."}</p>}
        <p>{"История будет продолжать обрабатываться целевым учетным записям, а кашевые файлы могут быть реконструированы. Исполняемые инструменты, заданные на заднем плане и не подтвержденные результаты препятствуют смене."}</p>
        <label className="check-line"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} />{"Разрешить передачу истории заседания в выбранный счет"}</label>
        <label className="check-line"><input type="checkbox" checked={continueTask} onChange={e=>{setContinueTask(e.target.checked);pending.current=null;}} />{"Не завершенные задачи после восстановления"}</label>
        <button type="button" disabled={busy || !target || !confirmed} onClick={()=>{
          pending.current ||= {action:"switch",target,request_id:crypto.randomUUID(),source_id:view.source_id,confirm:true,continue:continueTask};
          void change(pending.current);
        }}>{busy?"- Включаю...":"Перемены и восстановление истории"}</button>
      </>}
      {switching && sw.phase!=="starting" && <button disabled={busy} onClick={()=>change({action:"switch",request_id:sw.id,source_id:view.source_id,target,confirm:true})}>{"Перепробовать ссылку на счет"}</button>}
      {switching && sw.phase==="preparing" && <button disabled={busy} onClick={()=>change({action:"cancel",request_id:sw.id})}>{"Отменить связь и сохранить оригинальные счета"}</button>}
      {switching && sw.phase==="starting" && <p>{"Ожидается подключение целевого аккаунта. Пожалуйста, сохраните текущую страницу или откройте ее из списка заседаний."}</p>}
      {error && <p role="alert">{error}</p>}
    </div>}
  </section>;
}
