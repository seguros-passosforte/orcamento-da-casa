-- 0003_service_role.sql — a função do servidor (pluggy-sync) usa o papel service_role.
-- Como o projeto foi criado sem "conceder acesso automático às tabelas novas", é preciso conceder aqui.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
