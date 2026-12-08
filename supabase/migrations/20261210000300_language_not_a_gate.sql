-- =============================================================================
-- Language no longer blocks a booking
--
-- hold_seat used to refuse a seat (WSB03 not_eligible / language) when the person shared no
-- language with the table. Language is now a preference only: it still ranks froggy's picks,
-- shows on the table, and guides pods (auto-draft keeps a shared language per pod), but anyone
-- can book any table. Women-only and age brackets still gate.
--
-- Same function as …_staff_rbac.sql, minus the language check.
-- =============================================================================

create or replace function api.hold_seat(p_user uuid, p_event uuid, p_source text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  e  public.events;
  p  public.profiles;
  b  public.bookings;
begin
  -- 0. hq can pause all booking; a suspended account can't book
  if private.setting('booking.enabled', 'true'::jsonb) = 'false'::jsonb then
    raise exception using errcode = 'WSB07', message = 'booking_paused';
  end if;
  if exists (select 1 from public.profiles pr where pr.user_id = p_user and pr.suspended_at is not null) then
    raise exception using errcode = 'WSB08', message = 'account_suspended';
  end if;

  -- 1. seats are for people who took the quiz (we match tables on it)
  if private.quiz_result(p_user) is null then
    raise exception using errcode = 'WSB06', message = 'quiz_required';
  end if;

  -- 2. lock the event: every seat change for it queues here
  select * into e from public.events where id = p_event for update;
  if not found or e.status = 'draft' then
    raise exception using errcode = 'WS404', message = 'event_not_found';
  end if;
  if e.status <> 'published' or now() >= e.booking_closes_at then
    raise exception using errcode = 'WSB02', message = 'booking_closed';
  end if;

  -- 3. who the table is for (site/src/events/rank.ts mirrors this). Language isn't checked:
  --    it shapes picks and pods, but anyone can sit at any table.
  select * into p from public.profiles where user_id = p_user;
  if e.women_only and coalesce(p.gender, 'man') = 'man' then
    raise exception using errcode = 'WSB03', message = 'not_eligible', detail = 'women_only';
  end if;
  if e.age_brackets is not null and (p.age_bracket is null or not (p.age_bracket = any (e.age_brackets))) then
    raise exception using errcode = 'WSB03', message = 'not_eligible', detail = 'age';
  end if;

  -- 4. tidy the caller's own holds: stale ones expire; a live hold on another event is let go
  update public.bookings
  set status = 'expired', ended_at = now()
  where user_id = p_user
    and status = 'held'
    and (hold_expires_at <= now() or event_id <> p_event);

  -- 5. already in? (a retry gets the same hold back, with its order)
  select * into b from public.bookings
  where event_id = p_event and user_id = p_user and status in ('held', 'confirmed');
  if found then
    if b.status = 'confirmed' then
      raise exception using errcode = 'WSB04', message = 'already_booked';
    end if;
    return private.booking_json(b.id);
  end if;

  -- 6. a seat must be free
  if private.seats_taken(p_event) >= e.capacity then
    raise exception using errcode = 'WSB01', message = 'sold_out';
  end if;

  -- 7. hold it for 15 minutes (HOLD_MINUTES); a free event confirms straight away
  begin
    insert into public.bookings (event_id, user_id, status, amount_paise, hold_expires_at, source, confirmed_at)
    values (
      p_event, p_user,
      case when e.price_paise = 0 then 'confirmed' else 'held' end,
      e.price_paise,
      case when e.price_paise > 0 then now() + interval '15 minutes' end,
      p_source,
      case when e.price_paise = 0 then now() end
    )
    returning * into b;
  exception when unique_violation then
    raise exception using errcode = 'WSB05', message = 'hold_conflict';
  end;
  return private.booking_json(b.id);
end;
$$;
