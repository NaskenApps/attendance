-- Mentions: what someone was asked in Messages and hasn't answered yet.
--
-- Whether a mention waits is worked out from the messages each time, so editing or deleting one, or leaving a channel,
-- leaves nothing to clean up. Only what a person says about one, "done" or "not done after all", is kept.
--
-- As in 0004, nobody is granted anything on the table: the functions below are the only way in, for one's own only.

create table public.mention_marks (
  profile_id uuid not null references public.profiles (id) on delete cascade,
  message_id uuid not null references public.messages (id) on delete cascade,
  -- False when it was moved back to Waiting: then only an answer sent after marked_at counts.
  done boolean not null,
  marked_at timestamptz not null default clock_timestamp(),
  primary key (profile_id, message_id)
);
create index mention_marks_message_idx on public.mention_marks (message_id);
alter table public.mention_marks enable row level security;

create index messages_mentions_idx on public.messages using gin (mentions);

-- The one place that decides what is a mention of the viewer and where it stands: waiting, answered, done, or archived,
-- where nobody can answer any more. The page, its number, To do and the marks all ask here.
create function private.my_mentions() returns table (message public.messages, channel text, archived boolean, state text)
  language sql stable security definer set search_path = ''
as $$
  -- On its own first, so that the index on mentions finds them however many channels there are.
  with mine as materialized (
    select m as message from public.messages m
    where m.mentions @> array[auth.uid()] and m.author_id <> auth.uid() and m.deleted_at is null)
  select mine.message, coalesce(p.name, 'Everyone'), coalesce(p.archived, false),
    case
      when k.done then 'done'
      when exists (
        select 1 from public.messages a
        where a.reply_to = (mine.message).id and a.author_id = auth.uid() and a.deleted_at is null
          and (k.marked_at is null or a.created_at > k.marked_at)) then 'answered'
      when p.archived then 'archived'
      else 'waiting' end
  from mine
  join private.my_channels() c on coalesce(c.project_id, '00000000-0000-0000-0000-000000000000') = (mine.message).channel
  left join public.projects p on p.id = c.project_id
  left join public.mention_marks k on k.profile_id = auth.uid() and k.message_id = (mine.message).id
$$;

-- 50 of them: the longest waiting first, or everything else with the newest first. For more, it takes the time and id
-- of the last one shown, which still work when that one has left the list.
create function public.my_mentions(p_done boolean default false, p_after_at timestamptz default null, p_after uuid default null) returns jsonb
  language plpgsql stable security definer set search_path = ''
as $$
begin
  if not coalesce(private.is_member(), false) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  return (
    with mine as materialized (select * from private.my_mentions()),
    listed as (
      select *, row_number() over (order by
        case when not p_done then (message).created_at end, case when not p_done then (message).id end,
        (message).created_at desc, (message).id desc) as place
      from mine
      where (state <> 'waiting') = p_done and (p_after_at is null or case when p_done
        then ((message).created_at, (message).id) < (p_after_at, p_after) else ((message).created_at, (message).id) > (p_after_at, p_after) end))
    select jsonb_build_object(
      'now', statement_timestamp(), 'me', auth.uid(),
      'waiting', (select count(*) from mine where state = 'waiting'),
      'has_more', exists (select 1 from listed where place > 50),
      'mentions', coalesce((
        select jsonb_agg(private.message_json(message) || jsonb_build_object(
          'project_id', (message).project_id, 'channel', channel, 'archived', archived, 'state', state) order by place)
        from listed where place <= 50), '[]')));
end
$$;

-- Done, or back to Waiting. Anything but a mention of the viewer that they can read is "no such message".
create function public.mark_mention(p_message_id uuid, p_done boolean) returns void
  language plpgsql security definer set search_path = ''
as $$
declare
  closed boolean;
