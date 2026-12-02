import { useState, useRef, useCallback, useEffect } from "react";

const API = "http://localhost:5000";

const C = {
  bg:"#F0F2F5", sidebar:"#0F1B2D", nav:"#FFFFFF", card:"#FFFFFF",
  border:"#E2E8F0", borderDark:"#CBD5E1",
  text:"#0F172A", muted:"#64748B", faint:"#94A3B8",
  accent:"#2563EB", accentBg:"#EFF6FF",
  success:"#059669", successBg:"#ECFDF5",
  danger:"#DC2626", dangerBg:"#FEF2F2",
  warn:"#D97706", warnBg:"#FFFBEB",
  info:"#0EA5E9", infoBg:"#F0F9FF",
};

// History is persisted in MySQL via the Flask API — no localStorage needed

// ── Risk classification ──────────────────────────────────────────────────────
function classifyRisk(sc) {
  const neg = sc.type === "NP";
  const fail = sc.statut_attendu === "ECHEC";
  const keywords = ["rejet","reject","sanction","fraude","fraud","invalide","invalid","security","conformit","compliance","kyc","lcb","risque","risk"];
  const text = JSON.stringify(sc).toLowerCase();
  const hasKeyword = keywords.some(k => text.includes(k));
  if (neg && fail && hasKeyword) return "high";
  if (neg || fail || hasKeyword) return "medium";
  return "low";
}
const RISK = {
  high:  { label:"High Risk",   dot:"🔴", color:"#DC2626", bg:"#FEF2F2", border:"#FECACA" },
  medium:{ label:"Medium Risk", dot:"🟠", color:"#D97706", bg:"#FFFBEB", border:"#FDE68A" },
  low:   { label:"Low Risk",    dot:"🟢", color:"#059669", bg:"#ECFDF5", border:"#A7F3D0" },
};

// ── AI Quality Score ─────────────────────────────────────────────────────────
function computeScore(scenarios, artifacts = []) {
  if (!scenarios.length) return null;
  const pos       = scenarios.filter(s => s.type === "P").length;
  const neg       = scenarios.filter(s => s.type === "NP").length;
  const total     = scenarios.length;
  const high      = scenarios.filter(s => classifyRisk(s) === "high").length;
  const mutations = scenarios.filter(s =>
    s.operateur_mutation && s.operateur_mutation !== "Chemin nominal BPMN"
  ).length;

  // Does any mutation scenario target this artifact by exact name?
  const hasMutationFor = name => scenarios.some(sc =>
    sc.type === "NP" && sc.artefact_teste &&
    sc.artefact_teste.toLowerCase().trim() === name.toLowerCase().trim()
  );

  if (artifacts.length > 0) {
    const checks = [];
    artifacts.forEach(a => {
      if (a.type === "FIN_SUCCES") {
        checks.push({ label:`Succès atteint — ${a.name}`,
          description:"Au moins 1 scénario termine avec SUCCES",
          covered: scenarios.some(sc => sc.statut_attendu === "SUCCES") });
      } else if (a.type === "FIN_REJET") {
        checks.push({ label:`Rejet atteint — ${a.name}`,
          description:"Au moins 1 scénario termine avec ECHEC",
          covered: scenarios.some(sc => sc.statut_attendu === "ECHEC") });
      } else if (a.type === "PASSERELLE_XOR") {
        checks.push({ label:`Passerelle branche OUI — ${a.name}`,
          description:"1 scénario non-passant emprunte cette branche",
          covered: neg > 0 });
        checks.push({ label:`Passerelle branche NON — ${a.name}`,
          description:"1 scénario passant emprunte cette branche",
          covered: pos > 0 });
      } else if (a.type === "VALIDATION") {
        checks.push({ label:`Validation réussie — ${a.name}`,
          description:"1 scénario passant passe par cette validation",
          covered: pos > 0 });
        checks.push({ label:`Validation échouée — ${a.name}`,
          description:"1 scénario de mutation teste l'échec de cette validation",
          covered: hasMutationFor(a.name) });
      } else if (a.type === "SAISIE") {
        checks.push({ label:`Saisie valide — ${a.name}`,
          description:"1 scénario passant utilise une donnée valide",
          covered: pos > 0 });
        checks.push({ label:`Saisie invalide — ${a.name}`,
          description:"1 scénario de mutation teste une donnée invalide ou vide",
          covered: hasMutationFor(a.name) });
      } else if (a.type === "TELECHARGEMENT") {
        checks.push({ label:`Fichier valide — ${a.name}`,
          description:"1 scénario passant téléverse un fichier valide",
          covered: pos > 0 });
        checks.push({ label:`Fichier invalide — ${a.name}`,
          description:"1 scénario de mutation teste un fichier corrompu ou absent",
          covered: hasMutationFor(a.name) });
      } else if (a.type === "BOUCLE") {
        checks.push({ label:`Boucle résolue — ${a.name}`,
          description:"1 scénario passant sort de la boucle normalement",
          covered: pos > 0 });
        checks.push({ label:`Boucle abandonnée — ${a.name}`,
          description:"1 scénario de mutation teste la non-terminaison de la boucle",
          covered: hasMutationFor(a.name) });
      }
    });
    if (checks.length === 0)
      return { coverage:0, pos, neg, total, high, mutations, checks:[], required:0, totalCovered:0 };
    const totalCovered = checks.filter(c => c.covered).length;
    const required     = checks.length;
    const coverage     = Math.round((totalCovered / required) * 100);
    return { coverage, pos, neg, total, high, mutations, checks, required, totalCovered };
  }

  // Fallback — no artifact inventory
  const coverage = Math.min(99, Math.round(
    30 + (neg/Math.max(pos,1))*20 + Math.min(total,8)*3 +
    (high>0?7:0) + Math.min(15,mutations*4)
  ));
  return { coverage, pos, neg, total, high, mutations, checks:[], required:0, totalCovered:0 };
}

// ── Small atoms ──────────────────────────────────────────────────────────────
const Badge = ({ label, color, bg, border }) => (
  <span style={{
    display:"inline-flex", alignItems:"center", padding:"2px 9px",
    borderRadius:99, fontSize:11, fontWeight:600, letterSpacing:.3,
    background:bg||"#F1F5F9", color:color||C.muted,
    border:`1px solid ${border||"transparent"}`
  }}>{label}</span>
);

