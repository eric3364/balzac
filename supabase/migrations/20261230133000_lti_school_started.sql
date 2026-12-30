-- « progress » reste vide tant que l'élève n'a répondu à aucune question du niveau : 0 % veut dire commencé.
create or replace function public.lti_school_progress(p_platform uuid, p_deployment text) returns jsonb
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
          'progress', (select floor(100.0 * a.correct / nullif(v.total, 0)) from answers a where a.user_id = l.user_id and a.level = v.level),
          'score', c.score, 'certified_at', c.certified_at
        ) order by v.level)
        from levels v left join public.user_certifications c on c.user_id = l.user_id and c.level = v.level)
    ) order by l.name) from learners l), '[]')
  );
$$;
