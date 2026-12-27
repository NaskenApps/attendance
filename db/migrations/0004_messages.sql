-- Team messages: one channel for each project, and "Everyone" for the whole company.
--
-- A channel is not a row of its own. It is a project, or no project for "Everyone", so there is nothing to create,
-- name or keep in step. Who reads and writes in one is private.reads_knowledge, asked again on every call.
--
-- Nobody is granted anything on the tables: the functions below are the only way in, and each checks access itself.

create table public.messages (
  -- Made by the sender's browser, so that sending the same message again finds the first one.
  id uuid primary key,
  project_id uuid references public.projects (id) on delete cascade,
  -- The same with a value in place of null, because an index can't look for "no project".
  channel uuid not null generated always as (coalesce(project_id, '00000000-0000-0000-0000-000000000000')) stored,
  author_id uuid not null references public.profiles (id),
  -- Markdown, with each mention as <@profile id>. Removed when the message is deleted.
  body text,
  reply_to uuid references public.messages (id) on delete cascade,
  mentions uuid[] not null default '{}',
  created_at timestamptz not null default clock_timestamp(),
  edited_at timestamptz,
  deleted_at timestamptz,
  -- Moves on when it is sent, edited or deleted, so an open conversation can ask for what changed.
  changed_at timestamptz not null default clock_timestamp(),
  constraint messages_deleted_check check ((body is null) = (deleted_at is not null)),
  -- A mention counts as one character, however long its id.
  constraint messages_body_check check (
    char_length(regexp_replace(body, '<@[0-9a-f-]{36}>', '@', 'g')) between 1 and 4000 and char_length(body) <= 8000)
);
create index messages_channel_idx on public.messages (channel, created_at, id);
create index messages_changed_idx on public.messages (channel, changed_at);
create index messages_author_idx on public.messages (author_id, created_at);
create index messages_reply_to_idx on public.messages (reply_to) where reply_to is not null;
alter table public.messages enable row level security;

-- One row for each person in each channel: the last message they have read.
create table public.message_reads (
  profile_id uuid not null references public.profiles (id) on delete cascade,
  project_id uuid references public.projects (id) on delete cascade,
  channel uuid not null generated always as (coalesce(project_id, '00000000-0000-0000-0000-000000000000')) stored,
  message_id uuid not null references public.messages (id) on delete cascade,
  -- When that message was sent, so that counting doesn't have to look it up.
  sent_at timestamptz not null,
  primary key (profile_id, channel)
);
create index message_reads_message_idx on public.message_reads (message_id);
create index message_reads_project_idx on public.message_reads (project_id);
alter table public.message_reads enable row level security;

