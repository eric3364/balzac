import { createClient } from "npm:@supabase/supabase-js@2";
import { createRemoteJWKSet, exportJWK, generateKeyPair, importJWK, type JWK, jwtVerify, SignJWT } from "npm:jose@5";

/*
 * Connexion depuis une plateforme extérieure et retour des résultats, selon LTI 1.3 (docs/lti.md).
 *
 *   POST /lti/start    la page /lti/connexion demande où envoyer le navigateur
 *   POST /lti/launch   la plateforme répond qui est là, dans un formulaire signé
 *   POST /lti/session  la page /lti/retour échange cette réponse contre une session
 *   POST /lti/results  renvoie à la plateforme l'avancement de la personne connectée
 *   POST /lti/school   montre à l'équipe d'un établissement où en sont ses apprenants
 *   GET  /lti/keys     clés publiques de Balzac
 */

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

const SITE = Deno.env.get("LTI_SITE_URL") ?? "https://www.balzac.education";
const LTI = "https://purl.imsglobal.org/spec/lti/claim";
const AGS = "https://purl.imsglobal.org/spec/lti-ags";
const SCORE = `${AGS}/scope/score`;
const NRPS = "https://purl.imsglobal.org/spec/lti-nrps";
const MEMBERS = `${NRPS}/scope/contextmembership.readonly`;
/** L'équipe suit ses apprenants pendant ce temps après son arrivée : sa plateforme peut lui avoir retiré ce droit depuis. */
const STAFF_HOURS = 12;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

/** Une erreur de base arrête la demande : continuer ouvrirait un compte à moitié prêt. */
function must<T>({ data, error }: { data: T; error: { message: string } | null }): T {
  if (error) throw new Error(error.message);
  return data;
}

const text = (value: unknown, max = 2000): string | undefined =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const sha256 = async (value: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))].map((o) => o.toString(16).padStart(2, "0")).join("");

type Platform = { id: string; issuer: string; client_id: string; authorization_url: string; token_url: string; jwks_url: string };

// ---------------------------------------------------------------- Connexion

async function start(req: Request): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const [iss, clientId, loginHint, challenge] = [text(body.iss), text(body.client_id), text(body.login_hint), text(body.challenge)];
  if (!iss || !clientId || !loginHint || !challenge || !/^[0-9a-f]{64}$/.test(challenge)) return json({ error: "demande" }, 400);
  const platform = must(await db.from("lti_platforms").select("*").eq("issuer", iss).eq("client_id", clientId).eq("is_active", true).maybeSingle()) as Platform | null;
  if (!platform) return json({ error: "inconnue" }, 404);

  must(await db.from("lti_logins").delete().lt("expires_at", new Date().toISOString()));
  const nonce = crypto.randomUUID();
  const login = must(await db.from("lti_logins").insert({ platform_id: platform.id, nonce, challenge }).select("state").single()) as { state: string };

  const url = new URL(platform.authorization_url);
  const params: Record<string, string | undefined> = {
    scope: "openid", response_type: "id_token", response_mode: "form_post", prompt: "none",
    client_id: clientId, redirect_uri: `${SITE}/lti/arrivee`, login_hint: loginHint,
    lti_message_hint: text(body.lti_message_hint, 8000), nonce, state: login.state,
  };
  for (const [name, value] of Object.entries(params)) if (value) url.searchParams.set(name, value);
  return json({ url: url.href });
}

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
function keysOf(url: string) {
  if (!keySets.has(url)) keySets.set(url, createRemoteJWKSet(new URL(url), { timeoutDuration: 5000 }));
  return keySets.get(url)!;
}

const back = (params: Record<string, string>) =>
  // Après « # » : rien ne part dans les journaux d'un serveur ni dans l'en-tête Referer.
  new Response(null, { status: 303, headers: { Location: `${SITE}/lti/retour#${new URLSearchParams(params)}`, "Cache-Control": "no-store" } });

