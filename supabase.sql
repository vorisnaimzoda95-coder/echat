-- Базаи echat барои Supabase. Онро дар SQL Editor иҷро кунед. Такрор иҷро кардан бехатар аст.
-- Ҷадвалҳо дар схемаи «echat» пинҳонанд: сайт танҳо функсияҳои echat_* -ро даъват карда метавонад.

create schema if not exists echat;
revoke all on schema echat from public, anon, authenticated;

create or replace function echat.new_id() returns text language sql volatile set search_path = '' as
$$ select encode(extensions.gen_random_bytes(12), 'hex') $$;

create table if not exists echat.people (
  id text primary key default echat.new_id(),
  uid uuid not null unique references auth.users (id) on delete cascade,
  name text not null,
  name_key text not null unique,
  bio text not null default '',
  color int not null default 0,
  photo text,
  seen timestamptz not null default '-infinity'
);
create table if not exists echat.contacts (
  who text not null references echat.people on delete cascade,
  id text not null references echat.people on delete cascade,
  primary key (who, id)
);
create index if not exists contacts_id on echat.contacts (id);
create table if not exists echat.blocks (
  who text not null references echat.people on delete cascade,
  id text not null references echat.people on delete cascade,
  primary key (who, id)
);
create table if not exists echat.messages (
  id text primary key,
  sender text not null references echat.people on delete cascade,
  target text not null references echat.people on delete cascade,
  kind text not null check (kind in ('text', 'image', 'video', 'voice', 'file')),
  at bigint not null,
  body jsonb not null
);
create index if not exists messages_sender on echat.messages (sender, at desc);
create index if not exists messages_target on echat.messages (target, at desc);
-- Сторис: 24 соат. Файлаш мисли файли паём дар Storage аст (папка = id-и муаллиф, ном = id-и сторис)
create table if not exists echat.stories (
  id text primary key,
  author text not null references echat.people on delete cascade,
  kind text not null check (kind in ('image', 'video', 'text')),
  body text not null default '',
  color int not null default 0,
  at bigint not null
);
create index if not exists stories_author on echat.stories (author, at);
create table if not exists echat.story_marks (
  story text not null references echat.stories on delete cascade,
  who text not null references echat.people on delete cascade,
  liked boolean not null default false,
  at bigint not null,
  primary key (story, who)
);
create table if not exists echat.story_comments (
  id text primary key,
  story text not null references echat.stories on delete cascade,
  who text not null references echat.people on delete cascade,
  body text not null,
  at bigint not null
);
create index if not exists story_comments_story on echat.story_comments (story, at);
create table if not exists echat.hits (key text primary key, until timestamptz not null, n int not null);

alter table echat.people enable row level security;
alter table echat.contacts enable row level security;
alter table echat.blocks enable row level security;
alter table echat.messages enable row level security;
alter table echat.hits enable row level security;
alter table echat.stories enable row level security;
alter table echat.story_marks enable row level security;
alter table echat.story_comments enable row level security;

-- ---------- Ёрирасонҳо ----------
create or replace function echat.fail(code int, msg text) returns void language plpgsql set search_path = '' as
$$ begin raise exception using errcode = 'PT' || code, message = msg; end $$;

-- Аломатҳои ноаён гирифта мешаванд, то касе номи каси дигарро тақлид накунад
create or replace function echat.clean(s text) returns text language sql stable set search_path = '' as $$
  select left(trim(regexp_replace(regexp_replace(normalize(coalesce(s, ''), NFKC),
    '[\u0001-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\uffff]', '', 'g'),
    '\s+', ' ', 'g')), 30)
$$;

-- Маҳдудияти суръат
create or replace function echat.hit(k text, max_n int, secs int, msg text default 'Хеле зуд. Каме сабр кунед ва аз нав кӯшиш кунед.')
returns void language plpgsql set search_path = '' as $$
declare c int;
begin
  insert into echat.hits as h values (k, now() + make_interval(secs => secs), 1)
  on conflict (key) do update set
    n = case when h.until < now() then 1 else h.n + 1 end,
    until = case when h.until < now() then excluded.until else h.until end
  returning n into c;
  if c > max_n then perform echat.fail(429, msg); end if;