-- private.reads_knowledge for any person, not only the one asking. A test holds the two to the same answer.
create function private.is_in_channel(p_profile_id uuid, p_project_id uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select case
    when p_project_id is not null then private.is_assignable(p_profile_id, p_project_id)
    else exists (
      select 1 from public.profiles p
      where p.id = p_profile_id and p.role in ('admin', 'super_admin') and (p.left_on is null or p.left_on >= private.org_today()))
      or exists (
      select 1 from public.employees e join public.profiles p on p.id = e.profile_id
      where p.id = p_profile_id and p.role = 'employee' and e.status = 'active'
        and (e.left_on is null or e.left_on >= private.project_today(e.project_id)))
  end
$$;

-- The viewer's channels. A null row is "Everyone".
create function private.my_channels() returns table (project_id uuid)
  language sql stable security definer set search_path = ''
as $$
  select null::uuid where private.reads_knowledge(null)
  union all
  select p.id from public.projects p where private.reads_knowledge(p.id)
$$;

-- Everyone gets 42501 for a channel that isn't theirs, whether or not it exists.
create function private.check_channel(p_project_id uuid) returns void
  language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not coalesce(private.reads_knowledge(p_project_id), false) then
    raise exception 'not your channel' using errcode = '42501';
  end if;
end
$$;

-- "Everyone" is the Owner's to look after; a project's channel is for whoever can manage the project.
create function private.can_moderate(p_project_id uuid) returns boolean
  language sql stable security definer set search_path = ''
as $$
  select case when p_project_id is null then private.is_super_admin() else private.can_manage_project(p_project_id) end
$$;

-- How far someone has read. Before they first open a channel it is when they came to it, so that a new person
-- doesn't start with everything ever written there as unread.
create function private.read_up_to(p_profile_id uuid, p_project_id uuid) returns table (sent_at timestamptz, message_id uuid)
  language sql stable security definer set search_path = ''
as $$
  select
    coalesce(r.sent_at, greatest(s.unread_since,
      (select a.granted_at from public.project_access a where a.profile_id = p_profile_id and a.project_id = p_project_id),
      (select max(e.created_at) from public.employees e
        where e.profile_id = p_profile_id and e.project_id = p_project_id and e.status = 'active')), now()),
    coalesce(r.message_id, '00000000-0000-0000-0000-000000000000')
  from (select 1) one
  left join public.message_reads r
    on r.profile_id = p_profile_id and r.channel = coalesce(p_project_id, '00000000-0000-0000-0000-000000000000')
  left join public.attention_settings s on s.profile_id = p_profile_id
$$;

create function private.unread_messages(p_project_id uuid) returns bigint
  language sql stable security definer set search_path = ''
as $$
  select count(*) from private.read_up_to(auth.uid(), p_project_id) seen
  join public.messages m on m.channel = coalesce(p_project_id, '00000000-0000-0000-0000-000000000000')
    and (m.created_at, m.id) > (seen.sent_at, seen.message_id)
  where m.author_id <> auth.uid() and m.deleted_at is null
$$;

-- The people a text mentions who may be mentioned: those in the channel, and those the message already mentioned.
create function private.mentions_in(p_body text, p_project_id uuid, p_already uuid[]) returns uuid[]
  language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(id), '{}') from (
    select distinct found[1]::uuid as id
    from regexp_matches(p_body, '<@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>', 'g') found
  ) named
  where id = any (p_already) or private.is_in_channel(id, p_project_id)
$$;

-- A message's text with names in place of ids, for a quote.
create function private.message_text(p_message public.messages) returns text
  language plpgsql stable security definer set search_path = ''
as $$
declare
  line text := p_message.body;
  person uuid;
begin
  foreach person in array p_message.mentions loop
    line := replace(line, '<@' || person || '>', '@' || private.person_name(person));
  end loop;
  return regexp_replace(line, '<@[0-9a-f-]{36}>', '@someone', 'g');
end
$$;

create function private.message_json(p_message public.messages) returns jsonb
  language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_message.id, 'author_id', p_message.author_id, 'author', private.person_name(p_message.author_id),
    'body', p_message.body, 'at', p_message.created_at, 'edited', p_message.edited_at is not null, 'changed_at', p_message.changed_at,
    'mentions', coalesce((select jsonb_object_agg(person, private.person_name(person)) from unnest(p_message.mentions) person), '{}'),
    -- Read from the quoted message each time, so a quote never outlives a text that was deleted.
    'reply', (select jsonb_build_object('id', q.id, 'author', private.person_name(q.author_id), 'text', left(private.message_text(q), 200))
      from public.messages q where q.id = p_message.reply_to))
$$;

-- What the left side of the page lists: "Everyone" first, and archived projects last.
create function public.my_channels() returns jsonb
  language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('project_id', c.project_id, 'name', coalesce(p.name, 'Everyone'),
      'archived', coalesce(p.archived, false), 'unread', private.unread_messages(c.project_id))
    order by c.project_id is not null, coalesce(p.archived, false), lower(p.name), c.project_id), '[]')
  from private.my_channels() c left join public.projects p on p.id = c.project_id
$$;

-- 50 messages, oldest first: around, before or after one, or the latest. With nothing chosen, around the first unread
-- one, or the latest when all are read.
create function public.channel_messages(p_project_id uuid default null, p_around uuid default null, p_before uuid default null, p_after uuid default null,
    p_latest boolean default false) returns jsonb
  language plpgsql stable security definer set search_path = ''
as $$
declare
  here constant uuid := coalesce(p_project_id, '00000000-0000-0000-0000-000000000000');
  size constant int := 50;
  project public.projects;
  first_unread public.messages;
  anchor public.messages;
  list public.messages[];
