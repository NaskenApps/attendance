-- Notifications for Messages, sent to the browsers people turned them on in.
--
-- As in 0004, nobody is granted anything on the tables. A person can turn their own browser on and off; only the
-- server can read where to send.

-- A push service's own address, and nothing else: the browser says where to send, so without this it could make the
-- server call any address. Google, Mozilla, Apple and Microsoft. No sign-in part, no port, https only.
create function private.is_push_address(p_address text) returns boolean
  language sql immutable set search_path = ''
as $$
  select p_address ~ ('^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com'
    || '|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)/[!-~]+$') and char_length(p_address) <= 2000
$$;

-- One for each signed-in browser. It goes with the session: signing out there, or being erased, removes it.
create table public.push_subscriptions (
  session_id uuid primary key references login.session (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  endpoint text not null unique check (private.is_push_address(endpoint)),
  -- The browser's own keys, which the message is encrypted with.
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{22}$'),
  created_at timestamptz not null default now()
);
create index push_subscriptions_profile_idx on public.push_subscriptions (profile_id);
alter table public.push_subscriptions enable row level security;

-- What someone wants to hear about in a channel. No row means mentions and replies.
create table public.message_choices (
  profile_id uuid not null references public.profiles (id) on delete cascade,
  project_id uuid references public.projects (id) on delete cascade,
  channel uuid not null generated always as (coalesce(project_id, '00000000-0000-0000-0000-000000000000')) stored,
  choice text not null check (choice in ('all', 'mentions', 'off')),
  primary key (profile_id, channel)
);
create index message_choices_project_idx on public.message_choices (project_id);
alter table public.message_choices enable row level security;

-- When the server took it to notify people, so that sending the same message again notifies nobody twice.
alter table public.messages add column pushed_at timestamptz;

create function private.my_session() returns uuid
  language sql stable security definer set search_path = ''
as $$
  select s.id from login.session s
  where s.id::text = auth.jwt() ->> 'session_id' and s."userId" = auth.uid() and s."expiresAt" > now()
$$;

create function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns void
  language plpgsql security definer set search_path = ''
as $$
declare
  session constant uuid := private.my_session();
begin
  if not coalesce(private.is_member(), false) or session is null then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if not coalesce(private.is_push_address(p_endpoint), false) or coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_-]{87}$'
    or coalesce(p_auth, '') !~ '^[A-Za-z0-9_-]{22}$' then
    raise exception 'not a push service''s address' using errcode = '22023';
  end if;
  -- A shared browser belongs to whoever turned notifications on last.
  delete from public.push_subscriptions where endpoint = p_endpoint and session_id <> session;
  insert into public.push_subscriptions (session_id, profile_id, endpoint, p256dh, auth)
  values (session, auth.uid(), p_endpoint, p_p256dh, p_auth)
  on conflict (session_id) do update set endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
end
$$;

-- Turns this browser off.
create function public.remove_push_subscription() returns void
  language sql security definer set search_path = ''
as $$ delete from public.push_subscriptions where session_id = private.my_session() $$;

-- Whether this browser is on. Never says where it is sent.
create function public.has_push_subscription() returns boolean
  language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.push_subscriptions where session_id = private.my_session()) $$;

create function public.set_message_choice(p_choice text, p_project_id uuid default null) returns void
  language plpgsql security definer set search_path = ''
as $$
begin
  perform private.check_channel(p_project_id);
  if coalesce(p_choice, '') not in ('all', 'mentions', 'off') then
    raise exception 'no such choice' using errcode = '22023';
  end if;
  insert into public.message_choices (profile_id, project_id, choice) values (auth.uid(), p_project_id, p_choice)
  on conflict (profile_id, channel) do update set choice = excluded.choice;
end
$$;