begin
  select m.archived into closed from private.my_mentions() m where (m.message).id = p_message_id;
  if not found then
    raise exception 'no such message' using errcode = 'P0002';
  end if;
  if p_done is null then
    raise exception 'done or not' using errcode = '22023';
  end if;
  if closed and not p_done then
    raise exception 'this project is archived' using errcode = 'PT409';
  end if;
  insert into public.mention_marks (profile_id, message_id, done) values (auth.uid(), p_message_id, p_done)
  on conflict (profile_id, message_id) do update set done = excluded.done, marked_at = excluded.marked_at;
end
$$;

-- As in 0002, with a line for the waiting mentions.
CREATE OR REPLACE FUNCTION private.attention_todo(p_github boolean) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  me uuid := auth.uid();
  my_employee uuid := private.my_employee_id();
  my_project uuid := private.my_project_id();
  today date := (now() at time zone private.zone_of(auth.uid()))::date;
  entries jsonb := '[]';
begin
  -- Pull requests waiting for the viewer's review.
  if my_project is not null then
    entries := entries || coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', 'review_request:' || r.id, 'kind', 'review', 'title', pr.title,
        'detail', 'Waiting for your review since ' || to_char(w.since at time zone private.zone_of(me), 'FMDD Mon'),
        'href', '/my/reviews', 'at', w.since, 'overdue', false, 'hideable', true) order by w.since)
      from private.waiting_requests(my_project) w
      join public.pull_requests pr on pr.id = w.pull_request_id
      join lateral (
        select q.id from public.review_requests q
        where q.pull_request_id = w.pull_request_id and q.reviewer_id = w.reviewer_id and q.cancelled_at is null
        order by q.requested_at desc limit 1) r on true
      where w.reviewer_id = my_employee), '[]');
  end if;

  -- Open work items assigned to the viewer, overdue ones first.
  entries := entries || coalesce((
    select jsonb_agg(jsonb_build_object(
      'key', 'work_item:' || w.id, 'kind', 'work_item', 'title', w.title,
      'detail', case when w.due_on < private.project_today(w.project_id)
        then 'Overdue by ' || (private.project_today(w.project_id) - w.due_on) || case when private.project_today(w.project_id) - w.due_on = 1 then ' day' else ' days' end
        else 'Due ' || to_char(w.due_on, 'FMDD Mon') end,
      'href', '/work/' || w.id, 'at', w.created_at,
      'overdue', w.due_on < private.project_today(w.project_id),
      'days', greatest(private.project_today(w.project_id) - w.due_on, 0),
      'hideable', w.due_on >= private.project_today(w.project_id))
      order by w.due_on < private.project_today(w.project_id) desc, w.due_on, w.created_at)
    from public.work_items w
    where w.assignee_id = me and w.state in ('open', 'in_progress') and private.can_see_work_item(w)), '[]');

  -- The viewer's weekly report, when due or overdue.
  if my_employee is not null then
    entries := entries || coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', 'weekly_report:' || coalesce(k.report_id, gen_random_uuid()) , 'kind', 'weekly_report',
        'title', 'Weekly report for the week of ' || to_char(k.week_start, 'FMDD Mon'),
        'detail', case when k.status = 'missing' then 'Overdue since ' || to_char(k.due_on, 'FMDD Mon') else 'Due ' || to_char(k.due_on, 'FMDD Mon') end,
        'href', '/my/reports/' || k.week_start, 'at', k.due_on,
        'overdue', k.status = 'missing', 'days', greatest(today - k.due_on, 0), 'hideable', k.status <> 'missing')
        order by k.week_start)
      from private.my_weeks() k
      where k.status in ('due', 'draft', 'missing') and k.week_start <= today), '[]');
  end if;

  -- Every waiting mention together, on one line. Never a message's text: this list also goes in the morning email.
  entries := entries || coalesce((
    select jsonb_build_array(jsonb_build_object(
      'key', 'mentions:' || me, 'kind', 'mentions', 'title', n || case when n = 1 then ' mention to answer' else ' mentions to answer' end,
      'detail', 'Latest from ' || private.person_name(author_id) || ' in ' || channel,
      'href', '/messages/mentions', 'at', sent_at, 'overdue', false, 'hideable', false))
    from (
      select (w.message).author_id, w.channel, (w.message).created_at as sent_at, count(*) over () as n
      from private.my_mentions() w where w.state = 'waiting'
      order by (w.message).created_at desc, (w.message).id desc limit 1) latest), '[]');

  -- Required pages the viewer hasn't confirmed. These can't be hidden.
  entries := entries || coalesce((
    select jsonb_agg(jsonb_build_object(
      'key', 'knowledge_page:' || p.id, 'kind', 'knowledge_page', 'title', p.title, 'detail', 'Required reading',
      'href', '/knowledge/' || p.id, 'at', p.updated_at, 'overdue', false, 'hideable', false) order by p.updated_at)
    from public.knowledge_pages p
    where p.required is not null and not p.archived and private.sees_knowledge_page(p.id)
      and exists (select 1 from private.knowledge_audience(p) a where a.profile_id = me)
      and private.knowledge_confirmed(p, me) is null), '[]');

  -- GitHub not connected, when the viewer's project has repositories.
  if p_github and my_employee is not null and private.github_id_of(my_employee) is null
     and exists (select 1 from public.project_repositories r where r.project_id = my_project) then
    entries := entries || jsonb_build_array(jsonb_build_object(
      'key', 'github:' || my_employee, 'kind', 'github', 'title', 'Connect your GitHub account',
      'detail', 'Until then, your work doesn''t show in reviews or weekly reports.',
      'href', '/my/reviews', 'at', null, 'overdue', false, 'hideable', true));
  end if;

  -- Blockers the viewer is on that are still open.
  entries := entries || coalesce((
    select jsonb_agg(jsonb_build_object(
      'key', 'blocker:' || b.id, 'kind', 'blocker', 'title', b.what, 'detail', 'You''re on it',
      'href', '/work/blockers/' || b.id, 'at', b.taken_at, 'overdue', false, 'hideable', true) order by b.taken_at)
    from public.blockers b
    where b.taken_by = me and b.resolved_at is null and private.works_on(b.project_id)), '[]');

  if private.is_admin() then
    -- People waiting for approval.
    entries := entries || coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', 'approval:' || r.profile_id, 'kind', 'approval', 'title', r.full_name, 'detail', 'Waiting for approval',
        'href', '/managers/requests', 'at', r.created_at, 'overdue', false, 'hideable', true) order by r.created_at)
      from public.employee_requests r
      where r.status = 'open' and private.can_decide_requests(r.project_id)), '[]');
    if private.is_super_admin() then
      entries := entries || coalesce((
        select jsonb_agg(jsonb_build_object(
          'key', 'approval:' || p.id, 'kind', 'approval', 'title', coalesce(p.full_name, 'Someone'),
          'detail', 'Asked for manager access', 'href', '/managers', 'at', p.created_at, 'overdue', false, 'hideable', true)
          order by p.created_at)
        from public.profiles p
        where p.role = 'pending' and p.full_name is not null
          and not exists (select 1 from public.employee_requests r where r.profile_id = p.id and r.status = 'open')), '[]');
    end if;

    -- Escalated items in the viewer's projects. Overdue, so never hidden.
    entries := entries || coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', 'escalated:' || w.id, 'kind', 'escalated', 'title', w.title,
        'detail', 'Escalated: overdue by ' || (private.project_today(w.project_id) - w.due_on)
          || case when private.project_today(w.project_id) - w.due_on = 1 then ' day' else ' days' end,
        'href', '/work/' || w.id, 'at', w.due_on, 'overdue', true,
        'days', private.project_today(w.project_id) - w.due_on, 'hideable', false) order by w.due_on)
      from private.escalated_to_me() w
      where w.assignee_id is distinct from me), '[]');

    -- People on the viewer's projects who haven't connected GitHub.
    if p_github then
      entries := entries || coalesce((
        select jsonb_agg(jsonb_build_object(
          'key', 'github_team:' || p.id, 'kind', 'github_team', 'title', p.name,
          'detail', n || case when n = 1 then ' person hasn''t connected GitHub' else ' people haven''t connected GitHub' end,
          'href', '/projects/' || p.id || '/reviews', 'at', null, 'overdue', false, 'hideable', true) order by p.name)
        from public.projects p
        cross join lateral (
          select count(*)::int n from public.employees e
          where e.project_id = p.id and private.is_on_project_today(e) and private.github_id_of(e.id) is null) c
        where not p.archived and private.can_view_project(p.id) and c.n > 0
          and exists (select 1 from public.project_repositories r where r.project_id = p.id)), '[]');
    end if;
  end if;

  -- Knowledge suggestions waiting for the viewer's review.
  entries := entries || coalesce((
    select jsonb_agg(jsonb_build_object(
      'key', 'knowledge_draft:' || d.id, 'kind', 'knowledge_draft', 'title', d.title,
      'detail', case when d.page_id is null then 'New page to review' else 'Suggested edit to review' end,
      'href', '/knowledge/drafts/' || d.id, 'at', d.updated_at, 'overdue', false, 'hideable', true) order by d.updated_at)
    from public.knowledge_drafts d
    where d.status = 'submitted' and d.writer_id is distinct from me and private.publishes_knowledge(d.project_id)), '[]');

  -- New feedback, for the Owner.
  if private.is_super_admin() then
    entries := entries || coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', 'feedback:' || f.id, 'kind', 'feedback', 'title', f.title, 'detail', 'New feedback',
        'href', '/feedback/' || f.id, 'at', f.created_at, 'overdue', false, 'hideable', true) order by f.created_at)
      from public.feedback f where f.status = 'new'), '[]');
  end if;

  -- Leave out what the viewer hid until a later day. Overdue entries and required reading are never hidden.
  return coalesce((
    select jsonb_agg(e)
    from jsonb_array_elements(entries) e
    where not ((e ->> 'hideable')::boolean and exists (
      select 1 from public.hidden_todos h where h.profile_id = me and h.key = e ->> 'key' and h.until > today))), '[]');