begin
  perform private.check_channel(p_project_id);
  select * into project from public.projects where id = p_project_id;
  if p_before is not null or p_after is not null then
    select * into anchor from public.messages where id = coalesce(p_before, p_after) and channel = here;
    if anchor.id is null then
      raise exception 'no such message' using errcode = 'P0002';
    end if;
    if p_before is not null then
      list := array(select m from public.messages m where m.channel = here and (m.created_at, m.id) < (anchor.created_at, anchor.id)
        order by m.created_at desc, m.id desc limit size);
    else
      list := array(select m from public.messages m where m.channel = here and (m.created_at, m.id) > (anchor.created_at, anchor.id)
        order by m.created_at, m.id limit size);
    end if;
  else
    select m.* into first_unread from private.read_up_to(auth.uid(), p_project_id) seen
    join public.messages m on m.channel = here and (m.created_at, m.id) > (seen.sent_at, seen.message_id)
    where m.author_id <> auth.uid() and m.deleted_at is null order by m.created_at, m.id limit 1;
    select * into anchor from public.messages where id = p_around and channel = here;
    if anchor.id is null and not p_latest then
      anchor := first_unread;
    end if;
    if anchor.id is not null then
      list := array(select m from public.messages m where m.channel = here and (m.created_at, m.id) >= (anchor.created_at, anchor.id)
        order by m.created_at, m.id limit size / 2);
      list := list || array(select m from public.messages m where m.channel = here and (m.created_at, m.id) < (anchor.created_at, anchor.id)
        order by m.created_at desc, m.id desc limit size - cardinality(list));
    else
      list := array(select m from public.messages m where m.channel = here order by m.created_at desc, m.id desc limit size);
    end if;
  end if;
  return (
    with shown as (select m from unnest(list) m),
    ends as (select
      (select m from shown order by (m).created_at, (m).id limit 1) as oldest,
      (select m from shown order by (m).created_at desc, (m).id desc limit 1) as newest)
    select jsonb_build_object(
      'project_id', p_project_id, 'name', coalesce(project.name, 'Everyone'), 'archived', coalesce(project.archived, false),
      'me', auth.uid(), 'can_moderate', private.can_moderate(p_project_id),
      'now', statement_timestamp(), 'first_unread', first_unread.id,
      'messages', coalesce((select jsonb_agg(private.message_json(m) order by (m).created_at, (m).id) from shown), '[]'),
      'has_older', exists (select 1 from public.messages x where x.channel = here
        and (x.created_at, x.id) < ((ends.oldest).created_at, (ends.oldest).id)),
      'has_newer', exists (select 1 from public.messages x where x.channel = here
        and (x.created_at, x.id) > ((ends.newest).created_at, (ends.newest).id)))
    from ends);
end
$$;

-- What was sent, edited or deleted since the last answer's "now". It looks 10 seconds further back, because a change
-- shows only when it is saved, which can be after another one with a later time. The page drops what it already has.
create function public.message_changes(p_since timestamptz, p_project_id uuid default null) returns jsonb
  language plpgsql stable security definer set search_path = ''
as $$
declare
  here constant uuid := coalesce(p_project_id, '00000000-0000-0000-0000-000000000000');
  list public.messages[];
begin
  perform private.check_channel(p_project_id);
  list := array(select m from public.messages m where m.channel = here and m.changed_at >= p_since - interval '10 seconds'
    order by m.changed_at limit 201);
  return jsonb_build_object(
    'now', statement_timestamp(),
    'archived', coalesce((select p.archived from public.projects p where p.id = p_project_id), false),
    -- Too much to send as changes: the page opens the conversation afresh.
    'reset', cardinality(list) > 200,
    'messages', case when cardinality(list) > 200 then '[]'::jsonb
      else coalesce((select jsonb_agg(private.message_json(m) order by (m).created_at, (m).id) from unnest(list) m), '[]') end);
end
$$;

-- Who can be mentioned: the others in the channel, with their email where two have the same name.
create function public.channel_people(p_project_id uuid default null) returns jsonb
  language plpgsql stable security definer set search_path = ''
