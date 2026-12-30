do $$
begin
    if exists (
        select 1
          from public.registrations
         group by user_id, event_id
        having count(*) > 1
    ) then
        raise exception 'Remove duplicate (user_id, event_id) registrations before applying this migration';
    end if;
end;
$$;

create unique index if not exists registrations_user_event_unique
    on public.registrations (user_id, event_id);

create or replace function public.register_for_event_safely(
    p_user_id uuid,
    p_event_id uuid
)
returns table (id uuid, user_id uuid, event_id uuid, created_at timestamptz)
language plpgsql
as $$
declare
    v_capacity integer;
    v_status text;
    v_registered integer;
begin
    select e.capacity, e.status
      into v_capacity, v_status
      from public.events e
     where e.id = p_event_id
       for update;

    if not found then
        raise exception using errcode = '23503', message = 'Event not found';
    end if;

    if lower(coalesce(v_status, '')) in ('closed', 'archived', 'cancelled', 'canceled') then
        raise exception using errcode = '55000', message = 'Event is closed';
    end if;

    if exists (
        select 1
          from public.registrations r
         where r.user_id = p_user_id
           and r.event_id = p_event_id
    ) then
        raise exception using errcode = '23505', message = 'Registration already exists';
    end if;

    if v_capacity is not null then
        select count(*) into v_registered
          from public.registrations r
         where r.event_id = p_event_id;

        if v_registered >= v_capacity then
            raise exception using errcode = '23514', message = 'Event is at capacity';
        end if;
    end if;

    return query
    insert into public.registrations as r (user_id, event_id)
    values (p_user_id, p_event_id)
    returning r.id, r.user_id, r.event_id, r.created_at;
end;
$$;

create or replace function public.cancel_registration_safely(
    p_user_id uuid,
    p_event_id uuid
)
returns table (id uuid, user_id uuid, event_id uuid, created_at timestamptz)
language plpgsql
as $$
begin
    perform 1
      from public.events e
     where e.id = p_event_id
       for update;

    if not found then
        return;
    end if;

    return query
    delete from public.registrations r
     where r.user_id = p_user_id
       and r.event_id = p_event_id
    returning r.id, r.user_id, r.event_id, r.created_at;
end;
$$;

create or replace function public.update_event_safely(
    p_event_id uuid,
    p_title text,
    p_capacity integer,
    p_status text
)
returns table (id uuid, organizer_id uuid, title text, capacity integer, status text)
language plpgsql
as $$
declare
    v_registered integer;
begin
    perform 1
      from public.events e
     where e.id = p_event_id
       for update;

    if not found then
        return;
    end if;

    select count(*) into v_registered
      from public.registrations r
     where r.event_id = p_event_id;

    if p_capacity < v_registered then
        raise exception using errcode = '23514', message = 'Capacity is below registration count';
    end if;

    return query
    update public.events e
       set title = p_title,
           capacity = p_capacity,
           status = p_status
     where e.id = p_event_id
    returning e.id, e.organizer_id, e.title, e.capacity, e.status;
end;
$$;
