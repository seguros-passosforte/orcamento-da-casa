-- Desfaz 0001_estrutura.sql (apaga TODAS as tabelas do app; só usar antes de migrar os dados)
drop table if exists public.pluggy_sync_log, public.pluggy_faturas, public.pluggy_transacoes,
  public.pluggy_contas, public.pluggy_itens, public.docs_historico, public.docs, public.membros, public.casas cascade;
drop function if exists public.docs_registra(), public.docs_versao(), public.eh_membro(uuid);