as $$
begin
  perform private.check_channel(p_project_id);
  return coalesce((
    with people as materialized (
      select p.id, p.email, private.person_name(p.id) as name from public.profiles p
      where p.id <> auth.uid() and p.role in ('super_admin', 'admin', 'employee') and private.is_in_channel(p.id, p_project_id))
    select jsonb_agg(jsonb_build_object('id', id, 'name', shown) order by lower(shown)) from (
      select id, case when count(*) over (partition by lower(name)) > 1 and name <> email then name || ' (' || email || ')' else name end as shown
      from people) named), '[]');
end
$$;

create function public.send_message(p_id uuid, p_body text, p_project_id uuid default null, p_reply_to uuid default null) returns jsonb
  language plpgsql security definer set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  here constant uuid := coalesce(p_project_id, '00000000-0000-0000-0000-000000000000');
  words constant text := btrim(replace(p_body, E'\r\n', E'\n'), E' \t\n');
  saved public.messages;
begin
  perform private.check_channel(p_project_id);
  -- One at a time for each person, so that a retry and the limit both see what was saved before.
  perform pg_advisory_xact_lock(hashtextextended('messages:' || me, 0));
  select * into saved from public.messages where id = p_id;
  if found then
    if saved.author_id <> me or saved.channel <> here then
      raise exception 'this id is taken' using errcode = '22023';
    end if;
    return private.message_json(saved);
  end if;
  -- Held until the project's archiving is saved, or the other way round.
  if exists (select 1 from public.projects where id = p_project_id and archived for share) then
    raise exception 'this project is archived' using errcode = 'PT409';
  end if;
  if p_id is null or coalesce(words, '') = '' or char_length(words) > 8000
    or char_length(regexp_replace(words, '<@[0-9a-f-]{36}>', '@', 'g')) > 4000 then
    raise exception 'a message has 1 to 4000 characters' using errcode = '22023';
  end if;
  if p_reply_to is not null and not exists (
    select 1 from public.messages where id = p_reply_to and channel = here and deleted_at is null) then
    raise exception 'that message can''t be answered' using errcode = '22023';
  end if;
  if (select count(*) from public.messages where author_id = me and created_at > clock_timestamp() - interval '1 minute') >= 20 then
    raise exception 'at most 20 messages a minute' using errcode = 'PT429';
  end if;
  -- One at a time in each channel, so that a later message never shows before an earlier one and gets read past it.
  perform pg_advisory_xact_lock(hashtextextended('channel:' || here, 0));
  insert into public.messages (id, project_id, author_id, body, reply_to, mentions, created_at, changed_at)
  select p_id, p_project_id, me, words, p_reply_to, private.mentions_in(words, p_project_id, '{}'), t, t
  from clock_timestamp() t
  returning * into saved;
  return private.message_json(saved);
end
$$;

create function public.edit_message(p_id uuid, p_body text) returns jsonb
  language plpgsql security definer set search_path = ''
as $$
declare
  words constant text := btrim(replace(p_body, E'\r\n', E'\n'), E' \t\n');
  saved public.messages;
begin
  select * into saved from public.messages where id = p_id for update;
  if not found or auth.uid() is null or not private.reads_knowledge(saved.project_id) then
    raise exception 'no such message' using errcode = 'P0002';
  end if;
  if saved.author_id <> auth.uid() then
    raise exception 'only its author can edit a message' using errcode = '42501';
  end if;
  if saved.body is not distinct from words then
    return private.message_json(saved);
  end if;
  if saved.deleted_at is not null or saved.created_at < clock_timestamp() - interval '15 minutes'
    or exists (select 1 from public.projects where id = saved.project_id and archived for share) then
    raise exception 'this message can''t be edited any more' using errcode = 'PT409';
  end if;
  if coalesce(words, '') = '' or char_length(words) > 8000
    or char_length(regexp_replace(words, '<@[0-9a-f-]{36}>', '@', 'g')) > 4000 then
    raise exception 'a message has 1 to 4000 characters' using errcode = '22023';
  end if;
  update public.messages set body = words, mentions = private.mentions_in(words, project_id, mentions),
    edited_at = clock_timestamp(), changed_at = clock_timestamp()
  where id = p_id returning * into saved;
  return private.message_json(saved);