end $$;

create or replace function echat.me() returns echat.people language plpgsql stable set search_path = '' as $$
declare p echat.people;
begin
  select * into p from echat.people where uid = auth.uid();
  if p.id is null then perform echat.fail(401, 'Аввал дароед'); end if;
  return p;
end $$;

create or replace function echat.blocked(a text, b text) returns boolean language sql stable set search_path = '' as
$$ select exists (select 1 from echat.blocks where who = a and id = b) $$;

-- Шиносҳо: касоне, ки якдигарро илова кардаанд ё ба ҳам навиштаанд
create or replace function echat.circle(me text) returns setof text language sql stable set search_path = '' as $$
  select id from echat.contacts where who = me
  union select who from echat.contacts where id = me
  union select target from echat.messages where sender = me and target <> me
  union select sender from echat.messages where target = me and sender <> me
$$;
create or replace function echat.knows(a text, b text) returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from echat.contacts where (who = a and id = b) or (who = b and id = a))
    or exists (select 1 from echat.messages where sender = a and target = b)
    or exists (select 1 from echat.messages where sender = b and target = a)
$$;

-- Профили p ҳамон тавре, ки viewer мебинад. Ҳолати «дар шабака» танҳо барои шиносҳо
create or replace function echat.card(viewer text, p echat.people, known boolean) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'name', p.name, 'bio', p.bio, 'color', p.color, 'photo', p.photo,
    'online', viewer = p.id or (known and p.seen > now() - interval '90 seconds' and not echat.blocked(p.id, viewer)))
$$;
create or replace function echat.msg(m echat.messages) returns jsonb language sql immutable set search_path = '' as
$$ select m.body || jsonb_build_object('id', m.id, 'from', m.sender, 'to', m.target, 'kind', m.kind, 'at', m.at) $$;

create or replace function echat.emit(who text, event text, data jsonb) returns void language sql volatile set search_path = '' as
$$ select realtime.send(jsonb_build_object('d', data), event, 'user:' || who, true) $$;
create or replace function echat.announce(p echat.people) returns void language plpgsql set search_path = '' as $$
declare c text;
begin
  perform echat.emit(p.id, 'user', echat.card(p.id, p, true));
  -- Танҳо ба онҳое, ки ҳоло дар шабака ҳастанд
  for c in select x.id from echat.circle(p.id) k join echat.people x on x.id = k where x.seen > now() - interval '90 seconds' loop
    perform echat.emit(c, 'user', echat.card(c, p, true));
  end loop;
end $$;

create or replace function echat.check_target(me text, t text) returns void language plpgsql stable set search_path = '' as $$
begin
  if t is null or t = me or not exists (select 1 from echat.people where id = t) then perform echat.fail(400, 'Чунин корбар нест'); end if;
  if echat.blocked(me, t) then perform echat.fail(403, 'Шумо ин одамро манъ кардаед'); end if;
  if echat.blocked(t, me) then perform echat.fail(403, 'Ба ин одам навишта наметавонед'); end if;
end $$;

create or replace function echat.add_message(me echat.people, t text, k text, new_id text, b jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare m echat.messages; fresh boolean; other echat.people;
begin
  fresh := not echat.knows(me.id, t);
  insert into echat.messages values (new_id, me.id, t, k, (extract(epoch from clock_timestamp()) * 1000)::bigint, b) returning * into m;
  if fresh then
    select * into other from echat.people where id = t;
    perform echat.emit(me.id, 'user', echat.card(me.id, other, true));
    perform echat.emit(t, 'user', echat.card(t, me, true));
  end if;
  perform echat.emit(me.id, 'message', echat.msg(m));
  perform echat.emit(t, 'message', echat.msg(m));
  return echat.msg(m);
end $$;

-- Сториси a-ро v мебинад, агар a ӯро илова карда ё ба ӯ навишта бошад. Ношинос, ки худаш илова кардааст, намебинад
create or replace function echat.can_see(a text, v text) returns boolean language sql stable set search_path = '' as $$
  select a = v or ((exists (select 1 from echat.contacts c where c.who = a and c.id = v)
    or exists (select 1 from echat.messages m where m.sender = a and m.target = v))
    and not echat.blocked(a, v) and not echat.blocked(v, a))
$$;
create or replace function echat.now_ms() returns bigint language sql volatile set search_path = '' as
$$ select (extract(epoch from clock_timestamp()) * 1000)::bigint $$;
create or replace function echat.story_card(v text, s echat.stories) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', s.id, 'from', s.author, 'kind', s.kind, 'text', s.body, 'color', s.color, 'at', s.at,
    'seen', v = s.author or exists (select 1 from echat.story_marks k where k.story = s.id and k.who = v),
    'liked', exists (select 1 from echat.story_marks k where k.story = s.id and k.who = v and k.liked),
    'likes', (select count(*) from echat.story_marks k where k.story = s.id and k.liked),
    'comments', (select count(*) from echat.story_comments c where c.story = s.id))