async function launch(req: Request): Promise<Response> {
  const form = new URLSearchParams(await req.text());
  const [state, token] = [form.get("state") ?? "", form.get("id_token") ?? ""];
  if (!UUID.test(state) || !token) return back({ erreur: "demande" });

  // Prise en une fois : la même réponse, envoyée deux fois, ne sert qu'une fois.
  const now = new Date().toISOString();
  const login = must(
    await db.from("lti_logins").update({ launched_at: now }).eq("state", state).is("launched_at", null).gt("expires_at", now)
      .select("nonce, platform:lti_platforms(*)").maybeSingle(),
  ) as unknown as { nonce: string; platform: Platform } | null;
  if (!login) return back({ erreur: "expiree" });
  const { platform } = login;

  let claims: Record<string, unknown>;
  try {
    const { payload } = await jwtVerify(token, keysOf(platform.jwks_url), {
      issuer: platform.issuer, audience: platform.client_id, algorithms: ["RS256"], clockTolerance: 60, requiredClaims: ["exp", "iat", "sub", "nonce"],
    });
    if (payload.nonce !== login.nonce || (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== platform.client_id)) throw new Error("nonce ou azp");
    if (payload[`${LTI}/message_type`] !== "LtiResourceLinkRequest" || payload[`${LTI}/version`] !== "1.3.0") throw new Error("message");
    claims = payload;
  } catch (error) {
    console.error("LTI, réponse refusée :", error instanceof Error ? error.message : error);
    return back({ erreur: "refusee" });
  }

  const deployment = text(claims[`${LTI}/deployment_id`], 255);
  if (!deployment) return back({ erreur: "refusee" });
  const roles = claims[`${LTI}/roles`];
  const staff = Array.isArray(roles) && roles.some((role) => typeof role === "string" && /membership#Administrator$/.test(role));
  if (staff) await rememberSchool(platform, deployment, claims);
  const userId = await userOf(platform, deployment, staff, claims);
  await openLevels(userId);
  const level = await levelOf(claims[`${LTI}/target_link_uri`]);
  await followLink(platform, userId, claims, level);
  must(await db.from("lti_logins").update({ user_id: userId, destination: level ? `/session-progress?level=${level}` : staff ? "/etablissement" : "/dashboard" }).eq("state", state));
  return back({ state });
}

/** Compte de cette personne. Il n'a ni mot de passe ni vrai courriel : on n'y entre que par sa plateforme. */
async function userOf(platform: Platform, deployment: string, staff: boolean, claims: Record<string, unknown>): Promise<string> {
  const subject = text(claims.sub, 255);
  if (!subject) throw new Error("LTI : personne sans identifiant");
  const key = { platform_id: platform.id, subject };
  const find = async () => must(await db.from("lti_identities").select("user_id, deployment_id, staff_until").match(key).maybeSingle()) as { user_id: string | null; deployment_id: string; staff_until: string | null } | null;

  const name = text(claims.name, 200)?.trim() ?? "";
  const [first = "", ...rest] = name.split(/\s+/);
  const firstName = text(claims.given_name, 100) ?? first;
  const lastName = text(claims.family_name, 100) ?? rest.join(" ");
  const school = text((claims[`${LTI}/tool_platform`] as Record<string, unknown> | undefined)?.name, 200) ?? "";
  const metadata = { first_name: firstName || "Apprenant", last_name: lastName, full_name: name || "Apprenant", school };

  const roles = claims[`${LTI}/roles`];
  const learner = Array.isArray(roles) && roles.some((role) => typeof role === "string" && /membership#Learner$/.test(role));
  const before = await find();
  if (before?.deployment_id && before.deployment_id !== deployment) throw new Error("LTI : personne d'un autre établissement");
  must(await db.from("lti_identities").upsert({
    ...key, deployment_id: deployment, ...(name && { name }), ...(!staff && learner && { listed: true }), staff_until: staff ? new Date(Date.now() + STAFF_HOURS * 3_600_000).toISOString() : null,
  }));
  const known = before?.user_id;
  if (known) {
    // Le nom a pu changer, ou n'être transmis que depuis peu.
    if (name || firstName) must(await db.from("users").update({ first_name: firstName, last_name: lastName, school }).eq("user_id", known));
    if (staff !== (before.staff_until !== null)) {
      const { error } = await db.auth.admin.updateUserById(known, { app_metadata: { lti_staff: staff } });
      if (error) throw new Error(error.message);
    }
    return known;
  }
  const { data, error } = await db.auth.admin.createUser({
    email: `${crypto.randomUUID()}@lti.invalid`, email_confirm: true, user_metadata: metadata, app_metadata: { lti: true, lti_staff: staff },
  });
  if (error || !data.user) throw new Error(error?.message ?? "compte non créé");
  const mine = must(await db.from("lti_identities").update({ user_id: data.user.id }).match(key).is("user_id", null).select("user_id").maybeSingle());
  if (mine) return data.user.id;
  // Deux onglets ouverts ensemble : le premier compte est le bon.
  await db.auth.admin.deleteUser(data.user.id);
  const other = (await find())?.user_id;
  if (!other) throw new Error("compte non relié");
  return other;
}

async function rememberSchool(platform: Platform, deployment: string, claims: Record<string, unknown>): Promise<void> {
  const service = claims[`${NRPS}/claim/namesroleservice`] as { context_memberships_url?: unknown } | undefined;
  const name = text((claims[`${LTI}/tool_platform`] as Record<string, unknown> | undefined)?.name, 200) ?? "";
  // La liste est relue dès l'arrivée : l'équipe voit qui vient d'entrer ou de partir.
  must(await db.from("lti_schools").upsert({ platform_id: platform.id, deployment_id: deployment, name, members_url: text(service?.context_memberships_url) ?? null, synced_at: null }));
}

const activeLevels = async (): Promise<number[]> =>
  (must(await db.from("difficulty_levels").select("level_number").eq("is_active", true).order("level_number")) as { level_number: number }[]).map((l) => l.level_number);

/** L'organisme a payé l'option chez sa plateforme : aucun niveau n'est à acheter ici. L'ordre des niveaux ne change pas. */
async function openLevels(userId: string): Promise<void> {
  const rows = (await activeLevels()).map((level) => ({ user_id: userId, level, price_paid: 0, status: "completed", payment_method: "partner" }));
  must(await db.from("user_level_purchases").upsert(rows, { onConflict: "user_id,level", ignoreDuplicates: true }));
}

/** Niveau visé par « …?niveau=2 ». Sans niveau, l'activité porte sur tous. */
async function levelOf(target: unknown): Promise<number | null> {
  const url = URL.parse(text(target) ?? "");
  const level = Number(url?.searchParams.get("niveau"));
  return (await activeLevels()).includes(level) ? level : null;
}

async function followLink(platform: Platform, userId: string, claims: Record<string, unknown>, level: number | null): Promise<void> {
  const endpoint = claims[`${AGS}/claim/endpoint`] as { scope?: unknown; lineitem?: unknown } | undefined;
  const link = text((claims[`${LTI}/resource_link`] as Record<string, unknown> | undefined)?.id, 255);
  const lineitem = text(endpoint?.lineitem);
  if (!link || !lineitem || !Array.isArray(endpoint?.scope) || !endpoint.scope.includes(SCORE)) return;
  const key = { platform_id: platform.id, user_id: userId, resource_link_id: link };
  const known = must(await db.from("lti_links").select("level, lineitem").match(key).maybeSingle()) as { level: number | null; lineitem: string } | null;
  if (known && known.level === level && known.lineitem === lineitem) return;
  // L'activité vise un autre niveau : ce qui a été envoyé pour l'ancien ne dit rien du nouveau.
  must(await db.from("lti_links").upsert({ ...key, level, lineitem, sent_progress: null, sent_score: null, sent_at: null }));
}

async function session(req: Request): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const [state, verifier] = [text(body.state) ?? "", text(body.verifier, 200)];
  if (!UUID.test(state) || !verifier) return json({ error: "demande" }, 400);
  // Seul le navigateur qui a commencé connaît « verifier » : un lien envoyé à quelqu'un d'autre ne l'ouvre pas.
  const login = must(
    await db.from("lti_logins").delete().eq("state", state).eq("challenge", await sha256(verifier)).not("user_id", "is", null)
      .gt("expires_at", new Date().toISOString()).select("user_id, destination").maybeSingle(),
  ) as { user_id: string; destination: string } | null;
  if (!login) return json({ error: "expiree" }, 400);
  const { data: found } = await db.auth.admin.getUserById(login.user_id);
  if (!found.user?.email) return json({ error: "expiree" }, 400);
  const { data, error } = await db.auth.admin.generateLink({ type: "magiclink", email: found.user.email });
  if (error || !data.properties) throw new Error(error?.message ?? "lien non créé");
  // Rattrape un envoi manqué, ou une activité ouverte après la réussite du niveau. La personne n'attend pas.
  EdgeRuntime.waitUntil(sendResults(login.user_id).catch((reason) => console.error("LTI, rattrapage :", reason)));
  return json({ token_hash: data.properties.hashed_token, destination: login.destination });
}

// ---------------------------------------------------------------- Résultats

type Key = { kid: string; private_jwk: JWK };
async function signingKey(): Promise<Key> {
  const oldest = async () => must(await db.from("lti_keys").select("kid, private_jwk").order("created_at").order("kid").limit(1).maybeSingle()) as Key | null;
  const known = await oldest();
  if (known) return known;
  const { privateKey } = await generateKeyPair("RS256", { extractable: true });
  must(await db.from("lti_keys").insert({ kid: crypto.randomUUID(), private_jwk: await exportJWK(privateKey) }));
  return (await oldest())!;
}

async function keys(): Promise<Response> {
  await signingKey();
  const all = must(await db.from("lti_keys").select("kid, private_jwk")) as Key[];
  // Seulement « n » et « e » : jamais la partie privée.
  return new Response(JSON.stringify({ keys: all.map(({ kid, private_jwk: { n, e } }) => ({ kty: "RSA", n, e, kid, alg: "RS256", use: "sig" })) }), {
    headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
  });
}

async function accessTo(platform: Platform, scope: string): Promise<string> {
  const { kid, private_jwk } = await signingKey();
  const assertion = await new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid, typ: "JWT" })
    .setIssuer(platform.client_id).setSubject(platform.client_id).setAudience(platform.token_url)
    .setIssuedAt().setExpirationTime("5m").setJti(crypto.randomUUID())
    .sign(await importJWK(private_jwk, "RS256"));
  const answer = await fetch(platform.token_url, {
    method: "POST", signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({
      grant_type: "client_credentials", client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer", client_assertion: assertion, scope,
    }),
  });
  if (!answer.ok) throw new Error(`accès refusé (${answer.status})`);
  return (await answer.json()).access_token;
}