end
$$;

-- The text goes for good. An archived project's messages can still be deleted, because that only takes away.
create function public.delete_message(p_id uuid) returns jsonb
  language plpgsql security definer set search_path = ''
as $$
declare
  saved public.messages;
begin
  select * into saved from public.messages where id = p_id for update;
  if not found or auth.uid() is null or not private.reads_knowledge(saved.project_id) then
    raise exception 'no such message' using errcode = 'P0002';
  end if;
  if saved.author_id <> auth.uid() and not private.can_moderate(saved.project_id) then
    raise exception 'you can''t delete this message' using errcode = '42501';
  end if;
  if saved.deleted_at is null then
    update public.messages set body = null, mentions = '{}', deleted_at = clock_timestamp(), changed_at = clock_timestamp()
    where id = p_id returning * into saved;
    perform private.write_audit('message.deleted', 'message', saved.id, saved.project_id, null,
      jsonb_build_object('own', saved.author_id = auth.uid()));
  end if;
  return private.message_json(saved);
end
$$;

-- Only ever moves forward. Returns how many are still unread there.
create function public.mark_messages_read(p_message_id uuid, p_project_id uuid default null) returns bigint
  language plpgsql security definer set search_path = ''
as $$
begin
  perform private.check_channel(p_project_id);
  insert into public.message_reads as r (profile_id, project_id, message_id, sent_at)
  select auth.uid(), m.project_id, m.id, m.created_at from public.messages m, private.read_up_to(auth.uid(), p_project_id) seen
  where m.id = p_message_id and m.channel = coalesce(p_project_id, '00000000-0000-0000-0000-000000000000')
    and (m.created_at, m.id) > (seen.sent_at, seen.message_id)
  on conflict (profile_id, channel) do update set message_id = excluded.message_id, sent_at = excluded.sent_at
  where (excluded.sent_at, excluded.message_id) > (r.sent_at, r.message_id);
  return private.unread_messages(p_project_id);
end
$$;

-- Unread mentions of the viewer and replies to them. Reading the channel clears them, so they need no marker.
create function private.message_news() returns jsonb
  language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(n), '[]') from (
    select jsonb_build_object('key', 'message:' || m.id, 'kind', 'message', 'id', m.id, 'title', coalesce(p.name, 'Everyone'),
      'detail', case when auth.uid() = any (m.mentions) then 'mentioned you in a message' else 'replied to your message' end,
      'by', private.person_name(m.author_id),
      'href', '/messages/' || coalesce(m.project_id::text, 'everyone') || '?m=' || m.id, 'at', m.created_at) n
    from private.my_channels() c
    cross join lateral private.read_up_to(auth.uid(), c.project_id) seen
    join public.messages m on m.channel = coalesce(c.project_id, '00000000-0000-0000-0000-000000000000')
      and (m.created_at, m.id) > (seen.sent_at, seen.message_id)
    left join public.projects p on p.id = m.project_id
    where m.author_id <> auth.uid() and m.deleted_at is null and (auth.uid() = any (m.mentions)
      or exists (select 1 from public.messages q where q.id = m.reply_to and q.author_id = auth.uid()))
    order by m.created_at desc limit 50) latest
$$;

-- As before, with the unread messages counted, and mentions and replies among the news.
create or replace function public.my_attention(p_github boolean default false) returns jsonb
  language plpgsql security definer set search_path = ''
as $$
declare
  settings public.attention_settings;
  todo jsonb;
  news jsonb;
  session text := nullif(auth.jwt() ->> 'session_id', '');