$$;
create or replace function echat.open_story(v text, sid text) returns echat.stories language plpgsql volatile set search_path = '' as $$
declare s echat.stories;
begin
  select * into s from echat.stories x where x.id = sid and x.at > echat.now_ms() - 86400000;
  if s.id is null or not echat.can_see(s.author, v) then perform echat.fail(404, 'Ин сторис дигар нест'); end if;
  return s;
end $$;
create or replace function echat.comment_card(v text, c echat.story_comments) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'text', c.body, 'at', c.at, 'who', echat.card(v, p, false)) from echat.people p where p.id = c.who
$$;
-- Ба муаллиф: касе лайк монд ё навишт
create or replace function echat.story_news(s echat.stories, me echat.people, what text, words text) returns void language sql volatile set search_path = '' as $$
  select echat.emit(s.author, 'story_news', jsonb_build_object('story', echat.story_card(s.author, s), 'who', echat.card(s.author, me, false), 'what', what, 'text', words))
  where s.author <> me.id
$$;

-- ---------- Профил ҳамроҳи аккаунт сохта мешавад ----------
create or replace function echat.on_signup() returns trigger language plpgsql security definer set search_path = '' as $$
declare n text := echat.clean(new.raw_user_meta_data ->> 'name');
begin
  if n = '' or new.email !~ '^[a-f0-9]{32}@echat\.invalid$' then raise exception 'echat: bad signup'; end if;
  insert into echat.people (uid, name, name_key, color)
  values (new.id, n, lower(n), case when new.raw_user_meta_data ->> 'color' ~ '^[0-7]$' then (new.raw_user_meta_data ->> 'color')::int else 0 end);
  return new;
end $$;
drop trigger if exists echat_signup on auth.users;
create trigger echat_signup after insert on auth.users for each row execute function echat.on_signup();

-- ---------- Функсияҳо барои сайт ----------
-- Пеш аз даромадан: ном -> суроғаи дохилии аккаунт (почтаи ҳақиқӣ нест)
create or replace function public.echat_login(name text) returns text language sql stable security definer set search_path = '' as $$
  select u.email::text from echat.people p join auth.users u on u.id = p.uid where p.name_key = lower(echat.clean(echat_login.name))
$$;

create or replace function public.echat_id() returns text language sql stable security definer set search_path = '' as
$$ select id from echat.people where uid = auth.uid() $$;

create or replace function public.echat_init() returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); was timestamptz := me.seen;
begin
  update echat.people set seen = now() where id = me.id returning * into me;
  if was < now() - interval '90 seconds' then perform echat.announce(me); end if;
  return jsonb_build_object(
    'me', echat.card(me.id, me, true),
    'contacts', (select coalesce(jsonb_agg(id), '[]') from echat.contacts where who = me.id),
    'blocked', (select coalesce(jsonb_agg(id), '[]') from echat.blocks where who = me.id),
    'users', jsonb_build_array(echat.card(me.id, me, true)) ||
      (select coalesce(jsonb_agg(echat.card(me.id, p, true)), '[]') from echat.circle(me.id) c join echat.people p on p.id = c),
    'messages', (select coalesce(jsonb_agg(echat.msg(t::echat.messages) order by t.at), '[]') from
      (select * from echat.messages where sender = me.id or target = me.id order by at desc limit 1000) t));
