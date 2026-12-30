-- Espace de l'établissement : son équipe suit ses seuls apprenants (docs/lti.md).

-- Un établissement client d'une plateforme, et où lire la liste de ses apprenants.
create table public.lti_schools (
  platform_id uuid not null references public.lti_platforms(id) on delete cascade,
  deployment_id text not null,
  name text not null default '',
  members_url text,
  synced_at timestamptz,
  primary key (platform_id, deployment_id)
);
alter table public.lti_schools enable row level security;
revoke all on public.lti_schools from public, anon, authenticated;
grant select, insert, update, delete on public.lti_schools to service_role;

-- Sans « user_id » : la plateforme a annoncé cette personne, qui n'est pas encore venue.
-- « listed » : apprenant de l'établissement aujourd'hui. « staff_until » : suit les apprenants jusqu'à cette heure.
alter table public.lti_identities
  alter column user_id drop not null,
  add column deployment_id text not null default '',
  add column name text,
  add column listed boolean not null default false,
  add column staff_until timestamptz;
create index lti_identities_school on public.lti_identities (platform_id, deployment_id) where listed;

-- Remplace la liste d'un établissement par celle que sa plateforme vient de donner.
create function public.lti_sync_members(p_platform uuid, p_deployment text, p_members jsonb) returns void
language sql security invoker set search_path = '' as $$
  update public.lti_identities set listed = false
    where platform_id = p_platform and deployment_id = p_deployment and listed
      and subject not in (select m->>'subject' from jsonb_array_elements(p_members) m);
  insert into public.lti_identities as i (platform_id, subject, deployment_id, name, listed)
    select distinct on (m->>'subject') p_platform, m->>'subject', p_deployment, m->>'name', true from jsonb_array_elements(p_members) m
    on conflict (platform_id, subject) do update set listed = true, name = coalesce(excluded.name, i.name)
      where i.deployment_id = excluded.deployment_id;
  update public.lti_schools set synced_at = now() where platform_id = p_platform and deployment_id = p_deployment;
$$;

-- Où en est chaque apprenant d'un établissement. L'avancement est la part des questions du niveau déjà réussies.
create function public.lti_school_progress(p_platform uuid, p_deployment text) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with levels as (
    select d.level_number as level, d.name,
      (select count(*) from public.questions q where q.level = case d.level_number when 1 then 'élémentaire' when 2 then 'intermédiaire' when 3 then 'avancé' end) as total
    from public.difficulty_levels d where d.is_active
  ), learners as (
    select user_id, coalesce(name, '') as name from public.lti_identities where platform_id = p_platform and deployment_id = p_deployment and listed
  ), answers as (
    select a.user_id, case q.level when 'élémentaire' then 1 when 'intermédiaire' then 2 when 'avancé' then 3 end as level,
      count(*) filter (where a.is_correct) as correct, max(a.answered_at) as last
    from public.lti_answers a join public.questions q on q.id = a.question_id
    where a.user_id in (select user_id from learners) group by 1, 2
  )
  select jsonb_build_object(
    'levels', coalesce((select jsonb_agg(jsonb_build_object('level', level, 'name', name) order by level) from levels), '[]'),
    'learners', coalesce((select jsonb_agg(jsonb_build_object(
      'name', l.name, 'opened', l.user_id is not null,
      'last', (select max(last) from answers a where a.user_id = l.user_id),
      'levels', (select jsonb_agg(jsonb_build_object(
          'level', v.level,
          'progress', coalesce((select floor(100.0 * a.correct / nullif(v.total, 0)) from answers a where a.user_id = l.user_id and a.level = v.level), 0),
          'score', c.score, 'certified_at', c.certified_at
        ) order by v.level)
        from levels v left join public.user_certifications c on c.user_id = l.user_id and c.level = v.level)
    ) order by l.name) from learners l), '[]')
  );
$$;
revoke all on function public.lti_sync_members(uuid, text, jsonb), public.lti_school_progress(uuid, text) from public, anon, authenticated;
grant execute on function public.lti_sync_members(uuid, text, jsonb), public.lti_school_progress(uuid, text) to service_role;