end
$$;

-- As in 0004, without the messages that mention the viewer: those are under To do until they are answered.
create or replace function private.message_news() returns jsonb
  language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(n), '[]') from (
    select jsonb_build_object('key', 'message:' || m.id, 'kind', 'message', 'id', m.id, 'title', coalesce(p.name, 'Everyone'),
      'detail', 'replied to your message',
      'by', private.person_name(m.author_id),
      'href', '/messages/' || coalesce(m.project_id::text, 'everyone') || '?m=' || m.id, 'at', m.created_at) n
    from private.my_channels() c
    cross join lateral private.read_up_to(auth.uid(), c.project_id) seen
    join public.messages m on m.channel = coalesce(c.project_id, '00000000-0000-0000-0000-000000000000')
      and (m.created_at, m.id) > (seen.sent_at, seen.message_id)
    left join public.projects p on p.id = m.project_id
    where m.author_id <> auth.uid() and m.deleted_at is null and auth.uid() <> all (m.mentions)
      and exists (select 1 from public.messages q where q.id = m.reply_to and q.author_id = auth.uid())
    order by m.created_at desc limit 50) latest
$$;

-- As in 0004, with the waiting mentions counted.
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
      (select coalesce(sum(private.unread_messages(c.project_id)), 0) from private.my_channels() c),
      'mentions', (select count(*) from private.my_mentions() where state = 'waiting')),
    -- The panel opens by itself once in each sign-in session, when there is something in it.
    'open_panel', jsonb_array_length(todo) + jsonb_array_length(news) > 0 and session is not null
      and session is distinct from settings.panel_session,
    'show_tips', settings.show_tips,
    'morning_email', settings.morning_email,
    'dismissed', coalesce((select jsonb_agg(d.tip) from public.dismissed_tips d where d.profile_id = auth.uid()), '[]'));
end
$$;

-- As in 0004, and what the person marked goes too.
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
    delete from public.mention_marks where profile_id = person.profile_id;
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

grant execute on function public.my_mentions(boolean, timestamptz, uuid), public.mark_mention(uuid, boolean) to authenticated;