end $$;

-- Ҳар 30 сония: «ман дар ин ҷоям», ва кӣ аз шиносҳо дар шабака аст
create or replace function public.echat_ping() returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me();
begin
  update echat.people set seen = now() where id = me.id;
  return (select coalesce(jsonb_agg(p.id), '[]') from echat.circle(me.id) c join echat.people p on p.id = c
    where p.seen > now() - interval '90 seconds' and not echat.blocked(p.id, me.id));
end $$;
create or replace function public.echat_leave() returns void language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me();
begin
  perform echat.hit('leave:' || me.id, 20, 60);
  update echat.people set seen = '-infinity' where id = me.id returning * into me;
  perform echat.announce(me);
end $$;

create or replace function public.echat_profile(name text, bio text default null, color int default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); n text := echat.clean(name);
begin
  perform echat.hit('profile:' || me.id, 30, 3600);
  if n = '' then perform echat.fail(400, 'Номи худро нависед'); end if;
  begin
    update echat.people p set name = n, name_key = lower(n),
      bio = case when echat_profile.bio is null then p.bio else left(trim(regexp_replace(echat_profile.bio, '\s+', ' ', 'g')), 140) end,
      color = case when echat_profile.color between 0 and 7 then echat_profile.color else p.color end
    where p.id = me.id returning * into me;
  exception when unique_violation then perform echat.fail(409, 'Ин ном банд аст. Номи дигар нависед');
  end;
  perform echat.announce(me);
  return echat.card(me.id, me, true);
end $$;

