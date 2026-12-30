-- Connexion depuis une plateforme extérieure selon LTI 1.3 : voir docs/lti.md.
-- Ces tables ne servent qu'aux fonctions (service_role) : aucune règle RLS, donc aucun accès depuis le navigateur.

create table public.lti_platforms (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  issuer text not null,
  client_id text not null,
  authorization_url text not null,
  token_url text not null,
  jwks_url text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (issuer, client_id)
);

-- Une personne se retrouve par la plateforme et son identifiant chez elle, jamais par son courriel.
create table public.lti_identities (
  platform_id uuid not null references public.lti_platforms(id) on delete restrict,
  subject text not null,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (platform_id, subject)
);

-- Une connexion en cours : dix minutes, une seule fois, dans le seul navigateur qui l'a commencée.
create table public.lti_logins (
  state uuid primary key default gen_random_uuid(),
  platform_id uuid not null references public.lti_platforms(id) on delete cascade,
  nonce text not null,
  challenge text not null,
  launched_at timestamptz,
  user_id uuid references auth.users(id) on delete cascade,
  destination text,
  expires_at timestamptz not null default now() + interval '10 minutes'
);

-- Activité suivie par la plateforme : où renvoyer le résultat. Sans niveau, elle porte sur tous les niveaux.
create table public.lti_links (
  platform_id uuid not null references public.lti_platforms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  resource_link_id text not null,
  level integer,
  lineitem text not null,
  sent_progress text,
  sent_score integer,
  sent_at timestamptz,
  primary key (platform_id, user_id, resource_link_id)
);

-- Réponses vérifiées par le serveur. La note envoyée ne vient que de là, jamais du navigateur.
create table public.lti_answers (
  user_id uuid not null references auth.users(id) on delete cascade,
  question_id bigint not null references public.questions(id) on delete cascade,
  is_correct boolean not null,
  answered_at timestamptz not null default now(),
  primary key (user_id, question_id)
);

-- Clé de signature, créée par la fonction au premier besoin.
create table public.lti_keys (
  kid text primary key,
  private_jwk jsonb not null,
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['lti_platforms', 'lti_identities', 'lti_logins', 'lti_links', 'lti_answers', 'lti_keys'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;
