// pluggy-sync — copia da Pluggy para as tabelas pluggy_* (espelho, somente leitura para o app).
// Nunca escreve nos dados do app (tabela docs). As chaves da Pluggy ficam nos secrets do Supabase.
// Chamada pelo app logado: POST { force?: boolean }. Sem force, só sincroniza se a última foi há mais de 4 h.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.118.0';

const PLUGGY = 'https://api.pluggy.ai';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });
const dia = (d: Date) => d.toISOString().slice(0, 10);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
    const auth = req.headers.get('Authorization') || '';
    // 1. quem está chamando e de qual casa
    const userClient = createClient(url, anon, { global: { headers: { Authorization: auth } } });
    const { data: u, error: ue } = await userClient.auth.getUser();
    if (ue || !u?.user) return json({ erro: 'login necessário' }, 401);
    const db = createClient(url, service);
    const { data: mem } = await db.from('membros').select('casa_id').eq('user_id', u.user.id).limit(1);
    if (!mem?.length) return json({ erro: 'sem casa' }, 403);
    const casa = mem[0].casa_id;
    const body = await req.json().catch(() => ({}));

    // 2. no máximo a cada 4 horas (a Pluggy atualiza os bancos 1 vez por dia)
    if (!body.force) {
      const { data: ult } = await db.from('pluggy_sync_log').select('terminado_em,status').eq('casa_id', casa).eq('tipo', 'sync')
        .not('status', 'is', null).order('iniciado_em', { ascending: false }).limit(1);
      if (ult?.length && ult[0].terminado_em && Date.now() - new Date(ult[0].terminado_em).getTime() < 4 * 3600e3)
        return json({ pulou: true, ultima: ult[0].terminado_em });
    }

    // 3. trava: só uma sincronização por vez (índice único parcial).
    //    Se o Supabase derrubar a função por tempo, a linha fica com status nulo e a trava nunca seria solta:
    //    uma sincronização aberta há mais de 5 min é dada como abandonada antes de tentar a nova.
    await db.from('pluggy_sync_log').update({ status: 'erro', terminado_em: new Date().toISOString(), erro: 'abandonada (a função foi interrompida por tempo)' })
      .eq('casa_id', casa).eq('tipo', 'sync').is('status', null).lt('iniciado_em', new Date(Date.now() - 5 * 60e3).toISOString());
    const { data: log, error: le } = await db.from('pluggy_sync_log').insert({ casa_id: casa, tipo: 'sync' }).select('id').single();
    if (le) return json({ pulou: true, motivo: 'já está sincronizando' });

    // o Supabase encerra a função perto de 150 s: tudo tem que caber em ~120 s
    const inicio = Date.now(), PRAZO = 120e3;
    let criadas = 0, atualizadas = 0; const erros: string[] = [];
    try {
      // 4. chave temporária da Pluggy (vale 2 h, nunca é guardada)
      const a = await fetch(PLUGGY + '/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: Deno.env.get('PLUGGY_CLIENT_ID'), clientSecret: Deno.env.get('PLUGGY_CLIENT_SECRET') }) });
      if (!a.ok) throw new Error('Pluggy recusou as chaves (' + a.status + ')');
      const { apiKey } = await a.json();
      const P = async (path: string) => { const r = await fetch(PLUGGY + path, { headers: { 'X-API-KEY': apiKey } }); if (!r.ok) throw new Error(path.split('?')[0] + ' ' + r.status); return r.json(); };

      const { data: itens } = await db.from('pluggy_itens').select('item_id,atualizado_em').eq('casa_id', casa);
      // 4b. "Atualizar agora" tocado pela Ana: pede aos bancos uma busca na hora (no máximo 1 vez por hora por banco)
      //     e espera até 50 s a Pluggy terminar (sobra tempo para copiar os dados). Nunca roda sozinho (a Pluggy proíbe atualização em lote agendada).
      const pedidos: Record<string, string> = {};
      if (body.atualizarBancos) {
        for (const { item_id, atualizado_em } of itens || []) {
          if (atualizado_em && Date.now() - new Date(atualizado_em).getTime() < 3600e3) { pedidos[item_id] = 'recente'; continue; }
          const r = await fetch(PLUGGY + '/items/' + item_id, { method: 'PATCH', headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' }, body: '{}' });
          pedidos[item_id] = r.ok ? 'pedido' : 'recusado ' + r.status + ' ' + (await r.text()).slice(0, 160);
        }
        const fim = Date.now() + 50e3;
        while (Date.now() < fim && Object.values(pedidos).includes('pedido')) {
          await new Promise(r => setTimeout(r, 5000));
          for (const id of Object.keys(pedidos).filter(k => pedidos[k] === 'pedido')) {
            const it = await P('/items/' + id).catch(() => null);
            if (it && !['UPDATING', 'CREATING', 'WAITING_USER_INPUT'].includes(it.status)) pedidos[id] = 'ok ' + it.status + (it.executionStatus ? ' ' + it.executionStatus : '');
          }
        }
      }
      for (const { item_id } of itens || []) {
        if (Date.now() - inicio > PRAZO) { erros.push('item ' + item_id.slice(0, 8) + ': ficou para a próxima (tempo)'); continue; }
        try {
          const it = await P('/items/' + item_id);
          await db.from('pluggy_itens').update({ status: it.status, atualizado_em: it.lastUpdatedAt || null }).eq('item_id', item_id);
          const contas = (await P('/accounts?itemId=' + item_id)).results || [];
          for (const c of contas) {
            try {
              // mapeamento (conta_app, ignorar) não é enviado: fica como a Ana deixou
              await db.from('pluggy_contas').upsert({ account_id: c.id, casa_id: casa, item_id, nome: c.name, tipo: c.type, subtipo: c.subtype,
                numero: c.number, saldo: c.balance, saldo_em: it.lastUpdatedAt || new Date().toISOString(),
                limite: c.creditData?.creditLimit ?? null, limite_disponivel: c.creditData?.availableCreditLimit ?? null, bank_data: c.bankData ?? null },
                { onConflict: 'account_id' });
              // transações: 60 dias na primeira vez, depois 15 (cobre atrasos do banco)
              const { count } = await db.from('pluggy_transacoes').select('pluggy_id', { count: 'exact', head: true }).eq('account_id', c.id);
              const de = dia(new Date(Date.now() - (count ? 15 : 60) * 86400e3));
              // /v2/transactions com cursor (o antigo, por página, foi desligado pela Pluggy: 410)
              let q: string | null = `?accountId=${c.id}&dateFrom=${de}`;
              for (let volta = 0; q && volta < 50; volta++) {
                const tr = await P('/v2/transactions' + q);
                const rows = (tr.results || []).map((t: any) => ({
                  pluggy_id: t.id, casa_id: casa, account_id: c.id,
                  data: /T00:00:00(\.000)?Z$/.test(t.date) ? t.date.slice(0, 10)
                    : new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(t.date)),
                  data_utc: t.date, descricao: t.description, valor: t.amount, tipo: t.type, status: t.status,
                  metadata: { categoria: t.category ?? null, cartao: t.creditCardMetadata ?? null, pagamento: t.paymentData ?? null,
                    operacao: t.operationType ?? null, saldo: t.balance ?? null },
                  sincronizado_em: new Date().toISOString(),
                }));
                if (rows.length) {
                  const ids = rows.map((r: any) => r.pluggy_id);
                  const { data: ja } = await db.from('pluggy_transacoes').select('pluggy_id').in('pluggy_id', ids);
                  const n = (ja || []).length; atualizadas += n; criadas += rows.length - n;
                  const { error } = await db.from('pluggy_transacoes').upsert(rows, { onConflict: 'pluggy_id' });
                  if (error) throw new Error('gravar transações: ' + error.message);
                }
                q = tr.next || null;
                if (q && !q.startsWith('?')) q = '?' + q;
              }
            } catch (e) { erros.push(c.name + ' (transações): ' + (e as Error).message); }
            try {
              // faturas do cartão
              if (c.type === 'CREDIT') {
                const bills = (await P('/bills?accountId=' + c.id)).results || [];
                if (bills.length) await db.from('pluggy_faturas').upsert(bills.map((b: any) => ({
                  bill_id: b.id, casa_id: casa, account_id: c.id, vencimento: (b.dueDate || '').slice(0, 10) || null,
                  fechamento: (b.closeDate || b.closingDate || '').slice(0, 10) || null, total: b.totalAmount ?? null,
                  minimo: b.minimumPaymentAmount ?? null, status: b.status ?? null, pagamentos: b.payments ?? [],
                  sincronizado_em: new Date().toISOString() })), { onConflict: 'bill_id' });
              }
            } catch (e) { erros.push(c.name + ': ' + (e as Error).message); }
          }
        } catch (e) { erros.push('item ' + item_id.slice(0, 8) + ': ' + (e as Error).message); }
      }
      await db.from('pluggy_sync_log').update({ terminado_em: new Date().toISOString(), status: erros.length ? 'parcial' : 'ok',
        criadas, atualizadas, erro: [...erros, ...(Object.keys(pedidos).length ? ['pedidos: ' + JSON.stringify(pedidos)] : [])].join(' | ') || null }).eq('id', log.id);
      return json({ ok: true, criadas, atualizadas, erros, pedidos });
    } catch (e) {
      await db.from('pluggy_sync_log').update({ terminado_em: new Date().toISOString(), status: 'erro', erro: (e as Error).message }).eq('id', log.id);
      return json({ erro: (e as Error).message }, 500);
    }
  } catch (e) { return json({ erro: (e as Error).message }, 500); }
});