create or replace function public.echat_photo(photo text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me();
begin
  perform echat.hit('photo:' || me.id, 20, 3600);
  if photo is not null and (photo !~ ('^' || me.id || '/[a-f0-9]{24}$')
    or not exists (select 1 from storage.objects o where o.bucket_id = 'photos' and o.name = photo)) then perform echat.fail(400, 'Сурат ёфт нашуд'); end if;
  update echat.people p set photo = echat_photo.photo where p.id = me.id returning * into me;
  perform echat.announce(me);
  return echat.card(me.id, me, true);
end $$;

create or replace function public.echat_search(q text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); k text := lower(echat.clean(q));
begin
  perform echat.hit('search:' || me.id, 60, 60);
  if length(k) < 2 then return '[]'; end if;
  return (select coalesce(jsonb_agg(echat.card(me.id, t::echat.people, echat.knows(me.id, t.id)) order by t.name_key <> k, not starts_with(t.name_key, k), t.name), '[]') from
    (select p.* from echat.people p where p.id <> me.id and strpos(p.name_key, k) > 0 and not echat.blocked(p.id, me.id)
      order by p.name_key <> k, not starts_with(p.name_key, k), p.name limit 20) t);
end $$;
create or replace function public.echat_user(id text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); p echat.people;
begin
  perform echat.hit('search:' || me.id, 60, 60);
  select * into p from echat.people x where x.id = echat_user.id;
  if p.id is null or echat.blocked(p.id, me.id) then perform echat.fail(404, 'Соҳиби ин силка ёфт нашуд'); end if;
  return echat.card(me.id, p, echat.knows(me.id, p.id));
end $$;

create or replace function public.echat_contact(id text, add boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); p echat.people; fresh boolean; list jsonb;
begin
  perform echat.hit('contacts:' || me.id, 60, 600);
  select * into p from echat.people x where x.id = echat_contact.id;
  if p.id is null or p.id = me.id or (add and echat.blocked(p.id, me.id)) then perform echat.fail(404, 'Чунин одам дар echat нест'); end if;
  if add then
    if echat.blocked(me.id, p.id) then perform echat.fail(403, 'Аввал ӯро аз манъ бароред'); end if;
    if (select count(*) from echat.contacts c where c.who = me.id) >= 1000 then perform echat.fail(400, 'Рӯйхат пур аст'); end if;
    fresh := not echat.knows(me.id, p.id);
    insert into echat.contacts values (me.id, p.id) on conflict do nothing;
    if found then
      if fresh then
        perform echat.emit(me.id, 'user', echat.card(me.id, p, true));
        perform echat.emit(p.id, 'user', echat.card(p.id, me, true));
      end if;
      perform echat.emit(p.id, 'added', jsonb_build_object('from', me.id));
    end if;
  else
    delete from echat.contacts c where c.who = me.id and c.id = p.id;
  end if;
  select coalesce(jsonb_agg(c.id), '[]') into list from echat.contacts c where c.who = me.id;
  perform echat.emit(me.id, 'contacts', list);
  return jsonb_build_object('contacts', list);
end $$;

create or replace function public.echat_block(id text, block boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); list jsonb; cl jsonb;
begin
  perform echat.hit('contacts:' || me.id, 60, 600);
  if echat_block.id = me.id or not exists (select 1 from echat.people x where x.id = echat_block.id) then perform echat.fail(404, 'Чунин одам нест'); end if;
  if block then
    insert into echat.blocks values (me.id, echat_block.id) on conflict do nothing;
    delete from echat.contacts c where c.who = me.id and c.id = echat_block.id;
  else
    delete from echat.blocks b where b.who = me.id and b.id = echat_block.id;
  end if;
  select coalesce(jsonb_agg(b.id), '[]') into list from echat.blocks b where b.who = me.id;
  select coalesce(jsonb_agg(c.id), '[]') into cl from echat.contacts c where c.who = me.id;
  perform echat.emit(me.id, 'contacts', cl);
  perform echat.emit(me.id, 'blocked', list);
  if echat.knows(me.id, echat_block.id) then perform echat.emit(echat_block.id, 'user', echat.card(echat_block.id, me, true)); end if;
  return jsonb_build_object('blocked', list);
end $$;

create or replace function public.echat_send(target text, body text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); t text := left(trim(coalesce(body, ''), E' \n\r\t'), 10000);
begin
  perform echat.hit('msg:' || me.id, 40, 20);
  if t = '' then perform echat.fail(400, 'Паём холӣ аст'); end if;
  perform echat.check_target(me.id, target);
  return echat.add_message(me, target, 'text', echat.new_id(), jsonb_build_object('text', t));
end $$;

-- Файл аллакай дар Storage аст: papка = id-и фиристанда, ном = id-и паём
create or replace function public.echat_send_file(target text, file_id text, kind text, name text, duration real default null, peaks jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); o jsonb; mime text; b jsonb; k text := kind;
begin
  perform echat.hit('upload:' || me.id, 40, 600);
  perform echat.check_target(me.id, target);
  if file_id !~ '^[a-f0-9]{24}$' then perform echat.fail(400, 'Дархост нодуруст аст'); end if;
  select x.metadata into o from storage.objects x where x.bucket_id = 'files' and x.name = me.id || '/' || file_id;
  if o is null then perform echat.fail(400, 'Файл бор нашуд'); end if;
  if exists (select 1 from echat.messages m where m.id = file_id) or exists (select 1 from echat.stories s where s.id = file_id) then perform echat.fail(409, 'Ин файл аллакай фиристода шуд'); end if;
  mime := lower(coalesce(o ->> 'mimetype', ''));
  if k is null or k not in ('image', 'video', 'voice') or mime !~ '^(image/(png|jpeg|gif|webp|avif|bmp)|video/[a-z0-9.+-]+|audio/[a-z0-9.+-]+)$' then k := 'file'; end if;
  b := jsonb_build_object('mime', mime, 'size', (o ->> 'size')::bigint, 'name', left(coalesce(nullif(name, ''), 'файл'), 200));
  if k = 'voice' then
    b := b || jsonb_build_object('duration', least(greatest(coalesce(duration, 0), 0), 36000), 'peaks',
      case when jsonb_typeof(peaks) = 'array' then (select coalesce(jsonb_agg(least(greatest(v::numeric, 0), 100)), '[]')
        from (select e as v from jsonb_array_elements_text(peaks) e where e ~ '^\d{1,3}(\.\d+)?$' limit 64) z) else '[]'::jsonb end);
  end if;
  return echat.add_message(me, target, k, file_id, b);
end $$;

create or replace function public.echat_delete(id text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); m echat.messages;
begin
  delete from echat.messages x where x.id = echat_delete.id and x.sender = me.id returning * into m;
  if m.id is null then perform echat.fail(404, 'Паём ёфт нашуд'); end if;
  perform echat.emit(m.sender, 'delete', jsonb_build_object('id', m.id));
  perform echat.emit(m.target, 'delete', jsonb_build_object('id', m.id));
  return jsonb_build_object('file', case when m.kind <> 'text' then m.sender || '/' || m.id end);
end $$;

create or replace function public.echat_typing(target text) returns void language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me();
begin
  perform echat.hit('typing:' || me.id, 60, 60);
  perform echat.check_target(me.id, target);
  perform echat.emit(target, 'typing', jsonb_build_object('from', me.id, 'to', target));
end $$;

-- Сигналҳои занг. Ношинос занг зада наметавонад: қабулкунанда бояд шуморо илова карда ё ба шумо навишта бошад
create or replace function public.echat_signal(target text, data jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); welcome boolean; reply boolean;
begin
  perform echat.hit('signal:' || me.id, 400, 60);
  if jsonb_typeof(data) is distinct from 'object' or length(data::text) > 100000 then perform echat.fail(400, 'Дархост нодуруст аст'); end if;
  perform echat.check_target(me.id, target);
  welcome := exists (select 1 from echat.contacts where who = target and id = me.id) or exists (select 1 from echat.messages m where m.sender = echat_signal.target and m.target = me.id);
  reply := exists (select 1 from echat.contacts where who = me.id and id = echat_signal.target) or exists (select 1 from echat.messages m where m.sender = me.id and m.target = echat_signal.target);
  if not welcome and (data ->> 'type' = 'ring' or not reply) then perform echat.fail(403, 'Аввал ӯ бояд шуморо илова кунад ё ба шумо ҷавоб нависад'); end if;
  if data ->> 'type' = 'ring' and not exists (select 1 from echat.people where id = target and seen > now() - interval '90 seconds') then
    perform echat.fail(409, 'Ин одам ҳоло дар шабака нест');
  end if;
  perform echat.emit(target, 'signal', jsonb_build_object('from', me.id, 'data', data));
  if data ->> 'type' in ('accept', 'decline') then
    perform echat.emit(me.id, 'signal', jsonb_build_object('from', me.id, 'data', jsonb_build_object('type', 'handled', 'callId', data -> 'callId')));
  end if;
end $$;

-- ---------- Сторис ----------
create or replace function public.echat_stories() returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); edge bigint := echat.now_ms() - 86400000;
begin
  perform echat.hit('stories:' || me.id, 60, 60);
  return jsonb_build_object(
    'stories', (select coalesce(jsonb_agg(echat.story_card(me.id, s) order by s.at), '[]') from echat.stories s
      where s.at > edge and s.author in (select me.id union select k from echat.circle(me.id) k) and echat.can_see(s.author, me.id)),
    -- Файлҳои мӯҳлаташон гузаштаро сайти худи муаллиф нест мекунад
    'expired', (select coalesce(jsonb_agg(s.id), '[]') from echat.stories s where s.author = me.id and s.at <= edge));