type Link = { platform_id: string; user_id: string; resource_link_id: string; level: number | null; lineitem: string; sent_progress: string | null; sent_score: number | null };

/** Envoie ce qui a changé depuis le dernier envoi. Un échec se rattrape au suivant. */
async function sendResults(userId: string): Promise<{ sent: number; failed: number }> {
  const links = must(await db.from("lti_links").select("*").eq("user_id", userId)) as Link[];
  if (links.length === 0) return { sent: 0, failed: 0 };
  const certified = new Map((must(await db.from("user_certifications").select("level, score").eq("user_id", userId)) as { level: number; score: number }[]).map((c) => [c.level, c.score]));
  const { count } = await db.from("lti_answers").select("*", { count: "exact", head: true }).eq("user_id", userId);
  const levels = await activeLevels();
  const accesses = new Map<string, Promise<string>>();
  const result = { sent: 0, failed: 0 };

  for (const link of links) {
    const scores = (link.level ? [link.level] : levels).map((level) => certified.get(level));
    const done = scores.length > 0 && scores.every((score) => score !== undefined);
    if (!done && !count) continue;
    const progress = done ? "Completed" : "InProgress";
    const score = done ? Math.round((scores as number[]).reduce((a, b) => a + b, 0) / scores.length) : null;
    if (progress === link.sent_progress && score === link.sent_score) continue;
    try {
      const [{ subject }, platform] = [
        must(await db.from("lti_identities").select("subject").eq("user_id", userId).single()) as { subject: string },
        must(await db.from("lti_platforms").select("*").eq("id", link.platform_id).eq("is_active", true).single()) as Platform,
      ];
      if (!accesses.has(platform.id)) accesses.set(platform.id, accessTo(platform, SCORE));
      // L'adresse peut porter des paramètres : « /scores » va avant eux.
      const url = new URL(link.lineitem);
      url.pathname += "/scores";
      const sentAt = new Date().toISOString();
      const answer = await fetch(url, {
        method: "POST", signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${await accesses.get(platform.id)}`, "Content-Type": "application/vnd.ims.lis.v1.score+json" },
        body: JSON.stringify({
          userId: subject, timestamp: sentAt, activityProgress: progress,
          ...(done ? { gradingProgress: "FullyGraded", scoreGiven: score, scoreMaximum: 100 } : { gradingProgress: "NotReady" }),
        }),
      });
      if (!answer.ok) throw new Error(`résultat refusé (${answer.status})`);
      must(
        await db.from("lti_links").update({ sent_progress: progress, sent_score: score, sent_at: sentAt })
          .match({ platform_id: link.platform_id, user_id: userId, resource_link_id: link.resource_link_id }),
      );
      result.sent++;
    } catch (error) {
      console.error("LTI, envoi manqué :", error instanceof Error ? error.message : error);
      result.failed++;
    }
  }
  return result;
}

// ---------------------------------------------------------------- Établissement

type School = { name: string; members_url: string | null; synced_at: string | null };

/** Lit la liste des apprenants chez la plateforme, page après page. */
async function readMembers(platform: Platform, address: string): Promise<{ subject: string; name: string | null }[]> {
  const headers = { Authorization: `Bearer ${await accessTo(platform, MEMBERS)}`, Accept: "application/vnd.ims.lti-nrps.v2.membershipcontainer+json" };
  const found: { subject: string; name: string | null }[] = [];
  let next: string | undefined = address;
  for (let page = 0; next && page < 100; page++) {
    // Une page suivante ne peut pas faire partir l'accès ailleurs.
    if (new URL(next).origin !== new URL(address).origin) throw new Error("page suivante sur un autre site");
    const answer: Response = await fetch(next, { headers, signal: AbortSignal.timeout(20_000), redirect: "error" });
    if (!answer.ok) throw new Error(`liste refusée (${answer.status})`);
    const { members } = (await answer.json()) as { members?: Record<string, unknown>[] };
    for (const member of members ?? []) {
      const subject = text(member.user_id, 255);
      const learner = Array.isArray(member.roles) && member.roles.some((role) => typeof role === "string" && /(^|#)Learner$/.test(role));
      if (subject && learner && (member.status ?? "Active") === "Active") found.push({ subject, name: text(member.name, 200) ?? null });
    }
    next = /<([^>]+)>\s*;\s*rel="?next"?/.exec(answer.headers.get("link") ?? "")?.[1];
  }
  return found;
}

/** Apprenants de l'établissement de la personne connectée, si sa plateforme lui donne le droit de les suivre. Jamais ceux d'un autre. */
async function school(req: Request): Promise<Response> {
  const { data: { user } } = await db.auth.getUser((req.headers.get("Authorization") ?? "").replace(/^Bearer /i, ""));
  if (!user) return json({ error: "session" }, 401);
  const who = must(
    await db.from("lti_identities").select("deployment_id, platform:lti_platforms(*)").eq("user_id", user.id).gt("staff_until", new Date().toISOString()).maybeSingle(),
  ) as unknown as { deployment_id: string; platform: Platform & { is_active: boolean } } | null;
  if (!who?.platform.is_active) return json({ error: "acces" }, 403);
  const key = { platform_id: who.platform.id, deployment_id: who.deployment_id };
  const mine = must(await db.from("lti_schools").select("name, members_url, synced_at").match(key).single()) as School;
  let complete = mine.members_url !== null;
  if (mine.members_url && (!mine.synced_at || Date.parse(mine.synced_at) < Date.now() - 5 * 60_000)) {
    try {
      const members = await readMembers(who.platform, mine.members_url);
      must(await db.rpc("lti_sync_members", { p_platform: key.platform_id, p_deployment: key.deployment_id, p_members: members }));
    } catch (error) {
      // La dernière liste connue vaut mieux qu'une page vide ; la page le dit.
      console.error("LTI, liste non lue :", error instanceof Error ? error.message : error);
      complete = false;
    }
  }
  return json({ name: mine.name, complete, ...(must(await db.rpc("lti_school_progress", { p_platform: key.platform_id, p_deployment: key.deployment_id })) as Record<string, unknown>) });
}

async function results(req: Request): Promise<Response> {
  const { data: { user } } = await db.auth.getUser((req.headers.get("Authorization") ?? "").replace(/^Bearer /i, ""));
  return user ? json(await sendResults(user.id)) : json({ error: "session" }, 401);
}

// ---------------------------------------------------------------- Aiguillage

const ROUTES: Record<string, (req: Request) => Promise<Response>> = {
  "POST start": start, "POST launch": launch, "POST session": session, "POST results": results, "POST school": school, "GET keys": keys,
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const name = new URL(req.url).pathname.split("/").pop();
  const route = ROUTES[`${req.method} ${name}`];
  if (!route) return json({ error: "adresse" }, 404);
  if (Number(req.headers.get("content-length") ?? 0) > 50_000) return json({ error: "taille" }, 413);
  try {
    return await route(req);
  } catch (error) {
    console.error(`LTI, ${name} :`, error instanceof Error ? error.message : error);
    return name === "launch" ? back({ erreur: "panne" }) : json({ error: "panne" }, 500);
  }
});
