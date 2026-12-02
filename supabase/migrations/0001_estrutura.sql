-- 0001_estrutura.sql — Orçamento da Casa no Supabase
-- Desfazer: 0001_estrutura.rollback.sql
-- Ideia: os dados ficam como "documentos" (o mesmo formato do app atual: recorrentes, pontuais,
-- pagos, lancamentos, config, estoque, notas, dividas...). Assim as regras do app (motor de caixa,
-- pendências, competência, travas) passam sem reescrita. A Pluggy tem tabelas próprias, só de leitura.

create extension if not exists pgcrypto;

-- 1. Casa e quem pode acessar ------------------------------------------------
create table public.casas (
  id uuid primary key default gen_random_uuid(),
  nome text not null default 'Casa',
  criado_em timestamptz not null default now()
);

create table public.membros (
  casa_id uuid not null references public.casas(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  papel text not null default 'membro' check (papel in ('dono','membro')),
  criado_em timestamptz not null default now(),
  primary key (casa_id, user_id)
);

-- é membro da casa? (usada pelas regras de acesso)
create or replace function public.eh_membro(c uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.membros m where m.casa_id = c and m.user_id = auth.uid());
$$;

-- 2. Documentos do app -------------------------------------------------------
create table public.docs (
  casa_id uuid not null references public.casas(id) on delete cascade,
  colecao text not null,                -- recorrentes, pontuais, pagos, lancamentos, config...
  id text not null,                     -- o mesmo id do app atual
  dados jsonb not null default '{}'::jsonb,
  versao integer not null default 1,    -- trava contra gravação por cima (o app grava "se a versão ainda for X")
  atualizado_em timestamptz not null default now(),
  atualizado_por uuid default auth.uid(),
  primary key (casa_id, colecao, id)
);
create index docs_colecao_idx on public.docs (casa_id, colecao);

create or replace function public.docs_versao() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    new.versao := old.versao + 1;
  end if;
  new.atualizado_em := now();
  new.atualizado_por := auth.uid();
  return new;
end $$;
create trigger docs_versao before insert or update on public.docs
  for each row execute function public.docs_versao();

-- 3. Histórico: toda alteração e exclusão fica guardada (nada se perde) -----------
create table public.docs_historico (
  id bigserial primary key,
  casa_id uuid not null,
  colecao text not null,
  doc_id text not null,
  op text not null,                     -- INSERT / UPDATE / DELETE
  antes jsonb,
  depois jsonb,
  em timestamptz not null default now(),
  por uuid
);
create index docs_historico_doc_idx on public.docs_historico (casa_id, colecao, doc_id, em desc);

create or replace function public.docs_registra() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.docs_historico (casa_id, colecao, doc_id, op, antes, depois, por)
  values (coalesce(new.casa_id, old.casa_id), coalesce(new.colecao, old.colecao), coalesce(new.id, old.id), tg_op,
          case when tg_op in ('UPDATE','DELETE') then old.dados end,
          case when tg_op in ('INSERT','UPDATE') then new.dados end,
          auth.uid());
  return coalesce(new, old);
end $$;
create trigger docs_registra after insert or update or delete on public.docs
  for each row execute function public.docs_registra();

-- 4. Espelho da Pluggy (somente leitura para o app; quem grava é a função do servidor) --
create table public.pluggy_itens (
  item_id text primary key,
  casa_id uuid not null references public.casas(id) on delete cascade,
  banco text not null,
  titular text,                         -- Ana / Noemi
  status text,
  atualizado_em timestamptz
);

create table public.pluggy_contas (
  account_id text primary key,
  casa_id uuid not null references public.casas(id) on delete cascade,
  item_id text not null references public.pluggy_itens(item_id) on delete cascade,
  nome text not null,
  tipo text,                            -- BANK / CREDIT
  subtipo text,
  numero text,
  saldo numeric,
  saldo_em timestamptz,
  limite numeric,
  limite_disponivel numeric,
  conta_app text,                       -- qual conta/cartão do app ela é (mapeamento feito no app)
  ignorar boolean not null default false,
  bank_data jsonb
);

create table public.pluggy_transacoes (
  pluggy_id text primary key,
  casa_id uuid not null references public.casas(id) on delete cascade,
  account_id text not null references public.pluggy_contas(account_id) on delete cascade,
  data date not null,
  data_utc timestamptz,
  descricao text,
  valor numeric not null,               -- como veio da Pluggy, sem mexer no sinal
  tipo text,                            -- DEBIT / CREDIT
  status text,
  metadata jsonb not null default '{}'::jsonb,
  sincronizado_em timestamptz not null default now(),
  vinculo text,                         -- lançamento do app que corresponde a esta transação
  situacao text                         -- nova / conciliada / importada / ignorada
);
create index pluggy_transacoes_conta_data_idx on public.pluggy_transacoes (account_id, data desc);

create table public.pluggy_faturas (
  bill_id text primary key,
  casa_id uuid not null references public.casas(id) on delete cascade,
  account_id text not null references public.pluggy_contas(account_id) on delete cascade,
  vencimento date,
  fechamento date,
  total numeric,
  minimo numeric,
  status text,
  pagamentos jsonb not null default '[]'::jsonb,
  sincronizado_em timestamptz not null default now()
);

create table public.pluggy_sync_log (
  id bigserial primary key,
  casa_id uuid not null references public.casas(id) on delete cascade,
  tipo text not null default 'sync',
  iniciado_em timestamptz not null default now(),
  terminado_em timestamptz,
  status text,                          -- null = rodando; ok / parcial / erro
  criadas integer not null default 0,
  atualizadas integer not null default 0,
  erro text
);
-- só uma sincronização por vez
create unique index pluggy_sync_um_por_vez on public.pluggy_sync_log (casa_id, tipo) where status is null;

-- 5. Regras de acesso (RLS): só membros da casa, logados, enxergam os dados ---------
alter table public.casas enable row level security;
alter table public.membros enable row level security;
alter table public.docs enable row level security;
alter table public.docs_historico enable row level security;
alter table public.pluggy_itens enable row level security;
alter table public.pluggy_contas enable row level security;
alter table public.pluggy_transacoes enable row level security;
alter table public.pluggy_faturas enable row level security;
alter table public.pluggy_sync_log enable row level security;

create policy casas_ler on public.casas for select to authenticated using (public.eh_membro(id));
create policy membros_ler on public.membros for select to authenticated using (public.eh_membro(casa_id));

create policy docs_ler on public.docs for select to authenticated using (public.eh_membro(casa_id));
create policy docs_criar on public.docs for insert to authenticated with check (public.eh_membro(casa_id));
create policy docs_alterar on public.docs for update to authenticated using (public.eh_membro(casa_id)) with check (public.eh_membro(casa_id));
create policy docs_excluir on public.docs for delete to authenticated using (public.eh_membro(casa_id));

create policy historico_ler on public.docs_historico for select to authenticated using (public.eh_membro(casa_id));

create policy pitens_ler on public.pluggy_itens for select to authenticated using (public.eh_membro(casa_id));
create policy pcontas_ler on public.pluggy_contas for select to authenticated using (public.eh_membro(casa_id));
create policy pcontas_mapear on public.pluggy_contas for update to authenticated using (public.eh_membro(casa_id)) with check (public.eh_membro(casa_id));
create policy ptrans_ler on public.pluggy_transacoes for select to authenticated using (public.eh_membro(casa_id));
create policy ptrans_vincular on public.pluggy_transacoes for update to authenticated using (public.eh_membro(casa_id)) with check (public.eh_membro(casa_id));
create policy pfat_ler on public.pluggy_faturas for select to authenticated using (public.eh_membro(casa_id));
create policy plog_ler on public.pluggy_sync_log for select to authenticated using (public.eh_membro(casa_id));

-- o app só pode mudar o mapeamento e o vínculo, não os dados do banco
revoke all on all tables in schema public from anon, authenticated;
grant select on public.casas, public.membros, public.docs_historico, public.pluggy_itens, public.pluggy_faturas, public.pluggy_sync_log to authenticated;
grant select, insert, update, delete on public.docs to authenticated;
grant select on public.pluggy_contas, public.pluggy_transacoes to authenticated;
grant update (conta_app, ignorar) on public.pluggy_contas to authenticated;
grant update (vinculo, situacao) on public.pluggy_transacoes to authenticated;