end $$;

create or replace function public.echat_story(sid text, skind text, words text default '', tone int default 0) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); s echat.stories; o jsonb; w text := left(trim(coalesce(words, ''), E' \n\r\t'), 300); p text;
begin
  perform echat.hit('story:' || me.id, 30, 3600, 'Сторисҳо хеле зиёданд. Баъдтар аз нав кӯшиш кунед.');
  if (select count(*) from echat.stories x where x.author = me.id and x.at > echat.now_ms() - 86400000) >= 30 then perform echat.fail(400, 'Дар як рӯз то 30 сторис мумкин аст'); end if;
  if skind = 'text' then
    if w = '' then perform echat.fail(400, 'Матни сторисро нависед'); end if;
    sid := echat.new_id();
  elsif skind in ('image', 'video') and sid ~ '^[a-f0-9]{24}$' then
    select x.metadata into o from storage.objects x where x.bucket_id = 'files' and x.name = me.id || '/' || sid;
    if o is null then perform echat.fail(400, 'Файл бор нашуд'); end if;
    if lower(coalesce(o ->> 'mimetype', '')) !~ (case skind when 'image' then '^image/(png|jpeg|webp)$' else '^video/[a-z0-9.+-]+$' end) then perform echat.fail(400, 'Ин намуди файл барои сторис намешавад'); end if;
    if exists (select 1 from echat.messages m where m.id = sid) or exists (select 1 from echat.stories x where x.id = sid) then perform echat.fail(409, 'Ин файл аллакай фиристода шуд'); end if;
  else perform echat.fail(400, 'Дархост нодуруст аст');
  end if;
  insert into echat.stories values (sid, me.id, skind, w, case when tone between 0 and 7 then tone else 0 end, echat.now_ms()) returning * into s;
  for p in select x.id from echat.circle(me.id) k join echat.people x on x.id = k where x.seen > now() - interval '90 seconds' and echat.can_see(me.id, x.id) loop
    perform echat.emit(p, 'story', echat.story_card(p, s));
  end loop;
  perform echat.emit(me.id, 'story', echat.story_card(me.id, s));
  return echat.story_card(me.id, s);