const Spinner = ({ size=18, color=C.accent }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
    style={{animation:"_spin .8s linear infinite", flexShrink:0}}>
    <style>{"@keyframes _spin{to{transform:rotate(360deg)}}"}</style>
    <circle cx="12" cy="12" r="10" stroke={color} strokeOpacity=".2" strokeWidth="3"/>
    <path d="M22 12a10 10 0 0 0-10-10" stroke={color} strokeWidth="3" strokeLinecap="round"/>
  </svg>
);

// ── Loading screen ────────────────────────────────────────────────────────────
const PHASES = [
  "Phase 0 — Artifact inventory & mutation derivation",
  "Phase 1 — Identifying BPMN path scenarios",
  "Phase 2 — Generating test steps",
  "Saving YAML files",
];
function LoadingScreen({ phase, fileName }) {
  return (
    <div style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:32,padding:40}}>
      <div style={{position:"relative",width:80,height:80}}>
        <svg width={80} height={80} viewBox="0 0 80 80">
          <circle cx="40" cy="40" r="34" fill="none" stroke={C.border} strokeWidth="4"/>
          <circle cx="40" cy="40" r="34" fill="none" stroke={C.accent} strokeWidth="4"
            strokeLinecap="round" strokeDasharray="213" strokeDashoffset="213"
            style={{animation:"_dash 1.6s ease-in-out infinite",transformOrigin:"40px 40px"}}/>
          <style>{"@keyframes _dash{0%{stroke-dashoffset:213}50%{stroke-dashoffset:53}100%{stroke-dashoffset:213;transform:rotate(360deg)}}"}</style>
        </svg>
        <div style={{position:"absolute",inset:0,display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,fontWeight:700,color:C.accent}}>
          {Math.round((phase/4)*100)}%
        </div>
      </div>
      <div style={{textAlign:"center"}}>
        <div style={{fontSize:15,fontWeight:600,color:C.text,marginBottom:4}}>Processing <span style={{color:C.accent}}>{fileName}</span></div>
        <div style={{fontSize:13,color:C.muted}}>Please wait — this may take 30–90 seconds</div>
      </div>
      <div style={{background:C.card,border:`1px solid ${C.border}`,borderRadius:12,padding:"6px 0",width:"100%",maxWidth:360}}>
        {PHASES.map((p,i) => {
          const n=i+1; const done=phase>n; const active=phase===n;
          return (
            <div key={n} style={{display:"flex",alignItems:"center",gap:12,padding:"10px 18px",background:active?C.accentBg:"transparent",transition:"background .3s"}}>
              <div style={{width:22,height:22,borderRadius:"50%",flexShrink:0,display:"flex",alignItems:"center",justifyContent:"center",background:done?C.success:active?C.accent:C.border,fontSize:10,fontWeight:700,color:done||active?"#fff":C.faint,transition:"all .3s"}}>
                {done?"✓":active?<Spinner size={11} color="#fff"/>:n}
              </div>
              <span style={{fontSize:13,color:done?C.success:active?C.accent:C.faint,fontWeight:active?600:400}}>{p}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── AI Quality Score panel ───────────────────────────────────────────────────
function QualityScorePanel({ scenarios, artifacts = [] }) {
  const [showAll, setShowAll] = useState(false);
  const score = computeScore(scenarios, artifacts);
  if (!score) return null;
  const { coverage, pos, neg, total, high, mutations, checks = [], required, totalCovered } = score;
  const scoreColor = coverage >= 80 ? C.success : coverage >= 60 ? C.warn : C.danger;
  const scoreBg    = coverage >= 80 ? C.successBg : coverage >= 60 ? C.warnBg : C.dangerBg;
  const uncovered  = checks.filter(c => !c.covered);
  const covered    = checks.filter(c =>  c.covered);
  const visibleUncovered = showAll ? uncovered : uncovered.slice(0, 4);

  return (
    <div style={{background:C.card,border:`1px solid ${C.border}`,borderRadius:12,padding:"20px 24px",marginBottom:16}}>
      <div style={{display:"flex",alignItems:"flex-start",gap:20,flexWrap:"wrap"}}>

        {/* Score circle */}
        <div style={{display:"flex",flexDirection:"column",alignItems:"center",gap:4,flexShrink:0}}>
          <div style={{width:84,height:84,borderRadius:"50%",background:scoreBg,border:`3px solid ${scoreColor}`,
            display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center"}}>
            <span style={{fontSize:22,fontWeight:800,color:scoreColor}}>{coverage}%</span>
          </div>
          <span style={{fontSize:11,fontWeight:600,color:C.muted,letterSpacing:.5}}>COUVERTURE</span>
          {required > 0 && <span style={{fontSize:10,color:C.faint}}>{totalCovered}/{required} checks</span>}
        </div>

        {/* Right panel */}
        <div style={{flex:1,minWidth:220}}>
          <div style={{fontSize:14,fontWeight:700,color:C.text,marginBottom:10}}>Couverture des cas de test</div>

          {/* 4 summary pills */}
          <div style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:14}}>
            {[
              { n:pos,       label:`scénario${pos>1?"s":""} passant${pos>1?"s":""}`,       c:C.success, bg:C.successBg, ok:true },
              { n:neg,       label:`scénario${neg>1?"s":""} non-passant${neg>1?"s":""}`,   c:C.danger,  bg:C.dangerBg,  ok:true },
              { n:mutations, label:`mutation${mutations>1?"s":""}`,                         c:mutations>0?C.info:C.warn, bg:mutations>0?C.infoBg:C.warnBg, ok:mutations>0 },
              { n:high,      label:`haut risque`,                                           c:C.warn,    bg:C.warnBg,    ok:true },
            ].map((s,i) => (
              <span key={i} style={{padding:"4px 10px",borderRadius:99,fontSize:12,fontWeight:600,
                background:s.bg,color:s.c,border:`1px solid ${s.c}33`,
                display:"flex",alignItems:"center",gap:5}}>
                <span>{s.ok ? "✓" : "⚠"}</span>
                <span style={{fontWeight:700}}>{s.n}</span> {s.label}
              </span>
            ))}
          </div>

          {/* Coverage breakdown — only when artifact inventory is available */}
          {checks.length > 0 && (
            <div>
              {/* Uncovered — shown prominently in red */}
              {uncovered.length > 0 && (
                <div style={{marginBottom:10}}>
                  <div style={{fontSize:11,fontWeight:700,letterSpacing:.8,textTransform:"uppercase",
                    color:C.danger,marginBottom:6}}>❌ Non couvert ({uncovered.length})</div>
                  {visibleUncovered.map((c,i) => (
                    <div key={i} style={{display:"flex",alignItems:"flex-start",gap:8,padding:"6px 10px",
                      borderRadius:7,background:C.dangerBg,border:`1px solid ${C.danger}22`,marginBottom:4}}>
                      <span style={{color:C.danger,fontWeight:700,flexShrink:0}}>✗</span>
                      <div>
                        <div style={{fontSize:12,fontWeight:600,color:C.danger}}>{c.label}</div>
                        <div style={{fontSize:11,color:C.muted,marginTop:1}}>{c.description}</div>
                      </div>
                    </div>
                  ))}
                  {uncovered.length > 4 && (
                    <button onClick={() => setShowAll(v => !v)} style={{background:"none",border:"none",
                      color:C.accent,fontSize:12,cursor:"pointer",padding:"2px 0",fontWeight:500}}>
                      {showAll ? "▲ Voir moins" : `▼ Voir ${uncovered.length - 4} de plus`}
                    </button>
                  )}
                </div>
              )}

              {/* Covered — compact green tags */}
              {covered.length > 0 && (
                <div>
                  <div style={{fontSize:11,fontWeight:700,letterSpacing:.8,textTransform:"uppercase",
                    color:C.success,marginBottom:6}}>✅ Couvert ({covered.length})</div>
                  <div style={{display:"flex",flexWrap:"wrap",gap:4}}>
                    {covered.map((c,i) => (
                      <span key={i} title={c.description} style={{padding:"3px 8px",borderRadius:6,
                        fontSize:11,fontWeight:500,background:C.successBg,color:C.success,
                        border:`1px solid ${C.success}33`,cursor:"default"}}>✓ {c.label}</span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Progress bar */}
      <div style={{marginTop:14}}>
        <div style={{height:6,background:C.border,borderRadius:99,overflow:"hidden"}}>
          <div style={{height:"100%",width:`${coverage}%`,background:scoreColor,
            borderRadius:99,transition:"width 1s ease"}}/>
        </div>
      </div>
    </div>
  );
}

// ── Dashboard ────────────────────────────────────────────────────────────────
function Dashboard({ scenarios }) {
  if (!scenarios.length) return null;
  const pos = scenarios.filter(s=>s.type==="P").length;
  const neg = scenarios.filter(s=>s.type==="NP").length;
  const succes = scenarios.filter(s=>s.statut_attendu==="SUCCES").length;
  const echec = scenarios.filter(s=>s.statut_attendu==="ECHEC").length;
  const risks = { high:0, medium:0, low:0 };
  scenarios.forEach(s => risks[classifyRisk(s)]++);
  const domains = {};
  scenarios.forEach(s => { const d = s.domaine||s.sous_domaine||"Unknown"; domains[d]=(domains[d]||0)+1; });
  const topDomains = Object.entries(domains).sort((a,b)=>b[1]-a[1]).slice(0,5);
  const avgSteps = Math.round(scenarios.reduce((a,s)=>a+(s.steps?.length||0),0)/scenarios.length*10)/10;
  const nbBpmn = scenarios.filter(s=>!s.operateur_mutation||s.operateur_mutation==="Chemin nominal BPMN").length;
  const nbMutation = scenarios.filter(s=>s.operateur_mutation&&s.operateur_mutation!=="Chemin nominal BPMN").length;

  const StatCard = ({ label, value, color, bg }) => (
    <div style={{background:bg||C.card,border:`1px solid ${C.border}`,borderRadius:10,padding:"14px 18px",flex:1,minWidth:120}}>
      <div style={{fontSize:11,fontWeight:600,letterSpacing:.8,textTransform:"uppercase",color:C.faint,marginBottom:6}}>{label}</div>
      <div style={{fontSize:26,fontWeight:700,color:color||C.text}}>{value}</div>
    </div>
  );

  return (
    <div style={{background:C.card,border:`1px solid ${C.border}`,borderRadius:12,padding:"20px 24px",marginBottom:16}}>
      <div style={{fontSize:14,fontWeight:700,color:C.text,marginBottom:16}}>Dashboard</div>
      {/* Row 1 — KPI cards */}
      <div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:16}}>
        <StatCard label="Total" value={scenarios.length}/>
        <StatCard label="BPMN Paths" value={nbBpmn} color={C.accent} bg={C.accentBg}/>
        <StatCard label="Mutations" value={nbMutation} color={C.info} bg={C.infoBg}/>
        <StatCard label="Positive" value={pos} color={C.success} bg={C.successBg}/>
        <StatCard label="Negative" value={neg} color={C.danger} bg={C.dangerBg}/>
        <StatCard label="Avg Steps" value={avgSteps} color={C.muted}/>
      </div>
      {/* Row 2 — Risk + Domains */}
      <div style={{display:"flex",gap:16,flexWrap:"wrap"}}>
        {/* Risk breakdown */}
        <div style={{flex:1,minWidth:200,background:C.bg,borderRadius:10,padding:"14px 16px",border:`1px solid ${C.border}`}}>
          <div style={{fontSize:11,fontWeight:700,letterSpacing:.8,textTransform:"uppercase",color:C.faint,marginBottom:10}}>Risk Breakdown</div>
          {Object.entries(risks).map(([k,v])=>{
            const r=RISK[k];
            return (
              <div key={k} style={{display:"flex",alignItems:"center",gap:10,marginBottom:8}}>
                <span style={{fontSize:14}}>{r.dot}</span>
                <span style={{fontSize:13,color:C.text,flex:1}}>{r.label}</span>
                <div style={{display:"flex",alignItems:"center",gap:6}}>
                  <div style={{width:80,height:5,background:C.border,borderRadius:99,overflow:"hidden"}}>
                    <div style={{height:"100%",width:`${scenarios.length?Math.round(v/scenarios.length*100):0}%`,background:r.color,borderRadius:99}}/>
                  </div>
                  <span style={{fontSize:12,fontWeight:600,color:r.color,minWidth:16}}>{v}</span>
                </div>
              </div>
            );
          })}
        </div>
        {/* Top domains */}
        <div style={{flex:1,minWidth:200,background:C.bg,borderRadius:10,padding:"14px 16px",border:`1px solid ${C.border}`}}>
          <div style={{fontSize:11,fontWeight:700,letterSpacing:.8,textTransform:"uppercase",color:C.faint,marginBottom:10}}>Top Domains</div>
          {topDomains.map(([d,count])=>(
            <div key={d} style={{display:"flex",alignItems:"center",gap:8,marginBottom:7}}>
              <span style={{fontSize:12,color:C.text,flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{d}</span>
              <div style={{width:60,height:5,background:C.border,borderRadius:99,overflow:"hidden",flexShrink:0}}>
                <div style={{height:"100%",width:`${Math.round(count/scenarios.length*100)}%`,background:C.accent,borderRadius:99}}/>
              </div>
              <span style={{fontSize:11,color:C.muted,minWidth:16,textAlign:"right"}}>{count}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ── Step row editor ───────────────────────────────────────────────────────────
function StepRow({ step, idx, onChange, onDelete }) {
  const inp = { border:`1px solid ${C.border}`,borderRadius:6,padding:"4px 8px",fontSize:12,width:"100%",fontFamily:"'SF Mono','Fira Code',monospace",background:C.bg,color:C.text,outline:"none" };
  const fields = Object.keys(step).filter(k=>k!=="action");
  const aColors = { open:C.info,fill:C.accent,click:C.warn,verify:C.success,select:C.accent,check:C.success,wait:C.muted,scroll:C.muted,submit:C.accent };
  return (
    <div style={{display:"grid",gridTemplateColumns:"100px 1fr 32px",gap:8,alignItems:"start",padding:"8px 0",borderBottom:`1px solid ${C.border}`}}>
      <select value={step.action} onChange={e=>onChange(idx,{...step,action:e.target.value})} style={{...inp,cursor:"pointer",color:aColors[step.action]||C.text,fontWeight:600}}>
        {["open","fill","click","verify","select","check","wait","scroll","submit"].map(a=><option key={a} value={a}>{a}</option>)}
      </select>
      <div style={{display:"flex",flexDirection:"column",gap:4}}>
        {fields.map(key=>(
          <div key={key} style={{display:"flex",gap:6,alignItems:"center"}}>
            <span style={{color:C.faint,fontSize:10,minWidth:58,textAlign:"right",flexShrink:0}}>{key}</span>
            <input value={step[key]??""} onChange={e=>onChange(idx,{...step,[key]:e.target.value})} style={inp}/>
          </div>
        ))}
      </div>
      <button onClick={()=>onDelete(idx)} style={{background:"none",border:`1px solid ${C.border}`,color:C.faint,cursor:"pointer",borderRadius:6,width:28,height:28,display:"flex",alignItems:"center",justifyContent:"center",fontSize:16,flexShrink:0,marginTop:2,transition:"all .15s"}}
        onMouseEnter={e=>{e.currentTarget.style.background=C.dangerBg;e.currentTarget.style.color=C.danger;e.currentTarget.style.borderColor=C.danger}}
        onMouseLeave={e=>{e.currentTarget.style.background="none";e.currentTarget.style.color=C.faint;e.currentTarget.style.borderColor=C.border}}>×</button>
    </div>
  );
}

// ── Scenario card ─────────────────────────────────────────────────────────────
function ScenarioCard({ scenario, idx, filename, onSave, onDelete, historyId }) {
  const [data, setData] = useState(()=>JSON.parse(JSON.stringify(scenario)));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [insertPos, setInsertPos] = useState(1);
  const risk = classifyRisk(data);
  const riskInfo = RISK[risk];

  const upd=(f,v)=>{setData(d=>({...d,[f]:v}));setDirty(true);setSaved(false);};
  const updStep=(si,s)=>{setData(d=>{const st=[...d.steps];st[si]=s;return{...d,steps:st};});setDirty(true);setSaved(false);};
  const delStep=(si)=>{setData(d=>({...d,steps:d.steps.filter((_,i)=>i!==si)}));setDirty(true);setSaved(false);};
  const addStep=()=>{
    setData(d=>{
      const st=[...(d.steps||[])];
      const pos=Math.max(0,Math.min(insertPos-1,st.length));
      st.splice(pos,0,{action:"click",selector:"#new_step"});
      return{...d,steps:st};
    });
    setDirty(true);setSaved(false);
  };
  useEffect(()=>{
    const n=(data.steps||[]).length;
    setInsertPos(p=>Math.max(1,Math.min(p,n+1)));
  },[data.steps?.length]);

  const save=async()=>{
    setSaving(true);
    try{
      const body={...data, _filename: filename, history_id: historyId};
      const r=await fetch(`${API}/scenarios/${idx}`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
      if(!r.ok)throw new Error(await r.text());
      setSaved(true);setDirty(false);onSave(idx,data);
    }
    catch(e){alert("Save failed: "+e.message);}finally{setSaving(false);}
  };

  const handleDeleteScenario=async()=>{
    if(!window.confirm("Supprimer ce scénario ? Cette action est irréversible."))return;
    setDeleting(true);
    try{
      const params=new URLSearchParams();
      params.set("filename",filename);
      if(historyId)params.set("history_id",historyId);
      const r=await fetch(`${API}/scenarios/${idx}?${params.toString()}`,{method:"DELETE"});
      if(!r.ok)throw new Error(await r.text());
      onDelete(idx);
    }catch(e){alert("Delete failed: "+e.message);setDeleting(false);}
  };

  const inp={border:`1px solid ${C.border}`,borderRadius:8,padding:"7px 11px",fontSize:13,width:"100%",background:C.bg,color:C.text,outline:"none",transition:"border-color .15s"};
  const META=["test","type","statut_attendu","campagne","domaine","sous_domaine","periode","expected"];
  const META_MUTATION=["artefact_teste","operateur_mutation"];
  const isMutation = !!data.operateur_mutation && data.operateur_mutation !== "Chemin nominal BPMN";

  const isP=data.type==="P";

  return (
    <div style={{background:C.card,border:`1px solid ${dirty?C.accent:C.border}`,borderRadius:12,overflow:"hidden",transition:"border-color .2s",boxShadow:dirty?`0 0 0 3px ${C.accent}18`:"none"}}>
      <div onClick={()=>setOpen(o=>!o)} style={{display:"flex",alignItems:"center",gap:14,padding:"13px 18px",cursor:"pointer",background:open?C.accentBg:C.card,borderBottom:open?`1px solid ${C.border}`:"none",transition:"background .2s"}}>
        <div style={{width:30,height:30,borderRadius:8,flexShrink:0,background:isP?C.accentBg:C.dangerBg,border:`1px solid ${isP?C.accent+"44":C.danger+"44"}`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:11,fontWeight:700,color:isP?C.accent:C.danger}}>S{idx+1}</div>
        <div style={{flex:1,minWidth:0}}>
          <div style={{fontWeight:600,color:C.text,fontSize:13,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{data.sous_domaine||data.test||`Scenario ${idx+1}`}</div>
          <div style={{color:C.faint,fontSize:11,marginTop:1}}>{filename}.yaml · {data.steps?.length||0} steps</div>
        </div>
        <div style={{display:"flex",alignItems:"center",gap:6,flexShrink:0,flexWrap:"wrap",justifyContent:"flex-end"}}>
          <Badge label={isP?"Positive":"Negative"} color={isP?C.success:C.danger} bg={isP?C.successBg:C.dangerBg}/>
          <Badge label={data.statut_attendu||"—"} color={data.statut_attendu==="SUCCES"?C.success:C.warn} bg={data.statut_attendu==="SUCCES"?C.successBg:C.warnBg}/>
          {isMutation&&<Badge label="Mutation" color={C.info} bg={C.infoBg}/>}
          <span style={{fontSize:13}} title={riskInfo.label}>{riskInfo.dot}</span>
          {dirty&&<Badge label="Unsaved" color={C.warn} bg={C.warnBg}/>}
          {saved&&<Badge label="Saved ✓" color={C.success} bg={C.successBg}/>}
          <button onClick={e=>{e.stopPropagation();handleDeleteScenario();}} disabled={deleting} title="Supprimer ce scénario" style={{background:"none",border:`1px solid ${C.border}`,color:C.faint,cursor:deleting?"default":"pointer",borderRadius:6,width:26,height:26,display:"flex",alignItems:"center",justifyContent:"center",fontSize:13,flexShrink:0,marginLeft:2,transition:"all .15s"}}
            onMouseEnter={e=>{if(!deleting){e.currentTarget.style.background=C.dangerBg;e.currentTarget.style.color=C.danger;e.currentTarget.style.borderColor=C.danger;}}}
            onMouseLeave={e=>{e.currentTarget.style.background="none";e.currentTarget.style.color=C.faint;e.currentTarget.style.borderColor=C.border;}}>
            {deleting?<Spinner size={11} color={C.danger}/>:"🗑"}
          </button>
          <span style={{color:C.faint,fontSize:13,marginLeft:2}}>{open?"▾":"▸"}</span>
        </div>
      </div>

      {open&&(
        <div style={{padding:"18px 18px 22px"}}>
          {/* Risk label */}
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:14,flexWrap:"wrap"}}>
            <div style={{display:"inline-flex",alignItems:"center",gap:6,padding:"4px 10px",borderRadius:99,background:riskInfo.bg,border:`1px solid ${riskInfo.border}`}}>
              <span style={{fontSize:12}}>{riskInfo.dot}</span>
              <span style={{fontSize:11,fontWeight:600,color:riskInfo.color}}>{riskInfo.label}</span>
            </div>
            {/* Mutation info badge */}
            {isMutation&&(
              <div style={{display:"inline-flex",alignItems:"center",gap:6,padding:"4px 10px",borderRadius:99,background:C.infoBg,border:`1px solid ${C.info}44`}}>
                <span style={{fontSize:11}}>🧬</span>
                <span style={{fontSize:11,fontWeight:600,color:C.info}}>
                  Mutation · {data.artefact_teste||"—"} · {data.operateur_mutation||"—"}
                </span>
              </div>
            )}
          </div>

          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(190px,1fr))",gap:10,marginBottom:isMutation?12:20}}>
            {META.map(f=>(
              <div key={f}>
                <label style={{display:"block",fontSize:10,fontWeight:700,letterSpacing:1.2,textTransform:"uppercase",color:C.faint,marginBottom:4}}>{f}</label>
                {f==="expected"?<textarea value={data[f]??""} onChange={e=>upd(f,e.target.value)} rows={2} style={{...inp,resize:"vertical"}} onFocus={e=>e.target.style.borderColor=C.accent} onBlur={e=>e.target.style.borderColor=C.border}/>
                :f==="type"?<select value={data[f]??""} onChange={e=>upd(f,e.target.value)} style={{...inp,cursor:"pointer"}} onFocus={e=>e.target.style.borderColor=C.accent} onBlur={e=>e.target.style.borderColor=C.border}><option value="P">P — Positive</option><option value="NP">NP — Negative</option></select>
                :f==="statut_attendu"?<select value={data[f]??""} onChange={e=>upd(f,e.target.value)} style={{...inp,cursor:"pointer"}} onFocus={e=>e.target.style.borderColor=C.accent} onBlur={e=>e.target.style.borderColor=C.border}><option value="SUCCES">SUCCES</option><option value="ECHEC">ECHEC</option></select>
                :<input value={data[f]??""} onChange={e=>upd(f,e.target.value)} style={inp} onFocus={e=>e.target.style.borderColor=C.accent} onBlur={e=>e.target.style.borderColor=C.border}/>}
              </div>
            ))}
          </div>

          {/* Mutation fields — read-only info block, shown only for mutation scenarios */}
          {isMutation&&(
            <div style={{background:C.infoBg,border:`1px solid ${C.info}33`,borderRadius:10,padding:"12px 14px",marginBottom:20}}>
              <div style={{fontSize:10,fontWeight:700,letterSpacing:1.2,textTransform:"uppercase",color:C.info,marginBottom:10}}>🧬 Mutation info (read-only)</div>
              <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(200px,1fr))",gap:8}}>
                {META_MUTATION.map(f=>(
                  <div key={f}>
                    <label style={{display:"block",fontSize:10,fontWeight:700,letterSpacing:1.2,textTransform:"uppercase",color:C.info,marginBottom:4,opacity:.8}}>{f}</label>
                    <div style={{fontSize:12,color:C.text,background:"#fff",border:`1px solid ${C.info}33`,borderRadius:7,padding:"6px 10px",fontFamily:"'SF Mono','Fira Code',monospace"}}>{data[f]||"—"}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div style={{marginBottom:14}}>
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:8,gap:8,flexWrap:"wrap"}}>
              <span style={{fontSize:11,fontWeight:700,letterSpacing:1.2,textTransform:"uppercase",color:C.faint}}>Steps ({data.steps?.length||0})</span>
              <div style={{display:"flex",alignItems:"center",gap:6}}>
                <span style={{fontSize:11,color:C.muted}}>Position</span>
                <select value={insertPos} onChange={e=>setInsertPos(Number(e.target.value))} style={{border:`1px solid ${C.border}`,borderRadius:6,padding:"4px 7px",fontSize:11,background:C.bg,color:C.text,cursor:"pointer",outline:"none"}}>
                  {Array.from({length:(data.steps?.length||0)+1},(_,i)=>i+1).map(n=>(
                    <option key={n} value={n}>{n>(data.steps?.length||0)?`${n} (fin)`:n}</option>
                  ))}
                </select>
                <button onClick={addStep} style={{background:C.accentBg,border:`1px solid ${C.accent}44`,color:C.accent,borderRadius:7,padding:"4px 12px",fontSize:11,fontWeight:600,cursor:"pointer"}}>+ Add step</button>
              </div>
            </div>
            <div style={{background:C.bg,borderRadius:10,padding:"0 12px",border:`1px solid ${C.border}`}}>
              {(data.steps||[]).map((s,si)=><StepRow key={si} step={s} idx={si} onChange={updStep} onDelete={delStep}/>)}
              {(!data.steps||data.steps.length===0)&&<p style={{color:C.faint,textAlign:"center",padding:"14px 0",fontSize:12,margin:0}}>No steps yet — click "+ Add step"</p>}
            </div>
          </div>

          <div style={{display:"flex",justifyContent:"flex-end",gap:8}}>
            <button onClick={async()=>{
              // Always write the file first (silent PUT), then trigger download
              try{
                const body={...data, _filename: filename, history_id: historyId};
                const r=await fetch(`${API}/scenarios/${idx}`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
                if(!r.ok)throw new Error(await r.text());
                // File now exists on disk — trigger download
                const a=document.createElement("a");
                a.href=`${API}/download/${idx}?filename=${encodeURIComponent(filename)}`;
                a.download=`${filename}.yaml`;
                document.body.appendChild(a); a.click(); document.body.removeChild(a);
              }catch(e){alert("Download failed: "+e.message);}
            }} style={{padding:"7px 14px",borderRadius:8,fontSize:12,fontWeight:500,background:"transparent",border:`1px solid ${C.borderDark}`,color:C.muted,cursor:"pointer",display:"inline-flex",alignItems:"center",gap:5}}>↓ YAML</button>
            <button onClick={save} disabled={!dirty||saving} style={{padding:"7px 18px",borderRadius:8,fontSize:12,fontWeight:600,background:dirty?C.accent:"#E2E8F0",color:dirty?"#fff":C.faint,border:"none",cursor:dirty?"pointer":"default",display:"flex",alignItems:"center",gap:7,transition:"all .2s"}}>
              {saving&&<Spinner size={13} color="#fff"/>}
              {saving?"Saving…":saved?"Saved ✓":"Save changes"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Upload zone ───────────────────────────────────────────────────────────────
function UploadZone({ onFile }) {
  const [drag, setDrag] = useState(false);
  const ref = useRef();
  const drop = useCallback(e=>{e.preventDefault();setDrag(false);if(e.dataTransfer.files[0])onFile(e.dataTransfer.files[0]);},[onFile]);
  return (
    <div onDragOver={e=>{e.preventDefault();setDrag(true)}} onDragLeave={()=>setDrag(false)} onDrop={drop} onClick={()=>ref.current.click()} style={{border:`2px dashed ${drag?C.accent:C.borderDark}`,borderRadius:16,padding:"48px 40px",display:"flex",flexDirection:"column",alignItems:"center",gap:14,cursor:"pointer",background:drag?C.accentBg:C.card,transition:"all .2s",textAlign:"center"}}>
      <input ref={ref} type="file" accept=".pdf,.docx,.txt,.md" style={{display:"none"}} onChange={e=>e.target.files[0]&&onFile(e.target.files[0])}/>
      <div style={{width:48,height:48,borderRadius:14,background:C.accentBg,border:`1px solid ${C.accent}33`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:22}}>📄</div>
      <div>
        <div style={{fontWeight:600,color:C.text,fontSize:14,marginBottom:4}}>Drop your process document here</div>
        <div style={{color:C.muted,fontSize:13}}>PDF, DOCX, TXT or MD</div>
      </div>
      <div style={{padding:"8px 24px",borderRadius:50,background:C.accent,color:"#fff",fontWeight:600,fontSize:13}}>Browse files</div>
    </div>
  );
}

// ── Sidebar history item ──────────────────────────────────────────────────────
function HistoryItem({ item, active, onClick, onDelete }) {
  const [hov, setHov] = useState(false);
  return (
    <div onClick={onClick} onMouseEnter={()=>setHov(true)} onMouseLeave={()=>setHov(false)} style={{display:"flex",alignItems:"center",gap:9,padding:"9px 12px",borderRadius:8,cursor:"pointer",background:active?"#1E3A5F":hov?"#1A2E47":"transparent",transition:"background .15s"}}>
      <div style={{width:30,height:30,borderRadius:7,flexShrink:0,background:"#1A2E47",border:"1px solid #2A4A6F",display:"flex",alignItems:"center",justifyContent:"center",fontSize:12}}>📋</div>
      <div style={{flex:1,minWidth:0}}>
        <div style={{fontSize:12,fontWeight:500,color:"#CBD5E1",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{item.fileName}</div>
        <div style={{fontSize:10,color:"#475569",marginTop:1}}>{item.scenarios.length} scenarios · {new Date(item.date).toLocaleDateString()}</div>
      </div>
      {(hov||active)&&<button onClick={e=>{e.stopPropagation();onDelete();}} style={{background:"none",border:"none",color:"#475569",cursor:"pointer",padding:"2px 5px",borderRadius:4,fontSize:13,flexShrink:0}} onMouseEnter={e=>e.currentTarget.style.color="#F87171"} onMouseLeave={e=>e.currentTarget.style.color="#475569"}>×</button>}
    </div>
  );
}

// ── Main App ──────────────────────────────────────────────────────────────────
export default function App() {
  const [screen, setScreen] = useState("upload");
  const [loadingPhase, setLoadingPhase] = useState(1);
  const [scenarios, setScenarios] = useState([]);
  const [filenames, setFilenames] = useState([]);
  const [error, setError] = useState(null);
  const [fileName, setFileName] = useState("");
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [activeHistoryId, setActiveHistoryId] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [historySearch, setHistorySearch] = useState("");
  const [activeTab, setActiveTab] = useState("scenarios");
  const [artifacts, setArtifacts] = useState([]);

  // ── Load history from MySQL on startup ──────────────────────────────────
  const fetchHistory = async () => {
    setHistoryLoading(true);
    try {
      const r = await fetch(`${API}/history`);
      if (r.ok) setHistory(await r.json());
    } catch(e) { console.warn("Could not load history:", e); }
    finally { setHistoryLoading(false); }
  };

  useEffect(() => { fetchHistory(); }, []);

  const filteredHistory = history.filter(h =>
    h.fileName.toLowerCase().includes(historySearch.toLowerCase())
  );

  const handleFile = async file => {
    setFileName(file.name); setError(null); setScreen("loading"); setLoadingPhase(1);
    const t1=setTimeout(()=>setLoadingPhase(2),1500);
    const t2=setTimeout(()=>setLoadingPhase(3),4000);
    const t3=setTimeout(()=>setLoadingPhase(4),8000);
    try {
      const form=new FormData(); form.append("file",file);
      const r=await fetch(`${API}/generate`,{method:"POST",body:form});
      const d=await r.json();
      [t1,t2,t3].forEach(clearTimeout);
      if(!r.ok) throw new Error(d.error||"Generation failed");
      setLoadingPhase(4);
      await new Promise(res=>setTimeout(res,500));
      setScenarios(d.scenarios); setFilenames(d.filenames);
      setArtifacts(d.artifacts || []);
      setActiveHistoryId(d.history_id||null);
      await fetchHistory(); // reload from DB
      setActiveTab("scenarios"); setScreen("results");
    } catch(e) {
      [t1,t2,t3].forEach(clearTimeout);
      setError(e.message); setScreen("upload");
    }
  };

  const loadFromHistory = item => {
    setScenarios(JSON.parse(JSON.stringify(item.scenarios)));
    setArtifacts([]);  // history doesn't store artifacts — fallback score used
    setFilenames(item.filenames); setFileName(item.fileName);
    setActiveHistoryId(item.id); setActiveTab("scenarios"); setScreen("results");
  };

  const deleteHistory = async id => {
    try {
      await fetch(`${API}/history/${id}`, { method:"DELETE" });
      await fetchHistory();
    } catch(e) { console.warn("Delete failed:", e); }
    if(activeHistoryId===id){ setScreen("upload"); setScenarios([]); setFilenames([]); setActiveHistoryId(null); }
  };

  const handleSave = (idx, updated) => {
    const newSc=[...scenarios]; newSc[idx]=updated; setScenarios(newSc);
  };

  const handleDeleteScenario = (idx) => {
    setScenarios(s=>s.filter((_,i)=>i!==idx));
    setFilenames(f=>f.filter((_,i)=>i!==idx));
  };

  const SW = sidebarOpen ? 240 : 0;

  return (
    <div style={{display:"flex",height:"100vh",width:"100vw",maxWidth:"100vw",overflow:"hidden",position:"relative",background:C.bg,color:C.text,fontFamily:"-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif"}}>
      <style>{`
        *{box-sizing:border-box;margin:0;padding:0}
        html,body,#root{width:100%;height:100%;overflow:hidden}
        input,select,textarea{font-family:inherit}
        select option{background:#fff;color:#0F172A}
        ::-webkit-scrollbar{width:5px;height:5px}
        ::-webkit-scrollbar-track{background:transparent}
        ::-webkit-scrollbar-thumb{background:#CBD5E1;border-radius:10px}
      `}</style>

      {/* ── Sidebar ── */}
      <div style={{width:SW,minWidth:SW,height:"100vh",background:C.sidebar,overflow:"hidden",display:"flex",flexDirection:"column",transition:"width .25s,min-width .25s",flexShrink:0}}>
        {sidebarOpen&&<>
          <div style={{padding:"18px 14px 14px",borderBottom:"1px solid #1E2D40",flexShrink:0}}>
            <div style={{display:"flex",alignItems:"center",gap:9}}>
              <div style={{width:30,height:30,borderRadius:8,background:"linear-gradient(135deg,#2563EB,#0EA5E9)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,fontWeight:800,color:"#fff"}}>QA</div>
              <div>
                <div style={{fontWeight:700,fontSize:13,color:"#E2E8F0"}}>TestCase Validator</div>
                <div style={{fontSize:9,color:"#475569",letterSpacing:.8}}>QA STUDIO</div>
              </div>
            </div>
          </div>

          <div style={{padding:"10px 10px 6px",flexShrink:0}}>
            <button onClick={()=>{setScreen("upload");setScenarios([]);setFilenames([]);setActiveHistoryId(null);}} style={{width:"100%",padding:"8px 12px",borderRadius:9,background:"#1E3A5F",border:"1px solid #2A4A6F",color:"#93C5FD",fontSize:12,fontWeight:600,cursor:"pointer",display:"flex",alignItems:"center",gap:8}}
              onMouseEnter={e=>e.currentTarget.style.background="#243F66"}
              onMouseLeave={e=>e.currentTarget.style.background="#1E3A5F"}>
              <span style={{fontSize:15}}>+</span> New document
            </button>
          </div>

          {/* Search */}
          <div style={{padding:"4px 10px 6px",flexShrink:0}}>
            <div style={{position:"relative"}}>
              <span style={{position:"absolute",left:9,top:"50%",transform:"translateY(-50%)",fontSize:12,color:"#475569",pointerEvents:"none"}}>🔍</span>
              <input
                value={historySearch} onChange={e=>setHistorySearch(e.target.value)}
                placeholder="Search history…"
                style={{width:"100%",padding:"6px 8px 6px 26px",borderRadius:8,border:"1px solid #1E2D40",background:"#0F1B2D",color:"#CBD5E1",fontSize:11,outline:"none"}}
              />
            </div>
          </div>

          <div style={{padding:"2px 10px 4px",flexShrink:0}}>
            <div style={{fontSize:9,fontWeight:700,letterSpacing:1.4,color:"#334155",textTransform:"uppercase",padding:"4px 2px"}}>History</div>
          </div>

          <div style={{flex:1,overflowY:"auto",padding:"0 10px 16px",display:"flex",flexDirection:"column",gap:2}}>
            {historyLoading&&<div style={{color:"#475569",fontSize:11,padding:"8px 2px",display:"flex",alignItems:"center",gap:6}}><Spinner size={12} color="#475569"/> Loading…</div>}
            {!historyLoading&&filteredHistory.length===0&&<div style={{color:"#334155",fontSize:11,padding:"6px 2px"}}>{historySearch?"No results":"No history yet"}</div>}
            {!historyLoading&&filteredHistory.map(item=><HistoryItem key={item.id} item={item} active={activeHistoryId===item.id} onClick={()=>loadFromHistory(item)} onDelete={()=>deleteHistory(item.id)}/>)}
          </div>
        </>}
      </div>

      {/* ── Main panel ── */}
      <div style={{flex:1,display:"flex",flexDirection:"column",minWidth:0,overflow:"hidden"}}>

        {/* Topbar */}
        <div style={{height:52,flexShrink:0,background:C.nav,borderBottom:`1px solid ${C.border}`,display:"flex",alignItems:"center",padding:"0 18px",gap:10}}>
          <button onClick={()=>setSidebarOpen(o=>!o)} style={{background:"none",border:`1px solid ${C.border}`,borderRadius:7,width:30,height:30,cursor:"pointer",color:C.muted,display:"flex",alignItems:"center",justifyContent:"center",fontSize:15,flexShrink:0}}>☰</button>

          {screen==="results"&&(
            <>
              {/* Tabs */}
              <div style={{display:"flex",gap:2,background:C.bg,borderRadius:8,padding:3}}>
                {[["scenarios","Scenarios"],["dashboard","Dashboard"]].map(([t,l])=>(
                  <button key={t} onClick={()=>setActiveTab(t)} style={{padding:"4px 14px",borderRadius:6,border:"none",fontSize:12,fontWeight:500,cursor:"pointer",background:activeTab===t?C.card:C.bg,color:activeTab===t?C.text:C.muted,boxShadow:activeTab===t?`0 1px 3px rgba(0,0,0,.08)`:"none",transition:"all .15s"}}>{l}</button>
                ))}
              </div>
              <div style={{display:"flex",alignItems:"center",gap:8,flex:1,minWidth:0}}>
                <span style={{fontSize:13,fontWeight:500,color:C.muted,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{fileName}</span>
                <Badge label={`${scenarios.length} scenarios`} color={C.accent} bg={C.accentBg}/>
                <Badge label={`${scenarios.filter(s=>s.type==="P").length} pos`} color={C.success} bg={C.successBg}/>
                <Badge label={`${scenarios.filter(s=>s.type==="NP").length} neg`} color={C.danger} bg={C.dangerBg}/>
                <Badge label={`${scenarios.filter(s=>s.operateur_mutation&&s.operateur_mutation!=="Chemin nominal BPMN").length} mutations`} color={C.info} bg={C.infoBg}/>
              </div>
              <a href={`${API}/download-all`} download style={{padding:"6px 14px",borderRadius:8,fontSize:12,fontWeight:600,background:C.accent,color:"#fff",border:"none",textDecoration:"none",display:"inline-flex",alignItems:"center",gap:5,cursor:"pointer",flexShrink:0}}>↓ Download all</a>
            </>
          )}

          {screen!=="results"&&<div style={{flex:1}}/>}
        </div>

        {/* Content */}
        <div style={{flex:1,overflowY:"auto",padding:screen==="results"?"20px 24px":"0",minWidth:0}}>

          {screen==="upload"&&(
            <div style={{maxWidth:520,margin:"50px auto",padding:"0 20px"}}>
              <div style={{marginBottom:24,textAlign:"center"}}>
                <h1 style={{fontSize:24,fontWeight:700,color:C.text,marginBottom:6}}>Generate Test Cases</h1>
                <p style={{color:C.muted,fontSize:13}}>Upload a process document to generate structured, editable QA scenarios</p>
              </div>
              {error&&<div style={{background:C.dangerBg,border:`1px solid ${C.danger}33`,color:C.danger,borderRadius:10,padding:"10px 14px",marginBottom:14,fontSize:13}}>⚠ {error}</div>}
              <UploadZone onFile={handleFile}/>
              {history.length>0&&(
                <div style={{marginTop:24}}>
                  <div style={{fontSize:11,fontWeight:600,color:C.faint,letterSpacing:.8,textTransform:"uppercase",marginBottom:10}}>Recent documents</div>
                  <div style={{display:"flex",flexDirection:"column",gap:6}}>
                    {history.slice(0,4).map(h=>(
                      <div key={h.id} onClick={()=>loadFromHistory(h)} style={{display:"flex",alignItems:"center",gap:10,padding:"10px 14px",background:C.card,border:`1px solid ${C.border}`,borderRadius:10,cursor:"pointer",transition:"border-color .15s"}}
                        onMouseEnter={e=>e.currentTarget.style.borderColor=C.accent}
                        onMouseLeave={e=>e.currentTarget.style.borderColor=C.border}>
                        <span style={{fontSize:16}}>📋</span>
                        <div style={{flex:1}}>
                          <div style={{fontSize:13,fontWeight:500,color:C.text}}>{h.fileName}</div>
                          <div style={{fontSize:11,color:C.faint}}>{h.scenarios.length} scenarios · {new Date(h.date).toLocaleDateString()}</div>
                        </div>
                        <span style={{color:C.faint,fontSize:12}}>→</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {screen==="loading"&&(
            <div style={{display:"flex",height:"100%"}}>
              <LoadingScreen phase={loadingPhase} fileName={fileName}/>
            </div>
          )}

          {screen==="results"&&activeTab==="scenarios"&&(
            <div style={{display:"flex",flexDirection:"column",gap:10}}>
              <QualityScorePanel scenarios={scenarios} artifacts={artifacts}/>

              {scenarios.map((sc,i)=>(
                <ScenarioCard key={`${activeHistoryId}-${filenames[i]||i}`} scenario={sc} idx={i} filename={filenames[i]||`scenario_${i+1}`} onSave={handleSave} onDelete={handleDeleteScenario} historyId={activeHistoryId}/>
              ))}
              <div style={{textAlign:"center",color:C.faint,fontSize:11,paddingTop:6,paddingBottom:16}}>
                Expand any scenario to edit · Changes sync to YAML on save
              </div>
            </div>
          )}

          {screen==="results"&&activeTab==="dashboard"&&(
            <div style={{display:"flex",flexDirection:"column",gap:10}}>
              <Dashboard scenarios={scenarios}/>
              <QualityScorePanel scenarios={scenarios} artifacts={artifacts}/>

            </div>
          )}
        </div>
      </div>
    </div>
  );
}
