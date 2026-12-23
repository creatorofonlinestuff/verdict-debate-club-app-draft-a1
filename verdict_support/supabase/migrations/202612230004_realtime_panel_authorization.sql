-- Realtime Authorization for the judge-only panel channel.
--
-- Supabase broadcast channels are public by default: any client that knows a
-- topic can subscribe. The panel therefore uses a PRIVATE channel named
-- `club-panel:<roundId>` and this migration authorizes it against the round's
-- judge seats. A debater or spectator who guesses the round id is rejected by
-- realtime.messages RLS before a single frame is delivered.
--
-- The client fails closed: without a database round id it keeps drafts local
-- instead of opening a public topic (see panelTopicFor in src/lib/liveClub.ts).

-- Parse `club-panel:<uuid>` without ever raising on a hostile topic string.
create or replace function public.club_panel_round(topic text)
returns uuid
language plpgsql
immutable
as $$
declare
  raw text;
  parsed uuid;
begin
  if topic is null or topic !~ '^club-panel:[0-9a-fA-F-]{36}$' then
    return null;
  end if;
  raw := split_part(topic, ':', 2);
  begin
    parsed := raw::uuid;
  exception when others then
    return null;
  end;
  return parsed;
end;
$$;

revoke all on function public.club_panel_round(text) from public;
grant execute on function public.club_panel_round(text) to authenticated;

do $$
begin
  if to_regclass('realtime.messages') is null then
    raise notice 'realtime.messages is unavailable; skipping Realtime Authorization policies.';
    return;
  end if;

  execute 'drop policy if exists "Club panel judges receive" on realtime.messages';
  execute $policy$
    create policy "Club panel judges receive"
    on realtime.messages
    for select
    to authenticated
    using (
      realtime.messages.extension = 'broadcast'
      and (
        public.is_round_judge(public.club_panel_round(realtime.topic()))
        or public.is_round_chair(public.club_panel_round(realtime.topic()))
      )
    )
  $policy$;

  execute 'drop policy if exists "Club panel judges send" on realtime.messages';
  execute $policy$
    create policy "Club panel judges send"
    on realtime.messages
    for insert
    to authenticated
    with check (
      realtime.messages.extension = 'broadcast'
      and (
        public.is_round_judge(public.club_panel_round(realtime.topic()))
        or public.is_round_chair(public.club_panel_round(realtime.topic()))
      )
    )
  $policy$;
end
$$;

comment on function public.club_panel_round(text) is 'Extracts the round id from a club-panel Realtime topic; null for anything else.';
