/* Ponte Supabase: login, trava com Face ID e o mesmo "db" que o app usava no Claude
   (db.collection(c).doc(id).set / delete / onSnapshot e db.doc('c/id')). */
(() => {
const SB_URL = 'https://bdwtchhmpuaxcdiyvqsa.supabase.co';
const SB_KEY = 'sb_publishable_4yyfQ4V4jpuvUloIErx0VQ_Qk0MA6VU'; /* chave pública: o acesso é protegido pelas regras (RLS) */
const sb = window.supabase.createClient(SB_URL, SB_KEY, { auth:{ persistSession:true, autoRefreshToken:true, storageKey:'oc-auth' } });
window.ocSupabase = sb;
const $ = s => document.querySelector(s);
const ls = { get:k => { try { return localStorage.getItem(k); } catch(e){ return null; } }, set:(k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch(e){} } };

/* ---------- Face ID (WebAuthn, autenticador do aparelho) ---------- */
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const rand = () => crypto.getRandomValues(new Uint8Array(32));
async function faceIdDisponivel(){ try { return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch(e){ return false; } }
async function faceIdAtivar(user){
  const c = await navigator.credentials.create({ publicKey:{ challenge:rand(), rp:{ name:'Orçamento da Casa', id:location.hostname },
    user:{ id:new TextEncoder().encode(user.id), name:user.email, displayName:user.email },
    pubKeyCredParams:[{ type:'public-key', alg:-7 }, { type:'public-key', alg:-257 }],
    authenticatorSelection:{ authenticatorAttachment:'platform', userVerification:'required', residentKey:'preferred' }, timeout:60000 } });
  ls.set('oc-fid', b64u(c.rawId)); ls.set('oc-fid-nao', null);
}
async function faceIdConferir(){
  await navigator.credentials.get({ publicKey:{ challenge:rand(), rpId:location.hostname, allowCredentials:[{ type:'public-key', id:unb64u(ls.get('oc-fid')) }], userVerification:'required', timeout:60000 } });
}
window.ocFaceId = { ligado:() => !!ls.get('oc-fid'), desligar:() => ls.set('oc-fid', null) };

/* ---------- tela de entrada ---------- */
function gate(modo, msg){
  const g = $('#gate'); g.hidden = false; $('#gMsg').textContent = msg || '';
  for (const v of ['gLogin', 'gLock', 'gFid', 'gWait']) $('#' + v).hidden = v !== modo;
}
const fechaGate = () => { $('#gate').hidden = true; };

function esperaLogin(){
  return new Promise(res => {
    gate('gLogin');
    let criar = false;
    const modoTxt = () => { $('#gTit').textContent = criar ? 'Criar acesso' : 'Entrar'; $('#gGo').textContent = criar ? 'Criar acesso' : 'Entrar';
      $('#gPass').autocomplete = criar ? 'new-password' : 'current-password'; $('#gTroca').textContent = criar ? 'Já tenho acesso' : 'Primeiro acesso? Criar'; };
    modoTxt();
    $('#gTroca').onclick = () => { criar = !criar; modoTxt(); $('#gMsg').textContent = ''; };
    $('#gEsq').onclick = async () => { const em = $('#gEmail').value.trim(); if (!em) { $('#gMsg').textContent = 'Digite o e-mail primeiro.'; return; }
      const { error } = await sb.auth.resetPasswordForEmail(em, { redirectTo:location.origin + location.pathname });
      $('#gMsg').textContent = error ? 'Não foi possível enviar: ' + error.message : 'Enviamos um link para trocar a senha no seu e-mail.'; };
    $('#gLoginF').onsubmit = async ev => {
      ev.preventDefault(); const email = $('#gEmail').value.trim(), password = $('#gPass').value;
      $('#gGo').disabled = true; $('#gMsg').textContent = '';
      try {
        if (criar) { const { data, error } = await sb.auth.signUp({ email, password, options:{ emailRedirectTo:location.origin + location.pathname } }); if (error) throw error;
          if (!data.session) { $('#gMsg').textContent = 'Acesso criado. Confirme pelo link que chegou no seu e-mail e depois entre aqui.'; criar = false; modoTxt(); return; }
          res(data.session); }
        else { const { data, error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw error; res(data.session); }
      } catch (e) { $('#gMsg').textContent = /invalid login/i.test(e.message) ? 'E-mail ou senha incorretos.' : /not confirmed/i.test(e.message) ? 'Confirme o e-mail pelo link que enviamos antes de entrar.' : e.message; }
      finally { $('#gGo').disabled = false; }
    };
  });
}
function esperaFaceId(){
  return new Promise(res => {
    gate('gLock');
    const tenta = async () => { try { await faceIdConferir(); res(true); } catch(e){ $('#gMsg').textContent = 'Não foi possível confirmar. Toque para tentar de novo.'; } };
    $('#gLockGo').onclick = tenta;
    $('#gLockSair').onclick = async () => { ls.set('oc-fid', null); await sb.auth.signOut(); location.reload(); };
    tenta();
  });
}
function ofereceFaceId(user){
  return new Promise(res => {
    gate('gFid');
    $('#gFidSim').onclick = async () => { try { await faceIdAtivar(user); } catch(e){ $('#gMsg').textContent = 'Não foi possível ativar agora.'; } res(); };
    $('#gFidNao').onclick = () => { ls.set('oc-fid-nao', '1'); res(); };
  });
}

/* ---------- dados ---------- */
function criaDb(casa){
  const cache = new Map(), subs = new Map(), carregado = new Map();
  const col = c => { if (!cache.has(c)) cache.set(c, new Map()); return cache.get(c); };
  const snapCol = c => ({ docs:[...col(c).entries()].map(([id, d]) => ({ id, exists:true, data:() => d })) });
  const snapDoc = (c, id) => { const d = col(c).get(id); return { id, exists:!!d, data:() => d || {} }; };
  const avisa = c => (subs.get(c) || []).forEach(s => { try { s.cb(s.id ? snapDoc(c, s.id) : snapCol(c)); } catch(e){ console.error(e); } });
  const erro = e => { const x = new Error(e.message || String(e)); x.code = /jwt|auth/i.test(e.message || '') ? 'revoked' : /fetch|network/i.test(e.message || '') ? 'unavailable' : 'invalid_argument'; return x; };
  async function carrega(c){
    if (!carregado.has(c)) carregado.set(c, (async () => {
      const m = col(c); let de = 0;
      for (;;) { const { data, error } = await sb.from('docs').select('id,dados').eq('casa_id', casa).eq('colecao', c).range(de, de + 999); if (error) throw erro(error);
        for (const r of data) m.set(r.id, r.dados); if (data.length < 1000) break; de += 1000; }
    })());
    return carregado.get(c);
  }
  async function grava(c, id, obj){
    const dados = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(obj || {}).filter(([k]) => k !== 'id'))));
    const { error } = await sb.from('docs').upsert({ casa_id:casa, colecao:c, id, dados }, { onConflict:'casa_id,colecao,id' }); if (error) throw erro(error);
    col(c).set(id, dados); avisa(c);
  }
  async function apaga(c, id){
    const { error } = await sb.from('docs').delete().eq('casa_id', casa).eq('colecao', c).eq('id', id); if (error) throw erro(error);
    col(c).delete(id); avisa(c);
  }
  function inscreve(c, id, cb, onErr){
    const lst = subs.get(c) || []; const s = { id, cb }; lst.push(s); subs.set(c, lst);
    carrega(c).then(() => cb(id ? snapDoc(c, id) : snapCol(c))).catch(e => onErr && onErr(e));
    return () => subs.set(c, (subs.get(c) || []).filter(x => x !== s));
  }
  /* outro aparelho alterou: atualiza na hora */
  sb.channel('docs-' + casa).on('postgres_changes', { event:'*', schema:'public', table:'docs', filter:'casa_id=eq.' + casa }, p => {
    const r = p.new && p.new.colecao ? p.new : p.old; if (!r || !r.colecao) return;
    if (p.eventType === 'DELETE') col(r.colecao).delete(r.id); else col(r.colecao).set(r.id, p.new.dados);
    avisa(r.colecao);
  }).subscribe();
  const docRef = (c, id) => ({ set:o => grava(c, id, o), delete:() => apaga(c, id), onSnapshot:(cb, e) => inscreve(c, id, cb, e) });
  return { collection:c => ({ doc:id => docRef(c, id), onSnapshot:(cb, e) => inscreve(c, null, cb, e) }), doc:p => { const [c, id] = p.split('/'); return docRef(c, id); } };
}

/* ---------- abrir: login → Face ID → casa ---------- */
window.ocAbrir = async function(){
  let { data:{ session } } = await sb.auth.getSession();
  if (!session) session = await esperaLogin();
  else if (ls.get('oc-fid')) await esperaFaceId();
  if (!ls.get('oc-fid') && !ls.get('oc-fid-nao') && await faceIdDisponivel()) await ofereceFaceId(session.user);
  gate('gWait', 'Abrindo seus dados…');
  const { data, error } = await sb.from('membros').select('casa_id').limit(1);
  if (error || !data || !data.length) { gate('gWait', 'Seu acesso foi criado, mas ainda não está ligado à casa. Avise o Claude para liberar.'); return null; }
  fechaGate();
  /* trava de novo quando o app volta depois de 5 minutos fechado */
  let saiu = 0;
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) { saiu = Date.now(); return; }
    if (ls.get('oc-fid') && saiu && Date.now() - saiu > 5 * 60 * 1000) { await esperaFaceId(); fechaGate(); }
  });
  return criaDb(data[0].casa_id);
};
window.ocSair = async () => { await sb.auth.signOut(); location.reload(); };
})();