end $$;

create or replace function public.echat_story_delete(sid text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); s echat.stories; p text;
begin
  delete from echat.stories x where x.id = sid and x.author = me.id returning * into s;
  if s.id is null then perform echat.fail(404, 'Ин сторис дигар нест'); end if;
  if s.at > echat.now_ms() - 86400000 then
    for p in select me.id union select x.id from echat.circle(me.id) k join echat.people x on x.id = k where x.seen > now() - interval '90 seconds' and echat.can_see(me.id, x.id) loop
      perform echat.emit(p, 'story_gone', jsonb_build_object('id', s.id));
    end loop;
  end if;
  return jsonb_build_object('file', case when s.kind <> 'text' then s.author || '/' || s.id end);
end $$;

-- Кушодани сторис: «дида шуд», комментҳо ва барои муаллиф рӯйхати дидагон
create or replace function public.echat_story_view(sid text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); s echat.stories;
begin
  perform echat.hit('sview:' || me.id, 300, 60);
  s := echat.open_story(me.id, sid);
  if s.author <> me.id then insert into echat.story_marks values (s.id, me.id, false, echat.now_ms()) on conflict do nothing; end if;
  return jsonb_build_object('story', echat.story_card(me.id, s),
    'comments', (select coalesce(jsonb_agg(echat.comment_card(me.id, t::echat.story_comments) order by t.at), '[]') from
      (select c.* from echat.story_comments c where c.story = s.id and not echat.blocked(me.id, c.who) and not echat.blocked(c.who, me.id) order by c.at desc limit 200) t),
    'viewers', case when s.author = me.id then (select coalesce(jsonb_agg(jsonb_build_object('who', echat.card(me.id, p, false), 'liked', k.liked) order by k.liked desc, k.at desc), '[]')
      from echat.story_marks k join echat.people p on p.id = k.who where k.story = s.id) end);
end $$;

create or replace function public.echat_story_like(sid text, liked boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); s echat.stories; was boolean;
begin
  perform echat.hit('slike:' || me.id, 60, 60);
  s := echat.open_story(me.id, sid);
  if s.author = me.id then perform echat.fail(400, 'Ин сториси худи шумост'); end if;
  select k.liked into was from echat.story_marks k where k.story = s.id and k.who = me.id;
  insert into echat.story_marks as k values (s.id, me.id, coalesce(echat_story_like.liked, false), echat.now_ms()) on conflict (story, who) do update set liked = excluded.liked;
  if coalesce(echat_story_like.liked, false) and not coalesce(was, false) then perform echat.story_news(s, me, 'like', ''); end if;
  return echat.story_card(me.id, s);
end $$;