-- As in 0004, with what the viewer chose for each.
create or replace function public.my_channels() returns jsonb
  language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('project_id', c.project_id, 'name', coalesce(p.name, 'Everyone'),
      'archived', coalesce(p.archived, false), 'unread', private.unread_messages(c.project_id), 'choice', coalesce(o.choice, 'mentions'))
    order by c.project_id is not null, coalesce(p.archived, false), lower(p.name), c.project_id), '[]')
  from private.my_channels() c left join public.projects p on p.id = c.project_id
  left join public.message_choices o
    on o.profile_id = auth.uid() and o.channel = coalesce(c.project_id, '00000000-0000-0000-0000-000000000000')
$$;

-- For the server only: what to send about a new message, and to whom. Each message is given out once. Access is
-- checked here, at the moment of sending, and not taken from when notifications were turned on.
create function public.claim_message_push(p_message_id uuid) returns jsonb
  language plpgsql security definer set search_path = ''
as $$
declare
  sent public.messages;
begin
  update public.messages set pushed_at = clock_timestamp()
  where id = p_message_id and pushed_at is null and deleted_at is null and created_at > clock_timestamp() - interval '10 minutes'
  returning * into sent;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'project_id', sent.project_id,
    'sender', private.person_name(sent.author_id),
    'channel', coalesce((select name from public.projects where id = sent.project_id), 'Everyone'),
    'text', left(regexp_replace(private.message_text(sent), '\s+', ' ', 'g'), 100),
    'to', coalesce((
      select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
      from public.push_subscriptions s
      join login.session l on l.id = s.session_id and l."expiresAt" > now()
      left join public.message_choices o on o.profile_id = s.profile_id and o.channel = sent.channel
      where s.profile_id <> sent.author_id
        and case coalesce(o.choice, 'mentions')
          when 'all' then true
          when 'mentions' then s.profile_id = any (sent.mentions)
            or exists (select 1 from public.messages q where q.id = sent.reply_to and q.author_id = s.profile_id)
          else false end
        and private.is_in_channel(s.profile_id, sent.project_id)), '[]'));
end
$$;

-- For the server only: the push service said this address is gone.
create function public.drop_push_subscription(p_endpoint text) returns void
  language sql security definer set search_path = ''
as $$ delete from public.push_subscriptions where endpoint = p_endpoint $$;

-- Someone who isn't in "Everyone" any more has left. It waits for the end of the change, because moving someone to
-- another project closes one record before it opens the next.
create function private.forget_push_of_leaver() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  -- Both kinds of row are read as JSON, because each has only one of these.
  person constant uuid := case tg_table_name when 'profiles' then (to_jsonb(old) ->> 'id')::uuid else (to_jsonb(old) ->> 'profile_id')::uuid end;
begin
  if person is not null and not private.is_in_channel(person, null) then
    delete from public.push_subscriptions where profile_id = person;
  end if;
  return null;
end
$$;
create constraint trigger forget_push_of_leaver after update or delete on public.employees
  deferrable initially deferred for each row execute function private.forget_push_of_leaver();
create constraint trigger forget_push_of_leaver after update on public.profiles
  deferrable initially deferred for each row execute function private.forget_push_of_leaver();

-- As in 0002. A manager's last day passes without a change to their row, so the daily job removes these itself.
create or replace function private.finish_manager_leaving(p_profile_id uuid) returns void
  language plpgsql security definer set search_path = ''
as $$
declare
  last_day date := (select left_on from public.profiles where id = p_profile_id and role = 'admin' and left_on < private.org_today());
begin
  if last_day is null then
    return;
  end if;
  delete from public.project_access where profile_id = p_profile_id;
  delete from public.push_subscriptions where profile_id = p_profile_id;
  perform private.return_work_items(p_profile_id, last_day);
end
$$;

grant execute on function public.save_push_subscription(text, text, text), public.remove_push_subscription(), public.has_push_subscription(),
  public.set_message_choice(text, uuid) to authenticated;
grant execute on function public.claim_message_push(uuid), public.drop_push_subscription(text) to service_role;