begin
  if not private.is_member() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  settings := private.my_attention_settings();
  todo := private.attention_todo(p_github);
  news := (select coalesce(jsonb_agg(n order by n ->> 'at' desc), '[]') from (
    select n from jsonb_array_elements(private.attention_news(settings.unread_since) || private.message_news()) n
    order by n ->> 'at' desc limit 50) latest);
  return jsonb_build_object(
    'todo', todo,
    'news', news,
    'total', jsonb_array_length(todo) + jsonb_array_length(news),
    'counts', private.attention_counts(settings.unread_since) || jsonb_build_object('messages',
      (select coalesce(sum(private.unread_messages(c.project_id)), 0) from private.my_channels() c)),
    -- The panel opens by itself once in each sign-in session, when there is something in it.
    'open_panel', jsonb_array_length(todo) + jsonb_array_length(news) > 0 and session is not null
      and session is distinct from settings.panel_session,
    'show_tips', settings.show_tips,
    'morning_email', settings.morning_email,
    'dismissed', coalesce((select jsonb_agg(d.tip) from public.dismissed_tips d where d.profile_id = auth.uid()), '[]'));
end
$$;

-- As in 0003, and the text of the person's messages goes too.
CREATE OR REPLACE FUNCTION private.erase_person(p_employee_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  person public.employees;
  label text;
  records uuid[];
begin
  select * into person from public.employees where id = p_employee_id and moved_to is null for update;
  if not found or person.erased_at is not null then
    return;
  end if;
  label := 'Former employee #' || nextval('private.former_employee_number');
  records := array(select private.records_of(person.id));
  -- Earlier records first: the newest one copies its name to them.
  update public.employees set full_name = label, employee_id = null, email = null, phone = null, notes = null,
    erased_at = now(), left_on = coalesce(left_on, person.left_on)
  where id = any (records) and id <> person.id;
  update public.employees set full_name = label, employee_id = null, email = null, phone = null, notes = null, erased_at = now()
  where id = person.id;
  delete from public.leaver_notes where employee_id = any (records) or profile_id = person.profile_id;
  delete from public.github_accounts where employee_id = any (records);
  delete from public.email_reply_addresses where employee_id = any (records) or profile_id = person.profile_id;
  update public.emails set from_address = label where employee_id = any (records) and direction = 'received';
  update public.email_recipients set address = label, message_id = null where employee_id = any (records);
  update public.email_log set recipient = label, error = null where employee_id = any (records) or profile_id = person.profile_id;
  -- What the log kept of them, as when a record is deleted.
  update public.audit_log set before = null, after = null where entity_id = any (records) or entity_id = person.profile_id;
  if person.profile_id is not null then
    update public.time_entries set note = null where profile_id = person.profile_id;
    update public.time_labels set name = label || ' ' || left(id::text, 8) where profile_id = person.profile_id;
    update public.to_dos set title = label, notes = null where profile_id = person.profile_id;
    update public.events set title = label, notes = null, location = null where profile_id = person.profile_id;
    update public.messages set body = null, mentions = '{}', deleted_at = coalesce(deleted_at, clock_timestamp()), changed_at = clock_timestamp()
    where author_id = person.profile_id;
    delete from public.message_reads where profile_id = person.profile_id;
    delete from public.calendar_links where profile_id = person.profile_id;
    delete from public.employee_requests where profile_id = person.profile_id;
    -- An account must have an address. This one is on a domain that can never receive mail (RFC 2606).
    update public.profiles set full_name = label, organisation = null, request_reason = null,
      email = lower(regexp_replace(label, '[^A-Za-z0-9]+', '-', 'g')) || '@erased.invalid'
    where id = person.profile_id;
    -- They can never sign in as this account again.
    delete from login.session where "userId" = person.profile_id;
    delete from login.account where "userId" = person.profile_id;
    update login."user" set name = label, image = null, "emailVerified" = false,
      email = lower(regexp_replace(label, '[^A-Za-z0-9]+', '-', 'g')) || '@erased.invalid'
    where id = person.profile_id;
  end if;
  perform private.write_audit('employee.erased', 'employee', person.id, person.project_id, null, jsonb_build_object('name', label));
end
$function$;

grant execute on function public.my_channels(), public.channel_messages(uuid, uuid, uuid, uuid, boolean), public.message_changes(timestamptz, uuid),
  public.channel_people(uuid), public.send_message(uuid, text, uuid, uuid), public.edit_message(uuid, text),
  public.delete_message(uuid), public.mark_messages_read(uuid, uuid) to authenticated;
