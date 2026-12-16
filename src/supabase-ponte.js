window.ocCaixinhas = c => ((c && c.bank_data || {}).reservedBalances || []).filter(r => !/corretora/i.test(r.name || '')).reduce((x, r) => x + (Number(((r.availableAmounts || [])[0] || {}).amount) || 0), 0);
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
  window.ocCfg = () => col('config').get('geral') || {};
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
  bancos();
  return criaDb(data[0].casa_id);
};

/* ---------- Bancos (Pluggy): espelho somente leitura ---------- */
const brl = v => (v == null ? '—' : Number(v).toLocaleString('pt-BR', { style:'currency', currency:'BRL' }));
const quando = d => { if (!d) return '—'; const x = new Date(d); return x.toLocaleDateString('pt-BR', { day:'2-digit', month:'2-digit' }) + ' ' + x.toLocaleTimeString('pt-BR', { hour:'2-digit', minute:'2-digit' }); };
async function bancos(){
  const nav = document.querySelector('nav.tabs'); if (!nav || document.getElementById('ocBancos')) return;
  const box = document.createElement('details'); box.id = 'ocBancos';
  box.style.cssText = 'background:var(--sheet);border:1px solid var(--line);border-radius:var(--r);padding:10px 14px';
  nav.parentNode.insertBefore(box, nav);
  let aberto = false; try { aberto = localStorage.getItem('oc-bancos') === '1'; } catch(e){}
  box.open = aberto; box.addEventListener('toggle', () => { try { localStorage.setItem('oc-bancos', box.open ? '1' : '0'); } catch(e){} });
  let status = '';
  const desenha = async () => {
    const [{ data:itens }, { data:contas }] = await Promise.all([
      sb.from('pluggy_itens').select('item_id,banco,titular,status,atualizado_em'),
      sb.from('pluggy_contas').select('account_id,item_id,nome,tipo,subtipo,numero,saldo,ignorar,conta_app,bank_data')]);
    const fat = await proximasFaturas((contas || []).filter(c => c.tipo === 'CREDIT' && !c.ignorar));
    const its = itens || [], cs = (contas || []).filter(c => !c.ignorar);
    const ult = its.map(i => i.atualizado_em).filter(Boolean).sort().pop();
    /* total das próximas faturas de todos os cartões (a mesma que aparece em cada cartão) */
    const totFat = Math.round(Object.values(fat).reduce((a, f) => a + Number(f.valor || 0), 0) * 100) / 100;
    /* caixinhas da casa contam no saldo da conta (Ana, 11/12/2026: caixinha "Casa" do Mercado Pago). A Corretora fica de fora: é dinheiro da Passos Forte */
    const cxa = window.ocCaixinhas, saldoC = c => Math.round((Number(c.saldo || 0) + (c.tipo === 'BANK' ? cxa(c) : 0)) * 100) / 100;
    const caixa = cs.filter(c => c.tipo === 'BANK').reduce((a, c) => a + saldoC(c), 0);
    /* para a conciliação do app: até quando o banco mandou dados e o saldo de cada conta ligada */
    { const ate = its.map(i => i.atualizado_em).filter(Boolean).sort()[0];
      const ant = window.ocBancoInfo || {};
      window.ocBancoInfo = { movDepois: ant.movDepois, ate: ate ? new Intl.DateTimeFormat('en-CA', { timeZone:'America/Sao_Paulo' }).format(new Date(ate)) : null, quando: ate,
        saldos: Object.fromEntries(cs.filter(c => c.tipo === 'BANK' && c.conta_app).map(c => [c.conta_app, saldoC(c)])) }; }
    const linhas = its.map(i => {
      const cc = cs.filter(c => c.item_id === i.item_id);
      return '<div style="padding:6px 0;border-top:1px solid var(--rule)"><b>' + i.banco + ' ' + (i.titular || '') + '</b>' +
        (i.status && i.status !== 'UPDATED' ? ' <small class="neg">(' + i.status + ')</small>' : '') +
        cc.map(c => '<div style="display:flex;justify-content:space-between;gap:10px;font-size:.9rem"><span class="muted">' +
          (c.tipo === 'CREDIT' ? 'Cartão ' : (c.subtipo === 'SAVINGS_ACCOUNT' ? 'Poupança ' : 'Conta ')) + (c.numero ? '…' + String(c.numero).slice(-4) : '') +
          '</span>' + (c.tipo === 'CREDIT'
            ? (fat[c.account_id] ? '<span class="num neg" title="' + (fat[c.account_id].fechada ? 'fatura fechada' : 'fatura aberta, até agora') + '">' + brl(fat[c.account_id].valor) + ' <small class="muted">vence ' + fat[c.account_id].vence.slice(8) + '/' + fat[c.account_id].vence.slice(5, 7) + (fat[c.account_id].fechada ? '' : ', aberta') + '</small></span>' : '<span class="hint">—</span>')
            : '<span class="num ' + (saldoC(c) >= 0 ? 'pos' : 'neg') + '">' + brl(saldoC(c)) + (cxa(c) ? ' <small class="muted">com caixinha ' + brl(cxa(c)) + '</small>' : '') + '</span>') + '</div>').join('') + '</div>';
    }).join('');
    box.innerHTML = '<summary style="cursor:pointer;display:flex;justify-content:space-between;gap:10px;align-items:baseline"><b>Bancos</b>' +
      /* cada rótulo junto do seu valor, um por linha (Ana, 15/12/2026: "faturas" ficava longe do total no celular) */
      '<span class="hint" style="display:grid;grid-template-columns:auto auto;column-gap:8px;row-gap:2px;justify-items:end;align-items:baseline;text-align:right">' +
        '<span>contas</span><span class="num ' + (caixa >= 0 ? 'pos' : 'neg') + '">' + brl(caixa) + '</span>' +
        '<span>faturas</span><span class="num neg">' + brl(totFat) + '</span>' +
        '<span style="grid-column:1 / -1">' + quando(ult) + '</span></span></summary>' +
      (linhas || '<p class="hint">Nenhum banco conectado.</p>') +
      '<p class="hint" style="margin-top:6px">Os bancos mandam os dados 1 vez por dia, por volta das 16h45 (última: ' + quando(ult) + '). O que você gastou depois disso aparece na próxima. ' + status + '</p>';
    box.open = aberto || box.open;
    /* sem botão: o Meu Pluggy não deixa pedir atualização ao banco (MEU_PLUGGY_ITEM_UPDATE_NOT_ALLOWED); o app busca ao abrir */
  };
  /* próxima fatura de cada cartão: a fechada que ainda vai vencer; senão a aberta (compras desde o último fechamento) */
  const proximasFaturas = async cards => {
    const out = {}, hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
    const cfgCards = (window.ocCfg && window.ocCfg().cartoes) || [];
    for (const c of cards) {
      const { data:fs } = await sb.from('pluggy_faturas').select('vencimento,total').eq('account_id', c.account_id).gte('vencimento', hoje).order('vencimento').limit(1);
      if (fs && fs.length && fs[0].total != null) { out[c.account_id] = { valor:Number(fs[0].total), vence:fs[0].vencimento, fechada:true }; continue; }
      const cc = cfgCards.find(k => 'cartao:' + k.id === c.conta_app);
      /* fatura informada pela Ana (o banco ainda não mandou a fechada pela Pluggy) */
      const man = Object.entries((window.ocCfg && window.ocCfg().faturasManuais) || {}).filter(([k]) => cc && k.startsWith(cc.id + '|') && k.slice(cc.id.length + 1) >= hoje).sort()[0];
      if (man) { out[c.account_id] = { valor:Number(man[1]), vence:man[0].slice(cc.id.length + 1), fechada:true }; continue; }
      if (!cc || !cc.fecha) continue;
      const ym = (y, m) => { const d = new Date(Date.UTC(y, m, 1)); return [d.getUTCFullYear(), d.getUTCMonth()]; };
      const diaDe = (y, m, dd) => { const ult = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); return new Date(Date.UTC(y, m, Math.min(dd, ult))).toISOString().slice(0, 10); };
      const [hy, hm] = hoje.split('-').map(Number);
      let [fy, fm] = ym(hy, hm - 1); let fecha = diaDe(fy, fm, cc.fecha); if (fecha < hoje) { [fy, fm] = ym(fy, fm + 1); fecha = diaDe(fy, fm, cc.fecha); }
      const [py, pm] = ym(fy, fm - 1), antes = diaDe(py, pm, cc.fecha);
      const [vy, vm] = cc.vence > cc.fecha ? [fy, fm] : ym(fy, fm + 1), vence = diaDe(vy, vm, cc.vence || 1);
      const { data:ts } = await sb.from('pluggy_transacoes').select('valor,tipo,metadata,descricao').eq('account_id', c.account_id).gt('data', antes).lte('data', fecha);
      /* no cartão a Pluggy manda compra positiva e crédito/estorno negativo. O pagamento da fatura anterior não é compra:
         fica de fora (15/12/2026: os pagamentos de 07/12 estavam sendo somados e a fatura da Noemi aparecia com R$ 2.344,80) */
      const ehPagamento = t => (t.metadata && t.metadata.operacao === 'PAGAMENTO_FATURA') || /pagamento (de fatura|recebido|efetuado)|pagto|pgto|d[eé]bito autom/i.test(t.descricao || '');
      const v = (ts || []).filter(t => !(t.metadata && t.metadata.cartao && t.metadata.cartao.billId) && !ehPagamento(t)).reduce((a, t) => a + Number(t.valor), 0);
      out[c.account_id] = { valor:Math.round(v * 100) / 100, vence, fechada:false };
    }
    return out;
  };
  const sincroniza = async (force, bancos) => {
    status = bancos ? 'Pedindo aos bancos os dados de agora (pode levar até 2 minutos)…' : 'Buscando na Pluggy…'; await desenha().catch(() => {});
    const { data, error } = await sb.functions.invoke('pluggy-sync', { body:{ force:!!force, atualizarBancos:!!bancos } });
    if (data && data.pedidos) console.log('pluggy pedidos', data.pedidos);
    status = error ? 'Não foi possível buscar agora.' : data && data.pulou ? '' : data && data.erros && data.erros.length ? 'Atualizado, com avisos.' : 'Atualizado.';
    await desenha().catch(() => {});
    await concilia().catch(e => console.error(e));
    aplicaSaldos().catch(() => {});
  };
  /* baixa automática, conciliação e faturas reais (a lógica fica no app: window.ocPluggyAplicar) */
  const concilia = async () => {
    for (let i = 0; i < 20 && !(window.ocPluggyAplicar && window.ocCfg && window.ocCfg().cartoes); i++) await new Promise(r => setTimeout(r, 1000));
    if (!window.ocPluggyAplicar) return;
    const [{ data:trans }, { data:contas }, { data:faturas }, { data:vincs }, { data:cartaoTx }] = await Promise.all([
      sb.from('pluggy_transacoes').select('pluggy_id,account_id,data,descricao,valor,tipo,status,metadata,vinculo,situacao').gte('data', '2026-12-01').or('situacao.is.null,situacao.eq.ignorada').limit(3000),
      sb.from('pluggy_contas').select('account_id,tipo,conta_app,ignorar'),
      sb.from('pluggy_faturas').select('account_id,vencimento,total,bill_id'),
    sb.from('pluggy_transacoes').select('vinculo').gte('data', '2026-11-01').not('vinculo', 'is', null).limit(5000),
    /* compras do cartão com a fatura a que pertencem (billId), para conferir cada fatura fechada item a item */
    sb.from('pluggy_transacoes').select('pluggy_id,account_id,data,descricao,valor,situacao,vinculo,metadata').gte('data', '2026-09-15').limit(5000)]);
    for (let i = 0; i < 20; i++) { const r = await window.ocPluggyAplicar({ trans:trans || [], contas:contas || [], faturas:faturas || [], vinculados:(vincs || []).map(x => x.vinculo), cartaoTx:cartaoTx || [] }); if (r !== false) break; await new Promise(r => setTimeout(r, 1000)); }
  };
  /* regra aprovada pela Ana em 02/12/2026: o saldo de partida passa a vir da Pluggy (contas ligadas; Itaú segue manual).
     O que estava previsto sem baixa até a data aparece para ela decidir (pagar ou adiar); nada é apagado */
  const aplicaSaldos = async () => {
    if (!window.ocSaldosPluggy) return;
    const [{ data:itens }, { data:contas }] = await Promise.all([
      sb.from('pluggy_itens').select('item_id,status,atualizado_em'),
      sb.from('pluggy_contas').select('item_id,tipo,saldo,conta_app,ignorar,bank_data')]);
    const ligadas = (contas || []).filter(c => c.tipo === 'BANK' && c.conta_app && !c.ignorar);
    if (!ligadas.length) return;
    const its = (itens || []).filter(i => ligadas.some(c => c.item_id === i.item_id));
    if (its.some(i => i.status !== 'UPDATED' || !i.atualizado_em)) return;
    const quando = its.map(i => i.atualizado_em).sort()[0];
    const d = new Intl.DateTimeFormat('en-CA', { timeZone:'America/Sao_Paulo' }).format(new Date(quando));
    const caixinhas = window.ocCaixinhas;
    const vals = {}; for (const c of ligadas) vals[c.conta_app] = Math.round(((vals[c.conta_app] || 0) + Number(c.saldo || 0) + caixinhas(c)) * 100) / 100;
    window.ocPluggyContas = vals;
    /* conferência de dia inteiro (pedido da Ana, 07/12/2026): saldo dos bancos no fim do dia anterior =
       saldo de agora menos o que já entrou/saiu hoje nas contas ligadas */
    try { const { data:hoje } = await sb.from('pluggy_transacoes').select('account_id,valor,status,descricao').gte('data', d);
      const ids = new Set(ligadas.map(c => c.account_id).filter(Boolean));
      const { data:acs } = await sb.from('pluggy_contas').select('account_id,tipo,conta_app,ignorar');
      const okIds = new Set((acs || []).filter(c => c.tipo === 'BANK' && c.conta_app && !c.ignorar).map(c => c.account_id));
      /* guardar ou tirar da caixinha da casa não muda o saldo, porque a caixinha já está somada; só a Corretora fica de fora
         (16/12/2026: R$ 1.000 para a caixinha "Casa" apareciam como diferença na conciliação) */
      const caixinhaCasa = t => /dinheiro (reservado|retirado)|caixinha|cofrinho/i.test(t.descricao || '') && !/corretora/i.test(t.descricao || '');
      const mov = (hoje || []).filter(t => okIds.has(t.account_id) && t.status !== 'PENDING' && !caixinhaCasa(t)).reduce((x, t) => x + Number(t.valor || 0), 0);
      window.ocBancoInfo = { ...(window.ocBancoInfo || {}), ate:d, movDepois:Math.round(mov * 100) / 100, saldos:vals };
      if (window.ocRenderConcil) window.ocRenderConcil(); } catch (e) {}
    let tentativas = 0; const vai = () => { if (window.ocSaldosPluggy(vals, d, quando ? new Date(quando).toLocaleString('pt-BR', { timeZone:'America/Sao_Paulo', day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' }) : d) === false && ++tentativas < 10) setTimeout(vai, 1500); };
    vai();
  };
  await desenha().catch(() => {});
  sincroniza(false);
}
window.ocSair = async () => { await sb.auth.signOut(); location.reload(); };
})();