create or replace function public.echat_story_comment(sid text, words text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me(); s echat.stories; c echat.story_comments; w text := left(trim(coalesce(words, ''), E' \n\r\t'), 500);
begin
  perform echat.hit('scomment:' || me.id, 20, 60);
  s := echat.open_story(me.id, sid);
  if w = '' then perform echat.fail(400, 'Коммент холӣ аст'); end if;
  if (select count(*) from echat.story_comments x where x.story = s.id) >= 1000 then perform echat.fail(400, 'Комментҳо хеле зиёданд'); end if;
  insert into echat.story_comments values (echat.new_id(), s.id, me.id, w, echat.now_ms()) returning * into c;
  perform echat.story_news(s, me, 'comment', w);
  return echat.comment_card(me.id, c);
end $$;

-- Комментро нависанда ё соҳиби сторис нест мекунад
create or replace function public.echat_story_uncomment(cid text) returns void language plpgsql security definer set search_path = '' as $$
declare me echat.people := echat.me();
begin
  delete from echat.story_comments c using echat.stories s where c.id = cid and s.id = c.story and (c.who = me.id or s.author = me.id);
  if not found then perform echat.fail(404, 'Коммент ёфт нашуд'); end if;
end $$;

-- ---------- Файлҳо ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('files', 'files', false, 52428800, null),
  ('photos', 'photos', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Танҳо ба папкаи худ, бо ҳадди 100 МБ барои як корбар ва 900 МБ барои ҳама
create or replace function public.echat_can_upload(bucket text, path text) returns boolean language plpgsql stable security definer set search_path = '' as $$
declare me text := public.echat_id();
begin
  if me is null or path !~ ('^' || me || '/[a-f0-9]{24}$') then return false; end if;
  if bucket = 'photos' then return (select count(*) from storage.objects where bucket_id = 'photos' and starts_with(name, me || '/')) < 4; end if;
  if bucket <> 'files' then return false; end if;
  return (select coalesce(sum((metadata ->> 'size')::bigint), 0) < 104857600 and count(*) < 2000 from storage.objects where bucket_id = 'files' and starts_with(name, me || '/'))
    and (select coalesce(sum((metadata ->> 'size')::bigint), 0) < 943718400 from storage.objects where bucket_id in ('files', 'photos'));
end $$;
create or replace function public.echat_can_read(bucket text, path text) returns boolean language plpgsql stable security definer set search_path = '' as $$
declare me text := public.echat_id();
begin
  if me is null then return false; end if;
  if bucket in ('files', 'photos') and split_part(path, '/', 1) = me then return true; end if;
  return bucket = 'files' and (exists (select 1 from echat.messages m where m.id = split_part(path, '/', 2) and m.sender = split_part(path, '/', 1) and m.target = me)
    or exists (select 1 from echat.stories s where s.id = split_part(path, '/', 2) and s.author = split_part(path, '/', 1) and s.at > echat.now_ms() - 86400000 and echat.can_see(s.author, me)));
end $$;

drop policy if exists echat_upload on storage.objects;
drop policy if exists echat_read on storage.objects;
drop policy if exists echat_remove on storage.objects;
create policy echat_upload on storage.objects for insert to authenticated with check (public.echat_can_upload(bucket_id, name));
create policy echat_read on storage.objects for select to authenticated using (public.echat_can_read(bucket_id, name));
create policy echat_remove on storage.objects for delete to authenticated
  using (bucket_id in ('files', 'photos') and split_part(name, '/', 1) = (select public.echat_id()));

-- ---------- Паёмҳои зинда: ҳар кас танҳо канали худро мешунавад ----------
drop policy if exists echat_listen on realtime.messages;
create policy echat_listen on realtime.messages for select to authenticated
  using (extension = 'broadcast' and (select realtime.topic()) = 'user:' || (select public.echat_id()));

-- ---------- Иҷозатҳо ----------
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'echat' or (n.nspname = 'public' and p.proname like 'echat\_%') loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    if f::text like '%echat_%' and (select pronamespace = 'public'::regnamespace from pg_proc where oid = f) then
      execute format('grant execute on function %s to authenticated', f);
    end if;
  end loop;
end $$;
grant execute on function public.echat_login(text) to anon, authenticated;
