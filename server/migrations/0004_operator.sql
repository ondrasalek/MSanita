-- Provozovatel aplikace. Má vlastní schéma, k datům firem se jeho účet nedostane.
alter table users drop constraint users_role_check;
alter table users add constraint users_role_check check (role in ('ridic', 'dispecink', 'spravce'));
